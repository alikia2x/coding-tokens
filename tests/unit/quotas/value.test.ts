import { describe, expect, test } from "bun:test";
import {
	inferPlanMonthlyPriceUsd,
	resolveSubscriptionMonthlyPrice,
} from "@shared/quota-plans";
import type { QuotaHistorySeries, QuotaWindow } from "@shared/types";
import {
	buildProviderValueReport,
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
		expect(inferPlanMonthlyPriceUsd("antigravity", null)).toBeNull();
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
});
