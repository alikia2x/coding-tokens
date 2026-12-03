import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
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
	getKimiRoots,
	getKimiSessionFiles,
	type KimiPathInfo,
	readKimiCwdIndex,
	readKimiSessionTitle,
} from "./discovery";

function kimiTimestampMs(row: Record<string, unknown>): number | null {
	if (typeof row.timestamp === "number" && Number.isFinite(row.timestamp)) {
		return row.timestamp > 0 ? Math.round(row.timestamp * 1000) : null;
	}
	if (typeof row.time === "number" && Number.isFinite(row.time)) {
		return row.time > 0 ? Math.round(row.time) : null;
	}
	if (typeof row.created_at === "number" && Number.isFinite(row.created_at)) {
		return row.created_at > 0 ? Math.round(row.created_at) : null;
	}
	return timestampMs(row.timestamp ?? row.time ?? row.created_at);
}

function extractUserInputText(input: unknown): string {
	if (typeof input === "string") return input.trim();
	if (!Array.isArray(input)) return "";
	const out: string[] = [];
	for (const raw of input) {
		const block = objectOrEmpty(raw);
		if (block.type === "text" && typeof block.text === "string") {
			out.push(block.text);
		}
	}
	return out.join("\n").trim();
}

function extractKimiOutput(output: unknown): unknown {
	if (typeof output === "string") return output;
	if (Array.isArray(output)) {
		const texts: string[] = [];
		for (const item of output) {
			const rec = objectOrEmpty(item);
			if (typeof rec.text === "string" && rec.text) {
				texts.push(rec.text);
			}
		}
		if (texts.length > 0) return texts.join("\n");
	}
	return output;
}

function parseKimiContextRows(
	session: TranscriptSession,
	rows: Record<string, unknown>[],
): void {
	let turnId = "turn-0";
	for (let i = 0; i < rows.length; i++) {
		const row = rows[i];
		if (!row) continue;
		const role = textOrNull(row.role) ?? "";
		const ts = kimiTimestampMs(row);
		if (role.startsWith("_")) continue;

		if (role === "user") {
			turnId = textOrNull(row.id) ?? `turn-${i}`;
			const text =
				typeof row.content === "string"
					? row.content.trim()
					: extractUserInputText(row.content);
			const cleaned = cleanUserMessage("kimi", text);
			if (cleaned) {
				addItem(session, {
					id: textOrNull(row.id) ?? `user-${i}`,
					turnId,
					role: "user",
					kind: "message",
					phase: "final",
					text: cleaned,
					timestamp: ts,
				});
			}
			continue;
		}

		if (role === "assistant") {
			const content = row.content;
			if (typeof content === "string" && content.trim()) {
				addItem(session, {
					id: textOrNull(row.id) ?? `asst-${i}`,
					turnId,
					role: "assistant",
					kind: "message",
					phase: "unknown",
					text: content.trim(),
					timestamp: ts,
				});
			} else if (Array.isArray(content)) {
				for (let bIdx = 0; bIdx < content.length; bIdx++) {
					const block = objectOrEmpty(content[bIdx]);
					if (block.type === "think" && typeof block.think === "string") {
						if (block.think.trim()) {
							addItem(session, {
								id: `think-${i}-${bIdx}`,
								turnId,
								role: "assistant",
								kind: "reasoning",
								phase: "intermediate",
								text: block.think.trim(),
								timestamp: ts,
							});
						}
					} else if (block.type === "text" && typeof block.text === "string") {
						if (block.text.trim()) {
							addItem(session, {
								id: `asst-${i}-${bIdx}`,
								turnId,
								role: "assistant",
								kind: "message",
								phase: "unknown",
								text: block.text.trim(),
								timestamp: ts,
							});
						}
					}
				}
			}
			if (Array.isArray(row.tool_calls)) {
				for (let tcIdx = 0; tcIdx < row.tool_calls.length; tcIdx++) {
					const tc = objectOrEmpty(row.tool_calls[tcIdx]);
					const fn = objectOrEmpty(tc.function);
					const name = textOrNull(fn.name) ?? textOrNull(tc.name) ?? "tool";
					let args: unknown = fn.arguments ?? tc.arguments ?? tc.input;
					if (typeof args === "string") {
						try {
							args = JSON.parse(args);
						} catch {
							// keep raw string
						}
					}
					addToolCall(
						session,
						name,
						args,
						textOrNull(tc.id) ?? `tc-${i}-${tcIdx}`,
						turnId,
						ts,
					);
				}
			}
			continue;
		}

		if (role === "tool") {
			const callId = textOrNull(row.tool_call_id) ?? textOrNull(row.id);
			addItem(session, {
				id: `res-${i}`,
				turnId,
				role: "tool",
				kind: "tool_result",
				phase: "intermediate",
				output: extractKimiOutput(row.content),
				toolCallId: callId ?? undefined,
				status: "completed",
				timestamp: ts,
			});
		}
	}
}

function parseKimiTranscriptFile(
	info: KimiPathInfo,
	cwdIndex: Map<string, string>,
	warnings?: string[],
): TranscriptSession | null {
	try {
		const rows = parseJsonl(readFileSync(info.filePath, "utf8")).map(
			objectOrEmpty,
		);
		const rawParentSid = info.parentSessionId ?? info.sessionId;
		let cwd: string | null =
			cwdIndex.get(`slug:${info.groupOrSlug}`) ??
			cwdIndex.get(`sid:${rawParentSid}`) ??
			cwdIndex.get(info.groupOrSlug) ??
			null;
		let startedAt: number | null = null;
		let firstUserTitle: string | null = null;

		for (const row of rows) {
			const ts = kimiTimestampMs(row);
			if (ts !== null && (startedAt === null || ts < startedAt)) {
				startedAt = ts;
			}
			if (row.type === "config.update" && row.cwd) {
				cwd = normalizedCwd(row.cwd) ?? cwd;
			}
			if (!firstUserTitle) {
				if (row.type === "turn.prompt" || row.type === "turn.steer") {
					const text = extractUserInputText(row.input);
					if (text) firstUserTitle = text.slice(0, 100);
				} else if (row.type === "user" && typeof row.content === "string") {
					firstUserTitle = row.content.trim().slice(0, 100) || null;
				} else {
					const msg = objectOrEmpty(row.message);
					if (msg.type === "TurnBegin") {
						const payload = objectOrEmpty(msg.payload);
						const text = extractUserInputText(payload.user_input);
						if (text) firstUserTitle = text.slice(0, 100);
					}
				}
			}
		}

		const title = readKimiSessionTitle(info.filePath) ?? firstUserTitle;
		const session = newSession(
			"kimi",
			info.sessionId,
			cwd,
			startedAt,
			title ?? undefined,
			info.isSubagent
				? {
						isSubagent: true,
						...(info.parentSessionId
							? { parentSessionId: info.parentSessionId }
							: {}),
						...(info.subagentRole ? { subagentRole: info.subagentRole } : {}),
						subagentType: info.subagentType ?? "subagent",
					}
				: undefined,
		);

		if (info.hasContextFallback) {
			parseKimiContextRows(session, rows);
			inferFinalMessages(session);
			return session.items.length > 0 ? session : null;
		}

		let currentTurnId = "turn-0";
		let textBuffer: string[] = [];
		let textTs: number | null = null;

		const flushTextBuffer = () => {
			const joined = textBuffer.join("\n").trim();
			textBuffer = [];
			if (!joined) return;
			addItem(session, {
				id: `asst-${session.items.length}`,
				turnId: currentTurnId,
				role: "assistant",
				kind: "message",
				phase: "unknown",
				text: joined,
				timestamp: textTs,
			});
			textTs = null;
		};

		for (let i = 0; i < rows.length; i++) {
			const row = rows[i];
			if (!row) continue;

			if (
				info.layout === "kimi-code" &&
				row.agentId &&
				info.agentId &&
				row.agentId !== info.agentId
			) {
				continue;
			}

			const ts = kimiTimestampMs(row);
			const recordType = textOrNull(row.type) ?? "";
			const nestedMsg = objectOrEmpty(row.message);
			const msgType = textOrNull(nestedMsg.type) ?? "";
			const payload = objectOrEmpty(nestedMsg.payload);

			if (recordType === "metadata" || recordType === "config.update") {
				continue;
			}

			// Kimi Code top-level events
			if (!msgType && recordType) {
				if (recordType === "turn.prompt" || recordType === "turn.steer") {
					flushTextBuffer();
					currentTurnId = `turn-${i}`;
					const text = cleanUserMessage(
						"kimi",
						extractUserInputText(row.input),
					);
					if (text) {
						addItem(session, {
							id: `user-${i}`,
							turnId: currentTurnId,
							role: "user",
							kind: "message",
							phase: "final",
							text,
							timestamp: ts,
						});
					}
					continue;
				}

				if (recordType === "context.append_loop_event") {
					const event = objectOrEmpty(row.event);
					const evType = textOrNull(event.type);
					if (evType === "content.part") {
						const part = objectOrEmpty(event.part);
						const pType = textOrNull(part.type);
						if (
							pType === "text" &&
							typeof part.text === "string" &&
							part.text
						) {
							if (textTs === null) textTs = ts;
							textBuffer.push(part.text);
						} else if (pType === "think") {
							const think =
								textOrNull(part.think) ?? textOrNull(part.text) ?? "";
							if (think.trim()) {
								flushTextBuffer();
								addItem(session, {
									id: `think-${i}`,
									turnId: currentTurnId,
									role: "assistant",
									kind: "reasoning",
									phase: "intermediate",
									text: think.trim(),
									timestamp: ts,
								});
							}
						}
					} else if (evType === "tool.call") {
						flushTextBuffer();
						const name = textOrNull(event.name) ?? "tool";
						const callId = textOrNull(event.toolCallId) ?? `tc-${i}`;
						let args = event.args;
						if (typeof args === "string") {
							try {
								args = JSON.parse(args);
							} catch {
								// keep string
							}
						}
						addToolCall(session, name, args, callId, currentTurnId, ts);
					} else if (evType === "tool.result") {
						flushTextBuffer();
						const callId = textOrNull(event.toolCallId);
						const resObj = objectOrEmpty(event.result);
						const isError = resObj.isError === true;
						const output =
							extractKimiOutput(resObj.output) ??
							textOrNull(resObj.message) ??
							(isError ? "[error]" : "");
						addItem(session, {
							id: `res-${i}`,
							turnId: currentTurnId,
							role: "tool",
							kind: "tool_result",
							phase: "intermediate",
							output,
							toolCallId: callId ?? undefined,
							status: isError ? "error" : "completed",
							timestamp: ts,
						});
					} else if (evType === "step.end") {
						flushTextBuffer();
					}
				}
				continue;
			}

			// Legacy Kimi CLI wire events
			if (msgType === "TurnBegin") {
				flushTextBuffer();
				currentTurnId = `turn-${i}`;
				const text = cleanUserMessage(
					"kimi",
					extractUserInputText(payload.user_input),
				);
				if (text) {
					addItem(session, {
						id: `user-${i}`,
						turnId: currentTurnId,
						role: "user",
						kind: "message",
						phase: "final",
						text,
						timestamp: ts,
					});
				}
			} else if (msgType === "ContentPart") {
				const pType = textOrNull(payload.type);
				if (
					pType === "text" &&
					typeof payload.text === "string" &&
					payload.text
				) {
					if (textTs === null) textTs = ts;
					textBuffer.push(payload.text);
				} else if (pType === "think" && typeof payload.think === "string") {
					if (payload.think.trim()) {
						flushTextBuffer();
						addItem(session, {
							id: `think-${i}`,
							turnId: currentTurnId,
							role: "assistant",
							kind: "reasoning",
							phase: "intermediate",
							text: payload.think.trim(),
							timestamp: ts,
						});
					}
				}
			} else if (msgType === "ToolCall") {
				flushTextBuffer();
				const fn = objectOrEmpty(payload.function);
				const name = textOrNull(fn.name) ?? "tool";
				const callId = textOrNull(payload.id) ?? `tc-${i}`;
				let args: unknown = fn.arguments;
				if (typeof args === "string") {
					try {
						args = JSON.parse(args);
					} catch {
						// keep raw string
					}
				}
				addToolCall(session, name, args, callId, currentTurnId, ts);
			} else if (msgType === "ToolResult") {
				flushTextBuffer();
				const callId = textOrNull(payload.tool_call_id);
				const ret = objectOrEmpty(payload.return_value);
				const isError = ret.is_error === true;
				const output =
					extractKimiOutput(ret.output) ?? (isError ? "[error]" : "");
				addItem(session, {
					id: `res-${i}`,
					turnId: currentTurnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					output,
					toolCallId: callId ?? undefined,
					status: isError ? "error" : "completed",
					timestamp: ts,
				});
			} else if (msgType === "TurnEnd") {
				flushTextBuffer();
			}
		}

		flushTextBuffer();

		// Fallback to context.jsonl if wire.jsonl yielded no transcript items
		if (session.items.length === 0) {
			const ctxPath = path.join(path.dirname(info.filePath), "context.jsonl");
			if (existsSync(ctxPath)) {
				const ctxRows = parseJsonl(readFileSync(ctxPath, "utf8")).map(
					objectOrEmpty,
				);
				parseKimiContextRows(session, ctxRows);
			}
		}

		inferFinalMessages(session);
		return session.items.length > 0 ? session : null;
	} catch (error) {
		warnings?.push(
			`Kimi CLI: failed to read ${info.filePath} (${String(error)})`,
		);
		return null;
	}
}

export function readKimiSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const roots = getKimiRoots(paths);
	const files = getKimiSessionFiles(paths);
	const cwdIndex = readKimiCwdIndex(roots);
	for (const info of files) {
		if (info.sessionId !== sessionId) continue;
		return parseKimiTranscriptFile(info, cwdIndex);
	}
	return null;
}

export function readKimiTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const roots = getKimiRoots(paths);
	const files = getKimiSessionFiles(paths);
	const cwdIndex = readKimiCwdIndex(roots);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const info of files) {
		if (targetFiles && !targetFiles.has(info.filePath)) continue;
		const session = parseKimiTranscriptFile(info, cwdIndex, warnings);
		if (session) sessions.push(session);
	}

	return {
		harness: "kimi",
		available: files.length > 0,
		sessions,
		warnings,
	};
}
