import { existsSync, readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
	QuotaAuthSource,
	QuotaCredentialStatus,
	QuotaExtraUsage,
	QuotaFetchStatus,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import { openSafeReadonlyDatabase, tablesIn } from "../platform/sqlite";
import type { QuotaProbeContext, QuotaProviderAdapter } from "./types";

export interface BuildSnapshotFields {
	accountKey?: string;
	credentialStatus: QuotaCredentialStatus;
	fetchStatus: QuotaFetchStatus;
	authSource: QuotaAuthSource;
	planName?: string | null;
	accountLabel?: string | null;
	windows?: QuotaWindow[];
	extraUsage?: QuotaExtraUsage | null;
	resetCreditsCount?: number | null;
	errorCode?: string | null;
	errorMessage?: string | null;
	fetchedAt?: number;
	lastValidAt?: number | null;
	stale?: boolean;
}

export function buildQuotaSnapshot(
	adapter: Pick<QuotaProviderAdapter, "id" | "displayName" | "harnessId">,
	fields: BuildSnapshotFields,
	nowMs: number = Date.now(),
): QuotaProviderSnapshot {
	const fetchedAt = fields.fetchedAt ?? nowMs;
	const isOk =
		fields.fetchStatus === "ok" && fields.credentialStatus === "valid";
	return {
		providerId: adapter.id,
		accountKey: fields.accountKey ?? "default",
		displayName: adapter.displayName,
		harnessId: adapter.harnessId,
		credentialStatus: fields.credentialStatus,
		fetchStatus: fields.fetchStatus,
		authSource: fields.authSource,
		planName: fields.planName ?? null,
		accountLabel: fields.accountLabel ?? null,
		windows: fields.windows ?? [],
		extraUsage: fields.extraUsage ?? null,
		resetCreditsCount: fields.resetCreditsCount ?? null,
		errorCode: fields.errorCode ?? null,
		errorMessage: fields.errorMessage ?? null,
		fetchedAt,
		lastValidAt:
			fields.lastValidAt !== undefined
				? fields.lastValidAt
				: isOk
					? fetchedAt
					: null,
		stale: fields.stale ?? false,
	};
}

export function readManualApiKey(ctx: QuotaProbeContext): string | null {
	const raw = ctx.config.apiKey;
	if (typeof raw !== "string") {
		return null;
	}
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export function readFirstMatchingEnv(
	env: Record<string, string | undefined>,
	keys: string[],
): { key: string; value: string } | null {
	for (const key of keys) {
		const raw = env[key];
		if (typeof raw === "string") {
			const trimmed = raw.trim();
			if (trimmed.length > 0) {
				return { key, value: trimmed };
			}
		}
	}
	return null;
}

export async function readTextFileIfExists(
	filePath: string,
): Promise<string | null> {
	if (!filePath || !existsSync(filePath)) {
		return null;
	}
	try {
		return await readFile(filePath, "utf8");
	} catch {
		return null;
	}
}

export type JsonReadResult<T> =
	| { ok: true; path: string; data: T }
	| { ok: false; reason: "missing" }
	| { ok: false; reason: "parse_error"; path: string; error: string };

export async function readJsonFileIfExists<T = Record<string, unknown>>(
	filePath: string,
): Promise<JsonReadResult<T>> {
	if (!filePath || !existsSync(filePath)) {
		return { ok: false, reason: "missing" };
	}
	try {
		const raw = await readFile(filePath, "utf8");
		const data = JSON.parse(raw) as unknown;
		if (!data || typeof data !== "object" || Array.isArray(data)) {
			return {
				ok: false,
				reason: "parse_error",
				path: filePath,
				error: "Expected a JSON object",
			};
		}
		return { ok: true, path: filePath, data: data as T };
	} catch (err) {
		return {
			ok: false,
			reason: "parse_error",
			path: filePath,
			error: err instanceof Error ? err.message : "Failed to parse JSON",
		};
	}
}

export async function readFirstExistingJson<T = Record<string, unknown>>(
	paths: string[],
): Promise<JsonReadResult<T>> {
	let firstParseError: JsonReadResult<T> | null = null;
	for (const filePath of paths) {
		const res = await readJsonFileIfExists<T>(filePath);
		if (res.ok) {
			return res;
		}
		if (res.reason === "parse_error" && !firstParseError) {
			firstParseError = res;
		}
	}
	return firstParseError ?? { ok: false, reason: "missing" };
}

export type MatchingJsonReadResult<T, R> =
	| { ok: true; path: string; data: T; value: R }
	| { ok: false; reason: "missing" }
	| { ok: false; reason: "parse_error"; path: string; error: string };

export async function readFirstMatchingJson<T = Record<string, unknown>, R = T>(
	paths: string[],
	extract: (data: T, path: string) => R | null | undefined,
): Promise<MatchingJsonReadResult<T, R>> {
	let firstParseError: MatchingJsonReadResult<T, R> | null = null;
	for (const filePath of paths) {
		const res = await readJsonFileIfExists<T>(filePath);
		if (res.ok) {
			const value = extract(res.data, filePath);
			if (value !== null && value !== undefined) {
				return { ok: true, path: filePath, data: res.data, value };
			}
			continue;
		}
		if (res.reason === "parse_error" && !firstParseError) {
			firstParseError = res;
		}
	}
	return firstParseError ?? { ok: false, reason: "missing" };
}

export function stripJsoncComments(raw: string): string {
	const input = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
	let withoutComments = "";
	let inString = false;
	let escaped = false;

	for (let i = 0; i < input.length; i++) {
		const ch = input[i] ?? "";
		const next = input[i + 1] ?? "";

		if (inString) {
			withoutComments += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === "\\") {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}

		if (ch === '"') {
			inString = true;
			withoutComments += ch;
			continue;
		}

		if (ch === "/" && next === "/") {
			i += 2;
			while (i < input.length && input[i] !== "\n" && input[i] !== "\r") {
				i++;
			}
			if (i < input.length) {
				withoutComments += input[i];
			}
			continue;
		}

		if (ch === "/" && next === "*") {
			i += 2;
			while (i < input.length) {
				if (input[i] === "*" && input[i + 1] === "/") {
					i++;
					break;
				}
				i++;
			}
			continue;
		}

		withoutComments += ch;
	}

	// Strip trailing commas before } or ] outside string literals
	let cleaned = "";
	inString = false;
	escaped = false;
	for (let i = 0; i < withoutComments.length; i++) {
		const ch = withoutComments[i] ?? "";
		if (inString) {
			cleaned += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === "\\") {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			cleaned += ch;
			continue;
		}
		if (ch === ",") {
			let j = i + 1;
			while (
				j < withoutComments.length &&
				(withoutComments[j] === " " ||
					withoutComments[j] === "\t" ||
					withoutComments[j] === "\r" ||
					withoutComments[j] === "\n")
			) {
				j++;
			}
			if (withoutComments[j] === "}" || withoutComments[j] === "]") {
				continue;
			}
		}
		cleaned += ch;
	}

	return cleaned;
}

export async function readJsoncFileIfExists<T = Record<string, unknown>>(
	filePath: string,
): Promise<JsonReadResult<T>> {
	if (!filePath || !existsSync(filePath)) {
		return { ok: false, reason: "missing" };
	}
	try {
		const raw = await readFile(filePath, "utf8");
		const data = JSON.parse(stripJsoncComments(raw)) as unknown;
		if (!data || typeof data !== "object" || Array.isArray(data)) {
			return {
				ok: false,
				reason: "parse_error",
				path: filePath,
				error: "Expected a JSON object",
			};
		}
		return { ok: true, path: filePath, data: data as T };
	} catch (err) {
		return {
			ok: false,
			reason: "parse_error",
			path: filePath,
			error: err instanceof Error ? err.message : "Failed to parse JSONC",
		};
	}
}

export async function readFirstExistingJsonc<T = Record<string, unknown>>(
	paths: string[],
): Promise<JsonReadResult<T>> {
	let firstParseError: JsonReadResult<T> | null = null;
	for (const filePath of paths) {
		const res = await readJsoncFileIfExists<T>(filePath);
		if (res.ok) {
			return res;
		}
		if (res.reason === "parse_error" && !firstParseError) {
			firstParseError = res;
		}
	}
	return firstParseError ?? { ok: false, reason: "missing" };
}

export function decodeVscdbValue(raw: unknown): string | null {
	if (typeof raw === "string") {
		return raw;
	}
	if (raw instanceof Uint8Array) {
		if (raw.length === 0) {
			return null;
		}
		// Check for UTF-16LE heuristic (BOM or NUL at odd positions)
		const hasUtf16LeBom = raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe;
		const looksUtf16Le =
			hasUtf16LeBom ||
			(raw.length >= 4 && raw[1] === 0 && raw[3] === 0 && raw[0] !== 0);
		if (looksUtf16Le) {
			const offset = hasUtf16LeBom ? 2 : 0;
			return new TextDecoder("utf-16le")
				.decode(raw.subarray(offset))
				.replace(/\0+$/, "");
		}
		return new TextDecoder("utf-8").decode(raw).replace(/\0+$/, "");
	}
	return null;
}

export function readVscdbItemValues(
	dbPath: string,
	keys: string[],
): Record<string, string> {
	const result: Record<string, string> = {};
	if (!dbPath || !existsSync(dbPath) || keys.length === 0) {
		return result;
	}
	const handle = openSafeReadonlyDatabase(dbPath);
	if (!handle) {
		return result;
	}
	try {
		const tables = tablesIn(handle.db);
		if (!tables.has("ItemTable")) {
			return result;
		}
		const placeholders = keys.map(() => "?").join(", ");
		const rows = handle.db
			.query<{ key: string; value: unknown }, string[]>(
				`SELECT key, value FROM ItemTable WHERE key IN (${placeholders})`,
			)
			.all(...keys);
		for (const row of rows) {
			const decoded = decodeVscdbValue(row.value);
			if (decoded !== null) {
				result[row.key] = decoded;
			}
		}
		return result;
	} catch {
		return result;
	} finally {
		handle.close();
	}
}

export function decodeJwtClaims(token: string): Record<string, unknown> | null {
	const parts = token.split(".");
	if (parts.length < 2 || !parts[1]) {
		return null;
	}
	try {
		const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
		const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
		const json = Buffer.from(padded, "base64").toString("utf8");
		const parsed = JSON.parse(json) as unknown;
		return parsed && typeof parsed === "object"
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

export function parseDotEnv(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) {
			continue;
		}
		const clean = line.startsWith("export ") ? line.slice(7).trim() : line;
		const eqIdx = clean.indexOf("=");
		if (eqIdx <= 0) {
			continue;
		}
		const key = clean.slice(0, eqIdx).trim();
		let val = clean.slice(eqIdx + 1).trim();
		if (
			(val.startsWith('"') && val.endsWith('"')) ||
			(val.startsWith("'") && val.endsWith("'"))
		) {
			val = val.slice(1, -1);
		}
		if (key) {
			out[key] = val;
		}
	}
	return out;
}

export function parseSimpleToml(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	let section = "";
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) {
			continue;
		}
		const secMatch = /^\[([^\]]+)\]$/.exec(line);
		if (secMatch?.[1]) {
			section = secMatch[1].trim();
			continue;
		}
		const eqIdx = line.indexOf("=");
		if (eqIdx <= 0) {
			continue;
		}
		const key = line.slice(0, eqIdx).trim();
		let val = line.slice(eqIdx + 1).trim();
		// Strip trailing unquoted comments
		if (val.startsWith('"')) {
			const endQuote = val.indexOf('"', 1);
			if (endQuote > 0) {
				val = val.slice(1, endQuote);
			}
		} else if (val.startsWith("'")) {
			const endQuote = val.indexOf("'", 1);
			if (endQuote > 0) {
				val = val.slice(1, endQuote);
			}
		} else {
			const commentIdx = val.indexOf("#");
			if (commentIdx >= 0) {
				val = val.slice(0, commentIdx).trim();
			}
		}
		if (key && val) {
			out[key] = val;
			if (section) {
				out[`${section}.${key}`] = val;
			}
		}
	}
	return out;
}

export function parseGhHostsYaml(
	text: string,
	targetHost = "github.com",
): string | null {
	let inHostBlock = false;
	let hostIndent = -1;
	let inUsersBlock = false;
	let usersIndent = -1;
	let currentUser: string | null = null;
	let currentUserIndent = -1;
	let activeUser: string | null = null;
	let directToken: string | null = null;
	const userTokens = new Map<string, string>();

	for (const rawLine of text.split(/\r?\n/)) {
		if (!rawLine.trim() || rawLine.trim().startsWith("#")) {
			continue;
		}
		const indent = rawLine.length - rawLine.trimStart().length;
		const trimmed = rawLine.trim();
		if (indent === 0 || (inHostBlock && indent <= hostIndent)) {
			const hostMatch = /^["']?([^"':\s]+)["']?:\s*$/.exec(trimmed);
			if (hostMatch?.[1]) {
				inHostBlock = hostMatch[1] === targetHost;
				hostIndent = indent;
				inUsersBlock = false;
				usersIndent = -1;
				currentUser = null;
				currentUserIndent = -1;
				continue;
			}
			inHostBlock = false;
			inUsersBlock = false;
			currentUser = null;
		}
		if (!inHostBlock) {
			continue;
		}

		if (inUsersBlock && indent <= usersIndent) {
			inUsersBlock = false;
			usersIndent = -1;
			currentUser = null;
			currentUserIndent = -1;
		}

		if (inUsersBlock) {
			if (currentUser !== null && indent <= currentUserIndent) {
				currentUser = null;
				currentUserIndent = -1;
			}
			if (currentUser === null) {
				const userHeader = /^["']?([^"':\s]+)["']?:\s*$/.exec(trimmed);
				if (userHeader?.[1]) {
					currentUser = userHeader[1];
					currentUserIndent = indent;
					continue;
				}
			} else {
				const tokenMatch = /^oauth_token:\s*["']?([^"'\s#]+)["']?/.exec(
					trimmed,
				);
				if (tokenMatch?.[1]) {
					userTokens.set(currentUser, tokenMatch[1]);
				}
				continue;
			}
		}

		if (/^users:\s*$/.test(trimmed)) {
			inUsersBlock = true;
			usersIndent = indent;
			currentUser = null;
			currentUserIndent = -1;
			continue;
		}

		const activeUserMatch = /^user:\s*["']?([^"'\s#]+)["']?/.exec(trimmed);
		if (activeUserMatch?.[1]) {
			activeUser = activeUserMatch[1];
			continue;
		}

		const tokenMatch = /^oauth_token:\s*["']?([^"'\s#]+)["']?/.exec(trimmed);
		if (tokenMatch?.[1]) {
			directToken = tokenMatch[1];
		}
	}

	if (directToken) {
		return directToken;
	}
	if (activeUser && userTokens.has(activeUser)) {
		return userTokens.get(activeUser) ?? null;
	}
	for (const tok of userTokens.values()) {
		if (tok) {
			return tok;
		}
	}
	return null;
}

export function decodeHtmlEntities(input: string): string {
	return input
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&#39;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&")
		.replace(/&#(\d+);/g, (_, code) =>
			String.fromCodePoint(Number.parseInt(code, 10)),
		);
}

export function findLatestJetBrainsQuotaXml(dirs: string[]): string | null {
	let bestPath: string | null = null;
	let bestMtime = -1;

	const checkCandidate = (xmlPath: string) => {
		if (!existsSync(xmlPath)) {
			return;
		}
		try {
			const st = statSync(xmlPath);
			if (st.isFile() && st.mtimeMs > bestMtime) {
				bestMtime = st.mtimeMs;
				bestPath = xmlPath;
			}
		} catch {
			// Ignore unreadable files
		}
	};

	for (const rootDir of dirs) {
		if (!rootDir || !existsSync(rootDir)) {
			continue;
		}
		// Check direct options/
		checkCandidate(join(rootDir, "options", "AIAssistantQuotaManager2.xml"));
		let entries: string[] = [];
		try {
			entries = readdirSync(rootDir);
		} catch {
			continue;
		}
		for (const entry of entries) {
			const productDir = join(rootDir, entry);
			checkCandidate(
				join(productDir, "options", "AIAssistantQuotaManager2.xml"),
			);
			try {
				if (statSync(productDir).isDirectory()) {
					for (const sub of readdirSync(productDir)) {
						checkCandidate(
							join(productDir, sub, "options", "AIAssistantQuotaManager2.xml"),
						);
					}
				}
			} catch {
				// Ignore non-dir or permission issues
			}
		}
	}

	return bestPath;
}
