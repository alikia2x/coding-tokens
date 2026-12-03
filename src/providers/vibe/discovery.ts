import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	normalizedCwd,
	objectOrEmpty,
	textOrNull,
	timestampMs,
	walkFiles,
} from "../../util";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";

export interface VibeRoots {
	root: string;
	sessionsRoot: string;
}

export function getVibeRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): VibeRoots {
	const resolved = paths.resolveHarnessPaths("vibe");
	const root = resolved[0] ?? path.join(paths.getHomeDir(), ".vibe");
	const sessionsRoot = resolved[1] ?? path.join(root, "logs", "session");
	return { root, sessionsRoot };
}

export type VibeSessionKind = "unified" | "vibe2" | "vibe1";

export interface VibeDiscoveredSession {
	kind: VibeSessionKind;
	sessionId: string;
	sessionDir: string;
	/** Canonical file path passed to discovery & incremental invalidation */
	filePath: string;
	metaPath: string | null;
	messagesPath: string | null;
	runtimeStatePath: string | null;
	projectionStatePath: string | null;
	currentPath: string | null;
	mtimeMs: number;
	fileSize: number;
	cwd: string | null;
	model: string | null;
	title: string | null;
	startedAt: string | null;
	isSubagent: boolean;
	parentSessionId: string | null;
	subagentRole: string | null;
	subagentType: string | null;
}

function readJsonObject(filePath: string | null): Record<string, unknown> {
	if (!filePath || !existsSync(filePath)) return {};
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8"));
		return objectOrEmpty(parsed);
	} catch {
		return {};
	}
}

function stripSessionPrefix(name: string): string {
	const base = name.replace(/\.json$/i, "");
	return base.startsWith("session_") ? base.slice("session_".length) : base;
}

function parseMetaFields(
	meta: Record<string, unknown>,
	runtime: Record<string, unknown>,
) {
	const env = objectOrEmpty(meta.environment);
	const git = objectOrEmpty(meta.git);
	const config = objectOrEmpty(meta.config);
	const activeModel = objectOrEmpty(config.active_model);
	const identity = objectOrEmpty(runtime.identity);

	const cwd = normalizedCwd(
		meta.working_directory ??
			meta.cwd ??
			env.working_directory ??
			env.cwd ??
			git.root ??
			runtime.cwd,
	);
	const model = textOrNull(
		meta.model ??
			meta.active_model ??
			config.active_model_name ??
			activeModel.name ??
			activeModel.model ??
			runtime.model,
	);
	const title = textOrNull(meta.title ?? meta.name ?? runtime.title);
	const startedAt = textOrNull(
		meta.start_time ?? meta.started_at ?? meta.created_at ?? runtime.created_at,
	);

	const parentSessionId = textOrNull(
		meta.parent_session_id ??
			meta.parentSessionId ??
			(identity.kind === "subagent" ? identity.parent_session_id : null) ??
			identity.parent_session_id ??
			runtime.parent_session_id,
	);
	const isSubagent = Boolean(
		parentSessionId ||
			meta.is_subagent === true ||
			identity.kind === "subagent",
	);
	const subagentRole = textOrNull(
		meta.agent_name ??
			meta.subagent_role ??
			identity.agent_name ??
			identity.role,
	);
	const subagentType = textOrNull(
		meta.agent_type ??
			meta.subagent_type ??
			identity.agent_type ??
			(isSubagent ? "subagent" : null),
	);

	return {
		sessionId: textOrNull(
			meta.session_id ?? meta.sessionId ?? identity.session_id,
		),
		cwd,
		model,
		title,
		startedAt,
		isSubagent,
		parentSessionId,
		subagentRole,
		subagentType,
	};
}

function computeDirStats(files: string[]): {
	mtimeMs: number;
	fileSize: number;
} {
	let maxMtime = 0;
	let totalSize = 0;
	for (const file of files) {
		try {
			const st = statSync(file);
			if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
			totalSize += st.size;
		} catch {
			// ignore vanished file
		}
	}
	return { mtimeMs: maxMtime, fileSize: totalSize };
}

export function discoverVibeSessionEntries(
	paths: PlatformPathService = defaultPlatformPathService,
): VibeDiscoveredSession[] {
	const { sessionsRoot } = getVibeRoots(paths);
	if (!existsSync(sessionsRoot)) return [];

	const results: VibeDiscoveredSession[] = [];
	const seenSessionIds = new Set<string>();

	let topEntries: string[] = [];
	try {
		topEntries = readdirSync(sessionsRoot);
	} catch {
		return [];
	}

	// 1. Unified store: <sessionsRoot>/unified/<sid>/
	const unifiedRoot = path.join(sessionsRoot, "unified");
	if (existsSync(unifiedRoot)) {
		let unifiedDirs: string[] = [];
		try {
			unifiedDirs = readdirSync(unifiedRoot);
		} catch {
			unifiedDirs = [];
		}
		for (const dirName of unifiedDirs.sort()) {
			const sessionDir = path.join(unifiedRoot, dirName);
			try {
				if (!statSync(sessionDir).isDirectory()) continue;
			} catch {
				continue;
			}
			const currentPath = path.join(sessionDir, "CURRENT");
			const metaPath = path.join(sessionDir, "meta.json");
			const runtimeStatePath = path.join(sessionDir, "runtime-state.json");
			const projectionStatePath = path.join(
				sessionDir,
				"projection-state.json",
			);
			const hasUnifiedMarkers =
				existsSync(currentPath) ||
				existsSync(projectionStatePath) ||
				existsSync(path.join(sessionDir, "journal")) ||
				existsSync(path.join(sessionDir, "generations"));
			if (!hasUnifiedMarkers) continue;

			const allFiles = walkFiles(sessionDir, () => true);
			if (allFiles.length === 0) continue;
			const stats = computeDirStats(allFiles);
			const canonicalFile = existsSync(currentPath)
				? currentPath
				: existsSync(projectionStatePath)
					? projectionStatePath
					: existsSync(metaPath)
						? metaPath
						: (allFiles[0] ?? currentPath);

			const meta = readJsonObject(metaPath);
			const runtime = readJsonObject(runtimeStatePath);
			const parsed = parseMetaFields(meta, runtime);
			const sessionId = parsed.sessionId ?? dirName;
			seenSessionIds.add(sessionId);

			results.push({
				kind: "unified",
				sessionId,
				sessionDir,
				filePath: canonicalFile,
				metaPath: existsSync(metaPath) ? metaPath : null,
				messagesPath: null,
				runtimeStatePath: existsSync(runtimeStatePath)
					? runtimeStatePath
					: null,
				projectionStatePath: existsSync(projectionStatePath)
					? projectionStatePath
					: null,
				currentPath: existsSync(currentPath) ? currentPath : null,
				mtimeMs: stats.mtimeMs,
				fileSize: stats.fileSize,
				cwd: parsed.cwd,
				model: parsed.model,
				title: parsed.title,
				startedAt: parsed.startedAt,
				isSubagent: parsed.isSubagent,
				parentSessionId: parsed.parentSessionId,
				subagentRole: parsed.subagentRole,
				subagentType: parsed.subagentType,
			});
		}
	}

	// 2. Vibe 2.x directories: <sessionsRoot>/session_*/(meta.json + messages.jsonl)
	for (const entryName of [...topEntries].sort()) {
		if (entryName === "unified") continue;
		const fullPath = path.join(sessionsRoot, entryName);
		let st: ReturnType<typeof statSync>;
		try {
			st = statSync(fullPath);
		} catch {
			continue;
		}
		if (st.isDirectory()) {
			const metaPath = path.join(fullPath, "meta.json");
			const messagesPath = path.join(fullPath, "messages.jsonl");
			if (!existsSync(metaPath) && !existsSync(messagesPath)) continue;

			const files: string[] = [];
			if (existsSync(metaPath)) files.push(metaPath);
			if (existsSync(messagesPath)) files.push(messagesPath);
			const stats = computeDirStats(files);
			const meta = readJsonObject(metaPath);
			const parsed = parseMetaFields(meta, {});
			const sessionId = parsed.sessionId ?? stripSessionPrefix(entryName);
			if (seenSessionIds.has(sessionId)) continue;
			seenSessionIds.add(sessionId);

			results.push({
				kind: "vibe2",
				sessionId,
				sessionDir: fullPath,
				filePath: existsSync(messagesPath) ? messagesPath : metaPath,
				metaPath: existsSync(metaPath) ? metaPath : null,
				messagesPath: existsSync(messagesPath) ? messagesPath : null,
				runtimeStatePath: null,
				projectionStatePath: null,
				currentPath: null,
				mtimeMs: stats.mtimeMs,
				fileSize: stats.fileSize,
				cwd: parsed.cwd,
				model: parsed.model,
				title: parsed.title,
				startedAt: parsed.startedAt,
				isSubagent: parsed.isSubagent,
				parentSessionId: parsed.parentSessionId,
				subagentRole: parsed.subagentRole,
				subagentType: parsed.subagentType,
			});
		} else if (
			st.isFile() &&
			entryName.endsWith(".json") &&
			entryName.startsWith("session_")
		) {
			// 3. Legacy Vibe 1.x flat JSON: <sessionsRoot>/session_*.json
			const root = readJsonObject(fullPath);
			const metadata = objectOrEmpty(root.metadata);
			const parsed = parseMetaFields(metadata, {});
			const sessionId = parsed.sessionId ?? stripSessionPrefix(entryName);
			if (seenSessionIds.has(sessionId)) continue;
			seenSessionIds.add(sessionId);

			results.push({
				kind: "vibe1",
				sessionId,
				sessionDir: sessionsRoot,
				filePath: fullPath,
				metaPath: null,
				messagesPath: null,
				runtimeStatePath: null,
				projectionStatePath: null,
				currentPath: null,
				mtimeMs: st.mtimeMs,
				fileSize: st.size,
				cwd: parsed.cwd,
				model: parsed.model,
				title: parsed.title,
				startedAt: parsed.startedAt,
				isSubagent: parsed.isSubagent,
				parentSessionId: parsed.parentSessionId,
				subagentRole: parsed.subagentRole,
				subagentType: parsed.subagentType,
			});
		}
	}

	return results;
}

export function getVibeAllFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const { sessionsRoot } = getVibeRoots(paths);
	if (!existsSync(sessionsRoot)) return [];
	return walkFiles(sessionsRoot, (filePath) => {
		const base = path.basename(filePath);
		return (
			base === "CURRENT" || base.endsWith(".json") || base.endsWith(".jsonl")
		);
	});
}

export function isVibeAvailable(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	const { root, sessionsRoot } = getVibeRoots(paths);
	return existsSync(root) && existsSync(sessionsRoot);
}

export function discoverVibeSessions(
	paths: PlatformPathService = defaultPlatformPathService,
	_knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): SessionDiscoveryItem[] {
	const entries = discoverVibeSessionEntries(paths);
	return entries.map((entry) => ({
		harness: "vibe",
		sessionId: entry.sessionId,
		filePath: entry.filePath,
		mtimeMs: entry.mtimeMs,
		sizeBytes: entry.fileSize,
		cwd: entry.cwd,
		title: entry.title,
		startedAt: timestampMs(entry.startedAt),
		isSubagent: entry.isSubagent,
		parentSessionId: entry.parentSessionId,
		subagentRole: entry.subagentRole,
		subagentType: entry.subagentType,
	}));
}

export function findVibeSessionEntry(
	paths: PlatformPathService,
	target: string,
): VibeDiscoveredSession | null {
	const entries = discoverVibeSessionEntries(paths);
	const resolvedTarget = path.resolve(target);
	for (const entry of entries) {
		if (
			entry.sessionId === target ||
			path.resolve(entry.filePath) === resolvedTarget ||
			path.resolve(entry.sessionDir) === resolvedTarget
		) {
			return entry;
		}
	}
	return null;
}

export function formatVibeSubagentTitle(meta: {
	title?: string | null;
	subagentRole?: string | null;
	subagentType?: string | null;
	sessionId?: string | null;
}): string {
	const role = textOrNull(meta.subagentRole);
	const base =
		textOrNull(meta.title) ?? textOrNull(meta.sessionId) ?? "Subagent";
	if (role && !base.toLowerCase().includes(role.toLowerCase())) {
		return `${role} - ${base}`;
	}
	return base;
}

export function readVibeCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries = discoverVibeSessionEntries(paths);
	const targetIds = options?.targetSessionIds;
	const catalogEntries: CatalogMetadataEntry[] = [];
	for (const entry of entries) {
		if (targetIds && !targetIds.has(entry.sessionId)) continue;
		catalogEntries.push({
			sessionId: entry.sessionId,
			title: entry.title,
			cwd: entry.cwd,
			startedAt: timestampMs(entry.startedAt),
			isSubagent: entry.isSubagent,
			parentSessionId: entry.parentSessionId,
			subagentRole: entry.subagentRole,
			subagentType: entry.subagentType,
			source: { kind: "file", path: entry.filePath },
		});
	}
	return { entries: catalogEntries, warnings: [] };
}
