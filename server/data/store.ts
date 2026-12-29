import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type {
	AppUpdateState,
	CustomModelPriceRule,
	HarnessInfo,
	HarnessName,
	LinkedSessionSummary,
	ModelPricingMeta,
	PricingCatalogSearchItem,
	PricingCatalogSummary,
	PricingFetchAttempt,
	PricingPayload,
	QuotaHistoryPayload,
	QuotaProviderConfig,
	QuotaProviderId,
	QuotaProviderSettingEntry,
	QuotaStatusPayload,
	SessionSummary,
	SourceResult,
	StatusPayload,
	StatusProgress,
	StoreStreamEvent,
	SyncState,
	TrayIconStyle,
	TrayMergedSource,
	TrayResetTimeStyle,
	TrayTextMode,
	UsageRecord,
	UsageTotals,
} from "@shared/types";
import {
	type AppSettings,
	DEFAULT_SETTINGS,
	HARNESS_NAMES,
	QUOTA_PROVIDER_IDS,
} from "@shared/types";
import { clampPageZoom, DEFAULT_PAGE_ZOOM } from "@shared/zoom";
import pkg from "../../package.json" with { type: "json" };
import {
	defaultPlatformPathService,
	type PlatformPathService,
} from "../../src/platform/paths";
import {
	applyPricingToRecords,
	buildModelPricingMeta,
	isValidHttpUrl,
	normalizeRuleKey,
	PricingCatalogManager,
	sanitizeCustomRule,
	searchCatalogEntries,
	summarizeActiveModelsPricing,
} from "../../src/pricing/engine";
import { defaultHarnessRegistry } from "../../src/providers/registry";
import type { ExecFn, FetchFn } from "../../src/quotas/types";
import type { SessionMeta } from "./catalog";
import {
	openStoreDatabase,
	readAllSourceStates,
	readCatalogMap,
	readHarnessRecords,
	readSessionMessages,
	readSessionTexts,
	readSessionTextsByKeys,
	readSettingRows,
	resolveDatabasePath,
	type StoreDatabase,
	searchSessionTextKeysBySubstring,
	searchSessionTextKeysFts,
	searchSessionTextsBySubstring,
	updateRecordPricingBatch,
	writeSetting,
} from "./database";
import { harnessPaths } from "./paths";
import { QuotaService } from "./quotas";
import {
	runStreamingSync,
	type StreamingSyncResult,
	type SyncBatchCommit,
} from "./sync-coordinator";
import {
	appendAll,
	emptyTotals,
	mergeTotals,
	projectName,
	recordMatches,
	roundTotals,
	sessionKey,
	summarizeRecords,
	summarizeSessionRecords,
	timestampBounds,
} from "./totals";

export interface SessionEntry {
	meta: SessionMeta;
	records: UsageRecord[];
}

export interface DesktopUpdateBridge {
	getState: () => AppUpdateState;
	checkForUpdate: () => Promise<AppUpdateState>;
	downloadUpdate: () => Promise<AppUpdateState>;
	applyUpdate: () => Promise<AppUpdateState>;
	onSettingsChange?: (settings: AppSettings) => void;
}

const DEFAULT_RELEASE_PAGE_URL =
	"https://github.com/alikia2x/coding-tokens/releases/latest";

export type { StoreStreamEvent };

export interface RefreshOptions {
	harnesses?: HarnessName[];
	force?: boolean;
}

const LIVE_RECENCY_WINDOW_MS = 30_000;

const TRAY_ICON_STYLE_SET = new Set<TrayIconStyle>([
	"brand_with_text",
	"meter",
	"meter_with_text",
]);
const TRAY_TEXT_MODE_SET = new Set<TrayTextMode>([
	"percent",
	"reset_time",
	"both",
	"pace",
	"icon_only",
]);
const TRAY_MERGED_SOURCE_SET = new Set<TrayMergedSource>([
	"current_selection",
	"auto",
	"lowest_remaining",
	"primary_provider",
]);
const TRAY_RESET_TIME_STYLE_SET = new Set<TrayResetTimeStyle>([
	"countdown",
	"clock",
]);
const QUOTA_PROVIDER_ID_SET = new Set<string>(QUOTA_PROVIDER_IDS);

function deriveLegacyTrayIconStyle(raw: Partial<AppSettings>): TrayIconStyle {
	if (
		raw.showTrayWindowTitle === false ||
		raw.trayDisplayMode === "icon_only"
	) {
		return "meter";
	}
	if (
		raw.trayDisplayMode === "lowest_remaining" ||
		raw.trayDisplayMode === "primary_provider"
	) {
		return "meter_with_text";
	}
	return DEFAULT_SETTINGS.trayIconStyle ?? "brand_with_text";
}

function deriveLegacyTrayMergedSource(
	raw: Partial<AppSettings>,
): TrayMergedSource {
	if (
		raw.trayDisplayMode === "lowest_remaining" ||
		raw.trayDisplayMode === "primary_provider"
	) {
		return raw.trayDisplayMode;
	}
	return DEFAULT_SETTINGS.trayMergedSource ?? "current_selection";
}

function sanitizeTrayProviderWindows(
	raw: unknown,
): Partial<Record<QuotaProviderId, string>> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return {};
	}
	const out: Partial<Record<QuotaProviderId, string>> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (!QUOTA_PROVIDER_ID_SET.has(key)) {
			continue;
		}
		if (typeof value !== "string") {
			continue;
		}
		const trimmed = value.trim();
		if (trimmed && trimmed.length <= 128) {
			out[key as QuotaProviderId] = trimmed;
		}
	}
	return out;
}

export function normalizeSettings(raw: Partial<AppSettings>): AppSettings {
	const { hideDockIcon: _legacyHideDockIcon, ...merged } = {
		...DEFAULT_SETTINGS,
		...raw,
	} as AppSettings & { hideDockIcon?: unknown };

	const launchAtLogin =
		typeof raw.launchAtLogin === "boolean"
			? raw.launchAtLogin
			: (DEFAULT_SETTINGS.launchAtLogin ?? false);

	const alwaysHideDockIcon =
		typeof raw.alwaysHideDockIcon === "boolean"
			? raw.alwaysHideDockIcon
			: (DEFAULT_SETTINGS.alwaysHideDockIcon ?? false);

	const pageZoom =
		typeof raw.pageZoom === "number" && Number.isFinite(raw.pageZoom)
			? clampPageZoom(raw.pageZoom)
			: DEFAULT_PAGE_ZOOM;

	const trayMergeIcons =
		typeof raw.trayMergeIcons === "boolean"
			? raw.trayMergeIcons
			: (DEFAULT_SETTINGS.trayMergeIcons ?? true);

	const trayIconStyle: TrayIconStyle =
		typeof raw.trayIconStyle === "string" &&
		TRAY_ICON_STYLE_SET.has(raw.trayIconStyle as TrayIconStyle)
			? (raw.trayIconStyle as TrayIconStyle)
			: raw.trayIconStyle === undefined
				? deriveLegacyTrayIconStyle(raw)
				: (DEFAULT_SETTINGS.trayIconStyle ?? "brand_with_text");

	const trayTextMode: TrayTextMode =
		typeof raw.trayTextMode === "string" &&
		TRAY_TEXT_MODE_SET.has(raw.trayTextMode as TrayTextMode)
			? (raw.trayTextMode as TrayTextMode)
			: (DEFAULT_SETTINGS.trayTextMode ?? "percent");

	const trayMergedSource: TrayMergedSource =
		typeof raw.trayMergedSource === "string" &&
		TRAY_MERGED_SOURCE_SET.has(raw.trayMergedSource as TrayMergedSource)
			? (raw.trayMergedSource as TrayMergedSource)
			: raw.trayMergedSource === undefined
				? deriveLegacyTrayMergedSource(raw)
				: (DEFAULT_SETTINGS.trayMergedSource ?? "current_selection");

	const trayShowUsed =
		typeof raw.trayShowUsed === "boolean"
			? raw.trayShowUsed
			: (DEFAULT_SETTINGS.trayShowUsed ?? false);

	const trayResetTimeStyle: TrayResetTimeStyle =
		typeof raw.trayResetTimeStyle === "string" &&
		TRAY_RESET_TIME_STYLE_SET.has(raw.trayResetTimeStyle as TrayResetTimeStyle)
			? (raw.trayResetTimeStyle as TrayResetTimeStyle)
			: (DEFAULT_SETTINGS.trayResetTimeStyle ?? "countdown");

	const trayShowWindowLabel =
		typeof raw.trayShowWindowLabel === "boolean"
			? raw.trayShowWindowLabel
			: (DEFAULT_SETTINGS.trayShowWindowLabel ?? true);

	const trayProviderWindows = sanitizeTrayProviderWindows(
		raw.trayProviderWindows,
	);

	const traySelectedProvider: QuotaProviderId | null =
		typeof raw.traySelectedProvider === "string" &&
		QUOTA_PROVIDER_ID_SET.has(raw.traySelectedProvider)
			? (raw.traySelectedProvider as QuotaProviderId)
			: null;

	const batchExportIncludeReasoning =
		typeof raw.batchExportIncludeReasoning === "boolean"
			? raw.batchExportIncludeReasoning
			: (DEFAULT_SETTINGS.batchExportIncludeReasoning ?? false);

	const batchExportIncludeAgentMessages =
		typeof raw.batchExportIncludeAgentMessages === "boolean"
			? raw.batchExportIncludeAgentMessages
			: (DEFAULT_SETTINGS.batchExportIncludeAgentMessages ?? false);

	const batchExportIncludeSubagents =
		typeof raw.batchExportIncludeSubagents === "boolean"
			? raw.batchExportIncludeSubagents
			: (DEFAULT_SETTINGS.batchExportIncludeSubagents ?? false);

	const singleExportIncludeReasoning =
		typeof raw.singleExportIncludeReasoning === "boolean"
			? raw.singleExportIncludeReasoning
			: (DEFAULT_SETTINGS.singleExportIncludeReasoning ?? false);

	const singleExportIncludeAgentMessages =
		typeof raw.singleExportIncludeAgentMessages === "boolean"
			? raw.singleExportIncludeAgentMessages
			: (DEFAULT_SETTINGS.singleExportIncludeAgentMessages ?? false);

	const singleExportIncludeSubagents =
		typeof raw.singleExportIncludeSubagents === "boolean"
			? raw.singleExportIncludeSubagents
			: (DEFAULT_SETTINGS.singleExportIncludeSubagents ?? false);

	const singleExportScopeSubagentsToRange =
		typeof raw.singleExportScopeSubagentsToRange === "boolean"
			? raw.singleExportScopeSubagentsToRange
			: (DEFAULT_SETTINGS.singleExportScopeSubagentsToRange ?? true);

	return {
		...merged,
		batchExportIncludeReasoning,
		batchExportIncludeAgentMessages,
		batchExportIncludeSubagents,
		singleExportIncludeReasoning,
		singleExportIncludeAgentMessages,
		singleExportIncludeSubagents,
		singleExportScopeSubagentsToRange,
		trayHiddenProviders: Array.isArray(raw.trayHiddenProviders)
			? [
					...new Set(
						raw.trayHiddenProviders.filter((id) =>
							QUOTA_PROVIDER_ID_SET.has(id),
						),
					),
				]
			: [],
		launchAtLogin,
		alwaysHideDockIcon,
		pageZoom,
		trayMergeIcons,
		trayIconStyle,
		trayTextMode,
		trayMergedSource,
		trayShowUsed,
		trayResetTimeStyle,
		trayShowWindowLabel,
		trayProviderWindows,
		traySelectedProvider,
	};
}

function groupRecordsBySession(
	records: readonly UsageRecord[],
): Map<string, UsageRecord[]> {
	const map = new Map<string, UsageRecord[]>();
	for (const record of records) {
		const key = sessionKey(record);
		const list = map.get(key) ?? [];
		list.push(record);
		map.set(key, list);
	}
	return map;
}

export class DataStore {
	private records: UsageRecord[] = [];
	private recordsDirty = false;
	private totalRecordCount = 0;
	private recordsBySession = new Map<string, UsageRecord[]>();
	private messagesBySession = new Map<string, number>();
	private textsBySession = new Map<string, string>();
	private textsLoaded = false;
	private catalog = new Map<string, SessionMeta>();
	private sources = new Map<HarnessName, SourceResult>();
	private fingerprints = new Map<HarnessName, string>();
	private liveSessions = new Map<string, number>();
	private paths: Record<string, string[]> | null = null;
	private warnings: string[] = [];
	private indexedAt: number | null = null;
	private durationMs: number | null = null;
	private error: string | null = null;
	private indexing = false;
	private ready = false;
	private hydrated = false;
	private started = false;
	private phase = "Starting";
	private syncState: SyncState = "idle";
	private progress: StatusProgress = {
		completed: 0,
		total: HARNESS_NAMES.length,
		unit: "harnesses",
	};
	private hydratePromise: Promise<void> | null = null;
	private refreshPromise: Promise<void> | null = null;
	private refreshQueued = false;
	private pendingRefreshOptions: RefreshOptions | null = null;
	private activeSyncAbort: AbortController | null = null;
	private generation = 0;
	private syncGeneration = 0;
	private eventListeners = new Set<(event: StoreStreamEvent) => void>();
	private lastStatusBroadcastAt = 0;
	private statusBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
	private db: StoreDatabase | null = null;
	private dbOpenedPath: string | null = null;
	private pricingRefreshInFlight: Promise<{
		payload: PricingPayload;
		attempt: PricingFetchAttempt;
	}> | null = null;
	private dbPath: string = resolveDatabasePath({});
	private desktopPlatform?: string;
	private useIndexWorker = false;
	private skipAutoPricingRefresh = false;
	private pickDirectory?: () => Promise<string | null>;
	private revealPath?: (targetPath: string) => void | Promise<void>;
	private openExternal?: (url: string) => void | Promise<void>;
	private updateController?: DesktopUpdateBridge;
	private updateState: AppUpdateState | null = null;
	private pricingManager = new PricingCatalogManager();
	private pricingLoaded = false;
	private pricingVersion = 0;
	private pricingSummaryCache: {
		version: number;
		indexedAt: number | null;
		recordCount: number;
		summary: PricingCatalogSummary;
	} | null = null;
	private stateEpoch = 0;
	private quotaService = new QuotaService({
		getDb: () => this.getDb(),
		getSettings: () => this.readSettings(),
		emitEvent: (event) => this.emitStreamEvent(event),
		hasEventListeners: () => this.eventListeners.size > 0,
	});

	private closeDb(): void {
		if (this.db) {
			try {
				this.db.close();
			} catch {}
			this.db = null;
			this.dbOpenedPath = null;
		}
	}

	private getDb(): StoreDatabase {
		if (this.db && this.dbOpenedPath === this.dbPath) {
			return this.db;
		}
		this.closeDb();
		const opened = openStoreDatabase(this.dbPath);
		this.db = opened;
		this.dbOpenedPath = this.dbPath;
		return opened;
	}

	close(): void {
		this.generation += 1;
		this.activeSyncAbort?.abort();
		this.activeSyncAbort = null;
		if (this.statusBroadcastTimer) {
			clearTimeout(this.statusBroadcastTimer);
			this.statusBroadcastTimer = null;
		}
		this.indexing = false;
		this.syncState = "idle";
		this.refreshPromise = null;
		this.hydratePromise = null;
		this.refreshQueued = false;
		this.pendingRefreshOptions = null;
		this.pricingRefreshInFlight = null;
		this.quotaService.dispose();
		this.closeDb();
	}

	configure(
		options: {
			dbPath?: string;
			desktopPlatform?: string;
			useIndexWorker?: boolean;
			skipAutoPricingRefresh?: boolean;
			skipAutoQuotaRefresh?: boolean;
			skipLiveProbes?: boolean;
			quotaFetchFn?: FetchFn;
			quotaExecFn?: ExecFn;
			quotaPlatformPaths?: PlatformPathService;
			pickDirectory?: () => Promise<string | null>;
			revealPath?: (targetPath: string) => void | Promise<void>;
			openExternal?: (url: string) => void | Promise<void>;
			updateController?: DesktopUpdateBridge;
		} = {},
	): void {
		if (options.dbPath && options.dbPath !== this.dbPath) {
			this.generation += 1;
			this.activeSyncAbort?.abort();
			this.activeSyncAbort = null;
			this.quotaService.resetCache();
			this.quotaService.revive();
			this.closeDb();
			this.dbPath = options.dbPath;
			this.indexing = false;
			this.refreshPromise = null;
			this.hydratePromise = null;
			this.refreshQueued = false;
			this.pendingRefreshOptions = null;
			this.pricingRefreshInFlight = null;
			this.ready = false;
			this.hydrated = false;
			this.started = false;
			this.error = null;
			this.phase = "Starting";
			this.syncState = "idle";
			this.indexedAt = null;
			this.durationMs = null;
			this.warnings = [];
			this.textsLoaded = false;
			this.pricingLoaded = false;
			this.pricingVersion = 0;
			this.pricingSummaryCache = null;
			this.pricingManager = new PricingCatalogManager();
			this.fingerprints.clear();
			this.sources.clear();
			this.catalog.clear();
			this.records = [];
			this.recordsDirty = false;
			this.totalRecordCount = 0;
			this.recordsBySession.clear();
			this.messagesBySession.clear();
			this.textsBySession.clear();
			this.liveSessions.clear();
			this.paths = null;
			this.stateEpoch += 1;
		}
		if (options.desktopPlatform !== undefined) {
			this.desktopPlatform = options.desktopPlatform;
		}
		if (options.useIndexWorker !== undefined) {
			this.useIndexWorker = options.useIndexWorker;
		}
		if (options.skipAutoPricingRefresh !== undefined) {
			this.skipAutoPricingRefresh = options.skipAutoPricingRefresh;
		}
		if (options.pickDirectory !== undefined) {
			this.pickDirectory = options.pickDirectory;
		}
		if (options.revealPath !== undefined) {
			this.revealPath = options.revealPath;
		}
		if (options.openExternal !== undefined) {
			this.openExternal = options.openExternal;
		}
		if (options.updateController !== undefined) {
			this.updateController = options.updateController;
			this.updateState = options.updateController.getState();
		}
		this.quotaService.configure({
			fetchFn: options.quotaFetchFn,
			execFn: options.quotaExecFn,
			platformPaths: options.quotaPlatformPaths,
			skipLiveProbes: options.skipLiveProbes,
			skipAutoQuotaRefresh: options.skipAutoQuotaRefresh,
		});
	}

	subscribeEvents(listener: (event: StoreStreamEvent) => void): () => void {
		this.eventListeners.add(listener);
		return () => {
			this.eventListeners.delete(listener);
		};
	}

	private emitStreamEvent(event: StoreStreamEvent): void {
		for (const listener of this.eventListeners) {
			try {
				listener(event);
			} catch {}
		}
	}

	private broadcastStatus(immediate = false): void {
		if (this.eventListeners.size === 0) return;
		const now = Date.now();
		if (immediate || now - this.lastStatusBroadcastAt >= 100) {
			if (this.statusBroadcastTimer) {
				clearTimeout(this.statusBroadcastTimer);
				this.statusBroadcastTimer = null;
			}
			this.lastStatusBroadcastAt = now;
			this.emitStreamEvent({ event: "sync:status", data: this.status() });
			return;
		}
		if (!this.statusBroadcastTimer) {
			const delay = Math.max(20, 100 - (now - this.lastStatusBroadcastAt));
			this.statusBroadcastTimer = setTimeout(() => {
				this.statusBroadcastTimer = null;
				this.lastStatusBroadcastAt = Date.now();
				if (this.eventListeners.size > 0) {
					this.emitStreamEvent({ event: "sync:status", data: this.status() });
				}
			}, delay);
		}
	}

	hasStarted(): boolean {
		return this.started;
	}

	canPickDirectory(): boolean {
		return Boolean(this.pickDirectory);
	}

	async chooseDirectory(): Promise<string | null> {
		if (!this.pickDirectory) return null;
		return this.pickDirectory();
	}

	async revealInFileManager(targetPath: string): Promise<void> {
		if (this.revealPath) {
			await this.revealPath(targetPath);
			return;
		}
		if (
			!targetPath ||
			targetPath.includes("\0") ||
			!path.isAbsolute(targetPath) ||
			!existsSync(targetPath)
		) {
			throw new Error("Target path must be an existing local file or folder");
		}
		if (process.platform === "darwin") {
			spawn("open", ["-R", targetPath], {
				detached: true,
				stdio: "ignore",
			}).unref();
			return;
		}
		if (process.platform === "win32") {
			spawn("explorer.exe", [`/select,${targetPath}`], {
				detached: true,
				stdio: "ignore",
			}).unref();
			return;
		}
		spawn("xdg-open", [targetPath], {
			detached: true,
			stdio: "ignore",
		}).unref();
	}

	databasePath(): string {
		return this.dbPath;
	}

	setUpdateState(next: AppUpdateState): void {
		const prevStage = this.updateState?.stage;
		this.updateState = { ...next };
		this.broadcastStatus(prevStage !== next.stage);
	}

	getUpdateState(): AppUpdateState {
		if (this.updateState) return { ...this.updateState };
		if (this.updateController) return this.updateController.getState();
		return {
			supported: false,
			channel: this.desktopPlatform ? "dev" : "web",
			currentVersion: pkg.version,
			latestVersion: null,
			stage: "disabled",
			message: null,
			error: null,
			progress: null,
			bytesDownloaded: null,
			totalBytes: null,
			checkedAt: null,
			releaseUrl: DEFAULT_RELEASE_PAGE_URL,
		};
	}

	hasUpdateController(): boolean {
		return Boolean(this.updateController);
	}

	async checkForUpdate(): Promise<AppUpdateState> {
		if (!this.updateController) return this.getUpdateState();
		const next = await this.updateController.checkForUpdate();
		this.setUpdateState(next);
		return next;
	}

	async downloadUpdate(): Promise<AppUpdateState> {
		if (!this.updateController) return this.getUpdateState();
		const next = await this.updateController.downloadUpdate();
		this.setUpdateState(next);
		return next;
	}

	async applyUpdate(): Promise<AppUpdateState> {
		if (!this.updateController) {
			throw new Error("Updates are only supported in the desktop app");
		}
		const next = await this.updateController.applyUpdate();
		this.setUpdateState(next);
		return next;
	}

	async openReleasePage(): Promise<{ ok: boolean; supported: boolean }> {
		const url = this.getUpdateState().releaseUrl;
		if (this.openExternal) {
			await this.openExternal(url);
			return { ok: true, supported: true };
		}
		return { ok: false, supported: false };
	}

	private ensurePricingLoaded(existingDb?: StoreDatabase): void {
		if (this.pricingLoaded) return;
		const db = existingDb ?? this.getDb();
		this.pricingManager.loadLocalState(db);
		this.pricingLoaded = true;
	}

	private readSettingsFromDb(db: StoreDatabase): AppSettings {
		try {
			const row = readSettingRows(db).app_settings;
			if (!row) return normalizeSettings(DEFAULT_SETTINGS);
			const parsed = JSON.parse(row) as Partial<AppSettings>;
			return normalizeSettings(parsed);
		} catch {
			return normalizeSettings(DEFAULT_SETTINGS);
		}
	}

	readSettings(): AppSettings {
		return this.readSettingsFromDb(this.getDb());
	}

	writeSettings(partial: Partial<AppSettings>): AppSettings {
		const db = this.getDb();
		const current = this.readSettingsFromDb(db);
		const merged: Partial<AppSettings> = { ...current, ...partial };
		if (
			(partial.trayDisplayMode !== undefined ||
				partial.showTrayWindowTitle !== undefined) &&
			partial.trayIconStyle === undefined
		) {
			delete merged.trayIconStyle;
		}
		if (
			partial.trayDisplayMode !== undefined &&
			partial.trayMergedSource === undefined
		) {
			delete merged.trayMergedSource;
		}
		const next = normalizeSettings(merged);
		writeSetting(db, "app_settings", JSON.stringify(next));
		this.updateController?.onSettingsChange?.(next);
		this.quotaService.onSettingsChange(next);
		this.emitStreamEvent({ event: "settings:updated", data: next });
		return next;
	}

	async ensureHydrated(): Promise<void> {
		if (this.hydrated && this.ready) return;
		if (this.hydratePromise) {
			await this.hydratePromise;
			return;
		}
		const myGen = this.generation;
		let task: Promise<void> | null = null;
		task = (async () => {
			const phase1Db = this.getDb();
			this.ensurePricingLoaded(phase1Db);
			const states = readAllSourceStates(phase1Db);
			if (states.size > 0) {
				const cachedCatalog = readCatalogMap(phase1Db);
				const cachedMessages = readSessionMessages(phase1Db);
				const catalogHarnesses = new Set<HarnessName>();
				for (const meta of cachedCatalog.values()) {
					catalogHarnesses.add(meta.harness);
				}
				const providers = defaultHarnessRegistry.getAll();
				const hydratedSources = new Map<HarnessName, SourceResult>();
				const hydratedFingerprints = new Map<HarnessName, string>();
				const hydratedRecords: UsageRecord[] = [];
				let latestIndexedAt: number | null = null;
				const recordHarnesses = new Set<HarnessName>();

				for (const provider of providers) {
					if (this.generation !== myGen) return;
					const harness = provider.metadata.id;
					const st = states.get(harness);
					if (!st) continue;
					const recs = readHarnessRecords(phase1Db, harness);
					if (recs.length > 0) recordHarnesses.add(harness);
					appendAll(hydratedRecords, recs);
					hydratedSources.set(harness, {
						harness,
						records: recs,
						warnings: parseWarnings(st.warnings),
						available: st.available === 1,
						messages: new Map(),
					});
					hydratedFingerprints.set(harness, st.fingerprint);
					if (latestIndexedAt === null || st.indexedAt > latestIndexedAt) {
						latestIndexedAt = st.indexedAt;
					}
				}

				if (this.generation !== myGen) return;

				const catalogCoversRecords = [...recordHarnesses].every((h) =>
					catalogHarnesses.has(h),
				);

				if (catalogCoversRecords) {
					applyPricingToRecords(hydratedRecords, {
						catalog: this.pricingManager.getCatalog(),
						rules: this.pricingManager.getSettings().customRules,
					});
					this.catalog = cachedCatalog;
					this.messagesBySession = cachedMessages;
					this.sources = hydratedSources;
					this.fingerprints = hydratedFingerprints;
					this.records = hydratedRecords;
					this.recordsDirty = false;
					this.totalRecordCount = hydratedRecords.length;
					this.recordsBySession = groupRecordsBySession(hydratedRecords);
					this.indexedAt = latestIndexedAt;
					this.warnings = [...hydratedSources.values()].flatMap(
						(source) => source.warnings,
					);
					this.pricingSummaryCache = null;
				}
			}
			if (this.generation === myGen) {
				this.hydrated = true;
				this.ready = true;
				if (!this.indexing) {
					this.phase = "Ready";
				}
				this.broadcastStatus(true);
			}
		})().finally(() => {
			if (this.generation === myGen) {
				this.hydratePromise = null;
			}
		});
		this.hydratePromise = task;
		await task;
	}

	start(): Promise<void> {
		this.started = true;
		this.quotaService.revive();
		this.quotaService.startScheduler();
		return this.runRefreshLoop();
	}

	get isReady(): boolean {
		return this.ready;
	}

	async ensureReady(): Promise<void> {
		if (this.ready) return;
		await this.start();
		if (!this.ready)
			throw new Error(this.error ?? "Usage data has not been indexed yet");
	}

	private getRecordsArray(): UsageRecord[] {
		if (!this.recordsDirty) return this.records;
		const rebuilt: UsageRecord[] = [];
		for (const recs of this.recordsBySession.values()) {
			appendAll(rebuilt, recs);
		}
		this.records = rebuilt;
		this.totalRecordCount = rebuilt.length;
		this.recordsDirty = false;
		return this.records;
	}

	private getPricingSummary(): PricingCatalogSummary {
		const recordCount = this.recordsDirty
			? this.totalRecordCount
			: this.records.length;
		if (
			this.pricingSummaryCache &&
			this.pricingSummaryCache.version === this.pricingVersion &&
			this.pricingSummaryCache.indexedAt === this.indexedAt &&
			this.pricingSummaryCache.recordCount === recordCount
		) {
			return this.pricingSummaryCache.summary;
		}
		const all = this.getRecordsArray();
		const summary = summarizeActiveModelsPricing(all, {
			catalog: this.pricingManager.getCatalog(),
			rules: this.pricingManager.getSettings().customRules,
		});
		this.pricingSummaryCache = {
			version: this.pricingVersion,
			indexedAt: this.indexedAt,
			recordCount: all.length,
			summary,
		};
		return summary;
	}

	status(): StatusPayload {
		const summary = this.getPricingSummary();
		const pricingStatus = this.pricingManager.buildStatus(summary);
		const customRuleCount = Object.keys(
			this.pricingManager.getSettings().customRules,
		).length;
		const recordCount = this.recordsDirty
			? this.totalRecordCount
			: this.records.length;
		return {
			ready: this.ready,
			indexing: this.indexing,
			syncState: this.syncState,
			canCancel: this.indexing && this.syncState !== "cancelling",
			generation: this.syncGeneration,
			phase: this.phase,
			progress: this.progress,
			indexedAt: this.indexedAt,
			durationMs: this.durationMs,
			error: this.error,
			appVersion: this.updateState?.currentVersion || pkg.version,
			...(this.desktopPlatform
				? { desktopPlatform: this.desktopPlatform }
				: {}),
			canPickDirectory: Boolean(this.pickDirectory),
			...(this.updateState || this.updateController || this.desktopPlatform
				? { update: this.getUpdateState() }
				: {}),
			totals: {
				sessions: this.recordsBySession.size,
				records: recordCount,
			},
			harnesses: this.harnessInfo(),
			warnings: this.warnings,
			pricingVersion: this.pricingVersion,
			pricing: {
				state: pricingStatus.state,
				fetchedAt: pricingStatus.fetchedAt,
				modelCount: pricingStatus.modelCount,
				lastError: pricingStatus.lastError,
				fetching: pricingStatus.fetching,
				unpricedModels: summary.unpricedModels,
				customRuleCount,
			},
		};
	}

	private harnessInfo(): HarnessInfo[] {
		const providers = defaultHarnessRegistry.getAll();
		const pathsMap = this.paths ?? {};
		const sessionCounts = new Map<string, number>();
		for (const key of this.recordsBySession.keys()) {
			const sep = key.indexOf(":");
			if (sep <= 0) continue;
			const harness = key.slice(0, sep);
			sessionCounts.set(harness, (sessionCounts.get(harness) ?? 0) + 1);
		}
		return providers.map((provider) => {
			const harness = provider.metadata.id;
			const source = this.sources.get(harness);
			return {
				harness,
				label: provider.metadata.displayName,
				color: provider.metadata.color,
				available: source?.available ?? false,
				records: source?.records.length ?? 0,
				sessions: sessionCounts.get(harness) ?? 0,
				paths:
					pathsMap[harness] ??
					provider.getWatchPaths(defaultPlatformPathService),
				warnings: source?.warnings ?? [],
			};
		});
	}

	private applyAndPersistInMemoryPricing(db: StoreDatabase): void {
		const all = this.getRecordsArray();
		const { changed } = applyPricingToRecords(all, {
			catalog: this.pricingManager.getCatalog(),
			rules: this.pricingManager.getSettings().customRules,
		});
		if (changed.length > 0) {
			updateRecordPricingBatch(
				db,
				changed.map((record) => ({
					harness: record.harness,
					sessionId: record.sessionId,
					messageId: record.messageId,
					model: record.model,
					costUsd: record.costUsd,
					costEstimated: record.costEstimated,
				})),
			);
		}
	}

	private applyBatchCommit(
		batch: SyncBatchCommit,
		syncGeneration: number,
	): void {
		const {
			harness,
			mode,
			completedSessions,
			totalSessions,
			sessionIds,
			removedSessionIds,
			records,
			messages,
			catalogEntries,
			warnings,
			available,
			harnessCompleted,
			fingerprint,
		} = batch;

		if (records.length > 0) {
			applyPricingToRecords(records, {
				catalog: this.pricingManager.getCatalog(),
				rules: this.pricingManager.getSettings().customRules,
			});
		}

		const updatedKeys: string[] = [];
		const removedKeys: string[] = [];

		if (mode === "full") {
			for (const [key, prev] of this.recordsBySession) {
				if (!key.startsWith(`${harness}:`)) continue;
				this.totalRecordCount -= prev.length;
				this.recordsBySession.delete(key);
				removedKeys.push(key);
			}
			for (const key of this.catalog.keys()) {
				if (key.startsWith(`${harness}:`)) this.catalog.delete(key);
			}
			for (const key of this.messagesBySession.keys()) {
				if (key.startsWith(`${harness}:`)) this.messagesBySession.delete(key);
			}
		} else {
			for (const sid of removedSessionIds) {
				const key = sessionKey({ harness, sessionId: sid });
				const prev = this.recordsBySession.get(key);
				if (prev) {
					this.totalRecordCount -= prev.length;
					this.recordsBySession.delete(key);
				}
				this.catalog.delete(key);
				this.messagesBySession.delete(key);
				removedKeys.push(key);
			}
			for (const sid of sessionIds) {
				const key = sessionKey({ harness, sessionId: sid });
				const prev = this.recordsBySession.get(key);
				if (prev) {
					this.totalRecordCount -= prev.length;
					this.recordsBySession.delete(key);
				}
			}
		}

		const groupedBatch = groupRecordsBySession(records);
		for (const [key, recs] of groupedBatch) {
			this.recordsBySession.set(key, recs);
			this.totalRecordCount += recs.length;
		}
		for (const [sid, count] of messages) {
			this.messagesBySession.set(
				sessionKey({ harness, sessionId: sid }),
				count,
			);
		}
		for (const [key, meta] of catalogEntries) {
			this.catalog.set(key, meta);
		}

		const harnessRecords: UsageRecord[] = [];
		for (const [key, recs] of this.recordsBySession) {
			if (key.startsWith(`${harness}:`)) {
				appendAll(harnessRecords, recs);
			}
		}
		const prevSource = this.sources.get(harness);
		this.sources.set(harness, {
			harness,
			records: harnessRecords,
			warnings:
				mode === "full"
					? warnings
					: [...(prevSource?.warnings ?? []), ...warnings],
			available: available || harnessRecords.length > 0,
			messages: new Map(),
		});
		if (harnessCompleted) {
			this.fingerprints.set(harness, fingerprint);
		}

		this.recordsDirty = true;
		this.textsLoaded = false;
		this.textsBySession.clear();
		this.pricingSummaryCache = null;
		this.indexedAt = Date.now();
		this.stateEpoch += 1;

		const sessions: SessionSummary[] = [];
		for (const sid of sessionIds) {
			const key = sessionKey({ harness, sessionId: sid });
			updatedKeys.push(key);
			const meta = this.catalog.get(key);
			if (!meta) continue;
			const recs = this.recordsBySession.get(key) ?? [];
			if (!recs.length) continue;
			sessions.push(this.summarize(meta, recs, { from: null, until: null }));
		}

		if (this.eventListeners.size > 0) {
			this.emitStreamEvent({
				event: "sync:batch",
				data: {
					generation: syncGeneration,
					harness,
					completedSessions,
					totalSessions,
					updatedKeys,
					removedKeys,
					sessions,
				},
			});
		}
	}

	private runRefreshLoop(): Promise<void> {
		if (this.refreshPromise) return this.refreshPromise;
		const myGen = this.generation;
		const loop = (async () => {
			do {
				this.refreshQueued = false;
				const opts = this.pendingRefreshOptions ?? undefined;
				this.pendingRefreshOptions = null;
				await this.executeRefresh(myGen, opts);
			} while (this.refreshQueued && this.generation === myGen);
		})().finally(() => {
			if (this.generation === myGen) {
				this.refreshPromise = null;
			}
		});
		this.refreshPromise = loop;
		return loop;
	}

	refresh(options?: RefreshOptions): Promise<void> {
		this.started = true;
		if (options) {
			this.pendingRefreshOptions = {
				...(this.pendingRefreshOptions ?? {}),
				...options,
				force: Boolean(options.force || this.pendingRefreshOptions?.force),
			};
		}
		if (this.indexing) {
			this.refreshQueued = true;
		}
		return this.runRefreshLoop();
	}

	cancelRefresh(): { cancelled: boolean; status: StatusPayload } {
		if (!this.indexing || !this.activeSyncAbort) {
			return { cancelled: false, status: this.status() };
		}
		this.refreshQueued = false;
		this.pendingRefreshOptions = null;
		this.syncState = "cancelling";
		this.phase = "Cancelling";
		this.activeSyncAbort.abort();
		this.broadcastStatus(true);
		return { cancelled: true, status: this.status() };
	}

	private async executeRefresh(
		myGen: number,
		options?: RefreshOptions,
	): Promise<void> {
		if (this.generation !== myGen) return;
		this.syncGeneration += 1;
		const activeSyncGen = this.syncGeneration;
		const abortController = new AbortController();
		this.activeSyncAbort = abortController;
		this.indexing = true;
		this.started = true;
		this.error = null;
		this.syncState = "discovering";
		this.phase = "Scanning local sources";
		const providers = defaultHarnessRegistry.getAll();
		this.progress = {
			completed: 0,
			total: providers.length,
			unit: "harnesses",
		};
		this.broadcastStatus(true);
		const startedAt = Date.now();
		const wasHydratedBefore = this.hydrated;

		try {
			// Phase 1: Fast cache-first hydration on cold start so UI never blocks.
			await this.ensureHydrated();
			if (this.generation !== myGen) return;

			// Phase 2: Parallel worker streaming sync.
			const syncDb = this.getDb();
			this.ensurePricingLoaded(syncDb);
			const settings = this.readSettingsFromDb(syncDb);
			const targetHarnesses = options?.harnesses?.length
				? new Set<HarnessName>(options.harnesses)
				: undefined;

			const syncResult: StreamingSyncResult = await runStreamingSync({
				db: syncDb,
				catalog: this.pricingManager.getCatalog(),
				rules: this.pricingManager.getSettings().customRules,
				useWorkers: this.useIndexWorker,
				concurrency: settings.syncConcurrency ?? "auto",
				force: options?.force ?? false,
				targetHarnesses,
				yieldBetweenSteps: true,
				signal: abortController.signal,
				onProgress: (event) => {
					if (this.generation !== myGen) return;
					if (this.syncState !== "cancelling") {
						this.syncState = event.syncState;
						this.phase = event.phase;
					}
					this.progress = {
						completed: event.completed,
						total: event.total,
						unit: event.unit,
						...(event.activeHarness
							? { activeHarness: event.activeHarness }
							: {}),
						...(event.activeWorkers !== undefined
							? { activeWorkers: event.activeWorkers }
							: {}),
					};
					this.broadcastStatus(false);
				},
				onBatch: (batch) => {
					if (this.generation !== myGen) return;
					this.applyBatchCommit(batch, activeSyncGen);
				},
			});

			if (this.generation !== myGen) return;

			if (syncResult.cancelled) {
				this.syncState = "idle";
				this.phase = "Ready";
				this.emitStreamEvent({
					event: "sync:cancelled",
					data: { generation: activeSyncGen },
				});
				return;
			}

			const rebuiltSet = new Set<HarnessName>(
				syncResult.catalogRebuiltHarnesses,
			);
			const states = readAllSourceStates(syncDb);
			const missingFromMemory = providers.some((p) => {
				const h = p.metadata.id;
				return states.has(h) && !this.sources.has(h);
			});

			if (rebuiltSet.size > 0 || missingFromMemory) {
				const nextCatalog = readCatalogMap(syncDb);
				const nextMessages = readSessionMessages(syncDb);
				for (const [key, meta] of nextCatalog) {
					if (rebuiltSet.has(meta.harness) || !this.sources.has(meta.harness)) {
						this.catalog.set(key, meta);
					}
				}
				for (const [key, count] of nextMessages) {
					const sep = key.indexOf(":");
					const h = (sep > 0 ? key.slice(0, sep) : "") as HarnessName;
					if (rebuiltSet.has(h) || !this.sources.has(h)) {
						this.messagesBySession.set(key, count);
					}
				}
				for (const provider of providers) {
					const harness = provider.metadata.id;
					if (!rebuiltSet.has(harness) && this.sources.has(harness)) continue;
					const st = states.get(harness);
					if (!st && !rebuiltSet.has(harness)) continue;
					const recs = readHarnessRecords(syncDb, harness);
					for (const [key, prev] of this.recordsBySession) {
						if (key.startsWith(`${harness}:`)) {
							this.totalRecordCount -= prev.length;
							this.recordsBySession.delete(key);
						}
					}
					const grouped = groupRecordsBySession(recs);
					for (const [key, list] of grouped) {
						this.recordsBySession.set(key, list);
						this.totalRecordCount += list.length;
					}
					this.sources.set(harness, {
						harness,
						records: recs,
						warnings: st ? parseWarnings(st.warnings) : [],
						available: st?.available === 1 || recs.length > 0,
						messages: new Map(),
					});
					this.recordsDirty = true;
				}
			}

			for (const [harness, fp] of Object.entries(syncResult.fingerprints)) {
				this.fingerprints.set(harness as HarnessName, fp);
			}

			this.pricingManager.loadLocalState(syncDb);
			this.pricingLoaded = true;
			if (syncResult.updatedHarnesses.length > 0) {
				this.applyAndPersistInMemoryPricing(syncDb);
			}

			this.paths = harnessPaths();
			const pricingError = this.pricingManager.getLastError();
			this.warnings = [
				...[...this.sources.values()].flatMap((source) => source.warnings),
				...syncResult.warnings,
				...(pricingError ? [pricingError] : []),
			];
			if (
				wasHydratedBefore ||
				syncResult.updatedHarnesses.length > 0 ||
				this.indexedAt === null
			) {
				this.indexedAt = Date.now();
			}
			this.stateEpoch += 1;
			this.durationMs = Date.now() - startedAt;
			this.pricingSummaryCache = null;
			this.ready = true;
			this.syncState = "idle";
			this.phase = "Ready";

			this.emitStreamEvent({
				event: "sync:done",
				data: {
					generation: activeSyncGen,
					durationMs: this.durationMs,
					indexedAt: this.indexedAt,
					updatedHarnesses: syncResult.updatedHarnesses,
					warnings: this.warnings,
				},
			});
		} catch (error) {
			if (this.generation !== myGen) return;
			const msg = error instanceof Error ? error.message : String(error);
			this.error = msg;
			this.syncState = "error";
			this.phase = "Failed";
			this.emitStreamEvent({
				event: "sync:error",
				data: { generation: activeSyncGen, error: msg },
			});
		} finally {
			if (this.activeSyncAbort === abortController) {
				this.activeSyncAbort = null;
			}
			if (this.generation === myGen) {
				this.indexing = false;
				if (abortController.signal.aborted) {
					this.syncState = "idle";
					this.phase = "Ready";
				}
				this.progress = {
					completed:
						this.progress.total > 0 ? this.progress.total : providers.length,
					total:
						this.progress.total > 0 ? this.progress.total : providers.length,
					unit: this.progress.unit ?? "harnesses",
				};
				this.broadcastStatus(true);
			}
		}

		if (this.generation !== myGen) return;

		// Phase 3: Non-blocking background models.dev refresh if cache is missing/stale.
		if (
			!this.error &&
			!this.skipAutoPricingRefresh &&
			this.pricingManager.getSettings().autoFetch &&
			this.pricingManager.needsAutoRefresh()
		) {
			void this.refreshPricingCatalog("auto");
		}
	}

	private repriceAllInMemoryAndDb(existingDb?: StoreDatabase): void {
		const db = existingDb ?? this.getDb();
		this.applyAndPersistInMemoryPricing(db);
		this.pricingVersion += 1;
		this.pricingSummaryCache = null;
		this.indexedAt = Date.now();
		this.stateEpoch += 1;
	}

	pricingPayload(): PricingPayload {
		this.ensurePricingLoaded();
		const summary = this.getPricingSummary();
		return {
			status: this.pricingManager.buildStatus(summary),
			settings: this.pricingManager.getSettings(),
		};
	}

	searchPricingCatalog(query: string, limit = 25): PricingCatalogSearchItem[] {
		this.ensurePricingLoaded();
		return searchCatalogEntries(this.pricingManager.getCatalog(), query, limit);
	}

	updatePricingSettings(partial: {
		autoFetch?: boolean;
		endpoint?: string;
		cacheTtlHours?: number;
	}): PricingPayload {
		const db = this.getDb();
		this.ensurePricingLoaded(db);
		const current = this.pricingManager.getSettings();
		if (partial.endpoint !== undefined && !isValidHttpUrl(partial.endpoint)) {
			throw new Error("Catalog URL must start with http:// or https://");
		}
		const next = {
			...current,
			...(partial.autoFetch !== undefined
				? { autoFetch: Boolean(partial.autoFetch) }
				: {}),
			...(partial.endpoint !== undefined
				? { endpoint: partial.endpoint.trim() }
				: {}),
			...(partial.cacheTtlHours !== undefined
				? { cacheTtlHours: Number(partial.cacheTtlHours) }
				: {}),
		};
		this.pricingManager.saveSettings(db, next);
		this.pricingVersion += 1;
		this.pricingSummaryCache = null;
		return {
			status: this.pricingManager.buildStatus(this.getPricingSummary()),
			settings: this.pricingManager.getSettings(),
		};
	}

	upsertCustomPriceRule(
		input: Omit<CustomModelPriceRule, "updatedAt">,
	): PricingPayload {
		const clean = sanitizeCustomRule(input.model, {
			...input,
			updatedAt: Date.now(),
		});
		if (!clean) {
			throw new Error("Invalid custom model pricing rule");
		}
		const db = this.getDb();
		this.ensurePricingLoaded(db);
		const current = this.pricingManager.getSettings();
		const nextRules = {
			...current.customRules,
			[normalizeRuleKey(clean.model)]: clean,
		};
		this.pricingManager.saveSettings(db, {
			...current,
			customRules: nextRules,
		});
		this.repriceAllInMemoryAndDb(db);
		return {
			status: this.pricingManager.buildStatus(this.getPricingSummary()),
			settings: this.pricingManager.getSettings(),
		};
	}

	importCustomPriceRules(
		rules: Record<string, unknown>,
		replace = false,
	): PricingPayload {
		const db = this.getDb();
		this.ensurePricingLoaded(db);
		const current = this.pricingManager.getSettings();
		const nextRules: Record<string, CustomModelPriceRule> = replace
			? {}
			: { ...current.customRules };
		for (const [key, rawRule] of Object.entries(rules)) {
			const clean = sanitizeCustomRule(key, rawRule);
			if (!clean) {
				throw new Error(`Invalid pricing rule for "${key}"`);
			}
			nextRules[normalizeRuleKey(clean.model)] = clean;
		}
		this.pricingManager.saveSettings(db, {
			...current,
			customRules: nextRules,
		});
		this.repriceAllInMemoryAndDb(db);
		return {
			status: this.pricingManager.buildStatus(this.getPricingSummary()),
			settings: this.pricingManager.getSettings(),
		};
	}

	deleteCustomPriceRule(modelKey: string): PricingPayload {
		const db = this.getDb();
		this.ensurePricingLoaded(db);
		const current = this.pricingManager.getSettings();
		const normalizedKey = normalizeRuleKey(modelKey);
		const nextRules = { ...current.customRules };
		delete nextRules[normalizedKey];
		this.pricingManager.saveSettings(db, {
			...current,
			customRules: nextRules,
		});
		this.repriceAllInMemoryAndDb(db);
		return {
			status: this.pricingManager.buildStatus(this.getPricingSummary()),
			settings: this.pricingManager.getSettings(),
		};
	}

	async refreshPricingCatalog(
		trigger: "auto" | "manual",
	): Promise<{ payload: PricingPayload; attempt: PricingFetchAttempt }> {
		if (this.pricingRefreshInFlight) {
			return this.pricingRefreshInFlight;
		}
		const myGen = this.generation;
		let task: Promise<{
			payload: PricingPayload;
			attempt: PricingFetchAttempt;
		}> | null = null;
		task = (async () => {
			this.ensurePricingLoaded();
			const canApply = () =>
				this.generation === myGen &&
				(trigger !== "auto" || this.pricingManager.getSettings().autoFetch);
			const { attempt, updated } = await this.pricingManager.refreshCatalog({
				trigger,
				shouldApply: canApply,
				persistHistory: (history) => {
					if (!canApply()) return;
					try {
						this.pricingManager.writeHistory(this.getDb(), history);
					} catch {}
				},
			});
			if (canApply()) {
				if (updated) {
					this.warnings = this.warnings.filter(
						(w) => !w.toLowerCase().includes("models.dev"),
					);
					this.repriceAllInMemoryAndDb();
				} else {
					this.pricingVersion += 1;
					this.pricingSummaryCache = null;
				}
			}
			return {
				attempt,
				payload: {
					status: this.pricingManager.buildStatus(this.getPricingSummary()),
					settings: this.pricingManager.getSettings(),
				},
			};
		})().finally(() => {
			if (this.pricingRefreshInFlight === task) {
				this.pricingRefreshInFlight = null;
			}
		});
		this.pricingRefreshInFlight = task;
		return task;
	}

	modelPricingMeta(
		model: string,
		records: readonly UsageRecord[],
	): ModelPricingMeta {
		return buildModelPricingMeta(model, records, {
			catalog: this.pricingManager.getCatalog(),
			rules: this.pricingManager.getSettings().customRules,
		});
	}

	allRecords(): readonly UsageRecord[] {
		return this.getRecordsArray();
	}

	allSessions(): ReadonlyMap<string, UsageRecord[]> {
		return this.recordsBySession;
	}

	catalogEntries(): ReadonlyMap<string, SessionMeta> {
		return this.catalog;
	}

	source(harness: HarnessName): SourceResult | undefined {
		return this.sources.get(harness);
	}

	sourcePaths(): Record<string, string[]> {
		if (!this.paths) {
			this.paths = harnessPaths();
		}
		const result = { ...this.paths };
		for (const provider of defaultHarnessRegistry.getAll()) {
			if (!result[provider.metadata.id]) {
				result[provider.metadata.id] = provider.getWatchPaths(
					defaultPlatformPathService,
				);
			}
		}
		return result;
	}

	warningList(): string[] {
		return this.warnings;
	}

	lastIndexedAt(): number | null {
		return this.indexedAt;
	}

	stateVersion(): number {
		return this.stateEpoch;
	}

	sessionEntry(key: string): SessionEntry | null {
		const meta = this.catalog.get(key);
		if (!meta) return null;
		return {
			meta,
			records: this.recordsBySession.get(key) ?? [],
		};
	}

	ensureSessionSource(entry: SessionEntry): SessionMeta {
		if (entry.meta.source) return entry.meta;
		const provider = defaultHarnessRegistry.get(entry.meta.harness);
		if (provider) {
			const resolvedFiles = provider.resolveSessionFiles?.(
				defaultPlatformPathService,
				entry.meta.sessionId,
			);
			const fallbackPath = resolvedFiles?.at(-1);
			if (fallbackPath) {
				const meta = {
					...entry.meta,
					source: { kind: "file" as const, path: fallbackPath },
					hasTranscript: true,
				};
				entry.meta = meta;
				this.catalog.set(entry.meta.key, meta);
				return meta;
			}
			const watchPaths = provider.getWatchPaths(defaultPlatformPathService);
			const firstWatchPath = watchPaths[0];
			if (firstWatchPath) {
				const meta = {
					...entry.meta,
					source: { kind: "file" as const, path: firstWatchPath },
					hasTranscript: true,
				};
				entry.meta = meta;
				this.catalog.set(entry.meta.key, meta);
				return meta;
			}
		}
		return entry.meta;
	}

	isSessionLive(key: string, lastActivityAt: number | null = null): boolean {
		const markedAt = this.liveSessions.get(key);
		if (markedAt !== undefined) {
			if (Date.now() - markedAt < LIVE_RECENCY_WINDOW_MS) return true;
			this.liveSessions.delete(key);
		}
		if (
			lastActivityAt !== null &&
			Date.now() - lastActivityAt < LIVE_RECENCY_WINDOW_MS
		) {
			return true;
		}
		return false;
	}

	setSessionLive(key: string, live: boolean): void {
		if (live) {
			this.liveSessions.set(key, Date.now());
		} else {
			this.liveSessions.delete(key);
		}
	}

	applyLiveSessionUpdate(
		key: string,
		update: {
			records?: UsageRecord[];
			messageCount?: number;
			isLive?: boolean;
		},
	): void {
		if (update.records) {
			const priced = [...update.records];
			if (priced.length > 0) {
				applyPricingToRecords(priced, {
					catalog: this.pricingManager.getCatalog(),
					rules: this.pricingManager.getSettings().customRules,
				});
			}
			const prev = this.recordsBySession.get(key);
			if (prev) this.totalRecordCount -= prev.length;
			this.recordsBySession.set(key, priced);
			this.totalRecordCount += priced.length;
			this.recordsDirty = true;
			this.pricingSummaryCache = null;
		}
		if (update.messageCount !== undefined) {
			this.messagesBySession.set(key, update.messageCount);
		}
		if (update.isLive !== undefined) {
			this.setSessionLive(key, update.isLive);
		}
		this.stateEpoch += 1;
	}

	summarize(
		meta: SessionMeta,
		records: UsageRecord[],
		_range: { from: number | null; until: number | null },
	): SessionSummary {
		const totals = summarizeSessionRecords(records);
		totals.messages = this.messagesBySession.get(meta.key) ?? 0;
		const bounds = timestampBounds(records);
		const lastActivityAt = bounds?.max ?? null;
		const recordedStart = bounds?.min ?? null;
		const startedAt =
			meta.startedAt === null || meta.startedAt === undefined
				? recordedStart
				: recordedStart === null
					? meta.startedAt
					: Math.min(meta.startedAt, recordedStart);
		const models = [...new Set(records.map((record) => record.model))];
		const isLive = this.isSessionLive(meta.key, lastActivityAt);
		return {
			key: meta.key,
			harness: meta.harness,
			sessionId: meta.sessionId,
			title: meta.title,
			cwd: meta.cwd,
			projectName: projectNameFor(meta.cwd),
			models,
			startedAt,
			lastActivityAt,
			durationMs:
				startedAt !== null && lastActivityAt !== null
					? Math.max(0, lastActivityAt - startedAt)
					: null,
			totals,
			isSubagent: meta.isSubagent,
			isReview: meta.isReview,
			hasTranscript: meta.hasTranscript,
			...(isLive ? { isLive: true } : {}),
			...(meta.parentSessionId
				? { parentSessionId: meta.parentSessionId }
				: {}),
			...(meta.subagentRole ? { subagentRole: meta.subagentRole } : {}),
			...(meta.subagentType ? { subagentType: meta.subagentType } : {}),
		};
	}

	private toLinkedSummary(meta: SessionMeta): LinkedSessionSummary {
		const records = this.recordsBySession.get(meta.key) ?? [];
		const summary = this.summarize(meta, records, { from: null, until: null });
		return {
			key: summary.key,
			harness: summary.harness,
			sessionId: summary.sessionId,
			title: summary.title,
			isSubagent: summary.isSubagent,
			isReview: summary.isReview,
			...(summary.subagentRole ? { subagentRole: summary.subagentRole } : {}),
			...(summary.subagentType ? { subagentType: summary.subagentType } : {}),
			startedAt: summary.startedAt,
			lastActivityAt: summary.lastActivityAt,
			totals: summary.totals,
			hasTranscript: summary.hasTranscript,
		};
	}

	sessionFamily(meta: SessionMeta): {
		parentSession: LinkedSessionSummary | null;
		childSessions: LinkedSessionSummary[];
	} {
		const parentKey = meta.parentSessionId
			? sessionKey({ harness: meta.harness, sessionId: meta.parentSessionId })
			: null;
		const parentMeta = parentKey ? this.catalog.get(parentKey) : undefined;
		const parentSession = parentMeta ? this.toLinkedSummary(parentMeta) : null;

		const childSessions: LinkedSessionSummary[] = [];
		for (const candidate of this.catalog.values()) {
			if (
				candidate.harness === meta.harness &&
				candidate.parentSessionId === meta.sessionId
			) {
				childSessions.push(this.toLinkedSummary(candidate));
			}
		}
		childSessions.sort(
			(a, b) =>
				(a.startedAt ?? a.lastActivityAt ?? 0) -
				(b.startedAt ?? b.lastActivityAt ?? 0),
		);
		return { parentSession, childSessions };
	}

	messagesFor(records: readonly UsageRecord[]): number {
		const keys = new Set(records.map((record) => sessionKey(record)));
		let total = 0;
		for (const key of keys) total += this.messagesBySession.get(key) ?? 0;
		return total;
	}

	sessionText(key: string): string | undefined {
		if (!this.textsLoaded) {
			this.textsBySession = readSessionTexts(this.getDb());
			this.textsLoaded = true;
		}
		return this.textsBySession.get(key);
	}

	searchTextKeysFts(ftsQuery: string, limit?: number): Set<string> | null {
		return searchSessionTextKeysFts(this.getDb(), ftsQuery, limit);
	}

	sessionTextsByKeys(keys: readonly string[]): Map<string, string> {
		if (this.textsLoaded) {
			const result = new Map<string, string>();
			for (const key of keys) {
				const text = this.textsBySession.get(key);
				if (text !== undefined) result.set(key, text);
			}
			return result;
		}
		return readSessionTextsByKeys(this.getDb(), keys);
	}

	searchTextKeysBySubstring(terms: readonly string[]): Set<string> {
		return searchSessionTextKeysBySubstring(this.getDb(), terms);
	}

	searchTextsBySubstring(terms: readonly string[]): Map<string, string> {
		return searchSessionTextsBySubstring(this.getDb(), terms);
	}

	sessionSummaries(range: {
		from: number | null;
		until: number | null;
	}): SessionSummary[] {
		const summaries: SessionSummary[] = [];
		for (const meta of this.catalog.values()) {
			const records = this.recordsBySession.get(meta.key) ?? [];
			const ranged = records.filter((record) => recordMatches(record, range));
			// A catalog entry only proves that a session exists. Without a usage
			// record it would show up with zero tokens, requests and cost, which is
			// noise in every report. Transcript-only sessions stay reachable from
			// the source metadata, but the usage views only list real usage.
			if (!ranged.length) continue;
			summaries.push(this.summarize(meta, ranged, range));
		}
		summaries.sort(
			(left, right) =>
				(right.lastActivityAt ?? right.startedAt ?? 0) -
				(left.lastActivityAt ?? left.startedAt ?? 0),
		);
		const childrenByParentKey = new Map<string, SessionSummary[]>();
		for (const summary of summaries) {
			if (!summary.parentSessionId) continue;
			const parentKey = sessionKey({
				harness: summary.harness,
				sessionId: summary.parentSessionId,
			});
			const list = childrenByParentKey.get(parentKey) ?? [];
			list.push(summary);
			childrenByParentKey.set(parentKey, list);
		}
		if (childrenByParentKey.size > 0) {
			for (const summary of summaries) {
				const direct = childrenByParentKey.get(summary.key);
				if (!direct || direct.length === 0) continue;
				const visited = new Set<string>([summary.key]);
				const stack = [...direct];
				const sub = emptyTotals();
				let count = 0;
				while (stack.length > 0) {
					const child = stack.pop();
					if (!child || visited.has(child.key)) continue;
					visited.add(child.key);
					if (child.isSubagent || child.isReview) {
						mergeTotals(sub, child.totals);
						count += 1;
					}
					const nested = childrenByParentKey.get(child.key);
					if (nested) {
						for (const grandChild of nested) {
							if (!visited.has(grandChild.key)) {
								stack.push(grandChild);
							}
						}
					}
				}
				if (count > 0) {
					const subagentTotals = roundTotals(sub);
					const combined = emptyTotals();
					mergeTotals(combined, summary.totals);
					mergeTotals(combined, subagentTotals);
					summary.subagentTotals = subagentTotals;
					summary.combinedTotals = roundTotals(combined);
					summary.subagentCount = count;
				}
			}
		}
		return summaries;
	}

	totalsFor(records: readonly UsageRecord[]): UsageTotals {
		return summarizeRecords(records);
	}

	quotasStatus(): QuotaStatusPayload {
		return this.quotaService.status();
	}

	refreshQuotas(providerIds?: QuotaProviderId[]): Promise<QuotaStatusPayload> {
		return this.quotaService.refresh(providerIds);
	}

	quotasConfigs() {
		return this.quotaService.listConfigs();
	}

	importCodexBarHistory() {
		return this.quotaService.importCodexBarHistory();
	}

	codexBarImportStatus() {
		return this.quotaService.codexBarImportStatus();
	}

	clearCodexBarHistory() {
		return this.quotaService.clearCodexBarHistory();
	}
	quotaHistory(
		options: {
			providerId?: QuotaProviderId;
			accountKey?: string;
			windowId?: string;
			from?: number;
			until?: number;
		} = {},
	): QuotaHistoryPayload {
		return this.quotaService.history(options);
	}

	quotaValue(
		options: {
			providerId?: QuotaProviderId;
			periodDays?: number;
			historyDays?: number;
		} = {},
	) {
		return this.quotaService.valueAnalytics(options);
	}

	quotaValueCycles(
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
	) {
		return this.quotaService.valueCycles(options);
	}

	quotaValueCycleSessions(options: {
		providerId: QuotaProviderId;
		poolKey?: string | null;
		startMs: number;
		endMs: number;
		model?: string | null;
	}) {
		return this.quotaService.valueCycleSessions(options);
	}

	updateQuotaConfig(
		providerId: QuotaProviderId,
		patch: QuotaProviderSettingEntry,
	): QuotaProviderConfig {
		return this.quotaService.updateConfig(providerId, patch);
	}

	emitDesktopNavigate(path: string): void {
		this.emitStreamEvent({ event: "desktop:navigate", data: { path } });
	}
}

export function projectNameFor(cwd: string | null): string {
	return projectName(cwd);
}

export const store = new DataStore();

function parseWarnings(value: string): string[] {
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed)
			? parsed.filter((item): item is string => typeof item === "string")
			: [];
	} catch {
		return [];
	}
}
