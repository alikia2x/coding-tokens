import { describe, expect, test } from "bun:test";
import {
	inferPlanMonthlyPriceUsd,
	resolveSubscriptionMonthlyPrice,
} from "@shared/quota-plans";
import type { QuotaHistorySeries, QuotaWindow } from "@shared/types";
import {
	buildProviderValueReport,
	buildValueHistory,
	classifyWindowPool,
	computeImpliedMonthlyUsd,
	computeMetricDistribution,
	extractWindowObservations,
	isoWeekStartMs,
	mergeCapacityObservations,
	solveNonNegativeRidge,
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

	test("filters <5% deltas and unpriced-heavy cycles while handling zero-slide anchors and micro-jitter", () => {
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
				// Cycle 2: small 3% delta (< 5%) -> should be ignored
				{
					capturedAt: cycle2Start + 30 * 60_000,
					windowId: "primary",
					usedPercent: 3,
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

	test("retains zero-usage independent pools and filters saturated >=99% or low-spend <=0.1 cycles cleanly", () => {
		const t0 = Date.UTC(2026, 5, 1, 0, 0, 0);
		const makeObs = (
			idx: number,
			deltaPercent: number,
			impliedCap: number,
			endPercent = deltaPercent,
		) => ({
			windowId: "antigravity-quota-summary-gemini-weekly",
			windowLabel: "Gemini weekly",
			windowMinutes: 10_080,
			poolKey: "gemini",
			poolLabel: "Gemini",
			isSubWindow: false,
			cycleStartMs: t0 + idx * 7 * DAY_MS,
			cycleEndMs: t0 + idx * 7 * DAY_MS + 2 * DAY_MS,
			resetsAt: t0 + (idx + 1) * 7 * DAY_MS,
			startPercent: 0,
			endPercent,
			deltaPercent,
			usageUsd: impliedCap * (deltaPercent / 100),
			tokens: 1_000_000,
			requests: 100,
			sessions: 2,
			pricedRecordRatio: 1,
			dominantModel: "Gemini 4 Hydrogen",
			impliedCapacityUsd: impliedCap,
			impliedCapacityTokens: 1_000_000 * (100 / deltaPercent),
			impliedCapacityRequests: 100 * (100 / deltaPercent),
			impliedCapacitySessions: 2 * (100 / deltaPercent),
		});

		const currentWindows: QuotaWindow[] = [
			{
				id: "antigravity-quota-summary-gemini-weekly",
				label: "Gemini weekly",
				poolKey: "gemini",
				poolLabel: "Gemini",
				isSubWindow: false,
				usedPercent: 25,
				remainingPercent: 75,
				windowMinutes: 10_080,
				resetsAt: t0 + 7 * DAY_MS,
				resetDescription: null,
				usedAmount: null,
				limitAmount: null,
				unit: null,
				isPrimary: true,
				paceExpectedPercent: null,
			},
			{
				id: "antigravity-quota-summary-3p-weekly",
				label: "Claude/GPT weekly",
				poolKey: "3p",
				poolLabel: "Claude/GPT",
				isSubWindow: false,
				usedPercent: 0,
				remainingPercent: 100,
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
			providerId: "antigravity",
			accountKey: "default",
			displayName: "Antigravity",
			harnessId: "antigravity",
			planName: "pro",
			userMonthlyPriceUsd: 20,
			currentWindows,
			observations: [
				// Low spend <= $0.10 and saturated endPercent >= 99 must be excluded from clean sample set
				makeObs(0, 5, 1.5, 5), // usageUsd = 0.075 <= 0.1 -> excluded
				makeObs(1, 100, 10, 100), // endPercent >= 99 -> excluded
				makeObs(2, 50, 100, 50), // clean ($50 / 50% = $100)
				makeObs(3, 60, 120, 60), // clean ($72 / 60% = $120)
			],
			actualPeriodDays: 30,
			actualUsageUsd: 122,
			actualTokens: 2_000_000,
			actualRequests: 200,
			actualSessions: 4,
		});

		const threeP = report.windows.find(
			(w) => w.windowId === "antigravity-quota-summary-3p-weekly",
		);
		expect(threeP).toBeDefined();
		expect(threeP?.poolKey).toBe("3p");
		expect(threeP?.hasUsageData).toBe(false);
		expect(threeP?.sampleCount).toBe(0);
		expect(threeP?.estimatedCapacityUsd).toBe(0);

		const gemini = report.windows.find(
			(w) => w.windowId === "antigravity-quota-summary-gemini-weekly",
		);
		expect(gemini?.hasUsageData).toBe(true);
		expect(gemini?.sampleCount).toBe(2);
		expect(gemini?.totalSampleCount).toBe(4);
		// Exact OLS/Ridge solution for 2 observations of same model: (50*0.5 + 72*0.6)/(50^2+72^2)
		const expectedCap = (50 ** 2 + 72 ** 2) / (50 * 0.5 + 72 * 0.6);
		expect(gemini?.estimatedCapacityUsd).toBeCloseTo(expectedCap, 2);
		expect(report.pools).toHaveLength(2);
		expect(report.pools?.find((p) => p.poolKey === "3p")?.hasUsageData).toBe(
			false,
		);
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

	test("aggregates all cadences including five_hour by ISO calendar week without raw cycle spikes", () => {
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
				// Two 5-hour cycles in the same ISO week (W41) aggregate to 1 weekly bucket
				{
					...makeWeekly(w1Mon + 10 * HOUR_MS, 40, 8, "GPT-6 Sol"),
					windowId: "primary",
					windowLabel: "5-hour session",
					windowMinutes: 300,
				},
				{
					...makeWeekly(
						w1Mon + 2 * DAY_MS + 16 * HOUR_MS,
						60,
						12,
						"GPT-6.1 Sol",
					),
					windowId: "primary",
					windowLabel: "5-hour session",
					windowMinutes: 300,
				},
				// Two daily cycles in the same ISO week (W41) aggregate to 1 weekly bucket
				{
					...makeWeekly(w1Mon + 8 * HOUR_MS, 20, 4, "GPT-6 Sol"),
					windowId: "daily",
					windowLabel: "Daily",
					windowMinutes: 1_440,
				},
				{
					...makeWeekly(
						w1Mon + 3 * DAY_MS + 18 * HOUR_MS,
						30,
						9,
						"GPT-6.3 Astra",
					),
					windowId: "daily",
					windowLabel: "Daily",
					windowMinutes: 1_440,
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
		expect(fiveHourPts).toHaveLength(1);
		expect(fiveHourPts[0]?.timestamp).toBe(w1Mon);
		expect(fiveHourPts[0]?.impliedCapacityUsd).toBeCloseTo(20, 4);
		expect(fiveHourPts[0]?.sampleCount).toBe(2);

		const dailyPts = history.filter((pt) => pt.windowId === "daily");
		expect(dailyPts).toHaveLength(1);
		expect(dailyPts[0]?.timestamp).toBe(w1Mon);
		expect(dailyPts[0]?.impliedCapacityUsd).toBeCloseTo(13 / 0.5, 4);
		expect(dailyPts[0]?.dominantModel).toBe("GPT-6.3 Astra");
	});

	test("solves per-model capacities via non-negative Ridge, computes pure-cycle IQR, 30d mix effective capacity, and weekly normalized index", () => {
		const t0 = Date.UTC(2026, 9, 5, 10, 0, 0); // Monday ISO week 41
		const makeMixedCycle = (
			dayOffset: number,
			usdA: number,
			usdB: number,
			capA = 100,
			capB = 20,
			tailUsd = 0,
		) => {
			// Exact linear model: delta = 100 * (usdA/capA + usdB/capB + tailUsd/50)
			const deltaPercent = 100 * (usdA / capA + usdB / capB + tailUsd / 50);
			const usageUsd = usdA + usdB + tailUsd;
			const tokensA = usdA * 100_000;
			const tokensB = usdB * 100_000;
			const tailTok = tailUsd * 100_000;
			const totalTokens = tokensA + tokensB + tailTok;
			const models = [];
			if (usdA > 0) {
				models.push({
					model: "Model-A",
					usageUsd: usdA,
					tokens: tokensA,
					requests: Math.max(1, Math.round(usdA * 2)),
				});
			}
			if (usdB > 0) {
				models.push({
					model: "Model-B",
					usageUsd: usdB,
					tokens: tokensB,
					requests: Math.max(1, Math.round(usdB * 2)),
				});
			}
			if (tailUsd > 0) {
				models.push({
					model: "Tail-Model",
					usageUsd: tailUsd,
					tokens: tailTok,
					requests: 1,
				});
			}
			return {
				windowId: "secondary",
				windowLabel: "Weekly",
				windowMinutes: 10_080,
				poolKey: "default",
				cycleStartMs: t0 + dayOffset * DAY_MS,
				cycleEndMs: t0 + dayOffset * DAY_MS + 6 * HOUR_MS,
				resetsAt: t0 + (dayOffset + 7) * DAY_MS,
				startPercent: 0,
				endPercent: deltaPercent,
				deltaPercent,
				usageUsd,
				tokens: totalTokens,
				requests: models.reduce((s, m) => s + m.requests, 0),
				sessions: 2,
				pricedRecordRatio: 1,
				dominantModel: usdA >= usdB ? "Model-A" : "Model-B",
				models,
				impliedCapacityUsd: usageUsd * (100 / deltaPercent),
				impliedCapacityTokens: totalTokens * (100 / deltaPercent),
				impliedCapacityRequests:
					models.reduce((s, m) => s + m.requests, 0) * (100 / deltaPercent),
				impliedCapacitySessions: 2 * (100 / deltaPercent),
			};
		};

		// Direct check of deterministic non-negative Ridge solver
		const wDirect = solveNonNegativeRidge(
			[
				[40, 4],
				[20, 10],
				[60, 2],
				[10, 12],
			],
			[0.6, 0.7, 0.7, 0.7],
			[0.02, 0.02],
			1e-6,
		);
		expect(1 / (wDirect[0] ?? 1)).toBeCloseTo(100, 1);
		expect(1 / (wDirect[1] ?? 1)).toBeCloseTo(20, 1);

		const obs = [
			makeMixedCycle(0, 40, 8), // W41: 80% mixed (83% token share < 90%)
			makeMixedCycle(2, 20, 10), // W41: 70% mixed
			makeMixedCycle(7, 60, 10), // W42: mixed (85.7% token share < 90%)
			makeMixedCycle(9, 10, 12), // W42: 70% mixed
			makeMixedCycle(14, 70, 0), // W43: pure Model-A (70%)
			makeMixedCycle(16, 80, 0), // W43: pure Model-A (80%)
			makeMixedCycle(21, 0, 14), // W44: pure Model-B (70%)
			makeMixedCycle(23, 25, 5, 100, 20, 2), // W44: includes 1-cycle Tail-Model -> __OTHER__
		];
		const nowMs = t0 + 25 * DAY_MS;

		// Current 30d mix: 50% USD on Model-A ($100 cap), 50% USD on Model-B ($20 cap)
		// Effective capacity = 1 / (0.5/100 + 0.5/20) = 1 / 0.03 = $33.33/wk
		const periodUsage: UsageCorrelationRecord[] = [
			{
				timestamp: nowMs - 2 * DAY_MS,
				model: "Model-A",
				sessionId: "s-mix-a",
				costUsd: 50,
				hasPrice: true,
				tokens: 5_000_000,
			},
			{
				timestamp: nowMs - 1 * DAY_MS,
				model: "Model-B",
				sessionId: "s-mix-b",
				costUsd: 50,
				hasPrice: true,
				tokens: 5_000_000,
			},
		];

		const report = buildProviderValueReport({
			providerId: "codex",
			accountKey: "acc",
			displayName: "Codex",
			harnessId: "codex",
			planName: "plus",
			userMonthlyPriceUsd: 20,
			currentWindows: [],
			observations: obs,
			periodUsage,
			actualPeriodDays: 30,
			actualUsageUsd: 100,
			actualTokens: 10_000_000,
			actualRequests: 200,
			actualSessions: 10,
			nowMs,
		});

		const win = report.windows[0];
		expect(win).toBeDefined();
		expect(win?.diagnostics?.r2 ?? 0).toBeGreaterThan(0.95);
		expect(win?.diagnostics?.cvRmsePercent ?? 99).toBeLessThan(5);

		const modelA = win?.models?.find((m) => m.model === "Model-A");
		const modelB = win?.models?.find((m) => m.model === "Model-B");
		const other = win?.models?.find((m) => m.isOther);
		expect(modelA?.estimatedCapacityUsd ?? 0).toBeCloseTo(100, 0);
		expect(modelA?.pureSampleCount).toBe(2);
		expect(modelA?.pureMedianUsd ?? 0).toBeCloseTo(100, 1);
		expect(modelB?.estimatedCapacityUsd ?? 0).toBeCloseTo(20, 0);
		expect(modelB?.pureSampleCount).toBe(1);
		expect(modelB?.pureMedianUsd ?? 0).toBeCloseTo(20, 1);
		expect(other?.model).toBe("__OTHER__");

		expect(win?.effectiveCapacityUsd ?? 0).toBeCloseTo(33.33, 0);
		const expectedMonthly = (win?.effectiveCapacityUsd ?? 0) * (30 / 7);
		expect(report.estimatedMonthlyCapacityUsd ?? 0).toBeCloseTo(
			expectedMonthly,
			1,
		);
		// Consistent primary metrics with zero recency/regime overrides
		expect(report.utilizationRatio ?? 0).toBeCloseTo(100 / expectedMonthly, 4);
		expect(report.realizedMultiplier ?? 0).toBeCloseTo(100 / 20, 4);

		// ISO week normalized capacity index stays ~1.0 across model-mix shifts
		expect(report.weeklyNormalizedHistory).toHaveLength(4);
		for (const pt of report.weeklyNormalizedHistory ?? []) {
			expect(pt.weekStartMs).toBe(isoWeekStartMs(pt.weekStartMs));
			expect(pt.normalizedCapacityIndex).toBeGreaterThan(0.85);
			expect(pt.normalizedCapacityIndex).toBeLessThan(1.15);
		}
		expect((report.weeklyModelSeries ?? []).length).toBeGreaterThanOrEqual(4);
	});

	test("keeps primary metrics strictly consistent without regime overrides and classifies multi-pool legacy windows", () => {
		expect(
			classifyWindowPool("antigravity", "3p_weekly", "Claude/GPT").poolKey,
		).toBe("3p");
		expect(
			classifyWindowPool("codex", "codex-spark", "Codex Spark").poolKey,
		).toBe("codex-spark");
		expect(
			classifyWindowPool("claude", "seven_day_opus", "Weekly Opus").isSubWindow,
		).toBe(true);
		expect(
			classifyWindowPool("gemini", "gemini_pro", "Gemini Pro").poolKey,
		).toBe("pro");
		expect(
			classifyWindowPool("factory", "core_weekly", "Core weekly").poolKey,
		).toBe("core");
		expect(classifyWindowPool("copilot", "premium", "Premium").poolKey).toBe(
			"premium",
		);
		expect(
			classifyWindowPool("windsurf", "flow_credits", "Flow credits").poolKey,
		).toBe("flow_credits");
		expect(classifyWindowPool("zai", "mcp", "MCP tools").poolKey).toBe("mcp");

		const t0 = Date.UTC(2026, 10, 12, 0, 0, 0);
		const makeWeeklyObs = (
			dayOffset: number,
			deltaPercent: number,
			capUsd: number,
		) => ({
			windowId: "secondary",
			windowLabel: "Weekly",
			windowMinutes: 10_080,
			poolKey: "default",
			cycleStartMs: t0 + dayOffset * DAY_MS,
			cycleEndMs: t0 + dayOffset * DAY_MS + 2 * DAY_MS,
			resetsAt: t0 + (dayOffset + 7) * DAY_MS,
			startPercent: 0,
			endPercent: deltaPercent,
			deltaPercent,
			usageUsd: capUsd * (deltaPercent / 100),
			tokens: 1_000_000,
			requests: 100,
			sessions: 2,
			pricedRecordRatio: 1,
			dominantModel: "gpt-5",
			impliedCapacityUsd: capUsd,
			impliedCapacityTokens: 1_000_000 * (100 / deltaPercent),
			impliedCapacityRequests: 100 * (100 / deltaPercent),
			impliedCapacitySessions: 2 * (100 / deltaPercent),
		});

		const report = buildProviderValueReport({
			providerId: "codex",
			accountKey: "acc",
			displayName: "Codex",
			harnessId: "codex",
			planName: "plus",
			userMonthlyPriceUsd: 20,
			currentWindows: [],
			observations: [
				makeWeeklyObs(0, 50, 50),
				makeWeeklyObs(7, 50, 50),
				makeWeeklyObs(14, 50, 150),
			],
			actualPeriodDays: 30,
			actualUsageUsd: 125,
			actualTokens: 3_000_000,
			actualRequests: 300,
			actualSessions: 6,
			nowMs: t0 + 20 * DAY_MS,
		});

		// No regime override to $150; capacity reflects the full clean sample set and matches utilizationRatio identically.
		const cap = report.windows[0]?.estimatedCapacityUsd ?? 0;
		expect(cap).toBeGreaterThan(75);
		expect(cap).toBeLessThan(115);
		const expectedMonthly = cap * (30 / 7);
		expect(report.estimatedMonthlyCapacityUsd).toBeCloseTo(expectedMonthly, 2);
		expect(report.utilizationRatio).toBeCloseTo(125 / expectedMonthly, 4);
		expect(report.realizedMultiplier).toBeCloseTo(125 / 20, 4);
	});

	test("stabilizes collinear/sparse Ridge fits without null collapse or capacity explosion and keeps pure models bounded", () => {
		const t0 = Date.UTC(2026, 10, 1, 0, 0, 0);
		const makeMixedObs = (
			dayOffset: number,
			deltaPercent: number,
			items: Array<{ model: string; usd: number; tokens: number }>,
		) => {
			const usageUsd = items.reduce((s, i) => s + i.usd, 0);
			const totalTokens = items.reduce((s, i) => s + i.tokens, 0);
			return {
				windowId: "antigravity-quota-summary-gemini-weekly",
				windowLabel: "Gemini weekly",
				windowMinutes: 10_080,
				poolKey: "gemini",
				poolLabel: "Gemini",
				isSubWindow: false,
				cycleStartMs: t0 + dayOffset * DAY_MS,
				cycleEndMs: t0 + dayOffset * DAY_MS + 2 * DAY_MS,
				resetsAt: t0 + (dayOffset + 7) * DAY_MS,
				startPercent: 0,
				endPercent: deltaPercent,
				deltaPercent,
				usageUsd,
				tokens: totalTokens,
				requests: items.length * 10,
				sessions: 2,
				pricedRecordRatio: 1,
				dominantModel: items[0]?.model ?? null,
				models: items.map((i) => ({
					model: i.model,
					usageUsd: i.usd,
					tokens: i.tokens,
					requests: 10,
				})),
				impliedCapacityUsd: usageUsd * (100 / deltaPercent),
				impliedCapacityTokens: totalTokens * (100 / deltaPercent),
				impliedCapacityRequests: items.length * 10 * (100 / deltaPercent),
				impliedCapacitySessions: 2 * (100 / deltaPercent),
			};
		};

		// Mimics collinear/outlier weekly cycles where one sparse/high-spend model could otherwise
		// explode or push co-occurring small models to w=0 (null).
		const observations = [
			makeMixedObs(0, 80, [
				{ model: "Gemini 4 Hydrogen", usd: 240, tokens: 950_000 },
				{ model: "Gemini 3.8 Flash", usd: 20, tokens: 50_000 },
			]),
			makeMixedObs(7, 90, [
				{ model: "Gemini 4 Hydrogen", usd: 270, tokens: 950_000 },
				{ model: "Gemini 3.8 Flash", usd: 30, tokens: 50_000 },
			]),
			makeMixedObs(14, 50, [
				{ model: "Gemini 4 Hydrogen", usd: 200, tokens: 960_000 },
				{ model: "Gemini 4 Neon", usd: 100, tokens: 40_000 },
			]),
			makeMixedObs(21, 60, [
				{ model: "Gemini 4 Hydrogen", usd: 220, tokens: 700_000 },
				{ model: "Gemini 4 Neon", usd: 120, tokens: 300_000 },
			]),
			makeMixedObs(28, 65, [
				{ model: "Gemini 4 Hydrogen", usd: 250, tokens: 270_000 },
				{ model: "Gemini 4 Neon", usd: 1150, tokens: 730_000 },
			]),
		];

		const report = buildProviderValueReport({
			providerId: "antigravity",
			accountKey: "default",
			displayName: "Antigravity",
			harnessId: "antigravity",
			planName: null,
			userMonthlyPriceUsd: null,
			currentWindows: [],
			observations,
			actualPeriodDays: 30,
			actualUsageUsd: 2600,
			actualTokens: 5_000_000,
			actualRequests: 100,
			actualSessions: 10,
			nowMs: t0 + 35 * DAY_MS,
		});

		const win = report.windows[0];
		expect(win).toBeDefined();
		const priorCap = win?.diagnostics?.priorCapacityUsd ?? 0;
		expect(priorCap).toBeGreaterThan(0);

		for (const m of win?.models ?? []) {
			// No model with cycles collapses to null / 0
			expect(m.estimatedCapacityUsd).not.toBeNull();
			expect(m.estimatedCapacityUsd ?? 0).toBeGreaterThan(0);
			// No model explodes past 4x pool prior without pure-cycle proof
			expect(m.estimatedCapacityUsd ?? 0).toBeLessThanOrEqual(priorCap * 3.5);
			// Pure-cycle models stay bounded near their pure P25-P75 range
			if (m.pureSampleCount >= 2 && m.pureP75Usd !== null) {
				expect(m.estimatedCapacityUsd ?? 0).toBeLessThanOrEqual(
					m.pureP75Usd * 1.1,
				);
			}
		}
	});

	test("prevents double-counting overlapping pools while summing disjoint pools and fixes periodMixShare with unseen period models", () => {
		const t0 = Date.UTC(2026, 6, 1, 0, 0, 0);
		const makeMonthlyObs = (
			windowId: string,
			windowLabel: string,
			poolKey: string,
			capUsd: number,
			model: string,
		) => ({
			windowId,
			windowLabel,
			windowMinutes: 43_200,
			poolKey,
			cycleStartMs: t0,
			cycleEndMs: t0 + 5 * DAY_MS,
			resetsAt: t0 + 30 * DAY_MS,
			startPercent: 0,
			endPercent: 50,
			deltaPercent: 50,
			usageUsd: capUsd * 0.5,
			tokens: 1_000_000,
			requests: 50,
			sessions: 2,
			pricedRecordRatio: 1,
			dominantModel: model,
			impliedCapacityUsd: capUsd,
			impliedCapacityTokens: 2_000_000,
			impliedCapacityRequests: 100,
			impliedCapacitySessions: 4,
		});

		// Windsurf prompt_credits ($100) + flow_credits ($60) match the same underlying usage => min($100, $60) = $60
		const windsurfReport = buildProviderValueReport({
			providerId: "windsurf",
			accountKey: "default",
			displayName: "Windsurf",
			harnessId: "windsurf",
			planName: null,
			userMonthlyPriceUsd: 15,
			currentWindows: [],
			observations: [
				makeMonthlyObs(
					"prompt_credits",
					"Prompt credits",
					"prompt_credits",
					100,
					"windsurf-swe",
				),
				makeMonthlyObs(
					"flow_credits",
					"Flow credits",
					"flow_credits",
					60,
					"windsurf-swe",
				),
			],
			actualPeriodDays: 30,
			actualUsageUsd: 50,
			actualTokens: 1_000_000,
			actualRequests: 50,
			actualSessions: 2,
		});
		expect(windsurfReport.estimatedMonthlyCapacityUsd).toBeCloseTo(60, 4);

		// Factory standard ($150) + core ($90) + premium ($120) overlap => min = $90
		const factoryReport = buildProviderValueReport({
			providerId: "factory",
			accountKey: "default",
			displayName: "Factory",
			harnessId: "factory",
			planName: null,
			userMonthlyPriceUsd: 20,
			currentWindows: [],
			observations: [
				makeMonthlyObs("standard", "Standard", "standard", 150, "droid-1"),
				makeMonthlyObs("core", "Core", "core", 90, "droid-1"),
				makeMonthlyObs("premium", "Premium", "premium", 120, "droid-1"),
			],
			actualPeriodDays: 30,
			actualUsageUsd: 40,
			actualTokens: 1_000_000,
			actualRequests: 50,
			actualSessions: 2,
		});
		expect(factoryReport.estimatedMonthlyCapacityUsd).toBeCloseTo(90, 4);

		// Copilot premium ($80) + chat ($200) overlap => min = $80
		const copilotReport = buildProviderValueReport({
			providerId: "copilot",
			accountKey: "default",
			displayName: "Copilot",
			harnessId: "copilot",
			planName: null,
			userMonthlyPriceUsd: 10,
			currentWindows: [],
			observations: [
				makeMonthlyObs("premium", "Premium", "premium", 80, "gpt-5"),
				makeMonthlyObs("chat", "Chat", "chat", 200, "gpt-5"),
			],
			actualPeriodDays: 30,
			actualUsageUsd: 30,
			actualTokens: 1_000_000,
			actualRequests: 50,
			actualSessions: 2,
		});
		expect(copilotReport.estimatedMonthlyCapacityUsd).toBeCloseTo(80, 4);

		// Gemini pro ($100) + flash ($50) + flash_lite ($20) are mutually disjoint => sum = $170
		const geminiReport = buildProviderValueReport({
			providerId: "gemini",
			accountKey: "default",
			displayName: "Gemini",
			harnessId: "gemini",
			planName: null,
			userMonthlyPriceUsd: 20,
			currentWindows: [],
			observations: [
				makeMonthlyObs("pro", "Gemini Pro", "pro", 100, "gemini-2.5-pro"),
				makeMonthlyObs(
					"flash",
					"Gemini Flash",
					"flash",
					50,
					"gemini-2.5-flash",
				),
				makeMonthlyObs(
					"flash_lite",
					"Gemini Flash Lite",
					"flash_lite",
					20,
					"gemini-2.5-flash-lite",
				),
			],
			actualPeriodDays: 30,
			actualUsageUsd: 60,
			actualTokens: 1_000_000,
			actualRequests: 50,
			actualSessions: 2,
		});
		expect(geminiReport.estimatedMonthlyCapacityUsd).toBeCloseTo(170, 4);

		// periodMixShare when hasOtherColumn === false and periodUsage contains unseen models:
		// 1) Mixed seen + unseen => shares across win.models still sum to 1.0
		const mixedShareReport = buildProviderValueReport({
			providerId: "codex",
			accountKey: "default",
			displayName: "Codex",
			harnessId: "codex",
			planName: "plus",
			userMonthlyPriceUsd: 20,
			currentWindows: [],
			observations: [
				makeMonthlyObs("monthly", "Monthly", "default", 100, "GPT-6.1 Sol"),
			],
			periodUsage: [
				{
					timestamp: t0 + 10 * DAY_MS,
					model: "GPT-6.1 Sol",
					sessionId: "s1",
					costUsd: 40,
					hasPrice: true,
					tokens: 400_000,
				},
				{
					timestamp: t0 + 11 * DAY_MS,
					model: "BrandNewUnseenModel",
					sessionId: "s2",
					costUsd: 60,
					hasPrice: true,
					tokens: 600_000,
				},
			],
			actualPeriodDays: 30,
			actualUsageUsd: 100,
			actualTokens: 1_000_000,
			actualRequests: 2,
			actualSessions: 2,
		});
		const shareSum = (mixedShareReport.windows[0]?.models ?? []).reduce(
			(s, m) => s + m.periodMixShare,
			0,
		);
		expect(shareSum).toBeCloseTo(1, 6);

		// 2) Only unseen models in periodUsage => falls back cleanly to cleanObs shares (sum = 1.0)
		const unseenOnlyReport = buildProviderValueReport({
			providerId: "codex",
			accountKey: "default",
			displayName: "Codex",
			harnessId: "codex",
			planName: "plus",
			userMonthlyPriceUsd: 20,
			currentWindows: [],
			observations: [
				makeMonthlyObs("monthly", "Monthly", "default", 100, "GPT-6.1 Sol"),
			],
			periodUsage: [
				{
					timestamp: t0 + 11 * DAY_MS,
					model: "BrandNewUnseenModel",
					sessionId: "s2",
					costUsd: 60,
					hasPrice: true,
					tokens: 600_000,
				},
			],
			actualPeriodDays: 30,
			actualUsageUsd: 60,
			actualTokens: 600_000,
			actualRequests: 1,
			actualSessions: 1,
		});
		const fallbackShareSum = (unseenOnlyReport.windows[0]?.models ?? []).reduce(
			(s, m) => s + m.periodMixShare,
			0,
		);
		expect(fallbackShareSum).toBeCloseTo(1, 6);
	});

	test("excludes sub-windows such as Claude seven_day_opus from weeklyModelSeries and weeklyNormalizedHistory", () => {
		const w1Mon = Date.UTC(2026, 9, 5, 0, 0, 0);
		const makeClaudeObs = (
			windowId: string,
			windowLabel: string,
			isSubWindow: boolean,
			model: string,
			usd: number,
		) => ({
			windowId,
			windowLabel,
			windowMinutes: 10_080,
			poolKey: "default",
			poolLabel: "Claude",
			isSubWindow,
			cycleStartMs: w1Mon,
			cycleEndMs: w1Mon + 2 * DAY_MS,
			resetsAt: w1Mon + 7 * DAY_MS,
			startPercent: 0,
			endPercent: 50,
			deltaPercent: 50,
			usageUsd: usd,
			tokens: 1_000_000,
			requests: 50,
			sessions: 2,
			pricedRecordRatio: 1,
			dominantModel: model,
			models: [{ model, usageUsd: usd, tokens: 1_000_000, requests: 50 }],
			impliedCapacityUsd: usd * 2,
			impliedCapacityTokens: 2_000_000,
			impliedCapacityRequests: 100,
			impliedCapacitySessions: 4,
		});

		const report = buildProviderValueReport({
			providerId: "claude",
			accountKey: "default",
			displayName: "Claude",
			harnessId: "claude",
			planName: "max_5x",
			userMonthlyPriceUsd: 100,
			currentWindows: [],
			observations: [
				makeClaudeObs("seven_day", "Weekly", false, "Claude Sonnet 5.5", 60),
				makeClaudeObs(
					"seven_day_opus",
					"Weekly Opus",
					true,
					"Claude Opus 5.5",
					40,
				),
				makeClaudeObs(
					"seven_day_sonnet",
					"Weekly Sonnet",
					true,
					"Claude Sonnet 5.5",
					30,
				),
			],
			actualPeriodDays: 30,
			actualUsageUsd: 60,
			actualTokens: 1_000_000,
			actualRequests: 50,
			actualSessions: 2,
		});

		expect(report.weeklyModelSeries).toBeDefined();
		expect(
			report.weeklyModelSeries?.every((pt) => pt.windowId === "seven_day"),
		).toBe(true);
		expect(
			report.weeklyModelSeries?.some(
				(pt) =>
					pt.windowId === "seven_day_opus" ||
					pt.windowId === "seven_day_sonnet",
			),
		).toBe(false);

		expect(report.weeklyNormalizedHistory).toHaveLength(1);
		expect(report.weeklyNormalizedHistory?.[0]?.windowId).toBe("seven_day");
	});
});
