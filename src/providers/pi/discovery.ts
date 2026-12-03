import { existsSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { timestampMs, walkFiles } from "../../util";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";
import {
	formatPiFamilySubagentTitle,
	type PiHeaderMetadata,
	parsePiFileMetadata,
} from "./parser";

export interface PiRoots {
	root: string;
	sessionsRoot: string;
}

export function getPiRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): PiRoots {
	const resolved = paths.resolveHarnessPaths("pi");
	const root = resolved[0] ?? path.join(paths.getHomeDir(), ".pi", "agent");
	const sessionsRoot = resolved[1] ?? path.join(root, "sessions");
	return { root, sessionsRoot };
}

export function getPiSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const { sessionsRoot } = getPiRoots(paths);
	if (!existsSync(sessionsRoot)) return [];
	return walkFiles(sessionsRoot, (filePath) => filePath.endsWith(".jsonl"));
}

export function isPiAvailable(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	const { root, sessionsRoot } = getPiRoots(paths);
	return existsSync(root) && existsSync(sessionsRoot);
}

export interface PiDiscoveredEntry {
	filePath: string;
	meta: PiHeaderMetadata;
}

export function discoverPiEntries(
	paths: PlatformPathService = defaultPlatformPathService,
): PiDiscoveredEntry[] {
	const files = getPiSessionFiles(paths);
	const parentCache = new Map<string, string | null>();
	const bySessionId = new Map<string, PiDiscoveredEntry>();

	for (const filePath of files) {
		const meta = parsePiFileMetadata(filePath, { parentCache });
		if (!meta) continue;
		const existing = bySessionId.get(meta.sessionId);
		if (!existing || meta.mtimeMs > existing.meta.mtimeMs) {
			bySessionId.set(meta.sessionId, { filePath, meta });
		}
	}

	return [...bySessionId.values()];
}

export function discoverPiSessions(
	paths: PlatformPathService = defaultPlatformPathService,
	_knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): SessionDiscoveryItem[] {
	return discoverPiEntries(paths).map(({ filePath, meta }) => ({
		harness: "pi",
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

export function findPiFileForSession(
	paths: PlatformPathService,
	sessionIdOrPath: string,
): string | null {
	if (existsSync(sessionIdOrPath) && sessionIdOrPath.endsWith(".jsonl")) {
		return sessionIdOrPath;
	}
	const entries = discoverPiEntries(paths);
	const resolvedTarget = path.resolve(sessionIdOrPath);
	for (const entry of entries) {
		if (
			entry.meta.sessionId === sessionIdOrPath ||
			path.resolve(entry.filePath) === resolvedTarget
		) {
			return entry.filePath;
		}
	}
	return null;
}

export function formatPiSubagentTitle(meta: {
	title?: string | null;
	subagentRole?: string | null;
	subagentType?: string | null;
	sessionId?: string | null;
}): string {
	return formatPiFamilySubagentTitle(meta);
}

export function readPiCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries = discoverPiEntries(paths);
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
