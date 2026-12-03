import { existsSync, readFileSync, statSync } from "node:fs";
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

export function getGptmeLogDirs(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	return paths.resolveHarnessPaths("gptme");
}

export function stripGptmeModelRouting(rawModel: string | null): string | null {
	if (!rawModel) return null;
	const trimmed = rawModel.trim();
	if (!trimmed) return null;
	const lastSlash = trimmed.lastIndexOf("/");
	const atIndex = trimmed.indexOf("@", Math.max(lastSlash, 0));
	if (atIndex > 0) {
		return trimmed.slice(0, atIndex);
	}
	return trimmed;
}

export function getGptmeSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const dirs = getGptmeLogDirs(paths);
	const files: string[] = [];
	const seen = new Set<string>();

	for (const dir of dirs) {
		if (!existsSync(dir)) continue;
		for (const fp of walkFiles(
			dir,
			(filePath) => path.basename(filePath) === "conversation.jsonl",
		)) {
			const resolved = path.resolve(fp);
			if (!seen.has(resolved)) {
				seen.add(resolved);
				files.push(resolved);
			}
		}
	}
	return files.sort();
}

export function isGptmeAvailable(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	return getGptmeLogDirs(paths).some((dir) => existsSync(dir));
}

function readGptmeConfig(sessionDir: string): {
	cwd: string | null;
	model: string | null;
	title: string | null;
} {
	const configPath = path.join(sessionDir, "config.json");
	if (!existsSync(configPath)) {
		return { cwd: null, model: null, title: null };
	}
	try {
		const obj = objectOrEmpty(JSON.parse(readFileSync(configPath, "utf8")));
		const chat = objectOrEmpty(obj.chat);
		const env = objectOrEmpty(obj.env);
		return {
			cwd: normalizedCwd(chat.workspace ?? obj.workspace ?? obj.cwd ?? env.PWD),
			model: stripGptmeModelRouting(textOrNull(chat.model ?? obj.model)),
			title: textOrNull(chat.name ?? obj.name ?? obj.title),
		};
	} catch {
		return { cwd: null, model: null, title: null };
	}
}

export interface GptmeSessionEntry {
	sessionId: string;
	sessionDirName: string;
	filePath: string;
	mtimeMs: number;
	fileSize: number;
	cwd: string | null;
	model: string | null;
	title: string | null;
	startedAt: string | null;
}

export function discoverGptmeEntries(
	paths: PlatformPathService = defaultPlatformPathService,
): GptmeSessionEntry[] {
	const files = getGptmeSessionFiles(paths);
	const byId = new Map<string, GptmeSessionEntry>();

	for (const filePath of files) {
		let mtimeMs = 0;
		let fileSize = 0;
		let raw = "";
		try {
			const st = statSync(filePath);
			mtimeMs = st.mtimeMs;
			fileSize = st.size;
			raw = readFileSync(filePath, "utf8");
		} catch {
			continue;
		}

		const sessionDir = path.dirname(filePath);
		const sessionDirName = path.basename(sessionDir);
		const sessionId = `gptme:${sessionDirName}`;
		const cfg = readGptmeConfig(sessionDir);

		let startedAt: string | null = null;
		let model: string | null = cfg.model;
		let title: string | null = cfg.title;
		let cwd: string | null = cfg.cwd;

		for (const line of parseJsonl(raw)) {
			const row = objectOrEmpty(line);
			const role = textOrNull(row.role);
			if (!startedAt) {
				startedAt = textOrNull(row.timestamp);
			}
			const meta = objectOrEmpty(row.metadata);
			if (!cwd) {
				cwd = normalizedCwd(meta.cwd ?? meta.workspace ?? row.cwd);
			}
			if (role === "assistant") {
				const m = stripGptmeModelRouting(textOrNull(meta.model));
				if (m) model = m;
			} else if (role === "user" && !title) {
				const content = textOrNull(row.content);
				if (content?.trim()) title = content.trim().slice(0, 80);
			}
		}

		const existing = byId.get(sessionId);
		if (!existing || mtimeMs > existing.mtimeMs) {
			byId.set(sessionId, {
				sessionId,
				sessionDirName,
				filePath,
				mtimeMs,
				fileSize,
				cwd,
				model,
				title,
				startedAt,
			});
		}
	}

	return [...byId.values()];
}

export function discoverGptmeSessions(
	paths: PlatformPathService = defaultPlatformPathService,
	_knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): SessionDiscoveryItem[] {
	return discoverGptmeEntries(paths).map((entry) => ({
		harness: "gptme",
		sessionId: entry.sessionId,
		filePath: entry.filePath,
		mtimeMs: entry.mtimeMs,
		sizeBytes: entry.fileSize,
		cwd: entry.cwd,
		title: entry.title,
		startedAt: timestampMs(entry.startedAt),
		isSubagent: false,
		parentSessionId: null,
		subagentRole: null,
		subagentType: null,
	}));
}

export function findGptmeEntry(
	paths: PlatformPathService,
	sessionIdOrPath: string,
): GptmeSessionEntry | null {
	const entries = discoverGptmeEntries(paths);
	const resolvedTarget = path.resolve(sessionIdOrPath);
	for (const entry of entries) {
		if (
			entry.sessionId === sessionIdOrPath ||
			entry.sessionDirName === sessionIdOrPath ||
			path.resolve(entry.filePath) === resolvedTarget
		) {
			return entry;
		}
	}
	return null;
}

export function readGptmeCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries = discoverGptmeEntries(paths);
	const targetIds = options?.targetSessionIds;
	const catalogEntries: CatalogMetadataEntry[] = [];
	for (const entry of entries) {
		if (targetIds && !targetIds.has(entry.sessionId)) continue;
		catalogEntries.push({
			sessionId: entry.sessionId,
			title: entry.title,
			cwd: entry.cwd,
			startedAt: timestampMs(entry.startedAt),
			isSubagent: false,
			parentSessionId: null,
			subagentRole: null,
			subagentType: null,
			source: { kind: "file", path: entry.filePath },
		});
	}
	return { entries: catalogEntries, warnings: [] };
}
