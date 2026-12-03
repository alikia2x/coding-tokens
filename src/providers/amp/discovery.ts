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

export interface AmpSubagentMeta {
	isSubagent: boolean;
	parentSessionId: string | null;
}

export function extractAmpCwd(thread: Record<string, unknown>): string | null {
	const direct = normalizedCwd(thread.cwd);
	if (direct) return direct;

	const env = objectOrEmpty(thread.env);
	const initial = objectOrEmpty(env.initial);
	const trees = Array.isArray(initial.trees) ? initial.trees : [];
	for (const rawTree of trees) {
		const tree = objectOrEmpty(rawTree);
		const uri = textOrNull(tree.uri);
		if (uri?.startsWith("file://")) {
			const stripped = normalizedCwd(
				decodeURIComponent(uri.slice("file://".length)),
			);
			if (stripped) return stripped;
		}
		const displayName = textOrNull(tree.displayName);
		if (
			displayName &&
			(displayName.startsWith("/") || /^[A-Za-z]:\\/.test(displayName))
		) {
			const fromDisplay = normalizedCwd(displayName);
			if (fromDisplay) return fromDisplay;
		}
	}
	return null;
}

export function parseAmpSubagentMeta(
	thread: Record<string, unknown>,
	sessionId: string,
): AmpSubagentMeta {
	const directParent =
		textOrNull(thread.parentThreadId) ??
		textOrNull(thread.parent_thread_id) ??
		textOrNull(thread.parentSessionId);
	if (directParent && directParent !== sessionId) {
		return { isSubagent: true, parentSessionId: directParent };
	}

	const relationships = Array.isArray(thread.relationships)
		? thread.relationships
		: [];
	for (const rawRel of relationships) {
		const rel = objectOrEmpty(rawRel);
		const role = textOrNull(rel.role)?.toLowerCase();
		const target = textOrNull(rel.threadID) ?? textOrNull(rel.threadId);
		if (
			(role === "parent" || role === "origin") &&
			target &&
			target !== sessionId
		) {
			return { isSubagent: true, parentSessionId: target };
		}
	}

	return { isSubagent: false, parentSessionId: null };
}

export function getAmpThreadFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const files = new Set<string>();
	for (const root of paths.resolveHarnessPaths("amp")) {
		if (!existsSync(root)) continue;
		try {
			const stat = statSync(root);
			if (stat.isFile()) {
				const base = path.basename(root);
				if (base.startsWith("T-") && base.endsWith(".json")) {
					files.add(path.resolve(root));
				}
				continue;
			}
			if (!stat.isDirectory()) continue;
		} catch {
			continue;
		}

		for (const file of walkFiles(
			root,
			(_filePath, name) => name.startsWith("T-") && name.endsWith(".json"),
		)) {
			files.add(path.resolve(file));
		}
	}
	return Array.from(files).sort();
}

export function parseAmpThreadFile(
	filePath: string,
): Record<string, unknown> | null {
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf-8"));
		const obj = objectOrEmpty(parsed);
		return Object.keys(obj).length > 0 ? obj : null;
	} catch {
		return null;
	}
}

export function extractAmpThreadTimestamps(
	thread: Record<string, unknown>,
	fallbackMtimeMs: number,
): { startedAt: number | null; latest: number | null } {
	const created = timestampMs(thread.created);
	let startedAt = created;
	let latest = created;

	const messages = Array.isArray(thread.messages) ? thread.messages : [];
	for (const rawMsg of messages) {
		const msg = objectOrEmpty(rawMsg);
		const usage = objectOrEmpty(msg.usage);
		const ts = timestampMs(usage.timestamp) ?? timestampMs(msg.timestamp);
		if (ts !== null) {
			if (startedAt === null || ts < startedAt) startedAt = ts;
			if (latest === null || ts > latest) latest = ts;
		}
	}

	const ledger = objectOrEmpty(thread.usageLedger);
	const events = Array.isArray(ledger.events) ? ledger.events : [];
	for (const rawEv of events) {
		const ev = objectOrEmpty(rawEv);
		const ts = timestampMs(ev.timestamp);
		if (ts !== null) {
			if (startedAt === null || ts < startedAt) startedAt = ts;
			if (latest === null || ts > latest) latest = ts;
		}
	}

	return {
		startedAt: startedAt ?? (fallbackMtimeMs > 0 ? fallbackMtimeMs : null),
		latest: latest ?? (fallbackMtimeMs > 0 ? fallbackMtimeMs : null),
	};
}

export function discoverAmpSessions(
	paths: PlatformPathService = defaultPlatformPathService,
): SessionDiscoveryItem[] {
	const byId = new Map<string, SessionDiscoveryItem>();

	for (const filePath of getAmpThreadFiles(paths)) {
		let mtimeMs = 0;
		let sizeBytes = 0;
		try {
			const st = statSync(filePath);
			mtimeMs = st.mtimeMs;
			sizeBytes = st.size;
		} catch {
			// ignore stat error
		}

		const thread = parseAmpThreadFile(filePath);
		if (!thread) continue;

		const sessionId = textOrNull(thread.id) ?? path.basename(filePath, ".json");
		const existing = byId.get(sessionId);
		if (existing && existing.mtimeMs >= mtimeMs) continue;

		const title = textOrNull(thread.title);
		const cwd = extractAmpCwd(thread);
		const sub = parseAmpSubagentMeta(thread, sessionId);
		const { startedAt } = extractAmpThreadTimestamps(thread, mtimeMs);

		byId.set(sessionId, {
			sessionId,
			harness: "amp",
			filePath,
			mtimeMs,
			sizeBytes,
			startedAt,
			...(cwd ? { cwd } : {}),
			...(title ? { title } : {}),
			...(sub.isSubagent ? { isSubagent: true } : {}),
			...(sub.parentSessionId ? { parentSessionId: sub.parentSessionId } : {}),
		});
	}

	return Array.from(byId.values()).sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function readAmpCatalogMetadata(
	paths: PlatformPathService = defaultPlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const seenIds = new Set<string>();
	const warnings: string[] = [];

	for (const filePath of getAmpThreadFiles(paths)) {
		if (options?.targetFiles && !options.targetFiles.has(filePath)) continue;
		const thread = parseAmpThreadFile(filePath);
		if (!thread) continue;

		const sessionId = textOrNull(thread.id) ?? path.basename(filePath, ".json");
		if (seenIds.has(sessionId)) continue;
		if (options?.targetSessionIds && !options.targetSessionIds.has(sessionId)) {
			continue;
		}
		seenIds.add(sessionId);

		const sub = parseAmpSubagentMeta(thread, sessionId);
		const { startedAt } = extractAmpThreadTimestamps(thread, 0);
		entries.push({
			sessionId,
			title: textOrNull(thread.title),
			cwd: extractAmpCwd(thread),
			startedAt,
			source: { kind: "file", path: filePath },
			...(sub.isSubagent ? { isSubagent: true } : {}),
			...(sub.parentSessionId ? { parentSessionId: sub.parentSessionId } : {}),
		});
	}

	return { entries, warnings };
}
