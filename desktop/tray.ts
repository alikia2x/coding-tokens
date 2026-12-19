import {
	type EffectiveTraySettings,
	formatMenuBarReadout,
	isUnlimitedUnit,
	resolveEffectiveTraySettings,
	resolveWindowRemainingPercent,
	selectAutomaticWindow,
	selectMenuBarWindow,
} from "@shared/quota-display";
import { getQuotaProviderShortLabel } from "@shared/quota-providers";
import {
	type AppLocale,
	type AppSettings,
	DEFAULT_SETTINGS,
	type QuotaExtraUsage,
	type QuotaProviderId,
	type QuotaProviderSnapshot,
	type QuotaStatusPayload,
	type QuotaWindow,
	type TrayResetTimeStyle,
} from "@shared/types";
import type { MenuItemConfig, TrayOptions } from "electrobun/main";
import {
	formatExtraUsageValueLocalized,
	formatResetLabelLocalized,
	formatWindowAmountLocalized,
	getQuotaSnapshotState,
	getQuotaStateMeta,
	localizeExtraUsageLabel,
	localizeQuotaWindowLabel,
	type TranslateFn,
} from "../app/components/quota-format";
import { createLocaleTranslator } from "../app/lib/locale-resources";
import {
	ensureTrayMeterIconPath,
	resolveProviderBrandIconPath,
} from "./tray-icon";

export { type EffectiveTraySettings, resolveEffectiveTraySettings };

const FORBIDDEN_TRAY_CHARS_RE = /[·;；|•]+/g;
const MERGED_TRAY_KEY = "__merged__";
const MAX_MULTI_TRAYS = 6;

export interface TrayBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface TrayClickContext {
	trayKey: string;
	providerId: QuotaProviderId | null;
	bounds: TrayBounds | null;
}

export interface DesktopTrayInstance {
	id: number;
	setTitle(title: string): void;
	setImage?(imagePath: string): void;
	setMenu(menu: MenuItemConfig[]): void;
	getBounds?(): TrayBounds;
	on(name: "tray-clicked", handler: (event: unknown) => void): void;
	remove(): void;
}

export type TrayAction =
	| { type: "toggle-window" }
	| { type: "open-quotas" }
	| { type: "open-tray-settings" }
	| { type: "refresh-quotas" }
	| { type: "refresh-provider"; providerId: QuotaProviderId }
	| { type: "quit" };

export interface TrayMenuDisplayOptions {
	showUsed?: boolean;
	resetTimeStyle?: TrayResetTimeStyle;
}

export interface NativeTrayReadout {
	key: string;
	title: string;
	imagePath: string;
}
export interface NativeStatusBar {
	sync(
		payload: QuotaStatusPayload | null,
		settings: AppSettings,
		visible: boolean,
		items: NativeTrayReadout[],
		choices: NativeTrayReadout[],
	): boolean;
	remove(): void;
}

export interface DesktopTrayControllerOptions {
	nativeStatusBar?: NativeStatusBar | null;
	createTray: (options: TrayOptions) => DesktopTrayInstance;
	platform?: NodeJS.Platform;
	viewsDir?: string;
	usePopover?: boolean;
	initialPayload?: QuotaStatusPayload | null;
	initialSettings?: AppSettings;
	initialWindowVisible?: boolean;
	iconCacheDir?: string;
	now?: () => number;
	onAction: (action: TrayAction) => void;
	onTrayClick?: (context: TrayClickContext) => void;
}

export interface DesktopTrayController {
	isAvailable: () => boolean;
	getTrayId: () => number;
	getTrayIds: () => number[];
	setWindowVisible: (visible: boolean) => void;
	update: (next: {
		payload?: QuotaStatusPayload | null;
		settings?: AppSettings;
		windowVisible?: boolean;
	}) => void;
	remove: () => void;
}

export function getOpenMainWindowLabel(locale?: string | null): string {
	return createLocaleTranslator(locale)("quotas.popover.openWindow");
}

export function sanitizeTrayText(value: string): string {
	return value
		.replace(FORBIDDEN_TRAY_CHARS_RE, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function resolveRemainingPercent(window: QuotaWindow): number | null {
	const remaining = resolveWindowRemainingPercent(window);
	return remaining === null ? null : Math.round(remaining);
}

function pickPrimaryWindow(
	snapshot: QuotaProviderSnapshot,
): QuotaWindow | null {
	const primaryMeasured = snapshot.windows.find(
		(w) => w.isPrimary && resolveRemainingPercent(w) !== null,
	);
	if (primaryMeasured) return primaryMeasured;
	const firstMeasured = snapshot.windows.find(
		(w) => resolveRemainingPercent(w) !== null,
	);
	return firstMeasured ?? snapshot.windows[0] ?? null;
}

function pickRankingWindow(
	snapshot: QuotaProviderSnapshot,
	nowMs: number = Date.now(),
	preference?: string | null,
): QuotaWindow | null {
	const trimmed = preference?.trim();
	if (trimmed && trimmed !== "auto") {
		return selectMenuBarWindow(snapshot, trimmed, nowMs);
	}

	return selectAutomaticWindow(snapshot, nowMs) ?? pickPrimaryWindow(snapshot);
}

function pickSecondaryWindow(
	snapshot: QuotaProviderSnapshot,
	primary: QuotaWindow | null,
): QuotaWindow | null {
	return (
		snapshot.windows.find(
			(w) =>
				w !== primary &&
				w.id !== primary?.id &&
				resolveRemainingPercent(w) !== null,
		) ?? null
	);
}

function getShortProviderLabel(snapshot: QuotaProviderSnapshot): string {
	return sanitizeTrayText(
		getQuotaProviderShortLabel(
			snapshot.providerId,
			snapshot.displayName || snapshot.providerId,
		),
	);
}

export interface TrayMeterTarget {
	providerId: QuotaProviderId;
	label: string;
	primaryRemaining: number;
	secondaryRemaining: number | null;
	stale: boolean;
}

interface MeterCandidate extends TrayMeterTarget {
	urgencyRemaining: number;
	snapshot: QuotaProviderSnapshot;
	index: number;
}

function extractMeterCandidates(
	payload: QuotaStatusPayload | null,
	settings?: Partial<AppSettings>,
	nowMs: number = Date.now(),
): MeterCandidate[] {
	if (!payload || payload.providers.length === 0) return [];

	const effective = resolveEffectiveTraySettings(settings);
	const disabled = new Set(
		payload.configs.filter((cfg) => !cfg.enabled).map((cfg) => cfg.providerId),
	);
	const byProvider = new Map<QuotaProviderId, MeterCandidate>();

	payload.providers.forEach((snapshot, index) => {
		if (disabled.has(snapshot.providerId)) return;
		if (
			snapshot.credentialStatus !== "valid" &&
			snapshot.credentialStatus !== "refresh_pending"
		) {
			return;
		}
		const primaryWindow = pickPrimaryWindow(snapshot);
		const primaryRemaining = primaryWindow
			? resolveRemainingPercent(primaryWindow)
			: null;
		if (primaryRemaining === null) return;

		const preference = effective.trayProviderWindows[snapshot.providerId];
		const rankingWindow = pickRankingWindow(snapshot, nowMs, preference);
		const urgencyRemaining =
			(rankingWindow ? resolveRemainingPercent(rankingWindow) : null) ??
			primaryRemaining;

		const meterWindow =
			preference && preference !== "auto" && rankingWindow
				? rankingWindow
				: primaryWindow;
		const secondaryWindow = pickSecondaryWindow(snapshot, meterWindow);
		const secondaryRemaining = secondaryWindow
			? resolveRemainingPercent(secondaryWindow)
			: null;

		const candidate: MeterCandidate = {
			providerId: snapshot.providerId,
			label: getShortProviderLabel(snapshot),
			primaryRemaining:
				meterWindow === primaryWindow ? primaryRemaining : urgencyRemaining,
			secondaryRemaining,
			urgencyRemaining,
			stale: snapshot.stale,
			snapshot,
			index,
		};
		const existing = byProvider.get(snapshot.providerId);
		if (
			!existing ||
			(existing.stale && !candidate.stale) ||
			(existing.stale === candidate.stale &&
				candidate.urgencyRemaining < existing.urgencyRemaining)
		) {
			byProvider.set(snapshot.providerId, candidate);
		}
	});

	return [...byProvider.values()];
}

function toMeterTarget(
	candidate: MeterCandidate | undefined,
): TrayMeterTarget | null {
	if (!candidate) return null;
	return {
		providerId: candidate.providerId,
		label: candidate.label,
		primaryRemaining: candidate.primaryRemaining,
		secondaryRemaining: candidate.secondaryRemaining,
		stale: candidate.stale,
	};
}

function selectTrayMeterCandidate(
	payload: QuotaStatusPayload | null,
	settings: Partial<AppSettings>,
	nowMs: number = Date.now(),
): MeterCandidate | null {
	const candidates = extractMeterCandidates(payload, settings, nowMs);
	if (candidates.length === 0) return null;

	const effective = resolveEffectiveTraySettings(settings);
	const sortFreshFirst = (a: MeterCandidate, b: MeterCandidate) =>
		Number(a.stale) - Number(b.stale) ||
		a.urgencyRemaining - b.urgencyRemaining ||
		a.index - b.index;
	const sortLowestFirst = (a: MeterCandidate, b: MeterCandidate) =>
		a.urgencyRemaining - b.urgencyRemaining ||
		Number(a.stale) - Number(b.stale) ||
		a.index - b.index;

	if (effective.trayMergedSource === "current_selection") {
		if (effective.traySelectedProvider) {
			const selected = candidates.find(
				(c) => c.providerId === effective.traySelectedProvider,
			);
			if (selected) return selected;
		}
		if (effective.trayPrimaryProvider) {
			const preferred = candidates.find(
				(c) => c.providerId === effective.trayPrimaryProvider,
			);
			if (preferred) return preferred;
		}
		return [...candidates].sort(sortFreshFirst)[0] ?? null;
	}

	if (effective.trayMergedSource === "primary_provider") {
		const target = effective.trayPrimaryProvider
			? candidates.find((c) => c.providerId === effective.trayPrimaryProvider)
			: [...candidates].sort(sortFreshFirst)[0];
		return target ?? null;
	}

	if (effective.trayMergedSource === "lowest_remaining") {
		return [...candidates].sort(sortLowestFirst)[0] ?? null;
	}

	if (effective.trayPrimaryProvider) {
		const preferred = candidates.find(
			(c) => c.providerId === effective.trayPrimaryProvider,
		);
		if (preferred) return preferred;
	}

	return [...candidates].sort(sortFreshFirst)[0] ?? null;
}

function selectMultiTrayCandidates(
	payload: QuotaStatusPayload | null,
	settings?: Partial<AppSettings>,
	nowMs: number = Date.now(),
): MeterCandidate[] {
	const candidates = extractMeterCandidates(payload, settings, nowMs);
	if (candidates.length === 0) return [];
	return [...candidates]
		.sort((left, right) => {
			const leftName = sanitizeTrayText(
				left.snapshot.displayName || left.providerId,
			);
			const rightName = sanitizeTrayText(
				right.snapshot.displayName || right.providerId,
			);
			return (
				leftName.localeCompare(rightName) ||
				left.providerId.localeCompare(right.providerId)
			);
		})
		.slice(0, MAX_MULTI_TRAYS);
}

export function selectTrayMeterTarget(
	payload: QuotaStatusPayload | null,
	settings: Partial<AppSettings>,
	nowMs: number = Date.now(),
): TrayMeterTarget | null {
	const candidate = selectTrayMeterCandidate(payload, settings, nowMs);
	return toMeterTarget(candidate ?? undefined);
}

function resolveMeterFillPercents(
	primaryRemaining: number,
	secondaryRemaining: number | null,
	showUsed: boolean,
): { primary: number; secondary: number | null } {
	if (!showUsed) {
		return {
			primary: primaryRemaining,
			secondary: secondaryRemaining,
		};
	}
	return {
		primary: Math.max(0, Math.min(100, 100 - primaryRemaining)),
		secondary:
			secondaryRemaining === null
				? null
				: Math.max(0, Math.min(100, 100 - secondaryRemaining)),
	};
}

export function buildTrayTitleForProvider(
	snapshot: QuotaProviderSnapshot | null,
	settings: Partial<AppSettings>,
	nowMs: number = Date.now(),
): string {
	const effective = resolveEffectiveTraySettings(settings);
	if (
		effective.trayIconStyle === "meter" ||
		effective.trayTextMode === "icon_only" ||
		!snapshot
	) {
		return "";
	}
	if (
		snapshot.credentialStatus !== "valid" &&
		snapshot.credentialStatus !== "refresh_pending"
	) {
		return "";
	}

	const readout = formatMenuBarReadout(snapshot, {
		windowPreference: effective.trayProviderWindows[snapshot.providerId],
		trayProviderWindows: effective.trayProviderWindows,
		trayTextMode: effective.trayTextMode,
		trayShowUsed: effective.trayShowUsed,
		trayResetTimeStyle: effective.trayResetTimeStyle,
		trayShowWindowLabel: effective.trayShowWindowLabel,
		nowMs,
	});
	if (
		!readout.window ||
		resolveWindowRemainingPercent(readout.window) === null
	) {
		return "";
	}

	return sanitizeTrayText(readout.text);
}

export function buildTrayTitle(
	payload: QuotaStatusPayload | null,
	settings: Partial<AppSettings>,
	nowMs: number = Date.now(),
): string {
	const effective = resolveEffectiveTraySettings(settings);
	if (
		effective.trayIconStyle === "meter" ||
		effective.trayTextMode === "icon_only"
	) {
		return "";
	}

	const candidate = selectTrayMeterCandidate(payload, settings, nowMs);
	if (!candidate) return "";
	return buildTrayTitleForProvider(candidate.snapshot, settings, nowMs);
}

function resolveAttentionStatus(
	snapshot: QuotaProviderSnapshot,
	t: TranslateFn,
): string | null {
	if (snapshot.fetchStatus === "rate_limited") {
		return t("quotas.state.rateLimited");
	}
	const state = getQuotaSnapshotState(snapshot);
	if (
		state === "discontinued" ||
		state === "expired" ||
		state === "refresh_pending" ||
		state === "rate_limited" ||
		state === "unavailable" ||
		state === "error"
	) {
		return t(getQuotaStateMeta(state).labelKey);
	}
	return null;
}

function describeStatusFallback(
	snapshot: QuotaProviderSnapshot,
	t: TranslateFn,
): string {
	const attention = resolveAttentionStatus(snapshot, t);
	if (attention) return attention;
	const state = getQuotaSnapshotState(snapshot);
	if (state === "missing") {
		return t("quotas.auth.none");
	}
	return t(getQuotaStateMeta(state).labelKey);
}

function resolveSubmenuStatusLabel(
	snapshot: QuotaProviderSnapshot,
	t: TranslateFn,
): string | null {
	if (snapshot.windows.length === 0) {
		return describeStatusFallback(snapshot, t);
	}
	return (
		resolveAttentionStatus(snapshot, t) ??
		(snapshot.stale ? t("quotas.state.stale") : null)
	);
}

function formatMenuPercent(
	remaining: number,
	t: TranslateFn,
	showUsed: boolean,
): string {
	return showUsed
		? t("quotas.percentUsed", {
				percent: Math.max(0, Math.min(100, 100 - remaining)),
			})
		: t("quotas.percentLeft", { percent: remaining });
}

function buildProviderSummaryLabel(
	snapshot: QuotaProviderSnapshot,
	t: TranslateFn,
	options: TrayMenuDisplayOptions = {},
): string {
	const name = sanitizeTrayText(snapshot.displayName || snapshot.providerId);
	const detail = snapshot.planName
		? sanitizeTrayText(snapshot.planName)
		: snapshot.accountLabel
			? sanitizeTrayText(snapshot.accountLabel)
			: "";
	const header = [name, detail].filter(Boolean).join(" ");

	const primary = pickPrimaryWindow(snapshot);
	const remaining = primary ? resolveRemainingPercent(primary) : null;
	if (remaining !== null) {
		const parts = [formatMenuPercent(remaining, t, options.showUsed === true)];
		if (snapshot.stale) parts.push(t("quotas.state.stale"));
		return [header, ...parts].join("  ");
	}
	if (primary && isUnlimitedUnit(primary.unit)) {
		const parts = [t("quotas.unlimited")];
		if (snapshot.stale) parts.push(t("quotas.state.stale"));
		return [header, ...parts].join("  ");
	}
	return [header, describeStatusFallback(snapshot, t)].join("  ");
}

function buildWindowLabel(
	window: QuotaWindow,
	nowMs: number,
	t: TranslateFn,
	options: TrayMenuDisplayOptions = {},
): string {
	const name = sanitizeTrayText(localizeQuotaWindowLabel(t, window));
	const remaining = resolveRemainingPercent(window);
	const unlimited = isUnlimitedUnit(window.unit);
	const quotaPart =
		remaining !== null
			? formatMenuPercent(remaining, t, options.showUsed === true)
			: unlimited
				? t("quotas.unlimited")
				: "";
	const amountPart = !unlimited
		? sanitizeTrayText(formatWindowAmountLocalized(t, window) ?? "")
		: "";
	const liveReset = formatResetLabelLocalized(
		t,
		window.resetsAt,
		nowMs,
		options.resetTimeStyle ?? "countdown",
	);
	const resetRaw =
		liveReset ??
		(window.resetDescription ? sanitizeTrayText(window.resetDescription) : "");
	const resetPart = resetRaw ? sanitizeTrayText(resetRaw) : "";

	return [name, quotaPart, amountPart, resetPart].filter(Boolean).join("  ");
}

function formatExtraUsageLine(extra: QuotaExtraUsage, t: TranslateFn): string {
	const label = sanitizeTrayText(localizeExtraUsageLabel(t, extra));
	const value = sanitizeTrayText(formatExtraUsageValueLocalized(t, extra));
	return `${label}  ${value || t("quotas.enabled")}`;
}

function buildProviderSubmenu(
	snapshot: QuotaProviderSnapshot,
	nowMs: number,
	t: TranslateFn,
	options: TrayMenuDisplayOptions = {},
): MenuItemConfig[] {
	const items: MenuItemConfig[] = [];
	const meta = [
		snapshot.planName ? sanitizeTrayText(snapshot.planName) : "",
		snapshot.accountLabel ? sanitizeTrayText(snapshot.accountLabel) : "",
	].filter(Boolean);
	if (meta.length > 0) {
		items.push({ type: "normal", label: meta.join("  "), enabled: false });
	}

	for (const window of snapshot.windows) {
		items.push({
			type: "normal",
			label: buildWindowLabel(window, nowMs, t, options),
			enabled: false,
		});
	}

	if (snapshot.extraUsage?.enabled) {
		items.push({
			type: "normal",
			label: formatExtraUsageLine(snapshot.extraUsage, t),
			enabled: false,
		});
	}

	const statusLine = resolveSubmenuStatusLabel(snapshot, t);
	if (statusLine) {
		items.push({ type: "normal", label: statusLine, enabled: false });
	}

	items.push(
		{ type: "divider" },
		{
			type: "normal",
			label: t("quotas.popover.refreshNow"),
			action: `refresh-provider:${snapshot.providerId}`,
		},
	);
	return items;
}

export function buildProviderTrayMenu(
	snapshot: QuotaProviderSnapshot,
	_windowVisible: boolean,
	nowMs: number = Date.now(),
	locale: AppLocale | string = "en",
	options: TrayMenuDisplayOptions & { refreshing?: boolean } = {},
): MenuItemConfig[] {
	const t = createLocaleTranslator(locale);
	const items: MenuItemConfig[] = [
		{
			type: "normal",
			label: buildProviderSummaryLabel(snapshot, t, options),
			enabled: false,
		},
	];

	if (snapshot.planName && snapshot.accountLabel) {
		const account = sanitizeTrayText(snapshot.accountLabel);
		if (account) {
			items.push({ type: "normal", label: account, enabled: false });
		}
	}

	for (const window of snapshot.windows) {
		items.push({
			type: "normal",
			label: buildWindowLabel(window, nowMs, t, options),
			enabled: false,
		});
	}

	if (snapshot.extraUsage?.enabled) {
		items.push({
			type: "normal",
			label: formatExtraUsageLine(snapshot.extraUsage, t),
			enabled: false,
		});
	}

	const statusLine = resolveSubmenuStatusLabel(snapshot, t);
	if (statusLine) {
		items.push({ type: "normal", label: statusLine, enabled: false });
	}

	items.push(
		{ type: "divider" },
		{
			type: "normal",
			label: options.refreshing
				? t("quotas.popover.refreshingQuotas")
				: t("quotas.popover.refreshNow"),
			enabled: !options.refreshing,
			action: `refresh-provider:${snapshot.providerId}`,
		},
		{
			type: "normal",
			label: t("quotas.popover.openQuotas"),
			action: "open-quotas",
		},
		{
			type: "normal",
			label: t("quotas.popover.menuBarSettings"),
			action: "open-tray-settings",
		},
		{ type: "divider" },
		{
			type: "normal",
			label: t("quotas.popover.openWindow"),
			action: "toggle-window",
		},
		{ type: "normal", label: t("quotas.popover.quitApp"), action: "quit" },
	);

	return items;
}

function getMenuProviderSortKey(snapshot: QuotaProviderSnapshot) {
	const group = snapshot.windows.length > 0 ? 0 : 1;
	const name = sanitizeTrayText(snapshot.displayName || snapshot.providerId);
	return {
		group,
		name,
		providerId: snapshot.providerId,
		accountKey: snapshot.accountKey,
	};
}

export function buildTrayMenu(
	payload: QuotaStatusPayload | null,
	_windowVisible: boolean,
	nowMs: number = Date.now(),
	locale: AppLocale | string = "en",
	options: TrayMenuDisplayOptions = {},
): MenuItemConfig[] {
	const t = createLocaleTranslator(locale);
	const items: MenuItemConfig[] = [
		{
			type: "normal",
			label: t("quotas.popover.openWindow"),
			action: "toggle-window",
		},
		{
			type: "normal",
			label: t("quotas.popover.openQuotas"),
			action: "open-quotas",
		},
		{ type: "divider" },
	];

	const configMap = new Map(
		(payload?.configs ?? []).map((cfg) => [cfg.providerId, cfg]),
	);
	const activeProviders = (payload?.providers ?? []).filter((snapshot) => {
		const cfg = configMap.get(snapshot.providerId);
		if (cfg && !cfg.enabled) return false;
		return (
			snapshot.windows.length > 0 ||
			snapshot.credentialStatus !== "missing" ||
			snapshot.fetchStatus !== "not_configured" ||
			cfg?.hasManualKey === true
		);
	});

	const sortedProviders = [...activeProviders].sort((left, right) => {
		const a = getMenuProviderSortKey(left);
		const b = getMenuProviderSortKey(right);
		if (a.group !== b.group) return a.group - b.group;
		return (
			a.name.localeCompare(b.name) ||
			a.providerId.localeCompare(b.providerId) ||
			a.accountKey.localeCompare(b.accountKey)
		);
	});

	if (sortedProviders.length === 0) {
		items.push({
			type: "normal",
			label: t("quotas.popover.empty"),
			enabled: false,
		});
	} else {
		for (const snapshot of sortedProviders) {
			items.push({
				type: "normal",
				label: buildProviderSummaryLabel(snapshot, t, options),
				submenu: buildProviderSubmenu(snapshot, nowMs, t, options),
			});
		}
	}

	items.push(
		{ type: "divider" },
		{
			type: "normal",
			label: payload?.refreshing
				? t("quotas.popover.refreshingQuotas")
				: t("quotas.popover.refreshQuotas"),
			enabled: !payload?.refreshing,
			action: "refresh-quotas",
		},
		{
			type: "normal",
			label: t("quotas.popover.menuBarSettings"),
			action: "open-tray-settings",
		},
		{ type: "normal", label: t("quotas.popover.quitApp"), action: "quit" },
	);
	return items;
}

export function parseTrayAction(rawAction: unknown): TrayAction | null {
	if (typeof rawAction !== "string") return null;
	const action = rawAction.trim();
	if (!action) return null;
	if (action === "toggle-window") return { type: "toggle-window" };
	if (action === "open-quotas") return { type: "open-quotas" };
	if (action === "open-tray-settings") return { type: "open-tray-settings" };
	if (action === "refresh-quotas") return { type: "refresh-quotas" };
	if (action === "quit") return { type: "quit" };
	if (action.startsWith("refresh-provider:")) {
		const providerId = action.slice("refresh-provider:".length).trim();
		if (providerId) {
			return {
				type: "refresh-provider",
				providerId: providerId as QuotaProviderId,
			};
		}
	}
	return null;
}

interface ManagedTrayEntry {
	instance: DesktopTrayInstance;
	lastImagePath: string;
}

interface DesiredTraySpec {
	key: string;
	title: string;
	imagePath: string;
	menu: MenuItemConfig[];
}

export function createDesktopTrayController(
	options: DesktopTrayControllerOptions,
): DesktopTrayController {
	const isMac = (options.platform ?? process.platform) === "darwin";
	const usePopover = options.usePopover === true;
	const now = options.now ?? (() => Date.now());
	const staticFallbackImage = isMac
		? "views://mainview/tray-iconTemplate.png"
		: "views://mainview/tray-icon.png";

	let rawPayload: QuotaStatusPayload | null = options.initialPayload ?? null;
	let currentPayload = rawPayload;
	let currentSettings: AppSettings = options.initialSettings ?? {
		...DEFAULT_SETTINGS,
	};
	let currentWindowVisible = options.initialWindowVisible ?? true;
	let removed = false;
	let unavailable = false;
	const trays = new Map<string, ManagedTrayEntry>();

	const resolveMeterIconPath = (
		primaryRemaining: number | null,
		secondaryRemaining: number | null,
		stale: boolean,
		showUsed: boolean,
	): string => {
		if (primaryRemaining === null) return staticFallbackImage;
		const fill = resolveMeterFillPercents(
			primaryRemaining,
			secondaryRemaining,
			showUsed,
		);
		try {
			return ensureTrayMeterIconPath({
				primaryRemaining: fill.primary,
				secondaryRemaining: fill.secondary,
				stale,
				template: isMac,
				cacheDir: options.iconCacheDir,
			});
		} catch {
			return staticFallbackImage;
		}
	};

	const resolveIconPathForCandidate = (
		candidate: MeterCandidate | null,
		effective: EffectiveTraySettings,
	): string => {
		if (!candidate) return staticFallbackImage;
		if (effective.trayIconStyle === "brand_with_text") {
			return (
				resolveProviderBrandIconPath(candidate.providerId, {
					template: isMac,
					viewsDir: options.viewsDir,
				}) ?? staticFallbackImage
			);
		}
		return resolveMeterIconPath(
			candidate.primaryRemaining,
			candidate.secondaryRemaining,
			candidate.stale,
			effective.trayShowUsed,
		);
	};

	const buildDesiredSpecs = (): DesiredTraySpec[] => {
		const effective = resolveEffectiveTraySettings(currentSettings);
		const nowMs = now();
		const displayOptions: TrayMenuDisplayOptions = {
			showUsed: effective.trayShowUsed,
			resetTimeStyle: effective.trayResetTimeStyle,
		};

		if (!effective.trayMergeIcons) {
			const multiCandidates = selectMultiTrayCandidates(
				currentPayload,
				currentSettings,
				nowMs,
			);
			if (multiCandidates.length > 0) {
				return multiCandidates.map((candidate) => ({
					key: candidate.providerId,
					title: buildTrayTitleForProvider(
						candidate.snapshot,
						currentSettings,
						nowMs,
					),
					imagePath: resolveIconPathForCandidate(candidate, effective),
					menu: usePopover
						? []
						: buildProviderTrayMenu(
								candidate.snapshot,
								currentWindowVisible,
								nowMs,
								effective.locale,
								{
									...displayOptions,
									refreshing: currentPayload?.refreshing === true,
								},
							),
				}));
			}
		}

		const target = selectTrayMeterCandidate(
			currentPayload,
			currentSettings,
			nowMs,
		);
		return [
			{
				key: MERGED_TRAY_KEY,
				title: buildTrayTitle(currentPayload, currentSettings, nowMs),
				imagePath: resolveIconPathForCandidate(target, effective),
				menu: usePopover
					? []
					: buildTrayMenu(
							currentPayload,
							currentWindowVisible,
							nowMs,
							effective.locale,
							displayOptions,
						),
			},
		];
	};

	const applyImageNonMac = (entry: ManagedTrayEntry, nextImagePath: string) => {
		if (nextImagePath === entry.lastImagePath) return;
		entry.lastImagePath = nextImagePath;
		try {
			entry.instance.setImage?.(nextImagePath);
		} catch {
			entry.lastImagePath = staticFallbackImage;
		}
	};

	const bindTrayEvents = (instance: DesktopTrayInstance, specKey: string) => {
		instance.on("tray-clicked", (event) => {
			const rawAction = (event as { data?: { action?: unknown } } | undefined)
				?.data?.action;
			const normalizedAction =
				typeof rawAction === "string" ? rawAction.trim() : "";
			if (!normalizedAction) {
				if (usePopover && options.onTrayClick) {
					let bounds: TrayBounds | null = null;
					try {
						bounds = instance.getBounds?.() ?? null;
					} catch {
						bounds = null;
					}
					options.onTrayClick({
						trayKey: specKey,
						providerId:
							specKey === MERGED_TRAY_KEY ? null : (specKey as QuotaProviderId),
						bounds,
					});
				}
				return;
			}
			const parsed = parseTrayAction(normalizedAction);
			if (parsed) options.onAction(parsed);
		});
	};

	const createTrayEntry = (spec: DesiredTraySpec): ManagedTrayEntry | null => {
		const instance = options.createTray({
			title: spec.title,
			image: spec.imagePath,
			template: isMac,
			width: 18,
			height: 18,
		});

		if (instance.id === 0) {
			return null;
		}

		if (!usePopover) {
			instance.setMenu(spec.menu);
		}
		bindTrayEvents(instance, spec.key);

		return {
			instance,
			lastImagePath: spec.imagePath,
		};
	};

	let native = options.nativeStatusBar;
	const sync = () => {
		if (removed || unavailable) return;
		const hidden = currentSettings.trayHiddenProviders;
		currentPayload =
			rawPayload && hidden?.length
				? {
						...rawPayload,
						providers: rawPayload.providers.filter(
							(s) => !hidden.includes(s.providerId),
						),
					}
				: rawPayload;
		if (native) {
			const effective = resolveEffectiveTraySettings(currentSettings);
			const nowMs = now();
			const readout = (
				candidate: MeterCandidate | null,
				key: string,
			): NativeTrayReadout => ({
				key,
				title: buildTrayTitleForProvider(
					candidate?.snapshot ?? null,
					currentSettings,
					nowMs,
				),
				imagePath: resolveIconPathForCandidate(candidate, effective).replace(
					"views://mainview/",
					`${options.viewsDir}/`,
				),
			});
			const choices: NativeTrayReadout[] = [];
			if (
				effective.trayMergeIcons &&
				effective.trayMergedSource === "current_selection"
			) {
				for (const c of extractMeterCandidates(
					currentPayload,
					currentSettings,
					nowMs,
				)) {
					choices.push(readout(c, c.providerId));
				}
				choices.push(
					readout(
						selectTrayMeterCandidate(
							currentPayload,
							{ ...currentSettings, traySelectedProvider: null },
							nowMs,
						),
						MERGED_TRAY_KEY,
					),
				);
			}
			const items = effective.trayMergeIcons
				? []
				: selectMultiTrayCandidates(currentPayload, currentSettings, nowMs).map(
						(c) => readout(c, c.providerId),
					);
			if (!items.length)
				items.push(
					readout(
						selectTrayMeterCandidate(currentPayload, currentSettings, nowMs),
						MERGED_TRAY_KEY,
					),
				);
			if (
				native.sync(
					currentPayload,
					currentSettings,
					currentWindowVisible,
					items,
					choices,
				)
			)
				return;
			native.remove();
			native = null;
		}
		const desiredSpecs = buildDesiredSpecs();
		const desiredKeys = new Set(desiredSpecs.map((spec) => spec.key));

		for (const [key, entry] of trays.entries()) {
			if (desiredKeys.has(key)) continue;
			trays.delete(key);
			if (entry.instance.id !== 0) {
				try {
					entry.instance.remove();
				} catch {}
			}
		}

		for (const spec of desiredSpecs) {
			const existing = trays.get(spec.key);
			if (existing) {
				if (spec.imagePath === existing.lastImagePath) {
					existing.instance.setTitle(spec.title);
					if (!usePopover) {
						existing.instance.setMenu(spec.menu);
					}
					continue;
				}

				if (isMac) {
					if (existing.instance.id !== 0) {
						try {
							existing.instance.remove();
						} catch {}
					}
					const recreated = createTrayEntry(spec);
					if (!recreated) {
						trays.delete(spec.key);
						if (trays.size === 0) {
							unavailable = true;
							return;
						}
						continue;
					}
					trays.set(spec.key, recreated);
					continue;
				}

				existing.instance.setTitle(spec.title);
				applyImageNonMac(existing, spec.imagePath);
				if (!usePopover) {
					existing.instance.setMenu(spec.menu);
				}
				continue;
			}

			const created = createTrayEntry(spec);
			if (!created) {
				if (trays.size === 0) {
					unavailable = true;
					return;
				}
				continue;
			}

			trays.set(spec.key, created);
		}
	};

	sync();

	const isAvailable = () =>
		!removed && !unavailable && (!!native || trays.size > 0);

	return {
		isAvailable,
		getTrayId: () => {
			if (!isAvailable()) return 0;
			const first = trays.values().next().value;
			return first ? first.instance.id : 0;
		},
		getTrayIds: () => {
			if (!isAvailable()) return [];
			return [...trays.values()].map((entry) => entry.instance.id);
		},
		setWindowVisible: (visible: boolean) => {
			currentWindowVisible = visible;
			sync();
		},
		update: (next) => {
			if (next.payload !== undefined) rawPayload = next.payload;
			if (next.settings !== undefined) currentSettings = next.settings;
			if (next.windowVisible !== undefined) {
				currentWindowVisible = next.windowVisible;
			}
			sync();
		},
		remove: () => {
			if (removed) return;
			removed = true;
			native?.remove();
			for (const entry of trays.values()) {
				if (entry.instance.id !== 0) {
					try {
						entry.instance.remove();
					} catch {}
				}
			}
			trays.clear();
		},
	};
}
