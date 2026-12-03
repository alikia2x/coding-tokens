import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import {
	normalizedCwd,
	objectOrEmpty,
	readJsonlFileSync,
	textOrNull,
	timestampMs,
} from "../../util";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";

export interface KiroCliFileSession {
	kind: "cli-file";
	sessionId: string;
	jsonPath: string;
	jsonlPath: string | null;
	cwd: string | null;
	title: string | null;
	startedAt: number | null;
	mtimeMs: number;
	sizeBytes: number;
}

export interface KiroIdeSessionDir {
	kind: "ide-dir";
	sessionId: string;
	sessionJsonPath: string | null;
	messagesPath: string | null;
	dirPath: string;
	cwd: string | null;
	title: string | null;
	startedAt: number | null;
	mtimeMs: number;
	sizeBytes: number;
}

export interface KiroIdeWorkspaceSession {
	kind: "ide-workspace";
	sessionId: string;
	filePath: string;
	cwd: string | null;
	title: string | null;
	startedAt: number | null;
	mtimeMs: number;
	sizeBytes: number;
}

export interface KiroSqliteSessionEntry {
	kind: "sqlite";
	sessionId: string;
	dbPath: string;
	cwd: string | null;
	title: string | null;
	startedAt: number | null;
	mtimeMs: number;
	sizeBytes: number;
	valueJson: string;
}

export type KiroDiscoveredSource =
	| KiroCliFileSession
	| KiroIdeSessionDir
	| KiroIdeWorkspaceSession
	| KiroSqliteSessionEntry;

export function parseKiroJsonSafe(filePath: string): Record<string, unknown> {
	try {
		return objectOrEmpty(JSON.parse(readFileSync(filePath, "utf-8")));
	} catch {
		return {};
	}
}

export function getKiroSqliteDbPaths(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const dbPaths = new Set<string>();
	for (const root of paths.resolveHarnessPaths("kiro")) {
		if (!existsSync(root)) continue;
		try {
			const stat = statSync(root);
			if (stat.isFile() && root.endsWith(".sqlite3")) {
				dbPaths.add(path.resolve(root));
				continue;
			}
			if (!stat.isDirectory()) continue;
		} catch {
			continue;
		}

		for (const candidate of [
			path.join(root, "data.sqlite3"),
			path.join(root, "kiro-cli", "data.sqlite3"),
		]) {
			if (existsSync(candidate)) {
				try {
					if (statSync(candidate).isFile()) {
						dbPaths.add(path.resolve(candidate));
					}
				} catch {
					// skip
				}
			}
		}
	}
	return Array.from(dbPaths).sort();
}

function getKiroSessionRoots(paths: PlatformPathService): {
	roots: string[];
	sessionDirs: string[];
} {
	const roots = new Set<string>();
	const sessionDirs = new Set<string>();
	for (const resolved of paths.resolveHarnessPaths("kiro")) {
		if (!existsSync(resolved)) continue;
		try {
			if (!statSync(resolved).isDirectory()) continue;
		} catch {
			continue;
		}
		if (path.basename(resolved) === "sessions") {
			sessionDirs.add(path.resolve(resolved));
		} else {
			roots.add(path.resolve(resolved));
			const nestedSessions = path.join(resolved, "sessions");
			if (existsSync(nestedSessions)) {
				try {
					if (statSync(nestedSessions).isDirectory()) {
						sessionDirs.add(path.resolve(nestedSessions));
					}
				} catch {
					// ignore
				}
			}
		}
	}
	return {
		roots: Array.from(roots).sort(),
		sessionDirs: Array.from(sessionDirs).sort(),
	};
}

function fileStats(pathsList: Array<string | null | undefined>): {
	mtimeMs: number;
	sizeBytes: number;
} {
	let bestMtime = 0;
	let totalBytes = 0;
	for (const p of pathsList) {
		if (!p || !existsSync(p)) continue;
		try {
			const st = statSync(p);
			if (st.mtimeMs > bestMtime) bestMtime = st.mtimeMs;
			totalBytes += st.size;
		} catch {
			// skip
		}
	}
	return { mtimeMs: bestMtime, sizeBytes: totalBytes };
}

function collectKiroCliFileSessions(
	sessionDirs: string[],
): KiroCliFileSession[] {
	const results: KiroCliFileSession[] = [];
	const seenPaths = new Set<string>();

	const scanDir = (dir: string) => {
		if (!existsSync(dir)) return;
		let entries: import("node:fs").Dirent[];
		try {
			entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
				a.name.localeCompare(b.name),
			);
		} catch {
			return;
		}
		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
			if (entry.name === "session.json" || entry.name === "sessions.json") {
				continue;
			}
			const jsonPath = path.resolve(path.join(dir, entry.name));
			if (seenPaths.has(jsonPath)) continue;
			seenPaths.add(jsonPath);

			const meta = parseKiroJsonSafe(jsonPath);
			const stem = entry.name.slice(0, -".json".length);
			const candidateJsonl = path.join(dir, `${stem}.jsonl`);
			const jsonlPath = existsSync(candidateJsonl)
				? path.resolve(candidateJsonl)
				: null;

			const sessionId = textOrNull(meta.session_id) ?? stem;
			const cwd = normalizedCwd(meta.cwd);
			const title = textOrNull(meta.title) ?? textOrNull(meta.name);
			const { mtimeMs, sizeBytes } = fileStats([jsonPath, jsonlPath]);
			const startedAt =
				timestampMs(meta.created_at) ??
				timestampMs(meta.updated_at) ??
				(mtimeMs > 0 ? mtimeMs : null);

			results.push({
				kind: "cli-file",
				sessionId,
				jsonPath,
				jsonlPath,
				cwd,
				title,
				startedAt,
				mtimeMs,
				sizeBytes,
			});
		}
	};

	for (const sDir of sessionDirs) {
		scanDir(path.join(sDir, "cli"));
		scanDir(sDir);
	}

	return results;
}

function collectKiroIdeDirSessions(sessionDirs: string[]): KiroIdeSessionDir[] {
	const results: KiroIdeSessionDir[] = [];
	const seenDirs = new Set<string>();

	const checkSessDir = (
		sessDir: string,
		fallbackWorkspaceCwd: string | null,
	) => {
		const resolved = path.resolve(sessDir);
		if (seenDirs.has(resolved)) return;
		const sessionJsonPath = path.join(resolved, "session.json");
		const messagesPath = path.join(resolved, "messages.jsonl");
		const hasJson = existsSync(sessionJsonPath);
		const hasMessages = existsSync(messagesPath);
		if (!hasJson && !hasMessages) return;
		seenDirs.add(resolved);

		const meta = hasJson ? parseKiroJsonSafe(sessionJsonPath) : {};
		const sessionId =
			textOrNull(meta.sessionId) ??
			textOrNull(meta.session_id) ??
			path.basename(resolved);
		const cwd =
			normalizedCwd(meta.workspaceDirectory ?? meta.cwd) ??
			fallbackWorkspaceCwd;
		const title = textOrNull(meta.title) ?? textOrNull(meta.name);
		const { mtimeMs, sizeBytes } = fileStats([
			hasJson ? sessionJsonPath : null,
			hasMessages ? messagesPath : null,
		]);
		let startedAt =
			timestampMs(meta.dateCreated ?? meta.createdAt ?? meta.created_at) ??
			timestampMs(meta.updatedAt ?? meta.updated_at);
		if (startedAt === null && hasMessages) {
			for (const rawRow of readJsonlFileSync(messagesPath)) {
				const row = objectOrEmpty(rawRow);
				const ts = timestampMs(row.timestamp);
				if (ts !== null && (startedAt === null || ts < startedAt)) {
					startedAt = ts;
				}
			}
		}

		results.push({
			kind: "ide-dir",
			sessionId,
			sessionJsonPath: hasJson ? sessionJsonPath : null,
			messagesPath: hasMessages ? messagesPath : null,
			dirPath: resolved,
			cwd,
			title,
			startedAt: startedAt ?? (mtimeMs > 0 ? mtimeMs : null),
			mtimeMs,
			sizeBytes,
		});
	};

	for (const sDir of sessionDirs) {
		let topEntries: import("node:fs").Dirent[];
		try {
			topEntries = readdirSync(sDir, { withFileTypes: true }).sort((a, b) =>
				a.name.localeCompare(b.name),
			);
		} catch {
			continue;
		}
		for (const entry of topEntries) {
			if (!entry.isDirectory()) continue;
			if (entry.name === "cli") continue;
			const full = path.join(sDir, entry.name);
			if (entry.name.startsWith("sess_")) {
				checkSessDir(full, null);
				continue;
			}
			let subEntries: import("node:fs").Dirent[];
			try {
				subEntries = readdirSync(full, { withFileTypes: true }).sort((a, b) =>
					a.name.localeCompare(b.name),
				);
			} catch {
				continue;
			}
			for (const sub of subEntries) {
				if (!sub.isDirectory()) continue;
				if (
					sub.name.startsWith("sess_") ||
					existsSync(path.join(full, sub.name, "session.json")) ||
					existsSync(path.join(full, sub.name, "messages.jsonl"))
				) {
					checkSessDir(path.join(full, sub.name), null);
				}
			}
		}
	}

	return results;
}

function collectKiroWorkspaceSessions(
	roots: string[],
): KiroIdeWorkspaceSession[] {
	const results: KiroIdeWorkspaceSession[] = [];
	const seen = new Set<string>();

	for (const root of roots) {
		const wsRoot = path.join(root, "workspace-sessions");
		if (!existsSync(wsRoot)) continue;
		let wsDirs: import("node:fs").Dirent[];
		try {
			wsDirs = readdirSync(wsRoot, { withFileTypes: true }).sort((a, b) =>
				a.name.localeCompare(b.name),
			);
		} catch {
			continue;
		}
		for (const wsDir of wsDirs) {
			if (!wsDir.isDirectory()) continue;
			const dirPath = path.join(wsRoot, wsDir.name);
			let files: import("node:fs").Dirent[];
			try {
				files = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
					a.name.localeCompare(b.name),
				);
			} catch {
				continue;
			}
			for (const file of files) {
				if (!file.isFile() || !file.name.endsWith(".json")) continue;
				if (file.name === "sessions.json") continue;
				const fullPath = path.resolve(path.join(dirPath, file.name));
				if (seen.has(fullPath)) continue;
				seen.add(fullPath);

				const data = parseKiroJsonSafe(fullPath);
				if (!Array.isArray(data.history)) continue;
				const sessionId =
					textOrNull(data.sessionId) ?? path.basename(fullPath, ".json");
				const cwd = normalizedCwd(data.workspaceDirectory ?? data.cwd);
				const title = textOrNull(data.title);
				const { mtimeMs, sizeBytes } = fileStats([fullPath]);
				const startedAt =
					timestampMs(data.dateCreated ?? data.updatedAt) ??
					(mtimeMs > 0 ? mtimeMs : null);

				results.push({
					kind: "ide-workspace",
					sessionId,
					filePath: fullPath,
					cwd,
					title,
					startedAt,
					mtimeMs,
					sizeBytes,
				});
			}
		}
	}

	return results;
}

function collectKiroSqliteSessions(
	paths: PlatformPathService,
	targetSessionId?: string,
): KiroSqliteSessionEntry[] {
	const results: KiroSqliteSessionEntry[] = [];

	for (const dbPath of getKiroSqliteDbPaths(paths)) {
		const { mtimeMs, sizeBytes } = fileStats([dbPath]);
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const tables = tablesIn(handle.db);
				const tableName = tables.has("conversations_v2")
					? "conversations_v2"
					: tables.has("conversations")
						? "conversations"
						: null;
				if (!tableName) continue;

				const colRows = handle.db
					.query(`PRAGMA table_info(${tableName})`)
					.all() as Array<{ name?: string }>;
				const cols = new Set(
					colRows
						.map((r) => r.name)
						.filter((n): n is string => typeof n === "string" && n.length > 0),
				);
				if (!cols.has("value")) continue;

				const selectCols = [
					cols.has("key") ? "key" : "NULL AS key",
					cols.has("conversation_id")
						? "conversation_id"
						: "NULL AS conversation_id",
					"value",
					cols.has("created_at") ? "created_at" : "NULL AS created_at",
					cols.has("updated_at") ? "updated_at" : "NULL AS updated_at",
				].join(", ");

				const orderClause = cols.has("updated_at")
					? " ORDER BY updated_at DESC"
					: "";
				const sql =
					targetSessionId && cols.has("conversation_id")
						? `SELECT ${selectCols} FROM ${tableName} WHERE conversation_id = ?`
						: `SELECT ${selectCols} FROM ${tableName}${orderClause}`;
				const rows = (
					targetSessionId && cols.has("conversation_id")
						? handle.db.query(sql).all(targetSessionId)
						: handle.db.query(sql).all()
				) as Array<Record<string, unknown>>;

				for (const row of rows) {
					const valueJson =
						typeof row.value === "string"
							? row.value
							: JSON.stringify(row.value ?? {});
					let parsedValue: Record<string, unknown> = {};
					try {
						parsedValue = objectOrEmpty(JSON.parse(valueJson));
					} catch {
						parsedValue = {};
					}

					const sessionId =
						textOrNull(row.conversation_id) ??
						textOrNull(parsedValue.conversation_id);
					if (!sessionId) continue;

					const cwd =
						normalizedCwd(row.key) ??
						normalizedCwd(parsedValue.cwd ?? parsedValue.workspaceDirectory);
					const title =
						textOrNull(parsedValue.title) ??
						textOrNull(parsedValue.latest_summary);
					const createdTs = timestampMs(row.created_at);
					const updatedTs = timestampMs(row.updated_at) ?? createdTs;

					results.push({
						kind: "sqlite",
						sessionId,
						dbPath,
						cwd,
						title,
						startedAt: createdTs ?? updatedTs ?? (mtimeMs > 0 ? mtimeMs : null),
						mtimeMs: Math.max(mtimeMs, updatedTs ?? 0),
						sizeBytes,
						valueJson,
					});
				}
			} finally {
				handle.close();
			}
		} catch {
			// skip malformed db
		}
	}

	return results;
}

export function collectKiroDiscoveredSources(
	paths: PlatformPathService = defaultPlatformPathService,
): KiroDiscoveredSource[] {
	const { roots, sessionDirs } = getKiroSessionRoots(paths);
	const bySessionId = new Map<string, KiroDiscoveredSource>();

	for (const entry of collectKiroCliFileSessions(sessionDirs)) {
		bySessionId.set(entry.sessionId, entry);
	}
	for (const entry of collectKiroIdeDirSessions(sessionDirs)) {
		if (!bySessionId.has(entry.sessionId)) {
			bySessionId.set(entry.sessionId, entry);
		}
	}
	for (const entry of collectKiroWorkspaceSessions(roots)) {
		if (!bySessionId.has(entry.sessionId)) {
			bySessionId.set(entry.sessionId, entry);
		}
	}
	for (const entry of collectKiroSqliteSessions(paths)) {
		if (!bySessionId.has(entry.sessionId)) {
			bySessionId.set(entry.sessionId, entry);
		}
	}

	return Array.from(bySessionId.values()).sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function getKiroAllFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const files = new Set<string>(getKiroSqliteDbPaths(paths));
	for (const src of collectKiroDiscoveredSources(paths)) {
		if (src.kind === "cli-file") {
			files.add(src.jsonPath);
			if (src.jsonlPath) files.add(src.jsonlPath);
		} else if (src.kind === "ide-dir") {
			if (src.sessionJsonPath) files.add(src.sessionJsonPath);
			if (src.messagesPath) files.add(src.messagesPath);
		} else if (src.kind === "ide-workspace") {
			files.add(src.filePath);
		} else if (src.kind === "sqlite") {
			files.add(src.dbPath);
		}
	}
	return Array.from(files).sort();
}

export function kiroSourcePrimaryFile(src: KiroDiscoveredSource): string {
	switch (src.kind) {
		case "cli-file":
			return src.jsonPath;
		case "ide-dir":
			return src.messagesPath ?? src.sessionJsonPath ?? src.dirPath;
		case "ide-workspace":
			return src.filePath;
		case "sqlite":
			return src.dbPath;
	}
}

export function discoverKiroSessions(
	paths: PlatformPathService = defaultPlatformPathService,
): SessionDiscoveryItem[] {
	return collectKiroDiscoveredSources(paths).map((src) => ({
		sessionId: src.sessionId,
		harness: "kiro",
		filePath: kiroSourcePrimaryFile(src),
		mtimeMs: src.mtimeMs,
		sizeBytes: src.sizeBytes,
		startedAt: src.startedAt,
		...(src.cwd ? { cwd: src.cwd } : {}),
		...(src.title ? { title: src.title } : {}),
	}));
}

export function readKiroCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];

	for (const src of collectKiroDiscoveredSources(paths)) {
		const primary = kiroSourcePrimaryFile(src);
		if (options?.targetFiles && !options.targetFiles.has(primary)) {
			if (
				src.kind === "cli-file" &&
				src.jsonlPath &&
				options.targetFiles.has(src.jsonlPath)
			) {
				// match companion file
			} else if (
				src.kind === "ide-dir" &&
				src.sessionJsonPath &&
				options.targetFiles.has(src.sessionJsonPath)
			) {
				// match companion file
			} else {
				continue;
			}
		}
		if (
			options?.targetSessionIds &&
			!options.targetSessionIds.has(src.sessionId)
		) {
			continue;
		}

		entries.push({
			sessionId: src.sessionId,
			title: src.title,
			cwd: src.cwd,
			startedAt: src.startedAt,
			source: { kind: "file", path: primary },
		});
	}

	return { entries, warnings };
}
