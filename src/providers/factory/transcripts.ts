import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	contentBlocks,
	inferUnknownFinalMessages,
	isReasoningType,
	newSession,
	textFromContent,
	typeOf,
} from "../../transcripts/shared";
import type {
	TranscriptReadResult,
	TranscriptSession,
	TranscriptSessionMeta,
} from "../../types";
import {
	objectOrEmpty,
	readJsonlFileSync,
	textOrNull,
	timestampMs,
} from "../../util";
import {
	collectFactorySessionEntries,
	type FactorySessionEntry,
} from "./discovery";

const LEADING_SYSTEM_REMINDER_RE =
	/^<system-reminder>[\s\S]*?<\/system-reminder>\s*/;

function stripLeadingSystemReminder(text: string): string {
	let current = text;
	while (LEADING_SYSTEM_REMINDER_RE.test(current)) {
		current = current.replace(LEADING_SYSTEM_REMINDER_RE, "");
	}
	return current.trim();
}

function parseFactoryTranscriptEntry(
	entry: FactorySessionEntry,
): TranscriptSession | null {
	if (!entry.jsonlPath) return null;

	const meta: TranscriptSessionMeta | undefined = entry.isSubagent
		? {
				isSubagent: true,
				...(entry.parentSessionId
					? { parentSessionId: entry.parentSessionId }
					: {}),
			}
		: undefined;
	const transcript = newSession(
		"factory",
		entry.sessionId,
		entry.cwd,
		entry.startedAt,
		entry.title ?? undefined,
		meta,
	);

	const rows = readJsonlFileSync(entry.jsonlPath);
	const toolNameByCallId = new Map<string, string>();
	let turnSeq = 0;

	for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
		const row = objectOrEmpty(rows[rowIdx]);
		if (row.type !== "message") continue;
		const msg = objectOrEmpty(row.message);
		const role = textOrNull(msg.role);
		if (role !== "user" && role !== "assistant") continue;

		const visibility = textOrNull(msg.visibility);
		if (role === "user" && visibility === "llm_only") continue;

		const ts = timestampMs(row.timestamp);
		const blocks = contentBlocks(msg.content);

		if (role === "user") {
			const hasTools = blocks.some(
				(b) => typeOf(b) === "tool_result" || typeOf(b) === "tool_use",
			);
			const textParts: string[] = [];
			for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
				const block = blocks[bIdx];
				if (!block) continue;
				const bType = typeOf(block);
				if (bType === "tool_result") {
					const callId = textOrNull(block.tool_use_id) ?? textOrNull(block.id);
					const toolName =
						textOrNull(block.name) ??
						(callId ? toolNameByCallId.get(callId) : undefined) ??
						"tool";
					const content = textFromContent(block.content ?? block.text);
					addItem(transcript, {
						id: `${entry.sessionId}-u-${rowIdx}-${bIdx}`,
						turnId: `turn-${turnSeq || 1}`,
						role: "tool",
						kind: "tool_result",
						phase: "intermediate",
						name: toolName,
						text: content,
						output: block.content ?? content,
						toolCallId: callId ?? undefined,
						status: block.is_error === true ? "error" : undefined,
						timestamp: ts,
					});
				} else if (bType === "text" || typeof block.text === "string") {
					const rawText = textOrNull(block.text) ?? textFromContent(block);
					if (rawText) textParts.push(rawText);
				}
			}

			const joined = stripLeadingSystemReminder(
				cleanUserMessage(
					"factory",
					textParts.length > 0
						? textParts.join("\n")
						: textFromContent(msg.content),
				),
			);
			if (joined && !(visibility === "user_only" && !hasTools)) {
				turnSeq++;
				addItem(transcript, {
					id: `${entry.sessionId}-u-${rowIdx}`,
					turnId: `turn-${turnSeq}`,
					role: "user",
					kind: "message",
					phase: "unknown",
					text: joined,
					timestamp: ts,
				});
			}
			continue;
		}

		const turnId = `turn-${turnSeq || 1}`;
		if (blocks.length === 0) {
			const text = textFromContent(msg.content);
			if (text) {
				addItem(transcript, {
					id: `${entry.sessionId}-a-${rowIdx}`,
					turnId,
					role: "assistant",
					kind: "message",
					phase: "unknown",
					text,
					timestamp: ts,
				});
			}
			continue;
		}

		for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
			const block = blocks[bIdx];
			if (!block) continue;
			const bType = typeOf(block);
			if (isReasoningType(bType)) {
				const thought =
					textOrNull(block.thinking) ??
					textOrNull(block.text) ??
					textFromContent(block);
				if (thought) {
					addItem(transcript, {
						id: `${entry.sessionId}-r-${rowIdx}-${bIdx}`,
						turnId,
						role: "assistant",
						kind: "reasoning",
						phase: "intermediate",
						text: thought,
						timestamp: ts,
					});
				}
			} else if (bType === "tool_use") {
				const callId = textOrNull(block.id);
				const name = textOrNull(block.name) ?? "tool";
				if (callId) toolNameByCallId.set(callId, name);
				addToolCall(transcript, name, block.input, callId, turnId, ts);
			} else if (bType === "tool_result") {
				const callId = textOrNull(block.tool_use_id) ?? textOrNull(block.id);
				const toolName =
					textOrNull(block.name) ??
					(callId ? toolNameByCallId.get(callId) : undefined) ??
					"tool";
				const content = textFromContent(block.content ?? block.text);
				addItem(transcript, {
					id: `${entry.sessionId}-tr-${rowIdx}-${bIdx}`,
					turnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					name: toolName,
					text: content,
					output: block.content ?? content,
					toolCallId: callId ?? undefined,
					status: block.is_error === true ? "error" : undefined,
					timestamp: ts,
				});
			} else if (bType === "text" || typeof block.text === "string") {
				const text = textOrNull(block.text) ?? textFromContent(block);
				if (text) {
					addItem(transcript, {
						id: `${entry.sessionId}-a-${rowIdx}-${bIdx}`,
						turnId,
						role: "assistant",
						kind: "message",
						phase: "unknown",
						text,
						timestamp: ts,
					});
				}
			}
		}
	}

	inferUnknownFinalMessages([transcript]);
	return transcript.items.length > 0 ? transcript : null;
}

export function readFactorySingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	for (const entry of collectFactorySessionEntries(paths)) {
		if (entry.sessionId === sessionId) {
			return parseFactoryTranscriptEntry(entry);
		}
	}
	return null;
}

export function readFactoryTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const entries = collectFactorySessionEntries(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const entry of entries) {
		if (!entry.jsonlPath) continue;
		if (
			targetFiles &&
			!targetFiles.has(entry.jsonlPath) &&
			(!entry.settingsPath || !targetFiles.has(entry.settingsPath))
		) {
			continue;
		}
		const session = parseFactoryTranscriptEntry(entry);
		if (session) sessions.push(session);
	}

	return {
		harness: "factory",
		available: entries.length > 0,
		sessions,
		warnings,
	};
}
