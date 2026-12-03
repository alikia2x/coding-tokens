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

export interface GeminiRoots {
	root: string;
	tmpRoot: string;
}

export function getGeminiRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): GeminiRoots {
	const resolved = paths.resolveHarnessPaths("gemini");
	const root = resolved[0] ?? path.join(paths.getHomeDir(), ".gemini");
	const tmpRoot = resolved[1] ?? path.join(root, "tmp");
	return { root, tmpRoot };
}

export function isGeminiSessionFile(
	filePath: string,
	tmpRoot: string,
): boolean {
	const resolvedFile = path.resolve(filePath);
	const resolvedTmp = path.resolve(tmpRoot);
	if (!resolvedFile.startsWith(`${resolvedTmp}${path.sep}`)) {
		return false;
	}
	const rel = path.relative(resolvedTmp, resolvedFile);
	const parts = rel.split(path.sep);
	const fileName = parts[parts.length - 1] ?? "";
	if (fileName.endsWith(".jsonl")) {
		return true;
	}
	if (!fileName.endsWith(".json")) {
		return false;
	}
	if (fileName.startsWith("session-")) {
		return true;
	}
	// Modern chat recording layout: tmp/<hash>/chats/<file>.json
	return parts.length === 3 && parts[1] === "chats";
}

export function getGeminiSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const { tmpRoot } = getGeminiRoots(paths);
	if (!existsSync(tmpRoot)) return [];

	const files = walkFiles(tmpRoot, (filePath) =>
		isGeminiSessionFile(filePath, tmpRoot),
	);
	return files.sort();
}

export function extractGeminiUserText(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const item of content) {
		const obj = objectOrEmpty(item);
		if (typeof obj.text === "string" && obj.text.trim()) {
			parts.push(obj.text.trim());
		}
	}
	return parts.join("\n").trim();
}

interface GeminiSessionPeek {
	sessionId: string;
	cwd: string | null;
	startedAt: number | null;
	title: string | null;
}

export function resolveGeminiProjectRoot(filePath: string): string | null {
	let dir = path.dirname(path.resolve(filePath));
	for (let i = 0; i < 3; i++) {
		const rootFile = path.join(dir, ".project_root");
		if (existsSync(rootFile)) {
			try {
				const raw = readFileSync(rootFile, "utf8").trim();
				if (raw) return normalizedCwd(raw);
			} catch {
				// ignore
			}
		}
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return null;
}

export function peekGeminiSessionMetadata(filePath: string): GeminiSessionPeek {
	const stem = path.basename(filePath, path.extname(filePath));
	const content = readFileSync(filePath, "utf8");
	const projectRootCwd = resolveGeminiProjectRoot(filePath);

	if (filePath.endsWith(".jsonl")) {
		const rows = parseJsonl(content).map(objectOrEmpty);
		let sessionId = stem;
		let cwd: string | null = projectRootCwd;
		let startedAt: number | null = null;
		let summaryTitle: string | null = null;
		let firstUserTitle: string | null = null;

		for (const row of rows) {
			const sid = textOrNull(row.session_id) ?? textOrNull(row.sessionId);
			if (sid && sessionId === stem) sessionId = sid;
			if (!cwd && (row.cwd || row.projectPath)) {
				cwd = normalizedCwd(row.cwd ?? row.projectPath);
			}
			const ts =
				timestampMs(row.timestamp) ??
				timestampMs(row.startTime) ??
				timestampMs(row.created_at);
			if (ts !== null && (startedAt === null || ts < startedAt)) {
				startedAt = ts;
			}
			const setObj = objectOrEmpty(row.$set);
			if (textOrNull(setObj.summary)) {
				summaryTitle = textOrNull(setObj.summary);
			} else if (!summaryTitle && textOrNull(row.summary)) {
				summaryTitle = textOrNull(row.summary);
			}
			const isUserRow =
				row.type === "user" || (row.type === "message" && row.role === "user");
			if (!firstUserTitle && isUserRow) {
				const raw = extractGeminiUserText(row.content);
				const cleaned = raw ? cleanUserMessage("gemini", raw) : "";
				if (cleaned) firstUserTitle = cleaned.slice(0, 100);
			}
		}

		return {
			sessionId,
			cwd,
			startedAt,
			title: summaryTitle ?? firstUserTitle,
		};
	}

	const root = objectOrEmpty(JSON.parse(content));
	const sessionId =
		textOrNull(root.sessionId) ?? textOrNull(root.session_id) ?? stem;
	const cwd = normalizedCwd(root.cwd ?? root.projectPath) ?? projectRootCwd;
	let startedAt =
		timestampMs(root.startTime) ??
		timestampMs(root.timestamp) ??
		timestampMs(root.created_at);
	const summaryTitle = textOrNull(root.summary);
	let firstUserTitle: string | null = null;

	const messages = Array.isArray(root.messages) ? root.messages : [];
	for (const rawMsg of messages) {
		const msg = objectOrEmpty(rawMsg);
		const ts = timestampMs(msg.timestamp);
		if (ts !== null && (startedAt === null || ts < startedAt)) {
			startedAt = ts;
		}
		if (!firstUserTitle && msg.type === "user") {
			const raw = extractGeminiUserText(msg.content);
			const cleaned = raw ? cleanUserMessage("gemini", raw) : "";
			if (cleaned) firstUserTitle = cleaned.slice(0, 100);
		}
	}

	return {
		sessionId,
		cwd,
		startedAt,
		title: summaryTitle ?? firstUserTitle,
	};
}

export function isGeminiAvailable(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	const { tmpRoot } = getGeminiRoots(paths);
	if (!existsSync(tmpRoot)) return false;
	try {
		return readdirSync(tmpRoot).length > 0;
	} catch {
		return false;
	}
}

export async function discoverGeminiSessions(
	paths: PlatformPathService,
	knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): Promise<SessionDiscoveryItem[]> {
	const files = getGeminiSessionFiles(paths);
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
					harness: "gemini",
					filePath,
					mtimeMs: stat.mtimeMs,
					sizeBytes: stat.size,
				});
				continue;
			}

			const meta = peekGeminiSessionMetadata(filePath);
			items.push({
				sessionId: meta.sessionId,
				harness: "gemini",
				filePath,
				mtimeMs: stat.mtimeMs,
				sizeBytes: stat.size,
				cwd: meta.cwd,
				title: meta.title,
				startedAt: meta.startedAt,
			});
		} catch {
			// Skip unreadable or invalid files
		}
	}

	return items;
}

export function readGeminiCatalogMetadata(
	paths: PlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];
	const { tmpRoot } = getGeminiRoots(paths);
	const resolvedPrefix = `${path.resolve(tmpRoot)}${path.sep}`;
	const files =
		options?.targetFiles && options.targetFiles.size > 0
			? [...options.targetFiles].filter((filePath) =>
					path.resolve(filePath).startsWith(resolvedPrefix),
				)
			: getGeminiSessionFiles(paths);

	for (const filePath of files) {
		try {
			const meta = peekGeminiSessionMetadata(filePath);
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
				`Gemini CLI: could not read session metadata (${String(error)})`,
			);
		}
	}

	return { entries, warnings };
}
