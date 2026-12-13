import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import type { SqliteDatabase as Database } from "../../platform/sqlite-driver";
import {
	formatSegmentsMarkdown,
	normalizeMessageSegments,
} from "../../transcripts/quotes";
import {
	addItem,
	addToolCall,
	cleanUserMessageWithQuotes,
	contentBlocks,
	inferFinalMessages,
	inferUnknownFinalMessages,
	isReasoningType,
	newSession,
	textFromContent,
	typeOf,
} from "../../transcripts/shared";
import type {
	MessageQuoteKind,
	MessageSegment,
	TranscriptItem,
	TranscriptReadResult,
	TranscriptRole,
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
	getOpenCodeDbPaths,
	type OpenCodeSubagentMeta,
	parseOpenCodeSubagentMeta,
	tableColumns,
} from "./discovery";

function transcriptMetaFromSubagent(
	meta: OpenCodeSubagentMeta,
): TranscriptSessionMeta | undefined {
	if (!meta.isSubagent) return undefined;
	return {
		isSubagent: true,
		...(meta.parentSessionId ? { parentSessionId: meta.parentSessionId } : {}),
		...(meta.subagentRole ? { subagentRole: meta.subagentRole } : {}),
		...(meta.subagentType ? { subagentType: meta.subagentType } : {}),
	};
}

function finishPhase(finish: string | null): TranscriptItem["phase"] {
	if (finish === "stop") return "final";
	if (finish === "tool-calls") return "intermediate";
	return "unknown";
}

function openCodeErrorText(error: unknown): string {
	if (typeof error === "string") return error;
	const obj = objectOrEmpty(error);
	return textOrNull(obj.message) ?? textFromContent(error);
}

function openCodeToolPart(
	session: TranscriptSession,
	part: Record<string, unknown>,
	turnId: string,
	timestamp: number | null,
): void {
	const state = objectOrEmpty(part.state);
	const name = textOrNull(part.tool) ?? textOrNull(part.name) ?? "tool";
	const callId = textOrNull(part.callID) ?? textOrNull(part.id);
	const stateMeta = objectOrEmpty(state.metadata);
	const exitCode =
		typeof stateMeta.exit === "number" && Number.isFinite(stateMeta.exit)
			? stateMeta.exit
			: undefined;
	const timedOut = stateMeta.timeout === true || stateMeta.status === "timeout";
	const interrupted =
		stateMeta.interrupted === true || stateMeta.status === "killed";
	const rawStatus = textOrNull(state.status) ?? undefined;
	let status = rawStatus;
	if (rawStatus === "completed" && exitCode !== undefined && exitCode !== 0) {
		status = "error";
	} else if (rawStatus === "completed" && timedOut) {
		status = "error";
	} else if (rawStatus === "completed" && interrupted) {
		status = "cancelled";
	}

	const stateTime = objectOrEmpty(state.time);
	const startTs = timestampMs(stateTime.start) ?? timestamp;
	const endTs = timestampMs(stateTime.end) ?? startTs;

	addToolCall(session, name, state.input, callId, turnId, startTs, status);

	const rawContent = state.output ?? state.content;
	if (rawContent !== undefined || state.error !== undefined) {
		const rawOutput = rawContent ?? state.error;
		const text =
			state.error !== undefined && rawContent === undefined
				? openCodeErrorText(state.error)
				: typeof rawOutput === "string"
					? rawOutput
					: textFromContent(rawOutput);
		const needsMetadata =
			(exitCode !== undefined && exitCode !== 0) || timedOut || interrupted;
		const output = needsMetadata
			? { output: text || rawOutput, metadata: stateMeta }
			: rawOutput;
		addItem(session, {
			id: `tool-result-${callId ?? session.items.length}`,
			turnId,
			role: "tool",
			kind: "tool_result",
			phase: "intermediate",
			name,
			text,
			output,
			toolCallId: callId ?? undefined,
			status,
			timestamp: endTs,
		});
	}
}

function extractOpenCodeReasoningText(
	part: Record<string, unknown>,
): string | null {
	const raw =
		textOrNull(part.text) ??
		textOrNull(part.thinking) ??
		textOrNull(part.reasoning);
	const trimmed = raw?.trim();
	return trimmed ? trimmed : null;
}

function emitOpenCodeReasoningPart(
	session: TranscriptSession,
	part: Record<string, unknown>,
	fallbackId: string,
	turnId: string,
	fallbackTimestamp: number | null,
): void {
	const reasoningText = extractOpenCodeReasoningText(part);
	if (!reasoningText) return;
	const partTime = objectOrEmpty(part.time);
	const partTs =
		timestampMs(partTime.start) ??
		timestampMs(partTime.created) ??
		fallbackTimestamp;
	addItem(session, {
		id: textOrNull(part.id) ?? fallbackId,
		turnId,
		role: "assistant",
		kind: "reasoning",
		phase: "intermediate",
		text: reasoningText,
		timestamp: partTs,
	});
}

function parsePartRows(
	rows: readonly { data: string }[],
): Record<string, unknown>[] {
	return rows.map((part) => {
		try {
			return objectOrEmpty(JSON.parse(part.data));
		} catch {
			return {};
		}
	});
}

function fileMatchesOpenCodeComment(
	part: Record<string, unknown>,
	commentKeys: ReadonlySet<string>,
): boolean {
	if (commentKeys.size === 0) return false;
	const rawUrl = textOrNull(part.url);
	if (!rawUrl) return false;
	try {
		const parsed = new URL(rawUrl);
		const decodedPath = decodeURIComponent(parsed.pathname);
		const start = parsed.searchParams.get("start") ?? "";
		const end = parsed.searchParams.get("end") ?? start;
		for (const key of commentKeys) {
			const sep1 = key.lastIndexOf(":");
			const sep2 = sep1 > 0 ? key.lastIndexOf(":", sep1 - 1) : -1;
			if (sep2 < 0) continue;
			const cPath = key.slice(0, sep2);
			const cStart = key.slice(sep2 + 1, sep1);
			const cEnd = key.slice(sep1 + 1);
			if (
				cPath &&
				(decodedPath === cPath || decodedPath.endsWith(`/${cPath}`)) &&
				start === cStart &&
				end === cEnd
			) {
				return true;
			}
		}
	} catch {
		return false;
	}
	return false;
}

function extractOpenCodeUserMessage(
	parts: readonly Record<string, unknown>[],
	inlineText: string,
): { text: string; segments?: MessageSegment[] } {
	const quoteSegments: MessageSegment[] = [];
	const textParts: string[] = [];
	const fileAttachments: string[] = [];
	const commentKeys = new Set<string>();

	for (const part of parts) {
		const partType = typeOf(part);
		if (isReasoningType(partType)) continue;
		if (partType === "file") continue;

		const metadata = objectOrEmpty(part.metadata);
		const oc = objectOrEmpty(metadata.opencodeComment);
		if (Object.keys(oc).length > 0 && (oc.path || oc.comment || oc.preview)) {
			const filePath = textOrNull(oc.path)?.trim();
			const sel = objectOrEmpty(oc.selection);
			const startLine =
				typeof sel.startLine === "number" &&
				Number.isFinite(sel.startLine) &&
				sel.startLine > 0
					? sel.startLine
					: undefined;
			const endLine =
				typeof sel.endLine === "number" &&
				Number.isFinite(sel.endLine) &&
				sel.endLine > 0
					? sel.endLine
					: startLine;
			const preview = textOrNull(oc.preview)?.replace(/^\r?\n+|\r?\n+$/gu, "");
			const comment = textOrNull(oc.comment)?.trim();
			const origin = textOrNull(oc.origin);
			const kind: MessageQuoteKind = origin === "review" ? "review" : "file";
			if (filePath || preview || comment) {
				quoteSegments.push({
					type: "quote",
					quote: {
						kind,
						...(filePath ? { filePath } : {}),
						...(startLine !== undefined ? { startLine } : {}),
						...(endLine !== undefined ? { endLine } : {}),
						...(preview ? { text: preview } : {}),
						...(comment ? { comment } : {}),
					},
				});
				if (filePath) {
					commentKeys.add(
						`${filePath}:${startLine ?? ""}:${endLine ?? startLine ?? ""}`,
					);
				}
			}
			continue;
		}

		if (part.synthetic === true) continue;
		const text = textOrNull(part.text);
		if (text) textParts.push(text);
	}

	for (const part of parts) {
		if (typeOf(part) !== "file") continue;
		if (fileMatchesOpenCodeComment(part, commentKeys)) continue;
		const name = textOrNull(part.filename) ?? textOrNull(part.name);
		fileAttachments.push(name ? `[File: ${name}]` : "[File attached]");
	}

	if (textParts.length === 0 && inlineText) {
		textParts.push(inlineText);
	}

	const combinedText = [...textParts, ...fileAttachments]
		.filter(Boolean)
		.join("\n");
	const cleaned = combinedText
		? cleanUserMessageWithQuotes("opencode", combinedText)
		: { text: "" };
	const bodySegments: MessageSegment[] = cleaned.segments?.length
		? cleaned.segments
		: cleaned.text
			? [{ type: "text", text: cleaned.text }]
			: [];

	const allSegments = normalizeMessageSegments([
		...quoteSegments,
		...bodySegments,
	]);
	const hasQuote = allSegments.some((segment) => segment.type === "quote");
	return {
		text: formatSegmentsMarkdown(allSegments),
		...(hasQuote ? { segments: allSegments } : {}),
	};
}

function addOpenCodeContent(
	session: TranscriptSession,
	id: string,
	content: unknown,
	role: TranscriptRole,
	turnId: string,
	timestamp: number | null,
	phase: TranscriptItem["phase"],
	extraParts: Record<string, unknown>[] = [],
): void {
	const blocks = contentBlocks(content);
	const allParts = [...blocks, ...extraParts];
	if (role === "assistant") {
		for (const [partIdx, block] of allParts.entries()) {
			if (!isReasoningType(typeOf(block))) continue;
			emitOpenCodeReasoningPart(
				session,
				block,
				`${id}-reasoning-${partIdx}`,
				turnId,
				timestamp,
			);
		}
	}
	const inlineText = textFromContent(content);
	const extraText = extraParts
		.filter((part) => typeOf(part) === "text")
		.map((part) => textOrNull(part.text) ?? "")
		.filter(Boolean)
		.join("\n");
	const text = [inlineText, extraText].filter(Boolean).join("\n");
	if (text)
		addItem(session, {
			id,
			usageId: role === "assistant" ? id : undefined,
			turnId,
			role,
			kind: role === "system" || role === "developer" ? "other" : "message",
			phase,
			text,
			timestamp,
		});
	for (const block of allParts) {
		if (typeOf(block) === "tool")
			openCodeToolPart(session, block, turnId, timestamp);
	}
}

function readOpenCodeV2(
	db: Database,
	sessions: TranscriptSession[],
	hasPartTable: boolean,
	hasSessionPartTable: boolean,
	targetSessionId?: string,
): Set<string> {
	const map = new Map(sessions.map((session) => [session.sessionId, session]));
	const currentTurnBySession = new Map<string, number>();
	const extraPartsByMessage = new Map<
		string,
		{ data: string; time_created: number }[]
	>();
	let partRows: { message_id: string; data: string; time_created: number }[] =
		[];
	if (hasPartTable) {
		const partCols = tableColumns(db, "part");
		if (targetSessionId) {
			partRows = partCols.has("session_id")
				? db
						.query<
							{ message_id: string; data: string; time_created: number },
							[string]
						>(
							"SELECT message_id, data, time_created FROM part WHERE session_id = ? ORDER BY time_created, id",
						)
						.all(targetSessionId)
				: db
						.query<
							{ message_id: string; data: string; time_created: number },
							[string]
						>(
							"SELECT p.message_id, p.data, p.time_created FROM part AS p " +
								"JOIN session_message AS sm ON sm.id = p.message_id " +
								"WHERE sm.session_id = ? ORDER BY p.time_created, p.id",
						)
						.all(targetSessionId);
		} else {
			partRows = db
				.query<{ message_id: string; data: string; time_created: number }, []>(
					"SELECT message_id, data, time_created FROM part ORDER BY time_created, id",
				)
				.all();
		}
	}
	for (const part of partRows) {
		const parts = extraPartsByMessage.get(part.message_id) ?? [];
		parts.push(part);
		extraPartsByMessage.set(part.message_id, parts);
	}
	const sessionPartsByMessage = new Map<string, Record<string, unknown>[]>();
	if (hasSessionPartTable) {
		const sessionPartCols = tableColumns(db, "session_part");
		const spRows = targetSessionId
			? sessionPartCols.has("session_id")
				? db
						.query<{ message_id: string; data: string }, [string]>(
							"SELECT message_id, data FROM session_part WHERE session_id = ? ORDER BY ordinal, time_created",
						)
						.all(targetSessionId)
				: db
						.query<{ message_id: string; data: string }, [string]>(
							"SELECT sp.message_id, sp.data FROM session_part AS sp " +
								"JOIN session_message AS sm ON sm.id = sp.message_id " +
								"WHERE sm.session_id = ? ORDER BY sp.ordinal, sp.time_created",
						)
						.all(targetSessionId)
			: db
					.query<{ message_id: string; data: string }, []>(
						"SELECT message_id, data FROM session_part ORDER BY ordinal, time_created",
					)
					.all();
		for (const row of spRows) {
			try {
				const parsed = objectOrEmpty(JSON.parse(row.data));
				const list = sessionPartsByMessage.get(row.message_id) ?? [];
				list.push(parsed);
				sessionPartsByMessage.set(row.message_id, list);
			} catch {
				// Ignore malformed part row.
			}
		}
	}
	const v2Cols = tableColumns(db, "session_v2");
	const smCols = tableColumns(db, "session_message");
	const selectCols = [
		"sm.id",
		"sm.type",
		"sm.data",
		"sm.session_id",
		"sm.time_created",
		v2Cols.has("directory") ? "s.directory" : "NULL AS directory",
		v2Cols.has("title") ? "s.title" : "NULL AS title",
		v2Cols.has("time_created")
			? "s.time_created AS started_at"
			: "NULL AS started_at",
		v2Cols.has("parent_id") ? "s.parent_id" : "NULL AS parent_id",
		v2Cols.has("fork_session_id")
			? "s.fork_session_id"
			: "NULL AS fork_session_id",
		v2Cols.has("agent") ? "s.agent" : "NULL AS agent",
	].join(", ");
	const orderBy = smCols.has("seq")
		? "ORDER BY sm.session_id, sm.seq"
		: "ORDER BY sm.session_id, sm.time_created";
	type V2Row = {
		id: string;
		type: string;
		data: string;
		session_id: string;
		time_created: number;
		directory: string | null;
		title: string | null;
		started_at: number | null;
		parent_id: string | null;
		fork_session_id: string | null;
		agent: string | null;
	};
	const baseV2Query =
		`SELECT ${selectCols} FROM session_message AS sm ` +
		"JOIN session_v2 AS s ON s.id = sm.session_id";
	const rows = targetSessionId
		? db
				.query<V2Row, [string]>(
					`${baseV2Query} WHERE sm.session_id = ? ${orderBy}`,
				)
				.all(targetSessionId)
		: db.query<V2Row, []>(`${baseV2Query} ${orderBy}`).all();
	for (const row of rows) {
		let session = map.get(row.session_id);
		if (!session) {
			const subagentMeta = parseOpenCodeSubagentMeta({
				id: row.session_id,
				parent_id: row.parent_id,
				fork_session_id: row.fork_session_id,
				agent: row.agent,
				title: row.title,
			});
			session = newSession(
				"opencode",
				row.session_id,
				normalizedCwd(row.directory),
				timestampMs(row.started_at),
				textOrNull(row.title) ?? undefined,
				transcriptMetaFromSubagent(subagentMeta),
			);
			map.set(row.session_id, session);
			sessions.push(session);
		}
		let data: Record<string, unknown>;
		try {
			data = objectOrEmpty(JSON.parse(row.data));
		} catch {
			continue;
		}
		if (session.isSubagent && !session.subagentRole) {
			const msgAgent = textOrNull(data.agent)?.trim();
			if (msgAgent) session.subagentRole = msgAgent;
		}
		const dataTime = objectOrEmpty(data.time);
		const timestamp = timestampMs(dataTime.created) ?? row.time_created;
		const assistantTimestamp = timestampMs(dataTime.completed) ?? timestamp;
		let turn = currentTurnBySession.get(row.session_id) ?? 0;
		if (row.type === "user") {
			const partList =
				(sessionPartsByMessage.get(row.id) ?? []).length > 0
					? (sessionPartsByMessage.get(row.id) ?? [])
					: parsePartRows(extraPartsByMessage.get(row.id) ?? []);
			const inlineText = textOrNull(data.text) ?? textFromContent(data.content);
			const userMsg = extractOpenCodeUserMessage(partList, inlineText);
			if (userMsg.text) {
				turn += 1;
				currentTurnBySession.set(row.session_id, turn);
				addItem(session, {
					id: row.id,
					turnId: String(turn),
					role: "user",
					kind: "message",
					phase: "unknown",
					text: userMsg.text,
					...(userMsg.segments ? { segments: userMsg.segments } : {}),
					timestamp,
				});
			}
			continue;
		}
		const turnId = String(turn);
		if (row.type === "assistant") {
			const finish = textOrNull(data.finish);
			const inlineBlocks = contentBlocks(data.content);
			const sessionParts = sessionPartsByMessage.get(row.id) ?? [];
			const partTableParts = (extraPartsByMessage.get(row.id) ?? []).map(
				(extra) => {
					try {
						return objectOrEmpty(JSON.parse(extra.data));
					} catch {
						return {};
					}
				},
			);
			const extraParts =
				inlineBlocks.length === 0
					? sessionParts.length > 0
						? sessionParts
						: partTableParts
					: [];
			addOpenCodeContent(
				session,
				row.id,
				data.content,
				"assistant",
				turnId,
				assistantTimestamp,
				finishPhase(finish),
				extraParts,
			);
			for (const part of extraParts) {
				const partType = typeOf(part);
				if (partType !== "patch" && partType !== "file" && partType !== "agent")
					continue;
				const partTime = objectOrEmpty(part.time);
				addItem(session, {
					id: `${row.id}-${partType}-${session.items.length}`,
					turnId,
					role: "other",
					kind: "other",
					phase: "unknown",
					text: `${partType}\n${JSON.stringify(part, null, 2)}`,
					timestamp: timestampMs(partTime.created) ?? assistantTimestamp,
				});
			}
			continue;
		}
		if (row.type === "system" || row.type === "synthetic") {
			const text = textOrNull(data.text);
			if (text)
				addItem(session, {
					id: row.id,
					turnId,
					role: row.type === "system" ? "system" : "other",
					kind: "other",
					phase: "unknown",
					text,
					timestamp,
				});
		}
		for (const extra of extraPartsByMessage.get(row.id) ?? []) {
			let part: Record<string, unknown>;
			try {
				part = objectOrEmpty(JSON.parse(extra.data));
			} catch {
				continue;
			}
			const partType = typeOf(part);
			if (partType !== "patch" && partType !== "file" && partType !== "agent")
				continue;
			addItem(session, {
				id: `${row.id}-${partType}-${session.items.length}`,
				turnId,
				role: "other",
				kind: "other",
				phase: "unknown",
				text: `${partType}\n${JSON.stringify(part, null, 2)}`,
				timestamp: extra.time_created,
			});
		}
	}
	inferUnknownFinalMessages(sessions);
	return new Set(map.keys());
}

function readOpenCodeLegacy(
	db: Database,
	sessions: TranscriptSession[],
	knownSessions: Set<string>,
	hasPartTable: boolean,
	targetSessionId?: string,
): void {
	if (targetSessionId && knownSessions.has(targetSessionId)) return;
	const legacyCols = tableColumns(db, "session");
	const selectCols = [
		"m.id",
		"m.data",
		"m.session_id",
		"m.time_created",
		legacyCols.has("directory") ? "s.directory" : "NULL AS directory",
		legacyCols.has("title") ? "s.title" : "NULL AS title",
		legacyCols.has("time_created")
			? "s.time_created AS started_at"
			: "NULL AS started_at",
		legacyCols.has("parent_id") ? "s.parent_id" : "NULL AS parent_id",
		legacyCols.has("fork_session_id")
			? "s.fork_session_id"
			: "NULL AS fork_session_id",
		legacyCols.has("agent") ? "s.agent" : "NULL AS agent",
	].join(", ");
	type LegacyRow = {
		id: string;
		data: string;
		session_id: string;
		time_created: number;
		directory: string | null;
		title: string | null;
		started_at: number | null;
		parent_id: string | null;
		fork_session_id: string | null;
		agent: string | null;
	};
	const baseLegacyQuery =
		`SELECT ${selectCols} FROM message AS m ` +
		"JOIN session AS s ON s.id = m.session_id";
	const rows = targetSessionId
		? db
				.query<LegacyRow, [string]>(
					`${baseLegacyQuery} WHERE m.session_id = ? ORDER BY m.session_id, m.time_created`,
				)
				.all(targetSessionId)
		: db
				.query<LegacyRow, []>(
					`${baseLegacyQuery} ORDER BY m.session_id, m.time_created`,
				)
				.all();
	const grouped = new Map<string, LegacyRow[]>();
	for (const row of rows) {
		if (knownSessions.has(row.session_id)) continue;
		const list = grouped.get(row.session_id) ?? [];
		list.push(row);
		grouped.set(row.session_id, list);
	}
	for (const [sessionId, messages] of grouped) {
		const first = messages[0];
		if (!first) continue;
		const subagentMeta = parseOpenCodeSubagentMeta({
			id: sessionId,
			parent_id: first.parent_id,
			fork_session_id: first.fork_session_id,
			agent: first.agent,
			title: first.title,
		});
		const session = newSession(
			"opencode",
			sessionId,
			normalizedCwd(first.directory),
			timestampMs(first.started_at),
			textOrNull(first.title) ?? undefined,
			transcriptMetaFromSubagent(subagentMeta),
		);
		let turn = 0;
		for (const message of messages) {
			let data: Record<string, unknown>;
			try {
				data = objectOrEmpty(JSON.parse(message.data));
			} catch {
				continue;
			}
			if (session.isSubagent && !session.subagentRole) {
				const msgAgent = textOrNull(data.agent)?.trim();
				if (msgAgent) session.subagentRole = msgAgent;
			}
			const role = textOrNull(data.role);
			const parts = parsePartRows(
				hasPartTable
					? db
							.query<{ data: string }, [string]>(
								"SELECT data FROM part WHERE message_id = ? ORDER BY time_created, id",
							)
							.all(message.id)
					: [],
			);
			const dataTime = objectOrEmpty(data.time);
			const timestamp = timestampMs(dataTime.created) ?? message.time_created;
			const assistantTimestamp = timestampMs(dataTime.completed) ?? timestamp;
			if (role === "user") {
				const inlineText =
					textOrNull(data.text) ?? textFromContent(data.content);
				const userMsg = extractOpenCodeUserMessage(parts, inlineText);
				if (userMsg.text) {
					turn += 1;
					addItem(session, {
						id: message.id,
						turnId: String(turn),
						role: "user",
						kind: "message",
						phase: "unknown",
						text: userMsg.text,
						...(userMsg.segments ? { segments: userMsg.segments } : {}),
						timestamp,
					});
				}
			}
			const turnId = String(turn);
			const text =
				role === "user"
					? ""
					: parts
							.filter((part) => !isReasoningType(typeOf(part)))
							.map((part) => {
								if (typeOf(part) === "file") {
									const name =
										textOrNull(part.filename) ?? textOrNull(part.name);
									return name ? `[File: ${name}]` : "[File attached]";
								}
								return textOrNull(part.text) ?? "";
							})
							.filter(Boolean)
							.join("\n");
			if (role === "assistant") {
				const finish = textOrNull(data.finish);
				for (const [partIdx, part] of parts.entries()) {
					if (!isReasoningType(typeOf(part))) continue;
					emitOpenCodeReasoningPart(
						session,
						part,
						`${message.id}-reasoning-${partIdx}`,
						turnId,
						timestamp,
					);
				}
				if (text)
					addItem(session, {
						id: message.id,
						usageId: message.id,
						turnId,
						role: "assistant",
						kind: "message",
						phase: finish === "stop" ? "final" : "unknown",
						text,
						timestamp: assistantTimestamp,
					});
				for (const part of parts) {
					if (typeOf(part) === "tool")
						openCodeToolPart(session, part, turnId, timestamp);
				}
			} else if (role === "system" && text) {
				addItem(session, {
					id: message.id,
					turnId,
					role: "system",
					kind: "other",
					phase: "unknown",
					text,
					timestamp,
				});
			}
			for (const part of parts) {
				const partType = typeOf(part);
				if (partType !== "patch" && partType !== "file" && partType !== "agent")
					continue;
				addItem(session, {
					id: `${message.id}-${partType}-${session.items.length}`,
					turnId,
					role: "other",
					kind: "other",
					phase: "unknown",
					text: `${partType}\n${JSON.stringify(part, null, 2)}`,
					timestamp,
				});
			}
		}
		inferFinalMessages(session);
		sessions.push(session);
	}
}

export function readOpenCodeTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
	targetSessionId?: string,
): TranscriptReadResult {
	const dbPaths = getOpenCodeDbPaths(paths).filter(
		(dbPath) => !targetFiles || targetFiles.has(dbPath),
	);
	const result: TranscriptReadResult = {
		harness: "opencode",
		available: dbPaths.length > 0,
		sessions: [],
		warnings: [],
	};
	const seen = new Set<string>();
	for (const dbPath of dbPaths) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const tables = tablesIn(handle.db);
				let known = new Set<string>();
				if (tables.has("session_v2") && tables.has("session_message"))
					known = readOpenCodeV2(
						handle.db,
						result.sessions,
						tables.has("part"),
						tables.has("session_part"),
						targetSessionId,
					);
				if (tables.has("session") && tables.has("message"))
					readOpenCodeLegacy(
						handle.db,
						result.sessions,
						known,
						tables.has("part"),
						targetSessionId,
					);
			} finally {
				handle.close();
			}
		} catch (error) {
			result.warnings.push(
				`OpenCode: failed to read ${dbPath} (${String(error)})`,
			);
		}
	}
	result.sessions = result.sessions.filter((session) => {
		const key = `${session.sessionId}:${session.harness}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
	return result;
}

export function readOpenCodeSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const dbPaths = getOpenCodeDbPaths(paths);
	if (!dbPaths.length) return null;
	const result = readOpenCodeTranscriptsSync(
		paths,
		new Set(dbPaths),
		sessionId,
	);
	return result.sessions.find((s) => s.sessionId === sessionId) ?? null;
}
