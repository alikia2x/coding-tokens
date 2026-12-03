import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	normalizedCwd,
	objectOrEmpty,
	parseJsonl,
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

export interface MuxRoots {
	root: string;
	sessionsRoot: string;
}

export function getMuxRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): MuxRoots {
	const resolved = paths.resolveHarnessPaths("mux");
	const root = resolved[0] ?? path.join(paths.getHomeDir(), ".mux");
	const sessionsRoot = resolved[1] ?? path.join(root, "sessions");
	return { root, sessionsRoot };
}

export function stripMuxModelPrefix(rawModel: string | null): {
	model: string | null;
	pricingModel: string | null;
} {
	if (!rawModel) return { model: null, pricingModel: null };
	const trimmed = rawModel.trim();
	if (!trimmed) return { model: null, pricingModel: null };
	const colonIdx = trimmed.indexOf(":");
	if (colonIdx > 0 && colonIdx < trimmed.length - 1) {
		const provider = trimmed.slice(0, colonIdx);
		const model = trimmed.slice(colonIdx + 1);
		return { model, pricingModel: `${provider}/${model}` };
	}
	return { model: trimmed, pricingModel: null };
}

export interface MuxSessionEntry {
	sessionId: string;
	sessionDir: string;
	filePath: string;
	usagePath: string | null;
	chatPath: string | null;
	chatArchivePath: string | null;
	metadataPath: string | null;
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

function readJsonObjSafe(filePath: string): Record<string, unknown> {
	if (!existsSync(filePath)) return {};
	try {
		return objectOrEmpty(JSON.parse(readFileSync(filePath, "utf8")));
	} catch {
		return {};
	}
}

function computeMuxDirStats(files: Array<string | null>): {
	mtimeMs: number;
	fileSize: number;
} {
	let mtimeMs = 0;
	let fileSize = 0;
	for (const fp of files) {
		if (!fp || !existsSync(fp)) continue;
		try {
			const st = statSync(fp);
			if (st.mtimeMs > mtimeMs) mtimeMs = st.mtimeMs;
			fileSize += st.size;
		} catch {
			// ignore
		}
	}
	return { mtimeMs, fileSize };
}

function inspectChatHint(chatPath: string | null): {
	title: string | null;
	model: string | null;
	startedAt: string | null;
} {
	if (!chatPath || !existsSync(chatPath)) {
		return { title: null, model: null, startedAt: null };
	}
	let title: string | null = null;
	let model: string | null = null;
	let startedAt: string | null = null;

	try {
		const raw = readFileSync(chatPath, "utf8");
		for (const line of parseJsonl(raw)) {
			const msg = objectOrEmpty(line);
			const role = textOrNull(msg.role);
			const meta = objectOrEmpty(msg.metadata);
			if (!startedAt) {
				const tsRaw = meta.timestamp ?? msg.timestamp ?? msg.createdAt;
				if (typeof tsRaw === "string") startedAt = tsRaw;
				else if (typeof tsRaw === "number" && Number.isFinite(tsRaw)) {
					startedAt = new Date(tsRaw).toISOString();
				}
			}
			if (role === "assistant" && !model) {
				model = stripMuxModelPrefix(textOrNull(meta.model ?? msg.model)).model;
			} else if (role === "user" && !title) {
				const parts = Array.isArray(msg.parts) ? msg.parts : [];
				const partText = parts
					.map((p) => {
						const po = objectOrEmpty(p);
						return textOrNull(po.type) === "text"
							? (textOrNull(po.text) ?? "")
							: "";
					})
					.join(" ")
					.trim();
				const fallbackText = textOrNull(msg.content)?.trim() ?? "";
				const candidate = partText || fallbackText;
				if (candidate) title = candidate.slice(0, 80);
			}
		}
	} catch {
		// ignore
	}

	return { title, model, startedAt };
}

function buildEntryFromDir(
	sessionDir: string,
	options?: { isSubagent?: boolean; parentSessionId?: string | null },
): MuxSessionEntry | null {
	const usagePath = path.join(sessionDir, "session-usage.json");
	const chatPath = path.join(sessionDir, "chat.jsonl");
	const chatArchivePath = path.join(sessionDir, "chat-archive.jsonl");
	const metadataPath = path.join(sessionDir, "metadata.json");

	const hasUsage = existsSync(usagePath);
	const hasChat = existsSync(chatPath);
	const hasArchive = existsSync(chatArchivePath);
	if (!hasUsage && !hasChat && !hasArchive) return null;

	const meta = readJsonObjSafe(metadataPath);
	const usageJson = hasUsage ? readJsonObjSafe(usagePath) : {};
	const stats = computeMuxDirStats([
		hasUsage ? usagePath : null,
		hasChat ? chatPath : null,
		hasArchive ? chatArchivePath : null,
		existsSync(metadataPath) ? metadataPath : null,
	]);

	const sessionId = path.basename(sessionDir);
	const parentFromMeta = textOrNull(
		meta.parentWorkspaceId ?? meta.parentSessionId ?? meta.parent_workspace_id,
	);
	const parentSessionId = parentFromMeta ?? options?.parentSessionId ?? null;
	const isSubagent = Boolean(options?.isSubagent || parentSessionId);
	const subagentRole = textOrNull(meta.agentId ?? meta.agentName ?? meta.name);
	const subagentType = isSubagent
		? (textOrNull(meta.agentType) ?? "subagent")
		: null;

	const cwd = normalizedCwd(meta.projectPath ?? meta.workspacePath ?? meta.cwd);
	const chatHint = inspectChatHint(
		hasChat ? chatPath : hasArchive ? chatArchivePath : null,
	);
	const lastReq = objectOrEmpty(usageJson.lastRequest);
	const lastReqModel = stripMuxModelPrefix(textOrNull(lastReq.model)).model;
	let model = lastReqModel ?? chatHint.model;
	if (!model) {
		const byModel = objectOrEmpty(usageJson.byModel);
		const firstKey = Object.keys(byModel)[0] ?? null;
		model = stripMuxModelPrefix(firstKey).model;
	}

	const title =
		textOrNull(meta.title ?? meta.name) ??
		chatHint.title ??
		textOrNull(meta.projectName);
	const startedAt =
		textOrNull(meta.createdAt ?? meta.startedAt) ?? chatHint.startedAt;

	const canonicalFile = hasChat
		? chatPath
		: hasUsage
			? usagePath
			: chatArchivePath;

	return {
		sessionId,
		sessionDir,
		filePath: canonicalFile,
		usagePath: hasUsage ? usagePath : null,
		chatPath: hasChat ? chatPath : null,
		chatArchivePath: hasArchive ? chatArchivePath : null,
		metadataPath: existsSync(metadataPath) ? metadataPath : null,
		mtimeMs: stats.mtimeMs,
		fileSize: stats.fileSize,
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

export function discoverMuxEntries(
	paths: PlatformPathService = defaultPlatformPathService,
): MuxSessionEntry[] {
	const { root, sessionsRoot } = getMuxRoots(paths);
	const entries: MuxSessionEntry[] = [];
	const seenIds = new Set<string>();

	if (existsSync(sessionsRoot)) {
		let dirNames: string[] = [];
		try {
			dirNames = readdirSync(sessionsRoot).sort();
		} catch {
			dirNames = [];
		}

		for (const name of dirNames) {
			const sessionDir = path.join(sessionsRoot, name);
			try {
				if (!statSync(sessionDir).isDirectory()) continue;
			} catch {
				continue;
			}
			const entry = buildEntryFromDir(sessionDir);
			if (entry && !seenIds.has(entry.sessionId)) {
				seenIds.add(entry.sessionId);
				entries.push(entry);
			}

			// Nested subagent-transcripts/<subId>/
			const subDirRoot = path.join(sessionDir, "subagent-transcripts");
			if (existsSync(subDirRoot)) {
				let subNames: string[] = [];
				try {
					subNames = readdirSync(subDirRoot).sort();
				} catch {
					subNames = [];
				}
				for (const subName of subNames) {
					const subDir = path.join(subDirRoot, subName);
					try {
						if (!statSync(subDir).isDirectory()) continue;
					} catch {
						continue;
					}
					const subEntry = buildEntryFromDir(subDir, {
						isSubagent: true,
						parentSessionId: name,
					});
					if (subEntry && !seenIds.has(subEntry.sessionId)) {
						seenIds.add(subEntry.sessionId);
						entries.push(subEntry);
					}
				}
			}
		}
	}

	// Top-level ~/.mux/subagent-transcripts/<subId>/ if present
	const topSubRoot = path.join(root, "subagent-transcripts");
	if (existsSync(topSubRoot)) {
		let subNames: string[] = [];
		try {
			subNames = readdirSync(topSubRoot).sort();
		} catch {
			subNames = [];
		}
		for (const subName of subNames) {
			const subDir = path.join(topSubRoot, subName);
			try {
				if (!statSync(subDir).isDirectory()) continue;
			} catch {
				continue;
			}
			const subEntry = buildEntryFromDir(subDir, { isSubagent: true });
			if (subEntry && !seenIds.has(subEntry.sessionId)) {
				seenIds.add(subEntry.sessionId);
				entries.push(subEntry);
			}
		}
	}

	return entries;
}

export function getMuxAllFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const { root, sessionsRoot } = getMuxRoots(paths);
	const files: string[] = [];
	const filter = (fp: string) => {
		const base = path.basename(fp);
		return (
			base === "session-usage.json" ||
			base === "chat.jsonl" ||
			base === "chat-archive.jsonl" ||
			base === "metadata.json"
		);
	};
	if (existsSync(sessionsRoot)) {
		files.push(...walkFiles(sessionsRoot, filter));
	}
	const topSubRoot = path.join(root, "subagent-transcripts");
	if (existsSync(topSubRoot)) {
		files.push(...walkFiles(topSubRoot, filter));
	}
	return files.sort();
}

export function isMuxAvailable(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	const { root, sessionsRoot } = getMuxRoots(paths);
	return existsSync(root) && existsSync(sessionsRoot);
}

export function discoverMuxSessions(
	paths: PlatformPathService = defaultPlatformPathService,
	_knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): SessionDiscoveryItem[] {
	return discoverMuxEntries(paths).map((entry) => ({
		harness: "mux",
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

export function findMuxEntry(
	paths: PlatformPathService,
	sessionIdOrPath: string,
): MuxSessionEntry | null {
	const entries = discoverMuxEntries(paths);
	const resolvedTarget = path.resolve(sessionIdOrPath);
	for (const entry of entries) {
		if (
			entry.sessionId === sessionIdOrPath ||
			path.resolve(entry.filePath) === resolvedTarget ||
			path.resolve(entry.sessionDir) === resolvedTarget ||
			(entry.usagePath && path.resolve(entry.usagePath) === resolvedTarget)
		) {
			return entry;
		}
	}
	return null;
}

export function formatMuxSubagentTitle(meta: {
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

export function readMuxCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries = discoverMuxEntries(paths);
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
