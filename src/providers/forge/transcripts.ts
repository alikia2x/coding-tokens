import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	inferUnknownFinalMessages,
	newSession,
	textFromContent,
} from "../../transcripts/shared";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import {
	normalizedCwd,
	objectOrEmpty,
	textOrNull,
	timestampMs,
} from "../../util";
import {
	extractForgeCwdFromContext,
	getForgeDbPaths,
	parseForgeJson,
} from "./discovery";

function extractForgeToolOutput(outputRaw: unknown): string {
	if (typeof outputRaw === "string") return outputRaw;
	const obj = objectOrEmpty(outputRaw);
	if (typeof obj.text === "string" && obj.text.length > 0) {
		return obj.text;
	}
	if (Array.isArray(obj.values)) {
		const parts: string[] = [];
		for (const v of obj.values) {
			const vo = objectOrEmpty(v);
			const text = textOrNull(vo.text) ?? textFromContent(vo);
			if (text) parts.push(text);
		}
		if (parts.length > 0) return parts.join("\n");
	}
	return textFromContent(outputRaw);
}

function readForgeTranscriptsFromDb(
	dbPath: string,
	targetSessionId?: string,
): TranscriptSession[] {
	const sessions: TranscriptSession[] = [];

	try {
		const handle = openSafeReadonlyDatabase(dbPath);
		try {
			const tables = tablesIn(handle.db);
			if (!tables.has("conversations")) return sessions;

			const query = targetSessionId
				? "SELECT * FROM conversations WHERE conversation_id = ?"
				: "SELECT * FROM conversations";
			const rows = (
				targetSessionId
					? handle.db.query(query).all(targetSessionId)
					: handle.db.query(query).all()
			) as Array<Record<string, unknown>>;

			for (const row of rows) {
				const sid = textOrNull(row.conversation_id) ?? textOrNull(row.id);
				if (!sid) continue;

				const contextObj = parseForgeJson(row.context);
				const cwd =
					normalizedCwd(row.cwd) ?? extractForgeCwdFromContext(contextObj);
				const title = textOrNull(row.title) ?? undefined;
				const createdTs = timestampMs(row.created_at);
				const convUpdatedTs = timestampMs(row.updated_at) ?? createdTs;

				const transcript = newSession(
					"forge",
					sid,
					cwd,
					createdTs ?? convUpdatedTs,
					title,
				);

				const messages = Array.isArray(contextObj.messages)
					? contextObj.messages
					: [];
				const toolNameByCallId = new Map<string, string>();
				let turnSeq = 0;
				let activeTurnId = "turn-0";
				let itemIdx = 0;

				for (const rawItem of messages) {
					itemIdx++;
					const item = objectOrEmpty(rawItem);
					const msg = objectOrEmpty(item.message);
					const textMsg = objectOrEmpty(msg.text);
					const toolMsg = objectOrEmpty(msg.tool);

					if (Object.keys(toolMsg).length > 0) {
						const callId = textOrNull(toolMsg.call_id);
						const toolName =
							textOrNull(toolMsg.name) ??
							(callId ? toolNameByCallId.get(callId) : undefined) ??
							"tool";
						const outputText = extractForgeToolOutput(toolMsg.output);
						const isError = toolMsg.is_error === true;
						const ts = timestampMs(item.timestamp) ?? convUpdatedTs;
						addItem(transcript, {
							id: `${sid}-tr-${itemIdx}`,
							turnId: activeTurnId,
							role: "tool",
							kind: "tool_result",
							phase: "intermediate",
							name: toolName,
							text: outputText,
							output: toolMsg.output ?? outputText,
							toolCallId: callId ?? undefined,
							status: isError ? "error" : undefined,
							timestamp: ts,
						});
						continue;
					}

					const role = textOrNull(textMsg.role) ?? textOrNull(item.role) ?? "";
					if (role === "system" || role === "developer") continue;

					const rawContent = objectOrEmpty(textMsg.raw_content);
					const contentText =
						textOrNull(textMsg.content) ??
						textOrNull(rawContent.Text) ??
						textFromContent(textMsg.content ?? item.content);
					const ts =
						timestampMs(textMsg.timestamp) ??
						timestampMs(item.timestamp) ??
						convUpdatedTs;

					if (role === "user") {
						turnSeq++;
						activeTurnId = `turn-${turnSeq}`;
						const cleaned = cleanUserMessage("forge", contentText);
						if (cleaned) {
							addItem(transcript, {
								id: `${sid}-u-${itemIdx}`,
								turnId: activeTurnId,
								role: "user",
								kind: "message",
								phase: "unknown",
								text: cleaned,
								timestamp: ts,
							});
						}
						continue;
					}

					if (role === "assistant") {
						const turnId = `turn-${turnSeq || 1}`;
						activeTurnId = turnId;

						const reasoningDetails = Array.isArray(textMsg.reasoning_details)
							? textMsg.reasoning_details
							: [];
						for (let rIdx = 0; rIdx < reasoningDetails.length; rIdx++) {
							const detail = objectOrEmpty(reasoningDetails[rIdx]);
							const thought =
								textOrNull(detail.text) ?? textOrNull(detail.summary);
							if (thought) {
								addItem(transcript, {
									id: `${sid}-r-${itemIdx}-${rIdx}`,
									turnId,
									role: "assistant",
									kind: "reasoning",
									phase: "intermediate",
									text: thought,
									timestamp: ts,
								});
							}
						}

						const toolCalls = Array.isArray(textMsg.tool_calls)
							? textMsg.tool_calls
							: [];
						if (contentText) {
							addItem(transcript, {
								id: `${sid}-a-${itemIdx}`,
								turnId,
								role: "assistant",
								kind: "message",
								phase: toolCalls.length > 0 ? "intermediate" : "unknown",
								text: contentText,
								timestamp: ts,
							});
						}

						for (const rawCall of toolCalls) {
							const call = objectOrEmpty(rawCall);
							const callId = textOrNull(call.call_id) ?? textOrNull(call.id);
							const name = textOrNull(call.name) ?? "tool";
							if (callId) toolNameByCallId.set(callId, name);
							let args: unknown = call.arguments ?? call.input;
							if (typeof args === "string") {
								try {
									args = JSON.parse(args);
								} catch {
									// keep string args
								}
							}
							addToolCall(transcript, name, args, callId, turnId, ts);
						}
					}
				}

				inferUnknownFinalMessages([transcript]);
				if (transcript.items.length > 0) {
					sessions.push(transcript);
				}
			}
		} finally {
			handle.close();
		}
	} catch {
		// skip malformed db
	}

	return sessions;
}

export function readForgeSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	for (const dbPath of getForgeDbPaths(paths)) {
		const found = readForgeTranscriptsFromDb(dbPath, sessionId);
		if (found.length > 0) return found[0] ?? null;
	}
	return null;
}

export function readForgeTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const dbPaths = getForgeDbPaths(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const dbPath of dbPaths) {
		if (targetFiles && !targetFiles.has(dbPath)) continue;
		sessions.push(...readForgeTranscriptsFromDb(dbPath));
	}

	return {
		harness: "forge",
		available: dbPaths.length > 0,
		sessions,
		warnings,
	};
}
