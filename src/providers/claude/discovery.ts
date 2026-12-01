import {
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	statSync,
} from "node:fs";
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

export interface ClaudeRoots {
	root: string;
	projectsRoot: string;
	statsCachePath: string;
}

export function getClaudeRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): ClaudeRoots {
	const resolved = paths.resolveHarnessPaths("claude");
	const root = resolved[0] ?? path.join(paths.getHomeDir(), ".claude");
	return {
		root,
		projectsRoot: path.join(root, "projects"),
		statsCachePath: path.join(root, "stats-cache.json"),
	};
}

export function decodeClaudeProjectPath(encodedName: string): string {
	if (!encodedName) return "/";
	// On Windows, drive letters might be encoded as C-Users-...
	if (/^[A-Za-z]-/u.test(encodedName)) {
		return `${encodedName[0]}:${encodedName.slice(1).replaceAll("-", "/")}`;
	}
	// POSIX absolute paths start with - (replacing leading /)
	if (encodedName.startsWith("-")) {
		return `/${encodedName.slice(1).replaceAll("-", "/")}`;
	}
	return encodedName.replaceAll("-", "/");
}

export function isClaudeSubagentFile(filePath: string): boolean {
	return filePath.includes("/subagents/") || filePath.includes("\\subagents\\");
}

export function getClaudeProjectDirName(filePath: string): string {
	const parentDir = path.dirname(filePath);
	if (path.basename(parentDir) === "subagents") {
		return path.basename(path.dirname(path.dirname(parentDir)));
	}
	return path.basename(parentDir);
}

export function getClaudeParentSessionIdFromPath(
	filePath: string,
): string | null {
	const parentDir = path.dirname(filePath);
	if (path.basename(parentDir) === "subagents") {
		return textOrNull(path.basename(path.dirname(parentDir)));
	}
	return null;
}

export function readClaudeSubagentMetaSidecar(filePath: string): {
	subagentRole: string | null;
	subagentType: string | null;
} {
	const metaPath = filePath.replace(/\.jsonl$/u, ".meta.json");
	if (!existsSync(metaPath)) {
		return { subagentRole: null, subagentType: null };
	}
	try {
		const meta = objectOrEmpty(JSON.parse(readFileSync(metaPath, "utf8")));
		return {
			subagentRole:
				textOrNull(meta.subagentRole) ??
				textOrNull(meta.role) ??
				textOrNull(meta.slug),
			subagentType:
				textOrNull(meta.agentType) ??
				textOrNull(meta.subagentType) ??
				textOrNull(meta.subagent_type),
		};
	} catch {
		return { subagentRole: null, subagentType: null };
	}
}

export interface ClaudeFiles {
	mainFiles: string[];
	subagentFiles: string[];
	allFiles: string[];
}

export function getClaudeSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): ClaudeFiles {
	const { projectsRoot } = getClaudeRoots(paths);
	if (!existsSync(projectsRoot)) {
		return { mainFiles: [], subagentFiles: [], allFiles: [] };
	}

	let projectDirs: string[] = [];
	try {
		projectDirs = readdirSync(projectsRoot, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => path.join(projectsRoot, entry.name));
	} catch {
		return { mainFiles: [], subagentFiles: [], allFiles: [] };
	}

	const mainFiles: string[] = [];
	const subagentFiles: string[] = [];

	for (const projectDir of projectDirs) {
		const files = walkFiles(
			projectDir,
			(_filePath, name) =>
				name.endsWith(".jsonl") &&
				!name.endsWith(".prompts.jsonl") &&
				!name.endsWith(".checkpoints.jsonl"),
		);
		for (const file of files) {
			if (isClaudeSubagentFile(file)) {
				subagentFiles.push(file);
			} else {
				mainFiles.push(file);
			}
		}
	}

	return {
		mainFiles,
		subagentFiles,
		allFiles: [...mainFiles, ...subagentFiles],
	};
}

function readClaudeHeadLines(
	filePath: string,
	maxBytes = 65536,
): Record<string, unknown>[] {
	const fd = openSync(filePath, "r");
	try {
		const buf = Buffer.alloc(maxBytes);
		const bytesRead = readSync(fd, buf, 0, maxBytes, 0);
		if (bytesRead <= 0) return [];
		const chunk = buf.subarray(0, bytesRead).toString("utf8");
		// Drop trailing incomplete line if we hit the cap.
		const text =
			bytesRead === maxBytes
				? chunk.slice(0, Math.max(0, chunk.lastIndexOf("\n")))
				: chunk;
		return parseJsonl(text).map(objectOrEmpty);
	} finally {
		closeSync(fd);
	}
}

export async function discoverClaudeSessions(
	paths: PlatformPathService,
	knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): Promise<SessionDiscoveryItem[]> {
	const { allFiles } = getClaudeSessionFiles(paths);
	const items: SessionDiscoveryItem[] = [];

	for (const filePath of allFiles) {
		try {
			const stat = statSync(filePath);
			const known = knownStamps?.get(filePath);
			if (
				known &&
				known.mtimeMs === stat.mtimeMs &&
				known.sizeBytes === stat.size
			) {
				items.push({
					sessionId: known.sessionId,
					harness: "claude",
					filePath,
					mtimeMs: stat.mtimeMs,
					sizeBytes: stat.size,
					cwd: known.cwd ?? null,
				});
				continue;
			}

			const defaultSessionId = path.basename(filePath, ".jsonl");
			const isSubagentFile = isClaudeSubagentFile(filePath);
			let sessionId = defaultSessionId;
			let cwd: string | null = null;

			// Peek head lines to extract exact session ID (main sessions) and cwd
			try {
				const lines = readClaudeHeadLines(filePath);
				for (const line of lines) {
					if (!isSubagentFile && sessionId === defaultSessionId) {
						sessionId = textOrNull(line.sessionId) ?? sessionId;
					}
					if (line.cwd) {
						cwd = normalizedCwd(line.cwd);
						break;
					}
				}
			} catch {
				// fallback
			}

			if (!cwd) {
				cwd = decodeClaudeProjectPath(getClaudeProjectDirName(filePath));
			}

			items.push({
				sessionId,
				harness: "claude",
				filePath,
				mtimeMs: stat.mtimeMs,
				sizeBytes: stat.size,
				cwd,
			});
		} catch {
			// Skip unreadable files
		}
	}

	return items;
}

function claudeMessageText(content: unknown): string | null {
	if (typeof content === "string") return textOrNull(content);
	if (Array.isArray(content)) {
		const parts: string[] = [];
		for (const item of content) {
			const obj = objectOrEmpty(item);
			if (obj.type === "text" || typeof item === "string") {
				const text = textOrNull(obj.text ?? item);
				if (text) parts.push(text);
			}
		}
		return parts.length > 0 ? parts.join("\n") : null;
	}
	const obj = objectOrEmpty(content);
	return textOrNull(obj.text);
}

export function readClaudeCatalogMetadata(
	paths: PlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];
	const { projectsRoot } = getClaudeRoots(paths);
	const resolvedProjectsPrefix = `${path.resolve(projectsRoot)}${path.sep}`;
	const files =
		options?.targetFiles && options.targetFiles.size > 0
			? [...options.targetFiles].filter((filePath) =>
					path.resolve(filePath).startsWith(resolvedProjectsPrefix),
				)
			: getClaudeSessionFiles(paths).allFiles;

	for (const filePath of files) {
		try {
			const defaultSessionId = path.basename(filePath, ".jsonl");
			const isSubagentFile = isClaudeSubagentFile(filePath);
			const lines = readClaudeHeadLines(filePath);

			let sessionId = defaultSessionId;
			let cwd: string | null = null;
			let startedAt: number | null = null;
			let summaryTitle: string | null = null;
			let firstUserText: string | null = null;
			let isSidechain = false;

			for (const line of lines) {
				if (!isSubagentFile && sessionId === defaultSessionId) {
					sessionId = textOrNull(line.sessionId) ?? sessionId;
				}
				if (!cwd && line.cwd) {
					cwd = normalizedCwd(line.cwd);
				}
				const ts = timestampMs(line.timestamp);
				if (ts !== null && (startedAt === null || ts < startedAt)) {
					startedAt = ts;
				}
				if (line.isSidechain === true) {
					isSidechain = true;
				}
				if (!summaryTitle && line.type === "summary") {
					summaryTitle = textOrNull(line.summary);
				}
				if (!firstUserText && line.type === "user" && line.isMeta !== true) {
					const message = objectOrEmpty(line.message);
					const raw = claudeMessageText(message.content ?? line.content);
					const cleaned = raw ? cleanUserMessage("claude", raw) : "";
					if (cleaned) firstUserText = cleaned;
				}
			}

			if (
				options?.targetSessionIds &&
				!options.targetSessionIds.has(sessionId)
			) {
				continue;
			}

			if (!cwd) {
				cwd = decodeClaudeProjectPath(getClaudeProjectDirName(filePath));
			}

			const sidecarMeta = isSubagentFile
				? readClaudeSubagentMetaSidecar(filePath)
				: { subagentRole: null, subagentType: null };

			entries.push({
				sessionId,
				title: summaryTitle ?? firstUserText ?? null,
				cwd,
				startedAt,
				isSubagent: isSubagentFile || isSidechain,
				parentSessionId: getClaudeParentSessionIdFromPath(filePath),
				subagentRole: sidecarMeta.subagentRole,
				subagentType: sidecarMeta.subagentType,
				source: { kind: "file", path: filePath },
			});
		} catch (error) {
			warnings.push(
				`Claude Code: could not read session metadata (${String(error)})`,
			);
		}
	}

	return { entries, warnings };
}
