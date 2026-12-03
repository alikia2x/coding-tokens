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
import { objectOrEmpty, textOrNull, timestampMs } from "../../util";
import {
	type CodebuffSessionEntry,
	discoverCodebuffEntries,
	findCodebuffEntry,
	isCodebuffAvailable,
	readChatMessagesArray,
} from "./discovery";

function processCodebuffBlocks(
	session: TranscriptSession,
	blocks: unknown[],
	turnId: string,
	ts: number | null,
	seqRef: { value: number },
): { hasText: boolean; hasTools: boolean } {
	let hasText = false;
	let hasTools = false;

	for (const rawBlock of blocks) {
		const block = objectOrEmpty(rawBlock);
		const bType = textOrNull(block.type);

		if (bType === "text") {
			const text = textOrNull(block.text ?? block.content);
			if (!text?.trim()) continue;
			const textType = textOrNull(block.textType);
			if (textType === "reasoning" || textType === "thinking") {
				addItem(session, {
					id: `reasoning-${++seqRef.value}`,
					turnId,
					role: "assistant",
					kind: "reasoning",
					phase: "intermediate",
					text,
					timestamp: ts,
				});
			} else {
				hasText = true;
				addItem(session, {
					id: `assistant-${++seqRef.value}`,
					turnId,
					role: "assistant",
					kind: "message",
					phase: "final",
					text,
					timestamp: ts,
				});
			}
			continue;
		}

		if (bType === "tool") {
			hasTools = true;
			const toolName = textOrNull(block.toolName ?? block.name) ?? "tool";
			const callId =
				textOrNull(block.toolCallId ?? block.id) ?? `call-${++seqRef.value}`;
			const input = block.input ?? block.arguments ?? {};
			const status = block.error != null ? "error" : "completed";
			addToolCall(session, toolName, input, callId, turnId, ts, status);

			const output = block.output ?? block.error;
			if (output != null) {
				const outText =
					typeof output === "string" ? output : JSON.stringify(output);
				addItem(session, {
					id: `${callId}-result`,
					turnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					output: outText,
					toolCallId: callId,
					status,
					timestamp: ts,
				});
			}
			continue;
		}

		if (bType === "agent") {
			hasTools = true;
			const agentName =
				textOrNull(block.agentName ?? block.agentType) ?? "agent";
			const agentId =
				textOrNull(block.agentId ?? block.id) ?? `agent-${++seqRef.value}`;
			const promptInput =
				block.prompt != null
					? { prompt: block.prompt, agent: agentName }
					: { agent: agentName };
			addToolCall(
				session,
				"spawn_agents",
				promptInput,
				agentId,
				turnId,
				ts,
				"completed",
			);
			const nestedBlocks = Array.isArray(block.blocks) ? block.blocks : [];
			if (nestedBlocks.length > 0) {
				const nested = processCodebuffBlocks(
					session,
					nestedBlocks,
					turnId,
					ts,
					seqRef,
				);
				hasText = hasText || nested.hasText;
			}
			const agentContent = textOrNull(block.content);
			if (agentContent?.trim()) {
				addItem(session, {
					id: `${agentId}-result`,
					turnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					output: agentContent,
					toolCallId: agentId,
					status: "completed",
					timestamp: ts,
				});
			}
		}
	}

	return { hasText, hasTools };
}

function buildCodebuffTranscript(
	entry: CodebuffSessionEntry,
): TranscriptSession | null {
	const messages = readChatMessagesArray(entry.filePath);
	const startedAtMs = timestampMs(entry.startedAt);
	const session = newSession(
		"codebuff",
		entry.sessionId,
		entry.cwd,
		startedAtMs,
		entry.title ?? undefined,
	);

	let turnIndex = 0;
	let currentTurnId = "turn-0";
	const seqRef = { value: 0 };

	for (const raw of messages) {
		const msg = objectOrEmpty(raw);
		const variant = textOrNull(msg.variant);
		const role = textOrNull(msg.role);
		const ts =
			timestampMs(msg.sentAt ?? msg.timestamp ?? msg.createdAt) ?? startedAtMs;

		if (variant === "user" || role === "user") {
			const cleaned = cleanUserMessage(
				"codebuff",
				textFromContent(msg.content) ?? "",
			);
			if (!cleaned) continue;
			if (!session.title) session.title = cleaned.slice(0, 80);
			turnIndex += 1;
			currentTurnId = `turn-${turnIndex}`;
			addItem(session, {
				id: textOrNull(msg.id) ?? `user-${++seqRef.value}`,
				turnId: currentTurnId,
				role: "user",
				kind: "message",
				phase: "final",
				text: cleaned,
				timestamp: ts,
			});
			continue;
		}

		if (variant === "ai" || variant === "agent" || role === "assistant") {
			if (turnIndex === 0) {
				turnIndex = 1;
				currentTurnId = "turn-1";
			}

			const blocks = Array.isArray(msg.blocks) ? msg.blocks : [];
			const blockResult =
				blocks.length > 0
					? processCodebuffBlocks(session, blocks, currentTurnId, ts, seqRef)
					: { hasText: false, hasTools: false };

			if (!blockResult.hasText) {
				const content = textFromContent(msg.content);
				if (content?.trim()) {
					addItem(session, {
						id: textOrNull(msg.id) ?? `assistant-${++seqRef.value}`,
						turnId: currentTurnId,
						role: "assistant",
						kind: "message",
						phase: blockResult.hasTools ? "intermediate" : "final",
						text: content,
						timestamp: ts,
					});
				}
			}
		}
	}

	if (session.items.length === 0 && !session.title) return null;
	inferFinalMessages(session);
	return session;
}

export function readCodebuffSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const entry = findCodebuffEntry(paths, sessionId);
	if (!entry) return null;
	return buildCodebuffTranscript(entry);
}

export function readCodebuffTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const entries = discoverCodebuffEntries(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const entry of entries) {
		if (targetFiles && !targetFiles.has(entry.filePath)) continue;
		try {
			const built = buildCodebuffTranscript(entry);
			if (built) sessions.push(built);
		} catch (err) {
			warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return {
		harness: "codebuff",
		available: isCodebuffAvailable(paths),
		sessions,
		warnings,
	};
}
