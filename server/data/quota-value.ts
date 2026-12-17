import { QUOTA_PROVIDER_CATALOG } from "@shared/quota-providers";
import type {
	HarnessName,
	QuotaCapacityObservation,
	QuotaCycleModelUsage,
	QuotaCycleSessionRow,
	QuotaProviderConfig,
	QuotaProviderId,
	QuotaProviderSnapshot,
	QuotaProviderValueReport,
	QuotaValueCycleRow,
	QuotaValueCycleSessionsPayload,
	QuotaValueCyclesPayload,
	QuotaValuePayload,
} from "@shared/types";
import {
	buildProviderValueReport,
	classifyWindowCadence,
	classifyWindowPool,
	extractProviderObservations,
	isCleanCapacityObservation,
	mergeCapacityObservations,
	poolModelMatcher,
	QUOTA_VALUE_LOGIC_VERSION,
	type UsageCorrelationRecord,
} from "../../src/quotas/value";
import { ensureCodexBarImportLogicVersion } from "./codexbar";
import type { StoreDatabase } from "./database";
import { readQuotaHistory } from "./quota-db";
import { projectName } from "./totals";

export { QUOTA_VALUE_LOGIC_VERSION };
export const QUOTA_VALUE_LOGIC_VERSION_KEY = "quota_value_logic_version";

const DAY_MS = 86_400_000;
const RESET_BUCKET_MS = 5 * 60_000;
const DEFAULT_PERIOD_DAYS = 30;
const DEFAULT_HISTORY_DAYS = 90;

const ensuredCapacityTable = new WeakSet<StoreDatabase>();

function tableExists(db: StoreDatabase, name: string): boolean {
	return Boolean(
		db
			.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
			.get(name),
	);
}

function isReadOnlySqliteError(error: unknown, db?: StoreDatabase): boolean {
	const msg = error instanceof Error ? error.message : String(error);
	if (/readonly|read-only/i.test(msg)) {
		return true;
	}
	if (/unable to open database file/i.test(msg) && db) {
		try {
			const mode = db
				.query<{ journal_mode: string }, []>("PRAGMA journal_mode")
				.get()?.journal_mode;
			return mode?.toLowerCase() === "wal";
		} catch {
			return false;
		}
	}
	return false;
}

function readQuotaValueVersion(db: StoreDatabase): number | null {
	if (!tableExists(db, "settings")) {
		return null;
	}
	const row = db
		.query<{ value: string }, [string]>(
			"SELECT value FROM settings WHERE key = ?",
		)
		.get(QUOTA_VALUE_LOGIC_VERSION_KEY);
	if (!row) return null;
	const parsed = Number(row.value.trim());
	return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function ensureQuotaValueLogicVersion(db: StoreDatabase): boolean {
	const stored = readQuotaValueVersion(db);
	if (stored === QUOTA_VALUE_LOGIC_VERSION) {
		return true;
	}
	try {
		db.transaction(() => {
			if (tableExists(db, "quota_capacity_observations")) {
				db.exec("DELETE FROM quota_capacity_observations;");
			}
			db.exec(
				"CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
			);
			db.query(
				"INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
			).run(QUOTA_VALUE_LOGIC_VERSION_KEY, String(QUOTA_VALUE_LOGIC_VERSION));
		})();
		return true;
	} catch (error) {
		if (isReadOnlySqliteError(error, db)) {
			return false;
		}
		console.error("Failed to reconcile quota_value_logic_version:", error);
		throw error;
	}
}

function ensureQuotaCapacityTable(db: StoreDatabase): void {
	if (ensuredCapacityTable.has(db)) {
		return;
	}
	try {
		if (tableExists(db, "quota_capacity_observations")) {
			const existingCols = new Set(
				db
					.query<{ name: string }, []>(
						"PRAGMA table_info(quota_capacity_observations)",
					)
					.all()
					.map((row) => row.name),
			);
			if (
				existingCols.has("dominant_model") &&
				existingCols.has("models_json")
			) {
				ensuredCapacityTable.add(db);
				return;
			}
		}
		db.exec(`
			CREATE TABLE IF NOT EXISTS quota_capacity_observations (
				provider_id TEXT NOT NULL,
				account_key TEXT NOT NULL,
				window_id TEXT NOT NULL,
				resets_at_bucket INTEGER NOT NULL,
				resets_at INTEGER NOT NULL,
				window_label TEXT NOT NULL,
				window_minutes INTEGER NOT NULL,
				pool_key TEXT NOT NULL,
				cycle_start_ms INTEGER NOT NULL,
				cycle_end_ms INTEGER NOT NULL,
				start_percent REAL NOT NULL,
				end_percent REAL NOT NULL,
				delta_percent REAL NOT NULL,
				usage_usd REAL NOT NULL,
				tokens INTEGER NOT NULL,
				requests INTEGER NOT NULL,
				sessions INTEGER NOT NULL,
				priced_record_ratio REAL NOT NULL,
				dominant_model TEXT,
				models_json TEXT,
				implied_capacity_usd REAL NOT NULL,
				implied_capacity_tokens REAL NOT NULL,
				implied_capacity_requests REAL NOT NULL,
				implied_capacity_sessions REAL NOT NULL,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (provider_id, account_key, window_id, resets_at_bucket)
			);
			CREATE INDEX IF NOT EXISTS idx_quota_capacity_provider_time
				ON quota_capacity_observations (provider_id, account_key, cycle_end_ms);
		`);
		const cols = new Set(
			db
				.query<{ name: string }, []>(
					"PRAGMA table_info(quota_capacity_observations)",
				)
				.all()
				.map((row) => row.name),
		);
		if (!cols.has("dominant_model")) {
			db.exec(
				"ALTER TABLE quota_capacity_observations ADD COLUMN dominant_model TEXT;",
			);
		}
		if (!cols.has("models_json")) {
			db.exec(
				"ALTER TABLE quota_capacity_observations ADD COLUMN models_json TEXT;",
			);
		}
		ensuredCapacityTable.add(db);
	} catch (error) {
		if (isReadOnlySqliteError(error, db)) {
			return;
		}
		console.error("Failed to ensure quota_capacity_observations table:", error);
		throw error;
	}
}

function parseModelsJson(
	raw: string | null | undefined,
): QuotaCycleModelUsage[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const out: QuotaCycleModelUsage[] = [];
		for (const item of parsed) {
			if (!item || typeof item !== "object") continue;
			const obj = item as Record<string, unknown>;
			const model = typeof obj.model === "string" ? obj.model.trim() : "";
			if (!model) continue;
			const usageUsd =
				typeof obj.usageUsd === "number" && Number.isFinite(obj.usageUsd)
					? obj.usageUsd
					: 0;
			const tokens =
				typeof obj.tokens === "number" && Number.isFinite(obj.tokens)
					? obj.tokens
					: 0;
			const requests =
				typeof obj.requests === "number" && Number.isFinite(obj.requests)
					? obj.requests
					: 0;
			out.push({ model, usageUsd, tokens, requests });
		}
		return out;
	} catch {
		return [];
	}
}

interface PersistedObservationRow {
	window_id: string;
	window_label: string;
	window_minutes: number;
	pool_key: string;
	cycle_start_ms: number;
	cycle_end_ms: number;
	resets_at: number;
	start_percent: number;
	end_percent: number;
	delta_percent: number;
	usage_usd: number;
	tokens: number;
	requests: number;
	sessions: number;
	priced_record_ratio: number;
	dominant_model?: string | null;
	models_json?: string | null;
	implied_capacity_usd: number;
	implied_capacity_tokens: number;
	implied_capacity_requests: number;
	implied_capacity_sessions: number;
}

function readPersistedObservations(
	db: StoreDatabase,
	providerId: QuotaProviderId,
	accountKey: string,
	fromMs: number,
): QuotaCapacityObservation[] {
	if (readQuotaValueVersion(db) !== QUOTA_VALUE_LOGIC_VERSION) {
		return [];
	}
	try {
		const cols = new Set(
			db
				.query<{ name: string }, []>(
					"PRAGMA table_info(quota_capacity_observations)",
				)
				.all()
				.map((row) => row.name),
		);
		if (cols.size === 0) return [];
		const dominantExpr = cols.has("dominant_model")
			? "dominant_model"
			: "NULL AS dominant_model";
		const modelsExpr = cols.has("models_json")
			? "models_json"
			: "NULL AS models_json";
		const rows = db
			.query<PersistedObservationRow, [string, string, number]>(
				`SELECT window_id, window_label, window_minutes, pool_key,
					cycle_start_ms, cycle_end_ms, resets_at,
					start_percent, end_percent, delta_percent,
					usage_usd, tokens, requests, sessions, priced_record_ratio,
					${dominantExpr}, ${modelsExpr},
					implied_capacity_usd, implied_capacity_tokens,
					implied_capacity_requests, implied_capacity_sessions
				FROM quota_capacity_observations
				WHERE provider_id = ? AND account_key = ? AND cycle_end_ms >= ?
				ORDER BY cycle_end_ms ASC`,
			)
			.all(providerId, accountKey, fromMs);
		return rows.map((row) => {
			const pool = classifyWindowPool(
				providerId,
				row.window_id,
				row.window_label,
			);
			return {
				windowId: row.window_id,
				windowLabel: row.window_label,
				windowMinutes: row.window_minutes,
				poolKey: row.pool_key || pool.poolKey,
				poolLabel: pool.poolLabel,
				isSubWindow: pool.isSubWindow,
				cycleStartMs: row.cycle_start_ms,
				cycleEndMs: row.cycle_end_ms,
				resetsAt: row.resets_at,
				startPercent: row.start_percent,
				endPercent: row.end_percent,
				deltaPercent: row.delta_percent,
				usageUsd: row.usage_usd,
				tokens: row.tokens,
				requests: row.requests,
				sessions: row.sessions,
				pricedRecordRatio: row.priced_record_ratio,
				dominantModel: row.dominant_model ?? null,
				models: parseModelsJson(row.models_json),
				impliedCapacityUsd: row.implied_capacity_usd,
				impliedCapacityTokens: row.implied_capacity_tokens,
				impliedCapacityRequests: row.implied_capacity_requests,
				impliedCapacitySessions: row.implied_capacity_sessions,
			};
		});
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		if (/no such table/i.test(msg)) {
			return [];
		}
		console.error("Failed to read quota_capacity_observations:", error);
		throw error;
	}
}

function persistObservations(
	db: StoreDatabase,
	providerId: QuotaProviderId,
	accountKey: string,
	observations: readonly QuotaCapacityObservation[],
	nowMs: number,
): void {
	if (observations.length === 0) return;
	if (!tableExists(db, "quota_capacity_observations")) return;
	const cols = new Set(
		db
			.query<{ name: string }, []>(
				"PRAGMA table_info(quota_capacity_observations)",
			)
			.all()
			.map((row) => row.name),
	);
	if (!cols.has("dominant_model") || !cols.has("models_json")) {
		// Legacy schema on a read-only database cannot be migrated in place; skip persistence.
		return;
	}
	try {
		const upsert = db.prepare(
			`INSERT INTO quota_capacity_observations (
				provider_id, account_key, window_id, resets_at_bucket, resets_at,
				window_label, window_minutes, pool_key,
				cycle_start_ms, cycle_end_ms, start_percent, end_percent, delta_percent,
				usage_usd, tokens, requests, sessions, priced_record_ratio, dominant_model, models_json,
				implied_capacity_usd, implied_capacity_tokens,
				implied_capacity_requests, implied_capacity_sessions, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (provider_id, account_key, window_id, resets_at_bucket)
			DO UPDATE SET
				resets_at = excluded.resets_at,
				window_label = excluded.window_label,
				window_minutes = excluded.window_minutes,
				pool_key = excluded.pool_key,
				cycle_start_ms = excluded.cycle_start_ms,
				cycle_end_ms = excluded.cycle_end_ms,
				start_percent = excluded.start_percent,
				end_percent = excluded.end_percent,
				delta_percent = excluded.delta_percent,
				usage_usd = excluded.usage_usd,
				tokens = excluded.tokens,
				requests = excluded.requests,
				sessions = excluded.sessions,
				priced_record_ratio = excluded.priced_record_ratio,
				dominant_model = excluded.dominant_model,
				models_json = excluded.models_json,
				implied_capacity_usd = excluded.implied_capacity_usd,
				implied_capacity_tokens = excluded.implied_capacity_tokens,
				implied_capacity_requests = excluded.implied_capacity_requests,
				implied_capacity_sessions = excluded.implied_capacity_sessions,
				updated_at = excluded.updated_at
			WHERE excluded.delta_percent >= quota_capacity_observations.delta_percent
				OR excluded.cycle_end_ms > quota_capacity_observations.cycle_end_ms`,
		);
		db.transaction(() => {
			for (const obs of observations) {
				const bucket = Math.round(obs.resetsAt / RESET_BUCKET_MS);
				upsert.run(
					providerId,
					accountKey,
					obs.windowId,
					bucket,
					obs.resetsAt,
					obs.windowLabel,
					obs.windowMinutes,
					obs.poolKey,
					obs.cycleStartMs,
					obs.cycleEndMs,
					obs.startPercent,
					obs.endPercent,
					obs.deltaPercent,
					obs.usageUsd,
					obs.tokens,
					obs.requests,
					obs.sessions,
					obs.pricedRecordRatio,
					obs.dominantModel ?? null,
					JSON.stringify(obs.models ?? []),
					obs.impliedCapacityUsd,
					obs.impliedCapacityTokens,
					obs.impliedCapacityRequests,
					obs.impliedCapacitySessions,
					nowMs,
				);
			}
		})();
	} catch (error) {
		if (isReadOnlySqliteError(error, db)) {
			return;
		}
		console.error("Failed to persist quota_capacity_observations:", error);
		throw error;
	}
}

interface UsageRow {
	timestamp: number;
	model: string;
	session_id: string;
	cost_usd: number | null;
	input_tokens: number;
	output_tokens: number;
	cache_read_tokens: number;
	cache_write_tokens: number;
}

interface UsageTableColumns {
	hasRawModel: boolean;
	hasPricingModel: boolean;
}

const usageColumnsCache = new WeakMap<StoreDatabase, UsageTableColumns>();

function getUsageTableColumns(db: StoreDatabase): UsageTableColumns {
	const cached = usageColumnsCache.get(db);
	if (cached) return cached;
	const cols = new Set(
		db
			.query<{ name: string }, []>("PRAGMA table_info(usage_records)")
			.all()
			.map((row) => row.name),
	);
	const resolved: UsageTableColumns = {
		hasRawModel: cols.has("raw_model"),
		hasPricingModel: cols.has("pricing_model"),
	};
	usageColumnsCache.set(db, resolved);
	return resolved;
}

function buildAttributionModelExpr(
	cols: UsageTableColumns,
	alias?: string,
): string {
	const prefix = alias ? `${alias}.` : "";
	const candidates: string[] = [];
	if (cols.hasPricingModel) {
		candidates.push(`NULLIF(${prefix}pricing_model, '')`);
	}
	if (cols.hasRawModel) {
		candidates.push(`NULLIF(${prefix}raw_model, '')`);
	}
	candidates.push(`${prefix}model`);
	const expr =
		candidates.length > 1
			? `COALESCE(${candidates.join(", ")})`
			: `${prefix}model`;
	return `LOWER(${expr})`;
}

function buildProviderUsageFilter(
	db: StoreDatabase,
	providerId: QuotaProviderId,
	harnessId: HarnessName,
	fromMs: number,
	untilMs: number,
	alias?: string,
): { whereClause: string; params: Array<string | number> } {
	const cols = getUsageTableColumns(db);
	const modelExpr = buildAttributionModelExpr(cols, alias);
	const harnessCol = alias ? `${alias}.harness` : "harness";
	const tsCol = alias ? `${alias}.timestamp` : "timestamp";

	let scopeClause: string;
	let params: Array<string | number>;

	if (providerId === "opencode-go") {
		scopeClause = `(${modelExpr} LIKE ? OR ${modelExpr} LIKE ?)`;
		params = ["opencode-go/%", "opencodego/%", fromMs, untilMs];
	} else if (providerId === "commandcode") {
		scopeClause = `(${harnessCol} = ? OR ${modelExpr} LIKE ? OR ${modelExpr} LIKE ? OR ${modelExpr} LIKE ?)`;
		params = [
			"commandcode",
			"commandcode/%",
			"command-code/%",
			"command-c/%",
			fromMs,
			untilMs,
		];
	} else {
		scopeClause = `${harnessCol} = ?`;
		params = [harnessId, fromMs, untilMs];
	}

	return {
		whereClause: `${scopeClause} AND ${tsCol} IS NOT NULL AND ${tsCol} >= ? AND ${tsCol} <= ?`,
		params,
	};
}

function readProviderUsageRecords(
	db: StoreDatabase,
	providerId: QuotaProviderId,
	harnessId: HarnessName,
	fromMs: number,
	untilMs: number,
): UsageCorrelationRecord[] {
	const { whereClause, params } = buildProviderUsageFilter(
		db,
		providerId,
		harnessId,
		fromMs,
		untilMs,
	);

	const rows = db
		.query<UsageRow, Array<string | number>>(
			`SELECT timestamp, model, session_id, cost_usd,
				input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
			FROM usage_records
			WHERE ${whereClause}
			ORDER BY timestamp ASC`,
		)
		.all(...params);

	return rows.map((row) => {
		const cost =
			typeof row.cost_usd === "number" && Number.isFinite(row.cost_usd)
				? row.cost_usd
				: 0;
		const tokens =
			(row.input_tokens || 0) +
			(row.output_tokens || 0) +
			(row.cache_read_tokens || 0) +
			(row.cache_write_tokens || 0);
		return {
			timestamp: row.timestamp,
			model: row.model || "",
			sessionId: row.session_id || "",
			costUsd: cost,
			hasPrice:
				row.cost_usd !== null && Number.isFinite(row.cost_usd) && cost > 0,
			tokens,
		};
	});
}

function resolveFallbackPlanName(
	currentPlanName: string | null,
	historySeries: ReturnType<typeof readQuotaHistory>,
): string | null {
	if (currentPlanName?.trim()) {
		return currentPlanName.trim();
	}
	let bestTimestamp = -Infinity;
	let bestPlan: string | null = null;
	for (const series of historySeries) {
		for (const pt of series.points) {
			const trimmed = pt.planName?.trim();
			if (trimmed && pt.capturedAt >= bestTimestamp) {
				bestTimestamp = pt.capturedAt;
				bestPlan = trimmed;
			}
		}
	}
	return bestPlan;
}

export interface ComputeQuotaValueOptions {
	providerId?: QuotaProviderId;
	periodDays?: number;
	historyDays?: number;
	nowMs?: number;
}

export function computeQuotaValuePayload(
	db: StoreDatabase,
	snapshots: readonly QuotaProviderSnapshot[],
	configs: readonly QuotaProviderConfig[],
	options: ComputeQuotaValueOptions = {},
): QuotaValuePayload {
	const nowMs = options.nowMs ?? Date.now();
	const periodDays = Math.max(
		1,
		Math.min(365, Math.round(options.periodDays ?? DEFAULT_PERIOD_DAYS)),
	);
	const historyDays = Math.max(
		periodDays,
		Math.min(365, Math.round(options.historyDays ?? DEFAULT_HISTORY_DAYS)),
	);
	const periodFromMs = nowMs - periodDays * DAY_MS;
	const historyFromMs = nowMs - historyDays * DAY_MS;

	ensureQuotaCapacityTable(db);
	ensureCodexBarImportLogicVersion(db);
	const canReadPersisted = ensureQuotaValueLogicVersion(db);

	const configMap = new Map(configs.map((cfg) => [cfg.providerId, cfg]));
	const usageCache = new Map<QuotaProviderId, UsageCorrelationRecord[]>();

	const reports: QuotaProviderValueReport[] = [];

	for (const snap of snapshots) {
		if (options.providerId && snap.providerId !== options.providerId) {
			continue;
		}
		const cfg = configMap.get(snap.providerId);
		if (!options.providerId && cfg?.enabled === false) {
			continue;
		}
		if (!snap.harnessId) {
			continue;
		}

		let sortedUsage = usageCache.get(snap.providerId);
		if (!sortedUsage) {
			sortedUsage = readProviderUsageRecords(
				db,
				snap.providerId,
				snap.harnessId,
				historyFromMs,
				nowMs,
			);
			usageCache.set(snap.providerId, sortedUsage);
		}

		// Compute trailing periodDays actual usage and slice periodUsage for model-mix weighting.
		let actualUsageUsd = 0;
		let actualTokens = 0;
		let actualRequests = 0;
		const actualSessions = new Set<string>();
		let periodStartIdx = sortedUsage.length;
		for (let i = sortedUsage.length - 1; i >= 0; i--) {
			const rec = sortedUsage[i];
			if (!rec || rec.timestamp < periodFromMs) break;
			periodStartIdx = i;
			actualUsageUsd += rec.costUsd;
			actualTokens += rec.tokens;
			actualRequests += 1;
			if (rec.sessionId) actualSessions.add(rec.sessionId);
		}
		const periodUsage = sortedUsage.slice(periodStartIdx);

		const historySeries = readQuotaHistory(db, {
			includeImports: true,
			providerId: snap.providerId,
			accountKey: snap.accountKey || undefined,
			from: historyFromMs,
			until: nowMs + 60_000,
		});

		const computedObs = extractProviderObservations({
			snapshot: snap,
			seriesList: historySeries,
			sortedUsage,
		});

		const persistedObs = canReadPersisted
			? readPersistedObservations(
					db,
					snap.providerId,
					snap.accountKey,
					historyFromMs,
				)
			: [];
		const mergedObs = mergeCapacityObservations(persistedObs, computedObs);

		if (computedObs.length > 0) {
			persistObservations(
				db,
				snap.providerId,
				snap.accountKey,
				computedObs,
				nowMs,
			);
		}

		const hasActivity =
			snap.windows.length > 0 || mergedObs.length > 0 || actualRequests > 0;
		if (!hasActivity) {
			continue;
		}

		const resolvedPlanName = resolveFallbackPlanName(
			snap.planName,
			historySeries,
		);

		reports.push(
			buildProviderValueReport({
				providerId: snap.providerId,
				accountKey: snap.accountKey,
				displayName: snap.displayName,
				harnessId: snap.harnessId,
				planName: resolvedPlanName,
				userMonthlyPriceUsd: cfg?.monthlyPriceUsd,
				currentWindows: snap.windows,
				observations: mergedObs,
				periodUsage,
				actualPeriodDays: periodDays,
				actualUsageUsd,
				actualTokens,
				actualRequests,
				actualSessions: actualSessions.size,
				nowMs,
			}),
		);
	}

	reports.sort((a, b) => {
		const aScore =
			(a.totalObservations > 0 ? 2 : 0) + (a.planMultiplier !== null ? 1 : 0);
		const bScore =
			(b.totalObservations > 0 ? 2 : 0) + (b.planMultiplier !== null ? 1 : 0);
		if (aScore !== bScore) return bScore - aScore;
		if (a.actualUsageUsd !== b.actualUsageUsd) {
			return b.actualUsageUsd - a.actualUsageUsd;
		}
		return a.displayName.localeCompare(b.displayName);
	});

	return {
		generatedAt: nowMs,
		periodDays,
		historyDays,
		providers: reports,
	};
}

export interface QueryQuotaValueCyclesOptions {
	providerId?: QuotaProviderId;
	providerIds?: readonly QuotaProviderId[];
	accountKey?: string;
	pool?: string;
	windowType?: string;
	model?: string;
	cleanOnly?: boolean;
	historyDays?: number;
	limit?: number;
	offset?: number;
	nowMs?: number;
}

export function queryQuotaValueCycles(
	db: StoreDatabase,
	snapshots: readonly QuotaProviderSnapshot[],
	configs: readonly QuotaProviderConfig[],
	options: QueryQuotaValueCyclesOptions = {},
): QuotaValueCyclesPayload {
	const nowMs = options.nowMs ?? Date.now();
	const historyDays = Math.max(
		1,
		Math.min(365, Math.round(options.historyDays ?? DEFAULT_HISTORY_DAYS)),
	);
	const historyFromMs = nowMs - historyDays * DAY_MS;
	const limit = Math.max(1, Math.min(500, Math.round(options.limit ?? 50)));
	const offset = Math.max(0, Math.round(options.offset ?? 0));

	ensureQuotaCapacityTable(db);
	ensureCodexBarImportLogicVersion(db);
	const canReadPersisted = ensureQuotaValueLogicVersion(db);

	const configMap = new Map(configs.map((cfg) => [cfg.providerId, cfg]));
	const usageCache = new Map<QuotaProviderId, UsageCorrelationRecord[]>();

	const poolFilter = options.pool?.trim().toLowerCase() || null;
	const windowTypeFilter = options.windowType?.trim().toLowerCase() || null;
	const modelFilter = options.model?.trim().toLowerCase() || null;
	const accountKeyFilter = options.accountKey?.trim() || null;
	const providerFilterSet =
		options.providerIds && options.providerIds.length > 0
			? new Set(options.providerIds)
			: options.providerId
				? new Set<QuotaProviderId>([options.providerId])
				: null;

	const allRows: QuotaValueCycleRow[] = [];

	for (const snap of snapshots) {
		if (providerFilterSet && !providerFilterSet.has(snap.providerId)) {
			continue;
		}
		if (accountKeyFilter && snap.accountKey !== accountKeyFilter) {
			continue;
		}
		const cfg = configMap.get(snap.providerId);
		if (!providerFilterSet && cfg?.enabled === false) {
			continue;
		}
		if (!snap.harnessId) {
			continue;
		}

		let sortedUsage = usageCache.get(snap.providerId);
		if (!sortedUsage) {
			sortedUsage = readProviderUsageRecords(
				db,
				snap.providerId,
				snap.harnessId,
				historyFromMs,
				nowMs,
			);
			usageCache.set(snap.providerId, sortedUsage);
		}

		const historySeries = readQuotaHistory(db, {
			includeImports: true,
			providerId: snap.providerId,
			accountKey: snap.accountKey || undefined,
			from: historyFromMs,
			until: nowMs + 60_000,
		});

		const computedObs = extractProviderObservations({
			snapshot: snap,
			seriesList: historySeries,
			sortedUsage,
		});

		const persistedObs = canReadPersisted
			? readPersistedObservations(
					db,
					snap.providerId,
					snap.accountKey,
					historyFromMs,
				)
			: [];
		const mergedObs = mergeCapacityObservations(persistedObs, computedObs);

		if (computedObs.length > 0) {
			persistObservations(
				db,
				snap.providerId,
				snap.accountKey,
				computedObs,
				nowMs,
			);
		}

		const windowMetaById = new Map(snap.windows.map((win) => [win.id, win]));

		for (const obs of mergedObs) {
			const meta = windowMetaById.get(obs.windowId);
			const windowLabel = meta?.label || obs.windowLabel || obs.windowId;
			const windowType = classifyWindowCadence(
				obs.windowMinutes,
				obs.windowId,
				windowLabel,
			);
			const pool = classifyWindowPool(
				snap.providerId,
				obs.windowId,
				windowLabel,
				meta,
			);
			const poolKey = obs.poolKey || pool.poolKey;
			const poolLabel = obs.poolLabel || pool.poolLabel;
			const isSubWindow = obs.isSubWindow ?? pool.isSubWindow;
			const isClean = isCleanCapacityObservation(obs);

			if (options.cleanOnly && !isClean) continue;
			if (poolFilter && poolKey.toLowerCase() !== poolFilter) continue;
			if (
				windowTypeFilter &&
				windowType.toLowerCase() !== windowTypeFilter &&
				obs.windowId.toLowerCase() !== windowTypeFilter
			) {
				continue;
			}
			const models = obs.models ?? [];
			if (modelFilter) {
				const matchesModel =
					models.some(
						(m) =>
							m.model.toLowerCase() === modelFilter &&
							(m.usageUsd > 0 || m.tokens > 0),
					) || obs.dominantModel?.toLowerCase() === modelFilter;
				if (!matchesModel) continue;
			}

			allRows.push({
				providerId: snap.providerId,
				displayName: snap.displayName,
				harnessId: snap.harnessId,
				accountKey: snap.accountKey,
				windowId: obs.windowId,
				windowLabel,
				windowMinutes: obs.windowMinutes,
				windowType,
				poolKey,
				poolLabel,
				isSubWindow,
				cycleStartMs: obs.cycleStartMs,
				cycleEndMs: obs.cycleEndMs,
				resetsAt: obs.resetsAt,
				startPercent: obs.startPercent,
				endPercent: obs.endPercent,
				deltaPercent: obs.deltaPercent,
				usageUsd: obs.usageUsd,
				tokens: obs.tokens,
				requests: obs.requests,
				sessions: obs.sessions,
				pricedRecordRatio: obs.pricedRecordRatio,
				dominantModel: obs.dominantModel ?? null,
				impliedCapacityUsd: obs.impliedCapacityUsd,
				impliedCapacityTokens: obs.impliedCapacityTokens,
				impliedCapacityRequests: obs.impliedCapacityRequests,
				impliedCapacitySessions: obs.impliedCapacitySessions,
				isClean,
				models,
			});
		}
	}

	allRows.sort((a, b) => {
		if (a.cycleEndMs !== b.cycleEndMs) return b.cycleEndMs - a.cycleEndMs;
		if (a.providerId !== b.providerId) {
			return a.providerId.localeCompare(b.providerId);
		}
		return a.windowId.localeCompare(b.windowId);
	});

	return {
		total: allRows.length,
		limit,
		offset,
		cycles: allRows.slice(offset, offset + limit),
	};
}

export interface QueryQuotaCycleSessionsOptions {
	providerId: QuotaProviderId;
	poolKey?: string | null;
	startMs: number;
	endMs: number;
	model?: string | null;
}

interface CycleSessionRecordRow {
	harness: HarnessName;
	session_id: string;
	model: string;
	timestamp: number;
	cost_usd: number | null;
	input_tokens: number;
	output_tokens: number;
	cache_read_tokens: number;
	cache_write_tokens: number;
	title: string | null;
	cwd: string | null;
	is_subagent: number | null;
	is_review: number | null;
	has_transcript: number | null;
}

export function queryQuotaCycleSessions(
	db: StoreDatabase,
	options: QueryQuotaCycleSessionsOptions,
): QuotaValueCycleSessionsPayload {
	const meta = QUOTA_PROVIDER_CATALOG[options.providerId];
	const harnessId = meta?.harnessId;
	const poolKey = options.poolKey?.trim() || null;
	if (!harnessId || options.endMs < options.startMs) {
		return {
			providerId: options.providerId,
			poolKey,
			startMs: options.startMs,
			endMs: options.endMs,
			sessions: [],
		};
	}

	const hasCatalog = tableExists(db, "session_catalog");
	const { whereClause, params } = buildProviderUsageFilter(
		db,
		options.providerId,
		harnessId,
		options.startMs,
		options.endMs,
		"ur",
	);

	const sql = hasCatalog
		? `SELECT ur.harness, ur.session_id, ur.model, ur.timestamp, ur.cost_usd,
				ur.input_tokens, ur.output_tokens, ur.cache_read_tokens, ur.cache_write_tokens,
				sc.title, sc.cwd, sc.is_subagent, sc.is_review, sc.has_transcript
			FROM usage_records ur
			LEFT JOIN session_catalog sc
				ON sc.harness = ur.harness AND sc.session_id = ur.session_id
			WHERE ${whereClause}
			ORDER BY ur.timestamp ASC`
		: `SELECT ur.harness, ur.session_id, ur.model, ur.timestamp, ur.cost_usd,
				ur.input_tokens, ur.output_tokens, ur.cache_read_tokens, ur.cache_write_tokens,
				NULL AS title, ur.cwd AS cwd, ur.is_subagent AS is_subagent,
				0 AS is_review, 0 AS has_transcript
			FROM usage_records ur
			WHERE ${whereClause}
			ORDER BY ur.timestamp ASC`;

	const rows = db
		.query<CycleSessionRecordRow, Array<string | number>>(sql)
		.all(...params);

	const matcher = poolKey
		? poolModelMatcher(options.providerId, poolKey)
		: () => true;
	const modelFilter = options.model?.trim().toLowerCase() || null;

	const sessionMap = new Map<
		string,
		{
			key: string;
			harness: HarnessName;
			sessionId: string;
			title: string;
			cwd: string | null;
			projectName: string;
			hasTranscript: boolean;
			isSubagent: boolean;
			isReview: boolean;
			firstActivityAt: number;
			lastActivityAt: number;
			usageUsd: number;
			tokens: number;
			requests: number;
			byModel: Map<string, QuotaCycleModelUsage>;
		}
	>();

	for (const row of rows) {
		const modelName = row.model?.trim() || "unknown";
		if (!matcher(modelName)) continue;
		if (modelFilter && modelName.toLowerCase() !== modelFilter) continue;

		const key = `${row.harness}:${row.session_id}`;
		const tokens =
			(row.input_tokens || 0) +
			(row.output_tokens || 0) +
			(row.cache_read_tokens || 0) +
			(row.cache_write_tokens || 0);
		const cost =
			typeof row.cost_usd === "number" &&
			Number.isFinite(row.cost_usd) &&
			row.cost_usd > 0
				? row.cost_usd
				: 0;

		let entry = sessionMap.get(key);
		if (!entry) {
			entry = {
				key,
				harness: row.harness,
				sessionId: row.session_id,
				title: row.title?.trim() || "Untitled session",
				cwd: row.cwd ?? null,
				projectName: projectName(row.cwd ?? null),
				hasTranscript: row.has_transcript === 1,
				isSubagent: row.is_subagent === 1,
				isReview: row.is_review === 1,
				firstActivityAt: row.timestamp,
				lastActivityAt: row.timestamp,
				usageUsd: 0,
				tokens: 0,
				requests: 0,
				byModel: new Map(),
			};
			sessionMap.set(key, entry);
		} else {
			if (row.timestamp < entry.firstActivityAt) {
				entry.firstActivityAt = row.timestamp;
			}
			if (row.timestamp > entry.lastActivityAt) {
				entry.lastActivityAt = row.timestamp;
			}
		}

		entry.usageUsd += cost;
		entry.tokens += tokens;
		entry.requests += 1;

		const m = entry.byModel.get(modelName) ?? {
			model: modelName,
			usageUsd: 0,
			tokens: 0,
			requests: 0,
		};
		m.usageUsd += cost;
		m.tokens += tokens;
		m.requests += 1;
		entry.byModel.set(modelName, m);
	}

	const sessions: QuotaCycleSessionRow[] = Array.from(sessionMap.values())
		.map((s) => ({
			key: s.key,
			harness: s.harness,
			sessionId: s.sessionId,
			title: s.title,
			cwd: s.cwd,
			projectName: s.projectName,
			hasTranscript: s.hasTranscript,
			isSubagent: s.isSubagent,
			isReview: s.isReview,
			firstActivityAt: s.firstActivityAt,
			lastActivityAt: s.lastActivityAt,
			usageUsd: s.usageUsd,
			tokens: s.tokens,
			requests: s.requests,
			models: Array.from(s.byModel.values()).sort((a, b) => {
				if (a.usageUsd !== b.usageUsd) return b.usageUsd - a.usageUsd;
				return b.tokens - a.tokens;
			}),
		}))
		.sort((a, b) => {
			if (a.usageUsd !== b.usageUsd) return b.usageUsd - a.usageUsd;
			if (a.tokens !== b.tokens) return b.tokens - a.tokens;
			return b.lastActivityAt - a.lastActivityAt;
		});

	return {
		providerId: options.providerId,
		poolKey,
		startMs: options.startMs,
		endMs: options.endMs,
		sessions,
	};
}
