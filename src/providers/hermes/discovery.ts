import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import type { SqliteDatabase as Database } from "../../platform/sqlite-driver";
import { normalizedCwd, textOrNull, timestampMs } from "../../util";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";

const HERMES_CRON_RE = /^cron_([A-Za-z0-9][A-Za-z0-9._-]*)_\d{8}_\d{6}$/u;

export interface HermesSessionRow {
	id: string;
	source: string | null;
	model: string | null;
	billing_provider: string | null;
	parent_session_id: string | null;
	started_at: number | string | null;
	ended_at: number | string | null;
	message_count: number;
	input_tokens: number;
	output_tokens: number;
	cache_read_tokens: number;
	cache_write_tokens: number;
	reasoning_tokens: number;
	estimated_cost_usd: number | null;
	actual_cost_usd: number | null;
	cost_status: string | null;
	cost_source: string | null;
	title: string | null;
	cwd: string | null;
}

export function hermesTableColumns(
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

export function getHermesDbPaths(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const resolved = paths.resolveHarnessPaths("hermes");
	const dbPaths: string[] = [];

	for (const candidate of resolved) {
		const root = paths.normalize(candidate);
		if (root.endsWith(".db") && existsSync(root)) {
			dbPaths.push(root);
			continue;
		}
		const directDb = path.join(root, "state.db");
		if (existsSync(directDb)) {
			dbPaths.push(directDb);
		}
		const profilesDir = path.join(root, "profiles");
		if (existsSync(profilesDir)) {
			try {
				for (const entry of readdirSync(profilesDir, { withFileTypes: true })) {
					if (!entry.isDirectory()) continue;
					const profileDb = path.join(profilesDir, entry.name, "state.db");
					if (existsSync(profileDb)) dbPaths.push(profileDb);
				}
			} catch {
				// Skip unreadable profiles directory.
			}
		}
	}

	return Array.from(new Set(dbPaths));
}

export function parseHermesCronJob(sessionId: string): string | null {
	const match = HERMES_CRON_RE.exec(sessionId);
	return match?.[1] ?? null;
}

export function parseHermesLineage(row: {
	id: string;
	parent_session_id: string | null;
	source: string | null;
}): {
	isSubagent: boolean;
	parentSessionId: string | null;
	subagentRole: string | null;
	subagentType: string | null;
} {
	const rawParent = textOrNull(row.parent_session_id)?.trim() || null;
	const parentSessionId = rawParent && rawParent !== row.id ? rawParent : null;
	const cronJob = parseHermesCronJob(row.id);
	const isCron = cronJob !== null || row.source?.trim() === "cron";
	const isSubagent = parentSessionId !== null;
	if (!isSubagent) {
		return {
			isSubagent: false,
			parentSessionId: null,
			subagentRole: cronJob ? `cron:${cronJob}` : isCron ? "cron" : null,
			subagentType: isCron ? "cron" : null,
		};
	}
	return {
		isSubagent: true,
		parentSessionId,
		subagentRole: cronJob ? `cron:${cronJob}` : isCron ? "cron" : "subagent",
		subagentType: isCron ? "cron" : "subagent",
	};
}

export function queryHermesSessions(
	db: Database,
	targetSessionId?: string,
): HermesSessionRow[] {
	const tables = tablesIn(db);
	if (!tables.has("sessions")) return [];
	const cols = hermesTableColumns(db, "sessions");
	if (!cols.has("id")) return [];

	const selectCols = [
		"id",
		cols.has("source") ? "source" : "NULL AS source",
		cols.has("model") ? "model" : "NULL AS model",
		cols.has("billing_provider")
			? "billing_provider"
			: "NULL AS billing_provider",
		cols.has("parent_session_id")
			? "parent_session_id"
			: "NULL AS parent_session_id",
		cols.has("started_at") ? "started_at" : "NULL AS started_at",
		cols.has("ended_at") ? "ended_at" : "NULL AS ended_at",
		cols.has("message_count")
			? "COALESCE(message_count, 0) AS message_count"
			: "0 AS message_count",
		cols.has("input_tokens")
			? "COALESCE(input_tokens, 0) AS input_tokens"
			: "0 AS input_tokens",
		cols.has("output_tokens")
			? "COALESCE(output_tokens, 0) AS output_tokens"
			: "0 AS output_tokens",
		cols.has("cache_read_tokens")
			? "COALESCE(cache_read_tokens, 0) AS cache_read_tokens"
			: "0 AS cache_read_tokens",
		cols.has("cache_write_tokens")
			? "COALESCE(cache_write_tokens, 0) AS cache_write_tokens"
			: "0 AS cache_write_tokens",
		cols.has("reasoning_tokens")
			? "COALESCE(reasoning_tokens, 0) AS reasoning_tokens"
			: "0 AS reasoning_tokens",
		cols.has("estimated_cost_usd")
			? "estimated_cost_usd"
			: "NULL AS estimated_cost_usd",
		cols.has("actual_cost_usd") ? "actual_cost_usd" : "NULL AS actual_cost_usd",
		cols.has("cost_status") ? "cost_status" : "NULL AS cost_status",
		cols.has("cost_source") ? "cost_source" : "NULL AS cost_source",
		cols.has("title") ? "title" : "NULL AS title",
		cols.has("cwd") ? "cwd" : "NULL AS cwd",
	].join(", ");

	if (targetSessionId) {
		return db
			.query<HermesSessionRow, [string]>(
				`SELECT ${selectCols} FROM sessions WHERE id = ?`,
			)
			.all(targetSessionId);
	}
	return db
		.query<HermesSessionRow, []>(
			`SELECT ${selectCols} FROM sessions ORDER BY started_at ASC, id ASC`,
		)
		.all();
}

export async function discoverHermesSessions(
	paths: PlatformPathService = defaultPlatformPathService,
): Promise<SessionDiscoveryItem[]> {
	const dbPaths = getHermesDbPaths(paths);
	const items = new Map<string, SessionDiscoveryItem>();

	for (const dbPath of dbPaths) {
		try {
			const stat = statSync(dbPath);
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const rows = queryHermesSessions(handle.db);
				for (const row of rows) {
					if (items.has(row.id)) continue;
					const lineage = parseHermesLineage(row);
					const startedAt = timestampMs(row.started_at);
					const endedAt = timestampMs(row.ended_at);
					items.set(row.id, {
						sessionId: row.id,
						harness: "hermes",
						filePath: dbPath,
						mtimeMs: endedAt ?? startedAt ?? stat.mtimeMs,
						sizeBytes: stat.size,
						cwd: normalizedCwd(row.cwd),
						title: textOrNull(row.title)?.trim() || null,
						startedAt,
						isSubagent: lineage.isSubagent,
						parentSessionId: lineage.parentSessionId,
						subagentRole: lineage.subagentRole,
						subagentType: lineage.subagentType,
					});
				}
			} finally {
				handle.close();
			}
		} catch {
			// Skip unreadable Hermes state.db.
		}
	}

	return Array.from(items.values());
}

export function readHermesCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];
	const targetFiles =
		options?.targetFiles && options.targetFiles.size > 0
			? [...options.targetFiles]
			: getHermesDbPaths(paths);
	const targetIds =
		options?.targetSessionIds && options.targetSessionIds.size > 0
			? options.targetSessionIds
			: null;

	for (const dbPath of targetFiles) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const rows = queryHermesSessions(handle.db);
				for (const row of rows) {
					if (targetIds && !targetIds.has(row.id)) continue;
					const lineage = parseHermesLineage(row);
					entries.push({
						sessionId: row.id,
						title: textOrNull(row.title)?.trim() || null,
						cwd: normalizedCwd(row.cwd),
						startedAt: timestampMs(row.started_at),
						isSubagent: lineage.isSubagent,
						parentSessionId: lineage.parentSessionId,
						subagentRole: lineage.subagentRole,
						subagentType: lineage.subagentType,
						source: { kind: "file", path: dbPath },
					});
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			warnings.push(`Hermes: failed to read metadata (${String(error)})`);
		}
	}

	return { entries, warnings };
}
