import { statSync } from "node:fs";
import path from "node:path";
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
import { objectOrEmpty, textOrNull, timestampMs } from "../../util";
import {
	extractAmpCwd,
	getAmpThreadFiles,
	parseAmpSubagentMeta,
	parseAmpThreadFile,
} from "./discovery";

function extractAmpToolResultText(block: Record<string, unknown>): {
	text: string;
	isError: boolean;
} {
	const run = objectOrEmpty(block.run);
	const status = textOrNull(run.status)?.toLowerCase();
	if (status === "error" || status === "rejected" || status === "failed") {
		const errText =
			textFromContent(run.error) ||
			textFromContent(block.content ?? block.text) ||
			status;
		return { text: errText, isError: true };
	}
	if (run.result !== undefined) {
		return {
			text:
				typeof run.result === "string"
					? run.result
					: textFromContent(run.result),
			isError: false,
		};
	}
	return {
		text: textFromContent(block.content ?? block.text ?? block.output),
		isError: block.is_error === true,
	};
}

function parseAmpThreadTranscript(
	filePath: string,
	thread: Record<string, unknown>,
): TranscriptSession | null {
	const sessionId = textOrNull(thread.id) ?? path.basename(filePath, ".json");
	const cwd = extractAmpCwd(thread);
	const createdTs = timestampMs(thread.created);
	const title = textOrNull(thread.title) ?? undefined;
	const sub = parseAmpSubagentMeta(thread, sessionId);
	const meta: TranscriptSessionMeta | undefined = sub.isSubagent
		? {
				isSubagent: true,
				...(sub.parentSessionId
					? { parentSessionId: sub.parentSessionId }
					: {}),
			}
		: undefined;

	const transcript = newSession("amp", sessionId, cwd, createdTs, title, meta);

	const messages = Array.isArray(thread.messages) ? thread.messages : [];
	const toolNameByCallId = new Map<string, string>();
	let turnSeq = 0;

	for (let msgIdx = 0; msgIdx < messages.length; msgIdx++) {
		const msg = objectOrEmpty(messages[msgIdx]);
		const role = textOrNull(msg.role);
		if (role !== "user" && role !== "assistant") continue;

		const usage = objectOrEmpty(msg.usage);
		const ts =
			timestampMs(usage.timestamp) ?? timestampMs(msg.timestamp) ?? createdTs;
		const blocks = contentBlocks(msg.content);

		if (role === "user") {
			const textParts: string[] = [];
			for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
				const block = blocks[bIdx];
				if (!block) continue;
				const bType = typeOf(block);
				if (bType === "tool_result") {
					const callId =
						textOrNull(block.toolUseID) ??
						textOrNull(block.tool_use_id) ??
						textOrNull(block.id);
					const toolName =
						textOrNull(block.name) ??
						(callId ? toolNameByCallId.get(callId) : undefined) ??
						"tool";
					const { text, isError } = extractAmpToolResultText(block);
					addItem(transcript, {
						id: `${sessionId}-tr-${msgIdx}-${bIdx}`,
						turnId: `turn-${turnSeq || 1}`,
						role: "tool",
						kind: "tool_result",
						phase: "intermediate",
						name: toolName,
						text,
						output: block.run ?? block.content ?? text,
						toolCallId: callId ?? undefined,
						status: isError ? "error" : undefined,
						timestamp: ts,
					});
				} else if (bType === "text" || typeof block.text === "string") {
					const t = textOrNull(block.text) ?? textFromContent(block);
					if (t) textParts.push(t);
				}
			}

			const userText = cleanUserMessage(
				"amp",
				textParts.length > 0
					? textParts.join("\n")
					: textFromContent(msg.content),
			);
			if (userText) {
				turnSeq++;
				addItem(transcript, {
					id: `${sessionId}-u-${msgIdx}`,
					turnId: `turn-${turnSeq}`,
					role: "user",
					kind: "message",
					phase: "unknown",
					text: userText,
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
					id: `${sessionId}-a-${msgIdx}`,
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
						id: `${sessionId}-r-${msgIdx}-${bIdx}`,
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
				const callId =
					textOrNull(block.toolUseID) ??
					textOrNull(block.tool_use_id) ??
					textOrNull(block.id);
				const toolName =
					textOrNull(block.name) ??
					(callId ? toolNameByCallId.get(callId) : undefined) ??
					"tool";
				const { text, isError } = extractAmpToolResultText(block);
				addItem(transcript, {
					id: `${sessionId}-tr-${msgIdx}-${bIdx}`,
					turnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					name: toolName,
					text,
					output: block.run ?? block.content ?? text,
					toolCallId: callId ?? undefined,
					status: isError ? "error" : undefined,
					timestamp: ts,
				});
			} else if (bType === "text" || typeof block.text === "string") {
				const text = textOrNull(block.text) ?? textFromContent(block);
				if (text) {
					addItem(transcript, {
						id: `${sessionId}-a-${msgIdx}-${bIdx}`,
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

export function readAmpSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	for (const filePath of getAmpThreadFiles(paths)) {
		const thread = parseAmpThreadFile(filePath);
		if (!thread) continue;
		const id = textOrNull(thread.id) ?? path.basename(filePath, ".json");
		if (id === sessionId) {
			return parseAmpThreadTranscript(filePath, thread);
		}
	}
	return null;
}

export function readAmpTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const files = getAmpThreadFiles(paths);
	const sessionsById = new Map<
		string,
		{ mtimeMs: number; session: TranscriptSession }
	>();
	const warnings: string[] = [];

	for (const filePath of files) {
		if (targetFiles && !targetFiles.has(filePath)) continue;
		let mtimeMs = 0;
		try {
			mtimeMs = statSync(filePath).mtimeMs;
		} catch {
			mtimeMs = 0;
		}
		const thread = parseAmpThreadFile(filePath);
		if (!thread) {
			warnings.push(`Amp: failed to parse ${filePath}`);
			continue;
		}
		const parsed = parseAmpThreadTranscript(filePath, thread);
		if (!parsed) continue;
		const existing = sessionsById.get(parsed.sessionId);
		if (!existing || mtimeMs > existing.mtimeMs) {
			sessionsById.set(parsed.sessionId, { mtimeMs, session: parsed });
		}
	}

	return {
		harness: "amp",
		available: files.length > 0,
		sessions: Array.from(sessionsById.values()).map((x) => x.session),
		warnings,
	};
}
