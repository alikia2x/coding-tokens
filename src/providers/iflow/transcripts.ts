import { readFileSync } from "node:fs";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	inferFinalMessages,
	newSession,
	textFromContent,
} from "../../transcripts/shared";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import { objectOrEmpty, parseJsonl, textOrNull, timestampMs } from "../../util";
import {
	discoverIflowEntries,
	findIflowEntry,
	type IflowSessionEntry,
	isIflowAvailable,
	isIflowToolResultOnlyContent,
} from "./discovery";

interface BufferedAssistantBurst {
	parentUuid: string | null;
	messageId: string | null;
	lastTs: number | null;
	turnId: string;
	model: string | null;
	thinkingTexts: string[];
	thinkingSet: Set<string>;
	textBlocks: string[];
	textSet: Set<string>;
	toolCalls: Array<{ id: string; name: string; input: unknown }>;
	toolCallIds: Set<string>;
}

function extractIflowToolResultOutput(block: Record<string, unknown>): string {
	const rawContent = block.content;
	if (typeof rawContent === "string") return rawContent;
	if (Array.isArray(rawContent)) {
		return textFromContent(rawContent) ?? "";
	}
	const obj = objectOrEmpty(rawContent);
	const responseParts = objectOrEmpty(obj.responseParts);
	const fnResp = objectOrEmpty(responseParts.functionResponse);
	const resp = objectOrEmpty(fnResp.response);
	const out = textOrNull(resp.output ?? resp.error ?? obj.resultDisplay);
	if (out != null) return out;
	if (Object.keys(obj).length > 0) return JSON.stringify(obj);
	return "";
}

function flushAssistantBurst(
	session: TranscriptSession,
	burst: BufferedAssistantBurst | null,
	seqRef: { value: number },
): void {
	if (!burst) return;

	for (const thinking of burst.thinkingTexts) {
		addItem(session, {
			id: `thinking-${++seqRef.value}`,
			turnId: burst.turnId,
			role: "assistant",
			kind: "reasoning",
			phase: "intermediate",
			text: thinking,
			timestamp: burst.lastTs,
		});
	}

	for (const tc of burst.toolCalls) {
		addToolCall(session, tc.name, tc.input, tc.id, burst.turnId, burst.lastTs);
	}

	const joinedText = burst.textBlocks.join("\n").trim();
	if (joinedText) {
		addItem(session, {
			id: burst.messageId ?? `assistant-${++seqRef.value}`,
			turnId: burst.turnId,
			role: "assistant",
			kind: "message",
			phase: burst.toolCalls.length > 0 ? "intermediate" : "final",
			text: joinedText,
			timestamp: burst.lastTs,
		});
	}
}

function appendContentToBurst(
	burst: BufferedAssistantBurst,
	content: unknown,
	seqRef: { value: number },
): void {
	if (typeof content === "string") {
		const trimmed = content.trim();
		if (trimmed && !burst.textSet.has(trimmed)) {
			burst.textSet.add(trimmed);
			burst.textBlocks.push(trimmed);
		}
		return;
	}
	if (!Array.isArray(content)) return;

	for (const rawBlock of content) {
		const block = objectOrEmpty(rawBlock);
		const bType = textOrNull(block.type);
		if (bType === "thinking") {
			const thinking = textOrNull(block.thinking ?? block.text)?.trim();
			if (thinking && !burst.thinkingSet.has(thinking)) {
				burst.thinkingSet.add(thinking);
				burst.thinkingTexts.push(thinking);
			}
		} else if (bType === "text") {
			const text = textOrNull(block.text)?.trim();
			if (text && !burst.textSet.has(text)) {
				burst.textSet.add(text);
				burst.textBlocks.push(text);
			}
		} else if (bType === "tool_use" || bType === "toolCall") {
			const callId =
				textOrNull(block.id ?? block.callId) ?? `call-${++seqRef.value}`;
			if (!burst.toolCallIds.has(callId)) {
				burst.toolCallIds.add(callId);
				burst.toolCalls.push({
					id: callId,
					name: textOrNull(block.name) ?? "tool",
					input: block.input ?? block.arguments ?? {},
				});
			}
		}
	}
}

function buildIflowTranscript(
	entry: IflowSessionEntry,
): TranscriptSession | null {
	const raw = readFileSync(entry.filePath, "utf8");
	const startedAtMs = timestampMs(entry.startedAt);
	const session = newSession(
		"iflow",
		entry.sessionId,
		entry.cwd,
		startedAtMs,
		entry.title ?? undefined,
	);

	let turnIndex = 0;
	let currentTurnId = "turn-0";
	const seqRef = { value: 0 };
	let activeBurst: BufferedAssistantBurst | null = null;
	// Track seen message.id so non-adjacent duplicates replace or merge cleanly
	const seenMessageIds = new Set<string>();

	for (const line of parseJsonl(raw)) {
		const row = objectOrEmpty(line);
		const type = textOrNull(row.type);
		if (type !== "user" && type !== "assistant") continue;

		const msg = objectOrEmpty(row.message);
		const ts = timestampMs(row.timestamp) ?? startedAtMs;

		if (type === "user") {
			if (row.isMeta === true || row.isCompactSummary === true) {
				continue;
			}

			if (isIflowToolResultOnlyContent(msg.content)) {
				flushAssistantBurst(session, activeBurst, seqRef);
				activeBurst = null;
				if (turnIndex === 0) {
					turnIndex = 1;
					currentTurnId = "turn-1";
				}
				const blocks = Array.isArray(msg.content) ? msg.content : [];
				const toolMeta = objectOrEmpty(row.toolUseResult);
				const status =
					textOrNull(toolMeta.status) === "error" ? "error" : "completed";
				for (const rawBlock of blocks) {
					const block = objectOrEmpty(rawBlock);
					if (textOrNull(block.type) !== "tool_result") continue;
					const callId = textOrNull(
						block.tool_use_id ??
							objectOrEmpty(block.content).callId ??
							block.id,
					);
					const output = extractIflowToolResultOutput(block);
					addItem(session, {
						id: `tool-res-${++seqRef.value}`,
						turnId: currentTurnId,
						role: "tool",
						kind: "tool_result",
						phase: "intermediate",
						output,
						toolCallId: callId ?? undefined,
						status: block.is_error === true ? "error" : status,
						timestamp: ts,
					});
				}
				continue;
			}

			flushAssistantBurst(session, activeBurst, seqRef);
			activeBurst = null;

			const cleaned = cleanUserMessage(
				"iflow",
				textFromContent(msg.content) ?? "",
			);
			if (!cleaned) continue;
			if (!session.title) session.title = cleaned.slice(0, 80);
			turnIndex += 1;
			currentTurnId = `turn-${turnIndex}`;
			addItem(session, {
				id: textOrNull(row.uuid) ?? `user-${++seqRef.value}`,
				turnId: currentTurnId,
				role: "user",
				kind: "message",
				phase: "final",
				text: cleaned,
				timestamp: ts,
			});
			continue;
		}

		// type === "assistant"
		if (turnIndex === 0) {
			turnIndex = 1;
			currentTurnId = "turn-1";
		}

		const parentUuid = textOrNull(row.parentUuid);
		const messageId = textOrNull(msg.id);
		const model = textOrNull(msg.model);

		// Coalesce streaming snapshots sharing message.id OR adjacent parentUuid within 1000ms
		const sameMessageId = Boolean(
			activeBurst && messageId && activeBurst.messageId === messageId,
		);
		const sameParentBurst = Boolean(
			activeBurst &&
				parentUuid &&
				activeBurst.parentUuid === parentUuid &&
				ts != null &&
				activeBurst.lastTs != null &&
				Math.abs(ts - activeBurst.lastTs) <= 1000,
		);

		if (sameMessageId || sameParentBurst) {
			if (activeBurst) {
				activeBurst.lastTs = ts ?? activeBurst.lastTs;
				activeBurst.model = model ?? activeBurst.model;
				if (messageId) activeBurst.messageId = messageId;
				appendContentToBurst(activeBurst, msg.content, seqRef);
			}
			continue;
		}

		if (messageId && seenMessageIds.has(messageId)) {
			// Skip already-processed streaming snapshot ID if it arrives later out of window
			continue;
		}
		if (messageId) seenMessageIds.add(messageId);

		flushAssistantBurst(session, activeBurst, seqRef);
		activeBurst = {
			parentUuid,
			messageId,
			lastTs: ts,
			turnId: currentTurnId,
			model,
			thinkingTexts: [],
			thinkingSet: new Set(),
			textBlocks: [],
			textSet: new Set(),
			toolCalls: [],
			toolCallIds: new Set(),
		};
		appendContentToBurst(activeBurst, msg.content, seqRef);
	}

	flushAssistantBurst(session, activeBurst, seqRef);

	if (session.items.length === 0 && !session.title) return null;
	inferFinalMessages(session);
	return session;
}

export function readIflowSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const entry = findIflowEntry(paths, sessionId);
	if (!entry) return null;
	return buildIflowTranscript(entry);
}

export function readIflowTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const entries = discoverIflowEntries(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const entry of entries) {
		if (targetFiles && !targetFiles.has(entry.filePath)) continue;
		try {
			const built = buildIflowTranscript(entry);
			if (built) sessions.push(built);
		} catch (err) {
			warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return {
		harness: "iflow",
		available: isIflowAvailable(paths),
		sessions,
		warnings,
	};
}
