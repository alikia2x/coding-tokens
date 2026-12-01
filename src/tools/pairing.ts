import type { ToolCategory } from "../transcripts/shared";
import { objectOrEmpty, textOrNull } from "../util";

export interface ToolCallLike {
	name?: string | null;
	input?: unknown;
	category?: ToolCategory | null;
	status?: string | null;
}

export interface ToolResultLike {
	output?: unknown;
	text?: string | null;
	status?: string | null;
}

export interface PairedTool<T> {
	call: T;
	results: T[];
}

interface OpenCursor<T> {
	list: Array<PairedTool<T>>;
	index: number;
}

function consumeNextOpen<T>(
	cursor: OpenCursor<T> | undefined,
): PairedTool<T> | undefined {
	if (!cursor) return undefined;
	while (cursor.index < cursor.list.length) {
		const candidate = cursor.list[cursor.index];
		if (candidate && candidate.results.length === 0) {
			return candidate;
		}
		cursor.index += 1;
	}
	return undefined;
}

export function pairToolItems<
	T extends { kind: string; turnId: string; toolCallId?: string | null },
>(items: readonly T[]): Array<PairedTool<T>> {
	const pairs: Array<PairedTool<T>> = [];
	const byCallId = new Map<string, PairedTool<T>[]>();
	const openIdlessByTurn = new Map<string, OpenCursor<T>>();
	const openByTurn = new Map<string, OpenCursor<T>>();
	const openStack: Array<PairedTool<T>> = [];

	for (const item of items) {
		if (item.kind === "tool_call") {
			const pair: PairedTool<T> = { call: item, results: [] };
			pairs.push(pair);
			openStack.push(pair);
			let turnCursor = openByTurn.get(item.turnId);
			if (!turnCursor) {
				turnCursor = { list: [], index: 0 };
				openByTurn.set(item.turnId, turnCursor);
			}
			turnCursor.list.push(pair);

			if (item.toolCallId) {
				let list = byCallId.get(item.toolCallId);
				if (!list) {
					list = [];
					byCallId.set(item.toolCallId, list);
				}
				list.push(pair);
			} else {
				let idlessCursor = openIdlessByTurn.get(item.turnId);
				if (!idlessCursor) {
					idlessCursor = { list: [], index: 0 };
					openIdlessByTurn.set(item.turnId, idlessCursor);
				}
				idlessCursor.list.push(pair);
			}
			continue;
		}
		if (item.kind !== "tool_result") continue;

		// Pass 1: exact callId match (FIFO for repeated IDs, or attach multi-chunk output to latest matching ID).
		if (item.toolCallId) {
			const candidates = byCallId.get(item.toolCallId);
			if (candidates?.length) {
				const openMatch = candidates.find((pair) => pair.results.length === 0);
				const target = openMatch ?? candidates.at(-1);
				target?.results.push(item);
				continue;
			}
		}

		// Pass 2: ID-less result -> earliest open ID-less call in same turn.
		const sameTurnIdless = consumeNextOpen(openIdlessByTurn.get(item.turnId));
		if (sameTurnIdless) {
			sameTurnIdless.results.push(item);
			continue;
		}

		// Pass 3: earliest open call in same turn.
		const sameTurnOpen = consumeNextOpen(openByTurn.get(item.turnId));
		if (sameTurnOpen) {
			sameTurnOpen.results.push(item);
			continue;
		}

		// Pass 4: LIFO open call across earlier turns, or orphan result.
		let anyOpen: PairedTool<T> | undefined;
		while (openStack.length > 0) {
			const candidate = openStack[openStack.length - 1];
			if (candidate && candidate.results.length === 0) {
				anyOpen = candidate;
				break;
			}
			openStack.pop();
		}
		if (anyOpen) {
			anyOpen.results.push(item);
		} else {
			pairs.push({ call: item, results: [item] });
		}
	}

	return pairs;
}

export function parseInput(input: unknown): {
	obj: Record<string, unknown> | null;
	rawText: string | null;
} {
	if (input === null || input === undefined) {
		return { obj: null, rawText: null };
	}
	if (typeof input === "string") {
		const trimmed = input.trim();
		if (trimmed.startsWith("{")) {
			try {
				const parsed: unknown = JSON.parse(trimmed);
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					return { obj: parsed as Record<string, unknown>, rawText: input };
				}
			} catch {}
		}
		return { obj: null, rawText: input };
	}
	if (typeof input === "object" && !Array.isArray(input)) {
		return {
			obj: input as Record<string, unknown>,
			rawText: JSON.stringify(input, null, 2),
		};
	}
	return { obj: null, rawText: String(input) };
}

export function parseOutputObject(
	output: unknown,
): Record<string, unknown> | null {
	if (output && typeof output === "object" && !Array.isArray(output)) {
		return output as Record<string, unknown>;
	}
	if (typeof output === "string") {
		const trimmed = output.trim();
		if (trimmed.startsWith("{")) {
			try {
				const parsed: unknown = JSON.parse(trimmed);
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					return parsed as Record<string, unknown>;
				}
			} catch {}
		}
	}
	return null;
}

export function unwrapToolOutput(
	output: unknown,
	fallbackText?: string | null,
): string | null {
	if (output === null || output === undefined) {
		return fallbackText?.trim() ? fallbackText : null;
	}
	const obj = parseOutputObject(output);
	if (obj) {
		const inner = textOrNull(obj.output) ?? textOrNull(obj.result);
		if (inner !== null) {
			const meta = objectOrEmpty(obj.metadata);
			const exitCode = meta.exit_code ?? meta.exitCode ?? meta.exit;
			if (
				typeof exitCode === "number" &&
				exitCode !== 0 &&
				!inner.includes(`exit code: ${exitCode}`)
			) {
				return `${inner.trimEnd()}\n[exit code: ${exitCode}]`;
			}
			return inner;
		}
		if (typeof obj.error === "string") return obj.error;
		const nestedError = textOrNull(objectOrEmpty(obj.error).message);
		if (nestedError) return nestedError;
	}
	if (typeof output === "string") return output;
	if (fallbackText?.trim()) return fallbackText;
	try {
		return JSON.stringify(output, null, 2);
	} catch {
		return String(output);
	}
}

export function extractExitCode(
	output: unknown,
	outputText?: string | null,
): number | undefined {
	const obj = parseOutputObject(output);
	if (obj) {
		const meta = objectOrEmpty(obj.metadata);
		const candidate =
			meta.exit_code ??
			meta.exitCode ??
			meta.exit ??
			obj.exitCode ??
			obj.exit_code ??
			obj.exit;
		if (typeof candidate === "number" && Number.isFinite(candidate)) {
			return candidate;
		}
	}
	const text =
		outputText ??
		(typeof output === "string"
			? output
			: (textOrNull(obj?.output) ?? textOrNull(obj?.result)));
	if (text) {
		const match = text.match(
			/(?:The command|Command|Process) exited with code (\d+)|\[exit code:\s*(\d+)\]|exit_code:\s*(\d+)|(?:^|\n)Exit code:\s*(\d+)/iu,
		);
		const rawCode = match?.[1] ?? match?.[2] ?? match?.[3] ?? match?.[4];
		if (rawCode !== undefined) {
			const parsed = Number(rawCode);
			if (Number.isFinite(parsed)) return parsed;
		}
	}
	return undefined;
}

export function extractErrorBadge(
	status: string | null | undefined,
	output: unknown,
	outputText?: string | null,
): string | undefined {
	const obj = parseOutputObject(output);
	if (obj) {
		const meta = objectOrEmpty(obj.metadata);
		if (meta.timeout === true || meta.status === "timeout") {
			return "timeout";
		}
		if (meta.interrupted === true || meta.status === "killed") {
			return "cancelled";
		}
		const exitCode =
			meta.exit_code ??
			meta.exitCode ??
			meta.exit ??
			obj.exitCode ??
			obj.exit_code ??
			obj.exit;
		if (
			typeof exitCode === "number" &&
			Number.isFinite(exitCode) &&
			exitCode !== 0
		) {
			return `exit ${exitCode}`;
		}
		if (obj.isError === true || obj.is_error === true) {
			return "error";
		}
	}

	const text = outputText ?? (typeof output === "string" ? output : null);
	if (text) {
		if (/\[timed out\b/iu.test(text)) return "timeout";
		if (/\[(?:stopped|killed by signal):/iu.test(text)) return "cancelled";
		const exitMatch = text.match(
			/(?:The command|Command|Process) exited with code (\d+)|\[exit code:\s*(\d+)\]|exit_code:\s*(\d+)/u,
		);
		const code = exitMatch?.[1] ?? exitMatch?.[2] ?? exitMatch?.[3];
		if (code && code !== "0") return `exit ${code}`;
	}

	if (status) {
		if (/cancel|interrupt/iu.test(status)) return "cancelled";
		if (/timeout/iu.test(status)) return "timeout";
		if (/error|fail|denied|reject/iu.test(status)) return "error";
	}
	return undefined;
}

export function strField(
	obj: Record<string, unknown> | null,
	rawText: string | null,
	keys: readonly string[],
): string | null {
	if (obj) {
		for (const key of keys) {
			const val = obj[key];
			if (typeof val === "string" && val.trim()) return val.trim();
		}
	}
	if (rawText) {
		for (const key of keys) {
			const pattern = new RegExp(
				`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`,
				"u",
			);
			const match = rawText.match(pattern);
			if (match?.[1]) {
				try {
					const decoded: unknown = JSON.parse(`"${match[1]}"`);
					if (typeof decoded === "string" && decoded.trim()) {
						return decoded.trim();
					}
				} catch {
					return match[1];
				}
			}
		}
	}
	return null;
}

export function optionalStrField(
	obj: Record<string, unknown> | null,
	rawText: string | null,
	keys: readonly string[],
): string | undefined {
	if (obj) {
		for (const key of keys) {
			const val = obj[key];
			if (typeof val === "string") return val;
		}
	}
	if (rawText) {
		for (const key of keys) {
			const pattern = new RegExp(
				`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`,
				"u",
			);
			const match = rawText.match(pattern);
			if (match?.[1] !== undefined) {
				try {
					const decoded: unknown = JSON.parse(`"${match[1]}"`);
					if (typeof decoded === "string") return decoded;
				} catch {
					return match[1];
				}
			}
		}
	}
	return undefined;
}

export function numField(
	obj: Record<string, unknown> | null,
	rawText: string | null,
	keys: readonly string[],
): number | null {
	if (obj) {
		for (const key of keys) {
			const val = obj[key];
			if (typeof val === "number" && Number.isFinite(val)) return val;
		}
	}
	if (rawText) {
		for (const key of keys) {
			const pattern = new RegExp(`"${key}"\\s*:\\s*(\\d+)`, "u");
			const match = rawText.match(pattern);
			if (match?.[1]) {
				const num = Number(match[1]);
				if (Number.isFinite(num)) return num;
			}
		}
	}
	return null;
}

export function firstStringFromArray(value: unknown): {
	first: string | null;
	extraCount: number;
} {
	if (!Array.isArray(value)) return { first: null, extraCount: 0 };
	const strings = value
		.filter(
			(entry): entry is string =>
				typeof entry === "string" && entry.trim().length > 0,
		)
		.map((entry) => entry.trim());
	if (!strings.length) return { first: null, extraCount: 0 };
	return { first: strings[0] ?? null, extraCount: strings.length - 1 };
}

const SUBAGENT_ID_KEYS = [
	"conversationId",
	"conversation_id",
	"agent_id",
	"agentId",
	"thread_id",
	"threadId",
	"session_id",
	"sessionId",
	"child_session_id",
	"childSessionId",
	"task_id",
	"taskId",
] as const;

export function findSubagentIdInObject(
	obj: Record<string, unknown> | null,
	depth = 0,
): string | undefined {
	if (!obj || depth > 3) return undefined;
	for (const key of SUBAGENT_ID_KEYS) {
		const val = obj[key];
		if (typeof val === "string" && val.trim()) return val.trim();
	}
	for (const nestedKey of ["data", "result", "output", "metadata"]) {
		const nested = obj[nestedKey];
		if (nested && typeof nested === "object" && !Array.isArray(nested)) {
			const found = findSubagentIdInObject(
				nested as Record<string, unknown>,
				depth + 1,
			);
			if (found) return found;
		}
	}
	return undefined;
}

export function extractSubagentIdFromText(text: string): string | undefined {
	const jsonObj = parseOutputObject(text);
	if (jsonObj) {
		const fromObj = findSubagentIdInObject(jsonObj);
		if (fromObj) return fromObj;
	}
	const keyAlt = SUBAGENT_ID_KEYS.join("|");
	const jsonPropMatch = text.match(
		new RegExp(`"(?:${keyAlt})"\\s*:\\s*"([A-Za-z0-9_.:-]{3,})"`, "u"),
	);
	if (jsonPropMatch?.[1]) return jsonPropMatch[1];
	const kvMatch = text.match(
		new RegExp(`\\b(?:${keyAlt})\\s*[:=]\\s*([A-Za-z0-9_.:-]{4,})`, "u"),
	);
	if (kvMatch?.[1]) return kvMatch[1];
	return undefined;
}

export function extractSubagentSessionId(
	obj: Record<string, unknown> | null,
	rawText: string | null,
	result?: ToolResultLike,
): string | undefined {
	if (result) {
		const outObj = parseOutputObject(result.output);
		const fromOutObj = findSubagentIdInObject(outObj);
		if (fromOutObj) return fromOutObj;
		const unwrapped = unwrapToolOutput(result.output, result.text);
		if (unwrapped) {
			const fromText = extractSubagentIdFromText(unwrapped);
			if (fromText) return fromText;
		}
		if (result.text && result.text !== unwrapped) {
			const fromRawText = extractSubagentIdFromText(result.text);
			if (fromRawText) return fromRawText;
		}
	}
	const fromCallObj = findSubagentIdInObject(obj);
	if (fromCallObj) return fromCallObj;
	const fromCall =
		strField(obj, rawText, ["Recipient", "id"]) ??
		firstStringFromArray(obj?.ids).first;
	return fromCall ?? undefined;
}

export function extractSubagentResultNickname(
	result?: ToolResultLike,
): string | undefined {
	if (!result) return undefined;
	const outObj = parseOutputObject(result.output);
	if (outObj) {
		const nick = textOrNull(outObj.nickname) ?? textOrNull(outObj.name);
		if (nick) return nick;
	}
	const unwrapped = unwrapToolOutput(result.output, result.text);
	if (unwrapped) {
		const parsed = parseOutputObject(unwrapped);
		if (parsed) {
			return (
				textOrNull(parsed.nickname) ?? textOrNull(parsed.name) ?? undefined
			);
		}
	}
	return undefined;
}
