import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase } from "../../platform/sqlite";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	contentBlocks,
	inferUnknownFinalMessages,
	isReasoningType,
	newSession,
	textFromContent,
} from "../../transcripts/shared";
import type {
	TranscriptReadResult,
	TranscriptSession,
	TranscriptSessionMeta,
} from "../../types";
import {
	normalizedCwd,
	objectOrEmpty,
	textOrNull,
	timestampMs,
} from "../../util";
import {
	KILO_LEGACY_CONFIG,
	readClineFamilySingleTranscriptSync,
	readClineFamilyTranscriptsSync,
} from "../shared/cline-family";
import {
	detectKiloTables,
	getKiloDbPaths,
	hasKiloLegacyData,
	type KiloSubagentMeta,
	parseKiloSubagentMeta,
	tableColumns,
} from "./discovery";

function toSessionMeta(
	sub: KiloSubagentMeta,
): TranscriptSessionMeta | undefined {
	if (!sub.isSubagent) return undefined;
	return {
		isSubagent: true,
		...(sub.parentSessionId ? { parentSessionId: sub.parentSessionId } : {}),
		...(sub.subagentRole ? { subagentRole: sub.subagentRole } : {}),
		...(sub.subagentType ? { subagentType: sub.subagentType } : {}),
	};
}

function appendKiloPart(
	session: TranscriptSession,
	part: Record<string, unknown>,
	partId: string,
	role: "user" | "assistant",
	turnId: string,
	timestamp: number | null,
): void {
	const type = textOrNull(part.type) ?? "";
	if (type === "text") {
		const rawText = textOrNull(part.text) ?? textFromContent(part.content);
		if (!rawText) return;
		if (role === "user") {
			const cleaned = cleanUserMessage("kilo", rawText);
			if (cleaned) {
				addItem(session, {
					id: partId,
					turnId,
					role: "user",
					kind: "message",
					phase: "unknown",
					text: cleaned,
					timestamp,
				});
			}
		} else {
			addItem(session, {
				id: partId,
				turnId,
				role: "assistant",
				kind: "message",
				phase: "unknown",
				text: rawText,
				timestamp,
			});
		}
		return;
	}

	if (isReasoningType(type)) {
		const thought = textOrNull(part.text) ?? textFromContent(part.thinking);
		if (thought) {
			addItem(session, {
				id: partId,
				turnId,
				role: "assistant",
				kind: "reasoning",
				phase: "intermediate",
				text: thought,
				timestamp,
			});
		}
		return;
	}

	if (type === "tool" || type === "tool-invocation" || type === "tool_use") {
		const state = objectOrEmpty(part.state);
		const name =
			textOrNull(part.tool) ??
			textOrNull(part.toolName) ??
			textOrNull(part.name) ??
			"tool";
		const callId =
			textOrNull(part.callID) ??
			textOrNull(part.toolCallId) ??
			textOrNull(part.id);
		const stateTime = objectOrEmpty(state.time);
		const startTs = timestampMs(stateTime.start) ?? timestamp;
		const endTs = timestampMs(stateTime.end) ?? startTs;
		const status = textOrNull(state.status) ?? undefined;
		addToolCall(
			session,
			name,
			state.input ?? part.args ?? part.input,
			callId,
			turnId,
			startTs,
			status,
		);
		const rawOutput =
			state.output ?? state.result ?? state.content ?? part.result;
		const outputText =
			typeof rawOutput === "string" ? rawOutput : textFromContent(rawOutput);
		if (outputText || state.error) {
			const errorText =
				typeof state.error === "string"
					? state.error
					: textFromContent(state.error);
			addItem(session, {
				id: `${partId}-result`,
				turnId,
				role: "tool",
				kind: "tool_result",
				phase: "intermediate",
				name,
				text: errorText || outputText,
				output: rawOutput ?? errorText,
				toolCallId: callId ?? undefined,
				status: errorText ? "error" : status,
				timestamp: endTs,
			});
		}
	}
}

function readKiloSqliteTranscriptsFromDb(
	dbPath: string,
	targetSessionId?: string,
): TranscriptSession[] {
	const sessions: TranscriptSession[] = [];

	try {
		const handle = openSafeReadonlyDatabase(dbPath);
		try {
			const schema = detectKiloTables(handle.db);
			if (!schema) return sessions;

			const sessionRows = (
				targetSessionId
					? handle.db
							.query(`SELECT * FROM ${schema.sessionTable} WHERE id = ?`)
							.all(targetSessionId)
					: handle.db.query(`SELECT * FROM ${schema.sessionTable}`).all()
			) as Array<Record<string, unknown>>;

			if (sessionRows.length === 0) return sessions;

			const msgCols = tableColumns(handle.db, schema.messageTable);
			const orderExpr = msgCols.has("time_created")
				? "ORDER BY time_created ASC, id ASC"
				: "ORDER BY id ASC";
			const msgRows = (
				targetSessionId
					? handle.db
							.query(
								`SELECT * FROM ${schema.messageTable} WHERE session_id = ? ${orderExpr}`,
							)
							.all(targetSessionId)
					: handle.db
							.query(`SELECT * FROM ${schema.messageTable} ${orderExpr}`)
							.all()
			) as Array<Record<string, unknown>>;

			const msgsBySession = new Map<string, Array<Record<string, unknown>>>();
			for (const row of msgRows) {
				const sid = textOrNull(row.session_id);
				if (!sid) continue;
				const list = msgsBySession.get(sid) ?? [];
				list.push(row);
				msgsBySession.set(sid, list);
			}

			const partsByMessage = new Map<string, Array<Record<string, unknown>>>();
			if (schema.partTable) {
				const partCols = tableColumns(handle.db, schema.partTable);
				const partOrder = partCols.has("time_created")
					? "ORDER BY time_created ASC, id ASC"
					: "ORDER BY id ASC";
				const partQuery =
					targetSessionId && partCols.has("session_id")
						? `SELECT * FROM ${schema.partTable} WHERE session_id = ? ${partOrder}`
						: `SELECT * FROM ${schema.partTable} ${partOrder}`;
				const partRows = (
					targetSessionId && partCols.has("session_id")
						? handle.db.query(partQuery).all(targetSessionId)
						: handle.db.query(partQuery).all()
				) as Array<Record<string, unknown>>;
				for (const pRow of partRows) {
					const mid = textOrNull(pRow.message_id);
					if (!mid) continue;
					const list = partsByMessage.get(mid) ?? [];
					list.push(pRow);
					partsByMessage.set(mid, list);
				}
			}

			for (const sRow of sessionRows) {
				const sid = textOrNull(sRow.id);
				if (!sid) continue;
				const title = textOrNull(sRow.title) ?? undefined;
				const cwd = normalizedCwd(sRow.directory ?? sRow.cwd);
				const startedAt = timestampMs(sRow.time_created);
				const sub = parseKiloSubagentMeta(sRow, title ?? null);
				const transcript = newSession(
					"kilo",
					sid,
					cwd,
					startedAt,
					title,
					toSessionMeta(sub),
				);

				const messages = msgsBySession.get(sid) ?? [];
				for (const mRow of messages) {
					const mid = textOrNull(mRow.id) ?? `${sid}-${messages.indexOf(mRow)}`;
					let data: Record<string, unknown> = {};
					if (typeof mRow.data === "string") {
						try {
							data = objectOrEmpty(JSON.parse(mRow.data));
						} catch {
							data = {};
						}
					} else {
						data = objectOrEmpty(mRow.data);
					}

					const roleRaw = textOrNull(data.role) ?? textOrNull(mRow.role);
					const role: "user" | "assistant" =
						roleRaw === "user" ? "user" : "assistant";
					const timeObj = objectOrEmpty(data.time);
					const ts =
						timestampMs(timeObj.created) ??
						timestampMs(timeObj.completed) ??
						timestampMs(mRow.time_created) ??
						startedAt;

					const partRows = partsByMessage.get(mid) ?? [];
					if (partRows.length > 0) {
						for (let idx = 0; idx < partRows.length; idx++) {
							const pRow = partRows[idx];
							if (!pRow) continue;
							let pData: Record<string, unknown> = {};
							if (typeof pRow.data === "string") {
								try {
									pData = objectOrEmpty(JSON.parse(pRow.data));
								} catch {
									pData = {};
								}
							} else {
								pData = objectOrEmpty(pRow.data);
							}
							const pid = textOrNull(pRow.id) ?? `${mid}-p${idx}`;
							appendKiloPart(transcript, pData, pid, role, mid, ts);
						}
					} else {
						const blocks = contentBlocks(
							data.content ?? data.parts ?? data.text,
						);
						if (blocks.length > 0) {
							for (let idx = 0; idx < blocks.length; idx++) {
								const block = blocks[idx];
								if (!block) continue;
								appendKiloPart(
									transcript,
									block,
									`${mid}-b${idx}`,
									role,
									mid,
									ts,
								);
							}
						} else {
							const fallbackText = textFromContent(data.content ?? data.text);
							if (fallbackText) {
								if (role === "user") {
									const cleaned = cleanUserMessage("kilo", fallbackText);
									if (cleaned) {
										addItem(transcript, {
											id: mid,
											turnId: mid,
											role: "user",
											kind: "message",
											phase: "unknown",
											text: cleaned,
											timestamp: ts,
										});
									}
								} else {
									addItem(transcript, {
										id: mid,
										turnId: mid,
										role: "assistant",
										kind: "message",
										phase: "unknown",
										text: fallbackText,
										timestamp: ts,
									});
								}
							}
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
		// skip malformed sqlite
	}

	return sessions;
}

export function readKiloSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	for (const dbPath of getKiloDbPaths(paths)) {
		const found = readKiloSqliteTranscriptsFromDb(dbPath, sessionId);
		if (found.length > 0) return found[0] ?? null;
	}
	return readClineFamilySingleTranscriptSync(
		KILO_LEGACY_CONFIG,
		paths,
		sessionId,
	);
}

export function readKiloTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const dbPaths = getKiloDbPaths(paths);
	const available = dbPaths.length > 0 || hasKiloLegacyData(paths);
	const sessionsById = new Map<string, TranscriptSession>();
	const warnings: string[] = [];

	for (const dbPath of dbPaths) {
		if (targetFiles && !targetFiles.has(dbPath)) continue;
		const parsed = readKiloSqliteTranscriptsFromDb(dbPath);
		for (const session of parsed) {
			sessionsById.set(session.sessionId, session);
		}
	}

	const legacyResult = readClineFamilyTranscriptsSync(
		KILO_LEGACY_CONFIG,
		paths,
		targetFiles,
	);
	for (const session of legacyResult.sessions) {
		if (!sessionsById.has(session.sessionId)) {
			sessionsById.set(session.sessionId, session);
		}
	}
	warnings.push(...legacyResult.warnings);

	return {
		harness: "kilo",
		available,
		sessions: Array.from(sessionsById.values()),
		warnings,
	};
}
