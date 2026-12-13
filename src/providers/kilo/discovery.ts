import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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
import {
	discoverClineFamilySessions,
	findClineFamilyTaskHistoryFiles,
	findClineFamilyTasksDirs,
	getClineFamilyRoots,
	getClineFamilySessionFiles,
	KILO_LEGACY_CONFIG,
} from "../shared/cline-family";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";

export interface KiloSchemaTables {
	sessionTable: "session" | "session_v2";
	messageTable: "message" | "session_message";
	partTable: "part" | "session_part" | null;
}

export interface KiloSubagentMeta {
	isSubagent: boolean;
	parentSessionId: string | null;
	subagentRole: string | null;
	subagentType: string | null;
}

const SUBAGENT_TITLE_RE = /\(@([\w.:/-]+)\s+subagent\)/i;

export function parseKiloSubagentMeta(
	row: Record<string, unknown>,
	title: string | null,
): KiloSubagentMeta {
	const parentId = textOrNull(row.parent_id) ?? textOrNull(row.parentID);
	const agent = textOrNull(row.agent) ?? textOrNull(row.mode);
	const titleMatch = title?.match(SUBAGENT_TITLE_RE);
	const matchedAgent = titleMatch?.[1] ? textOrNull(titleMatch[1]) : null;
	const subagentType = matchedAgent ?? agent;
	if (parentId) {
		return {
			isSubagent: true,
			parentSessionId: parentId,
			subagentRole: subagentType,
			subagentType,
		};
	}
	return {
		isSubagent: false,
		parentSessionId: null,
		subagentRole: null,
		subagentType: null,
	};
}

export function detectKiloTables(db: Database): KiloSchemaTables | null {
	const tables = tablesIn(db);
	if (tables.has("session_v2") && tables.has("session_message")) {
		return {
			sessionTable: "session_v2",
			messageTable: "session_message",
			partTable: tables.has("session_part")
				? "session_part"
				: tables.has("part")
					? "part"
					: null,
		};
	}
	if (tables.has("session") && tables.has("message")) {
		return {
			sessionTable: "session",
			messageTable: "message",
			partTable: tables.has("part") ? "part" : null,
		};
	}
	return null;
}

export function tableColumns(db: Database, tableName: string): Set<string> {
	try {
		const rows = db.query(`PRAGMA table_info(${tableName})`).all() as Array<{
			name?: string;
		}>;
		const cols = new Set<string>();
		for (const row of rows) {
			if (typeof row.name === "string" && row.name.length > 0) {
				cols.add(row.name);
			}
		}
		return cols;
	} catch {
		return new Set<string>();
	}
}

export function isKiloSqlitePath(filePath: string): boolean {
	const lower = filePath.toLowerCase();
	return (
		lower.endsWith(".db") ||
		lower.endsWith(".sqlite") ||
		lower.endsWith(".sqlite3")
	);
}

export function getKiloDbPaths(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const resolved = paths.resolveHarnessPaths("kilo");
	const dbRoot = resolved[0];
	if (!dbRoot || !existsSync(dbRoot)) return [];

	try {
		const stat = statSync(dbRoot);
		if (stat.isFile()) {
			return isKiloSqlitePath(dbRoot) ? [dbRoot] : [];
		}
		if (!stat.isDirectory()) return [];
	} catch {
		return [];
	}

	const found: string[] = [];
	const seen = new Set<string>();
	const primary = path.join(dbRoot, "kilo.db");
	if (existsSync(primary)) {
		try {
			if (statSync(primary).isFile()) {
				found.push(primary);
				seen.add(primary);
			}
		} catch {
			// skip unreadable file
		}
	}

	try {
		const entries = readdirSync(dbRoot, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		);
		for (const entry of entries) {
			if (!entry.isFile()) continue;
			if (!entry.name.startsWith("kilo")) continue;
			if (!isKiloSqlitePath(entry.name)) continue;
			const fullPath = path.join(dbRoot, entry.name);
			if (seen.has(fullPath)) continue;
			seen.add(fullPath);
			found.push(fullPath);
		}
	} catch {
		// ignore unreadable dir
	}

	return found;
}

export function getKiloAllFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const files = new Set<string>(getKiloDbPaths(paths));
	for (const legacyFile of getClineFamilySessionFiles(
		KILO_LEGACY_CONFIG,
		paths,
	)) {
		files.add(legacyFile);
	}
	return Array.from(files).sort();
}

export function hasKiloLegacyData(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	const roots = getClineFamilyRoots(KILO_LEGACY_CONFIG, paths);
	return (
		findClineFamilyTaskHistoryFiles(roots).length > 0 ||
		findClineFamilyTasksDirs(roots).length > 0
	);
}

export async function discoverKiloSessions(
	paths: PlatformPathService = defaultPlatformPathService,
): Promise<SessionDiscoveryItem[]> {
	const byId = new Map<string, SessionDiscoveryItem>();

	for (const dbPath of getKiloDbPaths(paths)) {
		let fileMtimeMs = 0;
		let sizeBytes = 0;
		try {
			const st = statSync(dbPath);
			fileMtimeMs = st.mtimeMs;
			sizeBytes = st.size;
		} catch {
			// ignore stat errors
		}

		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const schema = detectKiloTables(handle.db);
				if (!schema) continue;
				const sessionCols = tableColumns(handle.db, schema.sessionTable);
				const msgCols = tableColumns(handle.db, schema.messageTable);
				const orderCol = sessionCols.has("time_updated")
					? "s.time_updated"
					: sessionCols.has("time_created")
						? "s.time_created"
						: "s.id";
				const msgTimeCol = msgCols.has("time_created")
					? "MAX(m.time_created)"
					: "NULL";

				const sql = `
					SELECT s.*, ${msgTimeCol} AS last_msg_time
					FROM ${schema.sessionTable} s
					LEFT JOIN ${schema.messageTable} m ON m.session_id = s.id
					GROUP BY s.id
					ORDER BY ${orderCol} DESC
				`;
				const rows = handle.db.query(sql).all() as Array<
					Record<string, unknown>
				>;
				for (const row of rows) {
					const sessionId = textOrNull(row.id);
					if (!sessionId) continue;
					const title = textOrNull(row.title);
					const cwd = normalizedCwd(row.directory ?? row.cwd);
					const createdTs = timestampMs(row.time_created);
					const updatedTs =
						timestampMs(row.last_msg_time) ??
						timestampMs(row.time_updated) ??
						createdTs;
					const sub = parseKiloSubagentMeta(row, title);
					byId.set(sessionId, {
						sessionId,
						harness: "kilo",
						filePath: dbPath,
						mtimeMs: Math.max(fileMtimeMs, updatedTs ?? 0),
						sizeBytes,
						startedAt: createdTs ?? updatedTs,
						sourceKind: "opencode",
						...(cwd ? { cwd } : {}),
						...(title ? { title } : {}),
						...(sub.isSubagent ? { isSubagent: true } : {}),
						...(sub.parentSessionId
							? { parentSessionId: sub.parentSessionId }
							: {}),
						...(sub.subagentRole ? { subagentRole: sub.subagentRole } : {}),
						...(sub.subagentType ? { subagentType: sub.subagentType } : {}),
					});
				}
			} finally {
				handle.close();
			}
		} catch {
			// skip malformed db
		}
	}

	const legacyItems = await discoverClineFamilySessions(
		KILO_LEGACY_CONFIG,
		paths,
	);
	for (const item of legacyItems) {
		if (!byId.has(item.sessionId)) {
			byId.set(item.sessionId, item);
		}
	}

	return Array.from(byId.values()).sort(
		(a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0),
	);
}

export function readKiloCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entriesById = new Map<string, CatalogMetadataEntry>();
	const warnings: string[] = [];

	for (const dbPath of getKiloDbPaths(paths)) {
		if (options?.targetFiles && !options.targetFiles.has(dbPath)) continue;
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const schema = detectKiloTables(handle.db);
				if (!schema) continue;
				const rows = handle.db
					.query(`SELECT * FROM ${schema.sessionTable}`)
					.all() as Array<Record<string, unknown>>;
				for (const row of rows) {
					const sessionId = textOrNull(row.id);
					if (!sessionId) continue;
					if (
						options?.targetSessionIds &&
						!options.targetSessionIds.has(sessionId)
					) {
						continue;
					}
					const title = textOrNull(row.title);
					const cwd = normalizedCwd(row.directory ?? row.cwd);
					const createdTs = timestampMs(row.time_created);
					const sub = parseKiloSubagentMeta(row, title);
					entriesById.set(sessionId, {
						sessionId,
						title,
						cwd,
						startedAt: createdTs,
						source: { kind: "opencode", path: dbPath },
						...(sub.isSubagent ? { isSubagent: true } : {}),
						...(sub.parentSessionId
							? { parentSessionId: sub.parentSessionId }
							: {}),
						...(sub.subagentRole ? { subagentRole: sub.subagentRole } : {}),
						...(sub.subagentType ? { subagentType: sub.subagentType } : {}),
					});
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			warnings.push(`Kilo: failed to read ${dbPath} (${String(error)})`);
		}
	}

	const legacyRoots = getClineFamilyRoots(KILO_LEGACY_CONFIG, paths);
	for (const historyFile of findClineFamilyTaskHistoryFiles(legacyRoots)) {
		if (options?.targetFiles && !options.targetFiles.has(historyFile)) {
			continue;
		}
		try {
			const parsed: unknown = JSON.parse(readFileSync(historyFile, "utf-8"));
			if (!Array.isArray(parsed)) continue;
			for (const raw of parsed) {
				const item = objectOrEmpty(raw);
				const sid = textOrNull(item.id);
				if (!sid || entriesById.has(sid)) continue;
				if (options?.targetSessionIds && !options.targetSessionIds.has(sid)) {
					continue;
				}
				entriesById.set(sid, {
					sessionId: sid,
					title: textOrNull(item.task),
					cwd: normalizedCwd(item.cwdOnTaskInitialization),
					startedAt: timestampMs(item.ts),
					source: { kind: "file", path: historyFile },
				});
			}
		} catch (error) {
			warnings.push(`Kilo: failed to read ${historyFile} (${String(error)})`);
		}
	}

	return {
		entries: Array.from(entriesById.values()),
		warnings,
	};
}
