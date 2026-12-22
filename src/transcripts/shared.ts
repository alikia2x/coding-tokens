import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { openSafeReadonlyDatabase, tablesIn } from "../platform/sqlite";
import type { SqliteDatabase as Database } from "../platform/sqlite-driver";
import {
	isAgentMessageItem,
	isIncomingAgentMessageItem,
} from "../tools/agent-message";
import type {
	HarnessName,
	MessageQuote,
	MessageQuoteKind,
	MessageSegment,
	UsageRecord,
} from "../types";
import { objectOrEmpty, parseJsonl, textOrNull } from "../util";
import {
	formatSegmentsMarkdown,
	normalizeMessageSegments,
	parseCodexAnnotationSegments,
	parseT3CitationSegments,
} from "./quotes";

export type { MessageQuote, MessageQuoteKind, MessageSegment };

export type ExportDetail =
	| "user_only"
	| "chat_compact"
	| "chat"
	| "chat_tools"
	| "agent"
	| "agent_full";

export type TranscriptRole =
	| "user"
	| "assistant"
	| "tool"
	| "system"
	| "developer"
	| "other";

export type TranscriptKind =
	| "message"
	| "reasoning"
	| "tool_call"
	| "tool_result"
	| "other";

export type ToolCategory = "command" | "read" | "write" | "other";

export interface TranscriptItem {
	id: string;
	order: number;
	turnId: string;
	role: TranscriptRole;
	kind: TranscriptKind;
	phase: "final" | "intermediate" | "unknown";
	text?: string;
	segments?: MessageSegment[];
	name?: string;
	input?: unknown;
	output?: unknown;
	toolCallId?: string;
	usageId?: string;
	category?: ToolCategory;
	status?: string;
	timestamp: number | null;
}

export interface TranscriptSession {
	harness: HarnessName;
	sessionId: string;
	cwd: string | null;
	startedAt: number | null;
	title?: string;
	isSubagent?: boolean;
	isReview?: boolean;
	parentSessionId?: string | null;
	subagentRole?: string | null;
	subagentType?: string | null;
	usageRecords?: UsageRecord[];
	items: TranscriptItem[];
}

export interface TranscriptReadResult {
	harness: HarnessName;
	available: boolean;
	sessions: TranscriptSession[];
	warnings: string[];
}

export interface TranscriptFilters {
	harnesses: Set<HarnessName>;
	projects?: Set<string>;
	date?: string;
	/** Inclusive lower bound in epoch milliseconds. */
	since?: number;
	/** Exclusive upper bound in epoch milliseconds. */
	until?: number;
}

export interface TranscriptSessionMeta {
	isSubagent?: boolean;
	isReview?: boolean;
	parentSessionId?: string | null;
	subagentRole?: string | null;
	subagentType?: string | null;
}

export function newSession(
	harness: HarnessName,
	sessionId: string,
	cwd: string | null,
	startedAt: number | null,
	title?: string,
	meta?: TranscriptSessionMeta,
): TranscriptSession {
	return {
		harness,
		sessionId,
		cwd,
		startedAt,
		title,
		...(meta?.isSubagent !== undefined ? { isSubagent: meta.isSubagent } : {}),
		...(meta?.isReview !== undefined ? { isReview: meta.isReview } : {}),
		...(meta?.parentSessionId !== undefined
			? { parentSessionId: meta.parentSessionId }
			: {}),
		...(meta?.subagentRole !== undefined
			? { subagentRole: meta.subagentRole }
			: {}),
		...(meta?.subagentType !== undefined
			? { subagentType: meta.subagentType }
			: {}),
		items: [],
	};
}

export function addItem(
	session: TranscriptSession,
	item: Omit<TranscriptItem, "order">,
): TranscriptItem {
	const complete = { ...item, order: session.items.length };
	session.items.push(complete);
	return complete;
}

export function addToolCall(
	session: TranscriptSession,
	name: string,
	input: unknown,
	callId: string | null,
	turnId: string,
	timestamp: number | null,
	status?: string,
): TranscriptItem {
	return addItem(session, {
		id: callId ?? `tool-${session.items.length}`,
		turnId,
		role: "tool",
		kind: "tool_call",
		phase: "intermediate",
		name,
		input,
		toolCallId: callId ?? undefined,
		category: categoryForTool(name),
		status,
		timestamp,
	});
}

export function typeOf(value: unknown): string {
	return textOrNull(objectOrEmpty(value).type) ?? "";
}

export function idString(value: unknown): string | null {
	if (typeof value === "string" && value.length > 0) return value;
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	return null;
}

export function contentBlocks(value: unknown): Record<string, unknown>[] {
	if (!Array.isArray(value)) return [];
	return value.map(objectOrEmpty);
}

export function isReasoningType(type: string): boolean {
	const normalized = type.toLowerCase();
	return (
		normalized.includes("reasoning") ||
		normalized.includes("thinking") ||
		normalized === "analysis" ||
		normalized === "encrypted_content"
	);
}

export function textFromContent(value: unknown): string {
	if (typeof value === "string") return value;
	if (!Array.isArray(value)) return "";
	const lines: string[] = [];
	for (const blockValue of value) {
		const block = objectOrEmpty(blockValue);
		const type = typeOf(block);
		if (isReasoningType(type)) continue;
		if (
			type === "text" ||
			type === "input_text" ||
			type === "output_text" ||
			type === "markdown"
		) {
			if (typeof block.text === "string") lines.push(block.text);
			continue;
		}
		if (type === "tool-result" || type === "tool_result") {
			const nested = textFromContent(block.content ?? block.text);
			if (nested) lines.push(nested);
			continue;
		}
		if (type.includes("image")) {
			const name =
				textOrNull(block.filename) ??
				textOrNull(objectOrEmpty(block.source).filename);
			lines.push(name ? `[Image: ${name}]` : "[Image attached]");
			continue;
		}
		if (type === "file" || type.includes("input_file")) {
			const name =
				textOrNull(block.filename) ??
				textOrNull(block.name) ??
				textOrNull(block.path);
			lines.push(name ? `[File: ${name}]` : "[File attached]");
		}
	}
	return lines.join("\n");
}

interface HarnessMessageRule {
	/** Patterns identifying injected/synthetic user messages to drop completely. */
	injectedPatterns?: readonly RegExp[];
	/** Patterns identifying post-strip metadata-only messages to drop completely. */
	emptyAfterCleanPatterns?: readonly RegExp[];
	/** Custom pre-tag-strip extractor; returning a string short-circuits default stripping. */
	extract?: (value: string) => string | null;
	/** Replace the default tag list entirely instead of extending it. */
	replaceDefaultTags?: readonly string[];
	/** Additional tags to strip alongside DEFAULT_USER_MESSAGE_TAGS. */
	extraTags?: readonly string[];
	/** Optional post-strip transform applied after removeTaggedBlocks. */
	postStrip?: (value: string) => string;
}

const DEFAULT_USER_MESSAGE_TAGS = [
	"system-reminder",
	"environment_context",
	"external_codex_apps_open_page",
	"recommended_plugins",
	"skills_instructions",
	"app-context",
	"Work_Context",
	"session-context",
	"auto-slash-command",
	"command-instruction",
	"user-request",
] as const;

const CODEX_EXTRA_TAGS = [
	"codex_internal_context",
	"guardian_tool_descriptions",
	"subagents",
	"turn_aborted",
	"subagent_notification",
	"codex_delegation",
	"image",
] as const;

const CODEX_REQUEST_TAGS = [
	"system-reminder",
	"environment_context",
	"external_codex_apps_open_page",
	"codex_internal_context",
	"guardian_tool_descriptions",
	"subagents",
	"image",
] as const;

const ANTIGRAVITY_USER_MESSAGE_TAGS = [
	"t3_code_instructions",
	"t3_context",
	"runtime_info",
	"pull_request_linking",
	"system-reminder",
	"environment_context",
	"skills_instructions",
] as const;

const CODEX_METADATA_HEADING_RE =
	/^\s*#{0,6}\s*(?:Files mentioned by the user|Referenced chats with Codex|Response annotations)\b/iu;

function removeTaggedBlocks(value: string, tags: readonly string[]): string {
	let text = value;
	for (const tag of tags) {
		const escaped = tag.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
		text = text
			.replace(
				new RegExp(`<${escaped}\\b[^>]*>[\\s\\S]*?<\\/${escaped}\\s*>`, "giu"),
				"",
			)
			.replace(new RegExp(`<${escaped}\\b[^>]*/\\s*>`, "giu"), "");
	}
	return text
		.replaceAll(/[ \t]+\n/gu, "\n")
		.replaceAll(/\n{3,}/gu, "\n\n")
		.trim();
}

function codexMyRequest(value: string): string | null {
	const marker = /(?:^|\n)#{0,6}\s*My request(?: for Codex)?\s*:\s*/iu.exec(
		value,
	);
	if (!marker) return null;
	return value.slice(marker.index + marker[0].length).trim();
}

function extractCodexUserSegments(value: string): MessageSegment[] | null {
	const questionReply = value.match(
		/<send_user_message_question_reply\b[^>]*>([\s\S]*?)<\/send_user_message_question_reply\s*>/iu,
	)?.[1];
	if (questionReply !== undefined) {
		try {
			const parsed: unknown = JSON.parse(questionReply);
			if (Array.isArray(parsed)) {
				const answers = parsed
					.map((entry) => textOrNull(objectOrEmpty(entry).answer))
					.filter((answer): answer is string => answer !== null);
				if (answers.length) {
					return [{ type: "text", text: answers.join("\n") }];
				}
			}
		} catch {
			// Keep the remaining message when the UI wrapper is malformed.
		}
	}

	const annotationSegments = parseCodexAnnotationSegments(value);
	const request = codexMyRequest(value);
	if (annotationSegments !== null || request !== null) {
		const segments: MessageSegment[] = [...(annotationSegments ?? [])];
		const cleanedRequest = request
			? removeTaggedBlocks(request, CODEX_REQUEST_TAGS)
			: "";
		if (cleanedRequest) {
			const citationSegments = parseT3CitationSegments(cleanedRequest);
			if (citationSegments) {
				segments.push(...citationSegments);
			} else {
				segments.push({ type: "text", text: cleanedRequest });
			}
		}
		return normalizeMessageSegments(segments);
	}

	if (CODEX_METADATA_HEADING_RE.test(value)) return [];
	return null;
}

function extractCodexUserMessage(value: string): string | null {
	const segments = extractCodexUserSegments(value);
	if (segments === null) return null;
	return formatSegmentsMarkdown(segments);
}

function extractOpenCodeUserMessage(value: string): string | null {
	const requests = [
		...value.matchAll(/<user-request\b[^>]*>([\s\S]*?)<\/user-request>/giu),
	]
		.map((match) => match[1]?.trim() ?? "")
		.filter(Boolean);
	if (!value.includes("<auto-slash-command") && requests.length === 0) {
		return null;
	}
	if (requests.length > 0) {
		return removeTaggedBlocks(requests.at(-1) ?? "", ["session-context"]);
	}
	const fallback = value.match(
		/(?:^|\n)---\s*\n## User Request\s*\n([\s\S]*?)(?:\n---|$)/iu,
	)?.[1];
	return fallback ? removeTaggedBlocks(fallback, ["session-context"]) : "";
}

const HARNESS_MESSAGE_RULES: Partial<Record<HarnessName, HarnessMessageRule>> =
	{
		codex: {
			injectedPatterns: [
				/^\s*(?:#\s*AGENTS\.md instructions\b|The following is the Codex agent history|<codex_internal_context|<turn_aborted|<subagent_notification|<codex_delegation)\b/iu,
			],
			emptyAfterCleanPatterns: [CODEX_METADATA_HEADING_RE],
			extract: extractCodexUserMessage,
			extraTags: CODEX_EXTRA_TAGS,
		},
		opencode: {
			extract: extractOpenCodeUserMessage,
		},
		antigravity: {
			replaceDefaultTags: ANTIGRAVITY_USER_MESSAGE_TAGS,
			postStrip: (text) =>
				text.replace(/<\/?user_request\b[^>]*>/giu, "").trim(),
		},
		dsh: {
			injectedPatterns: [
				/^\s*Current runtime context\. This snapshot supersedes earlier runtime-context snapshots\./iu,
				/^\s*Time sampled while preparing turn \d+/iu,
			],
		},
	};

export function isInjectedUserMessage(
	harness: HarnessName,
	value: string,
): boolean {
	const patterns = HARNESS_MESSAGE_RULES[harness]?.injectedPatterns;
	return patterns ? patterns.some((pattern) => pattern.test(value)) : false;
}

export function cleanUserMessageWithQuotes(
	harness: HarnessName,
	value: string,
): { text: string; segments?: MessageSegment[] } {
	if (isInjectedUserMessage(harness, value)) return { text: "" };
	const rule = HARNESS_MESSAGE_RULES[harness];
	if (harness === "codex") {
		const codexSegments = extractCodexUserSegments(value);
		if (codexSegments !== null) {
			const hasQuote = codexSegments.some((seg) => seg.type === "quote");
			return {
				text: formatSegmentsMarkdown(codexSegments),
				...(hasQuote ? { segments: codexSegments } : {}),
			};
		}
	}

	const extracted = rule?.extract?.(value);
	if (extracted !== null && extracted !== undefined) {
		const citationSegments = parseT3CitationSegments(extracted);
		if (citationSegments) {
			return {
				text: formatSegmentsMarkdown(citationSegments),
				segments: citationSegments,
			};
		}
		return { text: extracted };
	}

	const tags = rule?.replaceDefaultTags
		? rule.replaceDefaultTags
		: rule?.extraTags
			? [...DEFAULT_USER_MESSAGE_TAGS, ...rule.extraTags]
			: DEFAULT_USER_MESSAGE_TAGS;
	const stripped = removeTaggedBlocks(value, tags);
	const cleaned = rule?.postStrip ? rule.postStrip(stripped) : stripped;

	if (isInjectedUserMessage(harness, cleaned)) return { text: "" };
	if (rule?.emptyAfterCleanPatterns?.some((pattern) => pattern.test(cleaned))) {
		return { text: "" };
	}
	const citationSegments = parseT3CitationSegments(cleaned);
	if (citationSegments) {
		return {
			text: formatSegmentsMarkdown(citationSegments),
			segments: citationSegments,
		};
	}
	return { text: cleaned };
}

export function cleanUserMessage(harness: HarnessName, value: string): string {
	return cleanUserMessageWithQuotes(harness, value).text;
}

export interface SelectItemsOptions {
	includeReasoning?: boolean;
	includeAgentMessages?: boolean;
}

/**
 * Selects which transcript items belong to each detail level, shared across UI
 * viewing and Markdown export so every harness behaves consistently.
 */
export function selectItemsForDetail(
	session: TranscriptSession,
	detail: ExportDetail,
	options?: SelectItemsOptions,
): TranscriptItem[] {
	const includeReasoning = options?.includeReasoning;
	const includeAgentMessages = options?.includeAgentMessages;
	const items = session.items.filter((item) => {
		if (
			item.role === "user" &&
			isInjectedUserMessage(session.harness, item.text ?? "")
		) {
			return false;
		}
		if (item.kind === "reasoning") {
			if (includeReasoning === false) return false;
			return Boolean(item.text?.trim());
		}
		return item.kind !== "other" || Boolean(item.text?.trim());
	});

	const matchesReasoning = (item: TranscriptItem) =>
		includeReasoning === true && item.kind === "reasoning";
	const matchesAgentMessage = (item: TranscriptItem) =>
		includeAgentMessages === true && isAgentMessageItem(item);

	if (detail === "user_only") {
		return items.filter(
			(item) =>
				(item.kind === "message" && item.role === "user") ||
				matchesReasoning(item),
		);
	}

	if (detail === "chat_compact") {
		const byTurn = new Map<string, TranscriptItem[]>();
		for (const item of items) {
			if (item.kind !== "message" || item.role !== "assistant") continue;
			const list = byTurn.get(item.turnId) ?? [];
			list.push(item);
			byTurn.set(item.turnId, list);
		}
		const keepAssistant = new Set<TranscriptItem>();
		for (const assistants of byTurn.values()) {
			const explicitFinals = assistants.filter((a) => a.phase === "final");
			if (explicitFinals.length > 0) {
				for (const item of explicitFinals) keepAssistant.add(item);
				continue;
			}
			// Harnesses without explicit `phase: "final"` markers still owe the user
			// the turn's closing assistant reply rather than dropping all replies.
			const lastUnknown = [...assistants]
				.reverse()
				.find((a) => a.phase === "unknown");
			const fallback = lastUnknown ?? assistants.at(-1);
			if (fallback) keepAssistant.add(fallback);
		}
		return items.filter(
			(item) =>
				(item.kind === "message" &&
					(item.role === "user" || keepAssistant.has(item))) ||
				matchesReasoning(item) ||
				matchesAgentMessage(item),
		);
	}

	if (detail === "chat") {
		return items.filter(
			(item) =>
				(item.kind === "message" &&
					(item.role === "user" || item.role === "assistant")) ||
				matchesReasoning(item) ||
				matchesAgentMessage(item),
		);
	}

	if (detail === "chat_tools") {
		return items.filter(
			(item) =>
				(item.kind === "message" &&
					(item.role === "user" || item.role === "assistant")) ||
				item.kind === "tool_call" ||
				isIncomingAgentMessageItem(item) ||
				matchesReasoning(item),
		);
	}

	if (detail === "agent") {
		return items.filter(
			(item) =>
				(item.kind === "message" &&
					(item.role === "user" || item.role === "assistant")) ||
				(includeReasoning !== false && item.kind === "reasoning") ||
				item.kind === "tool_call" ||
				item.kind === "tool_result" ||
				isIncomingAgentMessageItem(item),
		);
	}

	return items;
}

export function categoryForTool(name: string): ToolCategory {
	const normalized = name.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "_");
	if (
		/(^|_)(bash|shell|command|exec|exec_command|shell_command|run_command|command_status|send_command_input|terminal)(_|$)/u.test(
			normalized,
		)
	) {
		return "command";
	}
	if (
		/(^|_)(read|view|grep|glob|search|find|list|ls|cat|read_file|view_file|view_file_outline|view_code_item|grep_search|find_by_name|list_dir|list_directory|find_file|read_url_content|search_web|read_resource|list_resources|webfetch|websearch|web_search|web_fetch|read_directory|read_image|codesearch)(_|$)/u.test(
			normalized,
		)
	) {
		return "read";
	}
	if (
		/(^|_)(write|edit|patch|apply_patch|replace|replace_file_content|multi_replace_file_content|write_to_file|write_file|edit_file|save|delete|remove|move|rename|mkdir|create_file|create_dir)(_|$)/u.test(
			normalized,
		)
	) {
		return "write";
	}
	return "other";
}

export function readJsonlFile(filePath: string): unknown[] {
	const bytes = readFileSync(filePath);
	const text = /\.zstd?$/u.test(filePath)
		? zstdDecompressSync(bytes).toString("utf8")
		: bytes.toString("utf8");
	return parseJsonl(text);
}

function inferUnknownFinalMessageInTurn(
	turnItems: readonly TranscriptItem[],
): void {
	let lastToolOrder = -1;
	for (const item of turnItems) {
		if (
			item.role === "assistant" &&
			item.kind === "message" &&
			item.phase === "final"
		) {
			return;
		}
		if (item.kind === "tool_call" && item.order > lastToolOrder) {
			lastToolOrder = item.order;
		}
	}
	let final: TranscriptItem | undefined;
	for (const item of turnItems) {
		if (
			item.role === "assistant" &&
			item.kind === "message" &&
			item.phase === "unknown" &&
			item.order > lastToolOrder
		) {
			final = item;
		}
	}
	if (!final) return;
	for (const item of turnItems) {
		if (
			item.role === "assistant" &&
			item.kind === "message" &&
			item.phase === "unknown"
		) {
			item.phase = item === final ? "final" : "intermediate";
		}
	}
}

export function inferFinalMessages(session: TranscriptSession): void {
	const byTurn = new Map<string, TranscriptItem[]>();
	for (const item of session.items) {
		let list = byTurn.get(item.turnId);
		if (!list) {
			list = [];
			byTurn.set(item.turnId, list);
		}
		list.push(item);
	}
	for (const turnItems of byTurn.values()) {
		inferUnknownFinalMessageInTurn(turnItems);
	}
}

export function inferUnknownFinalMessage(
	session: TranscriptSession,
	turnId: string,
): void {
	const turnItems: TranscriptItem[] = [];
	for (const item of session.items) {
		if (item.turnId === turnId) turnItems.push(item);
	}
	inferUnknownFinalMessageInTurn(turnItems);
}

export function inferUnknownFinalMessages(sessions: TranscriptSession[]): void {
	for (const session of sessions) inferFinalMessages(session);
}

export function openReadonlyDatabase(dbPath: string): Database {
	return openSafeReadonlyDatabase(dbPath, { allowSnapshotCopy: false }).db;
}

export { tablesIn };

export function shaSegment(value: string): string {
	return createHash("sha256").update(value).digest("hex").slice(0, 10);
}
