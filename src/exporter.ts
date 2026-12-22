import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { safeBasename } from "./platform/normalizer";
import {
	extractAgentMessage,
	isIncomingAgentMessageItem,
} from "./tools/agent-message";
import {
	normalizeToolOperations,
	pairToolItems,
	unwrapToolOutput,
} from "./tools/normalize";
import {
	type ExportDetail,
	selectItemsForDetail,
	shaSegment,
	type TranscriptItem,
	type TranscriptSession,
} from "./transcripts";
import { formatSegmentsMarkdown } from "./transcripts/quotes";
import type { UsageRecord } from "./types";

export interface MarkdownExportOptions {
	outputDirectory: string;
	detail: ExportDetail;
	includeTimestamps: boolean;
	includeTokenStats: boolean;
	includeReasoning?: boolean;
	includeAgentMessages?: boolean;
}

export interface MarkdownExportResult {
	filesWritten: number;
	filesRemoved: number;
	indexPath: string;
	warnings: string[];
}

const MAX_TITLE_LENGTH = 120;

function formatTimestamp(value: number | null): string | null {
	if (value === null || !Number.isFinite(value)) return null;
	const date = new Date(value);
	if (Number.isNaN(date.valueOf())) return null;
	const pad = (part: number) => String(part).padStart(2, "0");
	return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function roleTag(item: TranscriptItem): string {
	if (item.role === "user") return "USER";
	if (item.role === "assistant") return "ASSISTANT";
	if (item.role === "system") return "SYSTEM";
	if (item.role === "developer") return "DEVELOPER";
	return item.role === "tool" ? "TOOL" : "OTHER";
}

interface TokenTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	reasoning: number;
	requests: number;
}

function emptyTokenTotals(): TokenTotals {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		reasoning: 0,
		requests: 0,
	};
}

function addUsage(totals: TokenTotals, record: UsageRecord): void {
	totals.input += record.inputTokens;
	totals.output += record.outputTokens;
	totals.cacheRead += record.cacheReadTokens;
	totals.cacheWrite += record.cacheWriteTokens;
	totals.reasoning += record.reasoningTokens;
	if (!record.messageId.endsWith(":cumulative-total")) totals.requests += 1;
}

function number(value: number): string {
	return new Intl.NumberFormat("en-US").format(value);
}

function tokenDetails(totals: TokenTotals): string {
	const details = [
		`${number(totals.input)} input`,
		`${number(totals.output)} output`,
	];
	if (totals.cacheRead) details.push(`${number(totals.cacheRead)} cache read`);
	if (totals.cacheWrite)
		details.push(`${number(totals.cacheWrite)} cache write`);
	if (totals.reasoning) details.push(`${number(totals.reasoning)} reasoning`);
	if (totals.requests) {
		const unit = totals.requests === 1 ? "request" : "requests";
		details.push(`${number(totals.requests)} ${unit}`);
	}
	return details.join(", ");
}

function conversationTokenLine(records: UsageRecord[]): string | null {
	if (!records.length) return null;
	const cumulative = records.filter((record) =>
		record.messageId.endsWith(":cumulative-total"),
	);
	const basis = cumulative.length
		? [cumulative.at(-1) as UsageRecord]
		: records;
	const totals = emptyTokenTotals();
	for (const record of basis) addUsage(totals, record);
	if (cumulative.length)
		totals.requests = records.filter(
			(record) => !record.messageId.endsWith(":cumulative-total"),
		).length;
	return `Token Usage: ${tokenDetails(totals)}`;
}

interface IndexedTimestampItem {
	timestamp: number;
	item: TranscriptItem;
}

function buildTimedIndex(
	items: readonly TranscriptItem[],
): IndexedTimestampItem[] {
	const timed: IndexedTimestampItem[] = [];
	for (const item of items) {
		if (item.timestamp !== null && Number.isFinite(item.timestamp)) {
			timed.push({ timestamp: item.timestamp, item });
		}
	}
	timed.sort((a, b) => a.timestamp - b.timestamp);
	return timed;
}

function latestTimedItemAtOrBefore(
	timed: readonly IndexedTimestampItem[],
	timestamp: number,
): TranscriptItem | undefined {
	let lo = 0;
	let hi = timed.length - 1;
	let best = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const entry = timed[mid];
		if (!entry) break;
		if (entry.timestamp <= timestamp) {
			best = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return best >= 0 ? timed[best]?.item : undefined;
}

function closestIndexedByTimestamp(
	timed: readonly IndexedTimestampItem[],
	items: readonly TranscriptItem[],
	timestamp: number | null,
): TranscriptItem | undefined {
	if (!items.length) return undefined;
	if (timestamp === null || !timed.length) return items.at(-1);
	let lo = 0;
	let hi = timed.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		const entry = timed[mid];
		if (!entry) break;
		if (entry.timestamp < timestamp) {
			lo = mid + 1;
		} else {
			hi = mid;
		}
	}
	const right = timed[lo];
	const left = lo > 0 ? timed[lo - 1] : undefined;
	if (!left) return right?.item;
	if (!right) return left.item;
	return Math.abs(left.timestamp - timestamp) <=
		Math.abs(right.timestamp - timestamp)
		? left.item
		: right.item;
}

function firstItemAfterOrder(
	itemsOrdered: readonly TranscriptItem[],
	order: number,
): TranscriptItem | undefined {
	let lo = 0;
	let hi = itemsOrdered.length - 1;
	let best = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const item = itemsOrdered[mid];
		if (!item) break;
		if (item.order > order) {
			best = mid;
			hi = mid - 1;
		} else {
			lo = mid + 1;
		}
	}
	return best >= 0 ? itemsOrdered[best] : undefined;
}

function usageByAssistantMessage(
	session: TranscriptSession,
	detail: ExportDetail,
	visibleItems: TranscriptItem[],
): Map<string, UsageRecord[]> {
	const result = new Map<string, UsageRecord[]>();
	if (detail === "user_only") return result;

	const visibleAssistant = visibleItems
		.filter((item) => item.kind === "message" && item.role === "assistant")
		.sort((a, b) => a.order - b.order);
	if (!visibleAssistant.length) return result;

	const allAssistant: TranscriptItem[] = [];
	const users: TranscriptItem[] = [];
	const knownTurns = new Set<string>();
	const callsByTurn = new Map<string, TranscriptItem[]>();

	for (const item of session.items) {
		knownTurns.add(item.turnId);
		if (item.kind === "message" && item.role === "assistant") {
			allAssistant.push(item);
		} else if (item.role === "user" && item.kind === "message") {
			users.push(item);
		} else if (item.kind === "tool_call") {
			const list = callsByTurn.get(item.turnId) ?? [];
			list.push(item);
			callsByTurn.set(item.turnId, list);
		}
	}

	const timedUsers = buildTimedIndex(users);
	const timedAllAssistant = buildTimedIndex(allAssistant);
	const timedVisibleAll = buildTimedIndex(visibleAssistant);
	const lastAllAssistant = allAssistant.at(-1);

	const visibleByTurn = new Map<string, TranscriptItem[]>();
	const timedVisibleByTurn = new Map<string, IndexedTimestampItem[]>();
	const lastFinalByTurn = new Map<string, TranscriptItem>();
	let globalLastFinal: TranscriptItem | undefined;
	const visibleByMsgId = new Map<string, TranscriptItem>();
	const visibleByTurnMsgId = new Map<string, Map<string, TranscriptItem>>();

	for (const item of visibleAssistant) {
		const list = visibleByTurn.get(item.turnId) ?? [];
		list.push(item);
		visibleByTurn.set(item.turnId, list);

		if (item.phase === "final") {
			globalLastFinal = item;
			lastFinalByTurn.set(item.turnId, item);
		}

		let turnMsgMap = visibleByTurnMsgId.get(item.turnId);
		if (!turnMsgMap) {
			turnMsgMap = new Map<string, TranscriptItem>();
			visibleByTurnMsgId.set(item.turnId, turnMsgMap);
		}
		turnMsgMap.set(item.id, item);
		if (item.usageId) turnMsgMap.set(item.usageId, item);

		if (!visibleByMsgId.has(item.id)) visibleByMsgId.set(item.id, item);
		if (item.usageId && !visibleByMsgId.has(item.usageId)) {
			visibleByMsgId.set(item.usageId, item);
		}
	}

	for (const [turnId, list] of visibleByTurn) {
		timedVisibleByTurn.set(turnId, buildTimedIndex(list));
	}

	const timedCallsByTurn = new Map<string, IndexedTimestampItem[]>();
	for (const [turnId, list] of callsByTurn) {
		timedCallsByTurn.set(turnId, buildTimedIndex(list));
	}

	const turnForRecordFast = (record: UsageRecord): string | undefined => {
		if (record.turnId && knownTurns.has(record.turnId)) return record.turnId;
		const timestamp = record.timestamp;
		if (timestamp !== null) {
			const latestUser = latestTimedItemAtOrBefore(timedUsers, timestamp);
			if (latestUser) return latestUser.turnId;
			const nearestAssistant = closestIndexedByTimestamp(
				timedAllAssistant,
				allAssistant,
				timestamp,
			);
			if (nearestAssistant) return nearestAssistant.turnId;
		}
		return lastAllAssistant?.turnId;
	};

	const append = (item: TranscriptItem | undefined, record: UsageRecord) => {
		if (!item) return;
		const records = result.get(item.id) ?? [];
		records.push(record);
		result.set(item.id, records);
	};

	for (const record of session.usageRecords ?? []) {
		const isForeignSubagentRecord =
			Boolean(record.isSubagent) &&
			(!session.isSubagent || record.sessionId !== session.sessionId);
		if (
			isForeignSubagentRecord ||
			record.messageId.endsWith(":cumulative-total")
		)
			continue;
		const turnId = turnForRecordFast(record);
		const sameTurn = turnId ? visibleByTurn.get(turnId) : undefined;
		const candidates = sameTurn?.length ? sameTurn : visibleAssistant;
		const candidateTimed =
			sameTurn?.length && turnId
				? (timedVisibleByTurn.get(turnId) ?? timedVisibleAll)
				: timedVisibleAll;

		if (detail === "chat_compact") {
			const final =
				sameTurn?.length && turnId
					? lastFinalByTurn.get(turnId)
					: globalLastFinal;
			append(
				final ??
					closestIndexedByTimestamp(
						candidateTimed,
						candidates,
						record.timestamp,
					) ??
					candidates.at(-1),
				record,
			);
			continue;
		}

		const exact =
			sameTurn?.length && turnId
				? visibleByTurnMsgId.get(turnId)?.get(record.messageId)
				: visibleByMsgId.get(record.messageId);
		if (exact) {
			append(exact, record);
			continue;
		}

		const sameTurnCalls = turnId ? (callsByTurn.get(turnId) ?? []) : [];
		const sameTurnCallsTimed = turnId
			? (timedCallsByTurn.get(turnId) ?? [])
			: [];
		const nearestCall = closestIndexedByTimestamp(
			sameTurnCallsTimed,
			sameTurnCalls,
			record.timestamp,
		);
		if (
			nearestCall &&
			record.timestamp !== null &&
			nearestCall.timestamp !== null &&
			Math.abs(nearestCall.timestamp - record.timestamp) <= 5_000
		) {
			const afterCall = firstItemAfterOrder(candidates, nearestCall.order);
			append(
				afterCall ??
					closestIndexedByTimestamp(
						candidateTimed,
						candidates,
						record.timestamp,
					) ??
					candidates.at(-1),
				record,
			);
			continue;
		}
		append(
			closestIndexedByTimestamp(candidateTimed, candidates, record.timestamp) ??
				candidates.at(-1),
			record,
		);
	}
	return result;
}

function modelTokenSummaries(records: UsageRecord[]): string[] {
	const byModel = new Map<string, TokenTotals>();
	for (const record of records) {
		const model = record.model || "Unknown model";
		const totals = byModel.get(model) ?? emptyTokenTotals();
		addUsage(totals, record);
		byModel.set(model, totals);
	}
	return [...byModel.entries()].map(
		([model, totals]) => `${model}: ${tokenDetails(totals)}`,
	);
}

function safeValue(value: unknown): string {
	if (typeof value === "string") return value;
	if (value === undefined) return "(no recorded input/output)";
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

function commandValue(value: unknown): string {
	if (typeof value === "string") return value;
	if (Array.isArray(value) && value.every((item) => typeof item === "string"))
		return value.join("\n");
	if (typeof value === "object" && value !== null) {
		for (const [key, child] of Object.entries(value)) {
			if (/(command|cmd|script)$/iu.test(key) && typeof child === "string")
				return child;
		}
	}
	return safeValue(value);
}

function codeFence(content: string): string {
	const longestRun = Math.max(
		0,
		...(content.match(/`+/gu) ?? []).map((match) => match.length),
	);
	const fence = "`".repeat(Math.max(3, longestRun + 1));
	return `${fence}text\n${content}\n${fence}`;
}

function truncate(value: string, maxLength: number): string {
	if (value.length <= maxLength) return value;
	return `${value.slice(0, maxLength)}\n\n… output shortened …`;
}

function collectPaths(value: unknown): string[] {
	const paths = new Set<string>();
	const visit = (current: unknown, key = "", depth = 0): void => {
		if (depth > 8) return;
		if (typeof current === "string") {
			const normalizedKey = key
				.replaceAll(/([a-z])([A-Z])/gu, "$1_$2")
				.toLowerCase();
			if (
				/(path|paths|file|files|filename|file_name|directory)$/u.test(
					normalizedKey,
				)
			)
				paths.add(current);
			return;
		}
		if (Array.isArray(current)) {
			for (const entry of current) visit(entry, key, depth + 1);
			return;
		}
		if (typeof current !== "object" || current === null) return;
		for (const [childKey, childValue] of Object.entries(current)) {
			if (/^(content|text|output|stdout|stderr)$/iu.test(childKey)) continue;
			visit(childValue, childKey, depth + 1);
		}
	};
	visit(value);
	return [...paths];
}

function agentCallMarkdown(
	item: TranscriptItem,
	detail: ExportDetail,
	includeTimestamps: boolean,
): string {
	const name = item.name ?? "tool";
	const category = item.category ?? "other";
	const timestamp = includeTimestamps ? formatTimestamp(item.timestamp) : null;
	const label = `[TOOL ${name}]${timestamp ? ` (${timestamp})` : ""}${item.status ? ` ${item.status}` : ""}`;
	if (detail === "agent_full") {
		return `${label}\n${codeFence(safeValue(item.input))}`;
	}
	if (category === "command") {
		return `${label} ${commandValue(item.input)}`;
	}
	const paths = collectPaths(item.input);
	if (paths.length)
		return `${label} ${paths.map((value) => `\`${value}\``).join(", ")}`;
	if (item.input !== undefined)
		return `${label}\n${codeFence(truncate(safeValue(item.input), 2_000))}`;
	return label;
}

function resolvedResultName(
	item: TranscriptItem,
	pairedCall?: TranscriptItem,
): string | undefined {
	if (item.name && item.name !== "tool") return item.name;
	return pairedCall?.name ?? item.name;
}

function compactToolMarkdown(
	item: TranscriptItem,
	includeTimestamps: boolean,
): string {
	const operations = normalizeToolOperations(item);
	const timestamp = includeTimestamps ? formatTimestamp(item.timestamp) : null;
	const tsSuffix = timestamp ? ` (${timestamp})` : "";
	if (!operations.length) {
		return agentCallMarkdown(item, "agent", includeTimestamps);
	}
	return operations
		.map((op) => {
			const parts = [`[TOOL ${op.rawName}]${tsSuffix}`];
			if (op.target) parts.push(`\`${op.target}\``);
			if (op.meta) parts.push(`(${op.meta})`);
			return parts.join(" ");
		})
		.join("\n");
}

function toolResultMarkdown(
	item: TranscriptItem,
	detail: ExportDetail,
	includeTimestamps: boolean,
	pairedCall?: TranscriptItem,
): string {
	const timestamp = includeTimestamps ? formatTimestamp(item.timestamp) : null;
	const name = resolvedResultName(item, pairedCall);
	const label = `[TOOL RESULT${name ? ` ${name}` : ""}]${timestamp ? ` (${timestamp})` : ""}${item.status ? ` ${item.status}` : ""}`;
	const unwrapped = unwrapToolOutput(item.output, item.text);
	const body =
		unwrapped !== null
			? unwrapped
			: item.output !== undefined
				? safeValue(item.output)
				: (item.text ?? "");
	if (detail === "agent_full") {
		return body ? `${label}\n${codeFence(body)}` : label;
	}
	return `${label}${body ? `\n${codeFence(truncate(body, 600))}` : ""}`;
}

function agentMessageMarkdown(
	item: TranscriptItem,
	detail: ExportDetail,
	includeTimestamps: boolean,
): string | null {
	const msg = extractAgentMessage(item);
	if (!msg) return null;
	const timestamp = includeTimestamps ? formatTimestamp(item.timestamp) : null;
	const recipientPart = msg.recipient ? ` -> \`${msg.recipient}\`` : "";
	const statusPart =
		(detail === "agent" || detail === "agent_full") && item.status
			? ` ${item.status}`
			: "";
	const header = `[TOOL ${msg.toolName}]${recipientPart}${timestamp ? ` (${timestamp})` : ""}${statusPart}`;
	return `${header}\n\n${msg.body.trimEnd()}`;
}

function incomingAgentMessageMarkdown(
	item: TranscriptItem,
	includeTimestamps: boolean,
): string | null {
	const body = (item.text ?? "").trimEnd();
	if (!body) return null;
	const sender =
		item.input &&
		typeof item.input === "object" &&
		!Array.isArray(item.input) &&
		typeof (item.input as Record<string, unknown>).sender === "string"
			? ((item.input as Record<string, unknown>).sender as string).trim()
			: undefined;
	const timestamp = includeTimestamps ? formatTimestamp(item.timestamp) : null;
	const senderPart = sender ? ` <- \`${sender}\`` : "";
	const header = `[AGENT MESSAGE${senderPart}]${timestamp ? ` (${timestamp})` : ""}`;
	return `${header}\n\n${body}`;
}

function renderItem(
	item: TranscriptItem,
	detail: ExportDetail,
	includeTimestamps: boolean,
	usage: UsageRecord[],
	pairedCall?: TranscriptItem,
): string | null {
	const timestamp = includeTimestamps ? formatTimestamp(item.timestamp) : null;
	if (isIncomingAgentMessageItem(item)) {
		return incomingAgentMessageMarkdown(item, includeTimestamps);
	}
	if (item.kind === "tool_call") {
		const agentMessage = agentMessageMarkdown(item, detail, includeTimestamps);
		if (agentMessage !== null) return agentMessage;
	}
	if (detail === "chat_tools" && item.kind === "tool_call") {
		return compactToolMarkdown(item, includeTimestamps);
	}
	if (item.kind === "tool_call")
		return agentCallMarkdown(item, detail, includeTimestamps);
	if (item.kind === "tool_result")
		return toolResultMarkdown(item, detail, includeTimestamps, pairedCall);
	if (item.kind === "reasoning") {
		const body = (item.text ?? "").trimEnd();
		if (!body) return null;
		const metaSuffix = timestamp ? ` (${timestamp})` : "";
		const quoted = body
			.split("\n")
			.map((line) => (line ? `> ${line}` : ">"))
			.join("\n");
		return `[REASONING]${metaSuffix}:\n${quoted}`;
	}
	const metaParts: string[] = [];
	if (timestamp) metaParts.push(timestamp);
	if (item.kind === "message" && item.role === "assistant" && usage.length) {
		metaParts.push(...modelTokenSummaries(usage));
	}
	const metaSuffix = metaParts.length ? ` (${metaParts.join(", ")})` : "";
	const body = (
		item.segments?.length
			? formatSegmentsMarkdown(item.segments)
			: (item.text ?? "")
	).trimEnd();
	if (
		body.startsWith(">") ||
		item.segments?.some((segment) => segment.type === "quote")
	) {
		return `[${roleTag(item)}]${metaSuffix}:\n${body}`;
	}
	return `[${roleTag(item)}]${metaSuffix}: ${body}`;
}

function safeSegment(value: string): string {
	const normalized = value
		.normalize("NFKD")
		.replaceAll(/[^\p{L}\p{N}._-]+/gu, "-")
		.replaceAll(/^-+|-+$/gu, "")
		.slice(0, 64);
	return normalized || "unknown";
}

function displayTitle(session: TranscriptSession): string {
	const title = (session.title?.trim() || session.sessionId)
		.replaceAll(/\s+/gu, " ")
		.trim();
	const characters = Array.from(title);
	if (characters.length <= MAX_TITLE_LENGTH) return title;
	return `${characters
		.slice(0, MAX_TITLE_LENGTH - 1)
		.join("")
		.trimEnd()}…`;
}

function markdownLinkLabel(value: string): string {
	return value.replaceAll(/[\\[\]]/gu, "\\$&");
}

function sessionRelativePath(session: TranscriptSession): string {
	const projectName = session.cwd
		? safeBasename(session.cwd)
		: "unknown-project";
	const projectSegment = `${safeSegment(projectName)}-${shaSegment(session.cwd ?? "unknown")}`;
	const sessionSegment = `${safeSegment(session.sessionId)}-${shaSegment(session.sessionId)}`;
	return path.posix.join(
		session.harness,
		projectSegment,
		`${sessionSegment}.md`,
	);
}

export interface TurnRangeFilter {
	start?: number | null;
	end?: number | null;
}

export interface TurnRangeFilterResult {
	session: TranscriptSession;
	totalTurns: number;
	start: number;
	end: number;
	minTimestamp: number | null;
	maxTimestamp: number | null;
}

function isOrderedByItemOrder(items: readonly TranscriptItem[]): boolean {
	for (let i = 1; i < items.length; i += 1) {
		if ((items[i]?.order ?? 0) < (items[i - 1]?.order ?? 0)) return false;
	}
	return true;
}

/**
 * Filter a transcript session to a 1-based inclusive turn range ordered identically to
 * `buildTurns()` (earliest `item.order`, with usage-only turns appended in order).
 */
export function filterSessionByTurnRange(
	session: TranscriptSession,
	range: TurnRangeFilter,
): TurnRangeFilterResult {
	const orderedItems = isOrderedByItemOrder(session.items)
		? session.items
		: [...session.items].sort((left, right) => left.order - right.order);

	const knownTurns = new Set<string>();
	const userItems: TranscriptItem[] = [];
	let fallbackUserTurnId: string | null = null;
	const order = new Map<string, number>();

	for (const item of orderedItems) {
		knownTurns.add(item.turnId);
		if (item.role === "user" && item.kind === "message") {
			fallbackUserTurnId = item.turnId;
			userItems.push(item);
		}
		const existingOrder = order.get(item.turnId);
		if (existingOrder === undefined || item.order < existingOrder) {
			order.set(item.turnId, item.order);
		}
	}

	const timedUsers = buildTimedIndex(userItems);
	const fallbackTurnId = fallbackUserTurnId ?? "untracked";
	const usageRecords = session.usageRecords ?? [];
	const usageTurnIds = new Set<string>();
	const recordTurnIds: string[] = new Array(usageRecords.length);

	for (let i = 0; i < usageRecords.length; i += 1) {
		const record = usageRecords[i] as UsageRecord;
		let turnId: string;
		if (record.turnId && knownTurns.has(record.turnId)) {
			turnId = record.turnId;
		} else if (record.timestamp !== null && timedUsers.length > 0) {
			turnId =
				latestTimedItemAtOrBefore(timedUsers, record.timestamp)?.turnId ??
				record.turnId ??
				fallbackTurnId;
		} else {
			turnId = record.turnId ?? fallbackTurnId;
		}
		recordTurnIds[i] = turnId;
		usageTurnIds.add(turnId);
	}

	const turnIds = [...new Set([...order.keys(), ...usageTurnIds])].sort(
		(left, right) => (order.get(left) ?? 1e9) - (order.get(right) ?? 1e9),
	);
	const totalTurns = turnIds.length;

	if (totalTurns === 0) {
		return {
			session: {
				...session,
				items: [],
				...(session.usageRecords !== undefined ? { usageRecords: [] } : {}),
			},
			totalTurns: 0,
			start: 0,
			end: 0,
			minTimestamp: null,
			maxTimestamp: null,
		};
	}

	const rawStart =
		range.start !== null &&
		range.start !== undefined &&
		Number.isFinite(range.start)
			? Math.max(1, Math.trunc(range.start))
			: 1;
	const rawEnd =
		range.end !== null && range.end !== undefined && Number.isFinite(range.end)
			? Math.min(totalTurns, Math.trunc(range.end))
			: totalTurns;

	if (rawStart > rawEnd) {
		return {
			session: {
				...session,
				items: [],
				...(session.usageRecords !== undefined ? { usageRecords: [] } : {}),
			},
			totalTurns,
			start: rawStart,
			end: rawEnd,
			minTimestamp: null,
			maxTimestamp: null,
		};
	}

	const selectedTurnIds = new Set(turnIds.slice(rawStart - 1, rawEnd));
	const filteredItems = orderedItems.filter((item) =>
		selectedTurnIds.has(item.turnId),
	);
	const filteredRecords = usageRecords.filter((_, index) =>
		selectedTurnIds.has(recordTurnIds[index] as string),
	);

	let minTimestamp = Infinity;
	let maxTimestamp = -Infinity;
	for (const item of filteredItems) {
		if (item.timestamp !== null && Number.isFinite(item.timestamp)) {
			if (item.timestamp < minTimestamp) minTimestamp = item.timestamp;
			if (item.timestamp > maxTimestamp) maxTimestamp = item.timestamp;
		}
	}
	for (const record of filteredRecords) {
		if (record.timestamp !== null && Number.isFinite(record.timestamp)) {
			if (record.timestamp < minTimestamp) minTimestamp = record.timestamp;
			if (record.timestamp > maxTimestamp) maxTimestamp = record.timestamp;
		}
	}
	const hasTimestampBounds = minTimestamp <= maxTimestamp;

	return {
		session: {
			...session,
			items: filteredItems,
			...(session.usageRecords !== undefined
				? { usageRecords: filteredRecords }
				: {}),
		},
		totalTurns,
		start: rawStart,
		end: rawEnd,
		minTimestamp: hasTimestampBounds ? minTimestamp : null,
		maxTimestamp: hasTimestampBounds ? maxTimestamp : null,
	};
}

export interface RenderSessionOptions {
	detail: ExportDetail;
	includeTimestamps?: boolean;
	includeTokenStats?: boolean;
	includeReasoning?: boolean;
	includeAgentMessages?: boolean;
	turnStart?: number;
	turnEnd?: number;
}

export function renderSessionMarkdown(
	session: TranscriptSession,
	options: RenderSessionOptions,
): string | null {
	return renderSession(
		session,
		options.detail,
		options.includeTimestamps ?? true,
		options.includeTokenStats ?? false,
		options.includeReasoning,
		options.includeAgentMessages,
		options.turnStart,
		options.turnEnd,
	);
}

function renderSession(
	session: TranscriptSession,
	detail: ExportDetail,
	includeTimestamps: boolean,
	includeTokenStats: boolean,
	includeReasoning?: boolean,
	includeAgentMessages?: boolean,
	turnStart?: number,
	turnEnd?: number,
): string | null {
	const hasTurnRange = turnStart !== undefined || turnEnd !== undefined;
	const filtered = hasTurnRange
		? filterSessionByTurnRange(session, { start: turnStart, end: turnEnd })
		: null;
	const targetSession = filtered ? filtered.session : session;

	const items = selectItemsForDetail(targetSession, detail, {
		includeReasoning,
		includeAgentMessages,
	});
	if (!items.length) return null;
	const pairedCallByResult = new Map<TranscriptItem, TranscriptItem>();
	for (const pair of pairToolItems(targetSession.items)) {
		if (pair.call.kind !== "tool_call") continue;
		for (const res of pair.results) {
			pairedCallByResult.set(res, pair.call);
		}
	}

	const title = displayTitle(targetSession);
	const lines = [`# ${title}`];
	if (filtered && filtered.totalTurns > 0 && filtered.start <= filtered.end) {
		lines.push(
			"",
			`Turns: ${filtered.start}-${filtered.end} / ${filtered.totalTurns}`,
		);
	}
	const usageRecords = targetSession.usageRecords ?? [];
	const tokenLine = includeTokenStats
		? conversationTokenLine(usageRecords)
		: null;
	if (tokenLine) lines.push("", tokenLine);
	const usageByMessage = includeTokenStats
		? usageByAssistantMessage(targetSession, detail, items)
		: new Map<string, UsageRecord[]>();
	const renderedItems = items
		.map((item) =>
			renderItem(
				item,
				detail,
				includeTimestamps,
				usageByMessage.get(item.id) ?? [],
				pairedCallByResult.get(item),
			),
		)
		.filter((part): part is string => part !== null);
	if (!renderedItems.length) return null;
	lines.push("", renderedItems.join("\n\n"));
	return `${lines.join("\n").trimEnd()}\n`;
}

function writeGeneratedFile(destination: string, content: string): void {
	writeFileSync(destination, content, "utf8");
}

export function exportSessionsToMarkdown(
	sessions: TranscriptSession[],
	options: MarkdownExportOptions,
): MarkdownExportResult {
	const warnings: string[] = [];
	const outputDirectory = path.resolve(options.outputDirectory);
	try {
		mkdirSync(outputDirectory, { recursive: true });
	} catch (error) {
		return {
			filesWritten: 0,
			filesRemoved: 0,
			indexPath: path.join(outputDirectory, "_index.md"),
			warnings: [`Failed to create ${outputDirectory} (${String(error)})`],
		};
	}
	const indexEntries: string[] = [];
	const expectedFiles = new Set<string>();
	let filesWritten = 0;
	for (const session of sessions) {
		const content = renderSession(
			session,
			options.detail,
			options.includeTimestamps,
			options.includeTokenStats,
			options.includeReasoning,
			options.includeAgentMessages,
		);
		if (!content) continue;
		const relative = sessionRelativePath(session);
		const destination = path.join(outputDirectory, relative);
		expectedFiles.add(path.resolve(destination));
		try {
			mkdirSync(path.dirname(destination), { recursive: true });
			writeGeneratedFile(destination, content);
			filesWritten += 1;
			indexEntries.push(
				`- [${markdownLinkLabel(displayTitle(session))}](${relative})`,
			);
		} catch (error) {
			warnings.push(`Failed to write ${destination} (${String(error)})`);
		}
	}
	const indexPath = path.join(outputDirectory, "_index.md");
	expectedFiles.add(path.resolve(indexPath));
	const index = [
		"# Conversations",
		"",
		...(indexEntries.length ? indexEntries : ["No matching sessions found."]),
		"",
	].join("\n");
	try {
		writeGeneratedFile(indexPath, index);
	} catch (error) {
		warnings.push(`Failed to write ${indexPath} (${String(error)})`);
	}
	const filesRemoved = 0;
	return { filesWritten, filesRemoved, indexPath, warnings };
}

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i += 1) {
		let c = i;
		for (let bit = 0; bit < 8; bit += 1) {
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

function crc32(data: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < data.length; i += 1) {
		crc = (CRC32_TABLE[(crc ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Packages flat or relative entries into a standard PKZIP archive (deflate).
 */
export function createZipArchive(
	entries: ReadonlyArray<{ name: string; content: string | Uint8Array }>,
): Uint8Array {
	const encoder = new TextEncoder();
	const now = new Date();
	const dosTime =
		((now.getHours() & 0x1f) << 11) |
		((now.getMinutes() & 0x3f) << 5) |
		((now.getSeconds() >> 1) & 0x1f);
	const dosDate =
		(((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
		(((now.getMonth() + 1) & 0x0f) << 5) |
		(now.getDate() & 0x1f);

	const localParts: Buffer[] = [];
	const centralParts: Buffer[] = [];
	let offset = 0;

	for (const entry of entries) {
		const nameBytes = Buffer.from(encoder.encode(entry.name));
		const rawBytes =
			typeof entry.content === "string"
				? Buffer.from(encoder.encode(entry.content))
				: Buffer.from(entry.content);
		const compressed = Buffer.from(deflateRawSync(rawBytes));
		const useDeflate = compressed.length < rawBytes.length;
		const payload = useDeflate ? compressed : rawBytes;
		const method = useDeflate ? 8 : 0;
		const crc = crc32(rawBytes);

		const localHeader = Buffer.alloc(30);
		localHeader.writeUInt32LE(0x04034b50, 0);
		localHeader.writeUInt16LE(20, 4);
		localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
		localHeader.writeUInt16LE(method, 8);
		localHeader.writeUInt16LE(dosTime, 10);
		localHeader.writeUInt16LE(dosDate, 12);
		localHeader.writeUInt32LE(crc, 14);
		localHeader.writeUInt32LE(payload.length, 18);
		localHeader.writeUInt32LE(rawBytes.length, 22);
		localHeader.writeUInt16LE(nameBytes.length, 26);
		localHeader.writeUInt16LE(0, 28);

		localParts.push(localHeader, nameBytes, payload);

		const centralHeader = Buffer.alloc(46);
		centralHeader.writeUInt32LE(0x02014b50, 0);
		centralHeader.writeUInt16LE(20, 4);
		centralHeader.writeUInt16LE(20, 6);
		centralHeader.writeUInt16LE(0x0800, 8);
		centralHeader.writeUInt16LE(method, 10);
		centralHeader.writeUInt16LE(dosTime, 12);
		centralHeader.writeUInt16LE(dosDate, 14);
		centralHeader.writeUInt32LE(crc, 16);
		centralHeader.writeUInt32LE(payload.length, 20);
		centralHeader.writeUInt32LE(rawBytes.length, 24);
		centralHeader.writeUInt16LE(nameBytes.length, 28);
		centralHeader.writeUInt16LE(0, 30);
		centralHeader.writeUInt16LE(0, 32);
		centralHeader.writeUInt16LE(0, 34);
		centralHeader.writeUInt16LE(0, 36);
		centralHeader.writeUInt32LE(0, 38);
		centralHeader.writeUInt32LE(offset, 42);

		centralParts.push(centralHeader, nameBytes);
		offset += localHeader.length + nameBytes.length + payload.length;
	}

	const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(0, 4);
	eocd.writeUInt16LE(0, 6);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralSize, 12);
	eocd.writeUInt32LE(offset, 16);
	eocd.writeUInt16LE(0, 20);

	return Buffer.concat([...localParts, ...centralParts, eocd]);
}
