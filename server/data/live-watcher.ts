import {
	closeSync,
	existsSync,
	type FSWatcher,
	openSync,
	readSync,
	statSync,
	watch,
} from "node:fs";
import path from "node:path";
import type {
	DetailItem,
	HarnessName,
	LiveSessionDeltaEvent,
	SessionDetailLevel,
	SessionDetailPayload,
	UsageRecord,
} from "@shared/types";
import { defaultPlatformPathService } from "../../src/platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../src/platform/sqlite";
import {
	loadT3AntigravityMeta,
	readAntigravityBlobMeta,
	readAntigravityStepTiming,
	resolveAntigravitySubagentMeta,
} from "../../src/providers/antigravity/discovery";
import { extractAntigravityUserMessage } from "../../src/providers/antigravity/transcripts";
import {
	eventType as codexEventType,
	sourceUsage as codexSourceUsage,
	tokenCount as codexTokenCount,
} from "../../src/providers/codex/usage";
import { defaultHarnessRegistry } from "../../src/providers/registry";
import {
	decodeProto,
	protoSub,
	protoText,
} from "../../src/providers/shared/proto";
import type { SessionDiscoveryItem } from "../../src/providers/types";
import {
	addItem,
	addToolCall,
	categoryForTool,
	cleanUserMessage,
	cleanUserMessageWithQuotes,
	inferFinalMessages,
	isInjectedUserMessage,
	isReasoningType,
	type TranscriptItem,
	type TranscriptRole,
	type TranscriptSession,
	textFromContent,
} from "../../src/transcripts/shared";
import {
	hasTokenUsage,
	modelName,
	normalizedCwd,
	numberOrZero,
	objectOrEmpty,
	textOrNull,
	timestampMs,
	usageRecord,
} from "../../src/util";
import {
	buildSessionDetailPayload,
	invalidateSessionDetailCache,
	loadSessionTranscript,
	type SessionTranscript,
} from "./session-detail";
import { store } from "./store";

const LIVE_IDLE_TIMEOUT_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 15_000;
const FALLBACK_POLL_INTERVAL_MS = 1_500;
const WATCH_DEBOUNCE_MS = 150;

export interface JsonlFileCursor {
	filePath: string;
	byteOffset: number;
	partialLine: string;
	mtimeMs: number;
	size: number;
	lineCount: number;
}

export interface JsonlDeltaRead {
	lines: Record<string, unknown>[];
	reset: boolean;
}

/**
 * Reads only newly appended complete JSONL lines starting from `cursor.byteOffset`.
 * Automatically detects truncation/rotation (`size < byteOffset`) and resets.
 */
export function readJsonlDelta(cursor: JsonlFileCursor): JsonlDeltaRead {
	if (!existsSync(cursor.filePath)) {
		return { lines: [], reset: false };
	}
	const stat = statSync(cursor.filePath);
	if (stat.mtimeMs === cursor.mtimeMs && stat.size === cursor.size) {
		return { lines: [], reset: false };
	}
	if (stat.size < cursor.byteOffset) {
		cursor.byteOffset = 0;
		cursor.partialLine = "";
		cursor.lineCount = 0;
		const full = readSlice(cursor.filePath, 0, stat.size, cursor, stat);
		return { lines: full, reset: true };
	}
	if (stat.size === cursor.byteOffset) {
		cursor.mtimeMs = stat.mtimeMs;
		cursor.size = stat.size;
		return { lines: [], reset: false };
	}
	const delta = readSlice(
		cursor.filePath,
		cursor.byteOffset,
		stat.size,
		cursor,
		stat,
	);
	return { lines: delta, reset: false };
}

function readSlice(
	filePath: string,
	start: number,
	end: number,
	cursor: JsonlFileCursor,
	stat: { mtimeMs: number; size: number },
): Record<string, unknown>[] {
	const len = end - start;
	if (len <= 0) {
		cursor.mtimeMs = stat.mtimeMs;
		cursor.size = stat.size;
		return [];
	}
	const buf = Buffer.allocUnsafe(len);
	const fd = openSync(filePath, "r");
	let bytesRead = 0;
	try {
		bytesRead = readSync(fd, buf, 0, len, start);
	} finally {
		closeSync(fd);
	}
	cursor.byteOffset = start + bytesRead;
	cursor.mtimeMs = stat.mtimeMs;
	cursor.size = stat.size;

	const chunk =
		cursor.partialLine + buf.subarray(0, bytesRead).toString("utf8");
	const rawLines = chunk.split("\n");
	cursor.partialLine = rawLines.pop() ?? "";

	const parsed: Record<string, unknown>[] = [];
	for (const raw of rawLines) {
		const trimmed = raw.trim();
		if (!trimmed) continue;
		try {
			parsed.push(objectOrEmpty(JSON.parse(trimmed)));
		} catch {
			// Skip malformed partial lines without halting tailing.
		}
	}
	return parsed;
}

interface CodexTailState {
	kind: "codex";
	cursors: Map<string, JsonlFileCursor>;
	cwd: string | null;
	model: string;
	turnId: string;
	isSubagent: boolean;
	isReview: boolean;
	subagentFields: Partial<UsageRecord>;
	prevTotalKey: string | null;
	prevLastKey: string | null;
	seenRecordIds: Set<string>;
}

interface ClaudeTailState {
	kind: "claude";
	cursor: JsonlFileCursor;
	cwd: string | null;
	seenMessageIndices: Map<string, number>;
}

interface AntigravityTailState {
	kind: "antigravity";
	dbPath: string;
	lastStepIdx: number;
	lastGenIdx: number;
	lastStamp: string;
	currentTurn: number;
	userStepIndices: number[];
	stepTimings: Map<number, ReturnType<typeof readAntigravityStepTiming>>;
	seenItemIds: Map<string, number>;
	seenRecordIds: Map<string, number>;
}

interface OpenCodeTailState {
	kind: "opencode";
	dbPath: string;
	lastStamp: string;
	lastMarker: string;
}

interface GenericTailState {
	kind: "generic";
	fileStamps: Map<string, string>;
}

type HarnessTailState =
	| CodexTailState
	| ClaudeTailState
	| AntigravityTailState
	| OpenCodeTailState
	| GenericTailState;

function dbStamp(filePath: string): string {
	const parts: string[] = [];
	for (const candidate of [filePath, `${filePath}-wal`, `${filePath}-shm`]) {
		try {
			if (!existsSync(candidate)) continue;
			const st = statSync(candidate);
			parts.push(`${path.basename(candidate)}:${st.mtimeMs}:${st.size}`);
		} catch {}
	}
	return parts.join(",");
}

function itemsFingerprint(item: DetailItem): string {
	return `${item.id}|${item.status ?? ""}|${item.text?.length ?? 0}|${item.segments?.length ?? 0}|${item.outputText?.length ?? 0}|${item.operations?.length ?? 0}`;
}

function diffDetailPayload(
	prevItems: readonly DetailItem[],
	next: SessionDetailPayload,
): { mode: "append" | "replace"; items: DetailItem[] } {
	if (next.items.length < prevItems.length) {
		return { mode: "replace", items: next.items };
	}
	for (let i = 0; i < prevItems.length; i += 1) {
		const prev = prevItems[i];
		const curr = next.items[i];
		if (!prev || !curr || itemsFingerprint(prev) !== itemsFingerprint(curr)) {
			return { mode: "replace", items: next.items };
		}
	}
	return {
		mode: "append",
		items: next.items.slice(prevItems.length),
	};
}

function applyCodexDeltaLines(
	state: CodexTailState,
	filePath: string,
	events: readonly Record<string, unknown>[],
	loaded: SessionTranscript,
): boolean {
	if (!events.length) return false;
	const fileName = path.basename(filePath);
	const cursor = state.cursors.get(filePath);
	const startLineIndex = cursor?.lineCount ?? 0;
	let changed = false;
	let messageCount = store.sessionEntry(loaded.meta.key)
		? (store.summarize(loaded.meta, loaded.records, { from: null, until: null })
				.totals.messages ?? 0)
		: 0;

	const usageKey = (u: ReturnType<typeof codexTokenCount>) =>
		`${u.inputTokens},${u.outputTokens},${u.cacheReadTokens},${u.cacheWriteTokens},${u.reasoningTokens}`;

	for (let offset = 0; offset < events.length; offset += 1) {
		const event = events[offset] as Record<string, unknown>;
		const index = startLineIndex + offset;
		const payload = objectOrEmpty(event.payload);
		const type = codexEventType(event);
		const ts = timestampMs(event.timestamp);

		if (event.type === "session_meta") {
			state.cwd = normalizedCwd(payload.cwd) ?? state.cwd;
		} else if (event.type === "turn_context") {
			state.cwd = normalizedCwd(payload.cwd) ?? state.cwd;
			state.model = modelName(payload.model, state.model);
			const nextTurn =
				textOrNull(payload.turn_id) ?? textOrNull(payload.id) ?? state.turnId;
			state.turnId = nextTurn;
		} else if (type === "task_started") {
			state.turnId = textOrNull(payload.turn_id) ?? `turn-${index}`;
		}

		if (event.type === "response_item") {
			const itemType = textOrNull(payload.type) ?? "";
			if (itemType === "message") {
				const role = (textOrNull(payload.role) ??
					"assistant") as TranscriptRole;
				if (role === "user") {
					const rawText = textFromContent(payload.content);
					if (!isInjectedUserMessage("codex", rawText)) {
						const cleaned = cleanUserMessageWithQuotes("codex", rawText);
						if (cleaned.text) {
							if (!state.isSubagent && !state.isReview) {
								messageCount += 1;
							}
							state.turnId = `turn-${index}`;
							addItem(loaded.session, {
								id: textOrNull(payload.id) ?? `${fileName}:user-${index}`,
								turnId: state.turnId,
								role: "user",
								kind: "message",
								phase: "final",
								text: cleaned.text,
								...(cleaned.segments ? { segments: cleaned.segments } : {}),
								timestamp: ts,
							});
							changed = true;
						}
					}
				} else {
					const text = textFromContent(payload.content);
					if (text) {
						addItem(loaded.session, {
							id: textOrNull(payload.id) ?? `${fileName}:msg-${index}`,
							turnId: state.turnId,
							role,
							kind: "message",
							phase:
								payload.phase === "final_answer"
									? "final"
									: payload.phase === "commentary"
										? "intermediate"
										: "unknown",
							text,
							timestamp: ts,
						});
						changed = true;
					}
				}
			} else if (itemType === "reasoning") {
				const summary = Array.isArray(payload.summary)
					? payload.summary
							.map((entry) => textOrNull(objectOrEmpty(entry).text) ?? "")
							.filter(Boolean)
							.join("\n\n")
					: "";
				const rText = summary || textOrNull(payload.text) || "";
				if (rText) {
					addItem(loaded.session, {
						id: textOrNull(payload.id) ?? `${fileName}:reasoning-${index}`,
						turnId: state.turnId,
						role: "assistant",
						kind: "reasoning",
						phase: "intermediate",
						text: rText,
						timestamp: ts,
					});
					changed = true;
				}
			} else if (
				itemType === "function_call" ||
				itemType === "custom_tool_call" ||
				itemType === "local_shell_call" ||
				itemType === "web_search_call" ||
				itemType === "mcp_call"
			) {
				const name =
					textOrNull(payload.name) ??
					(itemType === "local_shell_call"
						? "local_shell_call"
						: itemType === "web_search_call"
							? "web_search_call"
							: "tool");
				const callId = textOrNull(payload.call_id) ?? textOrNull(payload.id);
				const input =
					itemType === "web_search_call"
						? payload.action !== undefined
							? { action: payload.action }
							: undefined
						: (payload.arguments ?? payload.input ?? payload.action);
				addToolCall(loaded.session, name, input, callId, state.turnId, ts);
				changed = true;
			} else if (
				itemType === "function_call_output" ||
				itemType === "custom_tool_call_output"
			) {
				const callId = textOrNull(payload.call_id) ?? textOrNull(payload.id);
				const output = payload.output ?? payload.content;
				addItem(loaded.session, {
					id: `${callId ?? `${fileName}:out-${index}`}-result`,
					turnId: state.turnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					output,
					toolCallId: callId ?? undefined,
					status: textOrNull(payload.status) ?? "completed",
					timestamp: ts,
				});
				changed = true;
			}
		} else if (type === "agent_message" || type === "user_message") {
			const text = textOrNull(payload.message ?? payload.text);
			if (text) {
				const isUser = type === "user_message";
				if (isUser && !state.isSubagent && !state.isReview) {
					messageCount += 1;
				}
				addItem(loaded.session, {
					id: `${fileName}:${type}-${index}`,
					turnId: state.turnId,
					role: isUser ? "user" : "assistant",
					kind: "message",
					phase:
						isUser || payload.phase === "final_answer" ? "final" : "unknown",
					text,
					timestamp: ts,
				});
				changed = true;
			}
		}

		if (type === "token_usage_record") {
			const usage = codexTokenCount(payload.usage);
			if (hasTokenUsage(usage)) {
				const messageId =
					textOrNull(payload.response_id) ?? `${fileName}:${index}`;
				if (!state.seenRecordIds.has(messageId)) {
					state.seenRecordIds.add(messageId);
					loaded.records.push(
						usageRecord(
							{
								harness: "codex",
								sessionId: loaded.meta.sessionId,
								messageId,
								turnId:
									textOrNull(payload.turn_id) ??
									textOrNull(payload.root_turn_id) ??
									undefined,
								cwd: state.cwd,
								model: state.model,
								timestamp: ts,
								...state.subagentFields,
							},
							codexSourceUsage(usage),
						),
					);
					changed = true;
				}
			}
		} else if (type === "token_count") {
			const info = objectOrEmpty(payload.info);
			const lastUsage = codexTokenCount(info.last_token_usage);
			const totalUsage = codexTokenCount(info.total_token_usage);
			const totalKey = usageKey(totalUsage);
			const lastKey = usageKey(lastUsage);
			if (
				(state.prevTotalKey === null ||
					totalKey !== state.prevTotalKey ||
					lastKey !== state.prevLastKey) &&
				hasTokenUsage(lastUsage)
			) {
				state.prevTotalKey = totalKey;
				state.prevLastKey = lastKey;
				const messageId = `${fileName}:${index}`;
				if (!state.seenRecordIds.has(messageId)) {
					state.seenRecordIds.add(messageId);
					loaded.records.push(
						usageRecord(
							{
								harness: "codex",
								sessionId: loaded.meta.sessionId,
								messageId,
								cwd: state.cwd,
								model: state.model,
								timestamp: ts,
								...state.subagentFields,
							},
							codexSourceUsage(lastUsage),
						),
					);
					changed = true;
				}
			}
		}
	}

	if (cursor) cursor.lineCount += events.length;
	if (changed) {
		inferFinalMessages(loaded.session);
		loaded.session.usageRecords = loaded.records;
		store.applyLiveSessionUpdate(loaded.meta.key, {
			records: loaded.records,
			messageCount,
			isLive: true,
		});
	}
	return changed;
}

function applyClaudeDeltaLines(
	state: ClaudeTailState,
	rows: readonly Record<string, unknown>[],
	loaded: SessionTranscript,
): boolean {
	if (!rows.length) return false;
	let changed = false;
	const startIdx = state.cursor.lineCount;
	let messageCount = store.sessionEntry(loaded.meta.key)
		? (store.summarize(loaded.meta, loaded.records, { from: null, until: null })
				.totals.messages ?? 0)
		: 0;

	for (let offset = 0; offset < rows.length; offset += 1) {
		const row = rows[offset] as Record<string, unknown>;
		const i = startIdx + offset;
		const rowType = textOrNull(row.type) ?? "";
		const turnId =
			textOrNull(row.parentUuid) ??
			textOrNull(row.uuid) ??
			`turn-${Math.floor(i / 2)}`;
		const timestamp = timestampMs(row.timestamp);
		if (row.cwd) {
			state.cwd = normalizedCwd(row.cwd) ?? state.cwd;
		}

		if (rowType === "user") {
			messageCount += 1;
			const message = objectOrEmpty(row.message);
			const msgContent = message.content;
			const nonToolBlocks: unknown[] = [];
			let hasToolResult = false;
			if (Array.isArray(msgContent)) {
				for (let bIdx = 0; bIdx < msgContent.length; bIdx += 1) {
					const block = objectOrEmpty(msgContent[bIdx]);
					const blockType = textOrNull(block.type) ?? "";
					if (blockType === "tool_result" || blockType === "tool-result") {
						hasToolResult = true;
						const callId =
							textOrNull(block.tool_use_id) ?? textOrNull(block.id);
						addItem(loaded.session, {
							id: `result-${i}-${bIdx}`,
							turnId,
							role: "tool",
							kind: "tool_result",
							phase: "intermediate",
							output: block.content ?? block.text ?? block.output,
							toolCallId: callId ?? undefined,
							status: block.is_error === true ? "error" : "completed",
							timestamp,
						});
						changed = true;
					} else {
						nonToolBlocks.push(msgContent[bIdx]);
					}
				}
			}
			const rawText = hasToolResult
				? textFromContent(nonToolBlocks)
				: textFromContent(msgContent ?? message.text ?? row.text);
			const cleaned = cleanUserMessage("claude", rawText);
			if (cleaned) {
				addItem(loaded.session, {
					id: textOrNull(row.uuid) ?? `user-${i}`,
					turnId,
					role: "user",
					kind: "message",
					phase: "final",
					text: cleaned,
					timestamp,
				});
				changed = true;
			}
		} else if (rowType === "assistant") {
			const message = objectOrEmpty(row.message);
			const msgContent = message.content;
			if (Array.isArray(msgContent)) {
				for (let bIdx = 0; bIdx < msgContent.length; bIdx += 1) {
					const block = objectOrEmpty(msgContent[bIdx]);
					const blockType = textOrNull(block.type) ?? "";
					if (
						blockType === "text" &&
						typeof block.text === "string" &&
						block.text.trim()
					) {
						addItem(loaded.session, {
							id: `assistant-${i}-${bIdx}`,
							turnId,
							role: "assistant",
							kind: "message",
							phase: "unknown",
							text: block.text,
							timestamp,
						});
						changed = true;
					} else if (isReasoningType(blockType)) {
						const t = textOrNull(block.thinking ?? block.text);
						if (t?.trim()) {
							addItem(loaded.session, {
								id: `thinking-${i}-${bIdx}`,
								turnId,
								role: "assistant",
								kind: "reasoning",
								phase: "intermediate",
								text: t,
								timestamp,
							});
							changed = true;
						}
					} else if (blockType === "tool_use") {
						addToolCall(
							loaded.session,
							textOrNull(block.name) ?? "tool",
							block.input,
							textOrNull(block.id),
							turnId,
							timestamp,
						);
						changed = true;
					}
				}
			}
			const usage = objectOrEmpty(message.usage ?? row.usage);
			if (Object.keys(usage).length > 0) {
				const messageId =
					textOrNull(message.id) ??
					textOrNull(row.requestId) ??
					textOrNull(row.uuid) ??
					`${loaded.meta.sessionId}:${i}`;
				const rec = usageRecord(
					{
						harness: "claude",
						sessionId: loaded.meta.sessionId,
						messageId,
						turnId: textOrNull(row.uuid) ?? undefined,
						isSubagent: loaded.meta.isSubagent,
						cwd: state.cwd,
						model: modelName(message.model ?? row.model, "claude-3-7-sonnet"),
						timestamp,
					},
					{
						input: numberOrZero(usage.input_tokens ?? usage.inputTokens),
						output: numberOrZero(usage.output_tokens ?? usage.outputTokens),
						cacheRead: numberOrZero(
							usage.cache_read_input_tokens ?? usage.cacheReadInputTokens,
						),
						cacheWrite: numberOrZero(
							usage.cache_creation_input_tokens ??
								usage.cacheCreationInputTokens,
						),
						reasoning: numberOrZero(
							usage.thinking_tokens ??
								usage.reasoning_tokens ??
								usage.reasoningTokens,
						),
					},
				);
				const prevIdx = state.seenMessageIndices.get(messageId);
				if (prevIdx !== undefined) {
					loaded.records[prevIdx] = rec;
				} else {
					state.seenMessageIndices.set(messageId, loaded.records.length);
					loaded.records.push(rec);
				}
				changed = true;
			}
		}
	}

	state.cursor.lineCount += rows.length;
	if (changed) {
		inferFinalMessages(loaded.session);
		loaded.session.usageRecords = loaded.records;
		store.applyLiveSessionUpdate(loaded.meta.key, {
			records: loaded.records,
			messageCount,
			isLive: true,
		});
	}
	return changed;
}

function upsertSessionItem(
	session: TranscriptSession,
	seenIds: Map<string, number>,
	candidate: Omit<TranscriptItem, "order">,
): void {
	const existingIndex = seenIds.get(candidate.id);
	if (existingIndex !== undefined) {
		const prev = session.items[existingIndex];
		if (prev) {
			session.items[existingIndex] = { ...candidate, order: prev.order };
			return;
		}
	}
	seenIds.set(candidate.id, session.items.length);
	addItem(session, candidate);
}

function pollAntigravityDelta(
	state: AntigravityTailState,
	loaded: SessionTranscript,
): boolean {
	const stamp = dbStamp(state.dbPath);
	if (stamp === state.lastStamp) return false;
	state.lastStamp = stamp;

	const sessionId = loaded.meta.sessionId;
	const handle = openSafeReadonlyDatabase(state.dbPath);
	let changed = false;

	try {
		const db = handle.db;
		const tables = tablesIn(db);
		const fromStepIdx = Math.max(0, state.lastStepIdx - 1);

		if (tables.has("steps")) {
			const stepRows = db
				.query<
					{
						idx: number;
						step_type: number;
						status: number;
						metadata: Uint8Array | null;
						step_payload: Uint8Array | null;
					},
					[number]
				>(
					"SELECT idx, step_type, status, metadata, step_payload FROM steps WHERE idx >= ? ORDER BY idx",
				)
				.all(fromStepIdx);

			for (const step of stepRows) {
				if (step.idx > state.lastStepIdx) {
					state.lastStepIdx = step.idx;
				}
				const timing = readAntigravityStepTiming(step.metadata);
				state.stepTimings.set(step.idx, timing);
				const timestamp = timing.createdAt ?? loaded.session.startedAt;

				if (
					step.step_type === 14 &&
					!state.userStepIndices.includes(step.idx)
				) {
					state.userStepIndices.push(step.idx);
					state.currentTurn += 1;
				}
				const turnId = String(state.currentTurn);
				if (!step.step_payload) continue;

				if (step.step_type === 14) {
					const payload = decodeProto(step.step_payload);
					const userMsg = extractAntigravityUserMessage(payload);
					if (userMsg.text) {
						upsertSessionItem(loaded.session, state.seenItemIds, {
							id: `${sessionId}:user-${step.idx}`,
							turnId,
							role: "user",
							kind: "message",
							phase: "unknown",
							text: userMsg.text,
							...(userMsg.segments ? { segments: userMsg.segments } : {}),
							timestamp,
						});
						changed = true;
					}
				} else if (step.step_type === 15) {
					const payload = decodeProto(step.step_payload);
					const f20 = protoSub(payload.find((f) => f.field === 20));
					const text = protoText(f20.find((f) => f.field === 1));
					const thinking = textOrNull(
						protoText(f20.find((f) => f.field === 3))?.trim(),
					);
					const f5 = protoSub(payload.find((f) => f.field === 5));
					const f9 = protoSub(f5.find((f) => f.field === 9));
					const requestId = protoText(f9.find((f) => f.field === 11));
					if (thinking) {
						upsertSessionItem(loaded.session, state.seenItemIds, {
							id: `${sessionId}:assistant-${step.idx}-thinking`,
							turnId,
							role: "assistant",
							kind: "reasoning",
							phase: "intermediate",
							text: thinking,
							timestamp: timing.firstTokenAt ?? timing.startedAt ?? timestamp,
						});
						changed = true;
					}
					if (text) {
						upsertSessionItem(loaded.session, state.seenItemIds, {
							id: `${sessionId}:assistant-${step.idx}`,
							usageId: requestId ?? undefined,
							turnId,
							role: "assistant",
							kind: "message",
							phase: f20.some((f) => f.field === 7)
								? "intermediate"
								: "unknown",
							text,
							timestamp: timing.completedAt ?? timing.startedAt ?? timestamp,
						});
						changed = true;
					}
				} else if (step.step_type !== 101) {
					const payload = decodeProto(step.step_payload);
					const f5 = protoSub(payload.find((f) => f.field === 5));
					const f4 = protoSub(f5.find((f) => f.field === 4));
					const rawToolName = protoText(f4.find((f) => f.field === 2));
					if (step.step_type === 132 || rawToolName) {
						const toolName = rawToolName ?? "tool";
						const callId = protoText(f4.find((f) => f.field === 1));
						const rawInput = protoText(f4.find((f) => f.field === 3));
						let input: unknown = rawInput;
						if (rawInput) {
							try {
								input = JSON.parse(rawInput);
							} catch {}
						}
						const itemId = callId ?? `${sessionId}:tool-${step.idx}`;
						const status =
							step.status === 7
								? "error"
								: step.status === 6
									? "cancelled"
									: "completed";
						upsertSessionItem(loaded.session, state.seenItemIds, {
							id: itemId,
							turnId,
							role: "tool",
							kind: "tool_call",
							phase: "intermediate",
							name: toolName,
							input,
							toolCallId: callId ?? undefined,
							category: categoryForTool(toolName),
							status,
							timestamp: timing.startedAt ?? timestamp,
						});
						changed = true;
					}
				}
			}
		}

		if (tables.has("gen_metadata")) {
			const blobMeta = readAntigravityBlobMeta(db, sessionId);
			const t3Meta = loadT3AntigravityMeta(defaultPlatformPathService);
			const subMeta = resolveAntigravitySubagentMeta(
				sessionId,
				blobMeta,
				t3Meta,
			);
			const genRows = db
				.query<{ idx: number; data: Uint8Array }, [number]>(
					"SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx",
				)
				.all(state.lastGenIdx);
			for (const row of genRows) {
				state.lastGenIdx = row.idx;
				const genFields = decodeProto(row.data);
				const f1 = protoSub(
					genFields.find((f) => f.field === 1 && f.wire === 2),
				);
				const rawModel =
					protoText(f1.find((f) => f.field === 19 && f.wire === 2)) ??
					"Unknown model";
				const f4 = protoSub(f1.find((f) => f.field === 4 && f.wire === 2));
				const inputTokens =
					f4.find((f) => f.field === 2 && f.wire === 0)?.val ?? 0;
				const rawOutputTokens =
					f4.find((f) => f.field === 3 && f.wire === 0)?.val ?? 0;
				const cacheReadTokens =
					f4.find((f) => f.field === 5 && f.wire === 0)?.val ?? 0;
				const reasoningTokens =
					f4.find((f) => f.field === 9 && f.wire === 0)?.val ?? 0;
				const requestId =
					protoText(f4.find((f) => f.field === 11 && f.wire === 2)) ??
					`${sessionId}:${row.idx}`;
				const rec = usageRecord(
					{
						harness: "antigravity",
						sessionId,
						messageId: requestId,
						cwd: loaded.meta.cwd,
						model: modelName(rawModel),
						timestamp: Date.now(),
						...(subMeta.isSubagent ? { isSubagent: true } : {}),
						...(subMeta.parentSessionId
							? { parentSessionId: subMeta.parentSessionId }
							: {}),
					},
					{
						input: inputTokens,
						output:
							rawOutputTokens >= reasoningTokens
								? rawOutputTokens
								: rawOutputTokens + reasoningTokens,
						cacheRead: cacheReadTokens,
						reasoning: reasoningTokens,
					},
				);
				if (hasTokenUsage(rec)) {
					const prevIdx = state.seenRecordIds.get(requestId);
					if (prevIdx !== undefined) {
						loaded.records[prevIdx] = rec;
					} else {
						state.seenRecordIds.set(requestId, loaded.records.length);
						loaded.records.push(rec);
					}
					changed = true;
				}
			}
		}
	} finally {
		handle.close();
	}

	if (changed) {
		inferFinalMessages(loaded.session);
		loaded.session.usageRecords = loaded.records;
		store.applyLiveSessionUpdate(loaded.meta.key, {
			records: loaded.records,
			messageCount: loaded.meta.isSubagent ? 0 : state.userStepIndices.length,
			isLive: true,
		});
	}
	return changed;
}

async function pollOpenCodeDelta(
	state: OpenCodeTailState,
	loaded: SessionTranscript,
): Promise<boolean> {
	const stamp = dbStamp(state.dbPath);
	if (stamp === state.lastStamp) return false;
	state.lastStamp = stamp;

	let marker = "";
	const handle = openSafeReadonlyDatabase(state.dbPath);
	try {
		const tables = tablesIn(handle.db);
		if (tables.has("session_message")) {
			const row = handle.db
				.query<{ m: number | null; c: number }, [string]>(
					"SELECT MAX(time_created) AS m, COUNT(*) AS c FROM session_message WHERE session_id = ?",
				)
				.get(loaded.meta.sessionId);
			marker += `v2:${row?.m ?? 0}:${row?.c ?? 0}`;
		}
		if (tables.has("part")) {
			const pCols = new Set(
				handle.db
					.query<{ name: string }, []>("PRAGMA table_info(part)")
					.all()
					.map((r) => r.name),
			);
			if (pCols.has("session_id")) {
				const pRow = handle.db
					.query<{ m: number | null; c: number }, [string]>(
						"SELECT MAX(time_created) AS m, COUNT(*) AS c FROM part WHERE session_id = ?",
					)
					.get(loaded.meta.sessionId);
				marker += `|p:${pRow?.m ?? 0}:${pRow?.c ?? 0}`;
			}
		}
	} finally {
		handle.close();
	}

	if (marker === state.lastMarker) return false;
	state.lastMarker = marker;

	const provider = defaultHarnessRegistry.get("opencode");
	if (!provider) return false;
	const item: SessionDiscoveryItem = {
		sessionId: loaded.meta.sessionId,
		harness: "opencode",
		filePath: state.dbPath,
		mtimeMs: Date.now(),
		sizeBytes: 0,
		cwd: loaded.meta.cwd,
	};
	const [usage, session] = await Promise.all([
		provider.readUsage(defaultPlatformPathService, item),
		provider.readTranscript(defaultPlatformPathService, loaded.meta.sessionId),
	]);
	if (!session) return false;

	loaded.records = usage.records;
	loaded.session = session;
	loaded.session.usageRecords = usage.records;
	store.applyLiveSessionUpdate(loaded.meta.key, {
		records: usage.records,
		messageCount: usage.messages.get(loaded.meta.sessionId),
		isLive: true,
	});
	return true;
}

function initTailState(loaded: SessionTranscript): {
	state: HarnessTailState;
	watchTargets: string[];
} {
	const harness = loaded.meta.harness;
	const sourcePath = loaded.meta.source?.path;
	const provider = defaultHarnessRegistry.get(harness);
	const resolvedFiles =
		provider?.resolveSessionFiles?.(
			defaultPlatformPathService,
			loaded.meta.sessionId,
		) ?? [];
	const files = resolvedFiles.length
		? resolvedFiles
		: sourcePath
			? [sourcePath]
			: [];

	if (harness === "codex" && files.length > 0) {
		const cursors = new Map<string, JsonlFileCursor>();
		for (const fp of files) {
			if (!existsSync(fp) || fp.endsWith(".zst")) continue;
			const st = statSync(fp);
			cursors.set(fp, {
				filePath: fp,
				byteOffset: st.size,
				partialLine: "",
				mtimeMs: st.mtimeMs,
				size: st.size,
				lineCount: 0,
			});
		}
		const seenRecordIds = new Set(loaded.records.map((r) => r.messageId));
		const firstRec = loaded.records[0];
		return {
			state: {
				kind: "codex",
				cursors,
				cwd: loaded.meta.cwd,
				model: loaded.records.at(-1)?.model ?? "Unknown model",
				turnId: loaded.session.items.at(-1)?.turnId ?? "turn-0",
				isSubagent: loaded.meta.isSubagent,
				isReview: loaded.meta.isReview,
				subagentFields: {
					...(loaded.meta.isSubagent ? { isSubagent: true } : {}),
					...(loaded.meta.isReview ? { isReview: true } : {}),
					...(firstRec?.parentSessionId
						? { parentSessionId: firstRec.parentSessionId }
						: {}),
					...(firstRec?.subagentRole
						? { subagentRole: firstRec.subagentRole }
						: {}),
					...(firstRec?.subagentType
						? { subagentType: firstRec.subagentType }
						: {}),
				},
				prevTotalKey: null,
				prevLastKey: null,
				seenRecordIds,
			},
			watchTargets: [...new Set(files.map((fp) => path.dirname(fp)))],
		};
	}

	if (harness === "claude" && files[0] && existsSync(files[0])) {
		const fp = files[0];
		const st = statSync(fp);
		const seenMessageIndices = new Map<string, number>();
		loaded.records.forEach((rec, idx) => {
			seenMessageIndices.set(rec.messageId, idx);
		});
		return {
			state: {
				kind: "claude",
				cursor: {
					filePath: fp,
					byteOffset: st.size,
					partialLine: "",
					mtimeMs: st.mtimeMs,
					size: st.size,
					lineCount: loaded.session.items.length,
				},
				cwd: loaded.meta.cwd,
				seenMessageIndices,
			},
			watchTargets: [fp, path.dirname(fp)],
		};
	}

	if (harness === "antigravity" && sourcePath && existsSync(sourcePath)) {
		const seenItemIds = new Map<string, number>();
		loaded.session.items.forEach((item, idx) => {
			seenItemIds.set(item.id, idx);
		});
		const seenRecordIds = new Map<string, number>();
		loaded.records.forEach((rec, idx) => {
			seenRecordIds.set(rec.messageId, idx);
		});
		let lastStepIdx = 0;
		let lastGenIdx = -1;
		try {
			const handle = openSafeReadonlyDatabase(sourcePath);
			try {
				const maxStep = handle.db
					.query<{ m: number | null }, []>("SELECT MAX(idx) AS m FROM steps")
					.get();
				if (typeof maxStep?.m === "number") lastStepIdx = maxStep.m;
				const maxGen = handle.db
					.query<{ m: number | null }, []>(
						"SELECT MAX(idx) AS m FROM gen_metadata",
					)
					.get();
				if (typeof maxGen?.m === "number") lastGenIdx = maxGen.m;
			} finally {
				handle.close();
			}
		} catch {}
		return {
			state: {
				kind: "antigravity",
				dbPath: sourcePath,
				lastStepIdx,
				lastGenIdx,
				lastStamp: dbStamp(sourcePath),
				currentTurn: loaded.session.items.filter(
					(i) => i.role === "user" && i.kind === "message",
				).length,
				userStepIndices: [],
				stepTimings: new Map(),
				seenItemIds,
				seenRecordIds,
			},
			watchTargets: [path.dirname(sourcePath)],
		};
	}

	if (harness === "opencode" && sourcePath && existsSync(sourcePath)) {
		return {
			state: {
				kind: "opencode",
				dbPath: sourcePath,
				lastStamp: dbStamp(sourcePath),
				lastMarker: "",
			},
			watchTargets: [path.dirname(sourcePath)],
		};
	}

	const fileStamps = new Map<string, string>();
	for (const fp of files) {
		fileStamps.set(fp, dbStamp(fp));
	}
	return {
		state: {
			kind: "generic",
			fileStamps,
		},
		watchTargets: files.length
			? [...new Set(files.map((fp) => path.dirname(fp)))]
			: (provider?.getWatchPaths(defaultPlatformPathService) ?? []),
	};
}

export function openSessionLiveStream(options: {
	harness: HarnessName;
	sessionId: string;
	level: SessionDetailLevel;
	signal: AbortSignal;
}): ReadableStream<Uint8Array> {
	const { harness, sessionId, level, signal } = options;
	const key = `${harness}:${sessionId}`;
	const encoder = new TextEncoder();

	let closed = false;
	const watchers: FSWatcher[] = [];
	let debounceTimer: ReturnType<typeof setTimeout> | null = null;
	let pollTimer: ReturnType<typeof setInterval> | null = null;
	let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	let cleanupAbort: (() => void) | null = null;

	const cleanup = () => {
		if (closed) return;
		closed = true;
		if (debounceTimer) {
			clearTimeout(debounceTimer);
			debounceTimer = null;
		}
		if (pollTimer) {
			clearInterval(pollTimer);
			pollTimer = null;
		}
		if (heartbeatTimer) {
			clearInterval(heartbeatTimer);
			heartbeatTimer = null;
		}
		for (const watcher of watchers) {
			try {
				watcher.close();
			} catch {}
		}
		watchers.length = 0;
		cleanupAbort?.();
		cleanupAbort = null;
	};

	return new ReadableStream<Uint8Array>({
		async start(controller) {
			const sendSse = (event: string, data: unknown) => {
				if (closed) return;
				try {
					controller.enqueue(
						encoder.encode(
							`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
						),
					);
				} catch {
					cleanup();
				}
			};

			const onAbort = () => {
				cleanup();
				try {
					controller.close();
				} catch {}
			};
			if (signal.aborted) {
				onAbort();
				return;
			}
			signal.addEventListener("abort", onAbort, { once: true });
			cleanupAbort = () => signal.removeEventListener("abort", onAbort);

			const loadedRes = await loadSessionTranscript(key);
			if (closed) return;
			if (!loadedRes.ok) {
				sendSse("session:heartbeat", {
					key,
					isLive: false,
					timestamp: Date.now(),
				});
				return;
			}

			let loaded = loadedRes.value;
			let prevPayload = buildSessionDetailPayload(loaded, level);
			let lastChangeAt = prevPayload.summary.lastActivityAt ?? 0;

			const computeIsLive = () =>
				Date.now() - lastChangeAt < LIVE_IDLE_TIMEOUT_MS ||
				store.isSessionLive(key, lastChangeAt);

			sendSse("session:heartbeat", {
				key,
				isLive: computeIsLive(),
				timestamp: Date.now(),
			});

			const settings = store.readSettings();
			if (settings.liveTrackingEnabled === false) {
				return;
			}

			const { state, watchTargets } = initTailState(loaded);
			let checking = false;

			const checkUpdates = async () => {
				if (closed || checking) return;
				checking = true;
				try {
					let changed = false;

					if (state.kind === "codex") {
						const provider = defaultHarnessRegistry.get("codex");
						const latestFiles = provider?.resolveSessionFiles?.(
							defaultPlatformPathService,
							sessionId,
						) ?? [...state.cursors.keys()];
						let needsFullReset = false;
						for (const fp of latestFiles) {
							if (!state.cursors.has(fp)) {
								needsFullReset = true;
								break;
							}
						}
						if (needsFullReset) {
							const reloaded = await loadSessionTranscript(key);
							if (reloaded.ok) {
								loaded = reloaded.value;
								state.cursors.clear();
								for (const fp of latestFiles) {
									if (existsSync(fp) && !fp.endsWith(".zst")) {
										const st = statSync(fp);
										state.cursors.set(fp, {
											filePath: fp,
											byteOffset: st.size,
											partialLine: "",
											mtimeMs: st.mtimeMs,
											size: st.size,
											lineCount: 0,
										});
									}
								}
								store.applyLiveSessionUpdate(key, {
									records: loaded.records,
									isLive: true,
								});
								changed = true;
							}
						} else {
							for (const [fp, cursor] of state.cursors) {
								const delta = readJsonlDelta(cursor);
								if (delta.reset) {
									const reloaded = await loadSessionTranscript(key);
									if (reloaded.ok) {
										loaded = reloaded.value;
										store.applyLiveSessionUpdate(key, {
											records: loaded.records,
											isLive: true,
										});
										changed = true;
									}
									break;
								}
								if (delta.lines.length > 0) {
									if (applyCodexDeltaLines(state, fp, delta.lines, loaded)) {
										changed = true;
									}
								}
							}
						}
					} else if (state.kind === "claude") {
						const delta = readJsonlDelta(state.cursor);
						if (delta.reset) {
							const reloaded = await loadSessionTranscript(key);
							if (reloaded.ok) {
								loaded = reloaded.value;
								store.applyLiveSessionUpdate(key, {
									records: loaded.records,
									isLive: true,
								});
								changed = true;
							}
						} else if (delta.lines.length > 0) {
							changed = applyClaudeDeltaLines(state, delta.lines, loaded);
						}
					} else if (state.kind === "antigravity") {
						changed = pollAntigravityDelta(state, loaded);
					} else if (state.kind === "opencode") {
						changed = await pollOpenCodeDelta(state, loaded);
					} else {
						let fileChanged = false;
						for (const [fp, prevStamp] of state.fileStamps) {
							const nextStamp = dbStamp(fp);
							if (nextStamp !== prevStamp) {
								state.fileStamps.set(fp, nextStamp);
								fileChanged = true;
							}
						}
						if (fileChanged) {
							const provider = defaultHarnessRegistry.get(harness);
							const reloaded = await loadSessionTranscript(key);
							if (reloaded.ok) {
								if (provider && loaded.meta.source?.path) {
									try {
										const usage = await provider.readUsage(
											defaultPlatformPathService,
											{
												sessionId,
												harness,
												filePath: loaded.meta.source.path,
												mtimeMs: Date.now(),
												sizeBytes: 0,
												cwd: loaded.meta.cwd,
											},
										);
										if (usage.records.length > 0) {
											reloaded.value.records = usage.records;
											reloaded.value.session.usageRecords = usage.records;
											store.applyLiveSessionUpdate(key, {
												records: usage.records,
												messageCount: usage.messages.get(sessionId),
												isLive: true,
											});
										}
									} catch {}
								}
								loaded = reloaded.value;
								changed = true;
							}
						}
					}

					if (changed && !closed) {
						invalidateSessionDetailCache(key);
						lastChangeAt = Date.now();
						const nextPayload = buildSessionDetailPayload(loaded, level);
						const diff = diffDetailPayload(prevPayload.items, nextPayload);
						prevPayload = nextPayload;
						const deltaEvent: LiveSessionDeltaEvent = {
							key,
							harness,
							sessionId,
							mode: diff.mode,
							items: diff.items,
							turns: nextPayload.turns,
							summary: { ...nextPayload.summary, isLive: true },
							stats: nextPayload.stats,
							...(nextPayload.childSessions
								? { childSessions: nextPayload.childSessions }
								: {}),
							...(nextPayload.subagentTotals
								? { subagentTotals: nextPayload.subagentTotals }
								: {}),
							...(nextPayload.combinedTotals
								? { combinedTotals: nextPayload.combinedTotals }
								: {}),
							isLive: true,
							cursor: `${lastChangeAt}:${nextPayload.totalItems}`,
							timestamp: lastChangeAt,
						};
						sendSse("session:delta", deltaEvent);
					}
				} catch {
					// Keep live tailer resilient to transient file lock or partial writes.
				} finally {
					checking = false;
				}
			};

			const scheduleCheck = () => {
				if (closed || debounceTimer) return;
				debounceTimer = setTimeout(() => {
					debounceTimer = null;
					void checkUpdates();
				}, WATCH_DEBOUNCE_MS);
			};

			for (const target of watchTargets) {
				if (!existsSync(target)) continue;
				try {
					const watcher = watch(target, (_eventType, filename) => {
						if (
							harness === "antigravity" &&
							filename &&
							!String(filename).startsWith(sessionId)
						) {
							return;
						}
						if (
							harness === "opencode" &&
							filename &&
							!String(filename).includes(".db")
						) {
							return;
						}
						scheduleCheck();
					});
					watchers.push(watcher);
				} catch {}
			}

			pollTimer = setInterval(() => {
				void checkUpdates();
			}, FALLBACK_POLL_INTERVAL_MS);

			heartbeatTimer = setInterval(() => {
				if (closed) return;
				const isLive = computeIsLive();
				if (!isLive) {
					store.setSessionLive(key, false);
				}
				sendSse("session:heartbeat", {
					key,
					isLive,
					timestamp: Date.now(),
				});
			}, HEARTBEAT_INTERVAL_MS);
		},
		cancel() {
			cleanup();
		},
	});
}
