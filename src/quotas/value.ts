import { resolveSubscriptionMonthlyPrice } from "@shared/quota-plans";
import type {
	HarnessName,
	QuotaCapacityObservation,
	QuotaHistoryPoint,
	QuotaHistorySeries,
	QuotaMetricDistribution,
	QuotaProviderId,
	QuotaProviderSnapshot,
	QuotaProviderValueReport,
	QuotaValueConfidence,
	QuotaValueHistoryPoint,
	QuotaWindow,
	QuotaWindowCadence,
	QuotaWindowCapacityEstimate,
} from "@shared/types";

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1_440;
const MONTH_MINUTES = 30 * DAY_MINUTES;
const RESET_TOLERANCE_MS = 5 * MINUTE_MS;
const ANCHOR_START_TOLERANCE_MS = 10 * MINUTE_MS;
const MIN_DELTA_PERCENT = 3;

export interface UsageCorrelationRecord {
	timestamp: number;
	model: string;
	sessionId: string;
	costUsd: number;
	hasPrice: boolean;
	tokens: number;
}

export interface WindowPoolSpec {
	poolKey: string;
	isSubWindow: boolean;
	modelMatches: (model: string) => boolean;
}

export function classifyWindowCadence(
	windowMinutes: number | null,
	windowId: string,
	windowLabel: string,
): QuotaWindowCadence {
	if (
		typeof windowMinutes === "number" &&
		Number.isFinite(windowMinutes) &&
		windowMinutes > 0
	) {
		if (windowMinutes >= 240 && windowMinutes <= 360) return "five_hour";
		if (windowMinutes >= 1_200 && windowMinutes <= 1_800) return "daily";
		if (windowMinutes >= 9_000 && windowMinutes <= 11_520) return "weekly";
		if (windowMinutes >= 28 * DAY_MINUTES) return "monthly";
	}
	const combined = `${windowId} ${windowLabel}`.toLowerCase();
	if (/(5h|five_hour|5-hour|5 hour|session)/.test(combined)) return "five_hour";
	if (/(month|monthly|30d)/.test(combined)) return "monthly";
	if (/(week|weekly|seven_day|7d|secondary)/.test(combined)) return "weekly";
	if (/(day|daily|24h)/.test(combined)) return "daily";
	return "other";
}

export function inferWindowMinutes(
	window: QuotaWindow | undefined,
	windowId: string,
	windowLabel: string,
): number | null {
	if (
		window?.windowMinutes !== null &&
		window?.windowMinutes !== undefined &&
		Number.isFinite(window.windowMinutes) &&
		window.windowMinutes > 0
	) {
		return window.windowMinutes;
	}
	const combined = `${windowId} ${windowLabel}`.toLowerCase();
	if (/(5h|five_hour|5-hour|5 hour)/.test(combined) || windowId === "primary") {
		return 300;
	}
	if (/(week|weekly|seven_day|7d)/.test(combined) || windowId === "secondary") {
		return 10_080;
	}
	if (/(daily|24h)/.test(combined)) {
		return 1_440;
	}
	if (/(month|monthly|30d)/.test(combined)) {
		return MONTH_MINUTES;
	}
	return null;
}

export function classifyWindowPool(
	providerId: QuotaProviderId,
	windowId: string,
	windowLabel: string,
): WindowPoolSpec {
	const combined = `${windowId} ${windowLabel}`.toLowerCase();
	if (providerId === "antigravity") {
		if (combined.includes("gemini")) {
			return {
				poolKey: "gemini",
				isSubWindow: false,
				modelMatches: (model) => /gemini/i.test(model),
			};
		}
		if (
			combined.includes("3p") ||
			combined.includes("claude") ||
			combined.includes("gpt")
		) {
			return {
				poolKey: "3p",
				isSubWindow: false,
				modelMatches: (model) => !/gemini/i.test(model),
			};
		}
	}
	if (providerId === "claude") {
		if (combined.includes("opus")) {
			return {
				poolKey: "default",
				isSubWindow: true,
				modelMatches: (model) => /opus/i.test(model),
			};
		}
		if (combined.includes("sonnet")) {
			return {
				poolKey: "default",
				isSubWindow: true,
				modelMatches: (model) => /sonnet/i.test(model),
			};
		}
	}
	return {
		poolKey: "default",
		isSubWindow: false,
		modelMatches: () => true,
	};
}

function percentile(sorted: readonly number[], p: number): number {
	if (sorted.length === 0) return 0;
	if (sorted.length === 1) return sorted[0] ?? 0;
	const index = (sorted.length - 1) * p;
	const lower = Math.floor(index);
	const upper = Math.ceil(index);
	const weight = index - lower;
	const lowVal = sorted[lower] ?? 0;
	const highVal = sorted[upper] ?? lowVal;
	return lowVal + (highVal - lowVal) * weight;
}

export function computeMetricDistribution(
	values: readonly number[],
): QuotaMetricDistribution {
	const finite = values
		.filter((v) => Number.isFinite(v) && v >= 0)
		.sort((a, b) => a - b);
	if (finite.length === 0) {
		return {
			sampleCount: 0,
			mean: 0,
			median: 0,
			p25: 0,
			p75: 0,
			min: 0,
			max: 0,
		};
	}
	const sum = finite.reduce((acc, v) => acc + v, 0);
	return {
		sampleCount: finite.length,
		mean: sum / finite.length,
		median: percentile(finite, 0.5),
		p25: percentile(finite, 0.25),
		p75: percentile(finite, 0.75),
		min: finite[0] ?? 0,
		max: finite[finite.length - 1] ?? 0,
	};
}

function lowerBoundByTimestamp(
	records: readonly UsageCorrelationRecord[],
	targetMs: number,
): number {
	let lo = 0;
	let hi = records.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		const item = records[mid];
		if (item && item.timestamp < targetMs) {
			lo = mid + 1;
		} else {
			hi = mid;
		}
	}
	return lo;
}

function aggregateUsageInRange(
	sortedUsage: readonly UsageCorrelationRecord[],
	fromMs: number,
	untilMs: number,
	modelMatches: (model: string) => boolean,
): {
	usageUsd: number;
	tokens: number;
	requests: number;
	sessions: number;
	pricedRecordRatio: number;
} {
	const startIdx = lowerBoundByTimestamp(sortedUsage, fromMs);
	let usageUsd = 0;
	let tokens = 0;
	let requests = 0;
	let pricedCount = 0;
	const sessions = new Set<string>();

	for (let i = startIdx; i < sortedUsage.length; i++) {
		const rec = sortedUsage[i];
		if (!rec || rec.timestamp > untilMs) break;
		if (!modelMatches(rec.model)) continue;
		requests += 1;
		tokens += rec.tokens;
		if (rec.hasPrice && Number.isFinite(rec.costUsd) && rec.costUsd > 0) {
			usageUsd += rec.costUsd;
			pricedCount += 1;
		}
		if (rec.sessionId) {
			sessions.add(rec.sessionId);
		}
	}

	return {
		usageUsd,
		tokens,
		requests,
		sessions: sessions.size,
		pricedRecordRatio: requests > 0 ? pricedCount / requests : 0,
	};
}

interface CycleGroup {
	resetsAt: number | null;
	points: QuotaHistoryPoint[];
}

function groupSeriesIntoCycles(
	points: readonly QuotaHistoryPoint[],
	durationMs: number,
): CycleGroup[] {
	const sorted = [...points]
		.filter(
			(pt) =>
				Number.isFinite(pt.capturedAt) &&
				Number.isFinite(pt.usedPercent) &&
				pt.usedPercent >= 0 &&
				pt.usedPercent <= 100,
		)
		.sort((a, b) => a.capturedAt - b.capturedAt);

	const groups: CycleGroup[] = [];
	for (const pt of sorted) {
		const last = groups[groups.length - 1];
		if (
			pt.resetsAt !== null &&
			Number.isFinite(pt.resetsAt) &&
			last &&
			last.resetsAt !== null &&
			Math.abs(last.resetsAt - pt.resetsAt) <= RESET_TOLERANCE_MS
		) {
			last.points.push(pt);
			continue;
		}
		if (pt.resetsAt === null && last && last.resetsAt === null) {
			const prev = last.points[last.points.length - 1];
			if (
				prev &&
				pt.capturedAt - prev.capturedAt <= durationMs &&
				pt.usedPercent >= prev.usedPercent - 1
			) {
				last.points.push(pt);
				continue;
			}
		}
		groups.push({
			resetsAt:
				pt.resetsAt !== null && Number.isFinite(pt.resetsAt)
					? pt.resetsAt
					: null,
			points: [pt],
		});
	}
	return groups;
}

export function extractWindowObservations(options: {
	providerId: QuotaProviderId;
	series: QuotaHistorySeries;
	windowMeta?: QuotaWindow;
	sortedUsage: readonly UsageCorrelationRecord[];
}): QuotaCapacityObservation[] {
	const { providerId, series, windowMeta, sortedUsage } = options;
	const windowLabel =
		windowMeta?.label || series.windowLabel || series.windowId;
	const windowMinutes = inferWindowMinutes(
		windowMeta,
		series.windowId,
		windowLabel,
	);
	if (windowMinutes === null || windowMinutes <= 0) {
		return [];
	}

	const durationMs = windowMinutes * MINUTE_MS;
	const pool = classifyWindowPool(providerId, series.windowId, windowLabel);
	const groups = groupSeriesIntoCycles(series.points, durationMs);
	const observations: QuotaCapacityObservation[] = [];

	for (const group of groups) {
		const first = group.points[0];
		if (!first) continue;

		let peak = first;
		for (const pt of group.points) {
			if (pt.usedPercent > peak.usedPercent) {
				peak = pt;
			}
		}

		let cycleStartMs: number;
		let startPercent: number;
		let resetsAt = group.resetsAt;

		if (resetsAt !== null) {
			const windowStart = resetsAt - durationMs;
			const plausibleWindowStart =
				first.capturedAt >= windowStart - RESET_TOLERANCE_MS &&
				first.capturedAt <= resetsAt + RESET_TOLERANCE_MS;
			const anchorFromWindowStart =
				plausibleWindowStart &&
				(first.usedPercent <= 1 ||
					first.capturedAt - windowStart <= ANCHOR_START_TOLERANCE_MS);
			if (anchorFromWindowStart) {
				cycleStartMs = windowStart;
				startPercent = 0;
			} else {
				cycleStartMs = first.capturedAt;
				startPercent = first.usedPercent;
			}
		} else {
			cycleStartMs = first.capturedAt;
			startPercent = first.usedPercent;
			resetsAt = peak.capturedAt;
		}

		const deltaPercent = peak.usedPercent - startPercent;
		if (
			!Number.isFinite(deltaPercent) ||
			deltaPercent < MIN_DELTA_PERCENT ||
			peak.capturedAt <= cycleStartMs
		) {
			continue;
		}

		const usage = aggregateUsageInRange(
			sortedUsage,
			cycleStartMs,
			peak.capturedAt,
			pool.modelMatches,
		);
		if (usage.usageUsd <= 0 || usage.requests <= 0) {
			continue;
		}

		const scale = 100 / deltaPercent;
		observations.push({
			windowId: series.windowId,
			windowLabel,
			windowMinutes,
			poolKey: pool.poolKey,
			cycleStartMs,
			cycleEndMs: peak.capturedAt,
			resetsAt,
			startPercent,
			endPercent: peak.usedPercent,
			deltaPercent,
			usageUsd: usage.usageUsd,
			tokens: usage.tokens,
			requests: usage.requests,
			sessions: usage.sessions,
			pricedRecordRatio: usage.pricedRecordRatio,
			impliedCapacityUsd: usage.usageUsd * scale,
			impliedCapacityTokens: usage.tokens * scale,
			impliedCapacityRequests: usage.requests * scale,
			impliedCapacitySessions: usage.sessions * scale,
		});
	}

	return observations;
}

function computeDeltaWeightedUsdCapacity(
	observations: readonly QuotaCapacityObservation[],
): number {
	if (observations.length === 0) return 0;
	let candidates = observations;
	if (observations.length >= 4) {
		const dist = computeMetricDistribution(
			observations.map((obs) => obs.impliedCapacityUsd),
		);
		const iqr = dist.p75 - dist.p25;
		if (iqr > 0) {
			const lower = dist.p25 - 1.5 * iqr;
			const upper = dist.p75 + 1.5 * iqr;
			const trimmed = observations.filter(
				(obs) =>
					obs.impliedCapacityUsd >= lower && obs.impliedCapacityUsd <= upper,
			);
			if (trimmed.length >= 2) {
				candidates = trimmed;
			}
		}
	}

	const totalUsd = candidates.reduce((sum, obs) => sum + obs.usageUsd, 0);
	const totalDelta = candidates.reduce((sum, obs) => sum + obs.deltaPercent, 0);
	if (totalDelta <= 0) return 0;
	return totalUsd / (totalDelta / 100);
}

export function computeImpliedMonthlyUsd(
	capacityUsd: number,
	cadence: QuotaWindowCadence,
	windowMinutes: number,
): number | null {
	if (!Number.isFinite(capacityUsd) || capacityUsd <= 0) return null;
	if (cadence === "monthly") return capacityUsd;
	if (!Number.isFinite(windowMinutes) || windowMinutes <= 0) return null;
	return capacityUsd * (MONTH_MINUTES / windowMinutes);
}

function classifyConfidence(
	totalObservations: number,
	totalDeltaPercent: number,
): QuotaValueConfidence {
	if (totalObservations <= 0) return "none";
	if (totalObservations >= 6 && totalDeltaPercent >= 120) return "high";
	if (totalObservations >= 3 && totalDeltaPercent >= 40) return "medium";
	return "low";
}

export interface BuildProviderValueReportInput {
	providerId: QuotaProviderId;
	accountKey: string;
	displayName: string;
	harnessId: HarnessName | null;
	planName: string | null;
	userMonthlyPriceUsd: number | null | undefined;
	currentWindows: readonly QuotaWindow[];
	observations: readonly QuotaCapacityObservation[];
	actualPeriodDays: number;
	actualUsageUsd: number;
	actualTokens: number;
	actualRequests: number;
	actualSessions: number;
}

export function buildProviderValueReport(
	input: BuildProviderValueReportInput,
): QuotaProviderValueReport {
	const price = resolveSubscriptionMonthlyPrice(
		input.providerId,
		input.planName,
		input.userMonthlyPriceUsd,
	);

	const windowMetaById = new Map(
		input.currentWindows.map((win) => [win.id, win]),
	);

	const byWindow = new Map<string, QuotaCapacityObservation[]>();
	for (const obs of input.observations) {
		const list = byWindow.get(obs.windowId);
		if (list) list.push(obs);
		else byWindow.set(obs.windowId, [obs]);
	}

	const windowEstimates: QuotaWindowCapacityEstimate[] = [];
	for (const [windowId, obsList] of byWindow.entries()) {
		const latest = obsList.reduce((a, b) =>
			b.cycleEndMs > a.cycleEndMs ? b : a,
		);
		const meta = windowMetaById.get(windowId);
		const windowLabel = meta?.label || latest.windowLabel || windowId;
		const windowMinutes = latest.windowMinutes;
		const cadence = classifyWindowCadence(windowMinutes, windowId, windowLabel);
		const pool = classifyWindowPool(input.providerId, windowId, windowLabel);
		const estimatedCapacityUsd = computeDeltaWeightedUsdCapacity(obsList);
		const totalDeltaPercent = obsList.reduce(
			(sum, obs) => sum + obs.deltaPercent,
			0,
		);
		const impliedMonthlyUsd = pool.isSubWindow
			? null
			: computeImpliedMonthlyUsd(estimatedCapacityUsd, cadence, windowMinutes);

		windowEstimates.push({
			windowId,
			windowLabel,
			windowMinutes,
			cadence,
			poolKey: pool.poolKey,
			isSubWindow: pool.isSubWindow,
			sampleCount: obsList.length,
			totalDeltaPercent,
			estimatedCapacityUsd,
			usdDistribution: computeMetricDistribution(
				obsList.map((o) => o.impliedCapacityUsd),
			),
			tokensDistribution: computeMetricDistribution(
				obsList.map((o) => o.impliedCapacityTokens),
			),
			requestsDistribution: computeMetricDistribution(
				obsList.map((o) => o.impliedCapacityRequests),
			),
			sessionsDistribution: computeMetricDistribution(
				obsList.map((o) => o.impliedCapacitySessions),
			),
			latestObservationAt: latest.cycleEndMs,
			impliedMonthlyUsd,
		});
	}

	const cadenceOrder: Record<QuotaWindowCadence, number> = {
		five_hour: 1,
		daily: 2,
		weekly: 3,
		monthly: 4,
		other: 5,
	};
	windowEstimates.sort((a, b) => {
		if (a.poolKey !== b.poolKey) return a.poolKey.localeCompare(b.poolKey);
		if (a.isSubWindow !== b.isSubWindow) return a.isSubWindow ? 1 : -1;
		return cadenceOrder[a.cadence] - cadenceOrder[b.cadence];
	});

	// Compute binding monthly capacity per independent pool, then sum pools.
	const poolBindings = new Map<
		string,
		{ monthlyUsd: number; cadence: QuotaWindowCadence }
	>();
	for (const est of windowEstimates) {
		if (est.isSubWindow || est.impliedMonthlyUsd === null) continue;
		const current = poolBindings.get(est.poolKey);
		if (!current || est.impliedMonthlyUsd < current.monthlyUsd) {
			poolBindings.set(est.poolKey, {
				monthlyUsd: est.impliedMonthlyUsd,
				cadence: est.cadence,
			});
		}
	}

	let estimatedMonthlyCapacityUsd: number | null = null;
	let bindingCadence: QuotaWindowCadence | null = null;
	if (poolBindings.size > 0) {
		let sum = 0;
		let dominantMonthly = -1;
		for (const binding of poolBindings.values()) {
			sum += binding.monthlyUsd;
			if (binding.monthlyUsd > dominantMonthly) {
				dominantMonthly = binding.monthlyUsd;
				bindingCadence = binding.cadence;
			}
		}
		estimatedMonthlyCapacityUsd = sum > 0 ? sum : null;
	}

	const periodMonths = Math.max(1, input.actualPeriodDays) / 30;
	const hasPositivePrice =
		price.monthlyPriceUsd !== null && price.monthlyPriceUsd > 0;
	const planMultiplier =
		hasPositivePrice &&
		estimatedMonthlyCapacityUsd !== null &&
		price.monthlyPriceUsd
			? estimatedMonthlyCapacityUsd / price.monthlyPriceUsd
			: null;
	const periodSpendUsd =
		hasPositivePrice && price.monthlyPriceUsd
			? price.monthlyPriceUsd * periodMonths
			: null;
	const realizedMultiplier =
		periodSpendUsd !== null && periodSpendUsd > 0
			? input.actualUsageUsd / periodSpendUsd
			: null;
	const periodCapacityUsd =
		estimatedMonthlyCapacityUsd !== null
			? estimatedMonthlyCapacityUsd * periodMonths
			: null;
	const utilizationRatio =
		periodCapacityUsd !== null && periodCapacityUsd > 0
			? input.actualUsageUsd / periodCapacityUsd
			: null;

	const history: QuotaValueHistoryPoint[] = [...input.observations]
		.sort((a, b) => a.cycleEndMs - b.cycleEndMs)
		.map((obs) => {
			const meta = windowMetaById.get(obs.windowId);
			const windowLabel = meta?.label || obs.windowLabel || obs.windowId;
			const cadence = classifyWindowCadence(
				obs.windowMinutes,
				obs.windowId,
				windowLabel,
			);
			const pool = classifyWindowPool(
				input.providerId,
				obs.windowId,
				windowLabel,
			);
			const impliedMonthlyUsd = pool.isSubWindow
				? null
				: computeImpliedMonthlyUsd(
						obs.impliedCapacityUsd,
						cadence,
						obs.windowMinutes,
					);
			const impliedPlanMultiplier =
				hasPositivePrice && impliedMonthlyUsd !== null && price.monthlyPriceUsd
					? impliedMonthlyUsd / price.monthlyPriceUsd
					: null;
			return {
				timestamp: obs.cycleEndMs,
				resetsAt: obs.resetsAt,
				windowId: obs.windowId,
				windowLabel,
				cadence,
				poolKey: obs.poolKey,
				deltaPercent: obs.deltaPercent,
				impliedCapacityUsd: obs.impliedCapacityUsd,
				impliedMonthlyUsd,
				impliedPlanMultiplier,
				tokens: obs.impliedCapacityTokens,
				requests: obs.impliedCapacityRequests,
				sessions: obs.impliedCapacitySessions,
			};
		});

	const totalObservations = input.observations.length;
	const totalDeltaPercent = input.observations.reduce(
		(sum, obs) => sum + obs.deltaPercent,
		0,
	);

	return {
		providerId: input.providerId,
		accountKey: input.accountKey,
		displayName: input.displayName,
		harnessId: input.harnessId,
		planName: input.planName,
		monthlyPriceUsd: price.monthlyPriceUsd,
		priceSource: price.priceSource,
		inferredMonthlyPriceUsd: price.inferredMonthlyPriceUsd,
		estimatedMonthlyCapacityUsd,
		planMultiplier,
		bindingCadence,
		actualPeriodDays: input.actualPeriodDays,
		actualUsageUsd: input.actualUsageUsd,
		actualTokens: input.actualTokens,
		actualRequests: input.actualRequests,
		actualSessions: input.actualSessions,
		realizedMultiplier,
		utilizationRatio,
		totalObservations,
		confidence: classifyConfidence(totalObservations, totalDeltaPercent),
		windows: windowEstimates,
		history,
	};
}

export function mergeCapacityObservations(
	persisted: readonly QuotaCapacityObservation[],
	computed: readonly QuotaCapacityObservation[],
): QuotaCapacityObservation[] {
	const merged = new Map<string, QuotaCapacityObservation>();
	const keyOf = (obs: QuotaCapacityObservation) =>
		`${obs.windowId}\0${Math.round(obs.resetsAt / RESET_TOLERANCE_MS)}`;

	for (const obs of persisted) {
		merged.set(keyOf(obs), obs);
	}
	for (const obs of computed) {
		const key = keyOf(obs);
		const existing = merged.get(key);
		if (
			!existing ||
			obs.deltaPercent >= existing.deltaPercent ||
			obs.cycleEndMs > existing.cycleEndMs
		) {
			merged.set(key, obs);
		}
	}

	return Array.from(merged.values()).sort(
		(a, b) => a.cycleEndMs - b.cycleEndMs,
	);
}

export function extractProviderObservations(options: {
	snapshot: QuotaProviderSnapshot;
	seriesList: readonly QuotaHistorySeries[];
	sortedUsage: readonly UsageCorrelationRecord[];
}): QuotaCapacityObservation[] {
	const windowMetaById = new Map(
		options.snapshot.windows.map((win) => [win.id, win]),
	);
	const all: QuotaCapacityObservation[] = [];
	for (const series of options.seriesList) {
		if (series.providerId !== options.snapshot.providerId) continue;
		const obs = extractWindowObservations({
			providerId: options.snapshot.providerId,
			series,
			windowMeta: windowMetaById.get(series.windowId),
			sortedUsage: options.sortedUsage,
		});
		for (const item of obs) {
			all.push(item);
		}
	}
	return all;
}
