import { createHash } from "node:crypto";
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

export interface KimiRoots {
	shareRoot: string;
	shareSessionsRoot: string;
	codeRoot: string;
	codeSessionsRoot: string;
}

export function getKimiRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): KimiRoots {
	const resolved = paths.resolveHarnessPaths("kimi");
	const shareRoot = resolved[0] ?? path.join(paths.getHomeDir(), ".kimi");
	const shareSessionsRoot = resolved[1] ?? path.join(shareRoot, "sessions");
	const codeRoot = resolved[2] ?? path.join(paths.getHomeDir(), ".kimi-code");
	const codeSessionsRoot = resolved[3] ?? path.join(codeRoot, "sessions");
	return { shareRoot, shareSessionsRoot, codeRoot, codeSessionsRoot };
}

export interface KimiPathInfo {
	filePath: string;
	layout: "legacy" | "kimi-code";
	sessionId: string;
	isSubagent: boolean;
	parentSessionId: string | null;
	subagentRole: string | null;
	subagentType: string | null;
	groupOrSlug: string;
	rootDir: string;
	agentId: string | null;
	hasContextFallback: boolean;
}

export function isKimiCodePath(filePath: string): boolean {
	const agentDir = path.dirname(filePath);
	const agentsDir = path.dirname(agentDir);
	return path.basename(agentsDir) === "agents";
}

export function isKimiLegacySubagentPath(filePath: string): boolean {
	const subDir = path.dirname(filePath);
	const subagentsDir = path.dirname(subDir);
	return path.basename(subagentsDir) === "subagents";
}

export function parseKimiPathInfo(
	filePath: string,
	roots: KimiRoots,
): KimiPathInfo | null {
	const base = path.basename(filePath);
	if (base !== "wire.jsonl" && base !== "context.jsonl") return null;

	const resolvedFile = path.resolve(filePath);
	const resolvedCodeSessions = path.resolve(roots.codeSessionsRoot);
	const resolvedShareSessions = path.resolve(roots.shareSessionsRoot);

	// Kimi Code layout: <codeRoot>/sessions/<slug>/<sid>/agents/<agentId>/wire.jsonl
	if (
		isKimiCodePath(resolvedFile) &&
		resolvedFile.startsWith(`${resolvedCodeSessions}${path.sep}`)
	) {
		const rel = path.relative(resolvedCodeSessions, resolvedFile);
		const parts = rel.split(path.sep);
		if (parts.length !== 5 || parts[2] !== "agents") return null;
		const [slug, sid, , agentId] = parts;
		if (!slug || !sid || !agentId) return null;
		const isSub = agentId !== "main";
		return {
			filePath: resolvedFile,
			layout: "kimi-code",
			sessionId: isSub ? `${sid}:${agentId}` : sid,
			isSubagent: isSub,
			parentSessionId: isSub ? sid : null,
			subagentRole: isSub ? agentId : null,
			subagentType: isSub ? "agent" : null,
			groupOrSlug: slug,
			rootDir: roots.codeRoot,
			agentId,
			hasContextFallback: base === "context.jsonl",
		};
	}

	// Legacy / Kimi CLI layout:
	// - Main: <shareRoot>/sessions/<group>/<sid>/wire.jsonl (or context.jsonl)
	// - Subagent: <shareRoot>/sessions/<group>/<sid>/subagents/<subId>/wire.jsonl
	const sessionRoots = [resolvedShareSessions, resolvedCodeSessions];
	for (const sRoot of sessionRoots) {
		if (!resolvedFile.startsWith(`${sRoot}${path.sep}`)) continue;
		const rel = path.relative(sRoot, resolvedFile);
		const parts = rel.split(path.sep);
		if (parts.length === 5 && parts[2] === "subagents") {
			const [group, sid, , subId] = parts;
			if (!group || !sid || !subId) return null;
			return {
				filePath: resolvedFile,
				layout: "legacy",
				sessionId: `${sid}:${subId}`,
				isSubagent: true,
				parentSessionId: sid,
				subagentRole: subId,
				subagentType: "subagent",
				groupOrSlug: group,
				rootDir:
					sRoot === resolvedCodeSessions ? roots.codeRoot : roots.shareRoot,
				agentId: subId,
				hasContextFallback: base === "context.jsonl",
			};
		}
		if (parts.length === 3) {
			const [group, sid] = parts;
			if (!group || !sid) return null;
			return {
				filePath: resolvedFile,
				layout: "legacy",
				sessionId: sid,
				isSubagent: false,
				parentSessionId: null,
				subagentRole: null,
				subagentType: null,
				groupOrSlug: group,
				rootDir:
					sRoot === resolvedCodeSessions ? roots.codeRoot : roots.shareRoot,
				agentId: null,
				hasContextFallback: base === "context.jsonl",
			};
		}
	}

	return null;
}

export function getKimiSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): KimiPathInfo[] {
	const roots = getKimiRoots(paths);
	const candidateRoots = Array.from(
		new Set([roots.shareSessionsRoot, roots.codeSessionsRoot]),
	).filter((dir) => existsSync(dir));

	const bySessionDir = new Map<
		string,
		{ wire?: KimiPathInfo; context?: KimiPathInfo }
	>();

	for (const sessionRoot of candidateRoots) {
		const files = walkFiles(
			sessionRoot,
			(_fp, name) => name === "wire.jsonl" || name === "context.jsonl",
		);
		for (const filePath of files) {
			const info = parseKimiPathInfo(filePath, roots);
			if (!info) continue;
			const dir = path.dirname(info.filePath);
			const bucket = bySessionDir.get(dir) ?? {};
			if (path.basename(info.filePath) === "wire.jsonl") {
				bucket.wire = info;
			} else {
				bucket.context = info;
			}
			bySessionDir.set(dir, bucket);
		}
	}

	const result: KimiPathInfo[] = [];
	for (const bucket of bySessionDir.values()) {
		if (bucket.wire) {
			// Check if wire.jsonl is non-empty, else prefer context.jsonl fallback if available
			try {
				const st = statSync(bucket.wire.filePath);
				if (st.size > 0 || !bucket.context) {
					result.push(bucket.wire);
					continue;
				}
			} catch {
				// fallback below
			}
		}
		if (bucket.context) {
			result.push(bucket.context);
		}
	}

	return result.sort((a, b) => a.filePath.localeCompare(b.filePath));
}

export function normalizeKimiModel(rawModel: string | null): string | null {
	if (!rawModel) return null;
	const trimmed = rawModel.trim();
	if (!trimmed) return null;
	if (
		trimmed.startsWith("__") &&
		trimmed.endsWith("__") &&
		trimmed.length >= 4
	) {
		return null;
	}
	return trimmed.startsWith("kimi-code/")
		? trimmed.slice("kimi-code/".length)
		: trimmed;
}

export function readKimiConfigModel(rootDir: string): string {
	const configPath = path.join(rootDir, "config.json");
	if (!existsSync(configPath)) return "kimi-for-coding";
	try {
		const parsed = objectOrEmpty(JSON.parse(readFileSync(configPath, "utf8")));
		return normalizeKimiModel(textOrNull(parsed.model)) ?? "kimi-for-coding";
	} catch {
		return "kimi-for-coding";
	}
}

export function readKimiCwdIndex(roots: KimiRoots): Map<string, string> {
	const map = new Map<string, string>();
	// 1. ~/.kimi/kimi.json work_dirs (md5 hash of path -> path)
	const metaPath = path.join(roots.shareRoot, "kimi.json");
	if (existsSync(metaPath)) {
		try {
			const meta = objectOrEmpty(JSON.parse(readFileSync(metaPath, "utf8")));
			const workDirs = Array.isArray(meta.work_dirs) ? meta.work_dirs : [];
			for (const entry of workDirs) {
				const rec = objectOrEmpty(entry);
				const p = textOrNull(rec.path);
				if (!p) continue;
				const hash = createHash("md5").update(p).digest("hex");
				map.set(hash, normalizedCwd(p) ?? p);
			}
		} catch {
			// ignore
		}
	}

	// 2. ~/.kimi-code/workspaces.json
	const wsPath = path.join(roots.codeRoot, "workspaces.json");
	if (existsSync(wsPath)) {
		try {
			const ws = objectOrEmpty(JSON.parse(readFileSync(wsPath, "utf8")));
			const workspaces = objectOrEmpty(ws.workspaces);
			for (const [slug, entry] of Object.entries(workspaces)) {
				const root = textOrNull(objectOrEmpty(entry).root);
				if (root) map.set(`slug:${slug}`, normalizedCwd(root) ?? root);
			}
		} catch {
			// ignore
		}
	}

	// 3. ~/.kimi-code/session_index.jsonl
	const idxPath = path.join(roots.codeRoot, "session_index.jsonl");
	if (existsSync(idxPath)) {
		try {
			const rows = parseJsonl(readFileSync(idxPath, "utf8")).map(objectOrEmpty);
			for (const row of rows) {
				const workDir = textOrNull(row.workDir);
				if (!workDir) continue;
				const cwd = normalizedCwd(workDir) ?? workDir;
				const sid = textOrNull(row.sessionId);
				if (sid) map.set(`sid:${sid}`, cwd);
				const sdir = textOrNull(row.sessionDir);
				if (sdir) map.set(`sid:${path.basename(sdir)}`, cwd);
			}
		} catch {
			// ignore
		}
	}

	return map;
}

export function readKimiSessionTitle(filePath: string): string | null {
	const dir = path.dirname(filePath);
	const statePath = path.join(dir, "state.json");
	if (existsSync(statePath)) {
		try {
			const state = objectOrEmpty(JSON.parse(readFileSync(statePath, "utf8")));
			const title = textOrNull(state.custom_title)?.trim();
			if (title && title !== "Untitled") return title;
		} catch {
			// ignore
		}
	}
	const metaPath = path.join(dir, "metadata.json");
	if (existsSync(metaPath)) {
		try {
			const meta = objectOrEmpty(JSON.parse(readFileSync(metaPath, "utf8")));
			const title = textOrNull(meta.title)?.trim();
			if (title && title !== "Untitled") return title;
		} catch {
			// ignore
		}
	}
	return null;
}

function kimiLineTimestampMs(row: Record<string, unknown>): number | null {
	if (typeof row.timestamp === "number" && Number.isFinite(row.timestamp)) {
		return row.timestamp > 0 ? Math.round(row.timestamp * 1000) : null;
	}
	if (typeof row.time === "number" && Number.isFinite(row.time)) {
		return row.time > 0 ? Math.round(row.time) : null;
	}
	if (typeof row.created_at === "number" && Number.isFinite(row.created_at)) {
		return row.created_at > 0 ? Math.round(row.created_at) : null;
	}
	return timestampMs(row.timestamp ?? row.time ?? row.created_at);
}

function extractKimiInputText(input: unknown): string {
	if (typeof input === "string") return input.trim();
	if (!Array.isArray(input)) return "";
	const parts: string[] = [];
	for (const raw of input) {
		const block = objectOrEmpty(raw);
		if (block.type === "text" && typeof block.text === "string") {
			parts.push(block.text);
		}
	}
	return parts.join("\n").trim();
}

export function peekKimiMetadata(
	info: KimiPathInfo,
	cwdIndex: Map<string, string>,
): {
	cwd: string | null;
	startedAt: number | null;
	title: string | null;
} {
	const rows = parseJsonl(readFileSync(info.filePath, "utf8")).map(
		objectOrEmpty,
	);
	let cwd: string | null = null;
	let startedAt: number | null = null;
	let firstPrompt: string | null = null;

	for (const row of rows) {
		const ts = kimiLineTimestampMs(row);
		if (ts !== null && (startedAt === null || ts < startedAt)) {
			startedAt = ts;
		}
		if (row.type === "config.update" && row.cwd) {
			cwd = normalizedCwd(row.cwd) ?? cwd;
		}
		if (!firstPrompt) {
			if (row.type === "turn.prompt" || row.type === "turn.steer") {
				const text = extractKimiInputText(row.input);
				if (text) firstPrompt = text.slice(0, 100);
			} else if (row.type === "user" && typeof row.content === "string") {
				firstPrompt = row.content.trim().slice(0, 100) || null;
			} else {
				const msg = objectOrEmpty(row.message);
				if (msg.type === "TurnBegin") {
					const payload = objectOrEmpty(msg.payload);
					const text = extractKimiInputText(payload.user_input);
					if (text) firstPrompt = text.slice(0, 100);
				}
			}
		}
	}

	if (!cwd) {
		const rawParentSid = info.parentSessionId ?? info.sessionId;
		cwd =
			cwdIndex.get(`slug:${info.groupOrSlug}`) ??
			cwdIndex.get(`sid:${rawParentSid}`) ??
			cwdIndex.get(info.groupOrSlug) ??
			null;
	}

	const title = readKimiSessionTitle(info.filePath) ?? firstPrompt;
	return { cwd, startedAt, title };
}

export function isKimiAvailable(
	paths: PlatformPathService = defaultPlatformPathService,
): boolean {
	return getKimiSessionFiles(paths).length > 0;
}

export function formatKimiSubagentTitle(meta: {
	subagentRole?: string | null;
	subagentType?: string | null;
	isReview?: boolean;
}): string {
	const role = meta.subagentRole?.trim();
	if (role) return `Agent: ${role}`;
	return "Subagent";
}

export async function discoverKimiSessions(
	paths: PlatformPathService,
	knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): Promise<SessionDiscoveryItem[]> {
	const roots = getKimiRoots(paths);
	const files = getKimiSessionFiles(paths);
	const cwdIndex = readKimiCwdIndex(roots);
	const items: SessionDiscoveryItem[] = [];

	for (const info of files) {
		try {
			const stat = statSync(info.filePath);
			const known = knownStamps?.get(info.filePath);
			if (
				known &&
				known.mtimeMs === stat.mtimeMs &&
				known.sizeBytes === stat.size
			) {
				items.push({
					...known,
					harness: "kimi",
					filePath: info.filePath,
					mtimeMs: stat.mtimeMs,
					sizeBytes: stat.size,
				});
				continue;
			}
			const meta = peekKimiMetadata(info, cwdIndex);
			items.push({
				sessionId: info.sessionId,
				harness: "kimi",
				filePath: info.filePath,
				mtimeMs: stat.mtimeMs,
				sizeBytes: stat.size,
				cwd: meta.cwd,
				title: meta.title,
				startedAt: meta.startedAt,
				isSubagent: info.isSubagent,
				parentSessionId: info.parentSessionId,
				subagentRole: info.subagentRole,
				subagentType: info.subagentType,
			});
		} catch {
			// Skip unreadable files
		}
	}

	return items;
}

export function readKimiCatalogMetadata(
	paths: PlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];
	const roots = getKimiRoots(paths);
	const files = getKimiSessionFiles(paths);
	const cwdIndex = readKimiCwdIndex(roots);

	for (const info of files) {
		if (options?.targetFiles && !options.targetFiles.has(info.filePath)) {
			continue;
		}
		if (
			options?.targetSessionIds &&
			!options.targetSessionIds.has(info.sessionId)
		) {
			continue;
		}
		try {
			const meta = peekKimiMetadata(info, cwdIndex);
			entries.push({
				sessionId: info.sessionId,
				title: meta.title,
				cwd: meta.cwd,
				startedAt: meta.startedAt,
				isSubagent: info.isSubagent,
				parentSessionId: info.parentSessionId,
				subagentRole: info.subagentRole,
				subagentType: info.subagentType,
				source: { kind: "file", path: info.filePath },
			});
		} catch (error) {
			warnings.push(
				`Kimi CLI: could not read session metadata (${String(error)})`,
			);
		}
	}

	return { entries, warnings };
}
