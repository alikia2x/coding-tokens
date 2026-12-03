import { readFileSync } from "node:fs";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	inferFinalMessages,
	newSession,
} from "../../transcripts/shared";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import {
	normalizedCwd,
	objectOrEmpty,
	parseJsonl,
	textOrNull,
	timestampMs,
} from "../../util";
import {
	extractQwenFallbackSessionId,
	extractQwenPartsText,
	getQwenSessionFiles,
} from "./discovery";

interface QwenToolResultPart {
	toolCallId: string | null;
	output: unknown;
	isError: boolean;
}

function extractQwenToolResults(partsValue: unknown): QwenToolResultPart[] {
	if (!Array.isArray(partsValue)) return [];
	const out: QwenToolResultPart[] = [];
	for (const raw of partsValue) {
		const part = objectOrEmpty(raw);
		const fr =
			part.functionResponse && typeof part.functionResponse === "object"
				? objectOrEmpty(part.functionResponse)
				: null;
		if (!fr) continue;
		const response = objectOrEmpty(fr.response);
		const output =
			response.output !== undefined
				? response.output
				: response.error !== undefined
					? response.error
					: fr.response;
		out.push({
			toolCallId: textOrNull(fr.id),
			output,
			isError: Boolean(response.error),
		});
	}
	return out;
}

interface QwenToolCallPart {
	id: string | null;
	name: string;
	args: unknown;
}

function extractQwenToolCalls(partsValue: unknown): QwenToolCallPart[] {
	if (!Array.isArray(partsValue)) return [];
	const out: QwenToolCallPart[] = [];
	for (const raw of partsValue) {
		const part = objectOrEmpty(raw);
		const fc =
			part.functionCall && typeof part.functionCall === "object"
				? objectOrEmpty(part.functionCall)
				: null;
		if (!fc) continue;
		const name = textOrNull(fc.name);
		if (!name) continue;
		out.push({
			id: textOrNull(fc.id),
			name,
			args: fc.args,
		});
	}
	return out;
}

interface PendingQwenAssistantTurn {
	active: boolean;
	turnId: string;
	thinkingParts: string[];
	textParts: string[];
	toolCalls: Array<{
		call: QwenToolCallPart;
		timestamp: number | null;
	}>;
	toolResults: Array<{
		result: QwenToolResultPart;
		timestamp: number | null;
	}>;
	timeline: Array<
		| { kind: "reasoning"; text: string; timestamp: number | null }
		| { kind: "tool_call"; call: QwenToolCallPart; timestamp: number | null }
		| {
				kind: "tool_result";
				result: QwenToolResultPart;
				timestamp: number | null;
		  }
	>;
	lastTimestamp: number | null;
}

function createEmptyBuffer(turnId: string): PendingQwenAssistantTurn {
	return {
		active: false,
		turnId,
		thinkingParts: [],
		textParts: [],
		toolCalls: [],
		toolResults: [],
		timeline: [],
		lastTimestamp: null,
	};
}

function flushQwenAssistantTurn(
	session: TranscriptSession,
	buffer: PendingQwenAssistantTurn,
	turnCounter: { count: number },
): void {
	if (!buffer.active) return;
	const turnId = buffer.turnId;

	for (let i = 0; i < buffer.timeline.length; i++) {
		const entry = buffer.timeline[i];
		if (!entry) continue;
		if (entry.kind === "reasoning") {
			addItem(session, {
				id: `${turnId}-think-${i}`,
				turnId,
				role: "assistant",
				kind: "reasoning",
				phase: "intermediate",
				text: entry.text,
				timestamp: entry.timestamp,
			});
		} else if (entry.kind === "tool_call") {
			addToolCall(
				session,
				entry.call.name,
				entry.call.args,
				entry.call.id,
				turnId,
				entry.timestamp,
			);
		} else if (entry.kind === "tool_result") {
			addItem(session, {
				id: `${turnId}-res-${i}`,
				turnId,
				role: "tool",
				kind: "tool_result",
				phase: "intermediate",
				output: entry.result.output,
				toolCallId: entry.result.toolCallId ?? undefined,
				status: entry.result.isError ? "error" : "completed",
				timestamp: entry.timestamp,
			});
		}
	}

	const combinedText = buffer.textParts.join("\n").trim();
	if (combinedText) {
		addItem(session, {
			id: `${turnId}-asst-${turnCounter.count++}`,
			turnId,
			role: "assistant",
			kind: "message",
			phase: "final",
			text: combinedText,
			timestamp: buffer.lastTimestamp,
		});
	}

	Object.assign(buffer, createEmptyBuffer(turnId));
}

function parseQwenTranscriptFile(
	filePath: string,
	warnings?: string[],
): TranscriptSession | null {
	try {
		const rows = parseJsonl(readFileSync(filePath, "utf8")).map(objectOrEmpty);
		if (rows.length === 0) return null;

		const fallbackSessionId = extractQwenFallbackSessionId(filePath);
		let sessionId = fallbackSessionId;
		let cwd: string | null = null;
		let startedAt: number | null = null;
		let userTitle: string | null = null;
		let autoTitle: string | null = null;
		let firstUserText: string | null = null;

		for (const row of rows) {
			const sid = textOrNull(row.sessionId);
			if (sid && sessionId === fallbackSessionId) sessionId = sid;
			if (!cwd && row.cwd) cwd = normalizedCwd(row.cwd);
			const ts = timestampMs(row.timestamp);
			if (ts !== null && (startedAt === null || ts < startedAt)) {
				startedAt = ts;
			}
			if (row.type === "system" && row.subtype === "custom_title") {
				const payload = objectOrEmpty(row.systemPayload);
				const customTitle = textOrNull(payload.customTitle)?.trim() ?? null;
				if (customTitle) {
					if (payload.titleSource === "auto") autoTitle = customTitle;
					else userTitle = customTitle;
				}
			}
			if (!firstUserText && row.type === "user") {
				const msg = objectOrEmpty(row.message);
				const cleaned = cleanUserMessage(
					"qwen",
					extractQwenPartsText(msg.parts ?? msg.content, false),
				);
				if (cleaned) firstUserText = cleaned.slice(0, 100);
			}
		}

		const session = newSession(
			"qwen",
			sessionId,
			cwd,
			startedAt,
			userTitle ?? autoTitle ?? firstUserText ?? undefined,
		);

		const turnCounter = { count: 0 };
		let currentTurnId = "turn-0";
		const pending = createEmptyBuffer(currentTurnId);

		for (let i = 0; i < rows.length; i++) {
			const row = rows[i];
			if (!row) continue;
			const rowType = textOrNull(row.type) ?? "";
			const ts = timestampMs(row.timestamp);

			if (rowType === "user") {
				const msg = objectOrEmpty(row.message);
				if (msg.role && msg.role !== "user") continue;
				const parts = msg.parts ?? msg.content;
				const rawText = extractQwenPartsText(parts, false);
				const cleaned = rawText ? cleanUserMessage("qwen", rawText) : "";
				const toolResults = extractQwenToolResults(parts);

				if (!cleaned) {
					// Tool-result-only user entries fold into the coalesced assistant turn
					if (toolResults.length > 0) {
						pending.active = true;
						for (const res of toolResults) {
							pending.toolResults.push({ result: res, timestamp: ts });
							pending.timeline.push({
								kind: "tool_result",
								result: res,
								timestamp: ts,
							});
						}
					}
					continue;
				}

				flushQwenAssistantTurn(session, pending, turnCounter);
				currentTurnId = textOrNull(row.uuid) ?? `turn-${i}`;
				pending.turnId = currentTurnId;

				addItem(session, {
					id: textOrNull(row.uuid) ?? `user-${i}`,
					turnId: currentTurnId,
					role: "user",
					kind: "message",
					phase: "final",
					text: cleaned,
					timestamp: ts,
				});

				for (let rIdx = 0; rIdx < toolResults.length; rIdx++) {
					const res = toolResults[rIdx];
					if (!res) continue;
					addItem(session, {
						id: `user-${i}-res-${rIdx}`,
						turnId: currentTurnId,
						role: "tool",
						kind: "tool_result",
						phase: "intermediate",
						output: res.output,
						toolCallId: res.toolCallId ?? undefined,
						status: res.isError ? "error" : "completed",
						timestamp: ts,
					});
				}
				continue;
			}

			if (rowType === "tool_result") {
				const msg = objectOrEmpty(row.message);
				const parts = msg.parts ?? msg.content ?? row.content;
				const toolResults = extractQwenToolResults(parts);
				if (toolResults.length > 0) {
					pending.active = true;
					for (const res of toolResults) {
						pending.toolResults.push({ result: res, timestamp: ts });
						pending.timeline.push({
							kind: "tool_result",
							result: res,
							timestamp: ts,
						});
					}
				}
				continue;
			}

			if (rowType === "assistant") {
				const msg = objectOrEmpty(row.message);
				if (msg.role && msg.role !== "model" && msg.role !== "assistant") {
					continue;
				}
				const parts = msg.parts ?? msg.content;
				const text = extractQwenPartsText(parts, false);
				const thinking = extractQwenPartsText(parts, true);
				const toolCalls = extractQwenToolCalls(parts);

				if (!text && !thinking && toolCalls.length === 0) continue;

				pending.active = true;
				pending.turnId = currentTurnId;
				if (ts !== null) pending.lastTimestamp = ts;
				if (thinking) {
					pending.thinkingParts.push(thinking);
					pending.timeline.push({
						kind: "reasoning",
						text: thinking,
						timestamp: ts,
					});
				}
				if (text) {
					pending.textParts.push(text);
				}
				for (const call of toolCalls) {
					pending.toolCalls.push({ call, timestamp: ts });
					pending.timeline.push({
						kind: "tool_call",
						call,
						timestamp: ts,
					});
				}

				// Coalesce tool-call-only steps (or steps carrying tool calls) until closing text
				if (text.trim().length > 0 && toolCalls.length === 0) {
					flushQwenAssistantTurn(session, pending, turnCounter);
				}
			}
		}

		flushQwenAssistantTurn(session, pending, turnCounter);
		inferFinalMessages(session);
		return session.items.length > 0 ? session : null;
	} catch (error) {
		warnings?.push(`Qwen Code: failed to read ${filePath} (${String(error)})`);
		return null;
	}
}

export function readQwenSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const files = getQwenSessionFiles(paths);
	for (const filePath of files) {
		const session = parseQwenTranscriptFile(filePath);
		if (session && session.sessionId === sessionId) {
			return session;
		}
	}
	return null;
}

export function readQwenTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const files = getQwenSessionFiles(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const filePath of files) {
		if (targetFiles && !targetFiles.has(filePath)) continue;
		const session = parseQwenTranscriptFile(filePath, warnings);
		if (session) sessions.push(session);
	}

	return {
		harness: "qwen",
		available: files.length > 0,
		sessions,
		warnings,
	};
}
