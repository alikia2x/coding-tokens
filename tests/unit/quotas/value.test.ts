import { describe, expect, test } from "bun:test";
import {
	inferPlanMonthlyPriceUsd,
	resolveSubscriptionMonthlyPrice,
} from "@shared/quota-plans";
import type { QuotaHistorySeries, QuotaWindow } from "@shared/types";
import {
	buildProviderValueReport,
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
		expect(smallNReport.estimatedMonthlyCapacityUsd).toBeCloseTo(
			(71 * 0.44 + 100 * 0.24) / (0.44 + 0.24),
			1,
		);

		// n = 2 equal-weight [100, 500] must treat both symmetrically via weighted median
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
				{ ...makeObs(1, 50, 500), windowId: "monthly", windowMinutes: 43_200 },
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
});
