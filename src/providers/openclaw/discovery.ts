import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	normalizedCwd,
	objectOrEmpty,
	readJsonlFileSync,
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

export interface OpenClawRoots {
	root: string;
	agentsRoot: string;
}

export function getOpenClawRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): OpenClawRoots {
	const resolved = paths.resolveHarnessPaths("openclaw");
	const root = resolved[0] ?? path.join(paths.getHomeDir(), ".openclaw");
	const agentsRoot = resolved[1] ?? path.join(root, "agents");
	return { root, agentsRoot };
}

export function hasCodexSessionsRoot(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	try {
		return paths.resolveHarnessPaths("codex").some((p) => existsSync(p));
	} catch {
		return false;
	}
}

export function isExcludedOpenClawPath(filePath: string): boolean {
	const normalized = filePath.split(path.sep);
	for (let i = 0; i < normalized.length; i++) {
		if (normalized[i] === "codex-home") return true;
		if (normalized[i] === "cli-auth" && normalized[i + 1] === "codex") {
			return true;
		}
	}
	return false;
}

export function isOpenClawSessionFilename(filePath: string): boolean {
	if (isExcludedOpenClawPath(filePath)) return false;
	const base = path.basename(filePath);
	if (base.endsWith(".lock") || base.endsWith(".tmp")) return false;
	return (
		base.endsWith(".jsonl") ||
		base.endsWith(".jsonl.zst") ||
		base.includes(".jsonl.deleted.") ||
		base.includes(".jsonl.reset.") ||
		base.includes(".jsonl.full.bak")
	);
}

export function stripOpenClawSessionFilename(filePath: string): string {
	const base = path.basename(filePath);
	const idx = base.indexOf(".jsonl");
	return idx > 0 ? base.slice(0, idx) : base;
}

export function getOpenClawSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const { agentsRoot } = getOpenClawRoots(paths);
	if (!existsSync(agentsRoot)) return [];

	const files: string[] = [];
	let agentDirs: string[] = [];
	try {
		agentDirs = readdirSync(agentsRoot).sort();
	} catch {
		return [];
	}

	for (const agentName of agentDirs) {
		const agentDir = path.join(agentsRoot, agentName);
		if (isExcludedOpenClawPath(agentDir)) continue;
		const sessionsDir = path.join(agentDir, "sessions");
		if (!existsSync(sessionsDir)) continue;
		const found = walkFiles(sessionsDir, isOpenClawSessionFilename);
		files.push(...found);
	}

	return files.sort();
}

export function isOpenClawAvailable(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	const { root, agentsRoot } = getOpenClawRoots(paths);
	return existsSync(root) && existsSync(agentsRoot);
}

interface SessionsIndexHint {
	cwd: string | null;
	title: string | null;
	model: string | null;
	parentSessionId: string | null;
	isSubagent: boolean;
}

function readSessionsJsonHints(
	sessionsDir: string,
): Map<string, SessionsIndexHint> {
	const hints = new Map<string, SessionsIndexHint>();
	const indexPath = path.join(sessionsDir, "sessions.json");
	if (!existsSync(indexPath)) return hints;
	try {
		const parsed = objectOrEmpty(JSON.parse(readFileSync(indexPath, "utf8")));
		for (const [key, val] of Object.entries(parsed)) {
			const obj = objectOrEmpty(val);
			const sid = textOrNull(obj.sessionId ?? obj.id);
			if (!sid) continue;
			const parentSid = textOrNull(obj.parentSessionId ?? obj.spawnedBy);
			const isSub = Boolean(parentSid || key.includes(":subagent:"));
			hints.set(sid, {
				cwd: normalizedCwd(obj.cwd ?? obj.workspace),
				title: textOrNull(obj.label ?? obj.title ?? obj.name),
				model: textOrNull(obj.model),
				parentSessionId: parentSid,
				isSubagent: isSub,
			});
		}
	} catch {
		// ignore malformed sessions.json
	}
	return hints;
}

export interface OpenClawSessionEntry {
	sessionId: string;
	agentName: string;
	filePath: string;
	allFiles: string[];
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

export function safeReadOpenClawJsonl(filePath: string): {
	rows: unknown[];
	error: string | null;
} {
	try {
		return { rows: readJsonlFileSync(filePath), error: null };
	} catch (err) {
		return {
			rows: [],
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

export function discoverOpenClawEntries(
	paths: PlatformPathService = defaultPlatformPathService,
): OpenClawSessionEntry[] {
	const files = getOpenClawSessionFiles(paths);
	const hintsByDir = new Map<string, Map<string, SessionsIndexHint>>();
	const bySession = new Map<string, OpenClawSessionEntry>();
	const { agentsRoot } = getOpenClawRoots(paths);

	for (const filePath of files) {
		let mtimeMs = 0;
		let fileSize = 0;
		try {
			const st = statSync(filePath);
			mtimeMs = st.mtimeMs;
			fileSize = st.size;
		} catch {
			continue;
		}

		const { rows, error } = safeReadOpenClawJsonl(filePath);
		if (error !== null) {
			continue;
		}
		let sessionId = stripOpenClawSessionFilename(filePath);
		let cwd: string | null = null;
		let startedAt: string | null = null;
		let title: string | null = null;
		let model: string | null = null;
		let parentSessionId: string | null = null;
		let isSubagent = false;

		for (const row of rows) {
			const obj = objectOrEmpty(row);
			const type = textOrNull(obj.type);
			if (type === "session") {
				sessionId = textOrNull(obj.id) ?? sessionId;
				cwd = normalizedCwd(obj.cwd) ?? cwd;
				startedAt = textOrNull(obj.timestamp) ?? startedAt;
				title = textOrNull(obj.title) ?? title;
				parentSessionId =
					textOrNull(obj.parentSessionId ?? obj.parentSession) ??
					parentSessionId;
				if (parentSessionId) isSubagent = true;
			} else if (type === "model_change") {
				model = model ?? textOrNull(obj.modelId ?? obj.model);
			} else if (type === "message") {
				const msg = objectOrEmpty(obj.message ?? obj);
				const role = textOrNull(msg.role);
				if (role === "assistant" && !model) {
					const m = textOrNull(msg.model);
					if (m && m !== "delivery-mirror" && m !== "gateway-injected") {
						model = m;
					}
				} else if (role === "user" && !title) {
					const content =
						typeof msg.content === "string"
							? msg.content
							: Array.isArray(msg.content)
								? msg.content
										.map((b) => textOrNull(objectOrEmpty(b).text) ?? "")
										.join(" ")
								: "";
					const trimmed = content.trim();
					if (trimmed) title = trimmed.slice(0, 80);
				}
			}
		}

		const sessionsDir = path.dirname(filePath);
		let hints = hintsByDir.get(sessionsDir);
		if (!hints) {
			hints = readSessionsJsonHints(sessionsDir);
			hintsByDir.set(sessionsDir, hints);
		}
		const hint = hints.get(sessionId);
		if (hint) {
			cwd = cwd ?? hint.cwd;
			title = hint.title ?? title;
			model = model ?? hint.model;
			parentSessionId = parentSessionId ?? hint.parentSessionId;
			isSubagent = isSubagent || hint.isSubagent;
		}

		const relAgent =
			path.relative(agentsRoot, filePath).split(path.sep)[0] ?? "main";
		const existing = bySession.get(sessionId);
		if (!existing) {
			bySession.set(sessionId, {
				sessionId,
				agentName: relAgent,
				filePath,
				allFiles: [filePath],
				mtimeMs,
				fileSize,
				cwd,
				model,
				title,
				startedAt,
				isSubagent,
				parentSessionId,
				subagentRole: isSubagent ? relAgent : null,
				subagentType: isSubagent ? "subagent" : null,
			});
		} else {
			existing.allFiles.push(filePath);
			existing.fileSize += fileSize;
			if (
				(path.basename(filePath).endsWith(".jsonl") ||
					path.basename(filePath).endsWith(".jsonl.zst")) &&
				!path.basename(existing.filePath).endsWith(".jsonl")
			) {
				existing.filePath = filePath;
			}
			if (mtimeMs > existing.mtimeMs) existing.mtimeMs = mtimeMs;
			existing.cwd = existing.cwd ?? cwd;
			existing.model = existing.model ?? model;
			existing.title = existing.title ?? title;
			existing.startedAt = existing.startedAt ?? startedAt;
			existing.parentSessionId = existing.parentSessionId ?? parentSessionId;
			existing.isSubagent = existing.isSubagent || isSubagent;
		}
	}

	return [...bySession.values()];
}

export function discoverOpenClawSessions(
	paths: PlatformPathService = defaultPlatformPathService,
	_knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): SessionDiscoveryItem[] {
	return discoverOpenClawEntries(paths).map((entry) => ({
		harness: "openclaw",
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

export function findOpenClawEntry(
	paths: PlatformPathService,
	sessionIdOrPath: string,
): OpenClawSessionEntry | null {
	const entries = discoverOpenClawEntries(paths);
	const resolvedTarget = path.resolve(sessionIdOrPath);
	for (const entry of entries) {
		if (
			entry.sessionId === sessionIdOrPath ||
			entry.allFiles.some((f) => path.resolve(f) === resolvedTarget)
		) {
			return entry;
		}
	}
	return null;
}

export function readOpenClawCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries = discoverOpenClawEntries(paths);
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
