import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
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

export interface AugmentSessionFileMeta {
	sessionId: string;
	filePath: string;
	title: string | null;
	cwd: string | null;
	startedAt: number | null;
	mtimeMs: number;
	sizeBytes: number;
	data: Record<string, unknown>;
}

export function getAugmentSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const files = new Set<string>();
	for (const root of paths.resolveHarnessPaths("augment")) {
		if (!existsSync(root)) continue;
		const dirs: string[] = [];
		if (path.basename(root) === "sessions") {
			dirs.push(root);
		} else {
			const nested = path.join(root, "sessions");
			if (existsSync(nested)) dirs.push(nested);
		}

		for (const sDir of dirs) {
			try {
				if (!statSync(sDir).isDirectory()) continue;
				const entries = readdirSync(sDir, { withFileTypes: true }).sort(
					(a, b) => a.name.localeCompare(b.name),
				);
				for (const entry of entries) {
					if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
					files.add(path.resolve(path.join(sDir, entry.name)));
				}
			} catch {
				// ignore unreadable dir
			}
		}
	}
	return Array.from(files).sort();
}

export function parseAugmentSessionFile(
	filePath: string,
): AugmentSessionFileMeta | null {
	let mtimeMs = 0;
	let sizeBytes = 0;
	try {
		const st = statSync(filePath);
		mtimeMs = st.mtimeMs;
		sizeBytes = st.size;
	} catch {
		return null;
	}

	let data: Record<string, unknown>;
	try {
		data = objectOrEmpty(JSON.parse(readFileSync(filePath, "utf-8")));
	} catch {
		return null;
	}
	if (Object.keys(data).length === 0) return null;

	const sessionId =
		textOrNull(data.sessionId) ?? path.basename(filePath, ".json");
	const agentState = objectOrEmpty(data.agentState);
	const cwd = normalizedCwd(data.cwd ?? data.workspaceRoot ?? agentState.cwd);
	let title = textOrNull(data.title);

	let startedAt =
		timestampMs(data.created) ?? timestampMs(data.modified) ?? null;

	const chatHistory = Array.isArray(data.chatHistory) ? data.chatHistory : [];
	for (const rawTurn of chatHistory) {
		const turn = objectOrEmpty(rawTurn);
		const turnTs = timestampMs(turn.startedAt ?? turn.finishedAt);
		if (turnTs !== null && (startedAt === null || turnTs < startedAt)) {
			startedAt = turnTs;
		}
		if (!title) {
			const exchange = objectOrEmpty(turn.exchange);
			const reqMsg = textOrNull(exchange.request_message);
			if (reqMsg) {
				title = reqMsg.replace(/\s+/g, " ").trim().slice(0, 80) || null;
			}
		}
	}

	return {
		sessionId,
		filePath,
		title,
		cwd,
		startedAt: startedAt ?? (mtimeMs > 0 ? mtimeMs : null),
		mtimeMs,
		sizeBytes,
		data,
	};
}

export function discoverAugmentSessions(
	paths: PlatformPathService = defaultPlatformPathService,
): SessionDiscoveryItem[] {
	const items: SessionDiscoveryItem[] = [];
	const seen = new Set<string>();

	for (const filePath of getAugmentSessionFiles(paths)) {
		const parsed = parseAugmentSessionFile(filePath);
		if (!parsed || seen.has(parsed.sessionId)) continue;
		seen.add(parsed.sessionId);

		items.push({
			sessionId: parsed.sessionId,
			harness: "augment",
			filePath: parsed.filePath,
			mtimeMs: parsed.mtimeMs,
			sizeBytes: parsed.sizeBytes,
			startedAt: parsed.startedAt,
			...(parsed.cwd ? { cwd: parsed.cwd } : {}),
			...(parsed.title ? { title: parsed.title } : {}),
		});
	}

	return items.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function readAugmentCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const seenIds = new Set<string>();
	const warnings: string[] = [];

	for (const filePath of getAugmentSessionFiles(paths)) {
		if (options?.targetFiles && !options.targetFiles.has(filePath)) continue;
		const parsed = parseAugmentSessionFile(filePath);
		if (!parsed || seenIds.has(parsed.sessionId)) continue;
		if (
			options?.targetSessionIds &&
			!options.targetSessionIds.has(parsed.sessionId)
		) {
			continue;
		}
		seenIds.add(parsed.sessionId);

		entries.push({
			sessionId: parsed.sessionId,
			title: parsed.title,
			cwd: parsed.cwd,
			startedAt: parsed.startedAt,
			source: { kind: "file", path: parsed.filePath },
		});
	}

	return { entries, warnings };
}
