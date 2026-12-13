import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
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

const MAX_ZED_THREAD_JSON_BYTES = 32 * 1024 * 1024;

export interface ZedThreadRow {
	id: string;
	summary: string;
	updated_at: string;
	created_at: string | null;
	parent_id: string | null;
	folder_paths: string | null;
	folder_paths_order: string | null;
	data_type: string;
	data: Uint8Array | Buffer | string;
}

export interface ZedDecodedThread {
	row: ZedThreadRow;
	doc: Record<string, unknown>;
	cwd: string | null;
	startedAt: number | null;
	updatedAt: number | null;
	parentSessionId: string | null;
	isSubagent: boolean;
	subagentRole: string | null;
	title: string | null;
}

export function getZedDbPaths(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const resolved = paths.resolveHarnessPaths("zed");
	const dbPaths: string[] = [];
	for (const candidate of resolved) {
		const normalized = paths.normalize(candidate);
		if (normalized.endsWith("threads.db") && existsSync(normalized)) {
			dbPaths.push(normalized);
			continue;
		}
		const nested = path.join(normalized, "threads", "threads.db");
		if (existsSync(nested)) {
			dbPaths.push(nested);
			continue;
		}
		const direct = path.join(normalized, "threads.db");
		if (existsSync(direct)) {
			dbPaths.push(direct);
		}
	}
	return Array.from(new Set(dbPaths));
}

export function zedTableColumns(db: Database, tableName: string): Set<string> {
	try {
		const rows = db
			.query<{ name: string }, []>(`PRAGMA table_info(${tableName})`)
			.all();
		return new Set(rows.map((r) => r.name));
	} catch {
		return new Set();
	}
}

export function decodeZedThreadPayload(
	dataType: string,
	data: Uint8Array | Buffer | string,
): Record<string, unknown> | null {
	try {
		const rawBytes =
			typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
		const kind = dataType.trim().toLowerCase();
		let jsonBytes: Buffer;
		if (kind === "zstd") {
			const decompressed = zstdDecompressSync(rawBytes);
			if (decompressed.byteLength > MAX_ZED_THREAD_JSON_BYTES) return null;
			jsonBytes = Buffer.from(decompressed);
		} else if (kind === "json" || kind === "") {
			if (rawBytes.byteLength > MAX_ZED_THREAD_JSON_BYTES) return null;
			jsonBytes = rawBytes;
		} else {
			return null;
		}
		const parsed: unknown = JSON.parse(jsonBytes.toString("utf8"));
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			Array.isArray(parsed)
		) {
			return null;
		}
		return parsed as Record<string, unknown>;
	} catch {
		return null;
	}
}

export function parseZedFolderCwd(
	folderPaths: string | null,
	folderPathsOrder: string | null,
): string | null {
	if (!folderPaths) return null;
	const lines = folderPaths
		.split(/\r?\n|\0/u)
		.map((s) => s.trim())
		.filter(Boolean);
	if (lines.length === 0) return null;
	let selected = lines[0] ?? null;
	if (folderPathsOrder) {
		const orderNums = folderPathsOrder
			.split(",")
			.map((s) => Number.parseInt(s.trim(), 10));
		let bestIdx = -1;
		let bestOrder = Number.POSITIVE_INFINITY;
		for (let i = 0; i < lines.length && i < orderNums.length; i++) {
			const ord = orderNums[i];
			if (ord !== undefined && Number.isFinite(ord) && ord < bestOrder) {
				bestOrder = ord;
				bestIdx = i;
			}
		}
		if (bestIdx >= 0 && lines[bestIdx]) {
			selected = lines[bestIdx] ?? selected;
		}
	}
	return normalizedCwd(selected);
}

export function queryZedThreadRows(
	db: Database,
	targetSessionId?: string,
): ZedThreadRow[] {
	const tables = tablesIn(db);
	if (!tables.has("threads")) return [];
	const cols = zedTableColumns(db, "threads");
	if (
		!cols.has("id") ||
		!cols.has("data_type") ||
		!cols.has("data") ||
		!cols.has("updated_at")
	) {
		return [];
	}

	const selectCols = [
		"id",
		cols.has("summary") ? "COALESCE(summary, '') AS summary" : "'' AS summary",
		"COALESCE(updated_at, '') AS updated_at",
		cols.has("created_at") ? "created_at" : "NULL AS created_at",
		cols.has("parent_id") ? "parent_id" : "NULL AS parent_id",
		cols.has("folder_paths") ? "folder_paths" : "NULL AS folder_paths",
		cols.has("folder_paths_order")
			? "folder_paths_order"
			: "NULL AS folder_paths_order",
		"COALESCE(data_type, '') AS data_type",
		"data",
	].join(", ");

	if (targetSessionId) {
		return db
			.query<ZedThreadRow, [string]>(
				`SELECT ${selectCols} FROM threads WHERE id = ?`,
			)
			.all(targetSessionId);
	}
	return db.query<ZedThreadRow, []>(`SELECT ${selectCols} FROM threads`).all();
}

export function decodeZedThreadRow(row: ZedThreadRow): ZedDecodedThread | null {
	const doc = decodeZedThreadPayload(row.data_type, row.data);
	if (!doc) return null;
	if (doc.imported === true) return null;

	const subagentCtx = objectOrEmpty(doc.subagent_context);
	const rawParent =
		textOrNull(row.parent_id) ?? textOrNull(subagentCtx.parent_thread_id);
	const parentSessionId = rawParent && rawParent !== row.id ? rawParent : null;
	const isSubagent =
		parentSessionId !== null || Object.keys(subagentCtx).length > 0;
	const depth =
		typeof subagentCtx.depth === "number" && Number.isFinite(subagentCtx.depth)
			? subagentCtx.depth
			: null;
	const subagentRole = isSubagent
		? depth !== null
			? `depth-${depth}`
			: "subagent"
		: null;

	let cwd = parseZedFolderCwd(row.folder_paths, row.folder_paths_order);
	if (!cwd) {
		const snapshot = objectOrEmpty(doc.project_snapshot);
		const worktrees = Array.isArray(snapshot.worktree_snapshots)
			? snapshot.worktree_snapshots
			: [];
		const firstWorktree = objectOrEmpty(worktrees[0]);
		cwd =
			normalizedCwd(firstWorktree.worktree_path) ??
			normalizedCwd(doc.worktree_path) ??
			normalizedCwd(doc.cwd);
	}
	const updatedAt =
		timestampMs(row.updated_at) ?? timestampMs(doc.updated_at) ?? null;
	const startedAt = timestampMs(row.created_at) ?? updatedAt;
	const title =
		textOrNull(doc.title)?.trim() || textOrNull(row.summary)?.trim() || null;

	return {
		row,
		doc,
		cwd,
		startedAt,
		updatedAt,
		parentSessionId,
		isSubagent,
		subagentRole,
		title,
	};
}

export async function discoverZedSessions(
	paths: PlatformPathService = defaultPlatformPathService,
): Promise<SessionDiscoveryItem[]> {
	const dbPaths = getZedDbPaths(paths);
	const items = new Map<string, SessionDiscoveryItem>();

	for (const dbPath of dbPaths) {
		try {
			const stat = statSync(dbPath);
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const rows = queryZedThreadRows(handle.db);
				for (const row of rows) {
					if (items.has(row.id)) continue;
					const decoded = decodeZedThreadRow(row);
					if (!decoded) continue;
					items.set(row.id, {
						sessionId: row.id,
						harness: "zed",
						filePath: dbPath,
						mtimeMs: decoded.updatedAt ?? decoded.startedAt ?? stat.mtimeMs,
						sizeBytes: stat.size,
						cwd: decoded.cwd,
						title: decoded.title,
						startedAt: decoded.startedAt,
						isSubagent: decoded.isSubagent,
						parentSessionId: decoded.parentSessionId,
						subagentRole: decoded.subagentRole,
						subagentType: decoded.isSubagent ? "subagent" : null,
					});
				}
			} finally {
				handle.close();
			}
		} catch {
			// Skip unreadable Zed database during discovery.
		}
	}

	return Array.from(items.values());
}

export function readZedCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];
	const targetFiles =
		options?.targetFiles && options.targetFiles.size > 0
			? [...options.targetFiles]
			: getZedDbPaths(paths);
	const targetIds =
		options?.targetSessionIds && options.targetSessionIds.size > 0
			? options.targetSessionIds
			: null;

	for (const dbPath of targetFiles) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const rows = queryZedThreadRows(handle.db);
				for (const row of rows) {
					if (targetIds && !targetIds.has(row.id)) continue;
					const decoded = decodeZedThreadRow(row);
					if (!decoded) continue;
					entries.push({
						sessionId: row.id,
						title: decoded.title,
						cwd: decoded.cwd,
						startedAt: decoded.startedAt,
						isSubagent: decoded.isSubagent,
						parentSessionId: decoded.parentSessionId,
						subagentRole: decoded.subagentRole,
						subagentType: decoded.isSubagent ? "subagent" : null,
						source: { kind: "file", path: dbPath },
					});
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			warnings.push(`Zed: failed to read metadata (${String(error)})`);
		}
	}

	return { entries, warnings };
}
