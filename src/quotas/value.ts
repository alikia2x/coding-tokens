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

export const QUOTA_VALUE_LOGIC_VERSION = 2;

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 1_440;
const MONTH_MINUTES = 30 * DAY_MINUTES;
const RESET_TOLERANCE_MS = 5 * MINUTE_MS;
const ANCHOR_START_TOLERANCE_MS = 10 * MINUTE_MS;
const EXTENDED_ANCHOR_TOLERANCE_MS = 90 * MINUTE_MS;
const MIN_DELTA_PERCENT = 10;
const MIN_PRICED_RECORD_RATIO = 0.8;
const RECENCY_HALF_LIFE_DAYS = 21;
const REGIME_MIN_DELTA_PERCENT = 25;
const REGIME_SHIFT_FACTOR = 2;
const REGIME_MEMBER_FACTOR = 1.5;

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
	dominantModel: string | null;
} {
	const startIdx = lowerBoundByTimestamp(sortedUsage, fromMs);
	let usageUsd = 0;
	let tokens = 0;
	let requests = 0;
	let pricedCount = 0;
	let pricedTokens = 0;
	const sessions = new Set<string>();
	const costByModel = new Map<string, number>();

	for (let i = startIdx; i < sortedUsage.length; i++) {
		const rec = sortedUsage[i];
		if (!rec || rec.timestamp > untilMs) break;
		if (!modelMatches(rec.model)) continue;
		const recTokens = Math.max(0, Number.isFinite(rec.tokens) ? rec.tokens : 0);
		requests += 1;
		tokens += recTokens;
		if (rec.hasPrice && Number.isFinite(rec.costUsd) && rec.costUsd > 0) {
			usageUsd += rec.costUsd;
			pricedCount += 1;
			pricedTokens += recTokens;
			const modelName = rec.model.trim();
			if (modelName) {
				costByModel.set(
					modelName,
					(costByModel.get(modelName) ?? 0) + rec.costUsd,
				);
			}
		}
		if (rec.sessionId) {
			sessions.add(rec.sessionId);
		}
	}

	let dominantModel: string | null = null;
	let maxModelCost = 0;
	for (const [model, cost] of costByModel.entries()) {
		if (cost > maxModelCost) {
			maxModelCost = cost;
			dominantModel = model;
		}
	}

	const pricedRecordRatio =
		tokens > 0
			? pricedTokens / tokens
			: requests > 0
				? pricedCount / requests
				: 0;

	return {
		usageUsd,
		tokens,
		requests,
		sessions: sessions.size,
		pricedRecordRatio,
		dominantModel,
	};
}

interface CycleGroup {
	resetsAt: number | null;
	points: QuotaHistoryPoint[];
	lastZero: { capturedAt: number; resetsAt: number | null } | null;
	prevPointAt: number | null;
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
	let pendingZero: { capturedAt: number; resetsAt: number | null } | null =
		null;
	let lastAnyAt: number | null = null;
	let sawResetToZeroSinceLast = false;

	for (const pt of sorted) {
		const ptReset =
			pt.resetsAt !== null && Number.isFinite(pt.resetsAt) ? pt.resetsAt : null;

		// Idle zero-usage polls often slide resetsAt forward every tick; track the latest
		// zero-baseline anchor for the upcoming active cycle instead of emitting pseudo-groups.
		if (pt.usedPercent <= 0) {
			pendingZero = { capturedAt: pt.capturedAt, resetsAt: ptReset };
			lastAnyAt = pt.capturedAt;
			const last = groups[groups.length - 1];
			if (last && last.points.length > 0) {
				const maxUsed = last.points.reduce(
					(m, p) => Math.max(p.usedPercent, m),
					0,
				);
				if (maxUsed >= 5) {
					sawResetToZeroSinceLast = true;
				}
			}
			continue;
		}

		const last = groups[groups.length - 1];

		if (
			!sawResetToZeroSinceLast &&
			ptReset !== null &&
			last &&
			last.resetsAt !== null &&
			Math.abs(last.resetsAt - ptReset) <= RESET_TOLERANCE_MS
		) {
			const prev = last.points[last.points.length - 1];
			if (!prev || !(prev.usedPercent > 15 && pt.usedPercent <= 2)) {
				last.points.push(pt);
				lastAnyAt = pt.capturedAt;
				pendingZero = null;
				continue;
			}
		}

		if (
			!sawResetToZeroSinceLast &&
			ptReset === null &&
			last &&
			last.resetsAt === null
		) {
			const first = last.points[0];
			const peakUsed = last.points.reduce(
				(m, p) => Math.max(p.usedPercent, m),
				0,
			);
			// Allow small non-monotonic micro-jitter (up to 5%) without splitting before true peak,
			// while bounding total span so reset-free series cannot span multiple windows.
			if (
				first &&
				pt.capturedAt - first.capturedAt <= durationMs + RESET_TOLERANCE_MS &&
				pt.usedPercent >= peakUsed - 5
			) {
				last.points.push(pt);
				lastAnyAt = pt.capturedAt;
				pendingZero = null;
				continue;
			}
		}

		groups.push({
			resetsAt: ptReset,
			points: [pt],
			lastZero: pendingZero,
			prevPointAt: lastAnyAt,
		});
		pendingZero = null;
		sawResetToZeroSinceLast = false;
		lastAnyAt = pt.capturedAt;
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
			const sameResetAsZero =
				group.lastZero !== null &&
				group.lastZero.resetsAt !== null &&
				Math.abs(group.lastZero.resetsAt - resetsAt) <= RESET_TOLERANCE_MS;
			const withinDefaultTolerance =
				first.capturedAt - windowStart <= ANCHOR_START_TOLERANCE_MS;
			const withinExtendedTolerance =
				first.capturedAt - windowStart <=
				Math.min(EXTENDED_ANCHOR_TOLERANCE_MS, durationMs * 0.35);
			const hasPriorPollCoverage =
				(group.lastZero !== null &&
					group.lastZero.capturedAt <= first.capturedAt &&
					windowStart - group.lastZero.capturedAt <=
						EXTENDED_ANCHOR_TOLERANCE_MS) ||
				(group.prevPointAt !== null &&
					group.prevPointAt <= windowStart + RESET_TOLERANCE_MS &&
					windowStart - group.prevPointAt <= EXTENDED_ANCHOR_TOLERANCE_MS);
			const anchorFromWindowStart =
				plausibleWindowStart &&
				(first.usedPercent <= 1 ||
					withinDefaultTolerance ||
					(withinExtendedTolerance && hasPriorPollCoverage));
			if (sameResetAsZero && group.lastZero) {
				cycleStartMs = plausibleWindowStart
					? windowStart
					: group.lastZero.capturedAt;
				startPercent = 0;
			} else if (anchorFromWindowStart) {
				cycleStartMs = windowStart;
				startPercent = 0;
			} else {
				cycleStartMs = first.capturedAt;
				startPercent = first.usedPercent;
			}
		} else {
			const zeroAnchorTolerance = Math.min(
				EXTENDED_ANCHOR_TOLERANCE_MS,
				durationMs * 0.35,
			);
			if (
				group.lastZero !== null &&
				first.capturedAt - group.lastZero.capturedAt <= zeroAnchorTolerance
			) {
				cycleStartMs = group.lastZero.capturedAt;
				startPercent = 0;
			} else {
				cycleStartMs = first.capturedAt;
				startPercent = first.usedPercent;
			}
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
		if (
			usage.usageUsd <= 0 ||
			usage.requests <= 0 ||
			usage.pricedRecordRatio < MIN_PRICED_RECORD_RATIO
		) {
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
			dominantModel: usage.dominantModel,
			impliedCapacityUsd: usage.usageUsd * scale,
			impliedCapacityTokens: usage.tokens * scale,
			impliedCapacityRequests: usage.requests * scale,
			impliedCapacitySessions: usage.sessions * scale,
		});
	}

	return observations;
}

function weightedQuantile(
	items: readonly { value: number; weight: number }[],
	p: number,
): number {
	const sorted = items
		.filter((item) => item.weight > 0 && Number.isFinite(item.value))
		.sort((a, b) => a.value - b.value);
	if (sorted.length === 0) return 0;
	if (sorted.length === 1) return sorted[0]?.value ?? 0;

	const totalWeight = sorted.reduce((sum, item) => sum + item.weight, 0);
	if (totalWeight <= 0) return 0;

	const midpoints: number[] = [];
	let acc = 0;
	for (const item of sorted) {
		midpoints.push((acc + item.weight / 2) / totalWeight);
		acc += item.weight;
	}

	const first = sorted[0];
	const last = sorted[sorted.length - 1];
	const firstMid = midpoints[0] ?? 0;
	const lastMid = midpoints[midpoints.length - 1] ?? 1;
	if (p <= firstMid) return first?.value ?? 0;
	if (p >= lastMid) return last?.value ?? 0;

	for (let i = 1; i < sorted.length; i++) {
		const curMid = midpoints[i] ?? 1;
		if (p <= curMid) {
			const prevMid = midpoints[i - 1] ?? 0;
			const prevVal = sorted[i - 1]?.value ?? 0;
			const curVal = sorted[i]?.value ?? prevVal;
			const span = curMid - prevMid;
			const t = span > 0 ? (p - prevMid) / span : 0;
			return prevVal + (curVal - prevVal) * t;
		}
	}
	return last?.value ?? 0;
}

function computeRecencyTrimmedUsdCapacity(
	observations: readonly QuotaCapacityObservation[],
): number {
	if (observations.length === 0) return 0;
	if (observations.length === 1) {
		return observations[0]?.impliedCapacityUsd ?? 0;
	}

	let latestEndMs = observations[0]?.cycleEndMs ?? 0;
	for (const obs of observations) {
		if (obs.cycleEndMs > latestEndMs) {
			latestEndMs = obs.cycleEndMs;
		}
	}
	const halfLifeMs = RECENCY_HALF_LIFE_DAYS * DAY_MS;
	const recencyWeightOf = (obs: QuotaCapacityObservation): number => {
		const ageMs = Math.max(0, latestEndMs - obs.cycleEndMs);
		return 0.5 ** (ageMs / halfLifeMs);
	};

	// Operate in log-space weighted by deltaPercent * pricedRecordRatio * recency so
	// recent high-coverage cycles anchor the estimate while still filtering outliers.
	const weighted = observations.map((obs) => ({
		value: Math.log(obs.impliedCapacityUsd),
		weight:
			obs.deltaPercent *
			Math.max(0.1, obs.pricedRecordRatio) *
			recencyWeightOf(obs),
	}));
	const logMed = weightedQuantile(weighted, 0.5);
	const med = Math.exp(logMed);

	let factor: number;
	if (observations.length < 4) {
		factor = 2.2;
	} else {
		const devs = weighted.map((item) => ({
			value: Math.abs(item.value - logMed),
			weight: item.weight,
		}));
		const mad = weightedQuantile(devs, 0.5);
		const sigma = Math.max(1.4826 * mad, Math.log(1.35));
		factor = Math.min(Math.max(Math.exp(2.2 * sigma), 2.2), 3.0);
	}
	const lower = med / factor;
	const upper = med * factor;

	const trimmed = observations.filter(
		(obs) => obs.impliedCapacityUsd >= lower && obs.impliedCapacityUsd <= upper,
	);
	if (trimmed.length === 0) {
		return med;
	}

	let totalUsd = 0;
	let totalDelta = 0;
	for (const obs of trimmed) {
		const w = recencyWeightOf(obs);
		totalUsd += obs.usageUsd * w;
		totalDelta += obs.deltaPercent * w;
	}
	if (totalDelta <= 0) return 0;
	return totalUsd / (totalDelta / 100);
}

function computeDeltaWeightedUsdCapacity(
	observations: readonly QuotaCapacityObservation[],
): number {
	const qualityPool = observations.filter(
		(obs) =>
			Number.isFinite(obs.impliedCapacityUsd) &&
			obs.impliedCapacityUsd > 0 &&
			Number.isFinite(obs.deltaPercent) &&
			obs.deltaPercent > 0 &&
			obs.pricedRecordRatio >= MIN_PRICED_RECORD_RATIO,
	);
	const basePool =
		qualityPool.length > 0
			? qualityPool
			: observations.filter(
					(obs) =>
						Number.isFinite(obs.impliedCapacityUsd) &&
						obs.impliedCapacityUsd > 0 &&
						Number.isFinite(obs.deltaPercent) &&
						obs.deltaPercent > 0,
				);
	if (basePool.length === 0) return 0;
	if (basePool.length === 1) return basePool[0]?.impliedCapacityUsd ?? 0;

	const sorted = [...basePool].sort((a, b) => a.cycleEndMs - b.cycleEndMs);

	// Detect the most recent >=2x regime shift backed by at least one substantial
	// cycle (deltaPercent >= 25%) and anchor capacity on the current regime instead
	// of clipping it away as a 90-day outlier.
	let regimeStart: number | null = null;
	if (sorted.length >= 3) {
		for (let k = sorted.length - 1; k >= 1; k--) {
			const older = sorted.slice(0, k);
			const recent = sorted.slice(k);
			if (older.length < 2 && recent.length < 2) continue;
			if (!recent.some((obs) => obs.deltaPercent >= REGIME_MIN_DELTA_PERCENT)) {
				continue;
			}
			const olderCap = computeRecencyTrimmedUsdCapacity(older);
			const recentCap = computeRecencyTrimmedUsdCapacity(recent);
			if (olderCap <= 0 || recentCap <= 0) continue;
			const ratio = recentCap / olderCap;
			if (ratio < REGIME_SHIFT_FACTOR && ratio > 1 / REGIME_SHIFT_FACTOR) {
				if (regimeStart !== null) break;
				continue;
			}
			const isUp = ratio >= REGIME_SHIFT_FACTOR;
			const allInRegime = recent.every((obs) =>
				isUp
					? obs.impliedCapacityUsd >= olderCap * REGIME_MEMBER_FACTOR
					: obs.impliedCapacityUsd <= olderCap / REGIME_MEMBER_FACTOR,
			);
			if (!allInRegime) {
				break;
			}
			regimeStart = k;
		}
	}

	const activePool = regimeStart !== null ? sorted.slice(regimeStart) : sorted;
	return computeRecencyTrimmedUsdCapacity(activePool);
}

export function computeImpliedMonthlyUsd(
	capacityUsd: number,
	cadence: QuotaWindowCadence,
	windowMinutes: number,
): number | null {
	if (!Number.isFinite(capacityUsd) || capacityUsd <= 0) return null;
	if (cadence === "monthly") return capacityUsd;
	if (!Number.isFinite(windowMinutes) || windowMinutes <= 0) return null;
	// Short burst rate-limit windows (such as 5-hour session caps) are not sustainable
	// monthly allowances; multiplying them by 43200 / windowMinutes (144x) produces
	// misleadingly inflated monthly capacity and multiplier figures.
	if (cadence === "five_hour" || windowMinutes < DAY_MINUTES) return null;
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
	nowMs?: number;
}

function calendarBucketStartMs(
	timestampMs: number,
	cadence: QuotaWindowCadence,
): number | null {
	if (cadence !== "daily" && cadence !== "weekly" && cadence !== "monthly") {
		return null;
	}
	const d = new Date(timestampMs);
	if (cadence === "daily") {
		return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
	}
	if (cadence === "weekly") {
		const dayIdx = (d.getUTCDay() + 6) % 7;
		return Date.UTC(
			d.getUTCFullYear(),
			d.getUTCMonth(),
			d.getUTCDate() - dayIdx,
		);
	}
	return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function pickBucketDominantModel(
	observations: readonly QuotaCapacityObservation[],
): string | null {
	const costByModel = new Map<string, number>();
	for (const obs of observations) {
		const model = obs.dominantModel?.trim();
		if (!model || !Number.isFinite(obs.usageUsd) || obs.usageUsd <= 0) {
			continue;
		}
		costByModel.set(model, (costByModel.get(model) ?? 0) + obs.usageUsd);
	}
	let dominant: string | null = null;
	let maxCost = 0;
	for (const [model, cost] of costByModel.entries()) {
		if (cost > maxCost) {
			maxCost = cost;
			dominant = model;
		}
	}
	return dominant;
}

export function buildValueHistory(options: {
	providerId: QuotaProviderId;
	observations: readonly QuotaCapacityObservation[];
	windowMetaById?: ReadonlyMap<string, QuotaWindow>;
	monthlyPriceUsd: number | null;
}): QuotaValueHistoryPoint[] {
	const { providerId, observations, windowMetaById, monthlyPriceUsd } = options;
	const hasPositivePrice =
		monthlyPriceUsd !== null &&
		Number.isFinite(monthlyPriceUsd) &&
		monthlyPriceUsd > 0;

	const sortedValid = [...observations]
		.filter(
			(obs) =>
				Number.isFinite(obs.cycleEndMs) &&
				Number.isFinite(obs.deltaPercent) &&
				obs.deltaPercent > 0 &&
				Number.isFinite(obs.usageUsd) &&
				obs.usageUsd > 0 &&
				Number.isFinite(obs.impliedCapacityUsd) &&
				obs.impliedCapacityUsd > 0,
		)
		.sort((a, b) => a.cycleEndMs - b.cycleEndMs);

	const history: QuotaValueHistoryPoint[] = [];
	const buckets = new Map<
		string,
		{
			bucketStartMs: number;
			cadence: QuotaWindowCadence;
			windowLabel: string;
			isSubWindow: boolean;
			observations: QuotaCapacityObservation[];
		}
	>();

	for (const obs of sortedValid) {
		const meta = windowMetaById?.get(obs.windowId);
		const windowLabel = meta?.label || obs.windowLabel || obs.windowId;
		const cadence = classifyWindowCadence(
			obs.windowMinutes,
			obs.windowId,
			windowLabel,
		);
		const pool = classifyWindowPool(providerId, obs.windowId, windowLabel);
		const bucketStartMs = calendarBucketStartMs(obs.cycleEndMs, cadence);

		if (bucketStartMs === null) {
			const impliedMonthlyUsd = pool.isSubWindow
				? null
				: computeImpliedMonthlyUsd(
						obs.impliedCapacityUsd,
						cadence,
						obs.windowMinutes,
					);
			const impliedPlanMultiplier =
				hasPositivePrice && impliedMonthlyUsd !== null && monthlyPriceUsd
					? impliedMonthlyUsd / monthlyPriceUsd
					: null;
			history.push({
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
				dominantModel: obs.dominantModel ?? null,
			});
			continue;
		}

		const key = `${obs.windowId}\0${bucketStartMs}`;
		const existing = buckets.get(key);
		if (existing) {
			existing.observations.push(obs);
		} else {
			buckets.set(key, {
				bucketStartMs,
				cadence,
				windowLabel,
				isSubWindow: pool.isSubWindow,
				observations: [obs],
			});
		}
	}

	for (const bucket of buckets.values()) {
		const first = bucket.observations[0];
		if (!first) continue;
		let latest = first;
		let totalDeltaPercent = 0;
		let totalUsageUsd = 0;
		let totalTokens = 0;
		let totalRequests = 0;
		let totalSessions = 0;
		for (const obs of bucket.observations) {
			if (obs.cycleEndMs > latest.cycleEndMs) {
				latest = obs;
			}
			totalDeltaPercent += obs.deltaPercent;
			totalUsageUsd += obs.usageUsd;
			totalTokens += obs.tokens;
			totalRequests += obs.requests;
			totalSessions += obs.sessions;
		}
		if (totalDeltaPercent <= 0 || totalUsageUsd <= 0) continue;

		const scale = 100 / totalDeltaPercent;
		const impliedCapacityUsd = totalUsageUsd * scale;
		const impliedMonthlyUsd = bucket.isSubWindow
			? null
			: computeImpliedMonthlyUsd(
					impliedCapacityUsd,
					bucket.cadence,
					latest.windowMinutes,
				);
		const impliedPlanMultiplier =
			hasPositivePrice && impliedMonthlyUsd !== null && monthlyPriceUsd
				? impliedMonthlyUsd / monthlyPriceUsd
				: null;

		history.push({
			timestamp: bucket.bucketStartMs,
			resetsAt: latest.resetsAt,
			windowId: latest.windowId,
			windowLabel: bucket.windowLabel,
			cadence: bucket.cadence,
			poolKey: latest.poolKey,
			deltaPercent: totalDeltaPercent,
			impliedCapacityUsd,
			impliedMonthlyUsd,
			impliedPlanMultiplier,
			tokens: totalTokens * scale,
			requests: totalRequests * scale,
			sessions: totalSessions * scale,
			dominantModel: pickBucketDominantModel(bucket.observations),
		});
	}

	history.sort((a, b) => {
		if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
		return a.windowId.localeCompare(b.windowId);
	});

	return history;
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

	const hasExplicitUsdLimit = (win: QuotaWindow | undefined): number | null => {
		if (!win) return null;
		if (win.unit?.trim().toUpperCase() !== "USD") return null;
		if (
			typeof win.limitAmount !== "number" ||
			!Number.isFinite(win.limitAmount) ||
			win.limitAmount <= 0
		) {
			return null;
		}
		return win.limitAmount;
	};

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
		const explicitUsdLimit = hasExplicitUsdLimit(meta);
		const estimatedCapacityUsd =
			explicitUsdLimit ?? computeDeltaWeightedUsdCapacity(obsList);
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

	for (const win of input.currentWindows) {
		if (byWindow.has(win.id)) continue;
		const explicitUsdLimit = hasExplicitUsdLimit(win);
		if (explicitUsdLimit === null) continue;
		const inferredMinutes = inferWindowMinutes(win, win.id, win.label);
		const cadence = classifyWindowCadence(inferredMinutes, win.id, win.label);
		const windowMinutes =
			inferredMinutes ?? (cadence === "monthly" ? MONTH_MINUTES : 0);
		const pool = classifyWindowPool(input.providerId, win.id, win.label);
		const impliedMonthlyUsd = pool.isSubWindow
			? null
			: computeImpliedMonthlyUsd(explicitUsdLimit, cadence, windowMinutes);
		const emptyDist = computeMetricDistribution([]);

		windowEstimates.push({
			windowId: win.id,
			windowLabel: win.label || win.id,
			windowMinutes,
			cadence,
			poolKey: pool.poolKey,
			isSubWindow: pool.isSubWindow,
			sampleCount: 0,
			totalDeltaPercent: 0,
			estimatedCapacityUsd: explicitUsdLimit,
			usdDistribution: emptyDist,
			tokensDistribution: emptyDist,
			requestsDistribution: emptyDist,
			sessionsDistribution: emptyDist,
			latestObservationAt: 0,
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
		{
			windowId: string;
			windowMinutes: number;
			estimatedCapacityUsd: number;
			explicitUsdLimit: number | null;
			monthlyUsd: number;
			cadence: QuotaWindowCadence;
		}
	>();
	for (const est of windowEstimates) {
		if (est.isSubWindow || est.impliedMonthlyUsd === null) continue;
		const current = poolBindings.get(est.poolKey);
		if (!current || est.impliedMonthlyUsd < current.monthlyUsd) {
			poolBindings.set(est.poolKey, {
				windowId: est.windowId,
				windowMinutes: est.windowMinutes,
				estimatedCapacityUsd: est.estimatedCapacityUsd,
				explicitUsdLimit: hasExplicitUsdLimit(windowMetaById.get(est.windowId)),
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

	const effectivePeriodDays = Math.max(1, input.actualPeriodDays);
	const periodMonths = effectivePeriodDays / 30;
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

	// Compute contemporaneous capacity over periodDays for each binding pool so
	// regime shifts and bonus reset-credit cycles are reflected honestly without
	// stale 90d extrapolation mismatch.
	let periodEndMs =
		typeof input.nowMs === "number" && Number.isFinite(input.nowMs)
			? input.nowMs
			: 0;
	if (periodEndMs <= 0) {
		for (const obs of input.observations) {
			if (obs.cycleEndMs > periodEndMs) {
				periodEndMs = obs.cycleEndMs;
			}
		}
	}
	const periodStartMs = periodEndMs - effectivePeriodDays * DAY_MS;

	let periodCapacityUsd = 0;
	for (const binding of poolBindings.values()) {
		const nominalCycles =
			binding.windowMinutes > 0
				? (effectivePeriodDays * DAY_MINUTES) / binding.windowMinutes
				: periodMonths;
		const winObs = byWindow.get(binding.windowId) ?? [];
		const periodObs =
			periodEndMs > 0
				? winObs.filter(
						(obs) =>
							obs.cycleEndMs >= periodStartMs && obs.cycleEndMs <= periodEndMs,
					)
				: [];

		let observedPeriodCap = 0;
		for (const obs of periodObs) {
			if (binding.explicitUsdLimit !== null) {
				observedPeriodCap += binding.explicitUsdLimit;
			} else if (
				obs.deltaPercent < REGIME_MIN_DELTA_PERCENT &&
				(obs.impliedCapacityUsd < binding.estimatedCapacityUsd * 0.4 ||
					obs.impliedCapacityUsd > binding.estimatedCapacityUsd * 2.5)
			) {
				observedPeriodCap += binding.estimatedCapacityUsd;
			} else {
				observedPeriodCap += obs.impliedCapacityUsd;
			}
		}
		const missingCycles = Math.max(0, nominalCycles - periodObs.length);
		periodCapacityUsd +=
			observedPeriodCap + missingCycles * binding.estimatedCapacityUsd;
	}

	const utilizationRatio =
		periodCapacityUsd > 0 ? input.actualUsageUsd / periodCapacityUsd : null;

	const history = buildValueHistory({
		providerId: input.providerId,
		observations: input.observations,
		windowMetaById,
		monthlyPriceUsd: price.monthlyPriceUsd,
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
