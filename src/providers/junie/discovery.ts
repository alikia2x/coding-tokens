import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	normalizedCwd,
	objectOrEmpty,
	readJsonlFileSync,
	textOrNull,
	timestampMs,
} from "../../util";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";

export const JUNIE_SKIP_EVENT_KINDS = new Set([
	"AgentStateUpdatedEvent",
	"AgentCurrentStatusUpdatedEvent",
	"AgentPatchCreatedEvent",
]);

export interface JunieSessionFileMeta {
	sessionId: string;
	eventsPath: string;
	sessionDir: string;
	title: string | null;
	cwd: string | null;
	startedAt: number | null;
	mtimeMs: number;
	sizeBytes: number;
}

export function getJunieSessionEventFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const files = new Set<string>();
	for (const root of paths.resolveHarnessPaths("junie")) {
		if (!existsSync(root)) continue;
		const candidateSessionsDirs: string[] = [];
		if (path.basename(root) === "sessions") {
			candidateSessionsDirs.push(root);
		} else {
			const nested = path.join(root, "sessions");
			if (existsSync(nested)) candidateSessionsDirs.push(nested);
		}

		for (const sDir of candidateSessionsDirs) {
			try {
				if (!statSync(sDir).isDirectory()) continue;
				const entries = readdirSync(sDir, { withFileTypes: true }).sort(
					(a, b) => a.name.localeCompare(b.name),
				);
				for (const entry of entries) {
					if (!entry.isDirectory()) continue;
					const evPath = path.join(sDir, entry.name, "events.jsonl");
					if (existsSync(evPath)) {
						try {
							if (statSync(evPath).isFile()) {
								files.add(path.resolve(evPath));
							}
						} catch {
							// skip
						}
					}
				}
			} catch {
				// ignore unreadable dir
			}
		}
	}
	return Array.from(files).sort();
}

export function junieSessionTimestampFromId(sessionId: string): number | null {
	const parts = sessionId.split("-");
	if (parts[0] !== "session" || parts.length < 3) return null;
	const date = parts[1] ?? "";
	const time = parts[2] ?? "";
	if (!/^\d{6}$/.test(date) || !/^\d{6}$/.test(time)) return null;

	const yy = Number(date.slice(0, 2));
	const mm = Number(date.slice(2, 4));
	const dd = Number(date.slice(4, 6));
	const hh = Number(time.slice(0, 2));
	const mi = Number(time.slice(2, 4));
	const ss = Number(time.slice(4, 6));
	const parsed = new Date(2000 + yy, mm - 1, dd, hh, mi, ss).getTime();
	return Number.isFinite(parsed) ? parsed : null;
}

export function junieEventKind(row: Record<string, unknown>): string | null {
	const topKind = textOrNull(row.kind) ?? textOrNull(row.type);
	if (topKind && topKind !== "SessionA2uxEvent") return topKind;
	const nested = objectOrEmpty(objectOrEmpty(row.event).agentEvent);
	return textOrNull(nested.kind) ?? topKind;
}

function readJunieSummaryMeta(sessionDir: string): {
	title: string | null;
	cwd: string | null;
	startedAt: number | null;
} {
	let title: string | null = null;
	let cwd: string | null = null;
	let startedAt: number | null = null;

	const summaryPath = path.join(sessionDir, "summary.json");
	if (existsSync(summaryPath)) {
		try {
			const obj = objectOrEmpty(JSON.parse(readFileSync(summaryPath, "utf-8")));
			title =
				textOrNull(obj.taskName) ??
				textOrNull(obj.title) ??
				textOrNull(obj.name);
			cwd = normalizedCwd(obj.projectDir ?? obj.cwd ?? obj.workspace);
			startedAt = timestampMs(obj.createdAt ?? obj.updatedAt);
		} catch {
			// ignore invalid summary.json
		}
	}

	const indexPath = path.join(sessionDir, "index.jsonl");
	if (existsSync(indexPath)) {
		for (const rawRow of readJsonlFileSync(indexPath)) {
			const row = objectOrEmpty(rawRow);
			title =
				title ??
				textOrNull(row.taskName) ??
				textOrNull(row.title) ??
				textOrNull(row.name);
			cwd = cwd ?? normalizedCwd(row.projectDir ?? row.cwd ?? row.workspace);
			const ts = timestampMs(row.createdAt ?? row.timestampMs ?? row.updatedAt);
			if (ts !== null && (startedAt === null || ts < startedAt)) {
				startedAt = ts;
			}
		}
	}

	return { title, cwd, startedAt };
}

export function collectJunieSessions(
	paths: PlatformPathService = defaultPlatformPathService,
): JunieSessionFileMeta[] {
	const items: JunieSessionFileMeta[] = [];

	for (const eventsPath of getJunieSessionEventFiles(paths)) {
		const sessionDir = path.dirname(eventsPath);
		const sessionId = path.basename(sessionDir);
		if (!sessionId) continue;

		let mtimeMs = 0;
		let sizeBytes = 0;
		try {
			const st = statSync(eventsPath);
			mtimeMs = st.mtimeMs;
			sizeBytes = st.size;
		} catch {
			// ignore stat error
		}

		const summary = readJunieSummaryMeta(sessionDir);
		let title = summary.title;
		let cwd = summary.cwd;
		let startedAt = summary.startedAt ?? junieSessionTimestampFromId(sessionId);

		try {
			const raw = readFileSync(eventsPath, "utf-8");
			for (const line of raw.split(/\r?\n/)) {
				const trimmed = line.trim();
				if (!trimmed) continue;
				let row: Record<string, unknown>;
				try {
					row = objectOrEmpty(JSON.parse(trimmed));
				} catch {
					continue;
				}
				const kind = junieEventKind(row);
				if (kind && JUNIE_SKIP_EVENT_KINDS.has(kind)) continue;

				const ts = timestampMs(row.timestampMs ?? row.timestamp);
				if (ts !== null && (startedAt === null || ts < startedAt)) {
					startedAt = ts;
				}
				if (kind === "SessionTitleSetEvent") {
					title =
						textOrNull(row.name) ??
						textOrNull(row.title) ??
						textOrNull(objectOrEmpty(row.event).name) ??
						title;
				}
				if (!cwd) {
					cwd = normalizedCwd(row.projectDir ?? row.cwd);
				}
			}
		} catch {
			// skip unreadable events.jsonl
		}

		items.push({
			sessionId,
			eventsPath,
			sessionDir,
			title,
			cwd,
			startedAt: startedAt ?? (mtimeMs > 0 ? mtimeMs : null),
			mtimeMs,
			sizeBytes,
		});
	}

	return items.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function discoverJunieSessions(
	paths: PlatformPathService = defaultPlatformPathService,
): SessionDiscoveryItem[] {
	return collectJunieSessions(paths).map((s) => ({
		sessionId: s.sessionId,
		harness: "junie",
		filePath: s.eventsPath,
		mtimeMs: s.mtimeMs,
		sizeBytes: s.sizeBytes,
		startedAt: s.startedAt,
		...(s.cwd ? { cwd: s.cwd } : {}),
		...(s.title ? { title: s.title } : {}),
	}));
}

export function readJunieCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];

	for (const s of collectJunieSessions(paths)) {
		if (options?.targetFiles && !options.targetFiles.has(s.eventsPath)) {
			continue;
		}
		if (
			options?.targetSessionIds &&
			!options.targetSessionIds.has(s.sessionId)
		) {
			continue;
		}
		entries.push({
			sessionId: s.sessionId,
			title: s.title,
			cwd: s.cwd,
			startedAt: s.startedAt,
			source: { kind: "file", path: s.eventsPath },
		});
	}

	return { entries, warnings };
}
