import {
	closeSync,
	existsSync,
	openSync,
	readFileSync,
	readSync,
	statSync,
} from "node:fs";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	normalizedCwd,
	objectOrEmpty,
	parseJsonl,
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

export interface DshSessionLog {
	filePath: string;
	generation: number;
}

export interface DshSessionMeta {
	sessionId: string;
	cwd: string | null;
	createdAt: number | null;
	title?: string;
	isSubagent: boolean;
	isReview: boolean;
	parentSessionId: string | null;
	subagentRole: string | null;
	subagentType: string | null;
}

export interface DshDelegationInfo {
	parentSessionId: string;
	childSessionId: string;
	subagentRole: string | null;
	subagentType: string | null;
	description: string | null;
}

const DSH_LOG_NAME_RE = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd?)?$/u;
const DSH_ZSTD_RE = /\.zstd?$/u;

export function generationOf(name: string): number {
	const match = name.match(DSH_LOG_NAME_RE);
	return match?.[1] ? Number(match[1]) : 0;
}

export function getDshRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const resolved = paths.resolveHarnessPaths("dsh");
	return resolved.filter((root) => existsSync(path.join(root, "sessions")));
}

export function collectDshLogs(paths: PlatformPathService): DshSessionLog[] {
	const existingRoots = getDshRoots(paths);
	const logs: DshSessionLog[] = [];

	for (const root of existingRoots) {
		const candidates = walkFiles(
			path.join(root, "sessions"),
			(_filePath, name) => DSH_LOG_NAME_RE.test(name),
		);
		const bySessionDirectory = new Map<string, DshSessionLog>();
		for (const filePath of candidates) {
			const candidate: DshSessionLog = {
				filePath,
				generation: generationOf(path.basename(filePath)),
			};
			const key = path.dirname(filePath);
			const current = bySessionDirectory.get(key);
			if (
				!current ||
				candidate.generation > current.generation ||
				(candidate.generation === current.generation &&
					DSH_ZSTD_RE.test(filePath))
			) {
				bySessionDirectory.set(key, candidate);
			}
		}
		logs.push(...bySessionDirectory.values());
	}

	return logs;
}

function parseJsonObject(value: unknown): Record<string, unknown> {
	if (typeof value === "string") {
		try {
			return objectOrEmpty(JSON.parse(value));
		} catch {
			return {};
		}
	}
	return objectOrEmpty(value);
}

function extractSubagentObj(
	header: Record<string, unknown>,
	headerData: Record<string, unknown>,
): Record<string, unknown> {
	const fromHeader = objectOrEmpty(header.subagent);
	if (Object.keys(fromHeader).length > 0) return fromHeader;
	return objectOrEmpty(headerData.subagent);
}

export function extractDshSessionMeta(
	events: Record<string, unknown>[],
	fallbackSessionId: string,
): DshSessionMeta {
	const header =
		events.find(
			(event) => event.type === "session" || event.type === "session/start",
		) ?? {};
	const headerData = objectOrEmpty(header.data);
	const subagentObj = extractSubagentObj(header, headerData);

	const sessionId =
		textOrNull(header.id) ??
		textOrNull(headerData.id) ??
		textOrNull(header.sessionId) ??
		textOrNull(headerData.sessionId) ??
		fallbackSessionId;

	let cwd = normalizedCwd(header.cwd ?? headerData.cwd);
	const createdAt =
		timestampMs(header.createdAt ?? headerData.createdAt ?? header.time) ??
		null;
	let title = textOrNull(header.title ?? headerData.title) ?? undefined;

	let metaOrigin: string | null = null;
	let metaParentSessionId: string | null = null;
	let metaDelegationDepth = 0;
	let metaSubagentRole: string | null = null;
	let metaSubagentType: string | null = null;
	let metaIsSubagent = false;

	for (const event of events) {
		const type = textOrNull(event.type) ?? "";
		const data = objectOrEmpty(event.data);
		if (type === "session/title") {
			title = textOrNull(data.title ?? event.title) ?? title;
		} else if (type === "session/metadata" || type === "subagent/start") {
			cwd ??= normalizedCwd(data.cwd ?? event.cwd);
			title ??= textOrNull(data.title ?? event.title) ?? undefined;
			metaOrigin ??= textOrNull(data.origin ?? event.origin);
			metaParentSessionId ??= textOrNull(
				data.parentSessionId ??
					data.parent_session_id ??
					data.parentSession ??
					data.parent_session ??
					event.parentSessionId ??
					event.parent_session_id,
			);
			metaDelegationDepth = Math.max(
				metaDelegationDepth,
				Number(data.delegationDepth ?? data.delegation_depth ?? 0) || 0,
			);
			metaSubagentRole ??= textOrNull(
				data.subagentRole ?? data.subagent_role ?? data.role,
			);
			metaSubagentType ??= textOrNull(
				data.subagentType ?? data.subagent_type ?? data.type,
			);
			if (type === "subagent/start" || data.isSubagent === true) {
				metaIsSubagent = true;
			}
		}
	}

	const origin = (
		textOrNull(header.origin ?? headerData.origin ?? metaOrigin) ?? ""
	).toLowerCase();
	const parentSessionId =
		textOrNull(
			header.parentSessionId ??
				header.parent_session_id ??
				header.parentSession ??
				header.parent_session ??
				headerData.parentSessionId ??
				headerData.parent_session_id ??
				headerData.parentSession ??
				headerData.parent_session ??
				subagentObj.parentSessionId ??
				subagentObj.parent_session_id ??
				subagentObj.parentSession ??
				subagentObj.parent_session,
		) ?? metaParentSessionId;
	const delegationDepth = Math.max(
		Number(
			header.delegationDepth ??
				header.delegation_depth ??
				headerData.delegationDepth ??
				headerData.delegation_depth ??
				0,
		) || 0,
		metaDelegationDepth,
	);
	const stringSubagent =
		(typeof header.subagent === "string"
			? textOrNull(header.subagent)
			: null) ??
		(typeof headerData.subagent === "string"
			? textOrNull(headerData.subagent)
			: null);
	const isSubagent =
		origin === "subagent" ||
		parentSessionId !== null ||
		delegationDepth > 0 ||
		header.isSubagent === true ||
		header.is_subagent === true ||
		headerData.isSubagent === true ||
		headerData.is_subagent === true ||
		stringSubagent !== null ||
		Object.keys(subagentObj).length > 0 ||
		metaIsSubagent;
	const isReview =
		origin === "review" ||
		header.isReview === true ||
		headerData.isReview === true;
	const subagentRole =
		textOrNull(
			header.subagentRole ??
				header.subagent_role ??
				headerData.subagentRole ??
				headerData.subagent_role ??
				subagentObj.role ??
				subagentObj.agentRole ??
				subagentObj.agent_role ??
				stringSubagent,
		) ?? metaSubagentRole;
	const subagentType =
		textOrNull(
			header.subagentType ??
				header.subagent_type ??
				headerData.subagentType ??
				headerData.subagent_type ??
				subagentObj.type ??
				subagentObj.subagentType ??
				subagentObj.subagent_type,
		) ?? metaSubagentType;

	return {
		sessionId,
		cwd,
		createdAt,
		title,
		isSubagent,
		isReview,
		parentSessionId,
		subagentRole,
		subagentType,
	};
}

function extractChildSessionIdFromOutput(output: unknown): string | null {
	if (typeof output === "string") {
		const parsed = parseJsonObject(output);
		if (Object.keys(parsed).length > 0) {
			return extractChildSessionIdFromOutput(parsed);
		}
		const match = output.match(
			/(?:sessionId|session_id|childSessionId)["']?\s*[:=]\s*["']?([A-Za-z0-9_-]+)/u,
		);
		return match?.[1] ?? null;
	}
	const obj = objectOrEmpty(output);
	const direct = textOrNull(
		obj.sessionId ??
			obj.session_id ??
			obj.childSessionId ??
			obj.child_session_id ??
			obj.subagentSessionId ??
			obj.subagent_session_id,
	);
	if (direct) return direct;
	if (Array.isArray(output)) {
		for (const item of output) {
			const found = extractChildSessionIdFromOutput(item);
			if (found) return found;
		}
	}
	if (obj.content !== undefined) {
		return extractChildSessionIdFromOutput(obj.content);
	}
	return null;
}

export function extractDshDelegations(
	events: Record<string, unknown>[],
	parentSessionId: string,
): DshDelegationInfo[] {
	const pendingCalls = new Map<
		string,
		{
			subagentRole: string | null;
			subagentType: string | null;
			description: string | null;
		}
	>();
	const delegations: DshDelegationInfo[] = [];

	for (const event of events) {
		const type = textOrNull(event.type) ?? "";
		const data = objectOrEmpty(event.data);
		if (type === "tool/call") {
			const name = (textOrNull(data.name) ?? "").toLowerCase();
			if (
				name !== "delegate_task" &&
				name !== "subagent" &&
				name !== "spawn_agent"
			) {
				continue;
			}
			const callId = textOrNull(data.callId);
			if (!callId) continue;
			const args = parseJsonObject(data.arguments);
			pendingCalls.set(callId, {
				subagentRole: textOrNull(
					args.subagent_role ?? args.subagentRole ?? args.role ?? args.agent,
				),
				subagentType:
					textOrNull(args.subagent_type ?? args.subagentType) ?? name,
				description: textOrNull(args.description ?? args.title),
			});
			continue;
		}
		if (type === "tool/result") {
			const callId = textOrNull(data.callId);
			if (!callId) continue;
			const call = pendingCalls.get(callId);
			if (!call) continue;
			const message = objectOrEmpty(data.message);
			const childSessionId =
				extractChildSessionIdFromOutput(data.result) ??
				extractChildSessionIdFromOutput(data.metadata) ??
				extractChildSessionIdFromOutput(message.content) ??
				extractChildSessionIdFromOutput(data.content);
			if (childSessionId) {
				delegations.push({
					parentSessionId,
					childSessionId,
					subagentRole: call.subagentRole,
					subagentType: call.subagentType,
					description: call.description,
				});
			}
		}
	}

	return delegations;
}

export function readDshSessionHeader(filePath: string): {
	id?: string;
	cwd?: string | null;
	parentSessionId?: string | null;
	isSubagent?: boolean;
} | null {
	try {
		let headText = "";
		if (DSH_ZSTD_RE.test(filePath)) {
			headText = zstdDecompressSync(readFileSync(filePath)).toString("utf8");
		} else {
			const fd = openSync(filePath, "r");
			try {
				const buf = Buffer.alloc(32768);
				const bytesRead = readSync(fd, buf, 0, buf.length, 0);
				headText = buf.subarray(0, bytesRead).toString("utf8");
			} finally {
				closeSync(fd);
			}
		}
		let start = 0;
		for (let lineIdx = 0; lineIdx < 20 && start < headText.length; lineIdx++) {
			const nl = headText.indexOf("\n", start);
			const rawLine =
				nl === -1 ? headText.slice(start) : headText.slice(start, nl);
			start = nl === -1 ? headText.length : nl + 1;
			const trimmed = rawLine.trim();
			if (!trimmed) continue;
			const parsed = objectOrEmpty(JSON.parse(trimmed));
			if (parsed.type !== "session" && parsed.type !== "session/start")
				continue;
			const meta = extractDshSessionMeta(
				[parsed],
				path.basename(path.dirname(filePath)),
			);
			return {
				id: meta.sessionId,
				cwd: meta.cwd,
				parentSessionId: meta.parentSessionId,
				isSubagent: meta.isSubagent,
			};
		}
	} catch {}
	return null;
}

export async function discoverDshSessions(
	paths: PlatformPathService,
	knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): Promise<SessionDiscoveryItem[]> {
	const logs = collectDshLogs(paths);
	const items: SessionDiscoveryItem[] = [];
	const parentIds = new Map<string, string>();

	for (const log of logs) {
		try {
			const stat = statSync(log.filePath);
			const known = knownStamps?.get(log.filePath);
			if (
				known &&
				known.mtimeMs === stat.mtimeMs &&
				known.sizeBytes === stat.size
			) {
				items.push({
					sessionId: known.sessionId,
					harness: "dsh",
					filePath: log.filePath,
					mtimeMs: stat.mtimeMs,
					sizeBytes: stat.size,
					cwd: known.cwd ?? null,
				});
				continue;
			}

			let sessionId = path.basename(path.dirname(log.filePath));
			let cwd: string | null = null;
			let parentSessionId: string | null = null;

			const header = readDshSessionHeader(log.filePath);
			if (header) {
				if (header.id) sessionId = header.id;
				cwd = header.cwd ?? null;
				parentSessionId = header.parentSessionId ?? null;
			} else {
				try {
					const events = readJsonlFileSync(log.filePath).map(objectOrEmpty);
					const meta = extractDshSessionMeta(events, sessionId);
					sessionId = meta.sessionId;
					cwd = meta.cwd;
					parentSessionId = meta.parentSessionId;
				} catch {
					// fallback to folder name
				}
			}

			if (parentSessionId) {
				parentIds.set(sessionId, parentSessionId);
			}

			items.push({
				sessionId,
				harness: "dsh",
				filePath: log.filePath,
				mtimeMs: stat.mtimeMs,
				sizeBytes: stat.size,
				cwd,
			});
		} catch {
			// skip unreadable
		}
	}

	if (parentIds.size > 0) {
		const cwdBySession = new Map<string, string>();
		for (const item of items) {
			if (item.cwd) cwdBySession.set(item.sessionId, item.cwd);
		}
		for (const item of items) {
			if (item.cwd) continue;
			const parentId = parentIds.get(item.sessionId);
			if (parentId) {
				const inheritedCwd = cwdBySession.get(parentId);
				if (inheritedCwd) item.cwd = inheritedCwd;
			}
		}
	}

	return items;
}

function dshContentText(value: unknown): string | null {
	if (typeof value === "string") return textOrNull(value);
	if (Array.isArray(value)) {
		const parts: string[] = [];
		for (const item of value) {
			const obj = objectOrEmpty(item);
			const text = textOrNull(obj.text ?? item);
			if (text) parts.push(text);
		}
		return parts.length > 0 ? parts.join("\n") : null;
	}
	const obj = objectOrEmpty(value);
	return textOrNull(obj.text);
}

export function formatDshSubagentTitle(meta: {
	subagentRole?: string | null;
	subagentType?: string | null;
	isReview?: boolean;
}): string {
	if (meta.subagentRole) return `Subagent (${meta.subagentRole})`;
	if (meta.subagentType && meta.subagentType !== "subagent") {
		return `Subagent: ${meta.subagentType}`;
	}
	return "Subagent";
}

export function readDshCatalogMetadata(
	paths: PlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];
	const seen = new Set<string>();
	const delegations = new Map<string, DshDelegationInfo>();

	const files =
		options?.targetFiles && options.targetFiles.size > 0
			? [...options.targetFiles].filter((filePath) =>
					DSH_LOG_NAME_RE.test(path.basename(filePath)),
				)
			: collectDshLogs(paths).map((log) => log.filePath);

	for (const filePath of files) {
		try {
			const events = (
				DSH_ZSTD_RE.test(filePath)
					? parseJsonl(
							zstdDecompressSync(readFileSync(filePath)).toString("utf8"),
						)
					: readJsonlFileSync(filePath)
			).map(objectOrEmpty);
			const fallbackId = path.basename(path.dirname(filePath));
			const meta = extractDshSessionMeta(events, fallbackId);
			for (const delegation of extractDshDelegations(events, meta.sessionId)) {
				if (!delegations.has(delegation.childSessionId)) {
					delegations.set(delegation.childSessionId, delegation);
				}
			}
			if (
				options?.targetSessionIds &&
				!options.targetSessionIds.has(meta.sessionId)
			) {
				continue;
			}
			if (seen.has(meta.sessionId)) continue;
			seen.add(meta.sessionId);

			let firstUserText: string | null = null;
			for (const event of events) {
				if (textOrNull(event.type) !== "user/message") continue;
				const data = objectOrEmpty(event.data);
				firstUserText = dshContentText(data.content);
				if (firstUserText) break;
			}

			entries.push({
				sessionId: meta.sessionId,
				title: meta.title ?? firstUserText ?? null,
				cwd: meta.cwd,
				startedAt: meta.createdAt,
				isSubagent: meta.isSubagent,
				isReview: meta.isReview,
				parentSessionId: meta.parentSessionId,
				subagentRole: meta.subagentRole,
				subagentType: meta.subagentType,
				source: { kind: "file", path: filePath },
			});
		} catch (error) {
			warnings.push(`DSH: could not read session metadata (${String(error)})`);
		}
	}

	if (delegations.size > 0) {
		for (const entry of entries) {
			const delegation = delegations.get(entry.sessionId);
			if (!delegation) continue;
			entry.isSubagent = true;
			entry.parentSessionId ??= delegation.parentSessionId;
			entry.subagentRole ??= delegation.subagentRole;
			entry.subagentType ??= delegation.subagentType;
			if (!entry.title && delegation.description) {
				entry.title = delegation.description;
			}
		}
	}

	return { entries, warnings };
}
