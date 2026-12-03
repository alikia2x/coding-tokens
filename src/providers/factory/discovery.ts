import { existsSync, readFileSync, statSync } from "node:fs";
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

export interface FactorySessionEntry {
	rawId: string;
	sessionId: string;
	jsonlPath: string | null;
	settingsPath: string | null;
	primaryPath: string;
	title: string | null;
	cwd: string | null;
	parentSessionId: string | null;
	isSubagent: boolean;
	startedAt: number | null;
	endedAt: number | null;
	mtimeMs: number;
	sizeBytes: number;
	lastModel: string | null;
}

const ROUTER_MODEL_NAMES = new Set([
	"auto",
	"factory-router",
	"router",
	"default",
]);

export function normalizeFactoryModelName(raw: string): string {
	let normalized = raw.trim();
	if (normalized.toLowerCase().startsWith("custom:")) {
		normalized = normalized.slice("custom:".length);
	}
	normalized = normalized.replace(/\[.*?\]/g, "");
	normalized = normalized.replace(/-+$/, "");
	normalized = normalized.toLowerCase().replace(/\./g, "-").replace(/-+/g, "-");
	return normalized.replace(/^-+|-+$/g, "");
}

export function isFactoryRouterLabel(raw: string): boolean {
	const norm = normalizeFactoryModelName(raw);
	return !norm || ROUTER_MODEL_NAMES.has(norm);
}

export function getFactorySessionDirs(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const dirs = new Set<string>();
	for (const resolved of paths.resolveHarnessPaths("factory")) {
		if (!existsSync(resolved)) continue;
		const sessionsCandidate = path.join(resolved, "sessions");
		if (existsSync(sessionsCandidate)) {
			try {
				if (statSync(sessionsCandidate).isDirectory()) {
					dirs.add(path.resolve(sessionsCandidate));
				}
			} catch {
				// ignore
			}
		}
		if (path.basename(resolved) === "sessions") {
			try {
				if (statSync(resolved).isDirectory()) {
					dirs.add(path.resolve(resolved));
				}
			} catch {
				// ignore
			}
		}
	}
	return Array.from(dirs).sort();
}

export function getFactoryAllFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const files = new Set<string>();
	for (const dir of getFactorySessionDirs(paths)) {
		for (const file of walkFiles(
			dir,
			(_filePath, name) =>
				name.endsWith(".jsonl") || name.endsWith(".settings.json"),
		)) {
			files.add(path.resolve(file));
		}
	}
	return Array.from(files).sort();
}

function inspectJsonlHeader(jsonlPath: string): {
	sessionId: string | null;
	title: string | null;
	cwd: string | null;
	callingSessionId: string | null;
	startedAt: number | null;
	endedAt: number | null;
	lastModel: string | null;
} {
	let sessionId: string | null = null;
	let title: string | null = null;
	let cwd: string | null = null;
	let callingSessionId: string | null = null;
	let startedAt: number | null = null;
	let endedAt: number | null = null;
	let lastModel: string | null = null;

	try {
		const raw = readFileSync(jsonlPath, "utf-8");
		for (const line of raw.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			let obj: Record<string, unknown>;
			try {
				obj = objectOrEmpty(JSON.parse(trimmed));
			} catch {
				continue;
			}
			const type = textOrNull(obj.type);
			const ts = timestampMs(obj.timestamp);
			if (ts !== null) {
				if (startedAt === null || ts < startedAt) startedAt = ts;
				if (endedAt === null || ts > endedAt) endedAt = ts;
			}
			if (type === "session_start") {
				sessionId = textOrNull(obj.id) ?? sessionId;
				title = textOrNull(obj.sessionTitle) ?? textOrNull(obj.title) ?? title;
				cwd = normalizedCwd(obj.cwd) ?? cwd;
				callingSessionId = textOrNull(obj.callingSessionId) ?? callingSessionId;
			} else if (type === "message") {
				const msg = objectOrEmpty(obj.message);
				const m = textOrNull(msg.modelId) ?? textOrNull(msg.model);
				if (m && !isFactoryRouterLabel(m)) {
					lastModel = m;
				}
			}
		}
	} catch {
		// unreadable jsonl
	}

	return {
		sessionId,
		title,
		cwd,
		callingSessionId,
		startedAt,
		endedAt,
		lastModel,
	};
}

export function collectFactorySessionEntries(
	paths: PlatformPathService = defaultPlatformPathService,
): FactorySessionEntry[] {
	const groups = new Map<
		string,
		{ jsonlPath: string | null; settingsPath: string | null }
	>();

	for (const file of getFactoryAllFiles(paths)) {
		const stem = file.endsWith(".settings.json")
			? file.slice(0, -".settings.json".length)
			: file.endsWith(".jsonl")
				? file.slice(0, -".jsonl".length)
				: null;
		if (!stem) continue;
		const existing = groups.get(stem) ?? {
			jsonlPath: null,
			settingsPath: null,
		};
		if (file.endsWith(".jsonl")) {
			existing.jsonlPath = file;
		} else {
			existing.settingsPath = file;
		}
		groups.set(stem, existing);
	}

	const entries: FactorySessionEntry[] = [];
	const seenSessionIds = new Set<string>();

	for (const [stem, group] of groups.entries()) {
		const rawId = path.basename(stem);
		const primaryPath = group.jsonlPath ?? group.settingsPath;
		if (!primaryPath) continue;

		let mtimeMs = 0;
		let sizeBytes = 0;
		for (const candidate of [group.jsonlPath, group.settingsPath]) {
			if (!candidate) continue;
			try {
				const st = statSync(candidate);
				if (st.mtimeMs > mtimeMs) mtimeMs = st.mtimeMs;
				if (candidate === primaryPath) sizeBytes = st.size;
			} catch {
				// ignore stat failure
			}
		}

		const header = group.jsonlPath ? inspectJsonlHeader(group.jsonlPath) : null;
		const sessionId = rawId || header?.sessionId || stem;
		if (seenSessionIds.has(sessionId)) continue;
		seenSessionIds.add(sessionId);

		const parentSessionId =
			header?.callingSessionId && header.callingSessionId !== sessionId
				? header.callingSessionId
				: null;

		entries.push({
			rawId,
			sessionId,
			jsonlPath: group.jsonlPath,
			settingsPath: group.settingsPath,
			primaryPath,
			title: header?.title ?? null,
			cwd: header?.cwd ?? null,
			parentSessionId,
			isSubagent: parentSessionId !== null,
			startedAt: header?.startedAt ?? (mtimeMs > 0 ? mtimeMs : null),
			endedAt: header?.endedAt ?? (mtimeMs > 0 ? mtimeMs : null),
			mtimeMs,
			sizeBytes,
			lastModel: header?.lastModel ?? null,
		});
	}

	return entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function discoverFactorySessions(
	paths: PlatformPathService = defaultPlatformPathService,
): SessionDiscoveryItem[] {
	return collectFactorySessionEntries(paths).map((entry) => ({
		sessionId: entry.sessionId,
		harness: "factory",
		filePath: entry.primaryPath,
		mtimeMs: entry.mtimeMs,
		sizeBytes: entry.sizeBytes,
		startedAt: entry.startedAt,
		...(entry.cwd ? { cwd: entry.cwd } : {}),
		...(entry.title ? { title: entry.title } : {}),
		...(entry.isSubagent ? { isSubagent: true } : {}),
		...(entry.parentSessionId
			? { parentSessionId: entry.parentSessionId }
			: {}),
	}));
}

export function readFactoryCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];

	for (const entry of collectFactorySessionEntries(paths)) {
		if (
			options?.targetFiles &&
			!options.targetFiles.has(entry.primaryPath) &&
			(!entry.settingsPath || !options.targetFiles.has(entry.settingsPath))
		) {
			continue;
		}
		if (
			options?.targetSessionIds &&
			!options.targetSessionIds.has(entry.sessionId)
		) {
			continue;
		}
		entries.push({
			sessionId: entry.sessionId,
			title: entry.title,
			cwd: entry.cwd,
			startedAt: entry.startedAt,
			source: { kind: "file", path: entry.primaryPath },
			...(entry.isSubagent ? { isSubagent: true } : {}),
			...(entry.parentSessionId
				? { parentSessionId: entry.parentSessionId }
				: {}),
		});
	}

	return { entries, warnings };
}

export function readFactoryJsonFile(filePath: string): Record<string, unknown> {
	try {
		return objectOrEmpty(JSON.parse(readFileSync(filePath, "utf-8")));
	} catch {
		return {};
	}
}

export function findLastFactoryMessageModel(jsonlPath: string): {
	model: string | null;
	provider: string | null;
} {
	let model: string | null = null;
	let provider: string | null = null;
	for (const rawRow of readJsonlFileSync(jsonlPath)) {
		const row = objectOrEmpty(rawRow);
		if (row.type !== "message") continue;
		const msg = objectOrEmpty(row.message);
		const m = textOrNull(msg.modelId) ?? textOrNull(msg.model);
		if (m && !isFactoryRouterLabel(m)) model = m;
		const p = textOrNull(msg.apiProvider);
		if (p) provider = p;
	}
	return { model, provider };
}
