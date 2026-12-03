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
	discoverOpenClawEntries,
	findOpenClawEntry,
	hasCodexSessionsRoot,
	isOpenClawAvailable,
	type OpenClawSessionEntry,
	safeReadOpenClawJsonl,
} from "./discovery";
import { isCodexAppServerMirror, isOpenClawBookkeepingArtifact } from "./usage";

function buildOpenClawTranscript(
	entry: OpenClawSessionEntry,
	codexAvailable: boolean,
): TranscriptSession | null {
	const startedAtMs = timestampMs(entry.startedAt);
	const session = newSession(
		"openclaw",
		entry.sessionId,
		entry.cwd,
		startedAtMs,
		entry.title ?? undefined,
		{
			isSubagent: entry.isSubagent,
			parentSessionId: entry.parentSessionId,
			subagentRole: entry.subagentRole,
			subagentType: entry.subagentType,
		},
	);

	let turnIndex = 0;
	let currentTurnId = "turn-0";
	let seq = 0;
	const seenRowIds = new Set<string>();

	for (const filePath of entry.allFiles) {
		const { rows, error } = safeReadOpenClawJsonl(filePath);
		if (error !== null) {
			continue;
		}
		for (const row of rows) {
			const obj = objectOrEmpty(row);
			const type = textOrNull(obj.type);
			const rowId = textOrNull(obj.id);
			if (rowId) {
				if (seenRowIds.has(rowId)) continue;
				seenRowIds.add(rowId);
			}

			if (type !== "message" && !textOrNull(obj.role)) continue;
			const msg = objectOrEmpty(obj.message ?? obj);
			const role = textOrNull(msg.role);
			if (isOpenClawBookkeepingArtifact(obj, msg)) continue;

			const ts = timestampMs(msg.timestamp ?? obj.timestamp) ?? startedAtMs;

			if (role === "user") {
				const cleaned = cleanUserMessage(
					"openclaw",
					textFromContent(msg.content) ?? "",
				);
				if (!cleaned) continue;
				if (!session.title) {
					session.title = cleaned.slice(0, 80);
				}
				turnIndex += 1;
				currentTurnId = `turn-${turnIndex}`;
				addItem(session, {
					id: rowId ?? `user-${++seq}`,
					turnId: currentTurnId,
					role: "user",
					kind: "message",
					phase: "final",
					text: cleaned,
					timestamp: ts,
				});
				continue;
			}

			if (role === "assistant") {
				if (isCodexAppServerMirror(obj, msg, codexAvailable)) continue;
				if (turnIndex === 0) {
					turnIndex = 1;
					currentTurnId = "turn-1";
				}

				const content = msg.content;
				if (typeof content === "string") {
					if (content.trim()) {
						addItem(session, {
							id: rowId ?? `assistant-${++seq}`,
							turnId: currentTurnId,
							role: "assistant",
							kind: "message",
							phase: "final",
							text: content,
							timestamp: ts,
						});
					}
					continue;
				}

				if (Array.isArray(content)) {
					let hasToolCalls = false;
					const textParts: string[] = [];

					for (const rawBlock of content) {
						const block = objectOrEmpty(rawBlock);
						const bType = textOrNull(block.type);
						if (bType === "thinking") {
							const thinking = textOrNull(block.thinking ?? block.text);
							if (thinking) {
								addItem(session, {
									id: `thinking-${++seq}`,
									turnId: currentTurnId,
									role: "assistant",
									kind: "reasoning",
									phase: "intermediate",
									text: thinking,
									timestamp: ts,
								});
							}
						} else if (bType === "toolCall" || bType === "tool_use") {
							hasToolCalls = true;
							const name = textOrNull(block.name) ?? "tool";
							const callId =
								textOrNull(block.id ?? block.callId ?? block.call_id) ??
								`call-${++seq}`;
							const input = block.input ?? block.arguments ?? {};
							addToolCall(session, name, input, callId, currentTurnId, ts);
						} else if (bType === "toolResult") {
							const callId =
								textOrNull(
									block.toolCallId ?? block.tool_call_id ?? block.id,
								) ?? `call-${++seq}`;
							const out =
								typeof block.output === "string"
									? block.output
									: (textFromContent(block.content ?? block.output) ?? "");
							addItem(session, {
								id: `tool-res-${++seq}`,
								turnId: currentTurnId,
								role: "tool",
								kind: "tool_result",
								phase: "intermediate",
								output: out,
								toolCallId: callId,
								status: block.isError ? "error" : "completed",
								timestamp: ts,
							});
						} else if (bType === "text") {
							const t = textOrNull(block.text);
							if (t) textParts.push(t);
						}
					}

					const joined = textParts.join("\n").trim();
					if (joined) {
						addItem(session, {
							id: rowId ?? `assistant-${++seq}`,
							turnId: currentTurnId,
							role: "assistant",
							kind: "message",
							phase: hasToolCalls ? "intermediate" : "final",
							text: joined,
							timestamp: ts,
						});
					}
				}
				continue;
			}

			if (role === "toolResult" || role === "tool") {
				if (turnIndex === 0) {
					turnIndex = 1;
					currentTurnId = "turn-1";
				}
				const callId = textOrNull(
					msg.toolCallId ?? msg.tool_call_id ?? msg.callId,
				);
				const out =
					typeof msg.content === "string"
						? msg.content
						: (textFromContent(msg.content) ?? "");
				addItem(session, {
					id: rowId ?? `tool-res-${++seq}`,
					turnId: currentTurnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					output: out,
					toolCallId: callId ?? undefined,
					status: msg.isError === true ? "error" : "completed",
					timestamp: ts,
				});
			}
		}
	}

	if (session.items.length === 0 && !session.title) return null;
	inferFinalMessages(session);
	return session;
}

export function readOpenClawSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const entry = findOpenClawEntry(paths, sessionId);
	if (!entry) return null;
	return buildOpenClawTranscript(entry, hasCodexSessionsRoot(paths));
}

export function readOpenClawTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const entries = discoverOpenClawEntries(paths);
	const codexAvailable = hasCodexSessionsRoot(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const entry of entries) {
		if (
			targetFiles &&
			!entry.allFiles.some((f) => targetFiles.has(f)) &&
			!targetFiles.has(entry.filePath)
		) {
			continue;
		}
		try {
			const built = buildOpenClawTranscript(entry, codexAvailable);
			if (built) sessions.push(built);
		} catch (err) {
			warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return {
		harness: "openclaw",
		available: isOpenClawAvailable(paths),
		sessions,
		warnings,
	};
}
