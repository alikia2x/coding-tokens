import type { ToolCommandKind } from "../../shared/types";
import {
	inferLanguageFromPath,
	shortenDisplayPath,
	singleLinePreview,
} from "./content-clean";
import { numField, strField } from "./pairing";

function pathBase(value: string): string {
	const idx = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
	return idx >= 0 ? value.slice(idx + 1) : value;
}

export function unwrapShellWrapper(args: readonly string[]): string | null {
	if (args.length < 2) return null;
	const exe = pathBase(args[0] ?? "").toLowerCase();
	if (
		(exe === "bash" || exe === "sh" || exe === "zsh") &&
		(args[1] === "-c" || args[1] === "-lc") &&
		args[2]
	) {
		return args.slice(2).join(" ").trim() || null;
	}
	if (
		(exe === "pwsh" || exe === "powershell" || exe === "powershell.exe") &&
		args.length >= 3
	) {
		const cmdIdx = args.findIndex((a) => /^-c(?:ommand)?$/iu.test(a));
		if (cmdIdx >= 0 && args[cmdIdx + 1]) {
			return (
				args
					.slice(cmdIdx + 1)
					.join(" ")
					.trim() || null
			);
		}
	}
	if (exe === "cmd" || exe === "cmd.exe") {
		const cmdIdx = args.findIndex((a) => /^\/c$/iu.test(a));
		if (cmdIdx >= 0 && args[cmdIdx + 1]) {
			return (
				args
					.slice(cmdIdx + 1)
					.join(" ")
					.trim() || null
			);
		}
	}
	return null;
}

export function commandString(
	obj: Record<string, unknown> | null,
	rawText: string | null,
): string | null {
	const direct = strField(obj, rawText, [
		"CommandLine",
		"command_line",
		"command",
		"cmd",
	]);
	if (direct) {
		const args = Array.isArray(obj?.args)
			? obj.args
					.filter((arg): arg is string => typeof arg === "string")
					.join(" ")
			: "";
		return args ? `${direct} ${args}` : direct;
	}
	const cmdArr = Array.isArray(obj?.command)
		? obj.command
		: Array.isArray(obj?.cmd)
			? obj.cmd
			: null;
	if (cmdArr) {
		const parts = cmdArr.filter(
			(part): part is string => typeof part === "string",
		);
		const unwrapped = unwrapShellWrapper(parts);
		if (unwrapped) return unwrapped;
		const joined = parts.join(" ").trim();
		if (joined) return joined;
	}
	return null;
}

export function splitShellStatements(script: string): string[] {
	const lines = script.split(/\r?\n/u);
	const statements: string[] = [];
	let current: string[] = [];
	let heredocEnd: string | null = null;
	let quote: "'" | '"' | null = null;

	const flush = () => {
		const joined = current.join("\n").trim();
		current = [];
		if (joined && !joined.startsWith("#")) statements.push(joined);
	};

	for (const line of lines) {
		if (heredocEnd !== null) {
			if (line.trim() === heredocEnd) {
				heredocEnd = null;
				flush();
			}
			continue;
		}
		current.push(line);
		for (let i = 0; i < line.length; i += 1) {
			const ch = line[i];
			if (quote) {
				if (ch === "\\" && quote === '"') {
					i += 1;
					continue;
				}
				if (ch === quote) quote = null;
			} else if (ch === "'" || ch === '"') {
				quote = ch;
			}
		}
		if (quote !== null) continue;

		const heredoc = line.match(/<<[-~]?\s*(['"]?)([A-Za-z0-9_]+)\1\s*$/u);
		if (heredoc?.[2]) {
			heredocEnd = heredoc[2];
			continue;
		}
		if (/\\\s*$/u.test(line)) continue;
		flush();
		if (statements.length >= 15) break;
	}
	flush();
	return statements;
}

function formatDurationMs(ms: number): string {
	if (ms >= 60_000) {
		const mins = Math.round((ms / 60_000) * 10) / 10;
		return `${mins}m`;
	}
	if (ms >= 1000) {
		const secs = Math.round((ms / 1000) * 10) / 10;
		return `${secs}s`;
	}
	return `${ms}ms`;
}

export function resolveCommandTarget(
	rawName: string,
	obj: Record<string, unknown> | null,
	rawText: string | null,
): { target: string; fullTarget?: string; meta?: string } {
	if (rawName === "sleep" || rawName === "wait") {
		const ms = numField(obj, rawText, ["duration_ms", "durationMs", "ms"]);
		if (ms !== null) {
			return { target: `${rawName} ${formatDurationMs(ms)}` };
		}
	}
	const cmd = commandString(obj, rawText);
	const summary = strField(obj, rawText, [
		"toolSummary",
		"completion_summary",
		"description",
		"title",
		"Action",
	]);
	if (cmd) {
		return {
			target: singleLinePreview(cmd, 140),
			fullTarget: cmd,
			meta: summary && summary.length <= 48 ? summary : undefined,
		};
	}
	if (rawName === "write_stdin") {
		const chars = strField(obj, rawText, ["chars"]);
		if (chars) return { target: singleLinePreview(chars, 80) };
	}
	const numId = numField(obj, rawText, ["session_id", "cell_id"]);
	const idVal =
		strField(obj, rawText, [
			"TaskId",
			"CommandId",
			"job_id",
			"shell_id",
			"task_id",
			"taskId",
			"cell_id",
			"id",
		]) ?? (numId !== null ? `#${numId}` : null);
	const codeSnippet = strField(obj, rawText, ["code", "script"]);
	const fallback =
		summary ??
		idVal ??
		(codeSnippet ? singleLinePreview(codeSnippet, 120) : null) ??
		(rawText && !rawText.trimStart().startsWith("{")
			? singleLinePreview(rawText, 120)
			: rawName);
	return { target: fallback };
}

function tokenizeShell(command: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let quote: "'" | '"' | null = null;
	let hasToken = false;

	for (let i = 0; i < command.length; i += 1) {
		const ch = command[i] ?? "";
		if (quote) {
			if (ch === "\\" && quote === '"' && i + 1 < command.length) {
				current += command[i + 1];
				i += 1;
				continue;
			}
			if (ch === quote) {
				quote = null;
				continue;
			}
			current += ch;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			hasToken = true;
			continue;
		}
		if (ch === "\\" && i + 1 < command.length) {
			current += command[i + 1];
			hasToken = true;
			i += 1;
			continue;
		}
		if (/\s/u.test(ch)) {
			if (hasToken || current.length > 0) {
				tokens.push(current);
				current = "";
				hasToken = false;
			}
			continue;
		}
		if (ch === "|" || ch === "&") {
			if (hasToken || current.length > 0) {
				tokens.push(current);
				current = "";
				hasToken = false;
			}
			if (command[i + 1] === ch) {
				tokens.push(ch + ch);
				i += 1;
			} else {
				tokens.push(ch);
			}
			continue;
		}
		current += ch;
		hasToken = true;
	}
	if (hasToken || current.length > 0) {
		tokens.push(current);
	}
	return tokens;
}

function splitTopLevelTokens(
	tokens: readonly string[],
	separator: "&&" | "|",
): string[][] {
	const segments: string[][] = [];
	let cur: string[] = [];
	for (const tok of tokens) {
		if (tok === separator) {
			if (cur.length > 0) segments.push(cur);
			cur = [];
		} else {
			cur.push(tok);
		}
	}
	if (cur.length > 0) segments.push(cur);
	return segments;
}

const TRAILING_FORMATTERS = new Set([
	"head",
	"tail",
	"cat",
	"nl",
	"sed",
	"awk",
	"wc",
	"sort",
	"uniq",
	"cut",
	"tr",
	"less",
	"more",
]);

function stripEnvPrefix(tokens: readonly string[]): string[] {
	let idx = 0;
	while (idx < tokens.length) {
		const tok = tokens[idx] ?? "";
		if (tok === "env") {
			idx += 1;
			continue;
		}
		if (/^[A-Za-z_][A-Za-z0-9_]*=.*/u.test(tok)) {
			idx += 1;
			continue;
		}
		break;
	}
	return tokens.slice(idx);
}

function parseSedRange(
	expr: string,
): { startLine?: number; endLine?: number } | null {
	const rangeMatch = expr.match(/^(\d+)\s*,\s*(\d+)p$/u);
	if (rangeMatch?.[1] && rangeMatch[2]) {
		return {
			startLine: Number(rangeMatch[1]),
			endLine: Number(rangeMatch[2]),
		};
	}
	const singleMatch = expr.match(/^(\d+)p$/u);
	if (singleMatch?.[1]) {
		const line = Number(singleMatch[1]);
		return { startLine: line, endLine: line };
	}
	return null;
}

function firstPositionalArgs(
	args: readonly string[],
	flagsWithValue: ReadonlySet<string>,
): string[] {
	const positionals: string[] = [];
	for (let i = 0; i < args.length; i += 1) {
		const tok = args[i] ?? "";
		if (tok === "--") {
			positionals.push(...args.slice(i + 1));
			break;
		}
		if (tok.startsWith("-")) {
			if (flagsWithValue.has(tok) && i + 1 < args.length) {
				i += 1;
			}
			continue;
		}
		positionals.push(tok);
	}
	return positionals;
}

export interface ShellSemanticInfo {
	commandKind: ToolCommandKind;
	cwd?: string;
	filePath?: string;
	startLine?: number;
	endLine?: number;
	lineRange?: string;
	language?: string;
	query?: string;
	scope?: string;
}

/**
 * Classifies a shell command string following Codex `parse_command` conventions:
 * unwraps `bash -lc`, extracts leading `cd dir && ...`, strips trailing formatting
 * pipes (`| head`, `| sed -n`, `| nl`), and identifies read/search/list/test/build/git.
 */
export function analyzeShellCommand(command: string): ShellSemanticInfo {
	const trimmed = command.trim();
	if (!trimmed) return { commandKind: "shell" };

	let tokens = tokenizeShell(trimmed);
	const unwrapped = unwrapShellWrapper(tokens);
	if (unwrapped) {
		tokens = tokenizeShell(unwrapped);
	}

	const andSegments = splitTopLevelTokens(tokens, "&&");
	let extractedCwd: string | undefined;
	const workSegments: string[][] = [];

	for (const seg of andSegments) {
		const cleanSeg = stripEnvPrefix(seg);
		if (
			(cleanSeg[0] === "cd" || cleanSeg[0] === "pushd") &&
			cleanSeg[1] &&
			andSegments.length > 1
		) {
			extractedCwd = shortenDisplayPath(cleanSeg[1]);
			continue;
		}
		if (cleanSeg.length > 0) workSegments.push(cleanSeg);
	}

	const primaryTokens = workSegments[0] ?? stripEnvPrefix(tokens);
	const pipeSegments = splitTopLevelTokens(primaryTokens, "|");

	// Capture trailing pipe line range (e.g., `nl -ba foo.ts | sed -n '1,80p'`)
	let pipeRange: { startLine?: number; endLine?: number } | null = null;
	if (pipeSegments.length > 1) {
		for (let i = 1; i < pipeSegments.length; i += 1) {
			const pipeToks = stripEnvPrefix(pipeSegments[i] ?? []);
			const pipeCmd = pathBase(pipeToks[0] ?? "").toLowerCase();
			if (pipeCmd === "sed") {
				for (let j = 1; j < pipeToks.length; j += 1) {
					const parsed = parseSedRange(pipeToks[j] ?? "");
					if (parsed) pipeRange = parsed;
				}
			} else if (pipeCmd === "head") {
				const nArg = pipeToks.find((t, idx) => idx > 0 && /^-?\d+$/u.test(t));
				const nVal =
					pipeToks.includes("-n") && pipeToks[pipeToks.indexOf("-n") + 1]
						? Number(pipeToks[pipeToks.indexOf("-n") + 1])
						: nArg
							? Math.abs(Number(nArg))
							: undefined;
				if (nVal && Number.isFinite(nVal)) {
					pipeRange = { startLine: 1, endLine: nVal };
				}
			}
		}
	}

	// Only strip trailing pipes when every downstream stage is a display formatter.
	const downstreamAllFormatters =
		pipeSegments.length > 1 &&
		pipeSegments
			.slice(1)
			.every((seg) =>
				TRAILING_FORMATTERS.has(
					pathBase(stripEnvPrefix(seg)[0] ?? "").toLowerCase(),
				),
			);

	const headSeg = stripEnvPrefix(
		downstreamAllFormatters || pipeSegments.length === 1
			? (pipeSegments[0] ?? primaryTokens)
			: primaryTokens,
	);
	const cmdName = pathBase(headSeg[0] ?? "").toLowerCase();
	const args = headSeg.slice(1);
	const cwdPart = extractedCwd ? { cwd: extractedCwd } : {};

	// 1. File reads: cat, bat, nl, head, tail, sed -n, less, more, Get-Content
	if (
		cmdName === "cat" ||
		cmdName === "bat" ||
		cmdName === "nl" ||
		cmdName === "less" ||
		cmdName === "more" ||
		cmdName === "get-content"
	) {
		const positionals = firstPositionalArgs(
			args,
			new Set(["-b", "-s", "-v", "-w", "-n"]),
		).filter((p) => !p.startsWith(">") && !p.startsWith("<"));
		const rawFile = positionals[0];
		const filePath = rawFile ? shortenDisplayPath(rawFile) : undefined;
		const language = inferLanguageFromPath(rawFile);
		const lineRange =
			pipeRange?.startLine !== undefined && pipeRange.endLine !== undefined
				? `L${pipeRange.startLine}-${pipeRange.endLine}`
				: pipeRange?.startLine !== undefined
					? `L${pipeRange.startLine}`
					: undefined;
		return {
			commandKind: "read",
			...cwdPart,
			...(filePath ? { filePath } : {}),
			...(pipeRange?.startLine !== undefined
				? { startLine: pipeRange.startLine }
				: {}),
			...(pipeRange?.endLine !== undefined
				? { endLine: pipeRange.endLine }
				: {}),
			...(lineRange ? { lineRange } : {}),
			...(language ? { language } : {}),
		};
	}

	if (cmdName === "head" || cmdName === "tail") {
		let lineCount: number | undefined;
		const positionals: string[] = [];
		for (let i = 0; i < args.length; i += 1) {
			const tok = args[i] ?? "";
			if ((tok === "-n" || tok === "-c") && args[i + 1]) {
				if (tok === "-n") {
					const num = Number(args[i + 1]?.replace(/^\+/u, ""));
					if (Number.isFinite(num)) lineCount = num;
				}
				i += 1;
				continue;
			}
			const shortNum = tok.match(/^-[nc](\d+)$/u);
			if (shortNum?.[1]) {
				if (tok.startsWith("-n")) lineCount = Number(shortNum[1]);
				continue;
			}
			const bareNum = tok.match(/^-(\d+)$/u);
			if (bareNum?.[1]) {
				lineCount = Number(bareNum[1]);
				continue;
			}
			if (!tok.startsWith("-")) positionals.push(tok);
		}
		const rawFile = positionals[0];
		const filePath = rawFile ? shortenDisplayPath(rawFile) : undefined;
		const startLine = cmdName === "head" && lineCount ? 1 : undefined;
		const endLine = cmdName === "head" && lineCount ? lineCount : undefined;
		const lineRange =
			startLine !== undefined && endLine !== undefined
				? `L${startLine}-${endLine}`
				: undefined;
		return {
			commandKind: "read",
			...cwdPart,
			...(filePath ? { filePath } : {}),
			...(startLine !== undefined ? { startLine } : {}),
			...(endLine !== undefined ? { endLine } : {}),
			...(lineRange ? { lineRange } : {}),
			...(inferLanguageFromPath(rawFile)
				? { language: inferLanguageFromPath(rawFile) }
				: {}),
		};
	}

	if (cmdName === "sed" && args.includes("-n")) {
		let parsedRange: { startLine?: number; endLine?: number } | null = null;
		const positionals: string[] = [];
		for (let i = 0; i < args.length; i += 1) {
			const tok = args[i] ?? "";
			if (tok === "-e" && args[i + 1]) {
				parsedRange ??= parseSedRange(args[i + 1] ?? "");
				i += 1;
				continue;
			}
			if (tok.startsWith("-")) continue;
			const maybeRange = parseSedRange(tok);
			if (!parsedRange && maybeRange) {
				parsedRange = maybeRange;
			} else {
				positionals.push(tok);
			}
		}
		const rawFile = positionals[0];
		const filePath = rawFile ? shortenDisplayPath(rawFile) : undefined;
		const startLine = parsedRange?.startLine ?? pipeRange?.startLine;
		const endLine = parsedRange?.endLine ?? pipeRange?.endLine;
		const lineRange =
			startLine !== undefined && endLine !== undefined
				? `L${startLine}-${endLine}`
				: startLine !== undefined
					? `L${startLine}`
					: undefined;
		return {
			commandKind: "read",
			...cwdPart,
			...(filePath ? { filePath } : {}),
			...(startLine !== undefined ? { startLine } : {}),
			...(endLine !== undefined ? { endLine } : {}),
			...(lineRange ? { lineRange } : {}),
			...(inferLanguageFromPath(rawFile)
				? { language: inferLanguageFromPath(rawFile) }
				: {}),
		};
	}

	// 2. Search commands: rg, grep, egrep, fgrep, ag, ack, git grep, Select-String
	if (
		cmdName === "rg" ||
		cmdName === "grep" ||
		cmdName === "egrep" ||
		cmdName === "fgrep" ||
		cmdName === "ag" ||
		cmdName === "ack" ||
		cmdName === "select-string" ||
		(cmdName === "git" && args[0] === "grep")
	) {
		const searchArgs = cmdName === "git" ? args.slice(1) : args;
		let query: string | undefined;
		const positionals: string[] = [];
		const valueFlags = new Set([
			"-e",
			"-f",
			"-g",
			"--glob",
			"-t",
			"--type",
			"-T",
			"--type-not",
			"-m",
			"--max-count",
			"-A",
			"-B",
			"-C",
			"--context",
			"--include",
			"--exclude",
			"--exclude-dir",
		]);
		for (let i = 0; i < searchArgs.length; i += 1) {
			const tok = searchArgs[i] ?? "";
			if (tok === "--") {
				positionals.push(...searchArgs.slice(i + 1));
				break;
			}
			if (tok === "-e" && searchArgs[i + 1]) {
				query ??= searchArgs[i + 1];
				i += 1;
				continue;
			}
			if (tok.startsWith("-")) {
				if (valueFlags.has(tok) && i + 1 < searchArgs.length) {
					i += 1;
				}
				continue;
			}
			positionals.push(tok);
		}
		query ??= positionals.shift();
		const scope = positionals[0]
			? shortenDisplayPath(positionals[0])
			: undefined;
		return {
			commandKind: "search",
			...cwdPart,
			...(query ? { query } : {}),
			...(scope ? { scope } : {}),
		};
	}

	// 3. Listing / file discovery commands: fd, fdfind, find, ls, ll, eza, exa, tree
	if (
		cmdName === "ls" ||
		cmdName === "ll" ||
		cmdName === "eza" ||
		cmdName === "exa" ||
		cmdName === "tree" ||
		cmdName === "fd" ||
		cmdName === "fdfind" ||
		cmdName === "find"
	) {
		const positionals = firstPositionalArgs(
			args,
			new Set([
				"-L",
				"-d",
				"--maxdepth",
				"-maxdepth",
				"-t",
				"--type",
				"-e",
				"--extension",
				"-name",
				"-iname",
			]),
		);
		let query: string | undefined;
		let scope: string | undefined;
		if (cmdName === "fd" || cmdName === "fdfind") {
			if (positionals.length >= 2) {
				query = positionals[0];
				scope = positionals[1] ? shortenDisplayPath(positionals[1]) : undefined;
			} else if (positionals[0]) {
				if (positionals[0].includes("/") || positionals[0] === ".") {
					scope = shortenDisplayPath(positionals[0]);
				} else {
					query = positionals[0];
				}
			}
		} else if (cmdName === "find") {
			scope = positionals[0] ? shortenDisplayPath(positionals[0]) : undefined;
			const nameIdx = args.findIndex((a) => a === "-name" || a === "-iname");
			if (nameIdx >= 0 && args[nameIdx + 1]) query = args[nameIdx + 1];
		} else {
			scope = positionals[0] ? shortenDisplayPath(positionals[0]) : undefined;
		}
		return {
			commandKind: "list",
			...cwdPart,
			...(query ? { query } : {}),
			...(scope ? { scope } : {}),
		};
	}

	// 4. Git commands
	if (cmdName === "git") {
		return { commandKind: "git", ...cwdPart };
	}

	// 5. Test & Build runners
	const normalizedBody = headSeg.join(" ").toLowerCase();
	if (
		/\b(?:bun|npm|pnpm|yarn|cargo|go|uv|poetry)\s+test\b|\b(?:vitest|jest|pytest|mocha|ava|tap|phpunit|rspec)\b|\b(?:npm|pnpm|yarn|bun)\s+run\s+(?:test|unit|e2e)\b/u.test(
			normalizedBody,
		)
	) {
		return { commandKind: "test", ...cwdPart };
	}

	if (
		/\b(?:tsc|biome|eslint|prettier|vite|webpack|esbuild|rollup|turbo|nx|make|cmake|ninja)\b|\b(?:bun|npm|pnpm|yarn|cargo|go)\s+(?:run\s+)?(?:build|check|typecheck|lint|fmt|format|vet|compile)\b/u.test(
			normalizedBody,
		)
	) {
		return { commandKind: "build", ...cwdPart };
	}

	return { commandKind: "shell", ...cwdPart };
}
