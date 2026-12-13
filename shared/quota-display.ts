import { normalizeAppLocale } from "./locale";
import {
	type AppLocale,
	type AppSettings,
	DEFAULT_SETTINGS,
	type QuotaDailyTarget,
	type QuotaPaceDetail,
	type QuotaPaceStage,
	type QuotaProviderId,
	type QuotaProviderSnapshot,
	type QuotaWindow,
	type TrayIconStyle,
	type TrayMergedSource,
	type TrayResetTimeStyle,
	type TrayTextMode,
} from "./types";

export const PROVIDER_ACCENT_COLORS: Record<QuotaProviderId, string> = {
	codex: "#49A3B0",
	claude: "#CC7C5E",
	antigravity: "#60BA7E",
	commandcode: "#8C4EDD",
	gemini: "#AB87EA",
	cursor: "#F54E00",
	copilot: "#A855F7",
	"opencode-go": "#3B82F6",
	kimi: "#FE603C",
	minimax: "#FE603C",
	zai: "#E85A6A",
	windsurf: "#34E8BB",
	openrouter: "#6467F2",
	factory: "#FF6B35",
	amp: "#F34E3F",
	alibaba: "#FF6A00",
	qwencloud: "#615CED",
	grok: "#10A37F",
	kiro: "#9046FF",
	devin: "#317CFF",
	zed: "#084EFF",
	augment: "#1AA049",
	jetbrains: "#FF3399",
	warp: "#938BB4",
	"ollama-cloud": "#888888",
	kilo: "#F59E0B",
	mimo: "#FF6900",
	zenmux: "#6366F1",
	volcengine: "#3B82F6",
};

export const NAMED_WINDOW_SHORT_LABELS: Record<string, string> = {
	"antigravity-quota-summary-gemini-5h": "5h",
	"antigravity-quota-summary-gemini-weekly": "G W",
	"antigravity-quota-summary-3p-5h": "C/G 5h",
	"antigravity-quota-summary-3p-weekly": "C/G W",
};

const ANTIGRAVITY_SUMMARY_PREFIX = "antigravity-quota-summary-";
const MONTHLY_SENTINEL_MINUTES = 30 * 24 * 60;
const DAY_MS = 86_400_000;

const LEGACY_ANTIGRAVITY_TO_SUMMARY: Record<string, string> = {
	gemini_5h: "antigravity-quota-summary-gemini-5h",
	gemini_weekly: "antigravity-quota-summary-gemini-weekly",
	"3p_5h": "antigravity-quota-summary-3p-5h",
	"3p_weekly": "antigravity-quota-summary-3p-weekly",
};

const SUMMARY_TO_LEGACY_ANTIGRAVITY: Record<string, string> = {
	"antigravity-quota-summary-gemini-5h": "gemini_5h",
	"antigravity-quota-summary-gemini-weekly": "gemini_weekly",
	"antigravity-quota-summary-3p-5h": "3p_5h",
	"antigravity-quota-summary-3p-weekly": "3p_weekly",
};

export function canonicalizeAntigravityWindowId(windowId: string): string {
	return LEGACY_ANTIGRAVITY_TO_SUMMARY[windowId] ?? windowId;
}

export function isUnlimitedUnit(unit: string | null | undefined): boolean {
	return typeof unit === "string" && unit.trim().toLowerCase() === "unlimited";
}

export interface EffectiveTraySettings {
	trayMergeIcons: boolean;
	trayIconStyle: TrayIconStyle;
	trayTextMode: TrayTextMode;
	trayMergedSource: TrayMergedSource;
	trayShowUsed: boolean;
	trayResetTimeStyle: TrayResetTimeStyle;
	trayShowWindowLabel: boolean;
	trayPrimaryProvider: QuotaProviderId | null;
	traySelectedProvider: QuotaProviderId | null;
	trayProviderWindows: Partial<Record<QuotaProviderId, string>>;
	locale: AppLocale;
}

export function resolveEffectiveTrayIconStyle(
	settings?: Partial<AppSettings> | null,
): TrayIconStyle {
	const s = settings ?? DEFAULT_SETTINGS;
	if (
		s.trayIconStyle === "brand_with_text" ||
		s.trayIconStyle === "meter" ||
		s.trayIconStyle === "meter_with_text"
	) {
		return s.trayIconStyle;
	}
	if (s.showTrayWindowTitle === false || s.trayDisplayMode === "icon_only") {
		return "meter";
	}
	if (
		s.trayDisplayMode === "lowest_remaining" ||
		s.trayDisplayMode === "primary_provider"
	) {
		return "meter_with_text";
	}
	return "brand_with_text";
}

export function resolveEffectiveTrayMergedSource(
	settings?: Partial<AppSettings> | null,
): TrayMergedSource {
	const s = settings ?? DEFAULT_SETTINGS;
	if (
		s.trayMergedSource === "current_selection" ||
		s.trayMergedSource === "auto" ||
		s.trayMergedSource === "lowest_remaining" ||
		s.trayMergedSource === "primary_provider"
	) {
		return s.trayMergedSource;
	}
	if (
		s.trayDisplayMode === "lowest_remaining" ||
		s.trayDisplayMode === "primary_provider"
	) {
		return s.trayDisplayMode;
	}
	return "current_selection";
}

export function resolveEffectiveTraySettings(
	settings?: Partial<AppSettings> | null,
): EffectiveTraySettings {
	const s = settings ?? DEFAULT_SETTINGS;
	const trayTextMode: TrayTextMode =
		s.trayTextMode === "percent" ||
		s.trayTextMode === "reset_time" ||
		s.trayTextMode === "both" ||
		s.trayTextMode === "pace" ||
		s.trayTextMode === "icon_only"
			? s.trayTextMode
			: "percent";
	const trayResetTimeStyle: TrayResetTimeStyle =
		s.trayResetTimeStyle === "countdown" || s.trayResetTimeStyle === "clock"
			? s.trayResetTimeStyle
			: "countdown";

	return {
		trayMergeIcons:
			typeof s.trayMergeIcons === "boolean" ? s.trayMergeIcons : true,
		trayIconStyle: resolveEffectiveTrayIconStyle(s),
		trayTextMode,
		trayMergedSource: resolveEffectiveTrayMergedSource(s),
		trayShowUsed: typeof s.trayShowUsed === "boolean" ? s.trayShowUsed : false,
		trayResetTimeStyle,
		trayShowWindowLabel:
			typeof s.trayShowWindowLabel === "boolean" ? s.trayShowWindowLabel : true,
		trayPrimaryProvider: s.trayPrimaryProvider ?? null,
		traySelectedProvider: s.traySelectedProvider ?? null,
		trayProviderWindows: s.trayProviderWindows ?? {},
		locale: normalizeAppLocale(s.locale),
	};
}

function clampPercentValue(value: number): number {
	return Math.max(0, Math.min(100, value));
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

export function resolveWindowUsedPercent(window: QuotaWindow): number | null {
	if (isFiniteNumber(window.usedPercent)) {
		return clampPercentValue(window.usedPercent);
	}
	if (isFiniteNumber(window.remainingPercent)) {
		return clampPercentValue(100 - window.remainingPercent);
	}
	if (
		isFiniteNumber(window.usedAmount) &&
		isFiniteNumber(window.limitAmount) &&
		window.limitAmount > 0
	) {
		return clampPercentValue((window.usedAmount / window.limitAmount) * 100);
	}
	return null;
}

export function resolveWindowRemainingPercent(
	window: QuotaWindow,
): number | null {
	if (isFiniteNumber(window.remainingPercent)) {
		return clampPercentValue(window.remainingPercent);
	}
	if (isFiniteNumber(window.usedPercent)) {
		return clampPercentValue(100 - window.usedPercent);
	}
	if (
		isFiniteNumber(window.usedAmount) &&
		isFiniteNumber(window.limitAmount) &&
		window.limitAmount > 0
	) {
		return clampPercentValue(
			100 - (window.usedAmount / window.limitAmount) * 100,
		);
	}
	return null;
}

export function formatCompactCountdown(
	resetsAt: number | null,
	nowMs: number = Date.now(),
): string | null {
	if (!isFiniteNumber(resetsAt)) {
		return null;
	}
	const seconds = (resetsAt - nowMs) / 1000;
	if (!Number.isFinite(seconds) || seconds < 1) {
		return null;
	}
	const totalMinutes = Math.max(1, Math.ceil(seconds / 60));
	const days = Math.floor(totalMinutes / (24 * 60));
	const hours = Math.floor(totalMinutes / 60) % 24;
	const minutes = totalMinutes % 60;

	if (days > 0) {
		if (hours > 0) {
			return `${days}d ${hours}h`;
		}
		if (minutes > 0) {
			return `${days}d ${minutes}m`;
		}
		return `${days}d`;
	}
	if (hours > 0) {
		if (minutes > 0) {
			return `${hours}h ${minutes}m`;
		}
		return `${hours}h`;
	}
	return `${totalMinutes}m`;
}

function inferredMonthlyWindowMinutes(resetsAtMs: number): number | null {
	const end = new Date(resetsAtMs);
	if (!Number.isFinite(end.getTime())) {
		return null;
	}
	const year = end.getUTCFullYear();
	const month = end.getUTCMonth();
	const day = end.getUTCDate();
	const targetYear = month === 0 ? year - 1 : year;
	const targetMonth = month === 0 ? 11 : month - 1;
	const lastDayOfTargetMonth = new Date(
		Date.UTC(targetYear, targetMonth + 1, 0),
	).getUTCDate();
	const clampedDay = Math.min(day, lastDayOfTargetMonth);
	const startMs = Date.UTC(
		targetYear,
		targetMonth,
		clampedDay,
		end.getUTCHours(),
		end.getUTCMinutes(),
		end.getUTCSeconds(),
		end.getUTCMilliseconds(),
	);
	const minutes = Math.round((resetsAtMs - startMs) / 60_000);
	return Number.isFinite(minutes) && minutes > 0 ? minutes : null;
}

function resolvePaceWindowMinutes(
	window: QuotaWindow,
	providerId?: QuotaProviderId | null,
): number | null {
	if (!isFiniteNumber(window.windowMinutes) || window.windowMinutes <= 0) {
		return null;
	}
	const shouldInferCalendarMonth =
		window.windowMinutes === MONTHLY_SENTINEL_MINUTES &&
		(providerId === "commandcode" ||
			window.id === "monthly" ||
			window.id === "monthly_credits");
	if (shouldInferCalendarMonth && isFiniteNumber(window.resetsAt)) {
		const inferred = inferredMonthlyWindowMinutes(window.resetsAt);
		if (inferred !== null) {
			return inferred;
		}
	}
	return window.windowMinutes;
}

function classifyPaceStage(deltaPercent: number): QuotaPaceStage {
	const absDelta = Math.abs(deltaPercent);
	if (absDelta <= 2) {
		return "on_track";
	}
	if (absDelta <= 6) {
		return deltaPercent >= 0 ? "slightly_ahead" : "slightly_behind";
	}
	if (absDelta <= 12) {
		return deltaPercent >= 0 ? "ahead" : "behind";
	}
	return deltaPercent >= 0 ? "far_ahead" : "far_behind";
}

export function computeWindowPace(
	window: QuotaWindow,
	providerId?: QuotaProviderId | null,
	nowMs: number = Date.now(),
): QuotaPaceDetail | null {
	if (!isFiniteNumber(window.resetsAt)) {
		return null;
	}
	const minutes = resolvePaceWindowMinutes(window, providerId);
	if (minutes === null || minutes <= 0) {
		return null;
	}
	const actualUsedPercent = resolveWindowUsedPercent(window);
	if (actualUsedPercent === null) {
		return null;
	}

	const durationSeconds = minutes * 60;
	const timeUntilReset = (window.resetsAt - nowMs) / 1000;
	if (
		!Number.isFinite(timeUntilReset) ||
		timeUntilReset <= 0 ||
		timeUntilReset > durationSeconds
	) {
		return null;
	}

	const elapsed = Math.max(
		0,
		Math.min(durationSeconds, durationSeconds - timeUntilReset),
	);
	if (elapsed === 0 && actualUsedPercent > 0) {
		return null;
	}

	const expectedUsedPercent = clampPercentValue(
		(elapsed / durationSeconds) * 100,
	);
	const remainingPercent = clampPercentValue(100 - actualUsedPercent);
	const deltaPercent = actualUsedPercent - expectedUsedPercent;
	const stage = classifyPaceStage(deltaPercent);

	const projectedRemainingUsage =
		elapsed > 0 ? (actualUsedPercent * timeUntilReset) / elapsed : 0;
	let speedMultiplierToReset: number | null = null;
	if (remainingPercent > 0 && projectedRemainingUsage > 0) {
		const candidateMultiplier = remainingPercent / projectedRemainingUsage;
		if (Number.isFinite(candidateMultiplier)) {
			speedMultiplierToReset = candidateMultiplier;
		}
	}

	let etaSeconds: number | null = null;
	let willLastToReset = false;
	if (actualUsedPercent >= 100) {
		etaSeconds = 0;
	} else if (elapsed > 0 && actualUsedPercent > 0) {
		const rate = actualUsedPercent / elapsed;
		if (rate > 0) {
			const candidateEta = remainingPercent / rate;
			if (candidateEta >= timeUntilReset) {
				willLastToReset = true;
			} else if (Number.isFinite(candidateEta)) {
				etaSeconds = candidateEta;
			}
		}
	} else if (elapsed > 0 && actualUsedPercent === 0) {
		willLastToReset = true;
	}

	if (remainingPercent <= 0 || expectedUsedPercent < 3) {
		return null;
	}

	const showsHeadroomHint =
		providerId === "codex" &&
		deltaPercent < -15 &&
		(speedMultiplierToReset ?? 0) >= 1.5;

	return {
		expectedUsedPercent,
		actualUsedPercent,
		deltaPercent,
		stage,
		willLastToReset,
		etaSeconds,
		speedMultiplierToReset,
		showsHeadroomHint,
	};
}

export function isMonthlyWindow(window: QuotaWindow): boolean {
	if (
		isFiniteNumber(window.windowMinutes) &&
		window.windowMinutes >= 28 * 1440 &&
		window.windowMinutes <= 31 * 1440
	) {
		return true;
	}
	return window.id === "monthly" || window.id === "monthly_credits";
}

export function computeDailyTarget(
	window: QuotaWindow,
	_providerId?: QuotaProviderId | null,
	nowMs: number = Date.now(),
): QuotaDailyTarget | null {
	if (!isMonthlyWindow(window)) {
		return null;
	}
	if (!isFiniteNumber(window.resetsAt) || window.resetsAt <= nowMs) {
		return null;
	}

	const nowDate = new Date(nowMs);
	const resetDate = new Date(window.resetsAt);
	const startOfNow = new Date(
		nowDate.getFullYear(),
		nowDate.getMonth(),
		nowDate.getDate(),
	);
	const startOfReset = new Date(
		resetDate.getFullYear(),
		resetDate.getMonth(),
		resetDate.getDate(),
	);
	const daysBetweenStartOfDays = Math.round(
		(startOfReset.getTime() - startOfNow.getTime()) / DAY_MS,
	);
	const dayCount = Math.max(
		1,
		daysBetweenStartOfDays + (window.resetsAt > startOfReset.getTime() ? 1 : 0),
	);

	let remaining: number | null = null;
	let unit = "%";
	if (isFiniteNumber(window.limitAmount) && window.limitAmount > 0) {
		if (isFiniteNumber(window.usedAmount)) {
			remaining = Math.max(0, window.limitAmount - window.usedAmount);
		} else {
			const remainingPct = resolveWindowRemainingPercent(window);
			if (remainingPct !== null) {
				remaining = (window.limitAmount * remainingPct) / 100;
			}
		}
		unit = window.unit?.trim() || "USD";
	} else {
		remaining = resolveWindowRemainingPercent(window);
		unit = "%";
	}

	if (remaining === null || !Number.isFinite(remaining) || remaining < 0) {
		return null;
	}

	return {
		amount: remaining / dayCount,
		unit,
		dayCount,
	};
}

function selectAntigravityAutomaticWindow(
	windows: readonly QuotaWindow[],
	nowMs: number,
): QuotaWindow | null {
	const candidates = windows.flatMap((win) => {
		const used = resolveWindowUsedPercent(win);
		return used === null ? [] : [{ win, used }];
	});
	let best = candidates[0];
	if (!best) return windows[0] ?? null;
	for (let i = 1; i < candidates.length; i++) {
		const current = candidates[i];
		if (!current) continue;
		if (current.used !== best.used) {
			if (current.used > best.used) {
				best = current;
			}
			continue;
		}
		const bestReset =
			isFiniteNumber(best.win.resetsAt) && best.win.resetsAt > nowMs
				? best.win.resetsAt
				: null;
		const curReset =
			isFiniteNumber(current.win.resetsAt) && current.win.resetsAt > nowMs
				? current.win.resetsAt
				: null;
		if ((bestReset === null) !== (curReset === null)) {
			if (curReset !== null) {
				best = current;
			}
			continue;
		}
		if (bestReset !== null && curReset !== null && curReset !== bestReset) {
			if (curReset < bestReset) {
				best = current;
			}
		}
	}
	return best.win;
}

export function selectAutomaticWindow(
	snapshot: QuotaProviderSnapshot,
	nowMs: number = Date.now(),
): QuotaWindow | null {
	if (snapshot.windows.length === 0) {
		return null;
	}
	if (snapshot.providerId === "antigravity") {
		return selectAntigravityAutomaticWindow(snapshot.windows, nowMs);
	}

	const candidates = snapshot.windows
		.map((win) => {
			const used = resolveWindowUsedPercent(win);
			if (used === null) {
				return null;
			}
			let eta: number | null = null;
			if (isFiniteNumber(win.windowMinutes) && isFiniteNumber(win.resetsAt)) {
				const pace = computeWindowPace(win, snapshot.providerId, nowMs);
				const timeUntilReset = (win.resetsAt - nowMs) / 1000;
				if (
					pace &&
					pace.expectedUsedPercent >= 3 &&
					pace.etaSeconds !== null &&
					Number.isFinite(pace.etaSeconds) &&
					pace.etaSeconds > 0 &&
					pace.etaSeconds < timeUntilReset
				) {
					eta = pace.etaSeconds;
				}
			}
			return { win, used, eta };
		})
		.filter(
			(item): item is { win: QuotaWindow; used: number; eta: number | null } =>
				item !== null,
		);

	if (candidates.length === 0) {
		return snapshot.windows[0] ?? null;
	}

	let best = candidates[0];
	if (!best) {
		return null;
	}
	for (let i = 1; i < candidates.length; i++) {
		const current = candidates[i];
		if (!current) continue;
		const bestExhausted = best.used >= 100;
		const curExhausted = current.used >= 100;
		if (bestExhausted !== curExhausted) {
			if (curExhausted) {
				best = current;
			}
			continue;
		}
		const bestHasEta = best.eta !== null;
		const curHasEta = current.eta !== null;
		if (bestHasEta !== curHasEta) {
			if (curHasEta) {
				best = current;
			}
			continue;
		}
		if (best.eta !== null && current.eta !== null && current.eta !== best.eta) {
			if (current.eta < best.eta) {
				best = current;
			}
			continue;
		}
		if (current.used > best.used) {
			best = current;
		}
	}
	return best.win;
}

function matchWindowByPreferenceId(
	windows: readonly QuotaWindow[],
	preference: string,
): QuotaWindow | null {
	const exact = windows.find((w) => w.id === preference);
	if (exact) {
		return exact;
	}
	const mappedToSummary = LEGACY_ANTIGRAVITY_TO_SUMMARY[preference];
	if (mappedToSummary) {
		const hit = windows.find((w) => w.id === mappedToSummary);
		if (hit) return hit;
	}
	const mappedToLegacy = SUMMARY_TO_LEGACY_ANTIGRAVITY[preference];
	if (mappedToLegacy) {
		const hit = windows.find((w) => w.id === mappedToLegacy);
		if (hit) return hit;
	}
	if (preference.startsWith(ANTIGRAVITY_SUMMARY_PREFIX)) {
		const legacySlug = preference
			.slice(ANTIGRAVITY_SUMMARY_PREFIX.length)
			.replace(/-/g, "_");
		const hit = windows.find((w) => w.id === legacySlug);
		if (hit) return hit;
	} else {
		const summaryId = `${ANTIGRAVITY_SUMMARY_PREFIX}${preference.replace(/_/g, "-")}`;
		const hit = windows.find((w) => w.id === summaryId);
		if (hit) return hit;
	}
	return null;
}

export function selectMenuBarWindow(
	snapshot: QuotaProviderSnapshot,
	preference?: string | null,
	nowMs: number = Date.now(),
): QuotaWindow | null {
	if (snapshot.windows.length === 0) {
		return null;
	}
	const normalized = preference?.trim() || "auto";
	if (normalized === "auto") {
		return selectAutomaticWindow(snapshot, nowMs);
	}
	if (normalized === "session") {
		return (
			snapshot.windows.find((w) => w.windowMinutes === 300) ??
			snapshot.windows.find((w) => w.isPrimary) ??
			snapshot.windows[0] ??
			null
		);
	}
	if (normalized === "weekly") {
		return (
			snapshot.windows.find((w) => w.windowMinutes === 10_080) ??
			snapshot.windows.find((w) => !w.isPrimary) ??
			snapshot.windows[1] ??
			snapshot.windows[0] ??
			null
		);
	}
	return (
		matchWindowByPreferenceId(snapshot.windows, normalized) ??
		selectAutomaticWindow(snapshot, nowMs)
	);
}

export function formatMenuBarWindowPrefix(
	snapshot: QuotaProviderSnapshot,
	window: QuotaWindow,
	showWindowLabel: boolean,
	isExplicitSelection = false,
): string {
	if (snapshot.windows.length <= 1) {
		return "";
	}
	const canonicalId = LEGACY_ANTIGRAVITY_TO_SUMMARY[window.id] ?? window.id;
	const namedShort = NAMED_WINDOW_SHORT_LABELS[canonicalId];
	if (namedShort) {
		return showWindowLabel || isExplicitSelection ? namedShort : "";
	}
	if (!showWindowLabel) {
		return "";
	}
	if (window.windowMinutes === 300) {
		return "5h";
	}
	if (window.windowMinutes === 10_080) {
		return "W";
	}
	if (
		(isFiniteNumber(window.windowMinutes) && window.windowMinutes >= 40_000) ||
		window.id.toLowerCase().includes("monthly")
	) {
		return "M";
	}
	if (
		isFiniteNumber(window.windowMinutes) &&
		window.windowMinutes > 0 &&
		window.windowMinutes % 60 === 0 &&
		window.windowMinutes < 1440
	) {
		return `${window.windowMinutes / 60}h`;
	}
	const trimmedLabel = window.label.trim();
	const firstChar = trimmedLabel.match(/[A-Za-z0-9]/)?.[0];
	return firstChar ? firstChar.toUpperCase() : "S";
}

export function formatClockResetTime(
	resetsAt: number | null,
	nowMs?: number,
	includeDateBeyond24h = false,
): string | null {
	if (!isFiniteNumber(resetsAt)) {
		return null;
	}
	const date = new Date(resetsAt);
	if (!Number.isFinite(date.getTime())) {
		return null;
	}
	const hours = String(date.getHours()).padStart(2, "0");
	const minutes = String(date.getMinutes()).padStart(2, "0");
	const timeStr = `${hours}:${minutes}`;
	if (
		includeDateBeyond24h &&
		isFiniteNumber(nowMs) &&
		resetsAt - nowMs > DAY_MS
	) {
		const month = String(date.getMonth() + 1).padStart(2, "0");
		const day = String(date.getDate()).padStart(2, "0");
		return `${month}/${day} ${timeStr}`;
	}
	return timeStr;
}

export interface MenuBarReadoutOptions {
	trayProviderWindows?: Partial<Record<QuotaProviderId, string>>;
	windowPreference?: string | null;
	trayTextMode?: TrayTextMode;
	trayShowUsed?: boolean;
	trayResetTimeStyle?: TrayResetTimeStyle;
	trayShowWindowLabel?: boolean;
	nowMs?: number;
}

export interface MenuBarReadout {
	window: QuotaWindow | null;
	prefix: string;
	percentText: string | null;
	resetText: string | null;
	paceDeltaText: string | null;
	text: string;
}

export function formatMenuBarReadout(
	snapshot: QuotaProviderSnapshot,
	options: MenuBarReadoutOptions = {},
): MenuBarReadout {
	const nowMs = options.nowMs ?? Date.now();
	const rawPref =
		options.windowPreference ??
		options.trayProviderWindows?.[snapshot.providerId] ??
		"auto";
	const normalizedPref = rawPref?.trim() || "auto";
	const isExplicitSelection = normalizedPref !== "auto";
	const window = selectMenuBarWindow(snapshot, normalizedPref, nowMs);

	if (!window) {
		return {
			window: null,
			prefix: "",
			percentText: null,
			resetText: null,
			paceDeltaText: null,
			text: "",
		};
	}

	const showWindowLabel = options.trayShowWindowLabel ?? true;
	const prefix = formatMenuBarWindowPrefix(
		snapshot,
		window,
		showWindowLabel,
		isExplicitSelection,
	);
	const showUsed = options.trayShowUsed ?? false;
	const pctValue = showUsed
		? resolveWindowUsedPercent(window)
		: resolveWindowRemainingPercent(window);
	const percentText =
		pctValue === null
			? null
			: pctValue > 0 && pctValue < 1
				? "<1%"
				: `${Math.round(pctValue)}%`;

	const resetStyle: TrayResetTimeStyle =
		options.trayResetTimeStyle ?? "countdown";
	const resetText =
		resetStyle === "clock"
			? formatClockResetTime(window.resetsAt)
			: formatCompactCountdown(window.resetsAt, nowMs);

	const pace = computeWindowPace(window, snapshot.providerId, nowMs);
	let paceDeltaText: string | null = null;
	if (pace) {
		const rounded = Math.round(Math.abs(pace.deltaPercent));
		if (rounded === 0) {
			paceDeltaText = "0%";
		} else {
			paceDeltaText = `${pace.deltaPercent >= 0 ? "+" : "-"}${rounded}%`;
		}
	}

	const textMode: TrayTextMode = options.trayTextMode ?? "percent";
	let parts: Array<string | null>;
	switch (textMode) {
		case "icon_only":
			parts = [];
			break;
		case "reset_time":
			parts = [prefix || null, resetText ?? percentText];
			break;
		case "both":
			parts = [prefix || null, percentText, resetText];
			break;
		case "pace":
			parts = [prefix || null, percentText, paceDeltaText];
			break;
		default:
			parts = [prefix || null, percentText];
			break;
	}

	return {
		window,
		prefix,
		percentText,
		resetText,
		paceDeltaText,
		text: parts.filter((p): p is string => Boolean(p)).join(" "),
	};
}
