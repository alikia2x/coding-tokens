import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import type { SqliteDatabase as Database } from "../../platform/sqlite-driver";
import { normalizedCwd, objectOrEmpty, textOrNull } from "../../util";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";

export interface OpenCodeSubagentMeta {
	isSubagent: boolean;
	parentSessionId: string | null;
	subagentRole: string | null;
	subagentType: string | null;
}

const SUBAGENT_TITLE_RE = /\(\s*@([^()]+?)\s+subagent\s*\)\s*$/iu;

function trimmedTextOrNull(value: unknown): string | null {
	const text = textOrNull(value);
	if (text === null) return null;
	const trimmed = text.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export function tableColumns(db: Database, tableName: string): Set<string> {
	try {
		const rows = db
			.query<{ name: string }, []>(`PRAGMA table_info(${tableName})`)
			.all();
		return new Set(rows.map((row) => row.name));
	} catch {
		return new Set();
	}
}

export function parseOpenCodeSubagentRoleFromTitle(
	title: unknown,
): string | null {
	const text = trimmedTextOrNull(title);
	if (!text) return null;
	const match = SUBAGENT_TITLE_RE.exec(text);
	return match ? trimmedTextOrNull(match[1]) : null;
}

/**
 * Extracts normalized subagent metadata from an OpenCode `session` or `session_v2` row.
 * Pure forks (`fork_session_id` set with `parent_id` null) are not treated as subagents.
 */
export function parseOpenCodeSubagentMeta(
	row: {
		id?: unknown;
		parent_id?: unknown;
		fork_session_id?: unknown;
		agent?: unknown;
		title?: unknown;
	},
	fallbackAgent?: unknown,
): OpenCodeSubagentMeta {
	const sessionId = trimmedTextOrNull(row.id);
	const rawParentId = trimmedTextOrNull(row.parent_id);
	const parentSessionId =
		rawParentId && rawParentId !== sessionId ? rawParentId : null;
	if (!parentSessionId) {
		return {
			isSubagent: false,
			parentSessionId: null,
			subagentRole: null,
			subagentType: null,
		};
	}

	const subagentRole =
		trimmedTextOrNull(row.agent) ??
		parseOpenCodeSubagentRoleFromTitle(row.title) ??
		trimmedTextOrNull(fallbackAgent) ??
		null;

	return {
		isSubagent: true,
		parentSessionId,
		subagentRole,
		subagentType: "subagent",
	};
}

export function getOpenCodeDbPaths(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const resolved = paths.resolveHarnessPaths("opencode");
	const dbPaths: string[] = [];

	for (const item of resolved) {
		if (item.endsWith(".db") && existsSync(item)) {
			dbPaths.push(item);
		} else if (existsSync(item)) {
			try {
				const entries = readdirSync(item)
					.filter((name) => /^opencode(?:-[^/]*)?\.db$/u.test(name))
					.map((name) => path.join(item, name));
				dbPaths.push(...entries.filter((p) => existsSync(p)));
			} catch {}
		}
	}
	return Array.from(new Set(dbPaths));
}

interface DiscoveryRow {
	id: string;
	directory: string | null;
	time_created: number | null;
	parent_id: string | null;
}

function collectDiscoveryRows(
	db: Database,
	tableName: "session_v2" | "session",
	dbPath: string,
	stat: { mtimeMs: number; size: number },
	sessionMap: Map<string, SessionDiscoveryItem>,
	parentIds: Map<string, string>,
): void {
	const cols = tableColumns(db, tableName);
	if (!cols.has("id")) return;
	const selectCols = [
		"id",
		cols.has("directory") ? "directory" : "NULL AS directory",
		cols.has("time_created") ? "time_created" : "NULL AS time_created",
		cols.has("parent_id") ? "parent_id" : "NULL AS parent_id",
	].join(", ");
	const rows = db
		.query<DiscoveryRow, []>(`SELECT ${selectCols} FROM ${tableName}`)
		.all();
	for (const row of rows) {
		if (sessionMap.has(row.id)) continue;
		const parentId = trimmedTextOrNull(row.parent_id);
		if (parentId && parentId !== row.id) {
			parentIds.set(row.id, parentId);
		}
		sessionMap.set(row.id, {
			sessionId: row.id,
			harness: "opencode",
			filePath: dbPath,
			mtimeMs: row.time_created || stat.mtimeMs,
			sizeBytes: stat.size,
			cwd: normalizedCwd(row.directory),
		});
	}
}

export async function discoverOpenCodeSessions(
	paths: PlatformPathService,
): Promise<SessionDiscoveryItem[]> {
	const dbPaths = getOpenCodeDbPaths(paths);
	const sessionMap = new Map<string, SessionDiscoveryItem>();
	const parentIds = new Map<string, string>();

	for (const dbPath of dbPaths) {
		try {
			const stat = statSync(dbPath);
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const tables = tablesIn(handle.db);
				if (tables.has("session_v2")) {
					collectDiscoveryRows(
						handle.db,
						"session_v2",
						dbPath,
						{ mtimeMs: stat.mtimeMs, size: stat.size },
						sessionMap,
						parentIds,
					);
				}
				if (tables.has("session")) {
					collectDiscoveryRows(
						handle.db,
						"session",
						dbPath,
						{ mtimeMs: stat.mtimeMs, size: stat.size },
						sessionMap,
						parentIds,
					);
				}
			} finally {
				handle.close();
			}
		} catch {
			// skip unreadable db
		}
	}

	for (const [sessionId, parentId] of parentIds) {
		const item = sessionMap.get(sessionId);
		if (!item || item.cwd) continue;
		const parentCwd = sessionMap.get(parentId)?.cwd;
		if (parentCwd) item.cwd = parentCwd;
	}

	return Array.from(sessionMap.values());
}

function openCodeContentText(value: unknown): string | null {
	if (typeof value === "string") return textOrNull(value);
	if (Array.isArray(value)) {
		const parts: string[] = [];
		for (const item of value) {
			const obj = objectOrEmpty(item);
			const text = textOrNull(obj.text ?? item);
			if (text) parts.push(text);
		}
		return parts.length > 0 ? parts.join("\n") : null;
	}
	const obj = objectOrEmpty(value);
	return textOrNull(obj.text);
}

function openCodeFirstUserText(
	db: Database,
	table: "session" | "session_v2",
	sessionId: string,
): string | null {
	try {
		if (table === "session_v2") {
			const row = db
				.query<{ data: string }, [string]>(
					"SELECT data FROM session_message WHERE session_id = ? AND type = 'user' ORDER BY seq LIMIT 1",
				)
				.get(sessionId);
			if (!row) return null;
			const data = objectOrEmpty(JSON.parse(row.data));
			const meta = objectOrEmpty(data.metadata);
			return (
				textOrNull(meta.displayText) ??
				textOrNull(data.text) ??
				openCodeContentText(data.content)
			);
		}
		const rows = db
			.query<{ data: string }, [string]>(
				"SELECT data FROM message WHERE session_id = ? ORDER BY time_created LIMIT 5",
			)
			.all(sessionId);
		for (const row of rows) {
			const data = objectOrEmpty(JSON.parse(row.data));
			if (data.role !== "user") continue;
			const text = textOrNull(data.text) ?? openCodeContentText(data.content);
			if (text) return text;
		}
	} catch {
		// ignore missing message tables or malformed rows
	}
	return null;
}

interface CatalogRow {
	id: string;
	title: string | null;
	directory: string | null;
	time_created: number | null;
	parent_id: string | null;
	fork_session_id: string | null;
	agent: string | null;
}

export function readOpenCodeCatalogMetadata(
	paths: PlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entryMap = new Map<string, CatalogMetadataEntry>();
	const warnings: string[] = [];
	const targetFiles =
		options?.targetFiles && options.targetFiles.size > 0
			? [...options.targetFiles]
			: getOpenCodeDbPaths(paths);
	const targetIds =
		options?.targetSessionIds && options.targetSessionIds.size > 0
			? options.targetSessionIds
			: null;

	for (const dbPath of targetFiles) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const db = handle.db;
				const tables = tablesIn(db);
				const readTable = (table: "session" | "session_v2"): void => {
					if (!tables.has(table)) return;
					const cols = tableColumns(db, table);
					if (!cols.has("id")) return;
					const selectCols = [
						"id",
						cols.has("title") ? "title" : "NULL AS title",
						cols.has("directory") ? "directory" : "NULL AS directory",
						cols.has("time_created") ? "time_created" : "NULL AS time_created",
						cols.has("parent_id") ? "parent_id" : "NULL AS parent_id",
						cols.has("fork_session_id")
							? "fork_session_id"
							: "NULL AS fork_session_id",
						cols.has("agent") ? "agent" : "NULL AS agent",
					].join(", ");

					let rows: CatalogRow[];
					if (targetIds && targetIds.size <= 200) {
						const ids = [...targetIds];
						const placeholders = ids.map(() => "?").join(", ");
						rows = db
							.query<CatalogRow, string[]>(
								`SELECT ${selectCols} FROM ${table} WHERE id IN (${placeholders})`,
							)
							.all(...ids);
					} else {
						rows = db
							.query<CatalogRow, []>(`SELECT ${selectCols} FROM ${table}`)
							.all();
					}

					for (const row of rows) {
						if (targetIds && !targetIds.has(row.id)) continue;
						const subagentMeta = parseOpenCodeSubagentMeta(row);
						const rawTitle = trimmedTextOrNull(row.title);
						const looksGeneric =
							!rawTitle ||
							/^(?:new(?:\s+session)?|untitled(?:\s+session)?|session|chat|subagent)$/iu.test(
								rawTitle,
							);
						const title =
							rawTitle && !looksGeneric
								? rawTitle
								: (openCodeFirstUserText(db, table, row.id) ?? rawTitle);

						const existing = entryMap.get(row.id);
						entryMap.set(row.id, {
							sessionId: row.id,
							title: existing?.title ?? title ?? null,
							cwd: existing?.cwd ?? normalizedCwd(row.directory),
							startedAt: existing?.startedAt ?? row.time_created,
							isSubagent: existing?.isSubagent || subagentMeta.isSubagent,
							parentSessionId:
								existing?.parentSessionId ?? subagentMeta.parentSessionId,
							subagentRole: existing?.subagentRole ?? subagentMeta.subagentRole,
							subagentType: existing?.subagentType ?? subagentMeta.subagentType,
							source: existing?.source ?? { kind: "opencode", path: dbPath },
						});
					}
				};
				// Prefer session_v2 first, then session (matching discoverOpenCodeSessions).
				readTable("session_v2");
				readTable("session");
			} finally {
				handle.close();
			}
		} catch (error) {
			warnings.push(
				`OpenCode: could not read session metadata (${String(error)})`,
			);
		}
	}

	return { entries: Array.from(entryMap.values()), warnings };
}
