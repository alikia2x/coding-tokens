import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { textFromContent } from "../../transcripts/shared";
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

export interface IflowRoots {
	root: string;
	projectsRoot: string;
}

export function getIflowRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): IflowRoots {
	const resolved = paths.resolveHarnessPaths("iflow");
	const root = resolved[0] ?? path.join(paths.getHomeDir(), ".iflow");
	const projectsRoot = resolved[1] ?? path.join(root, "projects");
	return { root, projectsRoot };
}

export function normalizeIflowSessionId(raw: string): string {
	const trimmed = raw.replace(/\.jsonl$/i, "").trim();
	return trimmed.startsWith("session-")
		? trimmed.slice("session-".length)
		: trimmed;
}

export function getIflowSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const { projectsRoot } = getIflowRoots(paths);
	if (!existsSync(projectsRoot)) return [];
	return walkFiles(projectsRoot, (fp) => {
		const base = path.basename(fp);
		return base.startsWith("session-") && base.endsWith(".jsonl");
	}).sort();
}

export function isIflowAvailable(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	const { root, projectsRoot } = getIflowRoots(paths);
	return existsSync(root) && existsSync(projectsRoot);
}

export interface IflowSessionEntry {
	sessionId: string;
	filePath: string;
	mtimeMs: number;
	fileSize: number;
	cwd: string | null;
	model: string | null;
	title: string | null;
	startedAt: string | null;
}

export function isIflowToolResultOnlyContent(content: unknown): boolean {
	if (!Array.isArray(content) || content.length === 0) return false;
	return content.every((item) => {
		const block = objectOrEmpty(item);
		return textOrNull(block.type) === "tool_result";
	});
}

export function discoverIflowEntries(
	paths: PlatformPathService = defaultPlatformPathService,
): IflowSessionEntry[] {
	const files = getIflowSessionFiles(paths);
	const byId = new Map<string, IflowSessionEntry>();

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

		let sessionId = normalizeIflowSessionId(path.basename(filePath));
		let cwd: string | null = null;
		let model: string | null = null;
		let title: string | null = null;
		let startedAt: string | null = null;

		for (const line of parseJsonl(raw)) {
			const row = objectOrEmpty(line);
			const rowSid = textOrNull(row.sessionId);
			if (
				rowSid &&
				sessionId === normalizeIflowSessionId(path.basename(filePath))
			) {
				sessionId = normalizeIflowSessionId(rowSid);
			}
			if (!startedAt) startedAt = textOrNull(row.timestamp);
			if (!cwd) cwd = normalizedCwd(row.cwd);

			const type = textOrNull(row.type);
			const msg = objectOrEmpty(row.message);
			if (type === "assistant") {
				const m = textOrNull(msg.model);
				if (m) model = m;
			} else if (
				type === "user" &&
				!title &&
				row.isMeta !== true &&
				row.isCompactSummary !== true &&
				!isIflowToolResultOnlyContent(msg.content)
			) {
				const text = textFromContent(msg.content);
				if (text?.trim()) title = text.trim().slice(0, 80);
			}
		}

		const existing = byId.get(sessionId);
		if (!existing || mtimeMs > existing.mtimeMs) {
			byId.set(sessionId, {
				sessionId,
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

export function discoverIflowSessions(
	paths: PlatformPathService = defaultPlatformPathService,
	_knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): SessionDiscoveryItem[] {
	return discoverIflowEntries(paths).map((entry) => ({
		harness: "iflow",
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

export function findIflowEntry(
	paths: PlatformPathService,
	sessionIdOrPath: string,
): IflowSessionEntry | null {
	const entries = discoverIflowEntries(paths);
	const resolvedTarget = path.resolve(sessionIdOrPath);
	const normalizedTarget = normalizeIflowSessionId(sessionIdOrPath);
	for (const entry of entries) {
		if (
			entry.sessionId === sessionIdOrPath ||
			entry.sessionId === normalizedTarget ||
			path.resolve(entry.filePath) === resolvedTarget
		) {
			return entry;
		}
	}
	return null;
}

export function readIflowCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries = discoverIflowEntries(paths);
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
