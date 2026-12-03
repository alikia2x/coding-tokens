import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { cleanUserMessage } from "../../transcripts/shared";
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

export interface QwenRoots {
	root: string;
	projectsRoot: string;
}

export function getQwenRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): QwenRoots {
	const resolved = paths.resolveHarnessPaths("qwen");
	const root = resolved[0] ?? path.join(paths.getHomeDir(), ".qwen");
	const projectsRoot = resolved[1] ?? path.join(root, "projects");
	return { root, projectsRoot };
}

export function isQwenChatFile(
	filePath: string,
	projectsRoot: string,
): boolean {
	const resolvedFile = path.resolve(filePath);
	const resolvedRoot = path.resolve(projectsRoot);
	if (!resolvedFile.startsWith(`${resolvedRoot}${path.sep}`)) return false;
	const rel = path.relative(resolvedRoot, resolvedFile);
	const parts = rel.split(path.sep);
	return (
		parts.length === 3 &&
		parts[1] === "chats" &&
		(parts[2]?.endsWith(".jsonl") ?? false)
	);
}

export function getQwenSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const { projectsRoot } = getQwenRoots(paths);
	if (!existsSync(projectsRoot)) return [];
	return walkFiles(projectsRoot, (filePath) =>
		isQwenChatFile(filePath, projectsRoot),
	).sort();
}

export function extractQwenFallbackSessionId(filePath: string): string {
	const stem = path.basename(filePath, ".jsonl");
	const chatsDir = path.dirname(filePath);
	const projectDir = path.basename(path.dirname(chatsDir));
	return `${projectDir}-${stem}`;
}

export function extractQwenPartsText(
	partsValue: unknown,
	thoughtsOnly: boolean,
): string {
	if (typeof partsValue === "string") {
		return thoughtsOnly ? "" : partsValue.trim();
	}
	if (!Array.isArray(partsValue)) return "";
	const out: string[] = [];
	for (const raw of partsValue) {
		const part = objectOrEmpty(raw);
		const isThought = part.thought === true;
		if (isThought !== thoughtsOnly) continue;
		const text = textOrNull(part.text);
		if (text) out.push(text);
	}
	return out.join("\n").trim();
}

export function peekQwenSessionMetadata(filePath: string): {
	sessionId: string;
	cwd: string | null;
	startedAt: number | null;
	title: string | null;
} {
	const fallbackId = extractQwenFallbackSessionId(filePath);
	const rows = parseJsonl(readFileSync(filePath, "utf8")).map(objectOrEmpty);

	let sessionId = fallbackId;
	let cwd: string | null = null;
	let startedAt: number | null = null;
	let userTitle: string | null = null;
	let autoTitle: string | null = null;
	let firstUserText: string | null = null;

	for (const row of rows) {
		const sid = textOrNull(row.sessionId);
		if (sid && sessionId === fallbackId) sessionId = sid;
		if (!cwd && row.cwd) cwd = normalizedCwd(row.cwd);
		const ts = timestampMs(row.timestamp);
		if (ts !== null && (startedAt === null || ts < startedAt)) {
			startedAt = ts;
		}
		if (row.type === "system" && row.subtype === "custom_title") {
			const payload = objectOrEmpty(row.systemPayload);
			const customTitle = textOrNull(payload.customTitle)?.trim() ?? null;
			if (customTitle) {
				if (payload.titleSource === "auto") {
					autoTitle = customTitle;
				} else {
					userTitle = customTitle;
				}
			}
		}
		if (!firstUserText && row.type === "user") {
			const msg = objectOrEmpty(row.message);
			const raw = extractQwenPartsText(msg.parts ?? msg.content, false);
			const cleaned = raw ? cleanUserMessage("qwen", raw) : "";
			if (cleaned) firstUserText = cleaned.slice(0, 100);
		}
	}

	return {
		sessionId,
		cwd,
		startedAt,
		title: userTitle ?? autoTitle ?? firstUserText,
	};
}

export function isQwenAvailable(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	const { projectsRoot } = getQwenRoots(paths);
	if (!existsSync(projectsRoot)) return false;
	try {
		return readdirSync(projectsRoot).length > 0;
	} catch {
		return false;
	}
}

export async function discoverQwenSessions(
	paths: PlatformPathService,
	knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): Promise<SessionDiscoveryItem[]> {
	const files = getQwenSessionFiles(paths);
	const items: SessionDiscoveryItem[] = [];

	for (const filePath of files) {
		try {
			const stat = statSync(filePath);
			const known = knownStamps?.get(filePath);
			if (
				known &&
				known.mtimeMs === stat.mtimeMs &&
				known.sizeBytes === stat.size
			) {
				items.push({
					...known,
					harness: "qwen",
					filePath,
					mtimeMs: stat.mtimeMs,
					sizeBytes: stat.size,
				});
				continue;
			}
			const meta = peekQwenSessionMetadata(filePath);
			items.push({
				sessionId: meta.sessionId,
				harness: "qwen",
				filePath,
				mtimeMs: stat.mtimeMs,
				sizeBytes: stat.size,
				cwd: meta.cwd,
				title: meta.title,
				startedAt: meta.startedAt,
			});
		} catch {
			// Skip unreadable files
		}
	}

	return items;
}

export function readQwenCatalogMetadata(
	paths: PlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];
	const { projectsRoot } = getQwenRoots(paths);
	const resolvedPrefix = `${path.resolve(projectsRoot)}${path.sep}`;
	const files =
		options?.targetFiles && options.targetFiles.size > 0
			? [...options.targetFiles].filter((filePath) =>
					path.resolve(filePath).startsWith(resolvedPrefix),
				)
			: getQwenSessionFiles(paths);

	for (const filePath of files) {
		try {
			const meta = peekQwenSessionMetadata(filePath);
			if (
				options?.targetSessionIds &&
				!options.targetSessionIds.has(meta.sessionId)
			) {
				continue;
			}
			entries.push({
				sessionId: meta.sessionId,
				title: meta.title,
				cwd: meta.cwd,
				startedAt: meta.startedAt,
				isSubagent: false,
				source: { kind: "file", path: filePath },
			});
		} catch (error) {
			warnings.push(
				`Qwen Code: could not read session metadata (${String(error)})`,
			);
		}
	}

	return { entries, warnings };
}
