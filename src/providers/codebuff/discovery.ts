import { existsSync, readFileSync, statSync } from "node:fs";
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

export function getCodebuffRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	return paths.resolveHarnessPaths("codebuff");
}

export function getCodebuffProjectRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const roots = getCodebuffRoots(paths);
	const out: string[] = [];
	const seen = new Set<string>();
	for (const root of roots) {
		const candidate =
			path.basename(root) === "projects" ? root : path.join(root, "projects");
		if (!seen.has(candidate)) {
			seen.add(candidate);
			out.push(candidate);
		}
	}
	return out;
}

export function getCodebuffSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const roots = getCodebuffRoots(paths);
	const files: string[] = [];
	const seen = new Set<string>();

	for (const root of roots) {
		const projectsDir =
			path.basename(root) === "projects" ? root : path.join(root, "projects");
		if (!existsSync(projectsDir)) continue;
		for (const filePath of walkFiles(
			projectsDir,
			(fp) => path.basename(fp) === "chat-messages.json",
		)) {
			const resolved = path.resolve(filePath);
			if (!seen.has(resolved)) {
				seen.add(resolved);
				files.push(resolved);
			}
		}
	}
	return files.sort();
}

export function isCodebuffAvailable(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	return getCodebuffProjectRoots(paths).some((dir) => existsSync(dir));
}

export function parseCodebuffChatIdToIso(chatId: string): string | null {
	const tIndex = chatId.indexOf("T");
	if (tIndex <= 0) return null;
	const datePart = chatId.slice(0, tIndex);
	const timePart = chatId.slice(tIndex);
	let replaced = 0;
	const fixedTime = timePart.replace(/-/g, () => {
		replaced += 1;
		return replaced <= 2 ? ":" : "-";
	});
	const candidate = `${datePart}${fixedTime}`;
	return timestampMs(candidate) != null ? candidate : null;
}

function readJsonObjectSafe(filePath: string): Record<string, unknown> {
	if (!existsSync(filePath)) return {};
	try {
		return objectOrEmpty(JSON.parse(readFileSync(filePath, "utf8")));
	} catch {
		return {};
	}
}

export function readChatMessagesArray(filePath: string): unknown[] {
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
		if (Array.isArray(parsed)) return parsed;
		const obj = objectOrEmpty(parsed);
		if (Array.isArray(obj.messages)) return obj.messages;
		return [];
	} catch {
		return [];
	}
}

export interface CodebuffSessionEntry {
	sessionId: string;
	chatId: string;
	projectSlug: string;
	channel: string;
	filePath: string;
	mtimeMs: number;
	fileSize: number;
	cwd: string | null;
	model: string | null;
	title: string | null;
	startedAt: string | null;
	agentType: string | null;
}

export function discoverCodebuffEntries(
	paths: PlatformPathService = defaultPlatformPathService,
): CodebuffSessionEntry[] {
	const files = getCodebuffSessionFiles(paths);
	const entries: CodebuffSessionEntry[] = [];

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

		const chatDir = path.dirname(filePath);
		const chatId = path.basename(chatDir);
		const chatsDir = path.dirname(chatDir);
		const projectDir = path.dirname(chatsDir);
		const projectSlug = path.basename(projectDir);
		const projectsDir = path.dirname(projectDir);
		const channel = path.basename(path.dirname(projectsDir)) || "codebuff";

		const runState = readJsonObjectSafe(path.join(chatDir, "run-state.json"));
		const chatMeta = readJsonObjectSafe(path.join(chatDir, "chat-meta.json"));

		const messages = readChatMessagesArray(filePath);
		let firstUserPrompt: string | null = null;
		let firstModel: string | null = null;
		let firstTimestamp: string | null = null;

		for (const raw of messages) {
			const msg = objectOrEmpty(raw);
			const variant = textOrNull(msg.variant);
			const role = textOrNull(msg.role);
			const meta = objectOrEmpty(msg.metadata);
			firstTimestamp =
				firstTimestamp ??
				textOrNull(msg.sentAt ?? msg.timestamp ?? msg.createdAt);

			if ((variant === "user" || role === "user") && !firstUserPrompt) {
				const content = textOrNull(msg.content);
				if (content?.trim()) {
					firstUserPrompt = content.trim().slice(0, 80);
				}
			}
			if (
				(variant === "ai" || variant === "agent" || role === "assistant") &&
				!firstModel
			) {
				firstModel = textOrNull(meta.model ?? msg.model);
			}
		}

		const cwd = normalizedCwd(
			runState.cwd ??
				runState.projectRoot ??
				chatMeta.cwd ??
				chatMeta.projectPath,
		);
		const title =
			textOrNull(chatMeta.title ?? chatMeta.firstPrompt) ?? firstUserPrompt;
		const startedAt =
			textOrNull(chatMeta.createdAt) ??
			firstTimestamp ??
			parseCodebuffChatIdToIso(chatId);
		const agentType = textOrNull(runState.agentType);
		const sessionId = `${channel}:${projectSlug}:${chatId}`;

		entries.push({
			sessionId,
			chatId,
			projectSlug,
			channel,
			filePath,
			mtimeMs,
			fileSize,
			cwd,
			model: firstModel,
			title,
			startedAt,
			agentType,
		});
	}

	return entries;
}

export function discoverCodebuffSessions(
	paths: PlatformPathService = defaultPlatformPathService,
	_knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): SessionDiscoveryItem[] {
	return discoverCodebuffEntries(paths).map((entry) => ({
		harness: "codebuff",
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

export function findCodebuffEntry(
	paths: PlatformPathService,
	sessionIdOrPath: string,
): CodebuffSessionEntry | null {
	const entries = discoverCodebuffEntries(paths);
	const resolvedTarget = path.resolve(sessionIdOrPath);
	for (const entry of entries) {
		if (
			entry.sessionId === sessionIdOrPath ||
			entry.chatId === sessionIdOrPath ||
			path.resolve(entry.filePath) === resolvedTarget
		) {
			return entry;
		}
	}
	return null;
}

export function readCodebuffCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries = discoverCodebuffEntries(paths);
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
