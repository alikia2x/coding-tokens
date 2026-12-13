import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	defaultPlatformPathService,
	type PlatformPathService,
	readPathEnv,
} from "../../platform/paths";
import {
	openSafeReadonlyDatabase as openSafeReadonlyDatabaseHelper,
	tablesIn,
} from "../../platform/sqlite";
import type { SqliteDatabase as Database } from "../../platform/sqlite-driver";
import { cleanUserMessage } from "../../transcripts/shared";
import { normalizedCwd, textOrNull, walkFiles } from "../../util";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";
import { decodeProto, protoSub, protoText } from "./proto";
import { extractAntigravityUserText } from "./transcripts";

export function openSafeReadonlyDatabase(dbPath: string): {
	db: Database;
	cleanup: () => void;
} {
	const handle = openSafeReadonlyDatabaseHelper(dbPath);
	return {
		db: handle.db,
		cleanup: () => handle.close(),
	};
}

function safeDirents(directory: string) {
	try {
		return readdirSync(directory, { withFileTypes: true });
	} catch {
		return [];
	}
}

export function t3UserDataDirs(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const envDir = readPathEnv(paths, "T3_USER_DATA_DIR");
	if (envDir) {
		return [paths.normalize(paths.expandPath(envDir))];
	}
	return [path.join(paths.getHomeDir(), ".t3/userdata")];
}

export function antigravityRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const resolved = paths.resolveHarnessPaths("antigravity");
	if (resolved.length === 1) {
		return resolved;
	}
	const roots: string[] = [];
	for (const entry of resolved) {
		if (
			entry.endsWith("/.gemini/antigravity") ||
			entry.endsWith("\\.gemini\\antigravity") ||
			entry.endsWith("/.antigravity") ||
			entry.endsWith("\\.antigravity")
		) {
			roots.push(entry);
		} else {
			const providersDir = path.join(entry, "providers", "antigravity");
			for (const accountEntry of safeDirents(providersDir)) {
				if (!accountEntry.isDirectory()) continue;
				const accountDir = path.join(providersDir, accountEntry.name);
				for (const modeEntry of safeDirents(accountDir)) {
					if (!modeEntry.isDirectory()) continue;
					const modeDir = path.join(accountDir, modeEntry.name);
					if (existsSync(path.join(modeDir, "conversations"))) {
						roots.push(modeDir);
					}
				}
			}
		}
	}
	return [...new Set(roots)];
}

export function existingAntigravityRoots(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	return antigravityRoots(paths).filter((root) =>
		existsSync(path.join(root, "conversations")),
	);
}

export function getAntigravityDbFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const existingRoots = existingAntigravityRoots(paths);
	const files: string[] = [];
	for (const root of existingRoots) {
		files.push(
			...walkFiles(path.join(root, "conversations"), (_filePath, name) =>
				name.endsWith(".db"),
			),
		);
	}
	return [...new Set(files)];
}

export function parseWorkspaceUri(raw: string | null): string | null {
	if (!raw) return null;
	if (raw.startsWith("file://")) {
		try {
			return normalizedCwd(fileURLToPath(raw));
		} catch {
			return normalizedCwd(raw.slice("file://".length));
		}
	}
	return normalizedCwd(raw);
}

export function readAntigravitySidecarCwd(dbFilePath: string): string | null {
	const metaPath = dbFilePath.replace(/\.db$/u, ".meta");
	if (!existsSync(metaPath)) return null;
	try {
		const raw = JSON.parse(readFileSync(metaPath, "utf8")) as {
			cwd?: unknown;
		};
		return normalizedCwd(raw?.cwd);
	} catch {
		return null;
	}
}

export interface AntigravityBlobMeta {
	cwd: string | null;
	startedAt: number | null;
	isSubagent: boolean;
	parentCascadeId: string | null;
	rootCascadeId: string | null;
	delegationDepth: number;
	subagentType: string | null;
	subagentRole: string | null;
}

export function readAntigravityBlobMeta(
	db: Database,
	sessionId: string,
): AntigravityBlobMeta {
	let cwd: string | null = null;
	let startedAt: number | null = null;
	let isSubagent = false;
	let parentCascadeId: string | null = null;
	let rootCascadeId: string | null = null;
	let delegationDepth = 0;
	let subagentType: string | null = null;
	let subagentRole: string | null = null;
	try {
		const metaBlobRow = db
			.query<{ data: Uint8Array }, []>(
				"SELECT data FROM trajectory_metadata_blob LIMIT 1",
			)
			.get();
		if (metaBlobRow?.data) {
			const trajFields = decodeProto(metaBlobRow.data);
			const rawUri =
				protoText(trajFields.find((f) => f.field === 7)) ??
				protoText(
					protoSub(trajFields.find((f) => f.field === 1)).find(
						(f) => f.field === 1,
					),
				);
			cwd = parseWorkspaceUri(rawUri);
			const tsFields = protoSub(trajFields.find((f) => f.field === 2));
			const sec = tsFields.find((f) => f.field === 1 && f.wire === 0)?.val;
			const nano =
				tsFields.find((f) => f.field === 2 && f.wire === 0)?.val ?? 0;
			if (sec) startedAt = sec * 1000 + Math.floor(nano / 1e6);

			parentCascadeId = textOrNull(
				protoText(trajFields.find((f) => f.field === 5 && f.wire === 2)),
			);
			rootCascadeId = textOrNull(
				protoText(trajFields.find((f) => f.field === 6 && f.wire === 2)),
			);
			delegationDepth =
				trajFields.find((f) => f.field === 17 && f.wire === 0)?.val ?? 0;
			const subagentFields = protoSub(
				trajFields.find((f) => f.field === 8 && f.wire === 2),
			);
			subagentType = textOrNull(
				protoText(subagentFields.find((f) => f.field === 1 && f.wire === 2)),
			);
			subagentRole = textOrNull(
				protoText(subagentFields.find((f) => f.field === 2 && f.wire === 2)),
			);
			isSubagent = Boolean(
				parentCascadeId ||
					(rootCascadeId && rootCascadeId !== sessionId) ||
					delegationDepth > 0 ||
					subagentType ||
					subagentRole,
			);
		}
	} catch {}
	return {
		cwd,
		startedAt,
		isSubagent,
		parentCascadeId,
		rootCascadeId,
		delegationDepth,
		subagentType,
		subagentRole,
	};
}

export interface AntigravityStepTiming {
	createdAt: number | null;
	firstTokenAt: number | null;
	startedAt: number | null;
	completedAt: number | null;
}

function readProtoTimestampField(
	fields: ReturnType<typeof decodeProto>,
	fieldNumber: number,
): number | null {
	const tsFields = protoSub(
		fields.find((f) => f.field === fieldNumber && f.wire === 2),
	);
	const sec = tsFields.find((f) => f.field === 1 && f.wire === 0)?.val;
	const nano = tsFields.find((f) => f.field === 2 && f.wire === 0)?.val ?? 0;
	return sec ? sec * 1000 + Math.floor(nano / 1e6) : null;
}

export function readAntigravityStepTiming(
	metadataBlob: Uint8Array | null,
): AntigravityStepTiming {
	if (!metadataBlob) {
		return {
			createdAt: null,
			firstTokenAt: null,
			startedAt: null,
			completedAt: null,
		};
	}
	const stepMeta = decodeProto(metadataBlob);
	return {
		createdAt: readProtoTimestampField(stepMeta, 1),
		firstTokenAt: readProtoTimestampField(stepMeta, 6),
		startedAt: readProtoTimestampField(stepMeta, 7),
		completedAt: readProtoTimestampField(stepMeta, 8),
	};
}

export function readAntigravityStepTimestamp(
	metadataBlob: Uint8Array | null,
): number | null {
	return readAntigravityStepTiming(metadataBlob).createdAt;
}

export interface T3AntigravitySubagentInfo {
	parentSessionId: string | null;
	title: string | null;
	subagentType: string | null;
	subagentRole: string | null;
}

export interface T3AntigravityMeta {
	titles: Map<string, string>;
	subagents: Set<string>;
	subagentMeta: Map<string, T3AntigravitySubagentInfo>;
}

export interface AntigravitySubagentMeta {
	isSubagent: boolean;
	parentSessionId: string | null;
	subagentRole: string | null;
	subagentType: string | null;
}

export function resolveAntigravitySubagentMeta(
	sessionId: string,
	blobMeta: AntigravityBlobMeta,
	t3Meta: T3AntigravityMeta,
): AntigravitySubagentMeta {
	const t3Sub = t3Meta.subagentMeta.get(sessionId);
	const isSubagent = blobMeta.isSubagent || t3Meta.subagents.has(sessionId);
	if (!isSubagent) {
		return {
			isSubagent: false,
			parentSessionId: null,
			subagentRole: null,
			subagentType: null,
		};
	}
	const rawParent =
		(blobMeta.parentCascadeId && blobMeta.parentCascadeId !== sessionId
			? blobMeta.parentCascadeId
			: null) ??
		(blobMeta.rootCascadeId && blobMeta.rootCascadeId !== sessionId
			? blobMeta.rootCascadeId
			: null) ??
		(t3Sub?.parentSessionId && t3Sub.parentSessionId !== sessionId
			? t3Sub.parentSessionId
			: null);
	return {
		isSubagent: true,
		parentSessionId: rawParent,
		subagentRole: blobMeta.subagentRole ?? t3Sub?.subagentRole ?? null,
		subagentType: blobMeta.subagentType ?? t3Sub?.subagentType ?? null,
	};
}

function extractNativeIdFromPayloadJson(
	payloadJson: string | null,
): string | null {
	if (!payloadJson) return null;
	try {
		const payload = JSON.parse(payloadJson) as {
			nativeThreadRef?: { nativeId?: unknown };
		};
		return textOrNull(payload.nativeThreadRef?.nativeId);
	} catch {
		return null;
	}
}

export function loadT3AntigravityMeta(
	paths: PlatformPathService = defaultPlatformPathService,
): T3AntigravityMeta {
	const titles = new Map<string, string>();
	const subagents = new Set<string>();
	const subagentMeta = new Map<string, T3AntigravitySubagentInfo>();
	if (
		readPathEnv(paths, "ANTIGRAVITY_HOME") &&
		!readPathEnv(paths, "T3_USER_DATA_DIR")
	) {
		return { titles, subagents, subagentMeta };
	}
	for (const userDataDir of t3UserDataDirs(paths)) {
		const stateDbPath = path.join(userDataDir, "statev2.sqlite");
		if (!existsSync(stateDbPath)) continue;
		try {
			const { db, cleanup } = openSafeReadonlyDatabase(stateDbPath);
			try {
				const tables = tablesIn(db);
				if (
					tables.has("orchestration_v2_projection_provider_threads") &&
					tables.has("orchestration_v2_projection_threads")
				) {
					const rows = db
						.query<{ title: string | null; payload_json: string | null }, []>(
							"SELECT t.title, pt.payload_json " +
								"FROM orchestration_v2_projection_provider_threads pt " +
								"LEFT JOIN orchestration_v2_projection_threads t " +
								"ON t.thread_id = pt.thread_id " +
								"WHERE pt.driver = 'antigravity'",
						)
						.all();
					for (const row of rows) {
						const nativeId = extractNativeIdFromPayloadJson(row.payload_json);
						const title = textOrNull(row.title);
						if (nativeId && title && !titles.has(nativeId)) {
							titles.set(nativeId, title);
						}
					}
				}
				if (
					tables.has("orchestration_v2_projection_subagents") &&
					tables.has("orchestration_v2_projection_provider_threads")
				) {
					const subRows = db
						.query<
							{
								payload_json: string | null;
								parent_payload_json: string | null;
								subagent_payload_json: string | null;
							},
							[]
						>(
							"SELECT pt.payload_json, pt_parent.payload_json AS parent_payload_json, s.payload_json AS subagent_payload_json " +
								"FROM orchestration_v2_projection_subagents s " +
								"JOIN orchestration_v2_projection_provider_threads pt " +
								"ON pt.thread_id = s.child_thread_id " +
								"LEFT JOIN orchestration_v2_projection_provider_threads pt_parent " +
								"ON pt_parent.thread_id = s.thread_id " +
								"WHERE s.driver = 'antigravity' OR s.provider = 'antigravity'",
						)
						.all();
					for (const row of subRows) {
						const nativeId = extractNativeIdFromPayloadJson(row.payload_json);
						if (!nativeId) continue;
						subagents.add(nativeId);
						const parentNativeId = extractNativeIdFromPayloadJson(
							row.parent_payload_json,
						);
						let title: string | null = null;
						let subagentType: string | null = null;
						let subagentRole: string | null = null;
						if (row.subagent_payload_json) {
							try {
								const sp = JSON.parse(row.subagent_payload_json) as {
									title?: unknown;
									role?: unknown;
									subagentRole?: unknown;
									type?: unknown;
									subagentType?: unknown;
									origin?: unknown;
								};
								title = textOrNull(sp.title);
								subagentRole =
									textOrNull(sp.subagentRole) ?? textOrNull(sp.role);
								subagentType =
									textOrNull(sp.subagentType) ??
									textOrNull(sp.type) ??
									textOrNull(sp.origin);
							} catch {}
						}
						subagentMeta.set(nativeId, {
							parentSessionId: parentNativeId,
							title,
							subagentType,
							subagentRole,
						});
					}
				}
			} finally {
				cleanup();
			}
		} catch {}
	}
	return { titles, subagents, subagentMeta };
}

interface SummaryRow {
	conversation_id: string;
	title: string;
	workspace_uris: string;
	last_modified_time: string;
}

export function loadSummaries(
	root: string,
): Map<string, { title: string; cwd: string | null }> {
	const summaries = new Map<string, { title: string; cwd: string | null }>();
	const summaryDbPath = path.join(root, "conversation_summaries.db");
	if (!existsSync(summaryDbPath)) return summaries;
	try {
		const { db, cleanup } = openSafeReadonlyDatabase(summaryDbPath);
		try {
			const rows = db
				.query<SummaryRow, []>(
					"SELECT conversation_id, title, workspace_uris, last_modified_time FROM conversation_summaries",
				)
				.all();
			for (const row of rows) {
				let cwd: string | null = null;
				try {
					const uris = JSON.parse(row.workspace_uris);
					if (Array.isArray(uris) && typeof uris[0] === "string") {
						cwd = parseWorkspaceUri(uris[0]);
					}
				} catch {}
				summaries.set(row.conversation_id, {
					title: row.title,
					cwd,
				});
			}
		} finally {
			cleanup();
		}
	} catch {}
	return summaries;
}

export async function discoverAntigravitySessions(
	paths: PlatformPathService,
	knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
): Promise<SessionDiscoveryItem[]> {
	const files = getAntigravityDbFiles(paths);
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
					sessionId: known.sessionId,
					harness: "antigravity",
					filePath,
					mtimeMs: stat.mtimeMs,
					sizeBytes: stat.size,
					cwd: known.cwd ?? null,
				});
				continue;
			}
			const sessionId = path.basename(filePath, ".db");
			let cwd: string | null = readAntigravitySidecarCwd(filePath);

			try {
				const { db, cleanup } = openSafeReadonlyDatabase(filePath);
				try {
					const blobMeta = readAntigravityBlobMeta(db, sessionId);
					cwd = cwd ?? blobMeta.cwd;
				} finally {
					cleanup();
				}
			} catch {}

			items.push({
				sessionId,
				harness: "antigravity",
				filePath,
				mtimeMs: stat.mtimeMs,
				sizeBytes: stat.size,
				cwd,
			});
		} catch {
			// skip
		}
	}

	return items;
}

function antigravityFirstUserMessage(db: Database): string | null {
	try {
		const rows = db
			.query<{ step_payload: Uint8Array | null }, []>(
				"SELECT step_payload FROM steps WHERE step_type = 14 ORDER BY idx LIMIT 5",
			)
			.all();
		for (const row of rows) {
			if (!row.step_payload) continue;
			const payload = decodeProto(row.step_payload);
			const rawText = extractAntigravityUserText(payload);
			const cleaned = rawText ? cleanUserMessage("antigravity", rawText) : "";
			if (cleaned) return cleaned;
		}
		return null;
	} catch {
		return null;
	}
}

function antigravityEarliestStepTimestamp(db: Database): number | null {
	try {
		const row = db
			.query<{ metadata: Uint8Array | null }, []>(
				"SELECT metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx LIMIT 1",
			)
			.get();
		return readAntigravityStepTimestamp(row?.metadata ?? null);
	} catch {
		return null;
	}
}

export function formatAntigravitySubagentTitle(meta: {
	subagentRole?: string | null;
	subagentType?: string | null;
	isReview?: boolean;
}): string {
	return `Subagent: ${meta.subagentRole ?? meta.subagentType ?? "unnamed"}`;
}

export function readAntigravityCatalogMetadata(
	paths: PlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];
	const seen = new Set<string>();
	const t3Meta = loadT3AntigravityMeta(paths);
	const roots = existingAntigravityRoots(paths);
	const emptySummaries = new Map<
		string,
		{ title: string; cwd: string | null }
	>();
	const summariesByRoot = new Map<string, ReturnType<typeof loadSummaries>>();
	const getSummaries = (root: string | null) => {
		if (!root) return emptySummaries;
		let cached = summariesByRoot.get(root);
		if (!cached) {
			try {
				cached = loadSummaries(root);
			} catch {
				cached = emptySummaries;
			}
			summariesByRoot.set(root, cached);
		}
		return cached;
	};

	const fileEntries: Array<{ filePath: string; root: string | null }> = [];
	if (options?.targetFiles && options.targetFiles.size > 0) {
		const resolvedRoots = roots.map((root) => ({
			root,
			convPrefix: path.resolve(root, "conversations") + path.sep,
		}));
		for (const filePath of options.targetFiles) {
			if (!existsSync(filePath)) continue;
			const resolved = path.resolve(filePath);
			const matched = resolvedRoots.find((entry) =>
				resolved.startsWith(entry.convPrefix),
			);
			fileEntries.push({ filePath, root: matched?.root ?? null });
		}
	} else {
		for (const root of roots) {
			const files = walkFiles(
				path.join(root, "conversations"),
				(_filePath, name) => name.endsWith(".db"),
			);
			for (const filePath of files) {
				fileEntries.push({ filePath, root });
			}
		}
	}

	for (const { filePath, root } of fileEntries) {
		const sessionId = path.basename(filePath, ".db");
		if (seen.has(sessionId)) continue;
		seen.add(sessionId);
		if (options?.targetSessionIds && !options.targetSessionIds.has(sessionId)) {
			continue;
		}
		const summary = getSummaries(root).get(sessionId);
		try {
			const { db, cleanup } = openSafeReadonlyDatabase(filePath);
			try {
				const blobMeta = readAntigravityBlobMeta(db, sessionId);
				const subagentMeta = resolveAntigravitySubagentMeta(
					sessionId,
					blobMeta,
					t3Meta,
				);
				const isSubagent = subagentMeta.isSubagent;
				const cwd =
					summary?.cwd ?? blobMeta.cwd ?? readAntigravitySidecarCwd(filePath);
				const startedAt =
					blobMeta.startedAt ?? antigravityEarliestStepTimestamp(db);
				const t3SubTitle = textOrNull(
					t3Meta.subagentMeta.get(sessionId)?.title?.trim(),
				);
				const roleOrType =
					subagentMeta.subagentRole ?? subagentMeta.subagentType;
				const explicitTitle =
					textOrNull(t3Meta.titles.get(sessionId)) ??
					textOrNull(summary?.title) ??
					t3SubTitle;

				let fallbackTitle: string | null = explicitTitle;
				if (!fallbackTitle) {
					if (isSubagent) {
						fallbackTitle = roleOrType
							? formatAntigravitySubagentTitle(subagentMeta)
							: (antigravityFirstUserMessage(db) ?? "Subagent: unnamed");
					} else {
						fallbackTitle = antigravityFirstUserMessage(db);
					}
				}

				entries.push({
					sessionId,
					title: fallbackTitle,
					cwd,
					startedAt,
					isSubagent,
					parentSessionId: subagentMeta.parentSessionId,
					subagentRole: subagentMeta.subagentRole,
					subagentType: subagentMeta.subagentType,
					source: { kind: "file", path: filePath },
				});
			} finally {
				cleanup();
			}
		} catch (error) {
			warnings.push(
				`Antigravity: could not read session metadata (${String(error)})`,
			);
		}
	}

	return { entries, warnings };
}
