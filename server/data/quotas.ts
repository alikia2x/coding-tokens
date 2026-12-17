import { join } from "node:path";
import {
	type AppSettings,
	type CodexBarClearResult,
	type CodexBarImportStatus,
	QUOTA_PROVIDER_IDS,
	type QuotaHistoryPayload,
	type QuotaProviderConfig,
	type QuotaProviderId,
	type QuotaProviderSettingEntry,
	type QuotaProviderSnapshot,
	type QuotaStatusPayload,
	type QuotaValueCycleSessionsPayload,
	type QuotaValueCyclesPayload,
	type QuotaValuePayload,
	type StoreStreamEvent,
} from "@shared/types";
import {
	defaultPlatformPathService,
	type PlatformPathService,
} from "../../src/platform/paths";
import { parseRetryAfterMs } from "../../src/quotas/http";
import { defaultExecFn } from "../../src/quotas/keychain";
import { estimateSessionEquivalents } from "../../src/quotas/pace";
import {
	type DefaultQuotaRegistry,
	defaultQuotaRegistry,
} from "../../src/quotas/registry";
import type { ExecFn, FetchFn } from "../../src/quotas/types";
import {
	clearCodexBarHistory,
	getCodexBarImportStatus,
	importCodexBar,
} from "./codexbar";
import { readSetting, type StoreDatabase, writeSetting } from "./database";
import {
	insertQuotaSnapshots,
	readLatestQuotaSnapshots,
	readQuotaHistory,
} from "./quota-db";
import {
	computeQuotaValuePayload,
	queryQuotaCycleSessions,
	queryQuotaValueCycles,
} from "./quota-value";

const STALE_AFTER_MS = 15 * 60_000;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
const DEFAULT_HISTORY_RANGE_MS = 7 * 86_400_000;
const SESSION_EQUIVALENT_HISTORY_RANGE_MS = 14 * 86_400_000;
const QUOTA_CONFIGS_SETTING_KEY = "quotaProviderConfigs";

export interface QuotaServiceOptions {
	getDb: () => StoreDatabase;
	getSettings: () => AppSettings;
	emitEvent: (event: StoreStreamEvent) => void;
	hasEventListeners?: () => boolean;
	registry?: DefaultQuotaRegistry;
	fetchFn?: FetchFn;
	execFn?: ExecFn;
	platformPaths?: PlatformPathService;
	skipLiveProbes?: boolean;
	skipAutoQuotaRefresh?: boolean;
	nowFn?: () => number;
}

export function maskApiKey(raw: string | null | undefined): string | null {
	if (typeof raw !== "string") {
		return null;
	}
	const trimmed = raw.trim();
	if (!trimmed) {
		return null;
	}
	if (trimmed.length <= 8) {
		return `••••${trimmed.slice(-2)}`;
	}
	return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function toPublicQuotaConfig(
	providerId: QuotaProviderId,
	entry: QuotaProviderSettingEntry | undefined,
	defaultEnabled: boolean,
): QuotaProviderConfig {
	const maskedKey = maskApiKey(entry?.apiKey);
	const monthlyPriceUsd =
		typeof entry?.monthlyPriceUsd === "number" &&
		Number.isFinite(entry.monthlyPriceUsd) &&
		entry.monthlyPriceUsd >= 0
			? Math.round(entry.monthlyPriceUsd * 100) / 100
			: null;
	return {
		providerId,
		enabled: entry?.enabled ?? defaultEnabled,
		region: entry?.region,
		hasManualKey: maskedKey !== null,
		maskedKey,
		monthlyPriceUsd,
	};
}

function isTransientFailure(
	status: QuotaProviderSnapshot["fetchStatus"],
): boolean {
	return (
		status === "rate_limited" || status === "unavailable" || status === "error"
	);
}

function isCredentialInvalidated(
	status: QuotaProviderSnapshot["credentialStatus"],
): boolean {
	return (
		status === "missing" || status === "expired" || status === "discontinued"
	);
}

export class QuotaService {
	private readonly getDb: () => StoreDatabase;
	private readonly getSettings: () => AppSettings;
	private readonly emitEvent: (event: StoreStreamEvent) => void;
	private readonly hasEventListeners?: () => boolean;
	private readonly registry: DefaultQuotaRegistry;
	private fetchFn: FetchFn;
	private execFn: ExecFn;
	private platformPaths: PlatformPathService;
	private skipLiveProbes: boolean;
	private skipAutoQuotaRefresh: boolean;
	private readonly nowFn: () => number;

	private readonly snapshots = new Map<string, QuotaProviderSnapshot>();
	private readonly retryAfterUntilMs = new Map<QuotaProviderId, number>();
	private hydrated = false;
	private disposed = false;
	private inFlightRefresh: Promise<QuotaStatusPayload> | null = null;
	private readonly inFlightTargeted = new Map<
		string,
		Promise<QuotaStatusPayload>
	>();
	private readonly inFlightProviderProbes = new Map<
		QuotaProviderId,
		Promise<QuotaProviderSnapshot>
	>();
	private lastRefreshedAt: number | null = null;
	private nextRefreshAt: number | null = null;
	private refreshTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(options: QuotaServiceOptions) {
		this.getDb = options.getDb;
		this.getSettings = options.getSettings;
		this.emitEvent = options.emitEvent;
		this.hasEventListeners = options.hasEventListeners;
		this.registry = options.registry ?? defaultQuotaRegistry;
		this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
		this.execFn = options.execFn ?? defaultExecFn;
		this.platformPaths = options.platformPaths ?? defaultPlatformPathService;
		this.skipLiveProbes =
			options.skipLiveProbes ?? process.env.NODE_ENV === "test";
		this.skipAutoQuotaRefresh =
			options.skipAutoQuotaRefresh ?? process.env.NODE_ENV === "test";
		this.nowFn = options.nowFn ?? (() => Date.now());
	}

	configure(
		options: Partial<
			Pick<
				QuotaServiceOptions,
				| "fetchFn"
				| "execFn"
				| "platformPaths"
				| "skipLiveProbes"
				| "skipAutoQuotaRefresh"
			>
		>,
	): void {
		if (options.fetchFn !== undefined) {
			this.fetchFn = options.fetchFn;
		}
		if (options.execFn !== undefined) {
			this.execFn = options.execFn;
		}
		if (options.platformPaths !== undefined) {
			this.platformPaths = options.platformPaths;
		}
		if (options.skipLiveProbes !== undefined) {
			this.skipLiveProbes = options.skipLiveProbes;
		}
		if (options.skipAutoQuotaRefresh !== undefined) {
			this.skipAutoQuotaRefresh = options.skipAutoQuotaRefresh;
			if (this.skipAutoQuotaRefresh) {
				this.clearTimer();
			}
		}
	}

	resetCache(): void {
		this.snapshots.clear();
		this.retryAfterUntilMs.clear();
		this.hydrated = false;
		this.inFlightRefresh = null;
		this.inFlightTargeted.clear();
		this.inFlightProviderProbes.clear();
		this.lastRefreshedAt = null;
		this.clearTimer();
	}

	private clearTimer(): void {
		if (this.refreshTimer !== null) {
			clearTimeout(this.refreshTimer);
			this.refreshTimer = null;
		}
		this.nextRefreshAt = null;
	}

	dispose(): void {
		this.disposed = true;
		this.clearTimer();
	}

	revive(): void {
		this.disposed = false;
	}

	startScheduler(): void {
		this.hydrateFromDb();
		this.onSettingsChange(this.getSettings());
		if (
			!this.disposed &&
			!this.skipAutoQuotaRefresh &&
			!this.skipLiveProbes &&
			process.env.NODE_ENV !== "test"
		) {
			const needsImmediateRefresh =
				this.snapshots.size === 0 ||
				this.lastRefreshedAt === null ||
				this.nowFn() - this.lastRefreshedAt >= STALE_AFTER_MS;
			if (needsImmediateRefresh) {
				void this.refresh(undefined, { respectCooldown: true }).catch((err) => {
					console.error("Initial quota refresh failed:", err);
				});
			}
		}
	}

	onSettingsChange(settings: AppSettings): void {
		this.clearTimer();
		if (
			this.disposed ||
			this.skipAutoQuotaRefresh ||
			process.env.NODE_ENV === "test"
		) {
			return;
		}
		const minutes = settings.quotaAutoRefreshMinutes ?? 5;
		if (!Number.isFinite(minutes) || minutes <= 0) {
			return;
		}
		const intervalMs = Math.max(60_000, Math.round(minutes * 60_000));
		this.scheduleNextTick(intervalMs);
	}

	private scheduleNextTick(intervalMs: number): void {
		if (
			this.disposed ||
			this.skipAutoQuotaRefresh ||
			process.env.NODE_ENV === "test"
		) {
			return;
		}
		const now = this.nowFn();
		this.nextRefreshAt = now + intervalMs;
		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = null;
			if (this.disposed) {
				return;
			}
			void this.refresh(undefined, { respectCooldown: true })
				.catch((err) => {
					console.error("Scheduled quota refresh failed:", err);
				})
				.finally(() => {
					if (!this.disposed) {
						this.onSettingsChange(this.getSettings());
					}
				});
		}, intervalMs);
		const timerRef: unknown = this.refreshTimer;
		if (timerRef !== null && typeof timerRef === "object") {
			const unrefFn = (timerRef as Record<string, unknown>).unref;
			if (typeof unrefFn === "function") {
				(unrefFn as () => void).call(timerRef);
			}
		}
	}

	private snapshotKey(providerId: QuotaProviderId, accountKey: string): string {
		return `${providerId}\0${accountKey}`;
	}

	private hydrateFromDb(): void {
		if (this.hydrated || this.disposed) {
			return;
		}
		const db = this.getDb();
		const rows = readLatestQuotaSnapshots(db);
		let maxFetched: number | null = null;
		for (const row of rows) {
			this.snapshots.set(this.snapshotKey(row.providerId, row.accountKey), row);
			if (maxFetched === null || row.fetchedAt > maxFetched) {
				maxFetched = row.fetchedAt;
			}
		}
		if (maxFetched !== null) {
			this.lastRefreshedAt = maxFetched;
		}
		this.hydrated = true;
	}

	readRawConfigs(): Partial<
		Record<QuotaProviderId, QuotaProviderSettingEntry>
	> {
		const db = this.getDb();
		const raw = readSetting(db, QUOTA_CONFIGS_SETTING_KEY);
		if (!raw) {
			return {};
		}
		try {
			const parsed = JSON.parse(raw) as unknown;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				return {};
			}
			return parsed as Partial<
				Record<QuotaProviderId, QuotaProviderSettingEntry>
			>;
		} catch {
			return {};
		}
	}

	getPublicConfigs(): QuotaProviderConfig[] {
		const rawConfigs = this.readRawConfigs();
		return this.registry
			.list()
			.map((adapter) =>
				toPublicQuotaConfig(
					adapter.id,
					rawConfigs[adapter.id],
					adapter.defaultEnabled,
				),
			);
	}

	updateConfig(
		providerId: QuotaProviderId,
		patch: QuotaProviderSettingEntry,
	): QuotaProviderConfig {
		const adapter = this.registry.get(providerId);
		if (!adapter) {
			throw new Error(`Unknown quota provider: ${providerId}`);
		}
		const db = this.getDb();
		const rawConfigs = this.readRawConfigs();
		const current: QuotaProviderSettingEntry = {
			...(rawConfigs[providerId] ?? {}),
		};

		if (patch.enabled !== undefined) {
			current.enabled = patch.enabled;
		}
		if (patch.region !== undefined) {
			const trimmedRegion = patch.region.trim();
			if (trimmedRegion) {
				current.region = trimmedRegion;
			} else {
				delete current.region;
			}
		}
		if (patch.apiKey === null) {
			delete current.apiKey;
		} else if (typeof patch.apiKey === "string") {
			const trimmedKey = patch.apiKey.trim();
			if (trimmedKey) {
				current.apiKey = trimmedKey;
			} else {
				delete current.apiKey;
			}
		}
		if (patch.monthlyPriceUsd === null) {
			delete current.monthlyPriceUsd;
		} else if (
			typeof patch.monthlyPriceUsd === "number" &&
			Number.isFinite(patch.monthlyPriceUsd) &&
			patch.monthlyPriceUsd >= 0
		) {
			current.monthlyPriceUsd = Math.round(patch.monthlyPriceUsd * 100) / 100;
		}

		rawConfigs[providerId] = current;
		writeSetting(db, QUOTA_CONFIGS_SETTING_KEY, JSON.stringify(rawConfigs));
		this.retryAfterUntilMs.delete(providerId);

		this.emitEvent({ event: "quota:updated", data: this.status() });
		return toPublicQuotaConfig(providerId, current, adapter.defaultEnabled);
	}

	listConfigs(): QuotaProviderConfig[] {
		return this.getPublicConfigs();
	}

	status(): QuotaStatusPayload {
		this.hydrateFromDb();
		const nowMs = this.nowFn();
		const configs = this.getPublicConfigs();

		const orderIndex = new Map<QuotaProviderId, number>();
		QUOTA_PROVIDER_IDS.forEach((id, i) => {
			orderIndex.set(id, i);
		});

		const nonDefaultProviders = new Set<QuotaProviderId>();
		for (const snap of this.snapshots.values()) {
			if (snap.accountKey !== "default") {
				nonDefaultProviders.add(snap.providerId);
			}
		}

		const db = this.getDb();
		const providers = Array.from(this.snapshots.values())
			.filter(
				(snap) =>
					snap.accountKey !== "default" ||
					!nonDefaultProviders.has(snap.providerId),
			)
			.map((snap) => {
				const ageMs = nowMs - snap.fetchedAt;
				const isAgedStale = snap.windows.length > 0 && ageMs > STALE_AFTER_MS;
				let enriched =
					snap.stale || isAgedStale ? { ...snap, stale: true } : snap;

				const hasSessionAndWeekly =
					enriched.windows.some((w) => w.windowMinutes === 300) &&
					enriched.windows.some((w) => w.windowMinutes === 10_080);
				if (hasSessionAndWeekly) {
					const historySeries = readQuotaHistory(db, {
						includeImports: true,
						providerId: enriched.providerId,
						accountKey: enriched.accountKey,
						from: nowMs - SESSION_EQUIVALENT_HISTORY_RANGE_MS,
						until: nowMs,
					});
					const sessionEquivalent = estimateSessionEquivalents(
						historySeries,
						enriched.windows,
						enriched.providerId,
						nowMs,
					);
					if (sessionEquivalent) {
						enriched = { ...enriched, sessionEquivalent };
					}
				}
				return enriched;
			})
			.sort((a, b) => {
				const ai = orderIndex.get(a.providerId) ?? 999;
				const bi = orderIndex.get(b.providerId) ?? 999;
				if (ai !== bi) {
					return ai - bi;
				}
				return a.accountKey.localeCompare(b.accountKey);
			});

		return {
			providers,
			configs,
			refreshing:
				this.inFlightRefresh !== null || this.inFlightTargeted.size > 0,
			lastRefreshedAt: this.lastRefreshedAt,
			nextRefreshAt: this.nextRefreshAt,
		};
	}

	async refresh(
		providerIds?: QuotaProviderId[],
		options: { respectCooldown?: boolean } = {},
	): Promise<QuotaStatusPayload> {
		this.hydrateFromDb();
		if (!providerIds || providerIds.length === 0) {
			if (this.inFlightRefresh) {
				return this.inFlightRefresh;
			}
			let completed = false;
			let task: Promise<QuotaStatusPayload> | null = null;
			const clearInFlight = () => {
				completed = true;
				if (task !== null && this.inFlightRefresh === task) {
					this.inFlightRefresh = null;
				}
			};
			task = this.executeRefresh(undefined, options, clearInFlight);
			if (!completed) {
				this.inFlightRefresh = task;
			}
			try {
				return await task;
			} finally {
				clearInFlight();
			}
		}

		const normalized = Array.from(new Set(providerIds)).sort();
		const flightKey = `${normalized.join(",")}:${Boolean(options.respectCooldown)}`;
		const existing = this.inFlightTargeted.get(flightKey);
		if (existing) {
			return existing;
		}
		if (this.inFlightRefresh && !options.respectCooldown) {
			return this.inFlightRefresh;
		}

		let completed = false;
		let task: Promise<QuotaStatusPayload> | null = null;
		const clearInFlight = () => {
			completed = true;
			if (task !== null && this.inFlightTargeted.get(flightKey) === task) {
				this.inFlightTargeted.delete(flightKey);
			}
		};
		task = this.executeRefresh(normalized, options, clearInFlight);
		if (!completed) {
			this.inFlightTargeted.set(flightKey, task);
		}
		try {
			return await task;
		} finally {
			clearInFlight();
		}
	}

	private probeProviderSingleflight(
		id: QuotaProviderId,
		rawConfigs: Partial<Record<QuotaProviderId, QuotaProviderSettingEntry>>,
		nowMs: number,
	): Promise<QuotaProviderSnapshot> {
		const existing = this.inFlightProviderProbes.get(id);
		if (existing) {
			return existing;
		}

		let task: Promise<QuotaProviderSnapshot> | null = null;
		task = (async () => {
			let observedRetryAfterMs: number | null = null;
			const wrappedFetch: FetchFn = async (input, init) => {
				const response = await this.fetchFn(input, init);
				if (response.status === 429) {
					const parsed = parseRetryAfterMs(response.headers, nowMs);
					if (
						parsed !== null &&
						(observedRetryAfterMs === null || parsed > observedRetryAfterMs)
					) {
						observedRetryAfterMs = parsed;
					}
				}
				return response;
			};

			const snap = await this.registry.probe(id, {
				configs: rawConfigs,
				fetchFn: wrappedFetch,
				execFn: this.execFn,
				platformPaths: this.platformPaths,
				nowMs,
				skipLiveProbes: this.skipLiveProbes,
				includeDisabled: true,
			});

			if (snap.fetchStatus === "rate_limited") {
				const cooldown = observedRetryAfterMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS;
				this.retryAfterUntilMs.set(id, nowMs + cooldown);
			} else if (snap.fetchStatus === "ok") {
				this.retryAfterUntilMs.delete(id);
			}

			return snap;
		})().finally(() => {
			if (this.inFlightProviderProbes.get(id) === task) {
				this.inFlightProviderProbes.delete(id);
			}
		});

		this.inFlightProviderProbes.set(id, task);
		return task;
	}

	private async executeRefresh(
		providerIds?: QuotaProviderId[],
		options: { respectCooldown?: boolean } = {},
		onComplete?: () => void,
	): Promise<QuotaStatusPayload> {
		if (this.disposed) {
			return {
				providers: Array.from(this.snapshots.values()),
				configs: [],
				refreshing: false,
				lastRefreshedAt: this.lastRefreshedAt,
				nextRefreshAt: null,
			};
		}
		const nowMs = this.nowFn();
		const rawConfigs = this.readRawConfigs();
		const allAdapters = this.registry.list();
		const targetIds = providerIds?.length
			? providerIds.filter((id) => this.registry.get(id) !== undefined)
			: allAdapters
					.filter((adapter) => {
						const cfg = rawConfigs[adapter.id];
						return cfg?.enabled ?? adapter.defaultEnabled;
					})
					.map((a) => a.id);

		const probeTargets: QuotaProviderId[] = [];
		for (const id of targetIds) {
			if (options.respectCooldown) {
				const until = this.retryAfterUntilMs.get(id) ?? 0;
				if (until > nowMs) {
					continue;
				}
			}
			probeTargets.push(id);
		}

		if (probeTargets.length > 0) {
			const probedResults: QuotaProviderSnapshot[] = [];
			const concurrency = 4;
			let nextIdx = 0;
			const worker = async () => {
				while (nextIdx < probeTargets.length) {
					const idx = nextIdx++;
					const id = probeTargets[idx];
					if (!id || this.disposed) {
						continue;
					}
					const snap = await this.probeProviderSingleflight(
						id,
						rawConfigs,
						nowMs,
					);
					probedResults.push(this.mergeWithPriorSnapshot(snap));
				}
			};

			await Promise.all(
				Array.from({ length: Math.min(concurrency, probeTargets.length) }, () =>
					worker(),
				),
			);

			if (this.disposed) {
				return {
					providers: Array.from(this.snapshots.values()),
					configs: [],
					refreshing: false,
					lastRefreshedAt: this.lastRefreshedAt,
					nextRefreshAt: null,
				};
			}

			const db = this.getDb();
			const retentionDays = this.getSettings().quotaHistoryRetentionDays ?? 90;
			insertQuotaSnapshots(db, probedResults, retentionDays);

			for (const snap of probedResults) {
				if (snap.accountKey !== "default") {
					this.snapshots.delete(this.snapshotKey(snap.providerId, "default"));
				}
				this.snapshots.set(
					this.snapshotKey(snap.providerId, snap.accountKey),
					snap,
				);
			}
			this.lastRefreshedAt = nowMs;
		}

		if (this.disposed) {
			return {
				providers: Array.from(this.snapshots.values()),
				configs: [],
				refreshing: false,
				lastRefreshedAt: this.lastRefreshedAt,
				nextRefreshAt: null,
			};
		}

		onComplete?.();
		const payload = this.status();
		this.emitEvent({ event: "quota:updated", data: payload });
		return payload;
	}

	private mergeWithPriorSnapshot(
		incoming: QuotaProviderSnapshot,
	): QuotaProviderSnapshot {
		const key = this.snapshotKey(incoming.providerId, incoming.accountKey);
		const prev = this.snapshots.get(key);

		if (
			incoming.fetchStatus === "ok" &&
			incoming.credentialStatus === "valid"
		) {
			return {
				...incoming,
				lastValidAt: incoming.fetchedAt,
				stale: false,
			};
		}

		if (
			prev &&
			!isCredentialInvalidated(incoming.credentialStatus) &&
			isTransientFailure(incoming.fetchStatus) &&
			(prev.windows.length > 0 || prev.lastValidAt !== null)
		) {
			return {
				...incoming,
				planName: incoming.planName ?? prev.planName,
				accountLabel: incoming.accountLabel ?? prev.accountLabel,
				windows: prev.windows,
				extraUsage: incoming.extraUsage ?? prev.extraUsage,
				resetCreditsCount: incoming.resetCreditsCount ?? prev.resetCreditsCount,
				...(incoming.resetCredits !== undefined ||
				prev.resetCredits !== undefined
					? { resetCredits: incoming.resetCredits ?? prev.resetCredits }
					: {}),
				lastValidAt: prev.lastValidAt ?? prev.fetchedAt,
				stale: true,
			};
		}

		return {
			...incoming,
			windows: [],
			extraUsage: null,
			lastValidAt: null,
			stale: false,
		};
	}

	importCodexBarHistory() {
		const result = importCodexBar(
			this.getDb(),
			join(this.platformPaths.getHomeDir(), "Library", "Application Support"),
			this.nowFn(),
		);
		if (!this.hasEventListeners || this.hasEventListeners()) {
			this.emitEvent({ event: "quota:updated", data: this.status() });
		}
		return result;
	}

	codexBarImportStatus(): CodexBarImportStatus {
		return getCodexBarImportStatus(this.getDb());
	}

	clearCodexBarHistory(): CodexBarClearResult {
		const result = clearCodexBarHistory(this.getDb());
		if (!this.hasEventListeners || this.hasEventListeners()) {
			this.emitEvent({ event: "quota:updated", data: this.status() });
		}
		return result;
	}
	history(options: {
		providerId?: QuotaProviderId;
		accountKey?: string;
		windowId?: string;
		from?: number;
		until?: number;
	}): QuotaHistoryPayload {
		const db = this.getDb();
		const until = options.until ?? this.nowFn();
		const from = options.from ?? until - DEFAULT_HISTORY_RANGE_MS;
		let series = readQuotaHistory(db, {
			includeImports: true,
			providerId: options.providerId,
			accountKey: options.accountKey,
			windowId: options.windowId,
			from,
			until,
		});
		if (options.providerId === undefined) {
			const enabledIds = new Set(
				this.getPublicConfigs()
					.filter((cfg) => cfg.enabled)
					.map((cfg) => cfg.providerId),
			);
			series = series.filter((item) => enabledIds.has(item.providerId));
		}
		return { from, until, series };
	}

	valueAnalytics(
		options: {
			providerId?: QuotaProviderId;
			periodDays?: number;
			historyDays?: number;
		} = {},
	): QuotaValuePayload {
		this.hydrateFromDb();
		const db = this.getDb();
		const configs = this.getPublicConfigs();
		const snapshots = Array.from(this.snapshots.values());
		return computeQuotaValuePayload(db, snapshots, configs, {
			providerId: options.providerId,
			periodDays: options.periodDays,
			historyDays: options.historyDays,
			nowMs: this.nowFn(),
		});
	}

	valueCycles(
		options: {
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
		} = {},
	): QuotaValueCyclesPayload {
		this.hydrateFromDb();
		const db = this.getDb();
		const configs = this.getPublicConfigs();
		const snapshots = Array.from(this.snapshots.values());
		return queryQuotaValueCycles(db, snapshots, configs, {
			...options,
			nowMs: this.nowFn(),
		});
	}

	valueCycleSessions(options: {
		providerId: QuotaProviderId;
		poolKey?: string | null;
		startMs: number;
		endMs: number;
		model?: string | null;
	}): QuotaValueCycleSessionsPayload {
		const db = this.getDb();
		return queryQuotaCycleSessions(db, options);
	}
}
