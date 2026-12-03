import { existsSync, statSync } from "node:fs";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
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

const CWD_TAG_RE =
	/<current_working_directory>\s*([\s\S]*?)\s*<\/current_working_directory>/i;

export function extractForgeCwdFromContext(
	contextObj: Record<string, unknown>,
): string | null {
	const directCwd =
		normalizedCwd(contextObj.cwd) ?? normalizedCwd(contextObj.working_dir);
	if (directCwd) return directCwd;

	const messages = Array.isArray(contextObj.messages)
		? contextObj.messages
		: [];
	for (const rawItem of messages) {
		const item = objectOrEmpty(rawItem);
		const msg = objectOrEmpty(item.message);
		const textMsg = objectOrEmpty(msg.text);
		const rawContent = objectOrEmpty(textMsg.raw_content);
		const candidate =
			textOrNull(textMsg.content) ??
			textOrNull(rawContent.Text) ??
			textOrNull(item.content);
		if (!candidate) continue;
		const match = candidate.match(CWD_TAG_RE);
		if (match?.[1]) {
			const parsed = normalizedCwd(match[1].trim());
			if (parsed) return parsed;
		}
	}
	return null;
}

export function getForgeDbPaths(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const candidates = new Set<string>();
	for (const root of paths.resolveHarnessPaths("forge")) {
		if (!existsSync(root)) continue;
		try {
			const stat = statSync(root);
			if (stat.isFile()) {
				if (root.endsWith(".db") || root.endsWith(".sqlite")) {
					candidates.add(root);
				}
				continue;
			}
			if (!stat.isDirectory()) continue;
		} catch {
			continue;
		}

		for (const name of [".forge.db", "forge.db"]) {
			const candidate = `${root}/${name}`;
			if (existsSync(candidate)) {
				try {
					if (statSync(candidate).isFile()) {
						candidates.add(candidate);
					}
				} catch {
					// ignore
				}
			}
		}
	}
	return Array.from(candidates).sort();
}

export function parseForgeJson(raw: unknown): Record<string, unknown> {
	if (typeof raw === "string") {
		try {
			return objectOrEmpty(JSON.parse(raw));
		} catch {
			return {};
		}
	}
	return objectOrEmpty(raw);
}

export function discoverForgeSessions(
	paths: PlatformPathService = defaultPlatformPathService,
): SessionDiscoveryItem[] {
	const items: SessionDiscoveryItem[] = [];
	const seenIds = new Set<string>();

	for (const dbPath of getForgeDbPaths(paths)) {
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
				const tables = tablesIn(handle.db);
				if (!tables.has("conversations")) continue;
				const rows = handle.db
					.query(
						"SELECT * FROM conversations ORDER BY updated_at DESC, created_at DESC",
					)
					.all() as Array<Record<string, unknown>>;

				for (const row of rows) {
					const sessionId =
						textOrNull(row.conversation_id) ?? textOrNull(row.id);
					if (!sessionId || seenIds.has(sessionId)) continue;
					seenIds.add(sessionId);

					const contextObj = parseForgeJson(row.context);
					const cwd =
						normalizedCwd(row.cwd) ?? extractForgeCwdFromContext(contextObj);
					const title = textOrNull(row.title);
					const createdTs = timestampMs(row.created_at);
					const updatedTs = timestampMs(row.updated_at) ?? createdTs;

					items.push({
						sessionId,
						harness: "forge",
						filePath: dbPath,
						mtimeMs: Math.max(fileMtimeMs, updatedTs ?? 0),
						sizeBytes,
						startedAt: createdTs ?? updatedTs,
						...(cwd ? { cwd } : {}),
						...(title ? { title } : {}),
					});
				}
			} finally {
				handle.close();
			}
		} catch {
			// skip malformed db
		}
	}

	return items.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function readForgeCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const seenIds = new Set<string>();
	const warnings: string[] = [];

	for (const dbPath of getForgeDbPaths(paths)) {
		if (options?.targetFiles && !options.targetFiles.has(dbPath)) continue;
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const tables = tablesIn(handle.db);
				if (!tables.has("conversations")) continue;
				const rows = handle.db
					.query("SELECT * FROM conversations")
					.all() as Array<Record<string, unknown>>;
				for (const row of rows) {
					const sessionId =
						textOrNull(row.conversation_id) ?? textOrNull(row.id);
					if (!sessionId || seenIds.has(sessionId)) continue;
					if (
						options?.targetSessionIds &&
						!options.targetSessionIds.has(sessionId)
					) {
						continue;
					}
					seenIds.add(sessionId);
					const contextObj = parseForgeJson(row.context);
					const cwd =
						normalizedCwd(row.cwd) ?? extractForgeCwdFromContext(contextObj);
					entries.push({
						sessionId,
						title: textOrNull(row.title),
						cwd,
						startedAt:
							timestampMs(row.created_at) ?? timestampMs(row.updated_at),
						source: { kind: "file", path: dbPath },
					});
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			warnings.push(`Forge: failed to read ${dbPath} (${String(error)})`);
		}
	}

	return { entries, warnings };
}
