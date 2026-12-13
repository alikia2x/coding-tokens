import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import type { SqliteDatabase as Database } from "../../platform/sqlite-driver";
import {
	normalizedCwd,
	objectOrEmpty,
	textOrNull,
	timestampMs,
} from "../../util";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";

export interface CrushDbLocation {
	dbPath: string;
	projectCwd: string | null;
	projectsFile: string | null;
}

export interface CrushSessionRow {
	id: string;
	parent_session_id: string | null;
	title: string | null;
	message_count: number;
	prompt_tokens: number;
	completion_tokens: number;
	cost: number | null;
	created_at: number | null;
	updated_at: number | null;
}

export function crushTableColumns(
	db: Database,
	tableName: string,
): Set<string> {
	try {
		const rows = db
			.query<{ name: string }, []>(`PRAGMA table_info(${tableName})`)
			.all();
		return new Set(rows.map((r) => r.name));
	} catch {
		return new Set();
	}
}

export function getCrushLocations(
	paths: PlatformPathService = defaultPlatformPathService,
): CrushDbLocation[] {
	const resolved = paths.resolveHarnessPaths("crush");
	const byDb = new Map<string, CrushDbLocation>();

	for (const root of resolved) {
		const normalized = paths.normalize(root);
		if (normalized.endsWith(".db") && existsSync(normalized)) {
			if (!byDb.has(normalized)) {
				byDb.set(normalized, {
					dbPath: normalized,
					projectCwd: normalizedCwd(path.dirname(path.dirname(normalized))),
					projectsFile: null,
				});
			}
			continue;
		}

		const projectsJsonPath = path.join(normalized, "projects.json");
		if (existsSync(projectsJsonPath)) {
			try {
				const parsed = objectOrEmpty(
					JSON.parse(readFileSync(projectsJsonPath, "utf8")),
				);
				const projects = Array.isArray(parsed.projects) ? parsed.projects : [];
				for (const rawProj of projects) {
					const proj = objectOrEmpty(rawProj);
					const dataDir = textOrNull(proj.data_dir)?.trim();
					if (!dataDir) continue;
					const dbPath = paths.normalize(path.join(dataDir, "crush.db"));
					if (!existsSync(dbPath)) continue;
					const cwd = normalizedCwd(proj.path) ?? null;
					byDb.set(dbPath, {
						dbPath,
						projectCwd: cwd,
						projectsFile: projectsJsonPath,
					});
				}
			} catch {
				// Ignore malformed projects.json during discovery.
			}
		}

		const directDb = path.join(normalized, "crush.db");
		if (existsSync(directDb) && !byDb.has(directDb)) {
			byDb.set(directDb, {
				dbPath: directDb,
				projectCwd: null,
				projectsFile: existsSync(projectsJsonPath) ? projectsJsonPath : null,
			});
		}
	}

	return Array.from(byDb.values());
}

export function getCrushWatchAndFingerprintFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const files = new Set<string>();
	for (const root of paths.resolveHarnessPaths("crush")) {
		const projectsJsonPath = path.join(paths.normalize(root), "projects.json");
		if (existsSync(projectsJsonPath)) files.add(projectsJsonPath);
	}
	for (const loc of getCrushLocations(paths)) {
		files.add(loc.dbPath);
		if (loc.projectsFile) files.add(loc.projectsFile);
	}
	return Array.from(files);
}

export function queryCrushSessions(
	db: Database,
	targetSessionId?: string,
): CrushSessionRow[] {
	const tables = tablesIn(db);
	if (!tables.has("sessions") || !tables.has("messages")) return [];
	const cols = crushTableColumns(db, "sessions");
	if (!cols.has("id")) return [];

	const selectCols = [
		"id",
		cols.has("parent_session_id")
			? "parent_session_id"
			: "NULL AS parent_session_id",
		cols.has("title") ? "title" : "NULL AS title",
		cols.has("message_count")
			? "COALESCE(message_count, 0) AS message_count"
			: "0 AS message_count",
		cols.has("prompt_tokens")
			? "COALESCE(prompt_tokens, 0) AS prompt_tokens"
			: "0 AS prompt_tokens",
		cols.has("completion_tokens")
			? "COALESCE(completion_tokens, 0) AS completion_tokens"
			: "0 AS completion_tokens",
		cols.has("cost") ? "cost" : "NULL AS cost",
		cols.has("created_at") ? "created_at" : "NULL AS created_at",
		cols.has("updated_at") ? "updated_at" : "NULL AS updated_at",
	].join(", ");

	if (targetSessionId) {
		return db
			.query<CrushSessionRow, [string]>(
				`SELECT ${selectCols} FROM sessions WHERE id = ?`,
			)
			.all(targetSessionId);
	}
	return db
		.query<CrushSessionRow, []>(
			`SELECT ${selectCols} FROM sessions ORDER BY created_at ASC`,
		)
		.all();
}

export async function discoverCrushSessions(
	paths: PlatformPathService = defaultPlatformPathService,
): Promise<SessionDiscoveryItem[]> {
	const locations = getCrushLocations(paths);
	const items = new Map<string, SessionDiscoveryItem>();

	for (const loc of locations) {
		try {
			const stat = statSync(loc.dbPath);
			const handle = openSafeReadonlyDatabase(loc.dbPath);
			try {
				const rows = queryCrushSessions(handle.db);
				for (const row of rows) {
					if (items.has(row.id)) continue;
					const rawParent = textOrNull(row.parent_session_id)?.trim() || null;
					const parentSessionId =
						rawParent && rawParent !== row.id ? rawParent : null;
					const startedAt = timestampMs(row.created_at);
					const updatedAt = timestampMs(row.updated_at) ?? startedAt;
					items.set(row.id, {
						sessionId: row.id,
						harness: "crush",
						filePath: loc.dbPath,
						mtimeMs: updatedAt ?? stat.mtimeMs,
						sizeBytes: stat.size,
						cwd: loc.projectCwd,
						title: textOrNull(row.title)?.trim() || null,
						startedAt,
						isSubagent: parentSessionId !== null,
						parentSessionId,
						subagentType: parentSessionId !== null ? "subagent" : null,
					});
				}
			} finally {
				handle.close();
			}
		} catch {
			// Skip unreadable Crush DB.
		}
	}

	return Array.from(items.values());
}

export function readCrushCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];
	const locations = getCrushLocations(paths);
	const locMap = new Map(locations.map((l) => [l.dbPath, l]));
	const targetFiles =
		options?.targetFiles && options.targetFiles.size > 0
			? [...options.targetFiles]
			: locations.map((l) => l.dbPath);
	const targetIds =
		options?.targetSessionIds && options.targetSessionIds.size > 0
			? options.targetSessionIds
			: null;

	for (const dbPath of targetFiles) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const rows = queryCrushSessions(handle.db);
				const cwd = locMap.get(dbPath)?.projectCwd ?? null;
				for (const row of rows) {
					if (targetIds && !targetIds.has(row.id)) continue;
					const rawParent = textOrNull(row.parent_session_id)?.trim() || null;
					const parentSessionId =
						rawParent && rawParent !== row.id ? rawParent : null;
					entries.push({
						sessionId: row.id,
						title: textOrNull(row.title)?.trim() || null,
						cwd,
						startedAt: timestampMs(row.created_at),
						isSubagent: parentSessionId !== null,
						parentSessionId,
						subagentType: parentSessionId !== null ? "subagent" : null,
						source: { kind: "file", path: dbPath },
					});
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			warnings.push(`Crush: failed to read metadata (${String(error)})`);
		}
	}

	return { entries, warnings };
}
