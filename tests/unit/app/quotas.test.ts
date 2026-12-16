import { describe, expect, test } from "bun:test";
import type {
	QuotaExtraUsage,
	QuotaProviderConfig,
	QuotaProviderSnapshot,
	QuotaValueHistoryPoint,
	QuotaWindow,
} from "@shared/types";
import {
	buildValueTrendChartData,
	classifyQuotaPace,
	filterQuotaSnapshots,
	formatExtraUsageValueLocalized,
	formatQuotaPlanName,
	formatResetCountdown,
	formatResetCountdownLocalized,
	formatValueHistoryTooltipDate,
	formatWindowAmount,
	formatWindowAmountLocalized,
	getQuotaAuthSourceLabelKey,
	getQuotaSnapshotState,
	getQuotaStateMeta,
	isActiveQuotaSnapshot,
	isAttentionQuotaSnapshot,
	isDetectedQuotaSnapshot,
	isQuotaUnavailable,
	localizeExtraUsageLabel,
	localizeQuotaUnit,
	localizeQuotaWindowLabel,
	normalizeQuotaFilterTab,
	QUOTA_PROVIDER_META,
	quotaChartRows,
	quotaHistoryBounds,
	quotaHistoryTicks,
	sanitizeDiagnosticDetail,
	sortQuotaSnapshots,
	sortQuotaWindows,
	type TranslateFn,
} from "../../../app/components/quota-format";
import { formatBucketTooltipLabelFor } from "../../../app/lib/date-locale";
import i18n, { LOCALE_RESOURCES } from "../../../app/lib/i18n";

function fixedT(locale: "en" | "zh-CN"): TranslateFn {
	return i18n.getFixedT(locale) as unknown as TranslateFn;
}

function makeWindow(overrides: Partial<QuotaWindow> = {}): QuotaWindow {
	return {
		id: "five_hour",
		label: "5-hour session",
		usedPercent: 32,
		remainingPercent: 68,
		windowMinutes: 300,
		resetsAt: 1_750_000_000_000,
		resetDescription: null,
		usedAmount: null,
		limitAmount: null,
		unit: null,
		isPrimary: true,
		paceExpectedPercent: 30,
		...overrides,
	};
}

function makeSnapshot(
	overrides: Partial<QuotaProviderSnapshot> = {},
): QuotaProviderSnapshot {
	return {
		providerId: "claude",
		accountKey: "",
		displayName: "Claude",
		harnessId: "claude",
		credentialStatus: "valid",
		fetchStatus: "ok",
		authSource: "keychain",
		planName: "Max",
		accountLabel: null,
		windows: [makeWindow()],
		extraUsage: null,
		resetCreditsCount: null,
		errorCode: null,
		errorMessage: null,
		fetchedAt: 1_749_990_000_000,
		lastValidAt: 1_749_990_000_000,
		stale: false,
		...overrides,
	};
}

describe("quota-format helpers", () => {
	test("formatResetCountdown and formatResetCountdownLocalized handle all durations cleanly", () => {
		const now = 1_750_000_000_000;
		const tEn = fixedT("en");
		const tZh = fixedT("zh-CN");

		expect(formatResetCountdown(null, now)).toBeNull();
		expect(formatResetCountdown(now - 1000, now)).toBeNull();
		expect(formatResetCountdown(now, now)).toBeNull();
		expect(formatResetCountdown(now + 25_000, now)).toBe("1m");
		expect(formatResetCountdown(now + 17 * 60_000, now)).toBe("17m");
		expect(formatResetCountdown(now + 120 * 60_000, now)).toBe("2h");
		expect(formatResetCountdown(now + 135 * 60_000, now)).toBe("2h 15m");
		expect(formatResetCountdown(now + 48 * 3_600_000, now)).toBe("2d");
		expect(formatResetCountdown(now + 48 * 3_600_000 + 12 * 60_000, now)).toBe(
			"2d 12m",
		);
		expect(formatResetCountdown(now + 52 * 3_600_000, now)).toBe("2d 4h");

		expect(formatResetCountdownLocalized(tZh, now + 25_000, now)).toBe(
			"1 分钟",
		);
		expect(
			formatResetCountdownLocalized(tZh, now + (3 * 60 + 8) * 60_000, now),
		).toBe("3 小时 8 分钟");
		expect(formatResetCountdownLocalized(tZh, now + 52 * 3_600_000, now)).toBe(
			"2 天 4 小时",
		);
		expect(
			formatResetCountdownLocalized(tEn, now + (3 * 60 + 8) * 60_000, now),
		).toBe("3h 8m");
	});

	test("localizeQuotaWindowLabel maps standard, dynamic, and group windows across locales", () => {
		const tEn = fixedT("en");
		const tZh = fixedT("zh-CN");

		expect(
			localizeQuotaWindowLabel(
				tZh,
				makeWindow({ id: "five_hour", label: "5-hour session" }),
			),
		).toBe("5 小时会话");
		expect(
			localizeQuotaWindowLabel(
				tZh,
				makeWindow({ id: "custom", label: "3-hour session" }),
			),
		).toBe("3 小时会话");
		expect(
			localizeQuotaWindowLabel(
				tZh,
				makeWindow({ id: "weekly", label: "Weekly" }),
			),
		).toBe("每周限额");
		expect(
			localizeQuotaWindowLabel(
				tZh,
				makeWindow({ id: "seven_day_opus", label: "Weekly Opus" }),
			),
		).toBe("每周 Opus");
		expect(
			localizeQuotaWindowLabel(
				tZh,
				makeWindow({ id: "monthly_credits", label: "Monthly credits" }),
			),
		).toBe("月度额度");
		expect(
			localizeQuotaWindowLabel(
				tZh,
				makeWindow({ id: "ag_gemini_5h", label: "Gemini 5-hour" }),
			),
		).toBe("Gemini 5 小时");
		expect(
			localizeQuotaWindowLabel(
				tZh,
				makeWindow({ id: "ag_claude_wk", label: "Claude/GPT weekly" }),
			),
		).toBe("Claude/GPT 每周");
		expect(
			localizeQuotaWindowLabel(
				tEn,
				makeWindow({ id: "ag_claude_wk", label: "Claude & GPT (Weekly)" }),
			),
		).toBe("Claude/GPT (Weekly)");
	});

	test("localizeQuotaUnit, localizeExtraUsageLabel, and formatQuotaPlanName normalize raw backend values", () => {
		const tZh = fixedT("zh-CN");
		const tEn = fixedT("en");

		expect(localizeQuotaUnit(tZh, "credits")).toBe("积分");
		expect(localizeQuotaUnit(tZh, "requests")).toBe("次请求");
		expect(localizeQuotaUnit(tZh, "predictions")).toBe("次预测");
		expect(localizeQuotaUnit(tZh, "unlimited")).toBe("不限额");
		expect(localizeQuotaUnit(tEn, "credits")).toBe("credits");

		expect(localizeExtraUsageLabel(tZh, { label: "Extra usage" })).toBe(
			"额外用量",
		);
		expect(localizeExtraUsageLabel(tZh, { label: "On-demand" })).toBe(
			"按量计费",
		);
		expect(
			localizeExtraUsageLabel(tZh, { label: "Purchased and free credits" }),
		).toBe("已购与赠送积分");

		expect(formatQuotaPlanName("plus")).toBe("Plus");
		expect(formatQuotaPlanName("individual-goat")).toBe("GOAT");
		expect(formatQuotaPlanName("google ai ultra")).toBe("Google AI Ultra");
		expect(formatQuotaPlanName("individual-pro")).toBe("Pro");
		expect(formatQuotaPlanName("Unknown")).toBeNull();
		expect(formatQuotaPlanName("  ")).toBeNull();
	});

	test("classifyQuotaPace categorizes ahead, on_track, over_pace, and unmeasured cases", () => {
		expect(classifyQuotaPace(null, 40)).toBeNull();
		expect(classifyQuotaPace(40, null)).toBeNull();
		expect(classifyQuotaPace(20, 40)).toBe("ahead");
		expect(classifyQuotaPace(36, 40)).toBe("on_track");
		expect(classifyQuotaPace(45, 40)).toBe("on_track");
		expect(classifyQuotaPace(46, 40)).toBe("over_pace");
	});

	test("getQuotaSnapshotState and isQuotaUnavailable distinguish healthy, stale, and unavailable states honestly", () => {
		const healthy = makeSnapshot();
		expect(getQuotaSnapshotState(healthy)).toBe("healthy");
		expect(isQuotaUnavailable(healthy)).toBe(false);

		const staleWithWindows = makeSnapshot({
			fetchStatus: "rate_limited",
			stale: true,
			windows: [makeWindow()],
		});
		expect(getQuotaSnapshotState(staleWithWindows)).toBe("stale");
		expect(isQuotaUnavailable(staleWithWindows)).toBe(false);

		const missing = makeSnapshot({
			credentialStatus: "missing",
			fetchStatus: "not_configured",
			authSource: "none",
			windows: [],
		});
		expect(getQuotaSnapshotState(missing)).toBe("missing");
		expect(isQuotaUnavailable(missing)).toBe(true);

		const expired = makeSnapshot({
			credentialStatus: "expired",
			fetchStatus: "error",
			windows: [],
		});
		expect(getQuotaSnapshotState(expired)).toBe("expired");
		expect(isQuotaUnavailable(expired)).toBe(true);

		const discontinued = makeSnapshot({
			providerId: "gemini",
			credentialStatus: "discontinued",
			fetchStatus: "unavailable",
			windows: [],
		});
		expect(getQuotaSnapshotState(discontinued)).toBe("discontinued");
		expect(isQuotaUnavailable(discontinued)).toBe(true);

		const rateLimitedEmpty = makeSnapshot({
			credentialStatus: "valid",
			fetchStatus: "rate_limited",
			windows: [],
		});
		expect(getQuotaSnapshotState(rateLimitedEmpty)).toBe("rate_limited");
		expect(isQuotaUnavailable(rateLimitedEmpty)).toBe(true);

		const refreshPending = makeSnapshot({
			credentialStatus: "refresh_pending",
			fetchStatus: "unavailable",
			windows: [],
		});
		expect(getQuotaSnapshotState(refreshPending)).toBe("refresh_pending");

		const parseError = makeSnapshot({
			credentialStatus: "parse_error",
			fetchStatus: "error",
			windows: [],
		});
		expect(getQuotaSnapshotState(parseError)).toBe("error");
	});

	test("sortQuotaWindows prioritizes standard windows and preserves multi-group adapter order", () => {
		const sorted = sortQuotaWindows([
			makeWindow({ id: "credits", label: "Credits", isPrimary: false }),
			makeWindow({ id: "seven_day", label: "Weekly", isPrimary: false }),
			makeWindow({
				id: "five_hour",
				label: "5-hour session",
				isPrimary: true,
			}),
			makeWindow({
				id: "seven_day_opus",
				label: "Weekly Opus",
				isPrimary: false,
			}),
		]);

		expect(sorted.map((item) => item.id)).toEqual([
			"five_hour",
			"seven_day",
			"seven_day_opus",
			"credits",
		]);

		const antigravityGrouped = sortQuotaWindows([
			makeWindow({
				id: "gemini_5h",
				label: "Gemini (5h)",
				windowMinutes: 300,
				isPrimary: true,
			}),
			makeWindow({
				id: "gemini_weekly",
				label: "Gemini (Weekly)",
				windowMinutes: 10_080,
				isPrimary: false,
			}),
			makeWindow({
				id: "3p_5h",
				label: "Claude & GPT (5h)",
				windowMinutes: 300,
				isPrimary: false,
			}),
			makeWindow({
				id: "3p_weekly",
				label: "Claude & GPT (Weekly)",
				windowMinutes: 10_080,
				isPrimary: false,
			}),
		]);

		expect(antigravityGrouped.map((item) => item.id)).toEqual([
			"gemini_5h",
			"gemini_weekly",
			"3p_5h",
			"3p_weekly",
		]);
	});

	test("filterQuotaSnapshots, detection helpers, search, and normalizeQuotaFilterTab work cleanly", () => {
		expect(normalizeQuotaFilterTab("all")).toBe("all");
		expect(normalizeQuotaFilterTab("active")).toBe("active");
		expect(normalizeQuotaFilterTab("attention")).toBe("attention");
		expect(normalizeQuotaFilterTab("builtin")).toBe("all");
		expect(normalizeQuotaFilterTab("configured")).toBe("all");
		expect(normalizeQuotaFilterTab(null)).toBe("all");

		const zaiSnap = makeSnapshot({
			providerId: "zai",
			displayName: "Z.AI",
			authSource: "manual_config",
			accountLabel: "dev@example.com",
			windows: [makeWindow()],
		});
		const claudeSnap = makeSnapshot({
			providerId: "claude",
			displayName: "Claude",
			authSource: "keychain",
			stale: true,
			fetchStatus: "rate_limited",
			windows: [makeWindow()],
		});
		const cursorExpired = makeSnapshot({
			providerId: "cursor",
			displayName: "Cursor",
			authSource: "local_db",
			credentialStatus: "expired",
			fetchStatus: "error",
			windows: [],
		});
		const codexMissing = makeSnapshot({
			providerId: "codex",
			displayName: "Codex",
			authSource: "none",
			credentialStatus: "missing",
			fetchStatus: "not_configured",
			windows: [],
		});
		const disabledSnap = makeSnapshot({
			providerId: "minimax",
			displayName: "MiniMax",
			authSource: "manual_config",
			windows: [makeWindow()],
		});
		const snapshots: QuotaProviderSnapshot[] = [
			zaiSnap,
			claudeSnap,
			cursorExpired,
			codexMissing,
			disabledSnap,
		];
		const configs: QuotaProviderConfig[] = [
			{ providerId: "zai", enabled: true, hasManualKey: true, region: "cn" },
			{ providerId: "claude", enabled: true, hasManualKey: false },
			{ providerId: "cursor", enabled: true, hasManualKey: false },
			{ providerId: "codex", enabled: true, hasManualKey: false },
			{ providerId: "minimax", enabled: false, hasManualKey: true },
		];

		expect(isDetectedQuotaSnapshot(codexMissing)).toBe(false);
		expect(isDetectedQuotaSnapshot(cursorExpired)).toBe(true);
		expect(isActiveQuotaSnapshot(zaiSnap)).toBe(true);
		expect(isActiveQuotaSnapshot(cursorExpired)).toBe(false);
		expect(isAttentionQuotaSnapshot(zaiSnap)).toBe(false);
		expect(isAttentionQuotaSnapshot(claudeSnap)).toBe(true);
		expect(isAttentionQuotaSnapshot(cursorExpired)).toBe(true);

		expect(
			filterQuotaSnapshots(snapshots, configs, "all").map((s) => s.providerId),
		).toEqual(["zai", "claude", "cursor"]);

		expect(
			filterQuotaSnapshots(snapshots, configs, "active").map(
				(s) => s.providerId,
			),
		).toEqual(["zai", "claude"]);

		expect(
			filterQuotaSnapshots(snapshots, configs, "attention").map(
				(s) => s.providerId,
			),
		).toEqual(["claude", "cursor"]);

		expect(
			filterQuotaSnapshots(snapshots, configs, "all", "dev@example").map(
				(s) => s.providerId,
			),
		).toEqual(["zai"]);

		const sorted = sortQuotaSnapshots([cursorExpired, zaiSnap, claudeSnap]);
		expect(sorted.map((s) => s.providerId)).toEqual([
			"claude",
			"zai",
			"cursor",
		]);

		const healthyClaude = makeSnapshot({
			...claudeSnap,
			stale: false,
			fetchStatus: "ok",
		});
		expect(
			sortQuotaSnapshots([cursorExpired, zaiSnap, healthyClaude]).map(
				(s) => s.providerId,
			),
		).toEqual(["claude", "zai", "cursor"]);
	});

	test("QUOTA_PROVIDER_META defines accurate display names, regions, and manual key support", () => {
		expect(QUOTA_PROVIDER_META.zai.displayName).toBe("Z.AI");
		expect(QUOTA_PROVIDER_META.kimi.displayName).toBe("Kimi Code");
		expect(QUOTA_PROVIDER_META.factory.displayName).toBe("Factory Droid");
		expect(QUOTA_PROVIDER_META.zed.displayName).toBe("Zed AI");
		expect(QUOTA_PROVIDER_META.alibaba.displayName).toBe("Alibaba Cloud");
		expect(QUOTA_PROVIDER_META.augment.displayName).toBe("Augment Code");

		expect(QUOTA_PROVIDER_META.kimi.supportedRegions).toEqual(["global", "cn"]);
		expect(QUOTA_PROVIDER_META.zai.supportedRegions).toEqual(["global", "cn"]);
		expect(QUOTA_PROVIDER_META.alibaba.supportedRegions).toEqual([
			"global",
			"cn",
			"sgp",
		]);
		expect(QUOTA_PROVIDER_META.qwencloud.supportedRegions).toEqual([
			"global",
			"cn",
			"sgp",
		]);

		expect(QUOTA_PROVIDER_META.cursor.supportsManualKey).toBe(true);
		expect(QUOTA_PROVIDER_META.commandcode.supportsManualKey).toBe(true);
		expect(QUOTA_PROVIDER_META.zed.supportsManualKey).toBe(true);
	});

	test("formatWindowAmountLocalized and formatExtraUsageValueLocalized avoid dangling 0 and format units properly", () => {
		const tZh = fixedT("zh-CN");
		const tEn = fixedT("en");

		expect(
			formatWindowAmount(
				makeWindow({ usedAmount: 12.5, limitAmount: 50, unit: "credits" }),
			),
		).toBe("12.5 / 50 credits");
		expect(
			formatWindowAmountLocalized(
				tZh,
				makeWindow({ usedAmount: 33.18, limitAmount: 70, unit: "USD" }),
			),
		).toBe("$33.18 / $70.00");
		expect(
			formatWindowAmountLocalized(
				tZh,
				makeWindow({ usedAmount: 36.82, limitAmount: null, unit: "credits" }),
			),
		).toBe("36.82 积分");
		expect(
			formatWindowAmountLocalized(
				tZh,
				makeWindow({
					usedPercent: null,
					remainingPercent: null,
					usedAmount: 0,
					limitAmount: null,
					unit: null,
				}),
			),
		).toBeNull();
		expect(
			formatWindowAmountLocalized(
				tZh,
				makeWindow({
					usedPercent: null,
					remainingPercent: null,
					unit: "unlimited",
				}),
			),
		).toBe("不限额");

		const creditsExtra: QuotaExtraUsage = {
			enabled: true,
			usedAmount: null,
			limitAmount: null,
			remainingAmount: 36.82,
			currency: null,
			unit: "credits",
			label: "Purchased and free credits",
		};
		expect(formatExtraUsageValueLocalized(tZh, creditsExtra)).toBe(
			"36.82 积分",
		);
		expect(formatExtraUsageValueLocalized(tEn, creditsExtra)).toBe(
			"36.82 credits",
		);

		const usdExtra: QuotaExtraUsage = {
			enabled: true,
			usedAmount: 12.5,
			limitAmount: 50,
			remainingAmount: null,
			currency: "USD",
			unit: "USD",
			label: "Extra usage",
		};
		expect(formatExtraUsageValueLocalized(tZh, usdExtra)).toBe(
			"$12.50 / $50.00",
		);

		const unlimitedExtra: QuotaExtraUsage = {
			enabled: true,
			usedAmount: null,
			limitAmount: null,
			remainingAmount: null,
			currency: null,
			unit: "unlimited",
			label: "Credits",
		};
		expect(formatExtraUsageValueLocalized(tEn, unlimitedExtra)).toBe(
			"Unlimited",
		);
	});
	test("asynchronous polls preserve steps without bridging multi-hour outages", () => {
		const result = quotaChartRows(
			[
				{ capturedAt: 0, a: 80 },
				{ capturedAt: 4000, b: 50 },
				{ capturedAt: 5000, a: 60 },
				{ capturedAt: 4 * 3_600_000, a: 30 },
			],
			["a", "b"],
		);
		expect(result.map((row) => row.a)).toEqual([80, 80, 60, undefined, 30]);
		expect(result.map((row) => row.b)).toEqual([
			undefined,
			50,
			undefined,
			undefined,
			undefined,
		]);
	});
	test("CodexBar hourly imports with 61-125 minute gaps stay continuous while multi-hour outages break", () => {
		const min = 60_000;
		const rows = [
			{ capturedAt: 0, codexbar: 100 },
			{ capturedAt: 61 * min, codexbar: 92 },
			{ capturedAt: 186 * min, codexbar: 78 }, // +125m gap
			{ capturedAt: 266 * min, codexbar: 70 }, // +80m gap
			{ capturedAt: 447 * min, codexbar: 95 }, // +181m (3h+) outage
		];
		const result = quotaChartRows(rows, ["codexbar"]);
		expect(result.map((row) => row.codexbar)).toEqual([
			100,
			92,
			78,
			70,
			undefined,
			95,
		]);
		expect(rows.map((row) => row.codexbar)).toEqual([100, 92, 78, 70, 95]);

		const staggered = quotaChartRows(
			[
				{ capturedAt: 0, a: 90 },
				{ capturedAt: 65 * min, b: 80 },
				{ capturedAt: 125 * min, a: 70 },
				{ capturedAt: 320 * min, a: 50 }, // +195m outage for a
			],
			["a", "b"],
		);
		expect(staggered.map((row) => row.a)).toEqual([90, 90, 70, undefined, 50]);
		expect(staggered.map((row) => row.b)).toEqual([
			undefined,
			80,
			undefined,
			undefined,
			undefined,
		]);
	});
	test("buildValueTrendChartData isolates incompatible cadences and filters null multipliers", () => {
		const tEn = fixedT("en");
		const base = 1_750_000_000_000;
		const hour = 3_600_000;
		const makePoint = (
			overrides: Partial<QuotaValueHistoryPoint>,
		): QuotaValueHistoryPoint => ({
			timestamp: base,
			resetsAt: base + 5 * hour,
			windowId: "five_hour",
			windowLabel: "5-hour session",
			cadence: "five_hour",
			poolKey: "default",
			deltaPercent: 40,
			impliedCapacityUsd: 15,
			impliedMonthlyUsd: 2160,
			impliedPlanMultiplier: 10.8,
			tokens: 1_000_000,
			requests: 20,
			sessions: 2,
			...overrides,
		});

		const history: QuotaValueHistoryPoint[] = [
			makePoint({
				timestamp: base + 1 * hour,
				windowId: "five_hour",
				windowLabel: "5-hour session",
				cadence: "five_hour",
				impliedCapacityUsd: 15,
				impliedPlanMultiplier: 10.8,
			}),
			makePoint({
				timestamp: base + 6 * hour,
				windowId: "five_hour",
				windowLabel: "5-hour session",
				cadence: "five_hour",
				impliedCapacityUsd: 18,
				impliedPlanMultiplier: 12.96,
			}),
			makePoint({
				timestamp: base + 24 * hour,
				windowId: "seven_day",
				windowLabel: "Weekly",
				cadence: "weekly",
				impliedCapacityUsd: 150,
				impliedPlanMultiplier: 3.21,
			}),
			makePoint({
				timestamp: base + 24 * hour,
				windowId: "seven_day_opus",
				windowLabel: "Weekly Opus",
				cadence: "weekly",
				impliedCapacityUsd: 42,
				impliedMonthlyUsd: null,
				impliedPlanMultiplier: null,
			}),
			makePoint({
				timestamp: base + 192 * hour,
				windowId: "seven_day",
				windowLabel: "Weekly",
				cadence: "weekly",
				impliedCapacityUsd: 165,
				impliedPlanMultiplier: 3.54,
			}),
			makePoint({
				timestamp: base + 192 * hour,
				windowId: "seven_day_opus",
				windowLabel: "Weekly Opus",
				cadence: "weekly",
				impliedCapacityUsd: 48,
				impliedMonthlyUsd: null,
				impliedPlanMultiplier: null,
			}),
		];

		// Capacity mode prefers bindingCadence ("weekly") when plottable and never mixes 5h on the same axis.
		const weeklyCap = buildValueTrendChartData({
			report: {
				history,
				monthlyPriceUsd: 200,
				bindingCadence: "weekly",
			},
			metric: "capacity",
			selectedCadence: null,
			t: tEn,
		});
		expect(weeklyCap.availableCadences).toEqual(["five_hour", "weekly"]);
		expect(weeklyCap.effectiveCadence).toBe("weekly");
		expect(weeklyCap.seriesMeta.map((s) => s.key)).toEqual([
			"seven_day",
			"seven_day_opus",
		]);
		expect(weeklyCap.rows).toEqual([
			{
				timestamp: base + 24 * hour,
				seven_day: 150,
				seven_day_opus: 42,
			},
			{
				timestamp: base + 192 * hour,
				seven_day: 165,
				seven_day_opus: 48,
			},
		]);

		// Selecting 5h shows only 5h series on its own scale.
		const fiveHourCap = buildValueTrendChartData({
			report: {
				history,
				monthlyPriceUsd: 200,
				bindingCadence: "weekly",
			},
			metric: "capacity",
			selectedCadence: "five_hour",
			t: tEn,
		});
		expect(fiveHourCap.effectiveCadence).toBe("five_hour");
		expect(fiveHourCap.seriesMeta.map((s) => s.key)).toEqual(["five_hour"]);
		expect(fiveHourCap.rows).toEqual([
			{ timestamp: base + 1 * hour, five_hour: 15 },
			{ timestamp: base + 6 * hour, five_hour: 18 },
		]);

		// Multiplier mode drops sub-windows with null impliedPlanMultiplier.
		const weeklyMult = buildValueTrendChartData({
			report: {
				history,
				monthlyPriceUsd: 200,
				bindingCadence: "weekly",
			},
			metric: "multiplier",
			selectedCadence: "weekly",
			t: tEn,
		});
		expect(weeklyMult.effectiveMetric).toBe("multiplier");
		expect(weeklyMult.seriesMeta.map((s) => s.key)).toEqual(["seven_day"]);
		expect(weeklyMult.rows).toEqual([
			{ timestamp: base + 24 * hour, seven_day: 3.21 },
			{ timestamp: base + 192 * hour, seven_day: 3.54 },
		]);

		// When a cadence only has null multipliers (sub-windows only), multiplier mode drops that cadence.
		const subWindowOnlyWeekly = history.filter(
			(pt) => pt.windowId !== "seven_day",
		);
		const fallbackFromSubWindowOnly = buildValueTrendChartData({
			report: {
				history: subWindowOnlyWeekly,
				monthlyPriceUsd: 200,
				bindingCadence: "weekly",
			},
			metric: "multiplier",
			selectedCadence: "weekly",
			t: tEn,
		});
		expect(fallbackFromSubWindowOnly.availableCadences).toEqual(["five_hour"]);
		expect(fallbackFromSubWindowOnly.effectiveCadence).toBe("five_hour");
		expect(fallbackFromSubWindowOnly.seriesMeta.map((s) => s.key)).toEqual([
			"five_hour",
		]);

		// When bindingCadence has < 2 timestamps, auto-pick falls back to a plottable cadence.
		const oneWeeklyPoint = history.filter(
			(pt) => pt.cadence === "five_hour" || pt.timestamp === base + 24 * hour,
		);
		const autoPlottable = buildValueTrendChartData({
			report: {
				history: oneWeeklyPoint,
				monthlyPriceUsd: 200,
				bindingCadence: "weekly",
			},
			metric: "capacity",
			selectedCadence: null,
			t: tEn,
		});
		expect(autoPlottable.availableCadences).toEqual(["five_hour", "weekly"]);
		expect(autoPlottable.effectiveCadence).toBe("five_hour");
		expect(autoPlottable.rows.length).toBe(2);

		// Missing price forces multiplier back to capacity.
		const noPrice = buildValueTrendChartData({
			report: {
				history,
				monthlyPriceUsd: null,
				bindingCadence: "five_hour",
			},
			metric: "multiplier",
			selectedCadence: null,
			t: tEn,
		});
		expect(noPrice.hasMultiplierPoints).toBe(false);
		expect(noPrice.effectiveMetric).toBe("capacity");
		expect(noPrice.effectiveCadence).toBe("five_hour");

		// Even with a price, if history has zero finite impliedPlanMultiplier points, gate multiplier back to capacity.
		const priceWithoutMultipliers = buildValueTrendChartData({
			report: {
				history: history.map((pt) => ({
					...pt,
					impliedMonthlyUsd: null,
					impliedPlanMultiplier: null,
				})),
				monthlyPriceUsd: 200,
				bindingCadence: "weekly",
			},
			metric: "multiplier",
			selectedCadence: null,
			t: tEn,
		});
		expect(priceWithoutMultipliers.hasMultiplierPoints).toBe(false);
		expect(priceWithoutMultipliers.effectiveMetric).toBe("capacity");
		expect(priceWithoutMultipliers.effectiveCadence).toBe("weekly");
		expect(priceWithoutMultipliers.rows.length).toBe(2);

		// Preserves per-series dominantModel on ValueTrendChartRow only when present.
		const withModels = buildValueTrendChartData({
			report: {
				history: [
					makePoint({
						timestamp: Date.UTC(2026, 9, 5, 0, 0, 0),
						windowId: "seven_day",
						windowLabel: "Weekly",
						cadence: "weekly",
						impliedCapacityUsd: 90,
						impliedPlanMultiplier: 4.5,
						dominantModel: "GPT-6.1 Sol",
					}),
					makePoint({
						timestamp: Date.UTC(2026, 9, 5, 0, 0, 0),
						windowId: "gemini_weekly",
						windowLabel: "Gemini (Weekly)",
						cadence: "weekly",
						impliedCapacityUsd: 120,
						impliedPlanMultiplier: null,
						dominantModel: "Gemini 4 Neon",
					}),
					makePoint({
						timestamp: Date.UTC(2026, 9, 12, 0, 0, 0),
						windowId: "seven_day",
						windowLabel: "Weekly",
						cadence: "weekly",
						impliedCapacityUsd: 210,
						impliedPlanMultiplier: 10.5,
						dominantModel: "  GPT-6.3 Astra  ",
					}),
					makePoint({
						timestamp: Date.UTC(2026, 9, 12, 0, 0, 0),
						windowId: "gemini_weekly",
						windowLabel: "Gemini (Weekly)",
						cadence: "weekly",
						impliedCapacityUsd: 115,
						impliedPlanMultiplier: null,
						dominantModel: "   ",
					}),
				],
				monthlyPriceUsd: 20,
				bindingCadence: "weekly",
			},
			metric: "capacity",
			selectedCadence: null,
			t: tEn,
		});
		expect(withModels.rows).toEqual([
			{
				timestamp: Date.UTC(2026, 9, 5, 0, 0, 0),
				seven_day: 90,
				gemini_weekly: 120,
				dominantModels: {
					seven_day: "GPT-6.1 Sol",
					gemini_weekly: "Gemini 4 Neon",
				},
			},
			{
				timestamp: Date.UTC(2026, 9, 12, 0, 0, 0),
				seven_day: 210,
				gemini_weekly: 115,
				dominantModels: {
					seven_day: "GPT-6.3 Astra",
				},
			},
		]);
	});

	test("formatValueHistoryTooltipDate matches cadence for calendar buckets and point timestamps", () => {
		const mondayUtc = Date.UTC(2026, 9, 5, 0, 0, 0);
		const firstOfMonthUtc = Date.UTC(2026, 9, 1, 0, 0, 0);
		const cycleEndMs = Date.UTC(2026, 9, 5, 14, 30, 0);

		for (const locale of ["en", "zh-CN"] as const) {
			const expectedWeek = formatBucketTooltipLabelFor(
				new Date(2026, 9, 5).getTime(),
				"week",
				locale,
			);
			const expectedMonth = formatBucketTooltipLabelFor(
				new Date(2026, 9, 1).getTime(),
				"month",
				locale,
			);
			const expectedDay = formatBucketTooltipLabelFor(
				new Date(2026, 9, 5).getTime(),
				"day",
				locale,
			);
			const expectedHour = formatBucketTooltipLabelFor(
				cycleEndMs,
				"hour",
				locale,
			);

			expect(formatValueHistoryTooltipDate(mondayUtc, "weekly", locale)).toBe(
				expectedWeek,
			);
			expect(
				formatValueHistoryTooltipDate(firstOfMonthUtc, "monthly", locale),
			).toBe(expectedMonth);
			expect(formatValueHistoryTooltipDate(mondayUtc, "daily", locale)).toBe(
				expectedDay,
			);
			expect(
				formatValueHistoryTooltipDate(cycleEndMs, "five_hour", locale),
			).toBe(expectedHour);
			expect(formatValueHistoryTooltipDate(cycleEndMs, null, locale)).toBe(
				expectedHour,
			);
		}
		expect(formatValueHistoryTooltipDate(Number.NaN, "weekly", "en")).toBe("");
	});
	test("quota history uses local midnight ticks and excludes the next day", () => {
		const from = new Date(2026, 6, 12, 0).getTime();
		const until = new Date(2026, 6, 19, 0).getTime();
		const now = until + 60000;
		expect(quotaHistoryBounds({ key: "custom", from, until }, now)).toEqual({
			from,
			until: until - 1,
		});
		expect(quotaHistoryBounds({ key: "7d", from, until }, now).until).toBe(now);
		expect(quotaHistoryTicks(from, until - 1)).toEqual(
			Array.from({ length: 7 }, (_, i) => new Date(2026, 6, 12 + i).getTime()),
		);
	});
	test("sanitizeDiagnosticDetail strips forbidden punctuation and formats cleanly", () => {
		expect(sanitizeDiagnosticDetail(null, null)).toBeNull();
		expect(
			sanitizeDiagnosticDetail("http_401", "Unauthorized; token expired"),
		).toBe("Unauthorized, token expired (http_401)");
	});

	test("all formatted outputs, metadata, and resolved state/auth i18n keys contain zero forbidden punctuation", () => {
		const forbidden = /[\u00b7;；|•]/u;

		for (const meta of Object.values(QUOTA_PROVIDER_META)) {
			expect(forbidden.test(meta.displayName)).toBe(false);
			expect(forbidden.test(meta.shortLabel)).toBe(false);
		}

		const countdown = formatResetCountdown(
			1_750_005_400_000,
			1_750_000_000_000,
		);
		expect(countdown).not.toBeNull();
		expect(forbidden.test(countdown as string)).toBe(false);

		const amount = formatWindowAmount(
			makeWindow({ usedAmount: 5, limitAmount: 20, unit: "credits" }),
		);
		expect(amount).not.toBeNull();
		expect(forbidden.test(amount as string)).toBe(false);

		const states = [
			"healthy",
			"stale",
			"missing",
			"expired",
			"refresh_pending",
			"discontinued",
			"rate_limited",
			"unavailable",
			"error",
		] as const;
		const authSources = [
			"credential_file",
			"keychain",
			"env_var",
			"cli_probe",
			"local_rpc",
			"local_db",
			"manual_config",
			"none",
		] as const;

		for (const catalog of Object.values(LOCALE_RESOURCES)) {
			for (const state of states) {
				const meta = getQuotaStateMeta(state);
				expect(forbidden.test(catalog[meta.labelKey])).toBe(false);
				expect(forbidden.test(catalog[meta.hintKey])).toBe(false);
			}
			for (const source of authSources) {
				const key = getQuotaAuthSourceLabelKey(source);
				expect(forbidden.test(catalog[key])).toBe(false);
			}
			for (const key of [
				"quotas.codexBarStatusFailed",
				"quotas.confirmClearCodexBar",
				"sessions.exportSuccessFiles",
				"sessions.exportSuccessFiles_one",
				"sessions.exportSuccessFiles_other",
				"sessions.exportSuccessFilesWithSubagents",
				"sessions.exportSuccessFilesWithSubagents_one",
				"sessions.exportSuccessFilesWithSubagents_other",
			] as const) {
				expect(forbidden.test(catalog[key])).toBe(false);
			}
		}
	});
});
