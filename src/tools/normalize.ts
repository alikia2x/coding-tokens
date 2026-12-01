import type { ToolOperation, ToolVerb } from "../../shared/types";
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

export function pairToolItems<
	T extends { kind: string; turnId: string; toolCallId?: string | null },
>(items: readonly T[]): Array<PairedTool<T>> {
	const pairs: Array<PairedTool<T>> = [];
	const byCallId = new Map<string, PairedTool<T>[]>();

	for (const item of items) {
		if (item.kind === "tool_call") {
			const pair: PairedTool<T> = { call: item, results: [] };
			pairs.push(pair);
			if (item.toolCallId) {
				const list = byCallId.get(item.toolCallId) ?? [];
				list.push(pair);
				byCallId.set(item.toolCallId, list);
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
		const sameTurnIdless = pairs.find(
			(pair) =>
				pair.results.length === 0 &&
				pair.call.turnId === item.turnId &&
				!pair.call.toolCallId,
		);
		if (sameTurnIdless) {
			sameTurnIdless.results.push(item);
			continue;
		}

		// Pass 3: earliest open call in same turn.
		const sameTurnOpen = pairs.find(
			(pair) => pair.results.length === 0 && pair.call.turnId === item.turnId,
		);
		if (sameTurnOpen) {
			sameTurnOpen.results.push(item);
			continue;
		}

		// Pass 4: LIFO open call across earlier turns, or orphan result.
		const anyOpen = [...pairs]
			.reverse()
			.find((pair) => pair.results.length === 0);
		if (anyOpen) {
			anyOpen.results.push(item);
		} else {
			pairs.push({ call: item, results: [item] });
		}
	}

	return pairs;
}

export function shortenDisplayPath(value: string): string {
	return value
		.replace(/^file:\/\//u, "")
		.replace(/^\/Users\/[^/]+\//u, "~/")
		.replace(/^\/home\/[^/]+\//u, "~/");
}

export function singleLinePreview(value: string, max = 140): string {
	const line =
		value
			.split(/\r?\n/u)
			.map((part) => part.trim())
			.find(Boolean) ?? "";
	if (line.length <= max) return line;
	return `${line.slice(0, max - 1)}…`;
}

function truncatePreview(value: string, max: number): string {
	if (value.length <= max) return value;
	return `${value.slice(0, Math.max(0, max - 1))}…`;
}

function splitDiffLines(value: string): string[] {
	if (!value) return [];
	const normalized = value.replaceAll("\r\n", "\n");
	const trimmed = normalized.endsWith("\n")
		? normalized.slice(0, -1)
		: normalized;
	if (trimmed.length === 0) return normalized.length > 0 ? [""] : [];
	return trimmed.split("\n");
}

function countTextLines(value: string): number {
	return splitDiffLines(value).length;
}

function computeLineDiffCounts(
	oldText: string,
	newText: string,
): { added: number; removed: number } {
	const oldLines = splitDiffLines(oldText);
	const newLines = splitDiffLines(newText);

	let prefix = 0;
	const minLen = Math.min(oldLines.length, newLines.length);
	while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
		prefix += 1;
	}

	let suffix = 0;
	while (
		suffix < minLen - prefix &&
		oldLines[oldLines.length - 1 - suffix] ===
			newLines[newLines.length - 1 - suffix]
	) {
		suffix += 1;
	}

	const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
	const newMid = newLines.slice(prefix, newLines.length - suffix);
	const m = oldMid.length;
	const n = newMid.length;

	if (m === 0) return { added: n, removed: 0 };
	if (n === 0) return { added: 0, removed: m };
	if (m * n > 250_000) return { added: n, removed: m };

	let prev = new Int32Array(n + 1);
	let curr = new Int32Array(n + 1);
	for (let i = 0; i < m; i += 1) {
		const lineA = oldMid[i];
		for (let j = 0; j < n; j += 1) {
			if (lineA === newMid[j]) {
				curr[j + 1] = (prev[j] ?? 0) + 1;
			} else {
				const up = prev[j + 1] ?? 0;
				const left = curr[j] ?? 0;
				curr[j + 1] = up >= left ? up : left;
			}
		}
		[prev, curr] = [curr, prev];
		curr.fill(0);
	}
	const lcs = prev[n] ?? 0;
	return { added: n - lcs, removed: m - lcs };
}

function parseInput(input: unknown): {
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

function parseOutputObject(output: unknown): Record<string, unknown> | null {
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

function extractExitCode(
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

function cleanCommandOutputPreview(
	result: ToolResultLike | undefined,
): string | undefined {
	if (!result) return undefined;
	const unwrapped = unwrapToolOutput(result.output, result.text);
	if (!unwrapped) return undefined;
	let cleaned = unwrapped.replace(/\n\[exit code:\s*\d+\]\s*$/u, "").trim();
	const codexOutputMatch = cleaned.match(
		/^Chunk ID:[^\n]*\nWall time:[^\n]*\nProcess exited with code \d+\n(?:Original token count:[^\n]*\n)?Output:\n([\s\S]*)$/u,
	);
	if (codexOutputMatch?.[1] !== undefined) {
		cleaned = codexOutputMatch[1].trim();
	}
	if (!cleaned) return undefined;
	return truncatePreview(cleaned, 2000);
}

function cleanFileReadPreview(
	result: ToolResultLike | undefined,
	errorBadge?: string,
): string | undefined {
	if (!result || errorBadge) return undefined;
	const unwrapped = unwrapToolOutput(result.output, result.text);
	if (!unwrapped) return undefined;
	let cleaned = unwrapped
		.replace(
			/^(?:Created At:[^\n]*\n)?(?:Completed At:[^\n]*\n)?(?:File Path:[^\n]*\n)?(?:Total Lines:\s*\d+\n)?(?:Total Bytes:\s*\d+\n)?(?:Showing lines \d+(?:-| to )\d+[^:\n]*:?\n)?/iu,
			"",
		)
		.replace(/^<(?:file|content)>\r?\n/iu, "")
		.replace(/\r?\n<\/(?:file|content)>\s*$/iu, "")
		.replace(/\r?\n\(End of file[^)]*\)\s*$/iu, "");
	cleaned = cleaned.replace(/^\n+|\n+$/gu, "");
	if (!cleaned.trim()) return undefined;
	return truncatePreview(cleaned, 2000);
}

function cleanSearchMatchSummary(
	result: ToolResultLike | undefined,
): string | undefined {
	if (!result) return undefined;
	const unwrapped = unwrapToolOutput(result.output, result.text);
	if (!unwrapped) return undefined;
	const trimmed = unwrapped.trim();
	if (!trimmed) return undefined;
	return truncatePreview(trimmed, 1000);
}

function cleanResultOutputPreview(
	result: ToolResultLike | undefined,
): string | undefined {
	if (!result) return undefined;
	const unwrapped = unwrapToolOutput(result.output, result.text);
	if (!unwrapped) return undefined;
	const trimmed = unwrapped.trim();
	if (!trimmed) return undefined;
	return truncatePreview(trimmed, 2000);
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

function strField(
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
					if (typeof decoded === "string" && decoded.trim())
						return decoded.trim();
				} catch {
					return match[1];
				}
			}
		}
	}
	return null;
}

function optionalStrField(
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

function findSubagentIdInObject(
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

function extractSubagentIdFromText(text: string): string | undefined {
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

function extractSubagentSessionId(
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

function extractSubagentResultNickname(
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

function numField(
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

function firstStringFromArray(value: unknown): {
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

function formatLineMeta(
	obj: Record<string, unknown> | null,
	rawText: string | null,
): string | undefined {
	const startLine = numField(obj, rawText, [
		"StartLine",
		"startLine",
		"start_line",
		"offset",
	]);
	const endLine = numField(obj, rawText, ["EndLine", "endLine", "end_line"]);
	if (startLine !== null && endLine !== null)
		return `#L${startLine}-${endLine}`;
	if (startLine !== null) {
		const limit = numField(obj, rawText, ["limit"]);
		return limit !== null
			? `#L${startLine}-${startLine + limit}`
			: `#L${startLine}`;
	}
	return undefined;
}

function formatLineRange(
	obj: Record<string, unknown> | null,
	rawText: string | null,
	lineMeta: string | undefined,
): string | undefined {
	if (lineMeta) return lineMeta.replace(/^#/u, "");
	const limit = numField(obj, rawText, ["limit"]);
	if (limit !== null) return `L1-${limit}`;
	return undefined;
}

export function verbForTool(
	name: string,
	category?: ToolCategory | null,
): ToolVerb {
	const lower = name.toLowerCase();
	if (/^(?:activate_|use_|load_)?skills?$|_skills?$/u.test(lower))
		return "skill";
	if (/search_web|websearch|web_search/u.test(lower)) return "webSearch";
	if (/read_url|webfetch|web_fetch|fetch_url/u.test(lower)) return "fetchUrl";
	if (/open_page/u.test(lower)) return "openPage";
	if (/grep|search_content|ripgrep|codesearch|find_in_page|search/u.test(lower))
		return "search";
	if (/find_by_name|glob|find_file/u.test(lower)) return "find";
	if (/list_dir|list_directory|read_directory|^ls$|^list$/u.test(lower))
		return "list";
	if (
		/view_file|read_file|read_image|^read$|view_code|view_outline|view_image/u.test(
			lower,
		)
	)
		return "read";
	if (/replace_file|multi_replace|edit|apply_patch|patch/u.test(lower))
		return "edit";
	if (/write_to_file|write_file|^write$|create_file/u.test(lower))
		return "write";
	if (
		/run_command|exec_command|shell_command|bash|shell|terminal|write_stdin|command_status|send_command_input|job_|^run_code$|^execute$|^exec$|^wait$|^sleep$|^js$|background_/u.test(
			lower,
		)
	)
		return "command";
	if (
		/subagent|delegate_task|spawn_agent|send_input|close_agent|resume_agent|wait_agent|list_agents|interrupt_agent|followup_task|send_message|^swarm$|^agent$|^task$|agent_output/u.test(
			lower,
		)
	)
		return "subagent";
	if (/todo_write|todowrite/u.test(lower)) return "todo";
	if (
		/ask_user_question|ask_question|request_user_input|^question$/u.test(lower)
	)
		return "question";
	if (
		/update_plan|plan_mode|proposed_plan|create_goal|update_goal|get_goal/u.test(
			lower,
		)
	)
		return "plan";
	if (
		/mcp_tool|call_mcp|mcp__|mcp_resource|list_resources|read_resource/u.test(
			lower,
		)
	)
		return "mcp";
	if (category === "command") return "command";
	if (category === "read") return "read";
	if (category === "write") return "edit";
	return "other";
}

function patchOperations(
	patchText: string,
	rawName: string,
	errorBadge?: string,
): ToolOperation[] {
	const ops: ToolOperation[] = [];
	const lines = patchText.split(/\r?\n/u);

	type PatchSection = {
		action: "Add" | "Update" | "Delete";
		file: string;
		addedLines: string[];
		removedLines: string[];
	};

	const flushSection = (section: PatchSection | null) => {
		if (!section) return;
		const shortPath = shortenDisplayPath(section.file);
		if (section.action === "Add") {
			const content = section.addedLines.join("\n");
			ops.push({
				verb: "write",
				rawName,
				target: shortPath,
				fullTarget: section.file,
				meta: undefined,
				errorBadge,
				detailKind: "file_write",
				filePath: shortPath,
				diff: { added: section.addedLines.length, removed: 0 },
				...(content.trim()
					? { contentPreview: truncatePreview(content, 2000) }
					: {}),
			});
			return;
		}
		const targetBody = section.removedLines.join("\n");
		const replacementBody = section.addedLines.join("\n");
		ops.push({
			verb: "edit",
			rawName,
			target: shortPath,
			fullTarget: section.file,
			meta: section.action === "Delete" ? "delete" : undefined,
			errorBadge,
			detailKind: "file_edit",
			filePath: shortPath,
			diff: {
				added: section.addedLines.length,
				removed: section.removedLines.length,
				...(targetBody.trim()
					? { targetPreview: truncatePreview(targetBody, 800) }
					: {}),
				...(replacementBody.trim()
					? { replacementPreview: truncatePreview(replacementBody, 800) }
					: {}),
			},
		});
	};

	let current: PatchSection | null = null;
	for (const line of lines) {
		const headerMatch = line.match(/^\*\*\* (Add|Update|Delete) File: (.+)$/u);
		if (headerMatch?.[1] && headerMatch[2]?.trim()) {
			flushSection(current);
			current = {
				action: headerMatch[1] as "Add" | "Update" | "Delete",
				file: headerMatch[2].trim(),
				addedLines: [],
				removedLines: [],
			};
			continue;
		}
		if (!current) continue;
		if (line.startsWith("*** End Patch")) {
			flushSection(current);
			current = null;
			break;
		}
		if (line.startsWith("*** ")) continue;
		if (current.action === "Add") {
			if (line.startsWith("+")) current.addedLines.push(line.slice(1));
		} else {
			if (line.startsWith("+") && !line.startsWith("+++")) {
				current.addedLines.push(line.slice(1));
			} else if (line.startsWith("-") && !line.startsWith("---")) {
				current.removedLines.push(line.slice(1));
			}
		}
	}
	flushSection(current);
	if (ops.length > 0) return ops;

	let unifiedFile: string | null = null;
	let unifiedAdded: string[] = [];
	let unifiedRemoved: string[] = [];
	const flushUnified = () => {
		if (!unifiedFile || unifiedFile === "/dev/null") return;
		const shortPath = shortenDisplayPath(unifiedFile);
		const targetBody = unifiedRemoved.join("\n");
		const replacementBody = unifiedAdded.join("\n");
		ops.push({
			verb: "edit",
			rawName,
			target: shortPath,
			fullTarget: unifiedFile,
			errorBadge,
			detailKind: "file_edit",
			filePath: shortPath,
			diff: {
				added: unifiedAdded.length,
				removed: unifiedRemoved.length,
				...(targetBody.trim()
					? { targetPreview: truncatePreview(targetBody, 800) }
					: {}),
				...(replacementBody.trim()
					? { replacementPreview: truncatePreview(replacementBody, 800) }
					: {}),
			},
		});
	};

	for (const line of lines) {
		const plusHeader = line.match(/^\+\+\+ (?:b\/)?(.+)$/u);
		if (plusHeader?.[1]) {
			flushUnified();
			unifiedFile = plusHeader[1].trim();
			unifiedAdded = [];
			unifiedRemoved = [];
			continue;
		}
		if (!unifiedFile) continue;
		if (line.startsWith("--- ")) continue;
		if (line.startsWith("+")) unifiedAdded.push(line.slice(1));
		else if (line.startsWith("-")) unifiedRemoved.push(line.slice(1));
	}
	flushUnified();
	return ops;
}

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
			if (word === "null" || word === "undefined")
				return { value: undefined, next: after };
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
	errorBadge?: string,
	depth = 0,
): ToolOperation[] {
	// Support `for (const v of arr)` or `arr.map((v) => tools.fn(...))` outside strings/comments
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
		const normalized = normalizeToolOperations(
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

function embeddedJsOperations(
	script: string,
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
					continue;
				}
			}
			const resolvedInput =
				typeof parsed === "string" ? parsed : (argObj ?? call.argsText);
			const normalized = normalizeToolOperations(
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

function normalizeWebSearch(
	rawName: string,
	obj: Record<string, unknown> | null,
	rawText: string | null,
	errorBadge?: string,
	result?: ToolResultLike,
): ToolOperation {
	if (Array.isArray(obj?.open) && obj.open.length > 0) {
		const first = objectOrEmpty(obj.open[0]);
		const target =
			textOrNull(first.url) ??
			textOrNull(first.ref_id) ??
			textOrNull(first.id) ??
			"";
		const outputPreview = cleanResultOutputPreview(result);
		return {
			verb: "openPage",
			rawName,
			target: singleLinePreview(target, 140),
			fullTarget: target || undefined,
			meta: obj.open.length > 1 ? `+${obj.open.length - 1}` : undefined,
			errorBadge,
			detailKind: "web",
			...(outputPreview ? { outputPreview } : {}),
		};
	}

	if (Array.isArray(obj?.find) && obj.find.length > 0) {
		const first = objectOrEmpty(obj.find[0]);
		const pattern =
			textOrNull(first.pattern) ??
			textOrNull(first.q) ??
			textOrNull(first.query) ??
			"";
		const refId = textOrNull(first.ref_id) ?? undefined;
		const target = pattern || refId || "";
		const matchSummary = cleanSearchMatchSummary(result);
		return {
			verb: "search",
			rawName,
			target: singleLinePreview(target, 120),
			fullTarget: target || undefined,
			meta:
				pattern && refId
					? singleLinePreview(refId, 48)
					: obj.find.length > 1
						? `+${obj.find.length - 1}`
						: undefined,
			errorBadge,
			detailKind: "search",
			...(pattern ? { query: pattern } : {}),
			...(refId ? { scope: refId } : {}),
			...(matchSummary ? { matchSummary } : {}),
		};
	}

	const searchItems = Array.isArray(obj?.search_query)
		? obj.search_query
		: Array.isArray(obj?.image_query)
			? obj.image_query
			: null;
	if (searchItems && searchItems.length > 0) {
		const first = objectOrEmpty(searchItems[0]);
		const q = textOrNull(first.q) ?? textOrNull(first.query) ?? "";
		const matchSummary = cleanSearchMatchSummary(result);
		return {
			verb: "webSearch",
			rawName,
			target: q ? singleLinePreview(q, 120) : "",
			fullTarget: q || undefined,
			meta: searchItems.length > 1 ? `+${searchItems.length - 1}` : undefined,
			errorBadge,
			detailKind: "search",
			...(q ? { query: q } : {}),
			...(matchSummary ? { matchSummary } : {}),
		};
	}

	const action = obj?.action ? objectOrEmpty(obj.action) : null;
	const actionType = action ? textOrNull(action.type) : null;
	if (actionType === "open_page") {
		const url = textOrNull(action?.url) ?? "";
		const outputPreview = cleanResultOutputPreview(result);
		return {
			verb: "openPage",
			rawName,
			target: singleLinePreview(url, 140),
			fullTarget: url || undefined,
			errorBadge,
			detailKind: "web",
			...(outputPreview ? { outputPreview } : {}),
		};
	}
	if (actionType === "find_in_page") {
		const pattern = textOrNull(action?.pattern) ?? "";
		const url = textOrNull(action?.url) ?? undefined;
		const matchSummary = cleanSearchMatchSummary(result);
		return {
			verb: "search",
			rawName,
			target: singleLinePreview(pattern, 120),
			fullTarget: url ?? (pattern || undefined),
			meta: url ? singleLinePreview(url, 48) : undefined,
			errorBadge,
			detailKind: "search",
			...(pattern ? { query: pattern } : {}),
			...(url ? { scope: url } : {}),
			...(matchSummary ? { matchSummary } : {}),
		};
	}

	const actionQueries = firstStringFromArray(action?.queries);
	const rootQueries = firstStringFromArray(obj?.queries);
	const query =
		textOrNull(action?.query) ??
		actionQueries.first ??
		strField(obj, rawText, ["query", "Query", "q"]) ??
		rootQueries.first ??
		"";
	const extra = actionQueries.first
		? actionQueries.extraCount
		: rootQueries.extraCount;
	const matchSummary = cleanSearchMatchSummary(result);
	return {
		verb: "webSearch",
		rawName,
		target: query ? singleLinePreview(query, 120) : "",
		fullTarget: query || undefined,
		meta: extra > 0 ? `+${extra}` : undefined,
		errorBadge,
		detailKind: "search",
		...(query ? { query } : {}),
		...(matchSummary ? { matchSummary } : {}),
	};
}

function summarizeTodos(
	obj: Record<string, unknown> | null,
	rawText: string | null,
	rawName: string,
	errorBadge?: string,
): ToolOperation {
	const items = Array.isArray(obj?.todos)
		? obj.todos
		: Array.isArray(obj?.plan)
			? obj.plan
			: [];
	let completed = 0;
	let firstLabel = "";
	for (const entry of items) {
		const rec = objectOrEmpty(entry);
		const status = textOrNull(rec.status)?.toLowerCase() ?? "";
		if (status === "completed" || status === "done") completed += 1;
		if (!firstLabel) {
			firstLabel =
				textOrNull(rec.content) ??
				textOrNull(rec.step) ??
				textOrNull(rec.title) ??
				"";
		}
	}
	const countMeta =
		items.length > 0 ? `${completed}/${items.length}` : undefined;
	const markdownPlan =
		typeof obj?.plan === "string"
			? singleLinePreview(obj.plan.replace(/^#+\s*/gmu, ""), 100)
			: "";
	const goalParts = [
		strField(obj, rawText, ["action"]),
		strField(obj, rawText, ["goal_id", "goalId"]),
	].filter(Boolean);
	const goalLabel =
		strField(obj, rawText, ["objective", "title", "toolSummary"]) ??
		(goalParts.length > 0 ? goalParts.join(" ") : null);
	const target = firstLabel
		? singleLinePreview(firstLabel, 100)
		: (textOrNull(obj?.explanation) ??
			(markdownPlan ||
				(goalLabel ? singleLinePreview(goalLabel, 120) : rawName)));
	return {
		verb: verbForTool(rawName),
		rawName,
		target,
		meta: countMeta,
		errorBadge,
		detailKind: "todo",
	};
}

function unwrapShellWrapper(args: readonly string[]): string | null {
	if (args.length < 2) return null;
	const exe = pathBase(args[0] ?? "");
	if (
		(exe === "bash" || exe === "sh" || exe === "zsh") &&
		(args[1] === "-c" || args[1] === "-lc") &&
		args[2]
	) {
		return args.slice(2).join(" ").trim() || null;
	}
	return null;
}

function pathBase(value: string): string {
	const idx = value.lastIndexOf("/");
	return idx >= 0 ? value.slice(idx + 1) : value;
}

function commandString(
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

function splitShellStatements(script: string): string[] {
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

function resolveCommandTarget(
	rawName: string,
	obj: Record<string, unknown> | null,
	rawText: string | null,
): { target: string; fullTarget?: string; meta?: string } {
	if (rawName === "sleep" || rawName === "wait") {
		const ms = numField(obj, rawText, ["duration_ms", "durationMs", "ms"]);
		if (ms !== null) {
			const formatted = formatDurationMs(ms);
			return { target: `${rawName} ${formatted}` };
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

export function normalizeToolOperations(
	call: ToolCallLike,
	result?: ToolResultLike,
	depth = 0,
): ToolOperation[] {
	const rawName = call.name?.trim() || "tool";
	const { obj, rawText } = parseInput(call.input);
	const errorBadge = extractErrorBadge(
		result?.status ?? call.status,
		result?.output,
		result?.text,
	);

	// Codex custom_tool_call/function_call `apply_patch`, DSH `apply_patch`, or OpenCode `patchText`
	const patchSource =
		textOrNull(obj?.patchText) ??
		(rawName === "apply_patch" ? (textOrNull(obj?.input) ?? rawText) : null);
	if (patchSource) {
		const patched = patchOperations(patchSource, rawName, errorBadge);
		if (patched.length > 0) return patched.slice(0, 30);
	}

	// Codex JS code-mode `exec` / `js` & OpenCode `execute` / `run_code`
	const execScript =
		textOrNull(obj?.code) ?? textOrNull(obj?.script) ?? rawText;
	if (
		depth < 2 &&
		(rawName === "exec" ||
			rawName === "execute" ||
			rawName === "run_code" ||
			rawName === "js") &&
		execScript
	) {
		const embedded = embeddedJsOperations(execScript, errorBadge, depth);
		if (embedded.length > 0) return embedded;
	}

	if (rawName === "web__run" || rawName === "web_run") {
		return [normalizeWebSearch(rawName, obj, rawText, errorBadge, result)];
	}

	if (
		depth < 2 &&
		(rawName === "multi_tool_use.parallel" || rawName === "parallel") &&
		Array.isArray(obj?.tool_uses)
	) {
		const ops: ToolOperation[] = [];
		for (const use of obj.tool_uses.slice(0, 30)) {
			const rec = objectOrEmpty(use);
			const recipient = textOrNull(rec.recipient_name) ?? "tool";
			const cleanName = recipient.replace(/^(?:functions|tools)\./u, "");
			const normalized = normalizeToolOperations(
				{ name: cleanName, input: rec.parameters },
				undefined,
				depth + 1,
			).map((op) => (errorBadge ? { ...op, errorBadge } : op));
			ops.push(...normalized);
		}
		if (ops.length > 0) return ops.slice(0, 30);
	}

	const rawVerb = verbForTool(rawName, call.category);
	const verb =
		rawName === "str_replace_editor" && obj?.command === "view"
			? "read"
			: rawName === "str_replace_editor" && obj?.command === "create"
				? "write"
				: rawVerb;
	const multiPaths = firstStringFromArray(obj?.paths);
	const pathVal =
		strField(obj, rawText, [
			"AbsolutePath",
			"absolute_path",
			"TargetFile",
			"target_file",
			"filePath",
			"file_path",
			"Path",
			"path",
			"file",
			"DirectoryPath",
			"dir_path",
			"SearchDirectory",
			"SearchPath",
			"File",
		]) ?? multiPaths.first;

	if (
		verb === "read" ||
		verb === "edit" ||
		verb === "write" ||
		verb === "list"
	) {
		const target = pathVal ? shortenDisplayPath(pathVal) : "";
		const filePath = target || undefined;
		const multiMeta =
			multiPaths.extraCount > 0 ? `+${multiPaths.extraCount}` : undefined;
		const lineMeta = verb === "read" ? formatLineMeta(obj, rawText) : undefined;
		const meta =
			verb === "read"
				? (lineMeta ?? strField(obj, rawText, ["ItemPath"]) ?? multiMeta)
				: multiMeta;

		if (verb === "read") {
			const lineRange = formatLineRange(obj, rawText, lineMeta);
			const contentPreview = cleanFileReadPreview(result, errorBadge);
			return [
				{
					verb,
					rawName,
					target,
					fullTarget: pathVal ?? undefined,
					meta,
					errorBadge,
					detailKind: "file_read",
					...(filePath ? { filePath } : {}),
					...(lineRange ? { lineRange } : {}),
					...(contentPreview ? { contentPreview } : {}),
				},
			];
		}

		if (verb === "write") {
			const written = optionalStrField(obj, rawText, [
				"CodeContent",
				"Content",
				"content",
				"file_text",
				"text",
				"code",
			]);
			const diff =
				written !== undefined
					? { added: countTextLines(written), removed: 0 }
					: undefined;
			const contentPreview =
				written && written.trim() ? truncatePreview(written, 2000) : undefined;
			return [
				{
					verb,
					rawName,
					target,
					fullTarget: pathVal ?? undefined,
					meta,
					errorBadge,
					detailKind: "file_write",
					...(filePath ? { filePath } : {}),
					...(diff ? { diff } : {}),
					...(contentPreview ? { contentPreview } : {}),
				},
			];
		}

		if (verb === "edit") {
			const lineRange = formatLineRange(
				obj,
				rawText,
				formatLineMeta(obj, rawText),
			);
			const chunks = Array.isArray(obj?.ReplacementChunks)
				? obj.ReplacementChunks
				: Array.isArray(obj?.edits)
					? obj.edits
					: null;
			let diff: ToolOperation["diff"];
			if (chunks && chunks.length > 0) {
				let added = 0;
				let removed = 0;
				const targetParts: string[] = [];
				const replacementParts: string[] = [];
				for (const chunk of chunks) {
					const rec = objectOrEmpty(chunk);
					const oldStr =
						optionalStrField(rec, null, [
							"TargetContent",
							"targetContent",
							"old_string",
							"oldString",
							"old_str",
							"old_text",
							"Target",
							"target",
							"search",
						]) ?? "";
					const newStr =
						optionalStrField(rec, null, [
							"ReplacementContent",
							"replacementContent",
							"new_string",
							"newString",
							"new_str",
							"new_text",
							"Replacement",
							"replacement",
							"replace",
						]) ?? "";
					const counts = computeLineDiffCounts(oldStr, newStr);
					added += counts.added;
					removed += counts.removed;
					if (oldStr.trim()) targetParts.push(oldStr);
					if (newStr.trim()) replacementParts.push(newStr);
				}
				const targetJoined = targetParts.join("\n---\n");
				const replacementJoined = replacementParts.join("\n---\n");
				diff = {
					added,
					removed,
					...(targetJoined.trim()
						? { targetPreview: truncatePreview(targetJoined, 800) }
						: {}),
					...(replacementJoined.trim()
						? { replacementPreview: truncatePreview(replacementJoined, 800) }
						: {}),
				};
			} else {
				const oldStr = optionalStrField(obj, rawText, [
					"TargetContent",
					"targetContent",
					"old_string",
					"oldString",
					"old_str",
					"old_text",
					"Target",
					"target",
					"search",
				]);
				const newStr = optionalStrField(obj, rawText, [
					"ReplacementContent",
					"replacementContent",
					"new_string",
					"newString",
					"new_str",
					"new_text",
					"Replacement",
					"replacement",
					"replace",
				]);
				if (oldStr !== undefined || newStr !== undefined) {
					const counts = computeLineDiffCounts(oldStr ?? "", newStr ?? "");
					diff = {
						added: counts.added,
						removed: counts.removed,
						...(oldStr?.trim()
							? { targetPreview: truncatePreview(oldStr, 800) }
							: {}),
						...(newStr?.trim()
							? { replacementPreview: truncatePreview(newStr, 800) }
							: {}),
					};
				} else {
					const addedLines = numField(obj, rawText, ["addedLines"]);
					const removedLines = numField(obj, rawText, ["removedLines"]);
					if (addedLines !== null || removedLines !== null) {
						diff = {
							added: addedLines ?? 0,
							removed: removedLines ?? 0,
						};
					}
				}
			}
			return [
				{
					verb,
					rawName,
					target,
					fullTarget: pathVal ?? undefined,
					meta,
					errorBadge,
					detailKind: "file_edit",
					...(filePath ? { filePath } : {}),
					...(lineRange ? { lineRange } : {}),
					...(diff ? { diff } : {}),
				},
			];
		}

		// verb === "list"
		const query = strField(obj, rawText, ["Pattern", "pattern", "glob"]);
		const matchSummary = cleanSearchMatchSummary(result);
		return [
			{
				verb,
				rawName,
				target,
				fullTarget: pathVal ?? undefined,
				meta,
				errorBadge,
				detailKind: "search",
				...(query ? { query } : {}),
				...(filePath ? { scope: filePath } : {}),
				...(matchSummary ? { matchSummary } : {}),
			},
		];
	}

	if (verb === "search" || verb === "find") {
		const queriesArr = firstStringFromArray(obj?.queries);
		const query =
			strField(obj, rawText, [
				"Query",
				"query",
				"Pattern",
				"pattern",
				"glob",
				"regex",
			]) ?? queriesArr.first;
		const inPath = pathVal ? shortenDisplayPath(pathVal) : undefined;
		const includeScope =
			firstStringFromArray(obj?.Includes).first ??
			strField(obj, rawText, ["include", "file_pattern"]);
		const scope = inPath ?? includeScope ?? undefined;
		const extra =
			queriesArr.extraCount > 0 ? `+${queriesArr.extraCount}` : undefined;
		const matchSummary = cleanSearchMatchSummary(result);
		return [
			{
				verb,
				rawName,
				target: query ? singleLinePreview(query, 120) : (inPath ?? ""),
				fullTarget: pathVal ?? query ?? undefined,
				meta: (query && inPath ? inPath : undefined) ?? extra,
				errorBadge,
				detailKind: "search",
				...(query ? { query } : {}),
				...(scope ? { scope } : {}),
				...(matchSummary ? { matchSummary } : {}),
			},
		];
	}

	if (verb === "command") {
		const cwdRaw = strField(obj, rawText, [
			"Cwd",
			"cwd",
			"workdir",
			"WorkDir",
			"working_directory",
			"workingDirectory",
		]);
		const cwd = cwdRaw ? shortenDisplayPath(cwdRaw) : undefined;
		const exitCode = extractExitCode(result?.output, result?.text);
		const outputPreview = cleanCommandOutputPreview(result);

		const cmd = commandString(obj, rawText);
		if (cmd) {
			const statements = splitShellStatements(cmd);
			if (statements.length > 1) {
				const summary = strField(obj, rawText, [
					"toolSummary",
					"completion_summary",
					"description",
					"title",
					"Action",
				]);
				const meta = summary && summary.length <= 48 ? summary : undefined;
				return statements.map((stmt, index) => ({
					verb,
					rawName,
					target: singleLinePreview(stmt, 140),
					fullTarget: stmt,
					meta: index === 0 ? meta : undefined,
					errorBadge,
					detailKind: "command" as const,
					command: stmt,
					...(cwd ? { cwd } : {}),
					...(exitCode !== undefined ? { exitCode } : {}),
					...(index === 0 && outputPreview ? { outputPreview } : {}),
				}));
			}
		}
		const resolved = resolveCommandTarget(rawName, obj, rawText);
		const resolvedCmd = cmd ?? resolved.fullTarget ?? resolved.target;
		return [
			{
				verb,
				rawName,
				target: resolved.target,
				fullTarget: resolved.fullTarget,
				meta: resolved.meta,
				errorBadge,
				detailKind: "command",
				...(resolvedCmd ? { command: resolvedCmd } : {}),
				...(cwd ? { cwd } : {}),
				...(exitCode !== undefined ? { exitCode } : {}),
				...(outputPreview ? { outputPreview } : {}),
			},
		];
	}

	if (verb === "webSearch" || rawName === "web_search_call") {
		return [normalizeWebSearch(rawName, obj, rawText, errorBadge, result)];
	}

	if (verb === "fetchUrl" || verb === "openPage") {
		const url = strField(obj, rawText, ["Url", "url"]);
		const outputPreview = cleanResultOutputPreview(result);
		return [
			{
				verb,
				rawName,
				target: url ? singleLinePreview(url, 140) : "",
				fullTarget: url ?? undefined,
				errorBadge,
				detailKind: "web",
				...(outputPreview ? { outputPreview } : {}),
			},
		];
	}

	if (verb === "skill") {
		const skillName =
			strField(obj, rawText, ["name", "id", "skill", "toolSummary"]) ?? rawName;
		const args = strField(obj, rawText, ["arguments"]);
		return [
			{
				verb,
				rawName,
				target: singleLinePreview(skillName, 120),
				meta: args ? singleLinePreview(args, 48) : undefined,
				errorBadge,
				detailKind: "other",
			},
		];
	}

	if (verb === "subagent") {
		const subagents = Array.isArray(obj?.Subagents)
			? objectOrEmpty(obj.Subagents[0])
			: null;
		const isSwarm = rawName.toLowerCase() === "swarm";
		const swarmAction = isSwarm ? strField(obj, rawText, ["action"]) : null;
		const candidate =
			(subagents
				? (textOrNull(subagents.Role) ?? textOrNull(subagents.TypeName))
				: null) ??
			strField(obj, rawText, [
				"task_name",
				"target",
				"toolSummary",
				"description",
				"Role",
				"role",
				"subagent_type",
				"agent_type",
				"TypeName",
				"title",
				"name",
				"Recipient",
				"agent_id",
				"id",
			]);
		const fallbackMsg =
			(subagents ? textOrNull(subagents.Prompt) : null) ??
			strField(obj, rawText, [
				"brief",
				"message",
				"Message",
				"Prompt",
				"prompt",
				"instruction",
				"Action",
			]);
		const usableMsg =
			fallbackMsg && !/^gAAAAA[A-Za-z0-9_-]{20,}$/u.test(fallbackMsg)
				? fallbackMsg
				: null;
		const desc = candidate ?? usableMsg;

		const sessionId = extractSubagentSessionId(obj, rawText, result);
		const role =
			(subagents ? textOrNull(subagents.Role) : null) ??
			strField(obj, rawText, ["Role", "role", "task_name", "name"]) ??
			undefined;
		const type = isSwarm
			? swarmAction
				? `swarm:${swarmAction}`
				: "swarm"
			: ((subagents ? textOrNull(subagents.TypeName) : null) ??
				strField(obj, rawText, [
					"TypeName",
					"subagent_type",
					"agent_type",
					"type",
				]) ??
				undefined);
		const title =
			strField(obj, rawText, [
				"title",
				"description",
				"toolSummary",
				"task_name",
			]) ??
			extractSubagentResultNickname(result) ??
			undefined;
		const prompt = usableMsg ? truncatePreview(usableMsg, 400) : undefined;
		const subagent = {
			...(sessionId ? { sessionId } : {}),
			...(role ? { role } : {}),
			...(type ? { type } : {}),
			...(title ? { title } : {}),
			...(prompt ? { prompt } : {}),
		};
		return [
			{
				verb,
				rawName,
				target: desc ? singleLinePreview(desc, 120) : rawName,
				errorBadge,
				detailKind: "subagent",
				...(Object.keys(subagent).length > 0 ? { subagent } : {}),
			},
		];
	}

	if (verb === "mcp") {
		const server = strField(obj, rawText, ["ServerName", "server"]);
		const tool = strField(obj, rawText, ["ToolName", "tool"]);
		const combined = [server, tool].filter(Boolean).join(" · ");
		const mcpName = rawName.startsWith("mcp__")
			? rawName.slice(5).split("__").filter(Boolean).join(" · ")
			: "";
		const summary = strField(obj, rawText, [
			"toolSummary",
			"uri",
			"query",
			"libraryId",
			"libraryName",
			"path",
			"url",
		]);
		const target = combined || mcpName || summary || rawName;
		const meta =
			(combined || mcpName) && summary && summary !== target
				? singleLinePreview(summary, 60)
				: undefined;
		const outputPreview = cleanResultOutputPreview(result);
		return [
			{
				verb,
				rawName,
				target,
				meta,
				errorBadge,
				detailKind: "mcp",
				...(outputPreview ? { outputPreview } : {}),
			},
		];
	}

	if (verb === "todo" || verb === "plan") {
		return [summarizeTodos(obj, rawText, rawName, errorBadge)];
	}

	if (verb === "question") {
		const firstQ = Array.isArray(obj?.questions)
			? objectOrEmpty(obj.questions[0])
			: null;
		const questionText =
			(firstQ
				? (textOrNull(firstQ.header) ??
					textOrNull(firstQ.question) ??
					textOrNull(firstQ.title) ??
					textOrNull(firstQ.label))
				: null) ??
			strField(obj, rawText, [
				"question",
				"title",
				"Prompt",
				"prompt",
				"toolSummary",
			]);
		return [
			{
				verb,
				rawName,
				target: questionText ? singleLinePreview(questionText, 120) : "",
				errorBadge,
				detailKind: "other",
			},
		];
	}

	if (rawName === "present" && Array.isArray(obj?.files)) {
		const first = objectOrEmpty(obj.files[0]);
		const filePath = textOrNull(first.path) ?? textOrNull(first.file);
		if (filePath) {
			return [
				{
					verb,
					rawName,
					target: shortenDisplayPath(filePath),
					fullTarget: filePath,
					meta: obj.files.length > 1 ? `+${obj.files.length - 1}` : undefined,
					errorBadge,
					detailKind: "other",
				},
			];
		}
	}

	if (rawName === "cordis_inspect_query") {
		const parts = [
			textOrNull(obj?.platform),
			textOrNull(obj?.provider),
			textOrNull(obj?.method),
		].filter(Boolean);
		if (parts.length > 0) {
			return [
				{
					verb,
					rawName,
					target: parts.join(" · "),
					errorBadge,
					detailKind: "other",
				},
			];
		}
	}

	const durationSec = numField(obj, rawText, ["DurationSeconds"]);
	const fallback =
		strField(obj, rawText, [
			"toolSummary",
			"completion_summary",
			"description",
			"title",
			"subject",
			"objective",
			"instruction",
			"text",
			"Prompt",
			"CronExpression",
			"Action",
			"action",
			"query",
			"path",
			"url",
			"uri",
			"tool",
			"name",
			"id",
		]) ??
		(durationSec !== null ? `${durationSec}s` : null) ??
		(rawText && !rawText.trimStart().startsWith("{")
			? singleLinePreview(rawText, 120)
			: "");

	return [
		{
			verb,
			rawName,
			target: fallback,
			errorBadge,
			detailKind: "other",
		},
	];
}
