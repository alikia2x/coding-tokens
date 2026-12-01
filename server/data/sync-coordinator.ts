import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type {
	CustomModelPriceRule,
	HarnessName,
	SyncState,
	UsageRecord,
} from "@shared/types";
import { defaultPlatformPathService } from "../../src/platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../src/platform/sqlite";
import type { Catalog } from "../../src/pricing/modelsdev";
import { defaultHarnessRegistry } from "../../src/providers/registry";
import type {
	HarnessProvider,
	SessionDiscoveryItem,
} from "../../src/providers/types";
import { buildSessionCatalog, type SessionMeta } from "./catalog";
import {
	type FileStampRow,
	finalizeHarnessSyncState,
	readAllSourceStates,
	readCatalogMap,
	readHarnessRecords,
	readSessionFileStamps,
	replaceHarnessAll,
	replaceHarnessCatalog,
	type StoreDatabase,
	upsertHarnessSessionBatch,
} from "./database";
import {
	executeParseJob,
	type ParseJobMode,
	type ParseJobRequest,
	type ParseJobResult,
	ParseWorkerPool,
} from "./parse-worker";
import { appendAll } from "./totals";

export interface SyncProgressUpdate {
	syncState: SyncState;
	phase: string;
	completed: number;
	total: number;
	unit: "harnesses" | "sessions";
	activeHarness?: HarnessName;
	activeWorkers?: number;
}

export interface SyncBatchCommit {
	harness: HarnessName;
	mode: ParseJobMode;
	completedSessions: number;
	totalSessions: number;
	sessionIds: string[];
	removedSessionIds: string[];
	records: UsageRecord[];
	messages: Map<string, number>;
	catalogEntries: Map<string, SessionMeta>;
	discoveredItems: SessionDiscoveryItem[];
	warnings: string[];
	available: boolean;
	harnessCompleted: boolean;
	fingerprint: string;
}

export interface StreamingSyncResult {
	fingerprints: Record<string, string>;
	updatedHarnesses: HarnessName[];
	catalogRebuiltHarnesses: HarnessName[];
	warnings: string[];
	cancelled: boolean;
}

export interface StreamingSyncOptions {
	db: StoreDatabase;
	catalog: Catalog | null;
	rules: Record<string, CustomModelPriceRule>;
	useWorkers?: boolean;
	concurrency?: number | "auto";
	force?: boolean;
	targetHarnesses?: ReadonlySet<HarnessName>;
	yieldBetweenSteps?: boolean;
	signal?: AbortSignal;
	onProgress?: (update: SyncProgressUpdate) => void;
	onBatch?: (batch: SyncBatchCommit) => void;
}

const BATCHABLE_HARNESSES = new Set<HarnessName>([
	"codex",
	"antigravity",
	"opencode",
	"claude",
	"commandcode",
	"cursor",
]);

function batchSizeFor(harness: HarnessName): number {
	if (harness === "opencode" || harness === "cursor") return 50;
	if (harness === "antigravity") return 35;
	return 30;
}

export function resolveSyncConcurrency(
	setting: number | "auto" | undefined,
): number {
	if (typeof setting === "number" && Number.isFinite(setting)) {
		return Math.min(16, Math.max(1, Math.trunc(setting)));
	}
	const cores =
		typeof navigator !== "undefined" &&
		typeof navigator.hardwareConcurrency === "number"
			? navigator.hardwareConcurrency
			: 4;
	return Math.max(2, Math.min(cores - 1, 6));
}

export function yieldTick(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function runBounded<T, R>(
	items: readonly T[],
	concurrency: number,
	worker: (item: T, index: number) => Promise<R>,
	yieldAfterEach = true,
): Promise<R[]> {
	if (!items.length) return [];
	const results: R[] = new Array(items.length);
	let cursor = 0;
	const runners = Array.from(
		{ length: Math.min(Math.max(1, concurrency), items.length) },
		async () => {
			while (cursor < items.length) {
				const index = cursor;
				cursor += 1;
				const item = items[index] as T;
				results[index] = await worker(item, index);
				if (yieldAfterEach) await yieldTick();
			}
		},
	);
	await Promise.all(runners);
	return results;
}

function walSidecarSignature(provider: HarnessProvider): string {
	const watchPaths = provider.getWatchPaths(defaultPlatformPathService);
	const stamps: string[] = [];
	for (const target of watchPaths) {
		try {
			if (/\.(?:db|sqlite|vscdb)$/iu.test(target)) {
				const wal = `${target}-wal`;
				if (existsSync(wal)) {
					const st = statSync(wal);
					stamps.push(`${path.basename(wal)}:${st.mtimeMs}:${st.size}`);
				}
				continue;
			}
			if (provider.metadata.id === "antigravity" && existsSync(target)) {
				for (const entry of readdirSync(target)) {
					if (!entry.endsWith(".db-wal")) continue;
					const full = path.join(target, entry);
					const st = statSync(full);
					if (st.size > 0) {
						stamps.push(`${entry}:${st.mtimeMs}:${st.size}`);
					}
				}
			}
		} catch {}
	}
	if (!stamps.length) return "";
	stamps.sort();
	return `:wal(${stamps.join(",")})`;
}

async function computeEffectiveFingerprint(
	provider: HarnessProvider,
): Promise<string> {
	const harness = provider.metadata.id;
	let base = `v12:0:${harness}`;
	try {
		base = await provider.computeFingerprint(defaultPlatformPathService);
	} catch {}
	const wal = walSidecarSignature(provider);
	return wal ? `${base}${wal}` : base;
}

function refineOpenCodeDiscoveryItems(
	items: SessionDiscoveryItem[],
): SessionDiscoveryItem[] {
	if (!items.length) return items;
	const dbPaths = [...new Set(items.map((item) => item.filePath))];
	const stamps = new Map<string, { mtimeMs: number; count: number }>();

	for (const dbPath of dbPaths) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const tables = tablesIn(handle.db);
				if (tables.has("session_v2")) {
					const rows = handle.db
						.query<{ id: string; time_updated: number | null }, []>(
							"SELECT id, time_updated FROM session_v2",
						)
						.all();
					for (const row of rows) {
						if (typeof row.time_updated === "number") {
							stamps.set(`${dbPath}\u0000${row.id}`, {
								mtimeMs: row.time_updated,
								count: 0,
							});
						}
					}
				}
				if (tables.has("session_message")) {
					const msgRows = handle.db
						.query<{ session_id: string; max_ts: number; cnt: number }, []>(
							"SELECT session_id, COALESCE(MAX(time_created), 0) AS max_ts, COUNT(*) AS cnt FROM session_message GROUP BY session_id",
						)
						.all();
					for (const row of msgRows) {
						const key = `${dbPath}\u0000${row.session_id}`;
						const existing = stamps.get(key);
						stamps.set(key, {
							mtimeMs: Math.max(existing?.mtimeMs ?? 0, row.max_ts || 0),
							count: row.cnt,
						});
					}
				}
				if (tables.has("session")) {
					const rows = handle.db
						.query<{ id: string; time_updated: number | null }, []>(
							"SELECT id, time_updated FROM session",
						)
						.all();
					for (const row of rows) {
						const key = `${dbPath}\u0000${row.id}`;
						const existing = stamps.get(key);
						if (!existing && typeof row.time_updated === "number") {
							stamps.set(key, { mtimeMs: row.time_updated, count: 0 });
						}
					}
				}
				if (tables.has("message")) {
					const msgRows = handle.db
						.query<{ session_id: string; max_ts: number; cnt: number }, []>(
							"SELECT session_id, COALESCE(MAX(time_created), 0) AS max_ts, COUNT(*) AS cnt FROM message GROUP BY session_id",
						)
						.all();
					for (const row of msgRows) {
						const key = `${dbPath}\u0000${row.session_id}`;
						const existing = stamps.get(key);
						if (!existing || existing.count === 0) {
							stamps.set(key, {
								mtimeMs: Math.max(existing?.mtimeMs ?? 0, row.max_ts || 0),
								count: (existing?.count ?? 0) + row.cnt,
							});
						}
					}
				}
			} finally {
				handle.close();
			}
		} catch {}
	}

	return items.map((item) => {
		const refined = stamps.get(`${item.filePath}\u0000${item.sessionId}`);
		if (!refined) return item;
		return {
			...item,
			mtimeMs: refined.mtimeMs || item.mtimeMs,
			sizeBytes: refined.count,
		};
	});
}

function diffDiscoveredSessions(
	existingStamps: readonly FileStampRow[],
	discovered: readonly SessionDiscoveryItem[],
): {
	changedIds: Set<string>;
	removedIds: Set<string>;
	itemsToRead: SessionDiscoveryItem[];
} {
	const stampKey = (sessionId: string, filePath: string) =>
		`${sessionId}\u0000${filePath}`;
	const stampByFile = new Map<string, FileStampRow>();
	const existingSessionIds = new Set<string>();
	for (const stamp of existingStamps) {
		stampByFile.set(stampKey(stamp.sessionId, stamp.filePath), stamp);
		existingSessionIds.add(stamp.sessionId);
	}

	const discoveredIds = new Set<string>();
	const discoveredKeys = new Set<string>();
	const changedIds = new Set<string>();
	for (const item of discovered) {
		discoveredIds.add(item.sessionId);
		const key = stampKey(item.sessionId, item.filePath);
		discoveredKeys.add(key);
		const prev = stampByFile.get(key);
		if (
			!prev ||
			prev.mtimeMs !== item.mtimeMs ||
			prev.sizeBytes !== item.sizeBytes
		) {
			changedIds.add(item.sessionId);
		}
	}

	const removedIds = new Set<string>();
	for (const prevId of existingSessionIds) {
		if (!discoveredIds.has(prevId)) removedIds.add(prevId);
	}
	for (const stamp of existingStamps) {
		if (
			discoveredIds.has(stamp.sessionId) &&
			!discoveredKeys.has(stampKey(stamp.sessionId, stamp.filePath))
		) {
			changedIds.add(stamp.sessionId);
		}
	}

	const itemsToRead = discovered
		.filter((item) => changedIds.has(item.sessionId))
		.sort((left, right) => right.mtimeMs - left.mtimeMs);

	return { changedIds, removedIds, itemsToRead };
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new DOMException("Sync cancelled", "AbortError");
	}
}

export async function runStreamingSync(
	options: StreamingSyncOptions,
): Promise<StreamingSyncResult> {
	const {
		db,
		catalog,
		rules,
		useWorkers = false,
		concurrency: rawConcurrency = "auto",
		force = false,
		targetHarnesses,
		yieldBetweenSteps = true,
		signal,
		onProgress,
		onBatch,
	} = options;

	const allProviders = defaultHarnessRegistry.getAll();
	const providers = targetHarnesses
		? allProviders.filter((p) => targetHarnesses.has(p.metadata.id))
		: allProviders;
	const totalHarnesses = providers.length;
	const workerCount = resolveSyncConcurrency(rawConcurrency);

	const emitProgress = (update: SyncProgressUpdate) => {
		onProgress?.(update);
	};

	const fingerprints: Record<string, string> = {};
	const updatedHarnesses = new Set<HarnessName>();
	const catalogRebuiltHarnesses = new Set<HarnessName>();
	const warnings: string[] = [];

	try {
		throwIfAborted(signal);
		emitProgress({
			syncState: "discovering",
			phase: "Scanning local sources",
			completed: 0,
			total: totalHarnesses,
			unit: "harnesses",
		});

		const fingerprintEntries = await runBounded(
			providers,
			6,
			async (provider) => {
				throwIfAborted(signal);
				const fingerprint = await computeEffectiveFingerprint(provider);
				return { provider, harness: provider.metadata.id, fingerprint };
			},
			yieldBetweenSteps,
		);

		for (const entry of fingerprintEntries) {
			fingerprints[entry.harness] = entry.fingerprint;
		}

		const states = readAllSourceStates(db);
		const changedEntries: Array<{
			provider: HarnessProvider;
			harness: HarnessName;
			fingerprint: string;
			hasExistingState: boolean;
		}> = [];

		for (const [index, entry] of fingerprintEntries.entries()) {
			const state = states.get(entry.harness);
			if (!force && state && state.fingerprint === entry.fingerprint) {
				emitProgress({
					syncState: "discovering",
					phase: `Checking ${entry.provider.metadata.displayName}`,
					completed: index + 1,
					total: totalHarnesses,
					unit: "harnesses",
					activeHarness: entry.harness,
				});
			} else {
				changedEntries.push({
					provider: entry.provider,
					harness: entry.harness,
					fingerprint: entry.fingerprint,
					hasExistingState: Boolean(state),
				});
			}
		}

		if (changedEntries.length > 0) {
			throwIfAborted(signal);
			const cachedCatalog = readCatalogMap(db);

			interface HarnessPlan {
				harness: HarnessName;
				label: string;
				fingerprint: string;
				discovered: SessionDiscoveryItem[];
				removedIds: Set<string>;
				pendingBatches: number;
				totalSessions: number;
				completedSessions: number;
				warnings: string[];
				available: boolean;
				isFullReplace: boolean;
			}

			const plans = new Map<HarnessName, HarnessPlan>();
			let totalWorkSessions = 0;
			let completedWorkSessions = 0;

			const pool = useWorkers
				? new ParseWorkerPool(
						Math.min(workerCount, Math.max(2, changedEntries.length * 2)),
						catalog,
						rules,
					)
				: null;
			const workersActive = pool ? pool.start() : false;
			const onAbort = () => {
				pool?.cancel();
			};
			signal?.addEventListener("abort", onAbort, { once: true });

			const jobPromises: Array<Promise<void>> = [];
			let jobSeq = 0;

			const commitJobResult = (result: ParseJobResult) => {
				const plan = plans.get(result.harness);
				if (!plan) return;

				const messagesMap = new Map(result.messages);
				const textsMap = new Map(result.texts);
				const catalogMap = new Map(result.catalogEntries);
				const sessionIdSet = new Set(result.sessionIds);

				appendAll(plan.warnings, result.warnings);
				appendAll(warnings, result.warnings);
				plan.available = plan.available || result.available;

				if (result.mode === "full") {
					replaceHarnessAll(db, result.harness, {
						records: result.records,
						messages: messagesMap,
						texts: textsMap,
						discoveredItems: result.discoveredItems,
						catalogEntries: catalogMap,
						state: {
							fingerprint: plan.fingerprint,
							indexedAt: Date.now(),
							available: result.available ? 1 : 0,
							warnings: JSON.stringify(plan.warnings),
						},
					});
				} else {
					upsertHarnessSessionBatch(db, result.harness, {
						sessionIds: sessionIdSet,
						records: result.records,
						messages: messagesMap,
						texts: textsMap,
						discoveredItems: result.discoveredItems,
						catalogEntries: catalogMap,
					});
				}

				plan.pendingBatches = Math.max(0, plan.pendingBatches - 1);
				const batchSessionCount = Math.max(
					result.discoveredItems.length,
					result.sessionIds.length,
				);
				plan.completedSessions += batchSessionCount;
				completedWorkSessions += batchSessionCount;

				const harnessCompleted = plan.pendingBatches === 0;
				if (harnessCompleted && result.mode !== "full") {
					finalizeHarnessSyncState(db, result.harness, {
						removedSessionIds: plan.removedIds,
						state: {
							fingerprint: plan.fingerprint,
							indexedAt: Date.now(),
							available: plan.available || plan.discovered.length > 0 ? 1 : 0,
							warnings: JSON.stringify(plan.warnings),
						},
					});
				}

				updatedHarnesses.add(result.harness);
				onBatch?.({
					harness: result.harness,
					mode: result.mode,
					completedSessions: plan.completedSessions,
					totalSessions: plan.totalSessions,
					sessionIds: result.sessionIds,
					removedSessionIds: harnessCompleted ? [...plan.removedIds] : [],
					records: result.records,
					messages: messagesMap,
					catalogEntries: catalogMap,
					discoveredItems: result.discoveredItems,
					warnings: result.warnings,
					available: plan.available,
					harnessCompleted,
					fingerprint: plan.fingerprint,
				});

				emitProgress({
					syncState: "syncing",
					phase: `Indexing ${plan.label}`,
					completed: Math.min(completedWorkSessions, totalWorkSessions),
					total: Math.max(totalWorkSessions, 1),
					unit: "sessions",
					activeHarness: result.harness,
					activeWorkers: workersActive ? (pool?.activeWorkers ?? 0) : 1,
				});
			};

			const dispatchJob = (request: ParseJobRequest) => {
				const promise = (
					workersActive && pool
						? pool.run(request)
						: executeParseJob(request, catalog, rules)
				).then((result) => {
					throwIfAborted(signal);
					commitJobResult(result);
				});
				jobPromises.push(promise);
			};

			try {
				await runBounded(
					changedEntries,
					4,
					async (entry) => {
						throwIfAborted(signal);
						const { provider, harness, fingerprint, hasExistingState } = entry;
						const label = provider.metadata.displayName;
						const existingStamps = hasExistingState
							? readSessionFileStamps(db, harness)
							: [];
						const knownStamps = new Map<string, SessionDiscoveryItem>();
						for (const stamp of existingStamps) {
							knownStamps.set(stamp.filePath, {
								sessionId: stamp.sessionId,
								harness,
								filePath: stamp.filePath,
								mtimeMs: stamp.mtimeMs,
								sizeBytes: stamp.sizeBytes,
								cwd:
									cachedCatalog.get(`${harness}:${stamp.sessionId}`)?.cwd ??
									null,
							});
						}

						let discovered: SessionDiscoveryItem[] = [];
						try {
							discovered = await provider.discoverSessions(
								defaultPlatformPathService,
								knownStamps.size > 0 ? knownStamps : undefined,
							);
						} catch {}

						if (harness === "opencode" && discovered.length > 0) {
							discovered = refineOpenCodeDiscoveryItems(discovered);
						}

						const distinctPaths = new Set(
							discovered.map((item) => item.filePath),
						);
						const hasPerSessionStamps =
							harness === "opencode" ||
							distinctPaths.size === discovered.length;
						const canUseIncremental =
							hasExistingState &&
							existingStamps.length > 0 &&
							discovered.length > 0 &&
							hasPerSessionStamps;

						let itemsToSync = [...discovered].sort(
							(left, right) => right.mtimeMs - left.mtimeMs,
						);
						let removedIds = new Set<string>();
						let useBatchMode = BATCHABLE_HARNESSES.has(harness);

						if (canUseIncremental) {
							const diff = diffDiscoveredSessions(existingStamps, discovered);
							removedIds = diff.removedIds;
							itemsToSync = diff.itemsToRead;
							if (harness === "dsh" && itemsToSync.length <= 20) {
								useBatchMode = true;
							}
						}

						if (canUseIncremental && itemsToSync.length === 0) {
							finalizeHarnessSyncState(db, harness, {
								removedSessionIds: removedIds,
								state: {
									fingerprint,
									indexedAt: Date.now(),
									available: discovered.length > 0 ? 1 : 0,
									warnings: "[]",
								},
							});
							if (removedIds.size > 0) {
								updatedHarnesses.add(harness);
								onBatch?.({
									harness,
									mode: "batch",
									completedSessions: 0,
									totalSessions: 0,
									sessionIds: [],
									removedSessionIds: [...removedIds],
									records: [],
									messages: new Map(),
									catalogEntries: new Map(),
									discoveredItems: [],
									warnings: [],
									available: discovered.length > 0,
									harnessCompleted: true,
									fingerprint,
								});
							}
							return;
						}

						if (!useBatchMode || itemsToSync.length === 0) {
							const totalSessions = Math.max(itemsToSync.length, 1);
							totalWorkSessions += totalSessions;
							plans.set(harness, {
								harness,
								label,
								fingerprint,
								discovered,
								removedIds,
								pendingBatches: 1,
								totalSessions,
								completedSessions: 0,
								warnings: [],
								available: discovered.length > 0,
								isFullReplace: true,
							});
							jobSeq += 1;
							dispatchJob({
								jobId: `${harness}-full-${jobSeq}`,
								harness,
								mode: "full",
								items: discovered,
							});
							return;
						}

						const chunkSize = batchSizeFor(harness);
						const chunks: SessionDiscoveryItem[][] = [];
						for (let i = 0; i < itemsToSync.length; i += chunkSize) {
							chunks.push(itemsToSync.slice(i, i + chunkSize));
						}

						totalWorkSessions += itemsToSync.length;
						plans.set(harness, {
							harness,
							label,
							fingerprint,
							discovered,
							removedIds,
							pendingBatches: chunks.length,
							totalSessions: itemsToSync.length,
							completedSessions: 0,
							warnings: [],
							available: discovered.length > 0,
							isFullReplace: false,
						});

						emitProgress({
							syncState: "syncing",
							phase: `Indexing ${label}`,
							completed: completedWorkSessions,
							total: Math.max(totalWorkSessions, 1),
							unit: "sessions",
							activeHarness: harness,
							activeWorkers: workersActive ? (pool?.activeWorkers ?? 0) : 1,
						});

						for (const chunk of chunks) {
							jobSeq += 1;
							dispatchJob({
								jobId: `${harness}-batch-${jobSeq}`,
								harness,
								mode: "batch",
								items: chunk,
							});
						}
					},
					yieldBetweenSteps,
				);

				await Promise.all(jobPromises);
			} finally {
				signal?.removeEventListener("abort", onAbort);
				await pool?.close();
			}
		}

		throwIfAborted(signal);

		// Recover missing session_catalog entries for unchanged harnesses (e.g., pre-v4 DB upgrade).
		const recordHarnesses = new Set(
			db
				.query<{ harness: HarnessName }, []>(
					"SELECT DISTINCT harness FROM usage_records",
				)
				.all()
				.map((row) => row.harness),
		);
		const catalogHarnesses = new Set(
			db
				.query<{ harness: HarnessName }, []>(
					"SELECT DISTINCT harness FROM session_catalog",
				)
				.all()
				.map((row) => row.harness),
		);
		const missingCatalogHarnesses = new Set<HarnessName>();
		for (const harness of recordHarnesses) {
			if (
				(!targetHarnesses || targetHarnesses.has(harness)) &&
				!catalogHarnesses.has(harness) &&
				!updatedHarnesses.has(harness)
			) {
				missingCatalogHarnesses.add(harness);
			}
		}
		if (missingCatalogHarnesses.size > 0) {
			emitProgress({
				syncState: "saving",
				phase: "Building session index",
				completed: totalHarnesses,
				total: totalHarnesses,
				unit: "harnesses",
			});
			const missingRecords: UsageRecord[] = [];
			for (const harness of missingCatalogHarnesses) {
				appendAll(missingRecords, readHarnessRecords(db, harness));
			}
			const built = buildSessionCatalog(
				missingRecords,
				missingCatalogHarnesses,
			);
			appendAll(warnings, built.warnings);
			for (const harness of missingCatalogHarnesses) {
				replaceHarnessCatalog(db, harness, built.entries);
				catalogRebuiltHarnesses.add(harness);
			}
		}

		return {
			fingerprints,
			updatedHarnesses: [...updatedHarnesses],
			catalogRebuiltHarnesses: [...catalogRebuiltHarnesses],
			warnings,
			cancelled: false,
		};
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError") {
			return {
				fingerprints,
				updatedHarnesses: [...updatedHarnesses],
				catalogRebuiltHarnesses: [...catalogRebuiltHarnesses],
				warnings,
				cancelled: true,
			};
		}
		throw error;
	}
}
