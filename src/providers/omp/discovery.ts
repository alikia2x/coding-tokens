import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	objectOrEmpty,
	parseJsonl,
	textOrNull,
	timestampMs,
	walkFiles,
} from "../../util";
import {
	formatPiFamilySubagentTitle,
	type PiHeaderMetadata,
	parsePiFileMetadata,
} from "../pi/parser";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";

export interface OmpRoots {
	root: string;
	sessionsRoot: string;
}

export function getOmpRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): OmpRoots {
	const resolved = paths.resolveHarnessPaths("omp");
	const root = resolved[0] ?? path.join(paths.getHomeDir(), ".omp", "agent");
	const sessionsRoot = resolved[1] ?? path.join(root, "sessions");
	return { root, sessionsRoot };
}

export function getOmpSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const { sessionsRoot } = getOmpRoots(paths);
	if (!existsSync(sessionsRoot)) return [];
	return walkFiles(sessionsRoot, (filePath) => filePath.endsWith(".jsonl"));
}

export function isOmpAvailable(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	const { root, sessionsRoot } = getOmpRoots(paths);
	return existsSync(root) && existsSync(sessionsRoot);
}

export interface OmpPathContext {
	forcedIsSubagent: boolean;
	forcedParentSessionId: string | null;
	forcedSubagentRole: string | null;
}

function readHeaderSessionId(
	jsonlPath: string,
	cache: Map<string, string | null>,
): string | null {
	if (cache.has(jsonlPath)) return cache.get(jsonlPath) ?? null;
	let id: string | null = null;
	if (existsSync(jsonlPath)) {
		try {
			const head = readFileSync(jsonlPath, "utf8").slice(0, 8192);
			for (const line of parseJsonl(head)) {
				const obj = objectOrEmpty(line);
				if (textOrNull(obj.type) === "session") {
					id = textOrNull(obj.id);
					break;
				}
			}
		} catch {
			id = null;
		}
	}
	cache.set(jsonlPath, id);
	return id;
}

function stripParentDirUuid(dirName: string): string {
	const idx = dirName.indexOf("_");
	if (idx > 0 && idx < dirName.length - 1) {
		return dirName.slice(idx + 1);
	}
	return dirName;
}

function inferRoleFromSubagentFilename(filePath: string): string | null {
	const stem = path.basename(filePath, ".jsonl").trim();
	if (!stem) return null;
	if (stem.startsWith("__advisor.")) {
		return stem.slice("__advisor.".length) || stem;
	}
	return stem;
}

export function resolveOmpPathContext(
	filePath: string,
	sessionsRoot: string,
	parentCache: Map<string, string | null>,
): OmpPathContext {
	const rel = path.relative(path.resolve(sessionsRoot), path.resolve(filePath));
	const parts = rel.split(path.sep).filter(Boolean);
	// Top-level: <encoded-cwd>/<file>.jsonl -> parts.length === 2
	// Subagent:  <encoded-cwd>/<sessionDir>/<AgentName>.jsonl -> parts.length >= 3
	if (parts.length < 3) {
		return {
			forcedIsSubagent: false,
			forcedParentSessionId: null,
			forcedSubagentRole: null,
		};
	}

	const sessionDir = path.dirname(path.resolve(filePath));
	const siblingParentJsonl = `${sessionDir}.jsonl`;
	const headerParentId = readHeaderSessionId(siblingParentJsonl, parentCache);
	const fallbackParentId = stripParentDirUuid(path.basename(sessionDir));

	return {
		forcedIsSubagent: true,
		forcedParentSessionId: headerParentId ?? fallbackParentId,
		forcedSubagentRole: inferRoleFromSubagentFilename(filePath),
	};
}

export interface OmpDiscoveredEntry {
	filePath: string;
	context: OmpPathContext;
	meta: PiHeaderMetadata;
}

export function discoverOmpEntries(
	paths: PlatformPathService = defaultPlatformPathService,
): OmpDiscoveredEntry[] {
	const { sessionsRoot } = getOmpRoots(paths);
	const files = getOmpSessionFiles(paths);
	const parentCache = new Map<string, string | null>();
	const bySessionId = new Map<string, OmpDiscoveredEntry>();

	for (const filePath of files) {
		const context = resolveOmpPathContext(filePath, sessionsRoot, parentCache);
		const meta = parsePiFileMetadata(filePath, {
			forcedIsSubagent: context.forcedIsSubagent,
			forcedParentSessionId: context.forcedParentSessionId,
			forcedSubagentRole: context.forcedSubagentRole,
			parentCache,
		});
		if (!meta) continue;
		const existing = bySessionId.get(meta.sessionId);
		if (!existing || meta.mtimeMs > existing.meta.mtimeMs) {
			bySessionId.set(meta.sessionId, { filePath, context, meta });
		}
	}

	return [...bySessionId.values()];
}

export function discoverOmpSessions(
	paths: PlatformPathService = defaultPlatformPathService,
	_knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): SessionDiscoveryItem[] {
	return discoverOmpEntries(paths).map(({ filePath, meta }) => ({
		harness: "omp",
		sessionId: meta.sessionId,
		filePath,
		mtimeMs: meta.mtimeMs,
		sizeBytes: meta.fileSize,
		cwd: meta.cwd,
		title: meta.title,
		startedAt: timestampMs(meta.startedAt),
		isSubagent: meta.isSubagent,
		parentSessionId: meta.parentSessionId,
		subagentRole: meta.subagentRole,
		subagentType: meta.subagentType,
	}));
}

export function findOmpEntryForSession(
	paths: PlatformPathService,
	sessionIdOrPath: string,
): OmpDiscoveredEntry | null {
	const entries = discoverOmpEntries(paths);
	const resolvedTarget = path.resolve(sessionIdOrPath);
	for (const entry of entries) {
		if (
			entry.meta.sessionId === sessionIdOrPath ||
			path.resolve(entry.filePath) === resolvedTarget
		) {
			return entry;
		}
	}
	return null;
}

export function formatOmpSubagentTitle(meta: {
	title?: string | null;
	subagentRole?: string | null;
	subagentType?: string | null;
	sessionId?: string | null;
}): string {
	return formatPiFamilySubagentTitle(meta);
}

export function readOmpCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries = discoverOmpEntries(paths);
	const targetIds = options?.targetSessionIds;
	const catalogEntries: CatalogMetadataEntry[] = [];
	for (const { filePath, meta } of entries) {
		if (targetIds && !targetIds.has(meta.sessionId)) continue;
		catalogEntries.push({
			sessionId: meta.sessionId,
			title: meta.title,
			cwd: meta.cwd,
			startedAt: timestampMs(meta.startedAt),
			isSubagent: meta.isSubagent,
			parentSessionId: meta.parentSessionId,
			subagentRole: meta.subagentRole,
			subagentType: meta.subagentType,
			source: { kind: "file", path: filePath },
		});
	}
	return { entries: catalogEntries, warnings: [] };
}
