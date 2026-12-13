import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type {
	ExecFn,
	ExecOptions,
	ExecResult,
	QuotaProbeContext,
} from "./types";

const DEFAULT_EXEC_TIMEOUT_MS = 4000;
const GO_KEYRING_BASE64_PREFIX = "go-keyring-base64:";

export interface KeychainEntry {
	account: string | null;
	password: string;
}

function buildAugmentedPath(existingPath: string | undefined): string {
	const parts = (existingPath ?? "").split(delimiter).filter(Boolean);
	const seen = new Set(parts);
	const home = homedir();
	const extras =
		process.platform === "win32"
			? []
			: [
					join(home, ".local", "bin"),
					join(home, ".gemini", "bin"),
					"/opt/homebrew/bin",
					"/usr/local/bin",
				];
	for (const extra of extras) {
		if (extra && !seen.has(extra)) {
			seen.add(extra);
			parts.push(extra);
		}
	}
	return parts.join(delimiter);
}

export function decodeSecurityPassword(raw: string): string {
	const trimmed = raw.replace(/[\r\n]+$/, "");
	if (
		trimmed.length < 2 ||
		trimmed.length % 2 !== 0 ||
		!/^[0-9a-fA-F]+$/.test(trimmed)
	) {
		return trimmed;
	}
	try {
		const bytes = new Uint8Array(trimmed.length / 2);
		for (let i = 0; i < trimmed.length; i += 2) {
			bytes[i / 2] = Number.parseInt(trimmed.slice(i, i + 2), 16);
		}
		const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		const cleaned = decoded.replace(/\0+$/, "");
		if (!cleaned) {
			return trimmed;
		}
		const trimmedDecoded = cleaned.trim();
		if (trimmedDecoded.startsWith("{") || trimmedDecoded.startsWith("[")) {
			try {
				JSON.parse(trimmedDecoded);
				return cleaned.replace(/[\r\n]+$/, "");
			} catch {
				// Not valid JSON; check if it contains newline/non-ASCII text below
			}
		}
		let hasHexTriggerChar = false;
		let hasBadControlChar = false;
		for (let i = 0; i < cleaned.length; i++) {
			const code = cleaned.charCodeAt(i);
			if (code === 0x09 || code === 0x0a || code === 0x0d || code > 0x7e) {
				hasHexTriggerChar = true;
			} else if (code < 0x20 || code === 0x7f) {
				hasBadControlChar = true;
				break;
			}
		}
		if (hasHexTriggerChar && !hasBadControlChar) {
			return cleaned.replace(/[\r\n]+$/, "");
		}
		return trimmed;
	} catch {
		return trimmed;
	}
}

export function decodeGoKeyringPassword(raw: string): string {
	if (!raw.startsWith(GO_KEYRING_BASE64_PREFIX)) {
		return raw;
	}
	const encoded = raw
		.slice(GO_KEYRING_BASE64_PREFIX.length)
		.replace(/\s+/g, "");
	if (
		!encoded ||
		encoded.length % 4 === 1 ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
	) {
		return raw;
	}
	try {
		const bytes = Buffer.from(encoded, "base64");
		const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		return decoded || raw;
	} catch {
		return raw;
	}
}

export const defaultExecFn: ExecFn = async (
	command: string,
	args: string[],
	options: ExecOptions = {},
): Promise<ExecResult> => {
	const timeoutMs = options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
	try {
		const mergedEnv: Record<string, string> = {};
		for (const [k, v] of Object.entries(process.env)) {
			if (typeof v === "string") {
				mergedEnv[k] = v;
			}
		}
		if (options.env) {
			for (const [k, v] of Object.entries(options.env)) {
				if (typeof v === "string") {
					mergedEnv[k] = v;
				}
			}
		}
		mergedEnv.PATH = buildAugmentedPath(mergedEnv.PATH);
		return await new Promise<ExecResult>((resolve) => {
			const child = spawn(command, args, {
				stdio: [
					options.stdin !== undefined ? "pipe" : "ignore",
					"pipe",
					"pipe",
				],
				env: mergedEnv,
			});

			const stdoutChunks: Buffer[] = [];
			const stderrChunks: Buffer[] = [];
			let settled = false;
			let timedOut = false;

			const timer = setTimeout(() => {
				timedOut = true;
				try {
					child.kill();
				} catch {
					// Ignore kill error if already exited
				}
				if (!settled) {
					settled = true;
					resolve({
						stdout: "",
						stderr: `Command ${command} timed out after ${timeoutMs}ms`,
						exitCode: 127,
					});
				}
			}, timeoutMs);

			child.stdout?.on("data", (chunk: Buffer | string) => {
				stdoutChunks.push(
					typeof chunk === "string" ? Buffer.from(chunk) : chunk,
				);
			});
			child.stderr?.on("data", (chunk: Buffer | string) => {
				stderrChunks.push(
					typeof chunk === "string" ? Buffer.from(chunk) : chunk,
				);
			});

			child.on("error", (err) => {
				clearTimeout(timer);
				if (!settled) {
					settled = true;
					resolve({
						stdout: "",
						stderr: err instanceof Error ? err.message : String(err),
						exitCode: 127,
					});
				}
			});

			child.on("close", (code) => {
				clearTimeout(timer);
				if (settled || timedOut) return;
				settled = true;
				resolve({
					stdout: Buffer.concat(stdoutChunks).toString("utf8"),
					stderr: Buffer.concat(stderrChunks).toString("utf8"),
					exitCode: code ?? 1,
				});
			});

			if (options.stdin !== undefined && child.stdin) {
				child.stdin.on("error", () => {
					// Ignore broken pipe if child exits before consuming stdin.
				});
				child.stdin.end(options.stdin);
			}
		});
	} catch (err) {
		return {
			stdout: "",
			stderr: err instanceof Error ? err.message : String(err),
			exitCode: 127,
		};
	}
};

function decodeHexBlob(hex: string): string | null {
	const clean = hex.replace(/^0x/i, "").trim();
	if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
		return null;
	}
	const bytes = new Uint8Array(clean.length / 2);
	for (let i = 0; i < clean.length; i += 2) {
		bytes[i / 2] = Number.parseInt(clean.slice(i, i + 2), 16);
	}
	return new TextDecoder().decode(bytes).replace(/\0+$/, "");
}

export function parseSecurityAttributes(output: string): {
	account: string | null;
	service: string | null;
} {
	let account: string | null = null;
	let service: string | null = null;

	const acctStringMatch = /"acct"<blob>="([^"]*)"/.exec(output);
	if (acctStringMatch?.[1]) {
		account = acctStringMatch[1];
	} else {
		const acctHexMatch = /"acct"<blob>=(0x[0-9a-fA-F]+)/.exec(output);
		if (acctHexMatch?.[1]) {
			account = decodeHexBlob(acctHexMatch[1]);
		}
	}

	const svceStringMatch = /"svce"<blob>="([^"]*)"/.exec(output);
	if (svceStringMatch?.[1]) {
		service = svceStringMatch[1];
	}

	return { account, service };
}

export async function readKeychainEntry(
	ctx: Pick<QuotaProbeContext, "execFn" | "platform" | "skipLiveProbes">,
	options: {
		service: string;
		account?: string;
		timeoutMs?: number;
	},
): Promise<KeychainEntry | null> {
	if (ctx.skipLiveProbes) {
		return null;
	}

	const timeoutMs = options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
	const baseArgs = ["find-generic-password", "-s", options.service];
	if (options.account) {
		baseArgs.push("-a", options.account);
	}

	if (ctx.platform === "darwin") {
		const attrResult = await ctx.execFn("security", baseArgs, { timeoutMs });
		if (attrResult.exitCode !== 0) {
			return null;
		}
		const { account } = parseSecurityAttributes(
			`${attrResult.stdout}\n${attrResult.stderr}`,
		);
		const pwResult = await ctx.execFn("security", [...baseArgs, "-w"], {
			timeoutMs,
		});
		if (pwResult.exitCode !== 0) {
			return null;
		}
		const password = decodeSecurityPassword(pwResult.stdout);
		if (!password) {
			return null;
		}
		return {
			account: account ?? options.account ?? null,
			password,
		};
	}

	if (ctx.platform === "linux") {
		const args = ["lookup", "service", options.service];
		if (options.account) {
			args.push("account", options.account);
		}
		const result = await ctx.execFn("secret-tool", args, { timeoutMs });
		if (result.exitCode !== 0) {
			return null;
		}
		const password = result.stdout.replace(/[\r\n]+$/, "");
		if (!password) {
			return null;
		}
		return {
			account: options.account ?? null,
			password,
		};
	}

	return null;
}

export async function readInternetPasswordEntry(
	ctx: Pick<QuotaProbeContext, "execFn" | "platform" | "skipLiveProbes">,
	options: {
		server: string;
		account?: string;
		timeoutMs?: number;
	},
): Promise<KeychainEntry | null> {
	if (ctx.skipLiveProbes || ctx.platform !== "darwin") {
		return null;
	}

	const timeoutMs = options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
	const baseArgs = ["find-internet-password", "-s", options.server];
	if (options.account) {
		baseArgs.push("-a", options.account);
	}

	const attrResult = await ctx.execFn("security", baseArgs, { timeoutMs });
	if (attrResult.exitCode !== 0) {
		return null;
	}
	const { account } = parseSecurityAttributes(
		`${attrResult.stdout}\n${attrResult.stderr}`,
	);
	const pwResult = await ctx.execFn("security", [...baseArgs, "-w"], {
		timeoutMs,
	});
	if (pwResult.exitCode !== 0) {
		return null;
	}
	const password = decodeSecurityPassword(pwResult.stdout);
	if (!password) {
		return null;
	}
	return {
		account: account ?? options.account ?? null,
		password,
	};
}

export async function readKeychainPassword(
	ctx: Pick<QuotaProbeContext, "execFn" | "platform" | "skipLiveProbes">,
	options: {
		service: string;
		account?: string;
		timeoutMs?: number;
	},
): Promise<string | null> {
	if (ctx.skipLiveProbes) {
		return null;
	}
	if (ctx.platform === "darwin") {
		const timeoutMs = options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
		const args = ["find-generic-password", "-s", options.service];
		if (options.account) {
			args.push("-a", options.account);
		}
		args.push("-w");
		const pwResult = await ctx.execFn("security", args, { timeoutMs });
		if (pwResult.exitCode !== 0) {
			return null;
		}
		const password = decodeSecurityPassword(pwResult.stdout);
		return password || null;
	}
	const entry = await readKeychainEntry(ctx, options);
	return entry?.password ?? null;
}
