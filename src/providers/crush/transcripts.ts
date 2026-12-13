import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase } from "../../platform/sqlite";
import type { SqliteDatabase as Database } from "../../platform/sqlite-driver";
import {
	addItem,
	addToolCall,
	inferFinalMessages,
	newSession,
} from "../../transcripts/shared";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import { objectOrEmpty, textOrNull, timestampMs } from "../../util";
import {
	crushTableColumns,
	getCrushLocations,
	queryCrushSessions,
} from "./discovery";

interface CrushMessageRow {
	id: string;
	role: string;
	parts: string;
	model: string | null;
	provider: string | null;
	is_summary_message: number;
	created_at: number | null;
}

function parsePartInput(raw: unknown): unknown {
	if (typeof raw !== "string") return raw;
	const trimmed = raw.trim();
	if (
		(trimmed.startsWith("{") && trimmed.endsWith("}")) ||
		(trimmed.startsWith("[") && trimmed.endsWith("]"))
	) {
		try {
			return JSON.parse(trimmed) as unknown;
		} catch {
			return raw;
		}
	}
	return raw;
}

function queryCrushMessages(
	db: Database,
	sessionId: string,
): CrushMessageRow[] {
	const cols = crushTableColumns(db, "messages");
	if (!cols.has("id") || !cols.has("session_id") || !cols.has("parts")) {
		return [];
	}
	const selectCols = [
		"id",
		"COALESCE(role, '') AS role",
		"COALESCE(parts, '[]') AS parts",
		cols.has("model") ? "model" : "NULL AS model",
		cols.has("provider") ? "provider" : "NULL AS provider",
		cols.has("is_summary_message")
			? "COALESCE(is_summary_message, 0) AS is_summary_message"
			: "0 AS is_summary_message",
		cols.has("created_at") ? "created_at" : "NULL AS created_at",
	].join(", ");

	return db
		.query<CrushMessageRow, [string]>(
			`SELECT ${selectCols} FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC`,
		)
		.all(sessionId);
}

function buildCrushTranscript(
	db: Database,
	sessionRow: ReturnType<typeof queryCrushSessions>[number],
	projectCwd: string | null,
): TranscriptSession {
	const rawParent = textOrNull(sessionRow.parent_session_id)?.trim() || null;
	const parentSessionId =
		rawParent && rawParent !== sessionRow.id ? rawParent : null;
	const startedAt = timestampMs(sessionRow.created_at);
	const title = textOrNull(sessionRow.title)?.trim() || undefined;

	const session = newSession(
		"crush",
		sessionRow.id,
		projectCwd,
		startedAt,
		title,
		parentSessionId
			? {
					isSubagent: true,
					parentSessionId,
					subagentType: "subagent",
				}
			: undefined,
	);

	const rows = queryCrushMessages(db, sessionRow.id);
	let turn = 0;

	for (const row of rows) {
		const ts = timestampMs(row.created_at);
		const role = row.role.trim().toLowerCase();
		let parts: unknown[];
		try {
			const parsed: unknown = JSON.parse(row.parts);
			parts = Array.isArray(parsed) ? parsed : [];
		} catch {
			parts = [];
		}

		if (row.is_summary_message === 1) {
			const summaryTexts: string[] = [];
			for (const p of parts) {
				const part = objectOrEmpty(p);
				if (part.type === "text") {
					const t = textOrNull(objectOrEmpty(part.data).text)?.trim();
					if (t) summaryTexts.push(t);
				}
			}
			if (summaryTexts.length > 0) {
				addItem(session, {
					id: row.id,
					turnId: String(Math.max(1, turn)),
					role: "system",
					kind: "other",
					phase: "unknown",
					text: summaryTexts.join("\n"),
					timestamp: ts,
				});
			}
			continue;
		}

		if (role === "user") {
			const textParts: string[] = [];
			for (const p of parts) {
				const part = objectOrEmpty(p);
				const data = objectOrEmpty(part.data);
				if (part.type === "text") {
					const t = textOrNull(data.text)?.trim();
					if (t) textParts.push(t);
				} else if (part.type === "tool_result") {
					const callId = textOrNull(data.tool_call_id);
					if (callId) {
						addItem(session, {
							id: `${row.id}:res:${callId}`,
							turnId: String(Math.max(1, turn)),
							role: "tool",
							kind: "tool_result",
							phase: "intermediate",
							output: data.content ?? null,
							text:
								typeof data.content === "string"
									? data.content
									: data.content !== undefined
										? JSON.stringify(data.content)
										: undefined,
							toolCallId: callId,
							timestamp: ts,
						});
					}
				}
			}
			const combined = textParts.join("\n").trim();
			if (combined) {
				turn += 1;
				if (!session.title) {
					session.title = combined.slice(0, 100);
				}
				addItem(session, {
					id: row.id,
					turnId: String(turn),
					role: "user",
					kind: "message",
					phase: "unknown",
					text: combined,
					timestamp: ts,
				});
			}
			continue;
		}

		if (role === "tool") {
			const turnId = String(Math.max(1, turn));
			for (let pIdx = 0; pIdx < parts.length; pIdx++) {
				const part = objectOrEmpty(parts[pIdx]);
				if (part.type !== "tool_result") continue;
				const data = objectOrEmpty(part.data);
				const callId = textOrNull(data.tool_call_id);
				if (!callId) continue;
				addItem(session, {
					id: `${row.id}:tool-res-${pIdx}`,
					turnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					output: data.content ?? null,
					text:
						typeof data.content === "string"
							? data.content
							: data.content !== undefined
								? JSON.stringify(data.content)
								: undefined,
					toolCallId: callId,
					timestamp: ts,
				});
			}
			continue;
		}

		if (role === "assistant") {
			const turnId = String(Math.max(1, turn));
			const texts: string[] = [];
			let finishReason: string | null = null;
			const toolCalls: Array<{
				id: string | null;
				name: string;
				input: unknown;
			}> = [];

			for (let pIdx = 0; pIdx < parts.length; pIdx++) {
				const part = objectOrEmpty(parts[pIdx]);
				const data = objectOrEmpty(part.data);
				if (part.type === "reasoning") {
					const thinking = textOrNull(data.thinking)?.trim();
					if (thinking) {
						addItem(session, {
							id: `${row.id}:reasoning-${pIdx}`,
							turnId,
							role: "assistant",
							kind: "reasoning",
							phase: "intermediate",
							text: thinking,
							timestamp: ts,
						});
					}
				} else if (part.type === "text") {
					const t = textOrNull(data.text)?.trim();
					if (t) texts.push(t);
				} else if (part.type === "tool_call") {
					const name = textOrNull(data.name)?.trim();
					if (name) {
						toolCalls.push({
							id: textOrNull(data.id)?.trim() ?? `${row.id}:${pIdx}`,
							name,
							input: parsePartInput(data.input),
						});
					}
				} else if (part.type === "tool_result") {
					const callId = textOrNull(data.tool_call_id);
					if (callId) {
						addItem(session, {
							id: `${row.id}:tool-res-${pIdx}`,
							turnId,
							role: "tool",
							kind: "tool_result",
							phase: "intermediate",
							output: data.content ?? null,
							toolCallId: callId,
							timestamp: ts,
						});
					}
				} else if (part.type === "finish") {
					finishReason = textOrNull(data.reason)?.trim() ?? null;
				}
			}

			const assistantText = texts.join("\n").trim();
			if (assistantText) {
				addItem(session, {
					id: row.id,
					turnId,
					role: "assistant",
					kind: "message",
					phase:
						finishReason === "end_turn" || finishReason === "stop"
							? "final"
							: toolCalls.length > 0
								? "intermediate"
								: "unknown",
					text: assistantText,
					timestamp: ts,
				});
			}

			for (const tc of toolCalls) {
				addToolCall(session, tc.name, tc.input, tc.id, turnId, ts);
			}
		}
	}

	inferFinalMessages(session);
	return session;
}

export function readCrushSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	for (const loc of getCrushLocations(paths)) {
		try {
			const handle = openSafeReadonlyDatabase(loc.dbPath);
			try {
				const rows = queryCrushSessions(handle.db, sessionId);
				const row = rows[0];
				if (row) {
					return buildCrushTranscript(handle.db, row, loc.projectCwd);
				}
			} finally {
				handle.close();
			}
		} catch {
			// Try next location.
		}
	}
	return null;
}

export function readCrushTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const locations = getCrushLocations(paths);
	const locMap = new Map(locations.map((l) => [l.dbPath, l]));
	const dbPaths =
		targetFiles && targetFiles.size > 0
			? [...targetFiles].filter((p) => p.endsWith(".db"))
			: locations.map((l) => l.dbPath);
	const result: TranscriptReadResult = {
		harness: "crush",
		available: locations.length > 0 || dbPaths.length > 0,
		sessions: [],
		warnings: [],
	};
	if (!result.available) return result;

	const seen = new Set<string>();
	for (const dbPath of dbPaths) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const cwd = locMap.get(dbPath)?.projectCwd ?? null;
				const rows = queryCrushSessions(handle.db);
				for (const row of rows) {
					if (seen.has(row.id)) continue;
					seen.add(row.id);
					result.sessions.push(buildCrushTranscript(handle.db, row, cwd));
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			result.warnings.push(
				`Crush: failed to read ${dbPath} (${String(error)})`,
			);
		}
	}
	return result;
}
