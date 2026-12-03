import { readFileSync } from "node:fs";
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
	extractGeminiUserText,
	getGeminiSessionFiles,
	resolveGeminiProjectRoot,
} from "./discovery";

function appendGeminiMessage(
	session: TranscriptSession,
	msg: Record<string, unknown>,
	index: number,
	turnState: { id: string },
): void {
	const rawType = textOrNull(msg.type) ?? "";
	const msgType =
		rawType === "message" && textOrNull(msg.role)
			? (textOrNull(msg.role) as string)
			: rawType;
	const timestamp = timestampMs(msg.timestamp);
	const msgId = textOrNull(msg.id) ?? `msg-${index}`;

	if (msgType === "user") {
		const raw = extractGeminiUserText(msg.content);
		const cleaned = raw ? cleanUserMessage("gemini", raw) : "";
		if (!cleaned) return;
		turnState.id = msgId;
		addItem(session, {
			id: msgId,
			turnId: turnState.id,
			role: "user",
			kind: "message",
			phase: "final",
			text: cleaned,
			timestamp,
		});
		return;
	}

	if (msgType === "tool_use") {
		const name = textOrNull(msg.tool_name ?? msg.name) ?? "tool";
		const callId = textOrNull(msg.tool_id ?? msg.id) ?? msgId;
		addToolCall(
			session,
			name,
			msg.parameters ?? msg.args ?? msg.input ?? {},
			callId,
			turnState.id,
			timestamp,
		);
		return;
	}

	if (msgType === "tool_result") {
		const callId = textOrNull(msg.tool_id ?? msg.id);
		const output = msg.output ?? msg.error ?? msg.result ?? "";
		addItem(session, {
			id: `${callId ?? msgId}-res`,
			turnId: turnState.id,
			role: "tool",
			kind: "tool_result",
			phase: "intermediate",
			output,
			toolCallId: callId ?? undefined,
			status: textOrNull(msg.status) === "error" ? "error" : "completed",
			timestamp,
		});
		return;
	}

	if (msgType !== "gemini" && msgType !== "assistant") {
		return;
	}

	const turnId = turnState.id;

	if (Array.isArray(msg.thoughts)) {
		for (let tIdx = 0; tIdx < msg.thoughts.length; tIdx++) {
			const thought = objectOrEmpty(msg.thoughts[tIdx]);
			const desc = textOrNull(thought.description)?.trim() ?? "";
			const subj = textOrNull(thought.subject)?.trim() ?? "";
			const text = subj && desc ? `${subj}\n${desc}` : desc || subj;
			if (!text) continue;
			addItem(session, {
				id: `${msgId}-thought-${tIdx}`,
				turnId,
				role: "assistant",
				kind: "reasoning",
				phase: "intermediate",
				text,
				timestamp,
			});
		}
	}

	const contentText = extractGeminiUserText(msg.content);
	if (contentText) {
		addItem(session, {
			id: msgId,
			turnId,
			role: "assistant",
			kind: "message",
			phase: "unknown",
			text: contentText,
			timestamp,
		});
	}

	if (Array.isArray(msg.toolCalls)) {
		for (let tcIdx = 0; tcIdx < msg.toolCalls.length; tcIdx++) {
			const tc = objectOrEmpty(msg.toolCalls[tcIdx]);
			const name = textOrNull(tc.name) ?? "tool";
			const callId = textOrNull(tc.id) ?? `${msgId}-tc-${tcIdx}`;
			addToolCall(
				session,
				name,
				tc.args ?? tc.input,
				callId,
				turnId,
				timestamp,
				textOrNull(tc.status) ?? undefined,
			);

			if (Array.isArray(tc.result)) {
				for (let rIdx = 0; rIdx < tc.result.length; rIdx++) {
					const rObj = objectOrEmpty(tc.result[rIdx]);
					const fnResp = objectOrEmpty(rObj.functionResponse);
					const resp = objectOrEmpty(fnResp.response);
					const output = resp.output ?? resp.error ?? rObj.output;
					if (output === undefined) continue;
					const resultCallId = textOrNull(fnResp.id) ?? callId;
					addItem(session, {
						id: `${callId}-res-${rIdx}`,
						turnId,
						role: "tool",
						kind: "tool_result",
						phase: "intermediate",
						output,
						toolCallId: resultCallId,
						status: resp.error ? "error" : "completed",
						timestamp,
					});
				}
			} else if (tc.result !== undefined && tc.result !== null) {
				addItem(session, {
					id: `${callId}-res-0`,
					turnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					output: tc.result,
					toolCallId: callId,
					status: textOrNull(tc.status) === "error" ? "error" : "completed",
					timestamp,
				});
			} else if (typeof tc.resultDisplay === "string" && tc.resultDisplay) {
				addItem(session, {
					id: `${callId}-res-0`,
					turnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					output: tc.resultDisplay,
					toolCallId: callId,
					status: textOrNull(tc.status) === "error" ? "error" : "completed",
					timestamp,
				});
			}
		}
	}
}

function parseGeminiTranscriptFile(
	filePath: string,
	warnings?: string[],
): TranscriptSession | null {
	try {
		const raw = readFileSync(filePath, "utf8");
		const stem = path.basename(filePath, path.extname(filePath));

		if (filePath.endsWith(".jsonl")) {
			const rows = parseJsonl(raw).map(objectOrEmpty);
			if (rows.length === 0) return null;

			let sessionId = stem;
			let cwd: string | null = resolveGeminiProjectRoot(filePath);
			let startedAt: number | null = null;
			let summaryTitle: string | null = null;
			let firstUserTitle: string | null = null;

			const records: Record<string, unknown>[] = [];
			const byId = new Map<string, number>();

			for (const row of rows) {
				const sid = textOrNull(row.session_id) ?? textOrNull(row.sessionId);
				if (sid && sessionId === stem) sessionId = sid;
				if (!cwd && (row.cwd || row.projectPath)) {
					cwd = normalizedCwd(row.cwd ?? row.projectPath);
				}
				const ts =
					timestampMs(row.timestamp) ??
					timestampMs(row.startTime) ??
					timestampMs(row.created_at);
				if (ts !== null && (startedAt === null || ts < startedAt)) {
					startedAt = ts;
				}
				const setObj = objectOrEmpty(row.$set);
				if (textOrNull(setObj.summary)) {
					summaryTitle = textOrNull(setObj.summary);
				} else if (!summaryTitle && textOrNull(row.summary)) {
					summaryTitle = textOrNull(row.summary);
				}

				const rowType = textOrNull(row.type) ?? "";
				if (
					rowType !== "user" &&
					rowType !== "gemini" &&
					rowType !== "assistant" &&
					rowType !== "message" &&
					rowType !== "tool_use" &&
					rowType !== "tool_result"
				) {
					continue;
				}
				if (
					(rowType === "user" ||
						(rowType === "message" && row.role === "user")) &&
					!firstUserTitle
				) {
					const cleaned = cleanUserMessage(
						"gemini",
						extractGeminiUserText(row.content),
					);
					if (cleaned) firstUserTitle = cleaned.slice(0, 100);
				}

				const msgId = textOrNull(row.id);
				if (msgId) {
					const idx = byId.get(msgId);
					if (idx !== undefined) {
						records[idx] = row;
						continue;
					}
					byId.set(msgId, records.length);
				}
				records.push(row);
			}

			if (records.length === 0) return null;
			const session = newSession(
				"gemini",
				sessionId,
				cwd,
				startedAt,
				summaryTitle ?? firstUserTitle ?? undefined,
			);
			const turnState = { id: "turn-0" };
			for (let i = 0; i < records.length; i++) {
				const rec = records[i];
				if (rec) appendGeminiMessage(session, rec, i, turnState);
			}
			inferFinalMessages(session);
			return session.items.length > 0 ? session : null;
		}

		const root = objectOrEmpty(JSON.parse(raw));
		const sessionId =
			textOrNull(root.sessionId) ?? textOrNull(root.session_id) ?? stem;
		const cwd =
			normalizedCwd(root.cwd ?? root.projectPath) ??
			resolveGeminiProjectRoot(filePath);
		let startedAt =
			timestampMs(root.startTime) ??
			timestampMs(root.timestamp) ??
			timestampMs(root.created_at);
		const summaryTitle = textOrNull(root.summary);
		const rawMessages = Array.isArray(root.messages)
			? root.messages.map(objectOrEmpty)
			: [];
		if (rawMessages.length === 0) return null;

		let firstUserTitle: string | null = null;
		for (const msg of rawMessages) {
			const ts = timestampMs(msg.timestamp);
			if (ts !== null && (startedAt === null || ts < startedAt)) {
				startedAt = ts;
			}
			if (!firstUserTitle && msg.type === "user") {
				const cleaned = cleanUserMessage(
					"gemini",
					extractGeminiUserText(msg.content),
				);
				if (cleaned) firstUserTitle = cleaned.slice(0, 100);
			}
		}

		const session = newSession(
			"gemini",
			sessionId,
			cwd,
			startedAt,
			summaryTitle ?? firstUserTitle ?? undefined,
		);
		const turnState = { id: "turn-0" };
		for (let i = 0; i < rawMessages.length; i++) {
			const msg = rawMessages[i];
			if (msg) appendGeminiMessage(session, msg, i, turnState);
		}
		inferFinalMessages(session);
		return session.items.length > 0 ? session : null;
	} catch (error) {
		warnings?.push(`Gemini CLI: failed to read ${filePath} (${String(error)})`);
		return null;
	}
}

export function readGeminiSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const files = getGeminiSessionFiles(paths);
	for (const filePath of files) {
		const session = parseGeminiTranscriptFile(filePath);
		if (session && session.sessionId === sessionId) {
			return session;
		}
	}
	return null;
}

export function readGeminiTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const files = getGeminiSessionFiles(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const filePath of files) {
		if (targetFiles && !targetFiles.has(filePath)) continue;
		const session = parseGeminiTranscriptFile(filePath, warnings);
		if (session) sessions.push(session);
	}

	return {
		harness: "gemini",
		available: files.length > 0,
		sessions,
		warnings,
	};
}
