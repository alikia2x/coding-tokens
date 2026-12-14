import {
	formatClockResetTime,
	formatCompactCountdown,
} from "@shared/quota-display";
import type {
	QuotaAuthSource,
	QuotaExtraUsage,
	QuotaProviderConfig,
	QuotaProviderId,
	QuotaProviderSnapshot,
	QuotaProviderValueReport,
	QuotaValueHistoryPoint,
	QuotaWindow,
	QuotaWindowCadence,
	TrayResetTimeStyle,
} from "@shared/types";
import { categoricalColors } from "../lib/chart-colors";
import {
	type DateLocaleCode,
	formatBucketTooltipLabelFor,
} from "../lib/date-locale";
import type { TranslationKey } from "../lib/locales/en";

export { formatClockResetTime };

export type QuotaFilterTab = "all" | "active" | "attention";

export type QuotaPaceStatus = "ahead" | "on_track" | "over_pace";

export type QuotaSnapshotState =
	| "healthy"
	| "stale"
	| "missing"
	| "expired"
	| "refresh_pending"
	| "discontinued"
	| "rate_limited"
	| "unavailable"
	| "error";

export type TranslateFn = (
	key: TranslationKey,
	options?: Record<string, unknown>,
) => string;

export const QUOTA_REGIONS = ["global", "cn", "sgp"] as const;
export type QuotaRegion = (typeof QUOTA_REGIONS)[number];

export interface QuotaProviderMeta {
	id: QuotaProviderId;
	displayName: string;
	shortLabel: string;
	tier: "builtin" | "optional";
	supportsRegion: boolean;
	supportedRegions?: readonly QuotaRegion[];
	supportsManualKey: boolean;
	readOnlyCredentials?: boolean;
}

export const QUOTA_PROVIDER_META: Record<QuotaProviderId, QuotaProviderMeta> = {
	claude: {
		id: "claude",
		displayName: "Claude",
		shortLabel: "CL",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: false,
		readOnlyCredentials: true,
	},
	codex: {
		id: "codex",
		displayName: "Codex",
		shortLabel: "CX",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: false,
	},
	gemini: {
		id: "gemini",
		displayName: "Gemini",
		shortLabel: "GM",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: false,
	},
	copilot: {
		id: "copilot",
		displayName: "GitHub Copilot",
		shortLabel: "GH",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: true,
	},
	cursor: {
		id: "cursor",
		displayName: "Cursor",
		shortLabel: "CR",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: true,
	},
	antigravity: {
		id: "antigravity",
		displayName: "Antigravity",
		shortLabel: "AG",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: false,
	},
	kiro: {
		id: "kiro",
		displayName: "Kiro",
		shortLabel: "KR",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: false,
	},
	amp: {
		id: "amp",
		displayName: "Amp",
		shortLabel: "AM",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: true,
	},
	kimi: {
		id: "kimi",
		displayName: "Kimi Code",
		shortLabel: "KM",
		tier: "builtin",
		supportsRegion: true,
		supportedRegions: ["global", "cn"],
		supportsManualKey: true,
	},
	zai: {
		id: "zai",
		displayName: "Z.AI",
		shortLabel: "ZA",
		tier: "builtin",
		supportsRegion: true,
		supportedRegions: ["global", "cn"],
		supportsManualKey: true,
	},
	minimax: {
		id: "minimax",
		displayName: "MiniMax",
		shortLabel: "MM",
		tier: "builtin",
		supportsRegion: true,
		supportedRegions: ["global", "cn"],
		supportsManualKey: true,
	},
	"opencode-go": {
		id: "opencode-go",
		displayName: "OpenCode Go",
		shortLabel: "OG",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: true,
	},
	kilo: {
		id: "kilo",
		displayName: "Kilo",
		shortLabel: "KL",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: true,
	},
	factory: {
		id: "factory",
		displayName: "Factory Droid",
		shortLabel: "FC",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: true,
	},
	devin: {
		id: "devin",
		displayName: "Devin",
		shortLabel: "DV",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: true,
	},
	windsurf: {
		id: "windsurf",
		displayName: "Windsurf",
		shortLabel: "WS",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: false,
	},
	jetbrains: {
		id: "jetbrains",
		displayName: "JetBrains AI",
		shortLabel: "JB",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: false,
	},
	zed: {
		id: "zed",
		displayName: "Zed AI",
		shortLabel: "ZD",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: true,
	},
	commandcode: {
		id: "commandcode",
		displayName: "Command Code",
		shortLabel: "CC",
		tier: "builtin",
		supportsRegion: false,
		supportsManualKey: true,
	},
	mimo: {
		id: "mimo",
		displayName: "Xiaomi MiMo",
		shortLabel: "MI",
		tier: "optional",
		supportsRegion: true,
		supportedRegions: ["global", "cn"],
		supportsManualKey: true,
	},
	zenmux: {
		id: "zenmux",
		displayName: "ZenMux",
		shortLabel: "ZM",
		tier: "optional",
		supportsRegion: false,
		supportsManualKey: true,
	},
	"ollama-cloud": {
		id: "ollama-cloud",
		displayName: "Ollama Cloud",
		shortLabel: "OL",
		tier: "optional",
		supportsRegion: false,
		supportsManualKey: true,
	},
	volcengine: {
		id: "volcengine",
		displayName: "Volcengine",
		shortLabel: "VE",
		tier: "optional",
		supportsRegion: true,
		supportedRegions: ["global", "cn"],
		supportsManualKey: true,
	},
	alibaba: {
		id: "alibaba",
		displayName: "Alibaba Cloud",
		shortLabel: "AL",
		tier: "optional",
		supportsRegion: true,
		supportedRegions: ["global", "cn", "sgp"],
		supportsManualKey: true,
	},
	qwencloud: {
		id: "qwencloud",
		displayName: "Qwen Cloud",
		shortLabel: "QW",
		tier: "optional",
		supportsRegion: true,
		supportedRegions: ["global", "cn", "sgp"],
		supportsManualKey: true,
	},
	openrouter: {
		id: "openrouter",
		displayName: "OpenRouter",
		shortLabel: "OR",
		tier: "optional",
		supportsRegion: false,
		supportsManualKey: true,
	},
	grok: {
		id: "grok",
		displayName: "Grok",
		shortLabel: "GK",
		tier: "optional",
		supportsRegion: false,
		supportsManualKey: true,
	},
	augment: {
		id: "augment",
		displayName: "Augment Code",
		shortLabel: "AU",
		tier: "optional",
		supportsRegion: false,
		supportsManualKey: true,
	},
	warp: {
		id: "warp",
		displayName: "Warp",
		shortLabel: "WP",
		tier: "optional",
		supportsRegion: false,
		supportsManualKey: true,
	},
};

export function normalizeQuotaFilterTab(value: unknown): QuotaFilterTab {
	if (value === "active" || value === "attention" || value === "all") {
		return value;
	}
	return "all";
}

const WINDOW_PRIORITY: Record<string, number> = {
	five_hour: 1,
	session: 1,
	primary: 1,
	pro_24h: 2,
	flash_24h: 3,
	flash_lite_24h: 4,
	seven_day: 5,
	weekly: 5,
	secondary: 5,
	seven_day_opus: 6,
	seven_day_sonnet: 7,
	monthly: 8,
	monthly_credits: 8,
	credits: 9,
};

export function sortQuotaWindows(
	windows: readonly QuotaWindow[],
): QuotaWindow[] {
	if (!windows.every((window) => Object.hasOwn(WINDOW_PRIORITY, window.id))) {
		return [...windows];
	}
	return [...windows].sort((left, right) => {
		if (left.isPrimary !== right.isPrimary) {
			return left.isPrimary ? -1 : 1;
		}
		const leftRank = WINDOW_PRIORITY[left.id] ?? 50;
		const rightRank = WINDOW_PRIORITY[right.id] ?? 50;
		if (leftRank !== rightRank) return leftRank - rightRank;
		return 0;
	});
}

export function classifyQuotaPace(
	usedPercent: number | null,
	paceExpectedPercent: number | null,
): QuotaPaceStatus | null {
	if (
		usedPercent === null ||
		paceExpectedPercent === null ||
		!Number.isFinite(usedPercent) ||
		!Number.isFinite(paceExpectedPercent)
	) {
		return null;
	}
	const delta = usedPercent - paceExpectedPercent;
	if (delta > 5) return "over_pace";
	if (delta < -5) return "ahead";
	return "on_track";
}

export function formatResetCountdown(
	resetsAt: number | null,
	nowMs = Date.now(),
): string | null {
	return formatCompactCountdown(resetsAt, nowMs);
}

export function formatDurationSecondsLocalized(
	t: TranslateFn,
	seconds: number | null,
): string | null {
	if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
		return null;
	}
	const totalMinutes = Math.max(1, Math.ceil(seconds / 60));
	const days = Math.floor(totalMinutes / (24 * 60));
	const hours = Math.floor(totalMinutes / 60) % 24;
	const minutes = totalMinutes % 60;
	if (days > 0) {
		if (hours > 0) {
			return `${t("units.days", { value: days })} ${t("units.hours", { value: hours })}`;
		}
		if (minutes > 0) {
			return `${t("units.days", { value: days })} ${t("units.minutes", { value: minutes })}`;
		}
		return t("units.days", { value: days });
	}
	if (hours > 0) {
		return minutes > 0
			? `${t("units.hours", { value: hours })} ${t("units.minutes", { value: minutes })}`
			: t("units.hours", { value: hours });
	}
	return t("units.minutes", { value: totalMinutes });
}

export function formatResetCountdownLocalized(
	t: TranslateFn,
	resetsAt: number | null,
	nowMs = Date.now(),
): string | null {
	if (resetsAt === null || !Number.isFinite(resetsAt)) return null;
	const remainingMs = resetsAt - nowMs;
	if (remainingMs <= 0) return null;
	return formatDurationSecondsLocalized(t, remainingMs / 1000);
}

export function formatResetLabelLocalized(
	t: TranslateFn,
	resetsAt: number | null,
	nowMs = Date.now(),
	style: TrayResetTimeStyle = "countdown",
): string | null {
	if (resetsAt === null || !Number.isFinite(resetsAt)) return null;
	const remainingMs = resetsAt - nowMs;
	if (remainingMs <= 0) {
		return t("quotas.resetSoon");
	}
	if (style === "clock") {
		const clock = formatClockResetTime(resetsAt, nowMs, true);
		if (!clock) return null;
		return clock.includes(" ")
			? t("quotas.resetsOnDate", { time: clock })
			: t("quotas.resetsAtTime", { time: clock });
	}
	if (remainingMs < 60_000) {
		return t("quotas.resetUnderMinute");
	}
	const duration = formatDurationSecondsLocalized(t, remainingMs / 1000);
	return duration ? t("quotas.resetsIn", { time: duration }) : null;
}

const EXACT_WINDOW_LABEL_KEYS: Record<string, TranslationKey> = {
	"5-hour": "quotas.window.fiveHour",
	"5-hour session": "quotas.window.fiveHour",
	"session 5h": "quotas.window.fiveHour",
	"5h": "quotas.window.fiveHour",
	weekly: "quotas.window.weekly",
	"weekly 7d": "quotas.window.weekly",
	monthly: "quotas.window.monthly",
	"monthly credits": "quotas.window.monthlyCredits",
	"monthly coding": "quotas.window.monthlyCoding",
	"monthly total": "quotas.window.monthlyTotal",
	daily: "quotas.window.daily",
	session: "quotas.window.session",
	"plan usage": "quotas.window.planUsage",
	premium: "quotas.window.premium",
	chat: "quotas.window.chat",
	"edit predictions": "quotas.window.editPredictions",
	"ai credits": "quotas.window.credits",
	credits: "quotas.window.credits",
	"account credits": "quotas.window.credits",
	"mcp tools": "quotas.window.mcpTools",
	"ai requests": "quotas.window.aiRequests",
	"key limit": "quotas.window.keyLimit",
	usage: "quotas.window.usage",
	"usage quota": "quotas.window.usage",
	"prompt credits": "quotas.window.promptCredits",
	"flow credits": "quotas.window.flowCredits",
	"standard tokens": "quotas.window.standardTokens",
	"premium tokens": "quotas.window.premiumTokens",
	"included balance": "quotas.window.includedBalance",
	"token plan": "quotas.window.tokenPlan",
};

export function localizeQuotaWindowLabel(
	t: TranslateFn,
	window: Pick<QuotaWindow, "id" | "label" | "windowMinutes">,
): string {
	const raw = window.label.trim();
	const lower = raw.toLowerCase();

	const exactKey = EXACT_WINDOW_LABEL_KEYS[lower];
	if (exactKey) return t(exactKey);

	if (window.id === "monthly_credits") {
		return t("quotas.window.monthlyCredits");
	}
	if (
		(window.id === "five_hour" || window.id === "primary") &&
		(lower === "5-hour session" || lower === "five_hour")
	) {
		return t("quotas.window.fiveHour");
	}
	if (
		(window.id === "weekly" ||
			window.id === "seven_day" ||
			window.id === "secondary") &&
		(lower === "weekly" || lower === "seven_day")
	) {
		return t("quotas.window.weekly");
	}

	const hoursSessionMatch = /^(\d+)-hour\s+session$/iu.exec(raw);
	if (hoursSessionMatch) {
		const hours = Number(hoursSessionMatch[1]);
		if (hours === 5) return t("quotas.window.fiveHour");
		return t("quotas.window.hoursSession", { hours });
	}

	const groupFiveHourMatch = /^(.+?)(?:\s*\(5h\)|\s+5-hour)$/iu.exec(raw);
	if (groupFiveHourMatch) {
		const groupRaw = (groupFiveHourMatch[1] ?? "").trim();
		const normalizedGroup = groupRaw.toLowerCase().replace(/\s+/gu, " ");
		const group =
			normalizedGroup === "claude & gpt" ||
			normalizedGroup === "claude/gpt" ||
			normalizedGroup === "claude / gpt"
				? "Claude/GPT"
				: groupRaw;
		return t("quotas.window.groupFiveHour", { group });
	}

	const groupWeeklyMatch = /^(.+?)(?:\s*\(weekly\)|\s+weekly)$/iu.exec(raw);
	if (groupWeeklyMatch) {
		const groupRaw = (groupWeeklyMatch[1] ?? "").trim();
		const normalizedGroup = groupRaw.toLowerCase().replace(/\s+/gu, " ");
		const group =
			normalizedGroup === "claude & gpt" ||
			normalizedGroup === "claude/gpt" ||
			normalizedGroup === "claude / gpt"
				? "Claude/GPT"
				: groupRaw;
		return t("quotas.window.groupWeekly", { group });
	}

	const weeklyModelMatch = /^weekly\s+(.+)$/iu.exec(raw);
	if (weeklyModelMatch) {
		return t("quotas.window.weeklyModel", {
			model: (weeklyModelMatch[1] ?? "").trim(),
		});
	}

	return raw || window.id;
}

export function localizeQuotaUnit(
	t: TranslateFn,
	unit: string | null,
): string | null {
	if (!unit) return null;
	const trimmed = unit.trim();
	if (!trimmed) return null;
	switch (trimmed.toLowerCase()) {
		case "credits":
			return t("quotas.unit.credits");
		case "requests":
			return t("quotas.unit.requests");
		case "tokens":
			return t("quotas.unit.tokens");
		case "predictions":
			return t("quotas.unit.predictions");
		case "unlimited":
			return t("quotas.unlimited");
		default:
			return trimmed;
	}
}

const EXTRA_USAGE_LABEL_KEYS: Record<string, TranslationKey> = {
	"extra usage": "quotas.extraUsage",
	credits: "quotas.extra.credits",
	"account credits": "quotas.extra.credits",
	"on-demand": "quotas.extra.onDemand",
	"overage balance": "quotas.extra.overageBalance",
	"bonus credits": "quotas.extra.bonusCredits",
	"flex credits": "quotas.extra.flexCredits",
	"purchased and free credits": "quotas.extra.purchasedCredits",
	"top-up credits": "quotas.extra.topUpCredits",
	"credit blocks": "quotas.extra.creditBlocks",
	"individual credits": "quotas.extra.individualCredits",
	overages: "quotas.extra.overages",
	"extra usage balance": "quotas.extra.extraUsageBalance",
};

export function localizeExtraUsageLabel(
	t: TranslateFn,
	extra: Pick<QuotaExtraUsage, "label">,
): string {
	const raw = extra.label?.trim();
	if (!raw) return t("quotas.extraUsage");
	const key = EXTRA_USAGE_LABEL_KEYS[raw.toLowerCase()];
	return key ? t(key) : raw;
}

const PLAN_NAME_MAP: Record<string, string | null> = {
	unknown: null,
	none: null,
	null: null,
	"n/a": null,
	free: "Free",
	go: "Go",
	plus: "Plus",
	pro: "Pro",
	prolite: "Pro Lite",
	pro_lite: "Pro Lite",
	"pro-lite": "Pro Lite",
	max: "Max",
	ultra: "Ultra",
	"google ai ultra": "Google AI Ultra",
	goat: "GOAT",
	team: "Team",
	teams: "Teams",
	business: "Business",
	enterprise: "Enterprise",
	"individual-free": "Free",
	"individual-go": "Go",
	"individual-pro": "Pro",
	"individual-max": "Max",
	"individual-ultra": "Ultra",
	"individual-goat": "GOAT",
	individual: "Individual",
	zed_free: "Free",
	zed_pro: "Pro",
	zed_pro_trial: "Pro Trial",
	zed_student: "Student",
	"pay as you go": "Pay as you go",
};

function titleCaseToken(token: string): string {
	if (!token) return "";
	return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
}

export function formatQuotaPlanName(planName: string | null): string | null {
	if (!planName) return null;
	const trimmed = planName.trim();
	if (!trimmed) return null;
	const lower = trimmed.toLowerCase();
	if (Object.hasOwn(PLAN_NAME_MAP, lower)) {
		return PLAN_NAME_MAP[lower] ?? null;
	}
	const individualMatch = /^individual[-_]([a-z0-9]+)$/iu.exec(trimmed);
	if (individualMatch?.[1]) {
		return titleCaseToken(individualMatch[1]);
	}
	if (/^[a-z]+$/u.test(trimmed)) {
		return titleCaseToken(trimmed);
	}
	return trimmed;
}

function formatNumericValue(val: number): string {
	return Number.isInteger(val)
		? String(val)
		: val.toFixed(2).replace(/\.?0+$/u, "");
}

export function formatUsdValue(val: number): string {
	return Math.abs(val) < 100
		? `$${val.toFixed(2)}`
		: Number.isInteger(val)
			? `$${val}`
			: `$${val.toFixed(2)}`;
}

export function formatCommandCodeSpendSummary(
	t: TranslateFn,
	snapshot: Pick<QuotaProviderSnapshot, "providerId" | "windows">,
): string | null {
	if (snapshot.providerId !== "commandcode") return null;
	const usdWindow =
		snapshot.windows.find(
			(window) =>
				window.unit?.trim().toUpperCase() === "USD" &&
				window.usedAmount !== null &&
				window.limitAmount !== null &&
				(window.id === "monthly" ||
					window.id === "monthly_credits" ||
					(window.windowMinutes !== null && window.windowMinutes >= 28 * 1440)),
		) ??
		snapshot.windows.find(
			(window) =>
				window.unit?.trim().toUpperCase() === "USD" &&
				window.usedAmount !== null &&
				window.limitAmount !== null,
		);
	if (
		!usdWindow ||
		usdWindow.usedAmount === null ||
		usdWindow.limitAmount === null
	) {
		return null;
	}
	return t("quotas.spendOf", {
		used: formatUsdValue(usdWindow.usedAmount),
		limit: formatUsdValue(usdWindow.limitAmount),
	});
}

export function formatWindowAmount(window: QuotaWindow): string | null {
	if (window.unit?.trim().toLowerCase() === "unlimited") {
		return "Unlimited";
	}
	if (window.usedAmount === null && window.limitAmount === null) return null;
	if (
		window.usedPercent === null &&
		window.remainingPercent === null &&
		window.limitAmount === null &&
		window.usedAmount === 0
	) {
		return null;
	}
	const isUsd = window.unit?.trim().toUpperCase() === "USD";
	if (isUsd) {
		if (window.usedAmount !== null && window.limitAmount !== null) {
			return `${formatUsdValue(window.usedAmount)} / ${formatUsdValue(window.limitAmount)}`;
		}
		if (window.usedAmount !== null) return formatUsdValue(window.usedAmount);
		return formatUsdValue(window.limitAmount as number);
	}
	const unit = window.unit ? ` ${window.unit}` : "";
	if (window.usedAmount !== null && window.limitAmount !== null) {
		return `${formatNumericValue(window.usedAmount)} / ${formatNumericValue(window.limitAmount)}${unit}`;
	}
	if (window.usedAmount !== null) {
		return `${formatNumericValue(window.usedAmount)}${unit}`;
	}
	return `${formatNumericValue(window.limitAmount as number)}${unit}`;
}

export function formatWindowAmountLocalized(
	t: TranslateFn,
	window: QuotaWindow,
): string | null {
	if (window.unit?.trim().toLowerCase() === "unlimited") {
		return t("quotas.unlimited");
	}
	const used =
		typeof window.usedAmount === "number" && Number.isFinite(window.usedAmount)
			? window.usedAmount
			: null;
	const limit =
		typeof window.limitAmount === "number" &&
		Number.isFinite(window.limitAmount)
			? window.limitAmount
			: null;
	if (used === null && limit === null) return null;
	if (
		window.usedPercent === null &&
		window.remainingPercent === null &&
		limit === null &&
		used === 0
	) {
		return null;
	}
	const isUsd = window.unit?.trim().toUpperCase() === "USD";
	if (isUsd) {
		if (used !== null && limit !== null) {
			return `${formatUsdValue(used)} / ${formatUsdValue(limit)}`;
		}
		if (used !== null) return formatUsdValue(used);
		return formatUsdValue(limit as number);
	}
	const localizedUnit = localizeQuotaUnit(t, window.unit);
	const suffix = localizedUnit ? ` ${localizedUnit}` : "";
	if (used !== null && limit !== null) {
		return `${formatNumericValue(used)} / ${formatNumericValue(limit)}${suffix}`;
	}
	if (used !== null) {
		return `${formatNumericValue(used)}${suffix}`;
	}
	return `${formatNumericValue(limit as number)}${suffix}`;
}

export function formatExtraUsageValueLocalized(
	t: TranslateFn,
	extra: QuotaExtraUsage,
): string {
	const rawUnit = extra.unit?.trim() ?? null;
	const rawCurrency = extra.currency?.trim() ?? null;
	if (rawUnit?.toLowerCase() === "unlimited") {
		return t("quotas.unlimited");
	}
	const used =
		typeof extra.usedAmount === "number" && Number.isFinite(extra.usedAmount)
			? extra.usedAmount
			: null;
	const limit =
		typeof extra.limitAmount === "number" && Number.isFinite(extra.limitAmount)
			? extra.limitAmount
			: null;
	const remaining =
		typeof extra.remainingAmount === "number" &&
		Number.isFinite(extra.remainingAmount)
			? extra.remainingAmount
			: null;
	const isUsd =
		rawCurrency?.toUpperCase() === "USD" || rawUnit?.toUpperCase() === "USD";
	if (isUsd) {
		if (used !== null && limit !== null) {
			return `${formatUsdValue(used)} / ${formatUsdValue(limit)}`;
		}
		if (remaining !== null) {
			return formatUsdValue(remaining);
		}
		if (used !== null) {
			return formatUsdValue(used);
		}
		return "—";
	}
	if (rawCurrency) {
		const fmt = (val: number) => `${rawCurrency} ${formatNumericValue(val)}`;
		if (used !== null && limit !== null) {
			return `${fmt(used)} / ${fmt(limit)}`;
		}
		if (remaining !== null) return fmt(remaining);
		if (used !== null) return fmt(used);
		return "—";
	}
	const localizedUnit = localizeQuotaUnit(t, rawUnit);
	const suffix = localizedUnit ? ` ${localizedUnit}` : "";
	if (used !== null && limit !== null) {
		return `${formatNumericValue(used)} / ${formatNumericValue(limit)}${suffix}`;
	}
	if (remaining !== null) {
		return `${formatNumericValue(remaining)}${suffix}`;
	}
	if (used !== null) {
		return `${formatNumericValue(used)}${suffix}`;
	}
	return "—";
}

export function getQuotaSnapshotState(
	snapshot: Pick<
		QuotaProviderSnapshot,
		"credentialStatus" | "fetchStatus" | "stale" | "windows"
	>,
): QuotaSnapshotState {
	if (snapshot.windows.length > 0) {
		return snapshot.stale ? "stale" : "healthy";
	}
	if (snapshot.credentialStatus === "discontinued") return "discontinued";
	if (snapshot.credentialStatus === "expired") return "expired";
	if (snapshot.credentialStatus === "refresh_pending") return "refresh_pending";
	if (snapshot.credentialStatus === "missing") return "missing";
	if (snapshot.credentialStatus === "parse_error") return "error";
	if (snapshot.fetchStatus === "rate_limited") return "rate_limited";
	if (snapshot.fetchStatus === "not_configured") return "missing";
	if (snapshot.fetchStatus === "unavailable") return "unavailable";
	if (snapshot.fetchStatus === "error") return "error";
	return "unavailable";
}

export function isQuotaUnavailable(
	snapshot: Pick<QuotaProviderSnapshot, "windows">,
): boolean {
	return snapshot.windows.length === 0;
}

export function isDetectedQuotaSnapshot(
	snapshot: Pick<
		QuotaProviderSnapshot,
		"windows" | "authSource" | "credentialStatus"
	>,
	config?: Pick<QuotaProviderConfig, "hasManualKey">,
): boolean {
	return (
		snapshot.windows.length > 0 ||
		snapshot.authSource !== "none" ||
		snapshot.credentialStatus !== "missing" ||
		Boolean(config?.hasManualKey)
	);
}

export function isActiveQuotaSnapshot(
	snapshot: Pick<QuotaProviderSnapshot, "windows">,
): boolean {
	return snapshot.windows.length > 0;
}

export function isAttentionQuotaSnapshot(
	snapshot: Pick<
		QuotaProviderSnapshot,
		"windows" | "credentialStatus" | "authSource" | "fetchStatus" | "stale"
	>,
): boolean {
	return (
		(snapshot.windows.length === 0 &&
			(snapshot.credentialStatus !== "missing" ||
				snapshot.authSource !== "none" ||
				snapshot.fetchStatus === "error" ||
				snapshot.fetchStatus === "rate_limited" ||
				snapshot.fetchStatus === "unavailable")) ||
		snapshot.stale ||
		snapshot.credentialStatus === "expired" ||
		snapshot.fetchStatus === "error" ||
		snapshot.fetchStatus === "rate_limited"
	);
}

export function getQuotaAuthSourceLabelKey(
	authSource: QuotaAuthSource,
): TranslationKey {
	switch (authSource) {
		case "credential_file":
			return "quotas.auth.credentialFile";
		case "keychain":
			return "quotas.auth.keychain";
		case "env_var":
			return "quotas.auth.envVar";
		case "cli_probe":
			return "quotas.auth.cliProbe";
		case "local_rpc":
			return "quotas.auth.localRpc";
		case "local_db":
			return "quotas.auth.localDb";
		case "manual_config":
			return "quotas.auth.manualConfig";
		case "none":
			return "quotas.auth.none";
	}
}

export function getQuotaStateMeta(state: QuotaSnapshotState): {
	labelKey: TranslationKey;
	hintKey: TranslationKey;
	tone: "success" | "warning" | "destructive" | "subtle";
} {
	switch (state) {
		case "healthy":
			return {
				labelKey: "quotas.state.active",
				hintKey: "quotas.hint.active",
				tone: "success",
			};
		case "stale":
			return {
				labelKey: "quotas.state.stale",
				hintKey: "quotas.hint.stale",
				tone: "warning",
			};
		case "missing":
			return {
				labelKey: "quotas.state.missing",
				hintKey: "quotas.hint.missing",
				tone: "subtle",
			};
		case "expired":
			return {
				labelKey: "quotas.state.expired",
				hintKey: "quotas.hint.expired",
				tone: "destructive",
			};
		case "refresh_pending":
			return {
				labelKey: "quotas.state.refreshPending",
				hintKey: "quotas.hint.refreshPending",
				tone: "warning",
			};
		case "discontinued":
			return {
				labelKey: "quotas.state.discontinued",
				hintKey: "quotas.hint.discontinued",
				tone: "warning",
			};
		case "rate_limited":
			return {
				labelKey: "quotas.state.rateLimited",
				hintKey: "quotas.hint.rateLimited",
				tone: "warning",
			};
		case "unavailable":
			return {
				labelKey: "quotas.state.unavailable",
				hintKey: "quotas.hint.unavailable",
				tone: "subtle",
			};
		case "error":
			return {
				labelKey: "quotas.state.error",
				hintKey: "quotas.hint.error",
				tone: "destructive",
			};
	}
}

export function filterQuotaSnapshots(
	snapshots: readonly QuotaProviderSnapshot[],
	configs: readonly QuotaProviderConfig[],
	filter: QuotaFilterTab,
	query?: string,
): QuotaProviderSnapshot[] {
	const configMap = new Map(configs.map((cfg) => [cfg.providerId, cfg]));
	const normalizedFilter = normalizeQuotaFilterTab(filter);
	const trimmedQuery = query?.trim().toLowerCase() ?? "";

	return snapshots.filter((snapshot) => {
		const config = configMap.get(snapshot.providerId);
		if (config?.enabled === false) return false;
		if (!isDetectedQuotaSnapshot(snapshot, config)) return false;

		if (normalizedFilter === "active" && !isActiveQuotaSnapshot(snapshot)) {
			return false;
		}
		if (
			normalizedFilter === "attention" &&
			!isAttentionQuotaSnapshot(snapshot)
		) {
			return false;
		}

		if (trimmedQuery) {
			const planLabel = formatQuotaPlanName(snapshot.planName) ?? "";
			const haystacks = [
				snapshot.displayName,
				snapshot.providerId,
				snapshot.accountLabel ?? "",
				snapshot.planName ?? "",
				planLabel,
			];
			const matches = haystacks.some((field) =>
				field.toLowerCase().includes(trimmedQuery),
			);
			if (!matches) return false;
		}

		return true;
	});
}

export function sortQuotaSnapshots(
	snapshots: readonly QuotaProviderSnapshot[],
): QuotaProviderSnapshot[] {
	return [...snapshots].sort((left, right) => {
		const leftActive = left.windows.length > 0;
		const rightActive = right.windows.length > 0;
		if (leftActive !== rightActive) return leftActive ? -1 : 1;
		const nameDiff = left.displayName.localeCompare(right.displayName);
		if (nameDiff !== 0) return nameDiff;
		return left.accountKey.localeCompare(right.accountKey);
	});
}

export interface QuotaChartPoint {
	capturedAt: number;
	[key: string]: number;
}

// Polls from different providers rarely share timestamps, and CodexBar
// hourly compaction leaves 61-125 minute gaps between consecutive samples.
// Hold steps across normal hourly gaps and break only on multi-hour outages.
export function quotaChartRows(rows: QuotaChartPoint[], keys: string[]) {
	const result: QuotaChartPoint[] = [];
	const maxGap = 2.5 * 3_600_000;
	for (const row of rows) {
		const prev = result.at(-1);
		if (prev && row.capturedAt - prev.capturedAt > maxGap)
			result.push({ capturedAt: prev.capturedAt + 1 });
		result.push({ ...row });
	}
	for (const key of keys) {
		let last = -1;
		for (let i = 0; i < result.length; i++) {
			const point = result[i];
			if (!point || point[key] === undefined) continue;
			const prev = result[last];
			if (prev && point.capturedAt - prev.capturedAt <= maxGap) {
				for (let j = last + 1; j < i; j++) {
					const between = result[j];
					if (between) between[key] = prev[key] ?? 0;
				}
			}
			last = i;
		}
	}
	return result;
}
export function quotaHistoryBounds(
	range: { key: string; from: number | null; until: number | null },
	now: number,
) {
	const fixed =
		range.key === "custom" ||
		range.key === "yesterday" ||
		range.key === "last-month";
	return {
		from: range.from ?? 0,
		until: fixed && range.until !== null ? range.until - 1 : now,
	};
}

export function quotaHistoryTicks(from: number, until: number) {
	const span = until - from;
	const hour = 3600000;
	const day = 24 * hour;
	const cursor = new Date(from);
	const ticks: number[] = [];
	if (span <= 36 * hour) {
		const step =
			[1, 5, 10, 15, 30, 60, 120, 180, 240, 360].find(
				(m) => m * 60000 >= span / 7,
			) ?? 360;
		cursor.setSeconds(0, 0);
		cursor.setMinutes(
			cursor.getMinutes() -
				((cursor.getHours() * 60 + cursor.getMinutes()) % step),
		);
		while (cursor.getTime() <= until) {
			if (cursor.getTime() >= from) ticks.push(cursor.getTime());
			cursor.setMinutes(cursor.getMinutes() + step);
		}
	} else {
		cursor.setHours(0, 0, 0, 0);
		const months = span > 120 * day ? Math.ceil(span / (180 * day)) : 0;
		const days = [1, 2, 5, 7, 14, 21].find((d) => d * day >= span / 7) ?? 21;
		if (months) cursor.setDate(1);
		while (cursor.getTime() <= until) {
			if (cursor.getTime() >= from) ticks.push(cursor.getTime());
			if (months) cursor.setMonth(cursor.getMonth() + months);
			else cursor.setDate(cursor.getDate() + days);
		}
	}
	return ticks.length >= 2 ? ticks : [from, until];
}

export function sanitizeDiagnosticDetail(
	errorCode: string | null,
	errorMessage: string | null,
): string | null {
	const cleanedMessage = errorMessage
		?.replace(/[\u00b7;；|•]+/gu, ",")
		.replace(/\s+/gu, " ")
		.trim();
	const cleanedCode = errorCode
		?.replace(/[\u00b7;；|•]+/gu, "")
		.replace(/\s+/gu, " ")
		.trim();
	if (cleanedMessage && cleanedCode) {
		if (cleanedMessage.toLowerCase().includes(cleanedCode.toLowerCase())) {
			return cleanedMessage;
		}
		return `${cleanedMessage} (${cleanedCode})`;
	}
	return cleanedMessage || cleanedCode || null;
}

export type ValueTrendChartMetric = "capacity" | "multiplier";

const VALUE_TREND_CADENCE_ORDER: Record<QuotaWindowCadence, number> = {
	five_hour: 0,
	daily: 1,
	weekly: 2,
	monthly: 3,
	other: 4,
};

export interface ValueTrendChartRow {
	timestamp: number;
	dominantModels?: Record<string, string>;
	[seriesKey: string]: number | Record<string, string> | undefined;
}

export function formatValueHistoryTooltipDate(
	timestamp: number,
	cadence: QuotaWindowCadence | null,
	localeCode: DateLocaleCode,
): string {
	if (!Number.isFinite(timestamp)) return "";
	if (cadence === "daily" || cadence === "weekly" || cadence === "monthly") {
		// Daily, weekly, and monthly value-history points are bucketed at 00:00Z;
		// project their UTC calendar date into local midnight for localized formatting.
		const utc = new Date(timestamp);
		const localDateMs = new Date(
			utc.getUTCFullYear(),
			utc.getUTCMonth(),
			utc.getUTCDate(),
		).getTime();
		const unit =
			cadence === "weekly" ? "week" : cadence === "monthly" ? "month" : "day";
		return formatBucketTooltipLabelFor(localDateMs, unit, localeCode);
	}
	return formatBucketTooltipLabelFor(timestamp, "hour", localeCode);
}

export interface ValueTrendSeriesMeta {
	key: string;
	label: string;
	color: string;
}

export interface ValueTrendChartModel {
	effectiveMetric: ValueTrendChartMetric;
	hasMultiplierPoints: boolean;
	availableCadences: QuotaWindowCadence[];
	effectiveCadence: QuotaWindowCadence | null;
	rows: ValueTrendChartRow[];
	seriesMeta: ValueTrendSeriesMeta[];
	tickUnit: "hour" | "day" | "month";
}

export function buildValueTrendChartData({
	report,
	metric,
	selectedCadence,
	t,
}: {
	report: Pick<
		QuotaProviderValueReport,
		"history" | "monthlyPriceUsd" | "bindingCadence"
	>;
	metric: ValueTrendChartMetric;
	selectedCadence: QuotaWindowCadence | null;
	t: TranslateFn;
}): ValueTrendChartModel {
	const hasPrice =
		report.monthlyPriceUsd !== null && report.monthlyPriceUsd > 0;
	const hasMultiplierPoints =
		hasPrice &&
		report.history.some(
			(pt) =>
				pt.impliedPlanMultiplier !== null &&
				Number.isFinite(pt.impliedPlanMultiplier),
		);
	const effectiveMetric: ValueTrendChartMetric =
		metric === "multiplier" && !hasMultiplierPoints ? "capacity" : metric;

	const validPoints: Array<{ pt: QuotaValueHistoryPoint; val: number }> = [];
	const timestampsByCadence = new Map<QuotaWindowCadence, Set<number>>();

	for (const pt of report.history) {
		const val =
			effectiveMetric === "multiplier"
				? pt.impliedPlanMultiplier
				: pt.impliedCapacityUsd;
		if (val === null || !Number.isFinite(val)) continue;
		validPoints.push({ pt, val });
		let timestamps = timestampsByCadence.get(pt.cadence);
		if (!timestamps) {
			timestamps = new Set<number>();
			timestampsByCadence.set(pt.cadence, timestamps);
		}
		timestamps.add(pt.timestamp);
	}

	const availableCadences = Array.from(timestampsByCadence.keys()).sort(
		(a, b) =>
			(VALUE_TREND_CADENCE_ORDER[a] ?? 99) -
			(VALUE_TREND_CADENCE_ORDER[b] ?? 99),
	);

	let effectiveCadence: QuotaWindowCadence | null = null;
	if (selectedCadence !== null && timestampsByCadence.has(selectedCadence)) {
		effectiveCadence = selectedCadence;
	} else {
		const plottable = availableCadences.filter(
			(cadence) => (timestampsByCadence.get(cadence)?.size ?? 0) >= 2,
		);
		if (report.bindingCadence && plottable.includes(report.bindingCadence)) {
			effectiveCadence = report.bindingCadence;
		} else if (plottable.length > 0) {
			effectiveCadence = plottable[0] ?? null;
		} else if (
			report.bindingCadence &&
			availableCadences.includes(report.bindingCadence)
		) {
			effectiveCadence = report.bindingCadence;
		} else {
			effectiveCadence = availableCadences[0] ?? null;
		}
	}

	const seriesMap = new Map<string, ValueTrendSeriesMeta>();
	const byTimestamp = new Map<number, ValueTrendChartRow>();

	if (effectiveCadence !== null) {
		for (const { pt, val } of validPoints) {
			if (pt.cadence !== effectiveCadence) continue;
			const key = pt.windowId;
			if (!seriesMap.has(key)) {
				seriesMap.set(key, {
					key,
					label: localizeQuotaWindowLabel(t, {
						id: pt.windowId,
						label: pt.windowLabel || pt.windowId,
						windowMinutes: null,
					}),
					color:
						categoricalColors[seriesMap.size % categoricalColors.length] ??
						"#4F83FF",
				});
			}

			let row = byTimestamp.get(pt.timestamp);
			if (!row) {
				row = { timestamp: pt.timestamp };
				byTimestamp.set(pt.timestamp, row);
			}
			row[key] = Math.round(val * 100) / 100;
			const dominantModel = pt.dominantModel?.trim();
			if (dominantModel) {
				if (!row.dominantModels) {
					row.dominantModels = {};
				}
				row.dominantModels[key] = dominantModel;
			} else if (row.dominantModels && Object.hasOwn(row.dominantModels, key)) {
				delete row.dominantModels[key];
				if (Object.keys(row.dominantModels).length === 0) {
					delete row.dominantModels;
				}
			}
		}
	}

	const sortedRows = Array.from(byTimestamp.values()).sort(
		(a, b) => a.timestamp - b.timestamp,
	);
	const firstTs = sortedRows[0]?.timestamp;
	const lastTs = sortedRows[sortedRows.length - 1]?.timestamp;
	const span =
		sortedRows.length >= 2 && firstTs !== undefined && lastTs !== undefined
			? lastTs - firstTs
			: 0;
	const tickUnit: "hour" | "day" | "month" =
		span <= 48 * 3_600_000 ? "hour" : span > 120 * 86_400_000 ? "month" : "day";

	return {
		effectiveMetric,
		hasMultiplierPoints,
		availableCadences,
		effectiveCadence,
		rows: sortedRows,
		seriesMeta: Array.from(seriesMap.values()),
		tickUnit,
	};
}
