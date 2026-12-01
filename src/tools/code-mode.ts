import type { ToolOperation } from "../../shared/types";
import { textOrNull } from "../util";
import { singleLinePreview } from "./content-clean";
import { patchOperations } from "./diff-parse";
import type { ToolCallLike, ToolResultLike } from "./pairing";

export type ToolNormalizerFn = (
	call: ToolCallLike,
	result?: ToolResultLike,
	depth?: number,
) => ToolOperation[];

function skipJsString(
	source: string,
	start: number,
): {
	value: string;
	end: number;
} {
	const quote = source[start];
	let out = "";
	let i = start + 1;
	while (i < source.length) {
		const ch = source[i];
		if (ch === quote) {
			return { value: out, end: i + 1 };
		}
		if (ch === "\\") {
			const next = source[i + 1];
			if (next === undefined) break;
			if (next === "n") out += "\n";
			else if (next === "r") out += "\r";
			else if (next === "t") out += "\t";
			else out += next;
			i += 2;
			continue;
		}
		if (quote === "`" && ch === "$" && source[i + 1] === "{") {
			let depth = 1;
			let j = i + 2;
			while (j < source.length && depth > 0) {
				const inner = source[j];
				if (inner === "'" || inner === '"' || inner === "`") {
					j = skipJsString(source, j).end;
					continue;
				}
				if (inner === "{") depth += 1;
				else if (inner === "}") depth -= 1;
				j += 1;
			}
			out += source.slice(i, j);
			i = j;
			continue;
		}
		out += ch;
		i += 1;
	}
	return { value: out, end: source.length };
}

function skipStringOrComment(source: string, index: number): number | null {
	const ch = source[index];
	if (ch === "'" || ch === '"' || ch === "`") {
		return Math.max(skipJsString(source, index).end, index + 1);
	}
	if (ch === "/" && source[index + 1] === "/") {
		const nl = source.indexOf("\n", index + 2);
		return nl === -1 ? source.length : nl + 1;
	}
	if (ch === "/" && source[index + 1] === "*") {
		const end = source.indexOf("*/", index + 2);
		return end === -1 ? source.length : end + 2;
	}
	return null;
}

/** Replace string literals and comments with spaces while preserving byte offsets. */
function maskJsStringsAndComments(source: string): string {
	let out = "";
	let lastPlain = 0;
	let i = 0;
	while (i < source.length) {
		const skipped = skipStringOrComment(source, i);
		if (skipped !== null) {
			if (i > lastPlain) out += source.slice(lastPlain, i);
			const len = Math.max(skipped - i, 1);
			out += " ".repeat(len);
			i += len;
			lastPlain = i;
			continue;
		}
		i += 1;
	}
	if (lastPlain === 0) return source;
	if (lastPlain < source.length) out += source.slice(lastPlain);
	return out;
}

function skipWsAndComments(source: string, index: number): number {
	let i = index;
	while (i < source.length) {
		const ch = source[i];
		if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
			i += 1;
			continue;
		}
		if (ch === "/" && (source[i + 1] === "/" || source[i + 1] === "*")) {
			const skipped = skipStringOrComment(source, i);
			if (skipped !== null) {
				i = Math.max(skipped, i + 1);
				continue;
			}
		}
		break;
	}
	return i;
}

function findMatchingDelimiter(
	source: string,
	openIndex: number,
	openChar: string,
	closeChar: string,
): number {
	let depth = 1;
	let i = openIndex + 1;
	while (i < source.length) {
		const skipped = skipStringOrComment(source, i);
		if (skipped !== null) {
			i = Math.max(skipped, i + 1);
			continue;
		}
		const ch = source[i];
		if (ch === openChar) depth += 1;
		else if (ch === closeChar) {
			depth -= 1;
			if (depth === 0) return i;
		}
		i += 1;
	}
	return -1;
}

function scanUnknownJsExpr(source: string, index: number): number {
	let i = index;
	let parenDepth = 0;
	let bracketDepth = 0;
	let braceDepth = 0;
	while (i < source.length) {
		const skipped = skipStringOrComment(source, i);
		if (skipped !== null) {
			i = Math.max(skipped, i + 1);
			continue;
		}
		const ch = source[i];
		if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
			if (ch === "," || ch === "}" || ch === "]" || ch === ")") return i;
		}
		if (ch === "(") parenDepth += 1;
		else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
		else if (ch === "[") bracketDepth += 1;
		else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
		else if (ch === "{") braceDepth += 1;
		else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
		i += 1;
	}
	return i;
}

function parseJsValue(
	source: string,
	index: number,
	bindings?: ReadonlyMap<string, unknown>,
	depth = 0,
): { value: unknown; next: number } {
	let i = skipWsAndComments(source, index);
	const ch = source[i];
	if (ch === undefined) return { value: undefined, next: i };
	if (depth > 24) {
		return {
			value: undefined,
			next: Math.max(scanUnknownJsExpr(source, i), i + 1),
		};
	}

	if (ch === "'" || ch === '"' || ch === "`") {
		const str = skipJsString(source, i);
		if (ch === "`" && bindings?.size && str.value.includes("${")) {
			const interpolated = str.value.replaceAll(
				/\$\{([a-zA-Z_$][a-zA-Z0-9_$]*)\}/gu,
				(full, name: string) => {
					const bound = bindings.get(name);
					if (typeof bound === "string" || typeof bound === "number") {
						return String(bound);
					}
					return full;
				},
			);
			return { value: interpolated, next: str.end };
		}
		return { value: str.value, next: str.end };
	}

	if (ch === "{") {
		const record: Record<string, unknown> = {};
		i += 1;
		while (i < source.length) {
			i = skipWsAndComments(source, i);
			const iterStart = i;
			if (source[i] === undefined) break;
			if (source[i] === "}") return { value: record, next: i + 1 };
			if (source[i] === ",") {
				i += 1;
				continue;
			}
			if (source.startsWith("...", i)) {
				i = Math.max(scanUnknownJsExpr(source, i + 3), i + 3);
				continue;
			}
			let key: string | null = null;
			const keyCh = source[i];
			if (keyCh === "'" || keyCh === '"' || keyCh === "`") {
				const parsedKey = skipJsString(source, i);
				key = parsedKey.value;
				i = Math.max(parsedKey.end, iterStart + 1);
			} else if (keyCh && /[a-zA-Z0-9_$]/u.test(keyCh)) {
				const keyStart = i;
				while (i < source.length && /[a-zA-Z0-9_$]/u.test(source[i] ?? "")) {
					i += 1;
				}
				key = source.slice(keyStart, i);
			} else {
				i = Math.max(scanUnknownJsExpr(source, i), iterStart + 1);
				continue;
			}
			i = skipWsAndComments(source, i);
			if (source[i] === ":") {
				const parsedVal = parseJsValue(source, i + 1, bindings, depth + 1);
				record[key] = parsedVal.value;
				i = Math.max(parsedVal.next, iterStart + 1);
			} else {
				record[key] = bindings?.get(key);
				if (source[i] !== undefined && source[i] !== "," && source[i] !== "}") {
					i = Math.max(scanUnknownJsExpr(source, i), iterStart + 1);
				}
			}
			if (i <= iterStart) i = iterStart + 1;
		}
		return { value: record, next: i };
	}

	if (ch === "[") {
		const arr: unknown[] = [];
		i += 1;
		while (i < source.length) {
			i = skipWsAndComments(source, i);
			const iterStart = i;
			if (source[i] === undefined) break;
			if (source[i] === "]") return { value: arr, next: i + 1 };
			if (source[i] === ",") {
				i += 1;
				continue;
			}
			const item = parseJsValue(source, i, bindings, depth + 1);
			arr.push(item.value);
			i = Math.max(item.next, iterStart + 1);
		}
		return { value: arr, next: i };
	}

	const numMatch = source.slice(i).match(/^-?\d+(?:\.\d+)?/u);
	if (numMatch && !/[a-zA-Z_$]/u.test(source[i + numMatch[0].length] ?? "")) {
		return {
			value: Number(numMatch[0]),
			next: i + numMatch[0].length,
		};
	}

	const identMatch = source.slice(i).match(/^[a-zA-Z_$][a-zA-Z0-9_$]*/u);
	if (identMatch) {
		const word = identMatch[0];
		const after = skipWsAndComments(source, i + word.length);
		const boundary = source[after];
		if (
			boundary === undefined ||
			boundary === "," ||
			boundary === "}" ||
			boundary === "]" ||
			boundary === ")"
		) {
			if (word === "true") return { value: true, next: after };
			if (word === "false") return { value: false, next: after };
			if (word === "null" || word === "undefined") {
				return { value: undefined, next: after };
			}
			return { value: bindings?.get(word), next: after };
		}
	}

	const end = Math.max(scanUnknownJsExpr(source, i), i + 1);
	return { value: undefined, next: end };
}

function collectJsConstBindings(
	script: string,
	maskedScript: string,
): Map<string, unknown> {
	const map = new Map<string, unknown>();
	const declPattern = /(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=/gu;
	for (const match of maskedScript.matchAll(declPattern)) {
		const name = match[1];
		if (!name) continue;
		const start = (match.index ?? 0) + match[0].length;
		const { value } = parseJsValue(script, start, map);
		if (value !== undefined) map.set(name, value);
	}
	return map;
}

function pushLoopPairCmds(value: unknown, cmds: string[]): void {
	if (!Array.isArray(value)) return;
	if (
		value.length === 2 &&
		typeof value[0] === "string" &&
		typeof value[1] === "string" &&
		value[1].trim()
	) {
		cmds.push(value[1].trim());
		return;
	}
	for (const item of value) {
		if (Array.isArray(item)) pushLoopPairCmds(item, cmds);
	}
}

function loopCommandCandidates(script: string): string[] {
	const cmds: string[] = [];
	let i = 0;
	while (i < script.length) {
		const skipped = skipStringOrComment(script, i);
		if (skipped !== null) {
			i = Math.max(skipped, i + 1);
			continue;
		}
		if (script[i] === "[") {
			const parsed = parseJsValue(script, i);
			pushLoopPairCmds(parsed.value, cmds);
			i = Math.max(parsed.next, i + 1);
			continue;
		}
		i += 1;
	}
	return cmds;
}

function collectJsToolAliases(maskedScript: string): Map<string, string> {
	const aliases = new Map<string, string>();
	const destructureRe = /(?:const|let|var)\s*\{([^}]+)\}\s*=\s*tools\b/gu;
	for (const match of maskedScript.matchAll(destructureRe)) {
		const body = match[1] ?? "";
		for (const part of body.split(",")) {
			const cleaned = part.trim();
			if (!cleaned) continue;
			const colon = cleaned.indexOf(":");
			if (colon >= 0) {
				const rawName = cleaned.slice(0, colon).trim();
				const localName = cleaned
					.slice(colon + 1)
					.replace(/=.*$/u, "")
					.trim();
				if (rawName && localName) aliases.set(localName, rawName);
			} else {
				const rawName = cleaned.replace(/=.*$/u, "").trim();
				if (rawName) aliases.set(rawName, rawName);
			}
		}
	}
	return aliases;
}

const KNOWN_CODEX_DIRECT_TOOLS = new Set([
	"exec_command",
	"shell_command",
	"write_stdin",
	"apply_patch",
	"web__run",
	"update_plan",
	"read_file",
	"grep_files",
	"list_dir",
	"view_image",
]);

function extractToolCallsFromJs(
	script: string,
	aliases: ReadonlyMap<string, string>,
): Array<{ name: string; argsText: string }> {
	const calls: Array<{ name: string; argsText: string }> = [];
	const pushCall = (name: string, openParen: number): number => {
		const closeParen = findMatchingDelimiter(script, openParen, "(", ")");
		const argsText =
			closeParen !== -1
				? script.slice(openParen + 1, closeParen).trim()
				: script.slice(openParen + 1, openParen + 300).trim();
		calls.push({ name, argsText });
		return closeParen !== -1 ? closeParen + 1 : openParen + 1;
	};

	let i = 0;
	while (i < script.length) {
		const skipped = skipStringOrComment(script, i);
		if (skipped !== null) {
			i = Math.max(skipped, i + 1);
			continue;
		}
		const ch = script[i];
		if (script.startsWith("tools.", i)) {
			const rest = script.slice(i + 6);
			const match = rest.match(/^([a-zA-Z0-9_]+)\s*\(/u);
			if (match?.[1]) {
				const openParen = i + 6 + match[0].length - 1;
				i = pushCall(match[1], openParen);
				continue;
			}
		}
		if (script.startsWith("tools[", i)) {
			const parsedKey = parseJsValue(script, i + 6);
			const afterClose = skipWsAndComments(script, parsedKey.next);
			if (typeof parsedKey.value === "string" && script[afterClose] === "]") {
				const afterBracket = skipWsAndComments(script, afterClose + 1);
				if (script[afterBracket] === "(") {
					i = pushCall(parsedKey.value, afterBracket);
					continue;
				}
			}
		}
		const prevChar = i > 0 ? script[i - 1] : "";
		if (
			ch &&
			/[a-zA-Z_$]/u.test(ch) &&
			(!prevChar || !/[a-zA-Z0-9_$.]/u.test(prevChar))
		) {
			const identMatch = script.slice(i).match(/^([a-zA-Z0-9_]+)\s*\(/u);
			const local = identMatch?.[1];
			if (local) {
				const mapped =
					aliases.get(local) ??
					(KNOWN_CODEX_DIRECT_TOOLS.has(local) ? local : null);
				if (mapped) {
					const openParen = i + identMatch[0].length - 1;
					i = pushCall(mapped, openParen);
					continue;
				}
			}
		}
		i += 1;
	}
	return calls;
}

function unrollArrayLoopOps(
	script: string,
	maskedScript: string,
	callName: string,
	argsText: string,
	bindings: ReadonlyMap<string, unknown>,
	normalizeCall: ToolNormalizerFn,
	errorBadge?: string,
	depth = 0,
): ToolOperation[] {
	const loopMatch =
		maskedScript.match(
			/for\s*\(\s*(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s+of\s+([a-zA-Z_$][a-zA-Z0-9_$]*|\[[^\]]+\])/u,
		) ??
		maskedScript.match(
			/([a-zA-Z_$][a-zA-Z0-9_$]*|\[[^\]]+\])\s*\.\s*map\s*\(\s*(?:async\s*)?\(?\s*([a-zA-Z_$][a-zA-Z0-9_$]*)/u,
		);
	if (!loopMatch) return [];
	const varName = loopMatch[0].startsWith("for") ? loopMatch[1] : loopMatch[2];
	const arrayExprOffset =
		(loopMatch.index ?? 0) +
		(loopMatch[0].startsWith("for")
			? loopMatch[0].lastIndexOf(loopMatch[2] ?? "")
			: 0);
	const arrayExpr = loopMatch[0].startsWith("for")
		? loopMatch[2]
		: loopMatch[1];
	if (!varName || !arrayExpr) return [];

	const itemsValue = arrayExpr.startsWith("[")
		? parseJsValue(script, arrayExprOffset, bindings).value
		: bindings.get(arrayExpr);
	if (!Array.isArray(itemsValue) || !itemsValue.length) return [];
	const varPattern = new RegExp(`\\b${varName}\\b`, "u");
	if (!varPattern.test(argsText)) return [];

	const ops: ToolOperation[] = [];
	for (const entry of itemsValue.slice(0, 20)) {
		if (typeof entry !== "string" && typeof entry !== "number") continue;
		const iterBindings = new Map(bindings);
		iterBindings.set(varName, entry);
		const parsed = parseJsValue(argsText, 0, iterBindings).value;
		const normalized = normalizeCall(
			{
				name: callName,
				input:
					typeof parsed === "string" ||
					(parsed && typeof parsed === "object" && !Array.isArray(parsed))
						? parsed
						: argsText,
			},
			undefined,
			depth + 1,
		).map((op) => (errorBadge ? { ...op, errorBadge } : op));
		ops.push(...normalized);
	}
	return ops;
}

export function embeddedJsOperations(
	script: string,
	normalizeCall: ToolNormalizerFn,
	errorBadge?: string,
	depth = 0,
): ToolOperation[] {
	const maskedScript = maskJsStringsAndComments(script);
	const bindings = collectJsConstBindings(script, maskedScript);
	const aliases = collectJsToolAliases(maskedScript);
	const calls = extractToolCallsFromJs(script, aliases);
	if (calls.length > 0) {
		const ops: ToolOperation[] = [];
		for (const call of calls) {
			if (ops.length >= 30) break;
			const unrolled = unrollArrayLoopOps(
				script,
				maskedScript,
				call.name,
				call.argsText,
				bindings,
				normalizeCall,
				errorBadge,
				depth,
			);
			if (unrolled.length > 0) {
				ops.push(...unrolled);
				continue;
			}
			const parsed = parseJsValue(call.argsText, 0, bindings).value;
			const argObj =
				parsed && typeof parsed === "object" && !Array.isArray(parsed)
					? (parsed as Record<string, unknown>)
					: null;
			if (
				call.name === "exec_command" &&
				!textOrNull(argObj?.cmd) &&
				!textOrNull(argObj?.command)
			) {
				const cmds = loopCommandCandidates(script);
				if (cmds.length > 0) {
					for (const cmd of cmds) {
						if (ops.length >= 30) break;
						const normalizedCmd = normalizeCall(
							{ name: "exec_command", input: { cmd } },
							undefined,
							depth + 1,
						).map((op) => (errorBadge ? { ...op, errorBadge } : op));
						if (normalizedCmd.length > 0) {
							ops.push(...normalizedCmd);
						} else {
							ops.push({
								verb: "command",
								rawName: "exec_command",
								target: singleLinePreview(cmd, 140),
								fullTarget: cmd,
								errorBadge,
								detailKind: "command",
								command: cmd,
							});
						}
					}
					continue;
				}
			}
			const resolvedInput =
				typeof parsed === "string" ? parsed : (argObj ?? call.argsText);
			const normalized = normalizeCall(
				{ name: call.name, input: resolvedInput },
				undefined,
				depth + 1,
			).map((op) => (errorBadge ? { ...op, errorBadge } : op));
			ops.push(...normalized);
		}
		return ops.slice(0, 30);
	}

	if (script.includes("*** Begin Patch")) {
		const patched = patchOperations(script, "apply_patch", errorBadge);
		if (patched.length > 0) return patched.slice(0, 30);
	}

	return [];
}
