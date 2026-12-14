import { describe, expect, test } from "bun:test";
import {
	inferPlanMonthlyPriceUsd,
	resolveSubscriptionMonthlyPrice,
} from "@shared/quota-plans";
import type { QuotaHistorySeries, QuotaWindow } from "@shared/types";
import {
	buildProviderValueReport,
	buildValueHistory,
	computeImpliedMonthlyUsd,
	computeMetricDistribution,
	extractWindowObservations,
	mergeCapacityObservations,
	type UsageCorrelationRecord,
} from "../../../src/quotas/value";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

describe("quota plan pricing resolution", () => {
	test("infers known plan prices and handles underscore free plans", () => {
		expect(inferPlanMonthlyPriceUsd("codex", "plus")).toBe(20);
		expect(inferPlanMonthlyPriceUsd("codex", "Pro")).toBe(200);
		expect(inferPlanMonthlyPriceUsd("claude", "max_20x")).toBe(200);
		expect(inferPlanMonthlyPriceUsd("claude", "max_5x")).toBe(100);
		expect(inferPlanMonthlyPriceUsd("zed", "zed_free")).toBe(0);
		expect(inferPlanMonthlyPriceUsd("zed", "zed_pro")).toBe(20);
		expect(inferPlanMonthlyPriceUsd("zed", "zed-pro")).toBe(20);
		expect(inferPlanMonthlyPriceUsd("zed", "Zed Pro")).toBe(20);
		expect(inferPlanMonthlyPriceUsd("antigravity", null)).toBeNull();
		expect(inferPlanMonthlyPriceUsd("commandcode", "individual-go")).toBe(1);
		expect(inferPlanMonthlyPriceUsd("commandcode", "individual-goat")).toBe(10);
		expect(inferPlanMonthlyPriceUsd("commandcode", "individual-pro")).toBe(20);
		expect(inferPlanMonthlyPriceUsd("commandcode", "individual-max")).toBe(100);
		expect(inferPlanMonthlyPriceUsd("commandcode", "individual-ultra")).toBe(
			200,
		);
	});

	test("prefers user monthly price override over inferred default", () => {
		const overridden = resolveSubscriptionMonthlyPrice("codex", "plus", 16);
		expect(overridden).toEqual({
			monthlyPriceUsd: 16,
			priceSource: "user",
			inferredMonthlyPriceUsd: 20,
		});

		const fallback = resolveSubscriptionMonthlyPrice("codex", "plus", null);
		expect(fallback).toEqual({
			monthlyPriceUsd: 20,
			priceSource: "plan_default",
			inferredMonthlyPriceUsd: 20,
		});
	});
});

describe("quota capacity and multiplier estimation", () => {
	test("computes accurate distributions including quartiles", () => {
		const dist = computeMetricDistribution([10, 20, 30, 40, 50]);
		expect(dist.sampleCount).toBe(5);
		expect(dist.mean).toBe(30);
		expect(dist.median).toBe(30);
		expect(dist.p25).toBe(20);
		expect(dist.p75).toBe(40);
		expect(dist.min).toBe(10);
		expect(dist.max).toBe(50);
	});

	test("extracts fresh and mid-window cycles while ignoring idle and zero-usage cycles", () => {
		const t0 = Date.UTC(2026, 5, 1, 10, 0, 0);
		const resets1 = t0 + 5 * HOUR_MS;
		const resets2 = resets1 + 5 * HOUR_MS;
		const resets3 = resets2 + 5 * HOUR_MS;

		const series: QuotaHistorySeries = {
			providerId: "codex",
			windowId: "primary",
			windowLabel: "5-hour session",
			points: [
				// Cycle 1: fresh window, 0% -> 50% with $10 usage => $20 implied capacity
				{
					capturedAt: t0 + 5 * 60_000,
					windowId: "primary",
					usedPercent: 10,
					resetsAt: resets1,
					planName: "plus",
				},
				{
					capturedAt: t0 + 2 * HOUR_MS,
					windowId: "primary",
					usedPercent: 50,
					resetsAt: resets1,
					planName: "plus",
				},
				// Cycle 2: idle noise (2% delta) => should be ignored
				{
					capturedAt: resets1 + 30 * 60_000,
					windowId: "primary",
					usedPercent: 2,
					resetsAt: resets2,
					planName: "plus",
				},
				// Cycle 3: mid-window start (40% -> 80% = 40% delta) with $8 usage => $20 implied capacity
				{
					capturedAt: resets2 + 2 * HOUR_MS,
					windowId: "primary",
					usedPercent: 40,
					resetsAt: resets3,
					planName: "plus",
				},
				{
					capturedAt: resets2 + 4 * HOUR_MS,
					windowId: "primary",
					usedPercent: 80,
					resetsAt: resets3,
					planName: "plus",
				},
			],
		};

		const usage: UsageCorrelationRecord[] = [
			{
				timestamp: t0 + 20 * 60_000,
				model: "gpt-5",
				sessionId: "s1",
				costUsd: 6,
				hasPrice: true,
				tokens: 600_000,
			},
			{
				timestamp: t0 + 90 * 60_000,
				model: "gpt-5",
				sessionId: "s2",
				costUsd: 4,
				hasPrice: true,
				tokens: 400_000,
			},
			// Usage before cycle 3 mid-window start should NOT be counted in cycle 3
			{
				timestamp: resets2 + 1 * HOUR_MS,
				model: "gpt-5",
				sessionId: "s3",
				costUsd: 5,
				hasPrice: true,
				tokens: 500_000,
			},
			{
				timestamp: resets2 + 3 * HOUR_MS,
				model: "gpt-5",
				sessionId: "s4",
				costUsd: 8,
				hasPrice: true,
				tokens: 800_000,
			},
		];

		const observations = extractWindowObservations({
			providerId: "codex",
			series,
			sortedUsage: usage,
		});

		expect(observations).toHaveLength(2);
		expect(observations[0]?.deltaPercent).toBe(50);
		expect(observations[0]?.impliedCapacityUsd).toBeCloseTo(20, 4);
		expect(observations[0]?.impliedCapacitySessions).toBeCloseTo(4, 4);

		expect(observations[1]?.deltaPercent).toBe(40);
		expect(observations[1]?.impliedCapacityUsd).toBeCloseTo(20, 4);
		expect(observations[1]?.impliedCapacityRequests).toBeCloseTo(2.5, 4);
	});

	test("separates Antigravity Gemini and Claude/GPT pools and sums binding monthly capacities", () => {
		const t0 = Date.UTC(2026, 5, 1, 0, 0, 0);
		const weeklyReset = t0 + 7 * DAY_MS;

		const geminiSeries: QuotaHistorySeries = {
			providerId: "antigravity",
			windowId: "antigravity-quota-summary-gemini-weekly",
			windowLabel: "Gemini weekly",
			points: [
				{
					capturedAt: t0 + 60_000,
					windowId: "antigravity-quota-summary-gemini-weekly",
					usedPercent: 0,
					resetsAt: weeklyReset,
					planName: "pro",
				},
				{
					capturedAt: t0 + 3 * DAY_MS,
					windowId: "antigravity-quota-summary-gemini-weekly",
					usedPercent: 25,
					resetsAt: weeklyReset,
					planName: "pro",
				},
			],
		};

		const threePSeries: QuotaHistorySeries = {
			providerId: "antigravity",
			windowId: "antigravity-quota-summary-3p-weekly",
			windowLabel: "Claude/GPT weekly",
			points: [
				{
					capturedAt: t0 + 60_000,
					windowId: "antigravity-quota-summary-3p-weekly",
					usedPercent: 0,
					resetsAt: weeklyReset,
					planName: "pro",
				},
				{
					capturedAt: t0 + 3 * DAY_MS,
					windowId: "antigravity-quota-summary-3p-weekly",
					usedPercent: 50,
					resetsAt: weeklyReset,
					planName: "pro",
				},
			],
		};

		const usage: UsageCorrelationRecord[] = [
			{
				timestamp: t0 + DAY_MS,
				model: "Gemini 4 Hydrogen",
				sessionId: "g1",
				costUsd: 25,
				hasPrice: true,
				tokens: 1_000_000,
			},
			{
				timestamp: t0 + DAY_MS + 1000,
				model: "Claude Sonnet 5.5",
				sessionId: "c1",
				costUsd: 20,
				hasPrice: true,
				tokens: 500_000,
			},
		];

		const obs = [
			...extractWindowObservations({
				providerId: "antigravity",
				series: geminiSeries,
				sortedUsage: usage,
			}),
			...extractWindowObservations({
				providerId: "antigravity",
				series: threePSeries,
				sortedUsage: usage,
			}),
		];

		const report = buildProviderValueReport({
			providerId: "antigravity",
			accountKey: "default",
			displayName: "Antigravity",
			harnessId: "antigravity",
			planName: "pro",
			userMonthlyPriceUsd: 20,
			currentWindows: [],
			observations: obs,
			actualPeriodDays: 30,
			actualUsageUsd: 45,
			actualTokens: 1_500_000,
			actualRequests: 2,
			actualSessions: 2,
		});

		// Gemini weekly = $100/wk, 3P weekly = $40/wk => $140/wk * (30/7) = $600/mo
		expect(report.estimatedMonthlyCapacityUsd).toBeCloseTo(600, 4);
		expect(report.planMultiplier).toBeCloseTo(30, 4);
		expect(report.realizedMultiplier).toBeCloseTo(2.25, 4);
		expect(report.utilizationRatio).toBeCloseTo(45 / 600, 4);
	});

	test("uses binding weekly cap over 5h cap and prorates 90-day realized multiplier", () => {
		const t0 = Date.UTC(2026, 5, 1, 0, 0, 0);
		const windows: QuotaWindow[] = [
			{
				id: "primary",
				label: "5-hour session",
				usedPercent: 10,
				remainingPercent: 90,
				windowMinutes: 300,
				resetsAt: t0 + 5 * HOUR_MS,
				resetDescription: null,
				usedAmount: null,
				limitAmount: null,
				unit: null,
				isPrimary: true,
				paceExpectedPercent: null,
			},
			{
				id: "secondary",
				label: "Weekly",
				usedPercent: 20,
				remainingPercent: 80,
				windowMinutes: 10_080,
				resetsAt: t0 + 7 * DAY_MS,
				resetDescription: null,
				usedAmount: null,
				limitAmount: null,
				unit: null,
				isPrimary: false,
				paceExpectedPercent: null,
			},
		];

		const report = buildProviderValueReport({
			providerId: "codex",
			accountKey: "acc",
			displayName: "Codex",
			harnessId: "codex",
			planName: "plus",
			userMonthlyPriceUsd: null,
			currentWindows: windows,
			observations: [
				{
					windowId: "primary",
					windowLabel: "5-hour session",
					windowMinutes: 300,
					poolKey: "default",
					cycleStartMs: t0,
					cycleEndMs: t0 + 2 * HOUR_MS,
					resetsAt: t0 + 5 * HOUR_MS,
					startPercent: 0,
					endPercent: 50,
					deltaPercent: 50,
					usageUsd: 10,
					tokens: 1_000_000,
					requests: 100,
					sessions: 2,
					pricedRecordRatio: 1,
					impliedCapacityUsd: 20,
					impliedCapacityTokens: 2_000_000,
					impliedCapacityRequests: 200,
					impliedCapacitySessions: 4,
				},
				{
					windowId: "secondary",
					windowLabel: "Weekly",
					windowMinutes: 10_080,
					poolKey: "default",
					cycleStartMs: t0,
					cycleEndMs: t0 + 2 * DAY_MS,
					resetsAt: t0 + 7 * DAY_MS,
					startPercent: 0,
					endPercent: 50,
					deltaPercent: 50,
					usageUsd: 35,
					tokens: 3_500_000,
					requests: 350,
					sessions: 8,
					pricedRecordRatio: 1,
					impliedCapacityUsd: 70,
					impliedCapacityTokens: 7_000_000,
					impliedCapacityRequests: 700,
					impliedCapacitySessions: 16,
				},
			],
			actualPeriodDays: 90,
			actualUsageUsd: 180,
			actualTokens: 18_000_000,
			actualRequests: 1800,
			actualSessions: 40,
		});

		// Weekly $70 * (30/7) = $300/mo binds below 5h $20 * 144 = $2880/mo
		expect(report.bindingCadence).toBe("weekly");
		expect(report.estimatedMonthlyCapacityUsd).toBeCloseTo(300, 4);
		expect(report.planMultiplier).toBeCloseTo(15, 4);
		// 90 days = 3 months => $60 spend => $180 / $60 = 3.0x realized multiplier
		expect(report.realizedMultiplier).toBeCloseTo(3, 4);
		// 90 days capacity = $900 => $180 / $900 = 20%
		expect(report.utilizationRatio).toBeCloseTo(0.2, 4);
	});

	test("merges persisted and fresh observations by reset bucket keeping higher delta", () => {
		const t0 = Date.UTC(2026, 5, 1, 0, 0, 0);
		const base = {
			windowId: "primary",
			windowLabel: "5-hour session",
			windowMinutes: 300,
			poolKey: "default",
			cycleStartMs: t0,
			cycleEndMs: t0 + HOUR_MS,
			resetsAt: t0 + 5 * HOUR_MS,
			startPercent: 0,
			endPercent: 25,
			deltaPercent: 25,
			usageUsd: 5,
			tokens: 500_000,
			requests: 50,
			sessions: 1,
			pricedRecordRatio: 1,
			impliedCapacityUsd: 20,
			impliedCapacityTokens: 2_000_000,
			impliedCapacityRequests: 200,
			impliedCapacitySessions: 4,
		};
		const updated = {
			...base,
			cycleEndMs: t0 + 3 * HOUR_MS,
			endPercent: 80,
			deltaPercent: 80,
			usageUsd: 16,
		};

		const merged = mergeCapacityObservations([base], [updated]);
		expect(merged).toHaveLength(1);
		expect(merged[0]?.deltaPercent).toBe(80);
	});

	test("never extrapolates short 5h burst windows into monthly capacity or multiplier history", () => {
		const t0 = Date.UTC(2026, 5, 1, 0, 0, 0);
		expect(computeImpliedMonthlyUsd(15, "five_hour", 300)).toBeNull();
		expect(computeImpliedMonthlyUsd(15, "other", 120)).toBeNull();
		expect(computeImpliedMonthlyUsd(20, "daily", 1_440)).toBe(600);

		const report = buildProviderValueReport({
			providerId: "antigravity",
			accountKey: "default",
			displayName: "Antigravity",
			harnessId: "antigravity",
			planName: "pro",
			userMonthlyPriceUsd: 20,
			currentWindows: [],
			observations: [
				{
					windowId: "antigravity-quota-summary-gemini-5h",
					windowLabel: "Gemini 5-hour",
					windowMinutes: 300,
					poolKey: "gemini",
					cycleStartMs: t0,
					cycleEndMs: t0 + 3 * HOUR_MS,
					resetsAt: t0 + 5 * HOUR_MS,
					startPercent: 0,
					endPercent: 40,
					deltaPercent: 40,
					usageUsd: 52,
					tokens: 1_000_000,
					requests: 100,
					sessions: 2,
					pricedRecordRatio: 1,
					impliedCapacityUsd: 130,
					impliedCapacityTokens: 2_500_000,
					impliedCapacityRequests: 250,
					impliedCapacitySessions: 5,
				},
			],
			actualPeriodDays: 30,
			actualUsageUsd: 52,
			actualTokens: 1_000_000,
			actualRequests: 100,
			actualSessions: 2,
		});

		expect(report.windows[0]?.estimatedCapacityUsd).toBeCloseTo(130, 4);
		expect(report.windows[0]?.impliedMonthlyUsd).toBeNull();
		expect(report.estimatedMonthlyCapacityUsd).toBeNull();
		expect(report.planMultiplier).toBeNull();
		expect(report.history[0]?.impliedCapacityUsd).toBeCloseTo(130, 4);
		expect(report.history[0]?.impliedMonthlyUsd).toBeNull();
		expect(report.history[0]?.impliedPlanMultiplier).toBeNull();
	});

	test("filters <10% deltas and unpriced-heavy cycles while handling zero-slide anchors and micro-jitter", () => {
		const t0 = Date.UTC(2026, 5, 1, 0, 0, 0);
		const cycle1Start = t0 + 2 * HOUR_MS;
		const cycle1Reset = cycle1Start + 5 * HOUR_MS;
		const cycle2Start = cycle1Reset + HOUR_MS;
		const cycle2Reset = cycle2Start + 5 * HOUR_MS;

		const series: QuotaHistorySeries = {
			providerId: "codex",
			windowId: "primary",
			windowLabel: "5-hour session",
			points: [
				// Idle sliding resetsAt at used = 0 -> should anchor cycle 1 at cycle1Start without emitting pseudo-groups
				{
					capturedAt: cycle1Start - 45 * 60_000,
					windowId: "primary",
					usedPercent: 0,
					resetsAt: cycle1Start - 45 * 60_000 + 5 * HOUR_MS,
					planName: "plus",
				},
				{
					capturedAt: cycle1Start - 15 * 60_000,
					windowId: "primary",
					usedPercent: 0,
					resetsAt: cycle1Start - 15 * 60_000 + 5 * HOUR_MS,
					planName: "plus",
				},
				// First active poll 25 min after windowStart with 43% used -> should anchor to cycle1Start (0%)
				{
					capturedAt: cycle1Start + 25 * 60_000,
					windowId: "primary",
					usedPercent: 43,
					resetsAt: cycle1Reset,
					planName: "plus",
				},
				{
					capturedAt: cycle1Start + 4 * HOUR_MS,
					windowId: "primary",
					usedPercent: 90,
					resetsAt: cycle1Reset,
					planName: "plus",
				},
				// Cycle 2: small 8% delta (< 10%) -> should be ignored
				{
					capturedAt: cycle2Start + 30 * 60_000,
					windowId: "primary",
					usedPercent: 8,
					resetsAt: cycle2Reset,
					planName: "plus",
				},
			],
		};

		const usage: UsageCorrelationRecord[] = [
			// Usage between cycle1Start and first poll (+25m) must be included
			{
				timestamp: cycle1Start + 10 * 60_000,
				model: "gpt-5",
				sessionId: "s1",
				costUsd: 6,
				hasPrice: true,
				tokens: 500_000,
			},
			{
				timestamp: cycle1Start + 2 * HOUR_MS,
				model: "gpt-5",
				sessionId: "s1",
				costUsd: 7.5,
				hasPrice: true,
				tokens: 600_000,
			},
			{
				timestamp: cycle2Start + 15 * 60_000,
				model: "gpt-5",
				sessionId: "s2",
				costUsd: 1,
				hasPrice: true,
				tokens: 100_000,
			},
		];

		const obs = extractWindowObservations({
			providerId: "codex",
			series,
			sortedUsage: usage,
		});
		expect(obs).toHaveLength(1);
		expect(obs[0]?.cycleStartMs).toBe(cycle1Start);
		expect(obs[0]?.startPercent).toBe(0);
		expect(obs[0]?.deltaPercent).toBe(90);
		expect(obs[0]?.usageUsd).toBeCloseTo(13.5, 4);
		expect(obs[0]?.impliedCapacityUsd).toBeCloseTo(15, 4);

		// Unpriced requests dominating a cycle (<80% priced) must be dropped
		const unpricedUsage: UsageCorrelationRecord[] = [
			{
				timestamp: cycle1Start + 10 * 60_000,
				model: "gpt-5",
				sessionId: "s1",
				costUsd: 5,
				hasPrice: true,
				tokens: 500_000,
			},
			...Array.from({ length: 4 }, (_, idx) => ({
				timestamp: cycle1Start + (20 + idx) * 60_000,
				model: "codex-auto-review",
				sessionId: "s1",
				costUsd: 0,
				hasPrice: false,
				tokens: 100_000,
			})),
		];
		expect(
			extractWindowObservations({
				providerId: "codex",
				series,
				sortedUsage: unpricedUsage,
			}),
		).toEqual([]);

		// Reset-free series with <=5% non-monotonic micro-jitter continues to true peak
		const jitterSeries: QuotaHistorySeries = {
			providerId: "antigravity",
			windowId: "antigravity-quota-summary-gemini-5h",
			windowLabel: "Gemini 5-hour",
			points: [
				{
					capturedAt: t0,
					windowId: "antigravity-quota-summary-gemini-5h",
					usedPercent: 0,
					resetsAt: null,
					planName: null,
				},
				{
					capturedAt: t0 + HOUR_MS,
					windowId: "antigravity-quota-summary-gemini-5h",
					usedPercent: 25,
					resetsAt: null,
					planName: null,
				},
				{
					capturedAt: t0 + 2 * HOUR_MS,
					windowId: "antigravity-quota-summary-gemini-5h",
					usedPercent: 22.5,
					resetsAt: null,
					planName: null,
				},
				{
					capturedAt: t0 + 3 * HOUR_MS,
					windowId: "antigravity-quota-summary-gemini-5h",
					usedPercent: 50,
					resetsAt: null,
					planName: null,
				},
			],
		};
		const jitterObs = extractWindowObservations({
			providerId: "antigravity",
			series: jitterSeries,
			sortedUsage: [
				{
					timestamp: t0 + 30 * 60_000,
					model: "gemini-4-hydrogen",
					sessionId: "g1",
					costUsd: 30,
					hasPrice: true,
					tokens: 1_000_000,
				},
				{
					timestamp: t0 + 2.5 * HOUR_MS,
					model: "gemini-4-hydrogen",
					sessionId: "g1",
					costUsd: 35,
					hasPrice: true,
					tokens: 1_000_000,
				},
			],
		});
		expect(jitterObs).toHaveLength(1);
		expect(jitterObs[0]?.deltaPercent).toBe(50);
		expect(jitterObs[0]?.usageUsd).toBe(65);
		expect(jitterObs[0]?.impliedCapacityUsd).toBeCloseTo(130, 4);
	});

	test("uses weighted log-MAD to drop low remote-usage junk while keeping full cycles even for n < 4", () => {
		const t0 = Date.UTC(2026, 5, 1, 0, 0, 0);
		const makeObs = (
			idx: number,
			deltaPercent: number,
			impliedCap: number,
		) => ({
			windowId: "secondary",
			windowLabel: "Weekly",
			windowMinutes: 10_080,
			poolKey: "default",
			cycleStartMs: t0 + idx * 7 * DAY_MS,
			cycleEndMs: t0 + idx * 7 * DAY_MS + 2 * DAY_MS,
			resetsAt: t0 + (idx + 1) * 7 * DAY_MS,
			startPercent: 0,
			endPercent: deltaPercent,
			deltaPercent,
			usageUsd: impliedCap * (deltaPercent / 100),
			tokens: 1_000_000,
			requests: 100,
			sessions: 2,
			pricedRecordRatio: 1,
			impliedCapacityUsd: impliedCap,
			impliedCapacityTokens: 1_000_000,
			impliedCapacityRequests: 100,
			impliedCapacitySessions: 2,
		});

		// Low junk ($1.50, $2.40, $12) must be rejected while keeping clean $104.73 cycle
		const manyReport = buildProviderValueReport({
			providerId: "codex",
			accountKey: "acc",
			displayName: "Codex",
			harnessId: "codex",
			planName: "plus",
			userMonthlyPriceUsd: null,
			currentWindows: [],
			observations: [
				makeObs(0, 12, 1.5),
				makeObs(1, 15, 2.4),
				makeObs(2, 12, 12),
				makeObs(3, 60, 50),
				makeObs(4, 70, 55),
				makeObs(5, 80, 52),
				makeObs(6, 71, 104.73),
			],
			actualPeriodDays: 30,
			actualUsageUsd: 100,
			actualTokens: 5_000_000,
			actualRequests: 500,
			actualSessions: 10,
		});
		const weeklyCap = manyReport.windows[0]?.estimatedCapacityUsd ?? 0;
		expect(weeklyCap).toBeGreaterThan(55);
		expect(weeklyCap).toBeLessThan(75);

		// n = 3 outlier rejection (e.g. $505 spike alongside $71 and $100)
		const smallNReport = buildProviderValueReport({
			providerId: "opencode-go",
			accountKey: "default",
			displayName: "OpenCode Go",
			harnessId: "opencode",
			planName: "Go",
			userMonthlyPriceUsd: null,
			currentWindows: [],
			observations: [
				{ ...makeObs(0, 44, 71), windowId: "monthly", windowMinutes: 43_200 },
				{ ...makeObs(1, 24, 100), windowId: "monthly", windowMinutes: 43_200 },
				{ ...makeObs(2, 10, 505), windowId: "monthly", windowMinutes: 43_200 },
			],
			actualPeriodDays: 30,
			actualUsageUsd: 50,
			actualTokens: 1_000_000,
			actualRequests: 100,
			actualSessions: 5,
		});
		// Recency weighting gives the newer cycle (t0 + 7d, $100, 24%) slightly more weight than t0 ($71, 44%)
		const decay = 0.5 ** (7 / 21);
		expect(smallNReport.estimatedMonthlyCapacityUsd).toBeCloseTo(
			(71 * 0.44 * decay + 100 * 0.24) / (0.44 * decay + 0.24),
			2,
		);

		// n = 2 equal-weight [100, 500] at equal recency must treat both symmetrically via weighted median
		// instead of dropping $100 and keeping the $500 spike.
		const equalTwoReport = buildProviderValueReport({
			providerId: "opencode-go",
			accountKey: "default",
			displayName: "OpenCode Go",
			harnessId: "opencode",
			planName: "Go",
			userMonthlyPriceUsd: null,
			currentWindows: [],
			observations: [
				{ ...makeObs(0, 50, 100), windowId: "monthly", windowMinutes: 43_200 },
				{
					...makeObs(0, 50, 500),
					resetsAt: t0 + 14 * DAY_MS,
					windowId: "monthly",
					windowMinutes: 43_200,
				},
			],
			actualPeriodDays: 30,
			actualUsageUsd: 50,
			actualTokens: 1_000_000,
			actualRequests: 100,
			actualSessions: 5,
		});
		expect(equalTwoReport.estimatedMonthlyCapacityUsd).toBeCloseTo(
			Math.sqrt(100 * 500),
			4,
		);

		// Unequal-weight n = 2 still drops minor-weight outlier in either direction.
		const highWeightBase = buildProviderValueReport({
			providerId: "opencode-go",
			accountKey: "default",
			displayName: "OpenCode Go",
			harnessId: "opencode",
			planName: "Go",
			userMonthlyPriceUsd: null,
			currentWindows: [],
			observations: [
				{ ...makeObs(0, 80, 100), windowId: "monthly", windowMinutes: 43_200 },
				{ ...makeObs(1, 20, 500), windowId: "monthly", windowMinutes: 43_200 },
			],
			actualPeriodDays: 30,
			actualUsageUsd: 50,
			actualTokens: 1_000_000,
			actualRequests: 100,
			actualSessions: 5,
		});
		expect(highWeightBase.estimatedMonthlyCapacityUsd).toBeCloseTo(100, 4);

		const lowOutlierDropped = buildProviderValueReport({
			providerId: "opencode-go",
			accountKey: "default",
			displayName: "OpenCode Go",
			harnessId: "opencode",
			planName: "Go",
			userMonthlyPriceUsd: null,
			currentWindows: [],
			observations: [
				{ ...makeObs(0, 20, 10), windowId: "monthly", windowMinutes: 43_200 },
				{ ...makeObs(1, 80, 100), windowId: "monthly", windowMinutes: 43_200 },
			],
			actualPeriodDays: 30,
			actualUsageUsd: 50,
			actualTokens: 1_000_000,
			actualRequests: 100,
			actualSessions: 5,
		});
		expect(lowOutlierDropped.estimatedMonthlyCapacityUsd).toBeCloseTo(100, 4);
	});

	test("uses explicit unit=USD limitAmount from currentWindows even with zero cycle observations", () => {
		const t0 = Date.UTC(2026, 5, 1, 0, 0, 0);
		const windows: QuotaWindow[] = [
			{
				id: "weekly",
				label: "Weekly",
				usedPercent: 10,
				remainingPercent: 90,
				windowMinutes: 10_080,
				resetsAt: t0 + 7 * DAY_MS,
				resetDescription: null,
				usedAmount: 3.5,
				limitAmount: 35,
				unit: null,
				isPrimary: false,
				paceExpectedPercent: null,
			},
			{
				id: "monthly_credits",
				label: "Monthly",
				usedPercent: 47.4,
				remainingPercent: 52.6,
				windowMinutes: 43_200,
				resetsAt: t0 + 30 * DAY_MS,
				resetDescription: null,
				usedAmount: 33.18,
				limitAmount: 70,
				unit: "USD",
				isPrimary: true,
				paceExpectedPercent: null,
			},
		];

		const report = buildProviderValueReport({
			providerId: "commandcode",
			accountKey: "default",
			displayName: "Command Code",
			harnessId: "commandcode",
			planName: "individual-goat",
			userMonthlyPriceUsd: null,
			currentWindows: windows,
			observations: [
				{
					windowId: "weekly",
					windowLabel: "Weekly",
					windowMinutes: 10_080,
					poolKey: "default",
					cycleStartMs: t0,
					cycleEndMs: t0 + 2 * DAY_MS,
					resetsAt: t0 + 7 * DAY_MS,
					startPercent: 0,
					endPercent: 58,
					deltaPercent: 58,
					usageUsd: 11.6,
					tokens: 1_000_000,
					requests: 200,
					sessions: 5,
					pricedRecordRatio: 1,
					impliedCapacityUsd: 20,
					impliedCapacityTokens: 2_000_000,
					impliedCapacityRequests: 400,
					impliedCapacitySessions: 10,
				},
			],
			actualPeriodDays: 30,
			actualUsageUsd: 15.65,
			actualTokens: 3_000_000,
			actualRequests: 500,
			actualSessions: 12,
		});

		expect(report.monthlyPriceUsd).toBe(10);
		expect(report.priceSource).toBe("plan_default");
		// monthly_credits ($70/mo) binds below weekly ($20 * 30/7 = $85.71/mo)
		expect(report.bindingCadence).toBe("monthly");
		expect(report.estimatedMonthlyCapacityUsd).toBe(70);
		expect(report.planMultiplier).toBeCloseTo(7, 4);
		expect(report.realizedMultiplier).toBeCloseTo(1.565, 4);
		// Non-USD unit: null on weekly must NOT override weekly's observed $20 estimate
		const weeklyWin = report.windows.find((w) => w.windowId === "weekly");
		expect(weeklyWin?.estimatedCapacityUsd).toBeCloseTo(20, 4);
	});

	test("uses token-weighted pricedRecordRatio and tracks dominantModel by cost share", () => {
		const t0 = Date.UTC(2026, 5, 1, 0, 0, 0);
		const resetsAt = t0 + 7 * DAY_MS;
		const series: QuotaHistorySeries = {
			providerId: "codex",
			windowId: "secondary",
			windowLabel: "Weekly",
			points: [
				{
					capturedAt: t0 + 60_000,
					windowId: "secondary",
					usedPercent: 0,
					resetsAt,
					planName: "plus",
				},
				{
					capturedAt: t0 + 3 * DAY_MS,
					windowId: "secondary",
					usedPercent: 50,
					resetsAt,
					planName: "plus",
				},
			],
		};

		// Many tiny unpriced review records (400 tokens total) must not sink a 1M-token priced cycle
		const usage: UsageCorrelationRecord[] = [
			{
				timestamp: t0 + DAY_MS,
				model: "GPT-6.3 Astra",
				sessionId: "s1",
				costUsd: 40,
				hasPrice: true,
				tokens: 600_000,
			},
			{
				timestamp: t0 + 2 * DAY_MS,
				model: "GPT-6 Luna",
				sessionId: "s2",
				costUsd: 10,
				hasPrice: true,
				tokens: 1_400_000,
			},
			...Array.from({ length: 6 }, (_, idx) => ({
				timestamp: t0 + 2 * DAY_MS + (idx + 1) * 60_000,
				model: "Codex Auto Review",
				sessionId: "s-rev",
				costUsd: 0,
				hasPrice: false,
				tokens: 100,
			})),
		];

		const obs = extractWindowObservations({
			providerId: "codex",
			series,
			sortedUsage: usage,
		});
		expect(obs).toHaveLength(1);
		expect(obs[0]?.pricedRecordRatio).toBeGreaterThan(0.999);
		// GPT-6.3 Astra contributed $40 vs GPT-6 Luna $10 (even though Luna used more tokens)
		expect(obs[0]?.dominantModel).toBe("GPT-6.3 Astra");
		expect(obs[0]?.impliedCapacityUsd).toBeCloseTo(100, 4);
	});

	test("aggregates daily, weekly, and monthly history by calendar bucket while keeping five_hour per-cycle", () => {
		const w1Mon = Date.UTC(2026, 9, 5, 0, 0, 0); // 2026-10-05 (Monday)
		const w2Mon = Date.UTC(2026, 9, 12, 0, 0, 0); // 2026-10-12 (Monday)
		const makeWeekly = (
			endMs: number,
			delta: number,
			usageUsd: number,
			dominantModel: string,
		) => ({
			windowId: "secondary",
			windowLabel: "Weekly",
			windowMinutes: 10_080,
			poolKey: "default",
			cycleStartMs: endMs - 6 * HOUR_MS,
			cycleEndMs: endMs,
			resetsAt: endMs + 7 * DAY_MS,
			startPercent: 0,
			endPercent: delta,
			deltaPercent: delta,
			usageUsd,
			tokens: 1_000_000,
			requests: 100,
			sessions: 2,
			pricedRecordRatio: 1,
			dominantModel,
			impliedCapacityUsd: usageUsd * (100 / delta),
			impliedCapacityTokens: 1_000_000 * (100 / delta),
			impliedCapacityRequests: 100 * (100 / delta),
			impliedCapacitySessions: 2 * (100 / delta),
		});

		const history = buildValueHistory({
			providerId: "codex",
			monthlyPriceUsd: 20,
			observations: [
				// Two early-reset cycles in the same ISO week (W41)
				makeWeekly(w1Mon + 1 * DAY_MS + 10 * HOUR_MS, 93, 60.17, "GPT-6 Sol"),
				makeWeekly(w1Mon + 1 * DAY_MS + 13 * HOUR_MS, 15, 6.87, "GPT-6.1 Sol"),
				// Separate ISO week (W42)
				makeWeekly(w2Mon + 2 * DAY_MS, 50, 25, "GPT-6.1 Sol"),
				// Two 5-hour cycles on the same day must stay per-cycle
				{
					...makeWeekly(w1Mon + 10 * HOUR_MS, 40, 8, "GPT-6 Sol"),
					windowId: "primary",
					windowLabel: "5-hour session",
					windowMinutes: 300,
				},
				{
					...makeWeekly(w1Mon + 16 * HOUR_MS, 60, 12, "GPT-6.1 Sol"),
					windowId: "primary",
					windowLabel: "5-hour session",
					windowMinutes: 300,
				},
				// Two daily cycles on the same UTC day collapse into 1 day bucket
				{
					...makeWeekly(w1Mon + 8 * HOUR_MS, 20, 4, "GPT-6 Sol"),
					windowId: "daily",
					windowLabel: "Daily",
					windowMinutes: 1_440,
				},
				{
					...makeWeekly(w1Mon + 18 * HOUR_MS, 30, 9, "GPT-6.3 Astra"),
					windowId: "daily",
					windowLabel: "Daily",
					windowMinutes: 1_440,
				},
				// Two monthly cycles in October collapse into 1 month bucket
				{
					...makeWeekly(Date.UTC(2026, 9, 3, 12, 0, 0), 40, 20, "GPT-6 Sol"),
					windowId: "monthly",
					windowLabel: "Monthly",
					windowMinutes: 43_200,
				},
				{
					...makeWeekly(
						Date.UTC(2026, 9, 20, 12, 0, 0),
						60,
						40,
						"GPT-6.3 Astra",
					),
					windowId: "monthly",
					windowLabel: "Monthly",
					windowMinutes: 43_200,
				},
			],
		});

		const weeklyPts = history.filter((pt) => pt.windowId === "secondary");
		expect(weeklyPts).toHaveLength(2);
		expect(weeklyPts[0]?.timestamp).toBe(w1Mon);
		expect(weeklyPts[0]?.deltaPercent).toBeCloseTo(108, 4);
		expect(weeklyPts[0]?.impliedCapacityUsd).toBeCloseTo(
			(60.17 + 6.87) / 1.08,
			4,
		);
		expect(weeklyPts[0]?.dominantModel).toBe("GPT-6 Sol");
		expect(weeklyPts[1]?.timestamp).toBe(w2Mon);

		const fiveHourPts = history.filter((pt) => pt.windowId === "primary");
		expect(fiveHourPts).toHaveLength(2);

		const dailyPts = history.filter((pt) => pt.windowId === "daily");
		expect(dailyPts).toHaveLength(1);
		expect(dailyPts[0]?.timestamp).toBe(w1Mon);
		expect(dailyPts[0]?.impliedCapacityUsd).toBeCloseTo(13 / 0.5, 4);
		expect(dailyPts[0]?.dominantModel).toBe("GPT-6.3 Astra");

		const monthlyPts = history.filter((pt) => pt.windowId === "monthly");
		expect(monthlyPts).toHaveLength(1);
		expect(monthlyPts[0]?.timestamp).toBe(Date.UTC(2026, 9, 1, 0, 0, 0));
		expect(monthlyPts[0]?.impliedCapacityUsd).toBeCloseTo(60, 4);
		expect(monthlyPts[0]?.dominantModel).toBe("GPT-6.3 Astra");
	});

	test("anchors on >=2x recent substantial regime shifts and computes honest contemporaneous utilization", () => {
		const t0 = Date.UTC(2026, 10, 12, 0, 0, 0);
		const makeWeeklyObs = (
			dayOffset: number,
			deltaPercent: number,
			capUsd: number,
		) => ({
			windowId: "antigravity-quota-summary-gemini-weekly",
			windowLabel: "Gemini weekly",
			windowMinutes: 10_080,
			poolKey: "gemini",
			cycleStartMs: t0 + (dayOffset - 2) * DAY_MS,
			cycleEndMs: t0 + dayOffset * DAY_MS,
			resetsAt: t0 + (dayOffset + 3) * DAY_MS,
			startPercent: 0,
			endPercent: deltaPercent,
			deltaPercent,
			usageUsd: capUsd * (deltaPercent / 100),
			tokens: 10_000_000,
			requests: 500,
			sessions: 5,
			pricedRecordRatio: 1,
			dominantModel: "Gemini 4 Neon",
			impliedCapacityUsd: capUsd,
			impliedCapacityTokens: 10_000_000 * (100 / deltaPercent),
			impliedCapacityRequests: 500 * (100 / deltaPercent),
			impliedCapacitySessions: 5 * (100 / deltaPercent),
		});

		// Mirrors Antigravity: $90/wk -> $530/wk (7 cycles over 24d) -> $2,311/wk (44% delta)
		const obs = [
			makeWeeklyObs(0, 99, 87),
			makeWeeklyObs(3, 78, 91),
			makeWeeklyObs(5, 43, 530),
			makeWeeklyObs(9, 46, 550),
			makeWeeklyObs(11, 25, 533),
			makeWeeklyObs(14, 32, 566),
			makeWeeklyObs(18, 94, 510),
			makeWeeklyObs(22, 99, 514),
			makeWeeklyObs(29, 97, 539),
			makeWeeklyObs(32, 44, 2311),
		];
		const nowMs = t0 + 32 * DAY_MS;
		const actual30d = obs
			.filter((o) => o.cycleEndMs >= nowMs - 30 * DAY_MS)
			.reduce((s, o) => s + o.usageUsd, 0);

		const report = buildProviderValueReport({
			providerId: "antigravity",
			accountKey: "default",
			displayName: "Antigravity",
			harnessId: "antigravity",
			planName: null,
			userMonthlyPriceUsd: null,
			currentWindows: [],
			observations: obs,
			actualPeriodDays: 30,
			actualUsageUsd: actual30d,
			actualTokens: 100_000_000,
			actualRequests: 5000,
			actualSessions: 50,
			nowMs,
		});

		// Anchors on $2,311/wk instead of discarding it as a 90d log-MAD outlier
		expect(report.windows[0]?.estimatedCapacityUsd).toBeCloseTo(2311, 2);
		expect(report.estimatedMonthlyCapacityUsd).toBeCloseTo(2311 * (30 / 7), 1);
		// Contemporaneous capacity across the 9 cycles in 30d prevents fabricated >100% utilization
		expect(report.utilizationRatio).not.toBeNull();
		expect(report.utilizationRatio ?? 0).toBeGreaterThan(0.5);
		expect(report.utilizationRatio ?? 0).toBeLessThan(0.65);

		// A single small-delta (<25%) 2x cycle must NOT hijack the baseline
		const smallDeltaSpike = buildProviderValueReport({
			providerId: "codex",
			accountKey: "acc",
			displayName: "Codex",
			harnessId: "codex",
			planName: "plus",
			userMonthlyPriceUsd: null,
			currentWindows: [],
			observations: [
				makeWeeklyObs(0, 60, 50),
				makeWeeklyObs(7, 70, 52),
				makeWeeklyObs(14, 80, 49),
				makeWeeklyObs(21, 15, 106),
			],
			actualPeriodDays: 30,
			actualUsageUsd: 120,
			actualTokens: 1_000_000,
			actualRequests: 100,
			actualSessions: 5,
			nowMs: t0 + 21 * DAY_MS,
		});
		expect(smallDeltaSpike.windows[0]?.estimatedCapacityUsd ?? 0).toBeLessThan(
			75,
		);
	});
});
