import {
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	statSync,
} from "node:fs";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import {
	defaultPlatformPathService,
	type PlatformPathService,
} from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import {
	normalizedCwd,
	objectOrEmpty,
	readJsonlFileSync,
	textOrNull,
	walkFiles,
} from "../../util";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";

export interface CodexSubagentMeta {
	isSubagent: boolean;
	isReview: boolean;
	parentSessionId: string | null;
	subagentRole: string | null;
	subagentType: string | null;
	agentNickname: string | null;
	agentPath: string | null;
}

const REVIEW_SUBAGENT_TYPES = new Set([
	"guardian",
	"guardian_review",
	"review",
]);

/**
 * Extracts normalized subagent metadata from a Codex `session_meta` payload.
 * Forked user chats (`forked_from_id` with `source: "vscode"` / `thread_source: "user"`)
 * are not treated as subagents.
 */
export function parseCodexSubagentMeta(
	payload: Record<string, unknown>,
): CodexSubagentMeta {
	const source = payload.source;
	const sourceObj = objectOrEmpty(source);
	const rawSubagent = sourceObj.subagent;
	const subagentObj = objectOrEmpty(rawSubagent);
	const threadSpawn = objectOrEmpty(subagentObj.thread_spawn);
	const threadSource = textOrNull(payload.thread_source);

	const hasSubagentObject =
		typeof rawSubagent === "object" &&
		rawSubagent !== null &&
		!Array.isArray(rawSubagent) &&
		Object.keys(subagentObj).length > 0;
	const hasSubagentString =
		typeof rawSubagent === "string" && rawSubagent.trim().length > 0;
	const isSubagent =
		hasSubagentObject ||
		hasSubagentString ||
		threadSource === "subagent" ||
		threadSource === "guardian_review";

	if (!isSubagent) {
		return {
			isSubagent: false,
			isReview: false,
			parentSessionId: null,
			subagentRole: null,
			subagentType: null,
			agentNickname: null,
			agentPath: null,
		};
	}

	let subagentType: string | null = null;
	if (hasSubagentString) {
		subagentType = (rawSubagent as string).trim();
	} else if (hasSubagentObject) {
		if ("thread_spawn" in subagentObj) {
			subagentType = "thread_spawn";
		} else {
			subagentType =
				textOrNull(subagentObj.other) ?? Object.keys(subagentObj)[0] ?? null;
		}
	} else if (threadSource) {
		subagentType = threadSource;
	}

	const isReview =
		(subagentType !== null && REVIEW_SUBAGENT_TYPES.has(subagentType)) ||
		threadSource === "guardian_review";

	const idField = textOrNull(payload.id);
	const sessionIdField = textOrNull(payload.session_id);
	const parentSessionId =
		textOrNull(threadSpawn.parent_thread_id) ??
		textOrNull(payload.parent_thread_id) ??
		textOrNull(payload.parent_session_id) ??
		(idField && sessionIdField && idField !== sessionIdField
			? sessionIdField
			: null);

	const agentNickname =
		textOrNull(threadSpawn.agent_nickname) ??
		textOrNull(payload.agent_nickname);
	const agentPath =
		textOrNull(threadSpawn.agent_path) ?? textOrNull(payload.agent_path);
	const subagentRole =
		textOrNull(threadSpawn.agent_role) ??
		textOrNull(payload.agent_role) ??
		agentNickname;

	return {
		isSubagent: true,
		isReview,
		parentSessionId,
		subagentRole,
		subagentType,
		agentNickname,
		agentPath,
	};
}

export function isRollout(name: string): boolean {
	return name.startsWith("rollout-") && /\.jsonl(?:\.zst)?$/u.test(name);
}

function codexFileMatchesSession(
	filePath: string,
	lowerNeedle: string,
): boolean {
	const stem = path
		.basename(filePath)
		.replace(/\.jsonl(?:\.zst)?$/iu, "")
		.toLowerCase();
	return (
		stem === lowerNeedle ||
		stem === `rollout-${lowerNeedle}` ||
		stem.endsWith(`-${lowerNeedle}`) ||
		stem.endsWith(`_${lowerNeedle}`) ||
		stem.includes(`-${lowerNeedle}_`) ||
		stem.startsWith(`rollout-${lowerNeedle}_`)
	);
}

export function getCodexRoots(paths: PlatformPathService): {
	codexHome: string;
	sessionsRoot: string;
	archivedRoot: string;
} {
	const resolved = paths.resolveHarnessPaths("codex");
	const codexHome = resolved[0] ?? path.join(paths.getHomeDir(), ".codex");
	const sessionsRoot = resolved[1] ?? path.join(codexHome, "sessions");
	const archivedRoot = resolved[2] ?? path.join(codexHome, "archived_sessions");
	return { codexHome, sessionsRoot, archivedRoot };
}

export function getCodexRolloutFiles(paths: PlatformPathService): string[] {
	const { sessionsRoot, archivedRoot } = getCodexRoots(paths);
	const files: string[] = [];
	if (existsSync(sessionsRoot)) {
		files.push(...walkFiles(sessionsRoot, (_p, name) => isRollout(name)));
	}
	if (existsSync(archivedRoot)) {
		files.push(...walkFiles(archivedRoot, (_p, name) => isRollout(name)));
	}
	return files.sort(
		(left, right) =>
			path.basename(left).localeCompare(path.basename(right)) ||
			left.localeCompare(right),
	);
}

export function codexSessionFiles(
	sessionId: string,
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const needle = sessionId.toLowerCase();
	if (!needle) return [];
	return getCodexRolloutFiles(paths).filter((filePath) =>
		codexFileMatchesSession(filePath, needle),
	);
}

export function codexSessionFilesBatch(
	sessionIds: ReadonlySet<string>,
	paths: PlatformPathService = defaultPlatformPathService,
): Map<string, string[]> {
	const result = new Map<string, string[]>();
	if (!sessionIds.size) return result;
	const needles: Array<{ id: string; lower: string }> = [];
	for (const id of sessionIds) {
		if (id) needles.push({ id, lower: id.toLowerCase() });
	}
	for (const filePath of getCodexRolloutFiles(paths)) {
		for (const needle of needles) {
			if (!codexFileMatchesSession(filePath, needle.lower)) continue;
			const list = result.get(needle.id) ?? [];
			list.push(filePath);
			result.set(needle.id, list);
		}
	}
	return result;
}

function readCodexSessionMetaHeader(filePath: string): {
	sessionId?: string;
	cwd?: string;
} | null {
	try {
		let headText = "";
		if (filePath.endsWith(".zst")) {
			headText = zstdDecompressSync(readFileSync(filePath)).toString("utf8");
		} else {
			const fd = openSync(filePath, "r");
			try {
				const buf = Buffer.alloc(65536);
				const bytesRead = readSync(fd, buf, 0, buf.length, 0);
				headText = buf.subarray(0, bytesRead).toString("utf8");
			} finally {
				closeSync(fd);
			}
		}
		let start = 0;
		for (let lineIdx = 0; lineIdx < 25 && start < headText.length; lineIdx++) {
			const nl = headText.indexOf("\n", start);
			const rawLine =
				nl === -1 ? headText.slice(start) : headText.slice(start, nl);
			start = nl === -1 ? headText.length : nl + 1;
			const trimmed = rawLine.trim();
			if (!trimmed?.includes("session_meta")) continue;
			const parsed = JSON.parse(trimmed) as Record<string, unknown>;
			if (parsed.type !== "session_meta") continue;
			const payload = (parsed.payload ?? {}) as Record<string, unknown>;
			const metaId = (payload.id ?? payload.session_id) as string | undefined;
			const cwd = typeof payload.cwd === "string" ? payload.cwd : undefined;
			return { sessionId: metaId, cwd };
		}
	} catch {}
	return null;
}

export async function discoverCodexSessions(
	paths: PlatformPathService,
	knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): Promise<SessionDiscoveryItem[]> {
	const files = getCodexRolloutFiles(paths);
	const sessionMap = new Map<string, SessionDiscoveryItem>();

	for (const filePath of files) {
		try {
			const stat = statSync(filePath);
			const known = knownStamps?.get(filePath);
			if (
				known &&
				known.mtimeMs === stat.mtimeMs &&
				known.sizeBytes === stat.size
			) {
				const existing = sessionMap.get(known.sessionId);
				if (!existing || stat.mtimeMs > existing.mtimeMs) {
					sessionMap.set(known.sessionId, {
						sessionId: known.sessionId,
						harness: "codex",
						filePath,
						mtimeMs: stat.mtimeMs,
						sizeBytes: stat.size,
						cwd: known.cwd ?? null,
					});
				}
				continue;
			}

			// Session ID is derived from filename rollout-<timestamp>-<sessionId>...
			// or read from session_meta
			const base = path.basename(filePath).replace(/\.jsonl(?:\.zst)?$/u, "");
			const fallbackId = base;

			let sessionId = fallbackId;
			let cwd: string | null = null;

			const headerMeta = readCodexSessionMetaHeader(filePath);
			if (headerMeta) {
				if (headerMeta.sessionId) sessionId = headerMeta.sessionId;
				if (headerMeta.cwd) cwd = headerMeta.cwd;
			} else {
				try {
					const events = readJsonlFileSync(filePath);
					const meta = events
						.map(objectOrEmpty)
						.find((e) => e.type === "session_meta");
					if (meta) {
						const payload = objectOrEmpty(meta.payload);
						const metaId =
							textOrNull(payload.id) ?? textOrNull(payload.session_id);
						if (metaId) sessionId = metaId;
						if (typeof payload.cwd === "string") cwd = payload.cwd;
					}
				} catch {
					// Fallback to filename
				}
			}

			const existing = sessionMap.get(sessionId);
			if (!existing || stat.mtimeMs > existing.mtimeMs) {
				sessionMap.set(sessionId, {
					sessionId,
					harness: "codex",
					filePath,
					mtimeMs: stat.mtimeMs,
					sizeBytes: stat.size,
					cwd,
				});
			}
		} catch {
			// skip unreadable file
		}
	}

	return Array.from(sessionMap.values());
}

function resolveRolloutPath(resolved: string): string {
	if (existsSync(resolved)) return resolved;
	for (const suffix of [".zst", ".zstd"]) {
		const candidate = `${resolved}${suffix}`;
		if (existsSync(candidate)) return candidate;
	}
	return resolved;
}

export function formatCodexSubagentTitle(meta: {
	subagentRole?: string | null;
	subagentType?: string | null;
	isReview?: boolean;
}): string {
	if (
		meta.subagentType === "guardian" ||
		meta.subagentType === "guardian_review"
	) {
		return "Guardian review";
	}
	if (meta.isReview) return "Review subagent";
	if (meta.subagentType === "memory_consolidation") {
		return "Memory consolidation";
	}
	if (meta.subagentRole) return `Subagent: ${meta.subagentRole}`;
	if (
		meta.subagentType &&
		meta.subagentType !== "subagent" &&
		meta.subagentType !== "thread_spawn"
	) {
		return `Subagent: ${meta.subagentType}`;
	}
	return "Subagent";
}

export function readCodexCatalogMetadata(
	paths: PlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const titleOverrides = new Map<string, string>();
	const warnings: string[] = [];
	const { codexHome } = getCodexRoots(paths);
	let stateDbs: string[] = [];
	try {
		stateDbs = readdirSync(codexHome).filter((name) =>
			/^state_.*\.sqlite$/u.test(name),
		);
	} catch {}

	const databases = [
		...stateDbs,
		...(() => {
			const nested = path.join(codexHome, "sqlite", "codex-dev.db");
			return existsSync(nested) ? [path.relative(codexHome, nested)] : [];
		})(),
	].map((name) => path.join(codexHome, name));

	const seen = new Set<string>();
	for (const databasePath of databases) {
		if (seen.has(databasePath) || !existsSync(databasePath)) continue;
		seen.add(databasePath);
		try {
			const handle = openSafeReadonlyDatabase(databasePath);
			try {
				const db = handle.db;
				const tables = tablesIn(db);
				if (tables.has("threads")) {
					const rows = db
						.query<
							{
								id: string;
								rollout_path: string | null;
								title: string | null;
								first_user_message: string | null;
								cwd: string | null;
								created_at_ms: number | null;
								thread_source: string | null;
								agent_nickname: string | null;
								agent_path: string | null;
							},
							[]
						>(
							"SELECT id, rollout_path, title, first_user_message, cwd, " +
								"created_at_ms, thread_source, agent_nickname, agent_path " +
								"FROM threads",
						)
						.all();
					for (const row of rows) {
						if (
							options?.targetSessionIds &&
							!options.targetSessionIds.has(row.id)
						) {
							continue;
						}
						const sourcePath = row.rollout_path
							? resolveRolloutPath(path.resolve(row.rollout_path))
							: null;
						const sourceLower = (row.thread_source ?? "").toLowerCase();
						const isReview =
							sourceLower === "guardian_review" ||
							sourceLower === "review" ||
							(row.title ?? "").toLowerCase() === "guardian review";
						const isSubagent =
							sourceLower.includes("subagent") ||
							sourceLower === "guardian_review" ||
							sourceLower === "memory_consolidation" ||
							isReview;
						const subagentRole =
							textOrNull(row.agent_nickname?.trim()) ??
							textOrNull(row.agent_path?.trim());
						const subagentType = isSubagent
							? (textOrNull(row.thread_source?.trim()) ?? "subagent")
							: null;
						const subagentTitle = isSubagent
							? formatCodexSubagentTitle({
									subagentRole,
									subagentType,
									isReview,
								})
							: null;
						const title =
							textOrNull(row.title?.trim()) ??
							textOrNull(row.first_user_message?.trim()) ??
							subagentTitle;
						entries.push({
							sessionId: row.id,
							title,
							cwd: normalizedCwd(row.cwd),
							startedAt:
								typeof row.created_at_ms === "number" &&
								Number.isFinite(row.created_at_ms)
									? row.created_at_ms
									: null,
							isSubagent,
							isReview,
							subagentRole,
							subagentType,
							source: sourcePath ? { kind: "file", path: sourcePath } : null,
						});
					}
				}

				if (tables.has("local_thread_catalog")) {
					const catalogRows = db
						.query<
							{
								thread_id: string;
								display_title: string | null;
							},
							[]
						>(
							"SELECT thread_id, display_title FROM local_thread_catalog " +
								"WHERE display_title IS NOT NULL",
						)
						.all();
					for (const row of catalogRows) {
						if (
							options?.targetSessionIds &&
							!options.targetSessionIds.has(row.thread_id)
						) {
							continue;
						}
						const title = row.display_title?.trim();
						if (title) titleOverrides.set(row.thread_id, title);
					}
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			warnings.push(
				`Codex: could not read session metadata (${String(error)})`,
			);
		}
	}

	return { entries, titleOverrides, warnings };
}
