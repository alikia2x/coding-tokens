import type { Database } from "bun:sqlite";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import { normalizedCwd, textOrNull } from "../../util";
import type { SessionDiscoveryItem } from "../types";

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
						stat,
						sessionMap,
						parentIds,
					);
				}
				if (tables.has("session")) {
					collectDiscoveryRows(
						handle.db,
						"session",
						dbPath,
						stat,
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
