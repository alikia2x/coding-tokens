import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import type { SqliteDatabase as Database } from "../../platform/sqlite-driver";
import {
	addItem,
	addToolCall,
	inferFinalMessages,
	newSession,
} from "../../transcripts/shared";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import {
	normalizedCwd,
	objectOrEmpty,
	textOrNull,
	timestampMs,
} from "../../util";
import {
	getHermesDbPaths,
	type HermesSessionRow,
	hermesTableColumns,
	parseHermesLineage,
	queryHermesSessions,
} from "./discovery";

interface HermesMessageRow {
	id: number;
	role: string;
	content: string | null;
	tool_call_id: string | null;
	tool_calls: string | null;
	timestamp: number | string | null;
	finish_reason: string | null;
	reasoning: string | null;
	reasoning_content: string | null;
	reasoning_details: string | null;
	display_metadata: string | null;
}

function isInflightRestatement(displayMetadata: string | null): boolean {
	if (!displayMetadata) return false;
	try {
		const parsed = objectOrEmpty(JSON.parse(displayMetadata));
		return (
			parsed.inflight_restatement === true ||
			parsed.status === "inflight_restatement"
		);
	} catch {
		return false;
	}
}

function parseHermesToolCalls(
	raw: string | null,
): Array<{ id: string | null; name: string; input: unknown }> {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const out: Array<{ id: string | null; name: string; input: unknown }> = [];
		for (const item of parsed) {
			const tc = objectOrEmpty(item);
			const fn = objectOrEmpty(tc.function);
			const name =
				textOrNull(fn.name)?.trim() ?? textOrNull(tc.name)?.trim() ?? null;
			if (!name) continue;
			const rawArgs =
				fn.arguments !== undefined
					? fn.arguments
					: tc.arguments !== undefined
						? tc.arguments
						: tc.input;
			let input: unknown = rawArgs;
			if (typeof rawArgs === "string") {
				const trimmed = rawArgs.trim();
				if (
					(trimmed.startsWith("{") && trimmed.endsWith("}")) ||
					(trimmed.startsWith("[") && trimmed.endsWith("]"))
				) {
					try {
						input = JSON.parse(trimmed) as unknown;
					} catch {
						input = rawArgs;
					}
				}
			}
			out.push({
				id: textOrNull(tc.id)?.trim() ?? null,
				name,
				input,
			});
		}
		return out;
	} catch {
		return [];
	}
}

function queryHermesMessages(
	db: Database,
	sessionId: string,
): HermesMessageRow[] {
	const tables = tablesIn(db);
	if (!tables.has("messages")) return [];
	const cols = hermesTableColumns(db, "messages");
	if (!cols.has("session_id") || !cols.has("role")) return [];

	const selectCols = [
		cols.has("id") ? "id" : "rowid AS id",
		"role",
		cols.has("content") ? "content" : "NULL AS content",
		cols.has("tool_call_id") ? "tool_call_id" : "NULL AS tool_call_id",
		cols.has("tool_calls") ? "tool_calls" : "NULL AS tool_calls",
		cols.has("timestamp") ? "timestamp" : "NULL AS timestamp",
		cols.has("finish_reason") ? "finish_reason" : "NULL AS finish_reason",
		cols.has("reasoning") ? "reasoning" : "NULL AS reasoning",
		cols.has("reasoning_content")
			? "reasoning_content"
			: "NULL AS reasoning_content",
		cols.has("reasoning_details")
			? "reasoning_details"
			: "NULL AS reasoning_details",
		cols.has("display_metadata")
			? "display_metadata"
			: "NULL AS display_metadata",
	].join(", ");

	const activeFilter = cols.has("active") ? " AND COALESCE(active, 1) = 1" : "";
	const orderBy = cols.has("display_order")
		? "(display_order IS NULL) ASC, display_order ASC, timestamp ASC, id ASC"
		: "timestamp ASC, id ASC";

	return db
		.query<HermesMessageRow, [string]>(
			`SELECT ${selectCols} FROM messages WHERE session_id = ?${activeFilter} ORDER BY ${orderBy}`,
		)
		.all(sessionId);
}

function buildHermesTranscript(
	db: Database,
	sessRow: HermesSessionRow,
): TranscriptSession {
	const lineage = parseHermesLineage(sessRow);
	const startedAt = timestampMs(sessRow.started_at);
	const title = textOrNull(sessRow.title)?.trim() || undefined;
	const session = newSession(
		"hermes",
		sessRow.id,
		normalizedCwd(sessRow.cwd),
		startedAt,
		title,
		lineage.isSubagent || lineage.subagentRole
			? {
					...(lineage.isSubagent ? { isSubagent: true } : {}),
					...(lineage.parentSessionId
						? { parentSessionId: lineage.parentSessionId }
						: {}),
					...(lineage.subagentRole
						? { subagentRole: lineage.subagentRole }
						: {}),
					...(lineage.subagentType
						? { subagentType: lineage.subagentType }
						: {}),
				}
			: undefined,
	);

	const rows = queryHermesMessages(db, sessRow.id);
	let turn = 0;

	for (let idx = 0; idx < rows.length; idx++) {
		const row = rows[idx];
		if (!row) continue;
		if (isInflightRestatement(row.display_metadata)) continue;

		const ts = timestampMs(row.timestamp);
		const role = row.role.trim().toLowerCase();

		if (role === "user") {
			const text = textOrNull(row.content)?.trim();
			if (!text) continue;
			turn += 1;
			if (!session.title) {
				session.title = text.slice(0, 100);
			}
			addItem(session, {
				id: `${sessRow.id}:user-${row.id ?? idx}`,
				turnId: String(turn),
				role: "user",
				kind: "message",
				phase: "unknown",
				text,
				timestamp: ts,
			});
			continue;
		}

		if (role === "assistant") {
			const turnId = String(Math.max(1, turn));
			const reasoning =
				textOrNull(row.reasoning)?.trim() ??
				textOrNull(row.reasoning_content)?.trim() ??
				textOrNull(row.reasoning_details)?.trim() ??
				null;
			if (reasoning) {
				addItem(session, {
					id: `${sessRow.id}:reasoning-${row.id ?? idx}`,
					turnId,
					role: "assistant",
					kind: "reasoning",
					phase: "intermediate",
					text: reasoning,
					timestamp: ts,
				});
			}

			const toolCalls = parseHermesToolCalls(row.tool_calls);
			const text = textOrNull(row.content)?.trim();
			if (text) {
				addItem(session, {
					id: `${sessRow.id}:asst-${row.id ?? idx}`,
					turnId,
					role: "assistant",
					kind: "message",
					phase:
						row.finish_reason === "stop"
							? "final"
							: toolCalls.length > 0
								? "intermediate"
								: "unknown",
					text,
					timestamp: ts,
				});
			}

			for (let tIdx = 0; tIdx < toolCalls.length; tIdx++) {
				const tc = toolCalls[tIdx];
				if (!tc) continue;
				const callId = tc.id ?? `${sessRow.id}:tool-${idx}-${tIdx}`;
				addToolCall(session, tc.name, tc.input, callId, turnId, ts);
			}
			continue;
		}

		if (role === "tool") {
			const callId = textOrNull(row.tool_call_id)?.trim();
			if (!callId) continue;
			addItem(session, {
				id: `${sessRow.id}:tool-res-${row.id ?? idx}`,
				turnId: String(Math.max(1, turn)),
				role: "tool",
				kind: "tool_result",
				phase: "intermediate",
				output: row.content ?? "",
				text: row.content ?? undefined,
				toolCallId: callId,
				timestamp: ts,
			});
		}
	}

	inferFinalMessages(session);
	return session;
}

export function readHermesSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	for (const dbPath of getHermesDbPaths(paths)) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const rows = queryHermesSessions(handle.db, sessionId);
				const sessRow = rows[0];
				if (sessRow) {
					return buildHermesTranscript(handle.db, sessRow);
				}
			} finally {
				handle.close();
			}
		} catch {
			// Continue to next candidate DB.
		}
	}
	return null;
}

export function readHermesTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const dbPaths =
		targetFiles && targetFiles.size > 0
			? [...targetFiles]
			: getHermesDbPaths(paths);
	const result: TranscriptReadResult = {
		harness: "hermes",
		available: dbPaths.length > 0,
		sessions: [],
		warnings: [],
	};
	if (!result.available) return result;

	const seen = new Set<string>();
	for (const dbPath of dbPaths) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const rows = queryHermesSessions(handle.db);
				for (const row of rows) {
					if (seen.has(row.id)) continue;
					seen.add(row.id);
					result.sessions.push(buildHermesTranscript(handle.db, row));
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			result.warnings.push(
				`Hermes: failed to read ${dbPath} (${String(error)})`,
			);
		}
	}
	return result;
}
