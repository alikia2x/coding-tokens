import { resolveSubscriptionMonthlyPrice } from "@shared/quota-plans";
import type {
	HarnessName,
	QuotaCapacityObservation,
	QuotaCycleModelUsage,
	QuotaHistoryPoint,
	QuotaHistorySeries,
	QuotaMetricDistribution,
	QuotaModelCapacityEstimate,
	QuotaPoolValueSummary,
	QuotaProviderId,
	QuotaProviderSnapshot,
	QuotaProviderValueReport,
	QuotaSolverDiagnostics,
	QuotaValueConfidence,
	QuotaValueHistoryPoint,
	QuotaValueWeeklyIndexPoint,
	QuotaValueWeeklyModelPoint,
	QuotaWindow,
	QuotaWindowCadence,
	QuotaWindowCapacityEstimate,
} from "@shared/types";

export const QUOTA_VALUE_LOGIC_VERSION = 3;

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1_440;
const MONTH_MINUTES = 30 * DAY_MINUTES;
const RESET_TOLERANCE_MS = 5 * MINUTE_MS;
const ANCHOR_START_TOLERANCE_MS = 10 * MINUTE_MS;
const EXTENDED_ANCHOR_TOLERANCE_MS = 90 * MINUTE_MS;

const MIN_DELTA_PERCENT = 5;
const MAX_CLEAN_END_PERCENT = 99;
const MIN_PRICED_RECORD_RATIO = 0.8;
const MIN_CLEAN_USAGE_USD = 0.1;
const PURE_MODEL_TOKEN_SHARE = 0.9;
const OTHER_MODEL_KEY = "__OTHER__";
const CV_ALPHA_GRID = [
	1.0, 0.5, 0.25, 0.1, 0.05, 0.01, 0.005, 0.001, 0.0001,
] as const;

const DISJOINT_POOL_SETS: Partial<
	Record<QuotaProviderId, ReadonlySet<string>>
> = {
	antigravity: new Set(["gemini", "3p"]),
	codex: new Set(["default", "codex-spark"]),
	gemini: new Set(["pro", "flash", "flash_lite"]),
};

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
	poolLabel: string;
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

export function poolModelMatcher(
	providerId: QuotaProviderId,
	poolKey: string,
	windowId = "",
	windowLabel = "",
): (model: string) => boolean {
	if (providerId === "antigravity") {
		if (poolKey === "gemini") return (model) => /gemini/i.test(model);
		if (poolKey === "3p") return (model) => !/gemini/i.test(model);
	}
	if (providerId === "codex") {
		if (poolKey === "codex-spark") return (model) => /spark/i.test(model);
		if (poolKey === "default") return (model) => !/spark/i.test(model);
	}
	if (providerId === "claude") {
		const combined = `${windowId} ${windowLabel}`.toLowerCase();
		if (combined.includes("opus")) return (model) => /opus/i.test(model);
		if (combined.includes("sonnet")) return (model) => /sonnet/i.test(model);
		if (combined.includes("fable")) return (model) => /fable/i.test(model);
		if (windowId.startsWith("seven_day_")) {
			const slug = windowId.slice("seven_day_".length).toLowerCase();
			if (slug) return (model) => model.toLowerCase().includes(slug);
		}
	}
	if (providerId === "gemini") {
		if (poolKey === "flash_lite") return (model) => /lite/i.test(model);
		if (poolKey === "pro") return (model) => /pro/i.test(model);
		if (poolKey === "flash") {
			return (model) => /flash/i.test(model) && !/lite/i.test(model);
		}
	}
	if (providerId === "zai" && poolKey === "mcp") {
		return () => false;
	}
	return () => true;
}

export function classifyWindowPool(
	providerId: QuotaProviderId,
	windowId: string,
	windowLabel: string,
	windowMeta?: QuotaWindow,
): WindowPoolSpec {
	const combined = `${windowId} ${windowLabel}`.toLowerCase();

	let poolKey = "default";
	let poolLabel = "Default";
	let isSubWindow = false;

	if (providerId === "antigravity") {
		if (combined.includes("gemini")) {
			poolKey = "gemini";
			poolLabel = "Gemini";
		} else if (
			combined.includes("3p") ||
			combined.includes("claude") ||
			combined.includes("gpt") ||
			combined.includes("sonnet") ||
			combined.includes("opus")
		) {
			poolKey = "3p";
			poolLabel = "Claude/GPT";
		}
	} else if (providerId === "codex") {
		if (combined.includes("spark")) {
			poolKey = "codex-spark";
			poolLabel = "Codex Spark";
		} else if (
			windowId === "primary" ||
			windowId === "secondary" ||
			combined.includes("5-hour") ||
			combined.includes("weekly")
		) {
			poolKey = "default";
			poolLabel = "Codex";
		} else {
			poolKey = windowId.replace(/_primary$/, "") || "default";
			poolLabel = windowLabel || windowId;
		}
	} else if (providerId === "claude") {
		poolKey = "default";
		poolLabel = "Claude";
		isSubWindow =
			combined.includes("opus") ||
			combined.includes("sonnet") ||
			combined.includes("fable") ||
			(windowId.startsWith("seven_day_") && windowId !== "seven_day");
	} else if (providerId === "gemini") {
		if (combined.includes("lite")) {
			poolKey = "flash_lite";
			poolLabel = "Gemini Flash Lite";
		} else if (combined.includes("pro")) {
			poolKey = "pro";
			poolLabel = "Gemini Pro";
		} else if (combined.includes("flash")) {
			poolKey = "flash";
			poolLabel = "Gemini Flash";
		}
	} else if (providerId === "factory") {
		if (combined.includes("core")) {
			poolKey = "core";
			poolLabel = "Core";
		} else if (combined.includes("premium")) {
			poolKey = "premium";
			poolLabel = "Premium tokens";
		} else {
			poolKey = "standard";
			poolLabel = "Standard";
		}
	} else if (providerId === "copilot") {
		if (combined.includes("premium")) {
			poolKey = "premium";
			poolLabel = "Premium";
		} else if (combined.includes("chat")) {
			poolKey = "chat";
			poolLabel = "Chat";
		}
	} else if (providerId === "windsurf") {
		if (combined.includes("prompt")) {
			poolKey = "prompt_credits";
			poolLabel = "Prompt credits";
		} else if (combined.includes("flow")) {
			poolKey = "flow_credits";
			poolLabel = "Flow credits";
		} else {
			poolKey = "default";
			poolLabel = "Default";
		}
	} else if (providerId === "zai") {
		if (combined.includes("mcp")) {
			poolKey = "mcp";
			poolLabel = "MCP tools";
		} else {
			poolKey = "default";
			poolLabel = "Coding Plan";
		}
	}

	if (windowMeta?.poolKey) {
		poolKey = windowMeta.poolKey;
	}
	if (windowMeta?.poolLabel) {
		poolLabel = windowMeta.poolLabel;
	}
	if (windowMeta?.isSubWindow !== undefined) {
		isSubWindow = windowMeta.isSubWindow;
	}

	return {
		poolKey,
		poolLabel,
		isSubWindow,
		modelMatches: poolModelMatcher(providerId, poolKey, windowId, windowLabel),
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

export function isCleanCapacityObservation(
	obs: QuotaCapacityObservation,
): boolean {
	return (
		Number.isFinite(obs.deltaPercent) &&
		obs.deltaPercent >= MIN_DELTA_PERCENT &&
		Number.isFinite(obs.endPercent) &&
		obs.endPercent < MAX_CLEAN_END_PERCENT &&
		Number.isFinite(obs.pricedRecordRatio) &&
		obs.pricedRecordRatio >= MIN_PRICED_RECORD_RATIO &&
		Number.isFinite(obs.usageUsd) &&
		obs.usageUsd > MIN_CLEAN_USAGE_USD &&
		Number.isFinite(obs.impliedCapacityUsd) &&
		obs.impliedCapacityUsd > 0
	);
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
	models: QuotaCycleModelUsage[];
} {
	const startIdx = lowerBoundByTimestamp(sortedUsage, fromMs);
	let usageUsd = 0;
	let tokens = 0;
	let requests = 0;
	let pricedCount = 0;
	let pricedTokens = 0;
	const sessions = new Set<string>();
	const byModel = new Map<string, QuotaCycleModelUsage>();

	for (let i = startIdx; i < sortedUsage.length; i++) {
		const rec = sortedUsage[i];
		if (!rec || rec.timestamp > untilMs) break;
		if (!modelMatches(rec.model)) continue;
		const recTokens = Math.max(0, Number.isFinite(rec.tokens) ? rec.tokens : 0);
		const modelName = rec.model.trim() || "unknown";
		requests += 1;
		tokens += recTokens;

		let entry = byModel.get(modelName);
		if (!entry) {
			entry = { model: modelName, usageUsd: 0, tokens: 0, requests: 0 };
			byModel.set(modelName, entry);
		}
		entry.tokens += recTokens;
		entry.requests += 1;

		if (rec.hasPrice && Number.isFinite(rec.costUsd) && rec.costUsd > 0) {
			usageUsd += rec.costUsd;
			pricedCount += 1;
			pricedTokens += recTokens;
			entry.usageUsd += rec.costUsd;
		}
		if (rec.sessionId) {
			sessions.add(rec.sessionId);
		}
	}

	const models = Array.from(byModel.values()).sort((a, b) => {
		if (a.usageUsd !== b.usageUsd) return b.usageUsd - a.usageUsd;
		if (a.tokens !== b.tokens) return b.tokens - a.tokens;
		return a.model.localeCompare(b.model);
	});

	let dominantModel: string | null = null;
	let maxModelCost = 0;
	for (const entry of models) {
		if (entry.usageUsd > maxModelCost) {
			maxModelCost = entry.usageUsd;
			dominantModel = entry.model;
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
		models,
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
	const pool = classifyWindowPool(
		providerId,
		series.windowId,
		windowLabel,
		windowMeta,
	);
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
			poolLabel: pool.poolLabel,
			isSubWindow: pool.isSubWindow,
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
			models: usage.models,
			impliedCapacityUsd: usage.usageUsd * scale,
			impliedCapacityTokens: usage.tokens * scale,
			impliedCapacityRequests: usage.requests * scale,
			impliedCapacitySessions: usage.sessions * scale,
		});
	}

	return observations;
}

export interface NonNegativeRidgeOptions {
	minWeights?: readonly number[];
	maxWeights?: readonly number[];
}

/**
 * Deterministic cyclic coordinate descent for:
 *   min_{w_min <= w <= w_max} ||X w - y||^2 + sum_j lam_j * (w_j - w_prior_j)^2
 */
export function solveNonNegativeRidge(
	X: readonly (readonly number[])[],
	y: readonly number[],
	wPrior: readonly number[],
	lam: number | readonly number[],
	options?: NonNegativeRidgeOptions,
): number[] {
	const n = X.length;
	const p = wPrior.length;
	if (p === 0) return [];

	const minW = new Float64Array(p);
	const maxW = new Float64Array(p);
	const lamVec = new Float64Array(p);
	for (let j = 0; j < p; j++) {
		const rawMin = options?.minWeights?.[j];
		minW[j] =
			typeof rawMin === "number" && Number.isFinite(rawMin) && rawMin > 0
				? rawMin
				: 0;
		const lo = minW[j] ?? 0;
		const rawMax = options?.maxWeights?.[j];
		maxW[j] =
			typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax > lo
				? rawMax
				: Number.POSITIVE_INFINITY;
		const rawLam = typeof lam === "number" ? lam : lam[j];
		lamVec[j] =
			typeof rawLam === "number" && Number.isFinite(rawLam) && rawLam > 0
				? rawLam
				: 1e-9;
	}

	const clampWeight = (val: number, j: number): number => {
		const lo = minW[j] ?? 0;
		const hi = maxW[j] ?? Number.POSITIVE_INFINITY;
		if (!Number.isFinite(val)) return lo;
		return Math.min(hi, Math.max(lo, val));
	};

	if (n === 0) {
		return wPrior.map((v, j) => clampWeight(v, j));
	}

	const XtX = Array.from({ length: p }, () => new Float64Array(p));
	const Xty = new Float64Array(p);

	for (let i = 0; i < n; i++) {
		const xi = X[i];
		const yi = y[i] ?? 0;
		if (!xi) continue;
		for (let j = 0; j < p; j++) {
			const xij = xi[j] ?? 0;
			if (xij === 0) continue;
			Xty[j] = (Xty[j] ?? 0) + xij * yi;
			const rowJ = XtX[j];
			if (!rowJ) continue;
			for (let k = 0; k < p; k++) {
				const xik = xi[k] ?? 0;
				if (xik !== 0) {
					rowJ[k] = (rowJ[k] ?? 0) + xij * xik;
				}
			}
		}
	}

	const w = Float64Array.from(
		wPrior.map((v, j) => clampWeight(Number.isFinite(v) && v > 0 ? v : 0, j)),
	);

	for (let iter = 0; iter < 2000; iter++) {
		let maxDiff = 0;
		for (let j = 0; j < p; j++) {
			const rowJ = XtX[j];
			if (!rowJ) continue;
			const lamJ = lamVec[j] ?? 1e-9;
			let r = (Xty[j] ?? 0) + lamJ * (wPrior[j] ?? 0);
			for (let k = 0; k < p; k++) {
				if (k !== j) {
					r -= (rowJ[k] ?? 0) * (w[k] ?? 0);
				}
			}
			const denom = (rowJ[j] ?? 0) + lamJ;
			const candidate = denom > 0 ? r / denom : (wPrior[j] ?? 0);
			const next = clampWeight(candidate, j);
			const diff = Math.abs(next - (w[j] ?? 0));
			if (diff > maxDiff) maxDiff = diff;
			w[j] = next;
		}
		if (maxDiff < 1e-12) break;
	}

	return Array.from(w);
}

function getObservationModels(
	obs: QuotaCapacityObservation,
): QuotaCycleModelUsage[] {
	if (obs.models && obs.models.length > 0) {
		return obs.models;
	}
	if (obs.usageUsd > 0) {
		return [
			{
				model: obs.dominantModel?.trim() || OTHER_MODEL_KEY,
				usageUsd: obs.usageUsd,
				tokens: obs.tokens,
				requests: obs.requests,
			},
		];
	}
	return [];
}

interface PoolWindowSolverResult {
	effectiveCapacityUsd: number;
	diagnostics: QuotaSolverDiagnostics;
	models: QuotaModelCapacityEstimate[];
	weightByColumn: Map<string, number>;
	keptModelSet: Set<string>;
	hasOtherColumn: boolean;
	wPool: number;
}

function fitPoolWindowModelCapacities(options: {
	cleanObs: readonly QuotaCapacityObservation[];
	periodUsage: readonly UsageCorrelationRecord[];
	modelMatches: (model: string) => boolean;
}): PoolWindowSolverResult | null {
	const { cleanObs, periodUsage, modelMatches } = options;
	if (cleanObs.length === 0) return null;

	const sortedCycles = [...cleanObs].sort((a, b) => {
		if (a.cycleEndMs !== b.cycleEndMs) return a.cycleEndMs - b.cycleEndMs;
		return a.windowId.localeCompare(b.windowId);
	});

	interface ModelAcc {
		sampleCount: number;
		pureCapacitiesUsd: number[];
		totalUsageUsd: number;
		totalTokens: number;
		totalRequests: number;
	}

	const statsByModel = new Map<string, ModelAcc>();
	const cycleModelUsds: Array<Map<string, number>> = [];
	const pureModelPerCycle: Array<string | null> = [];

	for (const obs of sortedCycles) {
		const entries = getObservationModels(obs);
		const cycleMap = new Map<string, number>();
		const totalCycleTokens = Math.max(obs.tokens, 0);
		let pureModelForCycle: string | null = null;

		for (const item of entries) {
			const name = item.model.trim() || OTHER_MODEL_KEY;
			const usd =
				Number.isFinite(item.usageUsd) && item.usageUsd > 0 ? item.usageUsd : 0;
			const tok =
				Number.isFinite(item.tokens) && item.tokens > 0 ? item.tokens : 0;
			const req =
				Number.isFinite(item.requests) && item.requests > 0 ? item.requests : 0;

			if (usd <= 0) continue;
			cycleMap.set(name, (cycleMap.get(name) ?? 0) + usd);

			let acc = statsByModel.get(name);
			if (!acc) {
				acc = {
					sampleCount: 0,
					pureCapacitiesUsd: [],
					totalUsageUsd: 0,
					totalTokens: 0,
					totalRequests: 0,
				};
				statsByModel.set(name, acc);
			}
			acc.sampleCount += 1;
			acc.totalUsageUsd += usd;
			acc.totalTokens += tok;
			acc.totalRequests += req;
			if (
				totalCycleTokens > 0 &&
				tok / totalCycleTokens >= PURE_MODEL_TOKEN_SHARE
			) {
				acc.pureCapacitiesUsd.push(obs.impliedCapacityUsd);
				if (name !== OTHER_MODEL_KEY) {
					pureModelForCycle = name;
				}
			}
		}
		cycleModelUsds.push(cycleMap);
		pureModelPerCycle.push(pureModelForCycle);
	}

	if (statsByModel.size === 0) {
		return null;
	}

	// Retain models with adequate samples; group sparse tail models into __OTHER__.
	const minCyclesForRetain = sortedCycles.length >= 3 ? 2 : 1;
	const minUsdForRetain = sortedCycles.length >= 3 ? 0.5 : 0;

	let keptModels = Array.from(statsByModel.entries())
		.filter(
			([name, acc]) =>
				name !== OTHER_MODEL_KEY &&
				((acc.sampleCount >= minCyclesForRetain &&
					acc.totalUsageUsd >= minUsdForRetain) ||
					(acc.pureCapacitiesUsd.length >= 1 &&
						acc.totalUsageUsd >= minUsdForRetain)),
		)
		.map(([name]) => name);

	if (keptModels.length === 0) {
		keptModels = Array.from(statsByModel.entries())
			.filter(
				([name, acc]) => name !== OTHER_MODEL_KEY && acc.totalUsageUsd > 0,
			)
			.sort((a, b) => {
				if (a[1].totalUsageUsd !== b[1].totalUsageUsd) {
					return b[1].totalUsageUsd - a[1].totalUsageUsd;
				}
				return a[0].localeCompare(b[0]);
			})
			.slice(0, 8)
			.map(([name]) => name);
	} else {
		keptModels.sort((a, b) => {
			const au = statsByModel.get(a)?.totalUsageUsd ?? 0;
			const bu = statsByModel.get(b)?.totalUsageUsd ?? 0;
			if (au !== bu) return bu - au;
			return a.localeCompare(b);
		});
	}

	const keptSet = new Set(keptModels);
	const tailModels = Array.from(statsByModel.keys()).filter(
		(name) => !keptSet.has(name),
	);
	const hasOtherColumn = tailModels.length > 0;
	const columns = hasOtherColumn
		? [...keptModels, OTHER_MODEL_KEY]
		: [...keptModels];
	const colIndex = new Map<string, number>();
	columns.forEach((col, idx) => {
		colIndex.set(col, idx);
	});

	const X = cycleModelUsds.map((cycleMap) => {
		const row = new Array<number>(columns.length).fill(0);
		for (const [model, usd] of cycleMap.entries()) {
			const idx = keptSet.has(model)
				? colIndex.get(model)
				: colIndex.get(OTHER_MODEL_KEY);
			if (idx !== undefined) {
				row[idx] = (row[idx] ?? 0) + usd;
			}
		}
		return row;
	});
	const y = sortedCycles.map((obs) => obs.deltaPercent / 100);

	const totalDeltaFrac = y.reduce((sum, v) => sum + v, 0);
	const totalUsdAll = X.reduce(
		(sum, row) => sum + row.reduce((rs, v) => rs + v, 0),
		0,
	);
	const wPool = totalUsdAll > 0 ? totalDeltaFrac / totalUsdAll : 0;

	const buildSubsetModelStats = (rowIndices: readonly number[]) => {
		const pureCapsByCol = columns.map(() => [] as number[]);
		const sampleCountsByCol = new Array<number>(columns.length).fill(0);
		for (const idx of rowIndices) {
			const row = X[idx];
			if (!row) continue;
			for (let j = 0; j < columns.length; j++) {
				if ((row[j] ?? 0) > 0) {
					sampleCountsByCol[j] = (sampleCountsByCol[j] ?? 0) + 1;
				}
			}
			const pureModel = pureModelPerCycle[idx];
			if (pureModel && keptSet.has(pureModel)) {
				const j = colIndex.get(pureModel);
				const obs = sortedCycles[idx];
				if (j !== undefined && obs && obs.impliedCapacityUsd > 0) {
					pureCapsByCol[j]?.push(obs.impliedCapacityUsd);
				}
			}
		}
		return { pureCapsByCol, sampleCountsByCol };
	};

	const buildPriorVector = (
		pureCapsByCol: readonly (readonly number[])[],
		fallbackW0: number,
	): number[] => {
		return columns.map((_, j) => {
			const pureCaps = pureCapsByCol[j] ?? [];
			if (pureCaps.length === 0 || fallbackW0 <= 0) return fallbackW0;
			const pureDist = computeMetricDistribution(pureCaps);
			if (pureDist.median <= 0) return fallbackW0;
			const wPure = 1 / pureDist.median;
			const pureWeight = pureCaps.length / (pureCaps.length + 1);
			return pureWeight * wPure + (1 - pureWeight) * fallbackW0;
		});
	};

	const buildWeightBounds = (
		pureCapsByCol: readonly (readonly number[])[],
		sampleCountsByCol: readonly number[],
		fallbackW0: number,
	): { minWeights: number[]; maxWeights: number[] } => {
		if (fallbackW0 <= 0) {
			return {
				minWeights: columns.map(() => 0),
				maxWeights: columns.map(() => Number.POSITIVE_INFINITY),
			};
		}
		const fallbackCap = 1 / fallbackW0;
		const minWeights: number[] = [];
		const maxWeights: number[] = [];
		for (let j = 0; j < columns.length; j++) {
			const col = columns[j];
			const pureCaps = pureCapsByCol[j] ?? [];
			const nCount = sampleCountsByCol[j] ?? 0;
			if (col === OTHER_MODEL_KEY) {
				minWeights.push(fallbackW0 * 0.5);
				maxWeights.push(fallbackW0 * 4);
				continue;
			}
			if (pureCaps.length >= 3) {
				const dist = computeMetricDistribution(pureCaps);
				const capHi = Math.max(dist.p75, dist.median * 1.1);
				const capLo = Math.max(
					1e-6,
					Math.min(dist.p25, dist.median * 0.9) * 0.5,
				);
				minWeights.push(capHi > 0 ? 1 / capHi : fallbackW0 * 0.25);
				maxWeights.push(1 / capLo);
			} else if (pureCaps.length === 2) {
				const dist = computeMetricDistribution(pureCaps);
				const capHi = Math.max(dist.p75 * 1.05, dist.median * 1.1);
				const capLo = Math.max(
					1e-6,
					Math.min(dist.p25, dist.median * 0.9) * 0.5,
				);
				minWeights.push(capHi > 0 ? 1 / capHi : fallbackW0 * 0.25);
				maxWeights.push(1 / capLo);
			} else if (pureCaps.length === 1) {
				const singleCap = pureCaps[0] ?? fallbackCap;
				const capHi = Math.max(singleCap * 1.5, fallbackCap * 1.5);
				const capLo = Math.max(1e-6, Math.min(singleCap, fallbackCap) * 0.25);
				minWeights.push(1 / capHi);
				maxWeights.push(1 / capLo);
			} else {
				const mult = nCount <= 3 ? 2.0 : 3.0;
				minWeights.push(fallbackW0 / mult);
				maxWeights.push(fallbackW0 * 5);
			}
		}
		return { minWeights, maxWeights };
	};

	const buildPerColumnLambda = (
		mat: readonly (readonly number[])[],
		pureCapsByCol: readonly (readonly number[])[],
		sampleCountsByCol: readonly number[],
		alpha: number,
		fallbackScale: number,
	): { lamVec: number[]; scaleNorm: number } => {
		const diag = columns.map((_, j) =>
			mat.reduce((s, row) => s + (row[j] ?? 0) ** 2, 0),
		);
		const sortedDiag = [...diag].sort((a, b) => a - b);
		const medianDiag = sortedDiag[Math.floor(sortedDiag.length / 2)] ?? 0;
		const scaleNorm = medianDiag > 0 ? medianDiag : fallbackScale;
		const lamVec = diag.map((d, j) => {
			const pureCount = pureCapsByCol[j]?.length ?? 0;
			const nCount = sampleCountsByCol[j] ?? 0;
			// Blend column's own diagonal XtX[j][j] with median scale so high-spend
			// models receive proportional regularization and tiny columns do not overfit.
			const base = 0.5 * d + 0.5 * scaleNorm;
			const sparseMult =
				columns.length > 1 && mat.length >= 4 && pureCount === 0 && nCount <= 3
					? nCount <= 1
						? 4
						: 2
					: 1;
			let lamJ = Math.max(1e-9, alpha * base * sparseMult);
			if (
				columns.length > 1 &&
				mat.length >= 4 &&
				pureCount === 0 &&
				(nCount <= 3 || d < 0.05 * scaleNorm)
			) {
				lamJ = Math.max(lamJ, 0.05 * scaleNorm);
			}
			return lamJ;
		});
		return { lamVec, scaleNorm };
	};

	const allRowIndices = sortedCycles.map((_, i) => i);
	const allStats = buildSubsetModelStats(allRowIndices);
	const wPrior = buildPriorVector(allStats.pureCapsByCol, wPool);
	const allBounds = buildWeightBounds(
		allStats.pureCapsByCol,
		allStats.sampleCountsByCol,
		wPool,
	);
	const { scaleNorm } = buildPerColumnLambda(
		X,
		allStats.pureCapsByCol,
		allStats.sampleCountsByCol,
		1,
		1,
	);

	let selectedAlpha = columns.length === 1 ? 0.0001 : 0.05;
	let cvRmsePercent: number | null = null;
	if (sortedCycles.length >= 2) {
		const folds = Math.min(5, sortedCycles.length);
		const alphasToSearch =
			columns.length === 1 ? ([0.0001] as const) : CV_ALPHA_GRID;
		let bestCvSq = Number.POSITIVE_INFINITY;
		// CV_ALPHA_GRID is ordered strongest -> weakest so ties keep stronger regularization.
		for (const alpha of alphasToSearch) {
			let cvSq = 0;
			for (let f = 0; f < folds; f++) {
				const trX: number[][] = [];
				const trY: number[] = [];
				const trIndices: number[] = [];
				const teX: number[][] = [];
				const teY: number[] = [];
				for (let i = 0; i < sortedCycles.length; i++) {
					const xi = X[i];
					const yi = y[i];
					if (!xi || yi === undefined) continue;
					if (i % folds === f) {
						teX.push(xi);
						teY.push(yi);
					} else {
						trX.push(xi);
						trY.push(yi);
						trIndices.push(i);
					}
				}
				const trSumY = trY.reduce((s, v) => s + v, 0);
				const trSumU = trX.reduce(
					(s, row) => s + row.reduce((rs, v) => rs + v, 0),
					0,
				);
				const trW0 = trSumU > 0 ? trSumY / trSumU : wPool;
				const trStats = buildSubsetModelStats(trIndices);
				const trPrior = buildPriorVector(trStats.pureCapsByCol, trW0);
				const trBounds = buildWeightBounds(
					trStats.pureCapsByCol,
					trStats.sampleCountsByCol,
					trW0,
				);
				const { lamVec: trLam } = buildPerColumnLambda(
					trX,
					trStats.pureCapsByCol,
					trStats.sampleCountsByCol,
					alpha,
					scaleNorm,
				);
				const wf = solveNonNegativeRidge(trX, trY, trPrior, trLam, trBounds);
				for (let i = 0; i < teY.length; i++) {
					const xi = teX[i];
					const yi = teY[i] ?? 0;
					if (!xi) continue;
					let pred = 0;
					for (let j = 0; j < columns.length; j++) {
						pred += (xi[j] ?? 0) * (wf[j] ?? 0);
					}
					cvSq += (yi - pred) ** 2;
				}
			}
			if (cvSq + 1e-12 < bestCvSq) {
				bestCvSq = cvSq;
				selectedAlpha = alpha;
			}
		}
		cvRmsePercent = Math.sqrt(bestCvSq / sortedCycles.length) * 100;
	}

	const { lamVec: finalLamVec } = buildPerColumnLambda(
		X,
		allStats.pureCapsByCol,
		allStats.sampleCountsByCol,
		selectedAlpha,
		scaleNorm,
	);
	const finalLam =
		finalLamVec.reduce((sum, v) => sum + v, 0) /
		Math.max(1, finalLamVec.length);
	const wSolved = solveNonNegativeRidge(X, y, wPrior, finalLamVec, allBounds);

	let r2: number | null = null;
	if (sortedCycles.length >= 2) {
		const yMean = totalDeltaFrac / sortedCycles.length;
		let ssRes = 0;
		let ssTot = 0;
		for (let i = 0; i < sortedCycles.length; i++) {
			const xi = X[i];
			const yi = y[i] ?? 0;
			if (!xi) continue;
			let pred = 0;
			for (let j = 0; j < columns.length; j++) {
				pred += (xi[j] ?? 0) * (wSolved[j] ?? 0);
			}
			ssRes += (yi - pred) ** 2;
			ssTot += (yi - yMean) ** 2;
		}
		if (ssTot > 0) {
			r2 = 1 - ssRes / ssTot;
		}
	}

	const weightByColumn = new Map<string, number>();
	columns.forEach((col, j) => {
		weightByColumn.set(col, wSolved[j] ?? wPool);
	});

	// Compute 30-day (periodDays) model-mix USD shares inside this pool.
	const periodUsdByCol = new Map<string, number>();
	let totalPeriodUsd = 0;
	for (const rec of periodUsage) {
		if (!modelMatches(rec.model)) continue;
		if (!rec.hasPrice || !Number.isFinite(rec.costUsd) || rec.costUsd <= 0) {
			continue;
		}
		const name = rec.model.trim() || OTHER_MODEL_KEY;
		if (!keptSet.has(name) && !hasOtherColumn) {
			continue;
		}
		const col = keptSet.has(name) ? name : OTHER_MODEL_KEY;
		periodUsdByCol.set(col, (periodUsdByCol.get(col) ?? 0) + rec.costUsd);
		totalPeriodUsd += rec.costUsd;
	}

	const periodShareByCol = new Map<string, number>();
	if (totalPeriodUsd > 0) {
		for (const [col, usd] of periodUsdByCol.entries()) {
			periodShareByCol.set(col, usd / totalPeriodUsd);
		}
	} else {
		for (const col of columns) {
			let colUsd = 0;
			if (col === OTHER_MODEL_KEY) {
				for (const tail of tailModels) {
					colUsd += statsByModel.get(tail)?.totalUsageUsd ?? 0;
				}
			} else {
				colUsd = statsByModel.get(col)?.totalUsageUsd ?? 0;
			}
			periodShareByCol.set(col, totalUsdAll > 0 ? colUsd / totalUsdAll : 0);
		}
	}

	let wMix = 0;
	for (const [col, share] of periodShareByCol.entries()) {
		if (share <= 0) continue;
		const solvedW = weightByColumn.get(col);
		const effectiveW =
			solvedW !== undefined && solvedW > 1e-9 ? solvedW : wPool;
		wMix += share * effectiveW;
	}
	const effectiveCapacityUsd =
		wMix > 1e-9 ? 1 / wMix : wPool > 1e-9 ? 1 / wPool : 0;

	// Build per-model capacity summaries.
	const modelEstimates: QuotaModelCapacityEstimate[] = columns.map((col, j) => {
		const isOther = col === OTHER_MODEL_KEY;
		let sampleCount = 0;
		let totalUsageUsd = 0;
		let totalTokens = 0;
		let totalRequests = 0;
		let pureCaps: number[] = [];

		if (isOther) {
			const tailSet = new Set(tailModels);
			for (const obs of sortedCycles) {
				const entries = getObservationModels(obs);
				let tailUsd = 0;
				let tailTok = 0;
				let tailReq = 0;
				for (const e of entries) {
					const name = e.model.trim() || OTHER_MODEL_KEY;
					if (tailSet.has(name) && e.usageUsd > 0) {
						tailUsd += e.usageUsd;
						tailTok += Math.max(0, e.tokens);
						tailReq += Math.max(0, e.requests);
					}
				}
				if (tailUsd > 0) {
					sampleCount += 1;
					totalUsageUsd += tailUsd;
					totalTokens += tailTok;
					totalRequests += tailReq;
					if (
						obs.tokens > 0 &&
						tailTok / obs.tokens >= PURE_MODEL_TOKEN_SHARE
					) {
						pureCaps.push(obs.impliedCapacityUsd);
					}
				}
			}
		} else {
			const acc = statsByModel.get(col);
			if (acc) {
				sampleCount = acc.sampleCount;
				totalUsageUsd = acc.totalUsageUsd;
				totalTokens = acc.totalTokens;
				totalRequests = acc.totalRequests;
				pureCaps = acc.pureCapacitiesUsd;
			}
		}

		const wj = wSolved[j] ?? 0;
		const estUsd = wj > 1e-9 ? 1 / wj : null;
		const estTokens =
			estUsd !== null && totalUsageUsd > 0 && totalTokens > 0
				? estUsd * (totalTokens / totalUsageUsd)
				: null;
		const estRequests =
			estUsd !== null && totalUsageUsd > 0 && totalRequests > 0
				? estUsd * (totalRequests / totalUsageUsd)
				: null;

		const pureDist =
			pureCaps.length > 0 ? computeMetricDistribution(pureCaps) : null;

		return {
			model: col,
			isOther,
			sampleCount,
			pureSampleCount: pureCaps.length,
			totalUsageUsd,
			totalTokens,
			totalRequests,
			periodMixShare: periodShareByCol.get(col) ?? 0,
			estimatedCapacityUsd: estUsd,
			estimatedCapacityTokens: estTokens,
			estimatedCapacityRequests: estRequests,
			pureMedianUsd: pureDist ? pureDist.median : null,
			pureP25Usd: pureDist ? pureDist.p25 : null,
			pureP75Usd: pureDist ? pureDist.p75 : null,
			pureUsdDistribution: pureDist,
		};
	});

	return {
		effectiveCapacityUsd,
		diagnostics: {
			sampleCount: sortedCycles.length,
			modelCount: columns.length,
			lambda: finalLam,
			r2,
			cvRmsePercent,
			priorCapacityUsd: wPool > 1e-9 ? 1 / wPool : null,
		},
		models: modelEstimates,
		weightByColumn,
		keptModelSet: keptSet,
		hasOtherColumn,
		wPool,
	};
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

export function isoWeekStartMs(timestampMs: number): number {
	const d = new Date(timestampMs);
	const dayIdx = (d.getUTCDay() + 6) % 7;
	return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dayIdx);
}

function pickBucketDominantModel(
	observations: readonly QuotaCapacityObservation[],
): string | null {
	const costByModel = new Map<string, number>();
	for (const obs of observations) {
		const entries = getObservationModels(obs);
		if (entries.length > 0) {
			for (const e of entries) {
				const model = e.model.trim();
				if (!model || model === OTHER_MODEL_KEY || e.usageUsd <= 0) continue;
				costByModel.set(model, (costByModel.get(model) ?? 0) + e.usageUsd);
			}
			continue;
		}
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

export interface BuildValueHistoryResult {
	history: QuotaValueHistoryPoint[];
	weeklyModelSeries: QuotaValueWeeklyModelPoint[];
	weeklyNormalizedHistory: QuotaValueWeeklyIndexPoint[];
}

export function buildValueHistoryDetailed(options: {
	providerId: QuotaProviderId;
	observations: readonly QuotaCapacityObservation[];
	windowMetaById?: ReadonlyMap<string, QuotaWindow>;
	monthlyPriceUsd: number | null;
	solverByGroup?: ReadonlyMap<string, PoolWindowSolverResult>;
}): BuildValueHistoryResult {
	const {
		providerId,
		observations,
		windowMetaById,
		monthlyPriceUsd,
		solverByGroup,
	} = options;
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

	const buckets = new Map<
		string,
		{
			weekStartMs: number;
			cadence: QuotaWindowCadence;
			windowId: string;
			windowLabel: string;
			poolKey: string;
			isSubWindow: boolean;
			groupKey: string;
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
		const pool = classifyWindowPool(
			providerId,
			obs.windowId,
			windowLabel,
			meta,
		);
		const poolKey = obs.poolKey || pool.poolKey;
		const isSubWindow = obs.isSubWindow ?? pool.isSubWindow;
		const weekStartMs = isoWeekStartMs(obs.cycleEndMs);
		const groupKey = `${poolKey}\0${cadence}\0${isSubWindow ? obs.windowId : ""}`;
		const key = `${obs.windowId}\0${weekStartMs}`;

		const existing = buckets.get(key);
		if (existing) {
			existing.observations.push(obs);
		} else {
			buckets.set(key, {
				weekStartMs,
				cadence,
				windowId: obs.windowId,
				windowLabel,
				poolKey,
				isSubWindow,
				groupKey,
				observations: [obs],
			});
		}
	}

	const history: QuotaValueHistoryPoint[] = [];
	const weeklyModelSeries: QuotaValueWeeklyModelPoint[] = [];
	const weeklyNormalizedHistory: QuotaValueWeeklyIndexPoint[] = [];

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
		const rawCapacityUsd = totalUsageUsd * scale;
		const solver = solverByGroup?.get(bucket.groupKey);

		// Compute model-mix-normalized capacity index for this ISO week.
		let normalizedCapacityIndex = 1;
		let normalizedCapacityUsd = rawCapacityUsd;

		if (!bucket.isSubWindow && solver && solver.effectiveCapacityUsd > 0) {
			let actualFrac = 0;
			let predFrac = 0;

			// Also accumulate per-model attributed USD and delta% for this week.
			const modelWeekAcc = new Map<
				string,
				{ usageUsd: number; attributedDelta: number; sampleCount: number }
			>();

			for (const obs of bucket.observations) {
				const yi = obs.deltaPercent / 100;
				actualFrac += yi;
				const entries = getObservationModels(obs);
				let obsPred = 0;
				const colUsds: Array<{ model: string; usd: number; pred: number }> = [];

				for (const entry of entries) {
					if (entry.usageUsd <= 0) continue;
					const rawName = entry.model.trim() || OTHER_MODEL_KEY;
					const col = solver.keptModelSet.has(rawName)
						? rawName
						: solver.hasOtherColumn
							? OTHER_MODEL_KEY
							: rawName;
					const wRaw = solver.weightByColumn.get(col);
					const wm = wRaw !== undefined && wRaw > 1e-9 ? wRaw : solver.wPool;
					const mPred = entry.usageUsd * wm;
					obsPred += mPred;
					colUsds.push({ model: col, usd: entry.usageUsd, pred: mPred });
				}

				if (obsPred > 0) {
					predFrac += obsPred;
					const seenInCycle = new Set<string>();
					for (const item of colUsds) {
						const attributed = obs.deltaPercent * (item.pred / obsPred);
						const prev = modelWeekAcc.get(item.model) ?? {
							usageUsd: 0,
							attributedDelta: 0,
							sampleCount: 0,
						};
						prev.usageUsd += item.usd;
						prev.attributedDelta += attributed;
						if (!seenInCycle.has(item.model)) {
							prev.sampleCount += 1;
							seenInCycle.add(item.model);
						}
						modelWeekAcc.set(item.model, prev);
					}
				}
			}

			if (actualFrac > 0 && predFrac > 0) {
				normalizedCapacityIndex = predFrac / actualFrac;
				normalizedCapacityUsd =
					solver.effectiveCapacityUsd * normalizedCapacityIndex;
			}

			for (const [model, acc] of modelWeekAcc.entries()) {
				if (acc.attributedDelta <= 0 || acc.usageUsd <= 0) continue;
				const modelCapUsd = acc.usageUsd * (100 / acc.attributedDelta);
				const modelMonthlyUsd = computeImpliedMonthlyUsd(
					modelCapUsd,
					bucket.cadence,
					latest.windowMinutes,
				);
				const modelPlanMult =
					hasPositivePrice && modelMonthlyUsd !== null && monthlyPriceUsd
						? modelMonthlyUsd / monthlyPriceUsd
						: null;
				weeklyModelSeries.push({
					weekStartMs: bucket.weekStartMs,
					poolKey: bucket.poolKey,
					windowId: latest.windowId,
					windowLabel: bucket.windowLabel,
					cadence: bucket.cadence,
					model,
					sampleCount: acc.sampleCount,
					usageUsd: acc.usageUsd,
					attributedDeltaPercent: acc.attributedDelta,
					impliedCapacityUsd: modelCapUsd,
					impliedMonthlyUsd: modelMonthlyUsd,
					impliedPlanMultiplier: modelPlanMult,
				});
			}
		}

		const impliedMonthlyUsd = bucket.isSubWindow
			? null
			: computeImpliedMonthlyUsd(
					rawCapacityUsd,
					bucket.cadence,
					latest.windowMinutes,
				);
		const impliedPlanMultiplier =
			hasPositivePrice && impliedMonthlyUsd !== null && monthlyPriceUsd
				? impliedMonthlyUsd / monthlyPriceUsd
				: null;

		const normMonthlyUsd = bucket.isSubWindow
			? null
			: computeImpliedMonthlyUsd(
					normalizedCapacityUsd,
					bucket.cadence,
					latest.windowMinutes,
				);
		const normPlanMult =
			hasPositivePrice && normMonthlyUsd !== null && monthlyPriceUsd
				? normMonthlyUsd / monthlyPriceUsd
				: null;

		const dominantModel = pickBucketDominantModel(bucket.observations);

		history.push({
			timestamp: bucket.weekStartMs,
			resetsAt: latest.resetsAt,
			windowId: latest.windowId,
			windowLabel: bucket.windowLabel,
			cadence: bucket.cadence,
			poolKey: bucket.poolKey,
			deltaPercent: totalDeltaPercent,
			impliedCapacityUsd: rawCapacityUsd,
			impliedMonthlyUsd,
			impliedPlanMultiplier,
			normalizedCapacityIndex: solver ? normalizedCapacityIndex : null,
			normalizedCapacityUsd: solver ? normalizedCapacityUsd : null,
			sampleCount: bucket.observations.length,
			tokens: totalTokens * scale,
			requests: totalRequests * scale,
			sessions: totalSessions * scale,
			dominantModel,
		});

		if (!bucket.isSubWindow) {
			weeklyNormalizedHistory.push({
				weekStartMs: bucket.weekStartMs,
				poolKey: bucket.poolKey,
				windowId: latest.windowId,
				windowLabel: bucket.windowLabel,
				cadence: bucket.cadence,
				sampleCount: bucket.observations.length,
				usageUsd: totalUsageUsd,
				deltaPercent: totalDeltaPercent,
				rawCapacityUsd,
				normalizedCapacityIndex,
				normalizedCapacityUsd,
				normalizedMonthlyUsd: normMonthlyUsd,
				normalizedPlanMultiplier: normPlanMult,
				dominantModel,
			});
		}
	}

	history.sort((a, b) => {
		if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
		return a.windowId.localeCompare(b.windowId);
	});
	weeklyModelSeries.sort((a, b) => {
		if (a.weekStartMs !== b.weekStartMs) return a.weekStartMs - b.weekStartMs;
		if (a.windowId !== b.windowId) return a.windowId.localeCompare(b.windowId);
		return a.model.localeCompare(b.model);
	});
	weeklyNormalizedHistory.sort((a, b) => {
		if (a.weekStartMs !== b.weekStartMs) return a.weekStartMs - b.weekStartMs;
		return a.windowId.localeCompare(b.windowId);
	});

	return { history, weeklyModelSeries, weeklyNormalizedHistory };
}

export function buildValueHistory(options: {
	providerId: QuotaProviderId;
	observations: readonly QuotaCapacityObservation[];
	windowMetaById?: ReadonlyMap<string, QuotaWindow>;
	monthlyPriceUsd: number | null;
}): QuotaValueHistoryPoint[] {
	return buildValueHistoryDetailed(options).history;
}

export interface PoolCapacityEntry {
	poolKey: string;
	capacityUsd: number;
	cadence: QuotaWindowCadence;
}

/**
 * Combines bound pool capacities without double-counting pools whose model
 * filters overlap the same underlying usage. Mutually disjoint partition pools
 * are summed; overlapping pools are combined via min (tighter constraint).
 */
export function combinePoolCapacities(
	providerId: QuotaProviderId,
	entries: readonly PoolCapacityEntry[],
	observedModels?: ReadonlySet<string>,
): { capacityUsd: number | null; bindingCadence: QuotaWindowCadence | null } {
	const byPool = new Map<string, PoolCapacityEntry>();
	for (const entry of entries) {
		if (!Number.isFinite(entry.capacityUsd) || entry.capacityUsd <= 0) {
			continue;
		}
		const prev = byPool.get(entry.poolKey);
		if (!prev || entry.capacityUsd < prev.capacityUsd) {
			byPool.set(entry.poolKey, entry);
		}
	}
	if (byPool.size === 0) {
		return { capacityUsd: null, bindingCadence: null };
	}

	const disjointSet = DISJOINT_POOL_SETS[providerId];
	const disjointItems: PoolCapacityEntry[] = [];
	const overlappingItems: PoolCapacityEntry[] = [];

	for (const item of byPool.values()) {
		if (disjointSet?.has(item.poolKey)) {
			disjointItems.push(item);
		} else {
			overlappingItems.push(item);
		}
	}

	let disjointSum: number | null = null;
	let disjointCadence: QuotaWindowCadence | null = null;
	if (disjointItems.length > 0) {
		const matchers = disjointItems.map((item) =>
			poolModelMatcher(providerId, item.poolKey),
		);
		const visited = new Array<boolean>(disjointItems.length).fill(false);
		const componentMins: PoolCapacityEntry[] = [];

		for (let i = 0; i < disjointItems.length; i++) {
			if (visited[i]) continue;
			const startItem = disjointItems[i];
			if (!startItem) continue;
			visited[i] = true;
			const queue = [i];
			let minEntry = startItem;
			while (queue.length > 0) {
				const cur = queue.shift();
				if (cur === undefined) continue;
				const curItem = disjointItems[cur];
				if (!curItem) continue;
				if (curItem.capacityUsd < minEntry.capacityUsd) {
					minEntry = curItem;
				}
				if (!observedModels || observedModels.size === 0) continue;
				const matcherA = matchers[cur];
				if (!matcherA) continue;
				for (let j = 0; j < disjointItems.length; j++) {
					if (visited[j]) continue;
					const matcherB = matchers[j];
					if (!matcherB) continue;
					let sharesModel = false;
					for (const model of observedModels) {
						if (matcherA(model) && matcherB(model)) {
							sharesModel = true;
							break;
						}
					}
					if (sharesModel) {
						visited[j] = true;
						queue.push(j);
					}
				}
			}
			componentMins.push(minEntry);
		}

		let sum = 0;
		let dominant = -1;
		for (const comp of componentMins) {
			sum += comp.capacityUsd;
			if (comp.capacityUsd > dominant) {
				dominant = comp.capacityUsd;
				disjointCadence = comp.cadence;
			}
		}
		disjointSum = sum > 0 ? sum : null;
	}

	let overlappingMin: number | null = null;
	let overlappingCadence: QuotaWindowCadence | null = null;
	for (const item of overlappingItems) {
		if (overlappingMin === null || item.capacityUsd < overlappingMin) {
			overlappingMin = item.capacityUsd;
			overlappingCadence = item.cadence;
		}
	}

	if (disjointSum !== null && overlappingMin !== null) {
		return overlappingMin <= disjointSum
			? { capacityUsd: overlappingMin, bindingCadence: overlappingCadence }
			: { capacityUsd: disjointSum, bindingCadence: disjointCadence };
	}
	if (disjointSum !== null) {
		return { capacityUsd: disjointSum, bindingCadence: disjointCadence };
	}
	return { capacityUsd: overlappingMin, bindingCadence: overlappingCadence };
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
	periodUsage?: readonly UsageCorrelationRecord[];
	actualPeriodDays: number;
	actualUsageUsd: number;
	actualTokens: number;
	actualRequests: number;
	actualSessions: number;
	nowMs?: number;
}

export function buildProviderValueReport(
	input: BuildProviderValueReportInput,
): QuotaProviderValueReport {
	const price = resolveSubscriptionMonthlyPrice(
		input.providerId,
		input.planName,
		input.userMonthlyPriceUsd,
	);
	const hasPositivePrice =
		price.monthlyPriceUsd !== null && price.monthlyPriceUsd > 0;

	const windowMetaById = new Map(
		input.currentWindows.map((win) => [win.id, win]),
	);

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

	// Group observations by (poolKey, cadence, subWindowId)
	interface WindowGroup {
		groupKey: string;
		windowId: string;
		windowLabel: string;
		windowMinutes: number;
		cadence: QuotaWindowCadence;
		pool: WindowPoolSpec;
		allObs: QuotaCapacityObservation[];
		cleanObs: QuotaCapacityObservation[];
		currentMeta: QuotaWindow | undefined;
	}

	const groups = new Map<string, WindowGroup>();

	for (const obs of input.observations) {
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
			meta,
		);
		const poolKey = obs.poolKey || pool.poolKey;
		const isSubWindow = obs.isSubWindow ?? pool.isSubWindow;
		const groupKey = `${poolKey}\0${cadence}\0${isSubWindow ? obs.windowId : ""}`;

		let group = groups.get(groupKey);
		if (!group) {
			group = {
				groupKey,
				windowId: meta?.id ?? obs.windowId,
				windowLabel,
				windowMinutes: obs.windowMinutes,
				cadence,
				pool: {
					...pool,
					poolKey,
					poolLabel: obs.poolLabel || pool.poolLabel,
					isSubWindow,
				},
				allObs: [],
				cleanObs: [],
				currentMeta: meta,
			};
			groups.set(groupKey, group);
		} else if (meta && !group.currentMeta) {
			group.currentMeta = meta;
			group.windowId = meta.id;
			group.windowLabel = meta.label || group.windowLabel;
		}
		group.allObs.push(obs);
		if (isCleanCapacityObservation(obs)) {
			group.cleanObs.push(obs);
		}
	}

	// Retain current windows (including zero-usage pools such as Antigravity 3p and explicit USD windows).
	for (const win of input.currentWindows) {
		if (win.unit?.trim().toLowerCase() === "unlimited") continue;
		const inferredMinutes = inferWindowMinutes(win, win.id, win.label);
		const cadence = classifyWindowCadence(inferredMinutes, win.id, win.label);
		const windowMinutes =
			inferredMinutes ?? (cadence === "monthly" ? MONTH_MINUTES : 0);
		const pool = classifyWindowPool(input.providerId, win.id, win.label, win);
		const groupKey = `${pool.poolKey}\0${cadence}\0${pool.isSubWindow ? win.id : ""}`;
		if (groups.has(groupKey)) continue;

		groups.set(groupKey, {
			groupKey,
			windowId: win.id,
			windowLabel: win.label || win.id,
			windowMinutes,
			cadence,
			pool,
			allObs: [],
			cleanObs: [],
			currentMeta: win,
		});
	}

	const periodUsage = input.periodUsage ?? [];
	const solverByGroup = new Map<string, PoolWindowSolverResult>();
	const windowEstimates: QuotaWindowCapacityEstimate[] = [];

	for (const group of groups.values()) {
		const explicitUsdLimit = hasExplicitUsdLimit(group.currentMeta);
		const solver =
			explicitUsdLimit === null && group.cleanObs.length > 0
				? fitPoolWindowModelCapacities({
						cleanObs: group.cleanObs,
						periodUsage,
						modelMatches: group.pool.modelMatches,
					})
				: null;

		if (solver) {
			solverByGroup.set(group.groupKey, solver);
		}

		const hasUsageData = group.cleanObs.length > 0;
		const estimatedCapacityUsd =
			explicitUsdLimit ?? (solver ? solver.effectiveCapacityUsd : 0);
		const effectiveCapacityUsd =
			explicitUsdLimit !== null
				? explicitUsdLimit
				: solver
					? solver.effectiveCapacityUsd
					: null;

		const totalDeltaPercent = group.cleanObs.reduce(
			(sum, obs) => sum + obs.deltaPercent,
			0,
		);
		const latestObservationAt = group.cleanObs.reduce(
			(max, obs) => Math.max(max, obs.cycleEndMs),
			0,
		);
		const impliedMonthlyUsd =
			group.pool.isSubWindow ||
			(!hasUsageData && explicitUsdLimit === null) ||
			estimatedCapacityUsd <= 0
				? null
				: computeImpliedMonthlyUsd(
						estimatedCapacityUsd,
						group.cadence,
						group.windowMinutes,
					);
		const effectiveMultiplier =
			hasPositivePrice && impliedMonthlyUsd !== null && price.monthlyPriceUsd
				? impliedMonthlyUsd / price.monthlyPriceUsd
				: null;

		windowEstimates.push({
			windowId: group.windowId,
			windowLabel: group.windowLabel,
			windowMinutes: group.windowMinutes,
			cadence: group.cadence,
			poolKey: group.pool.poolKey,
			poolLabel: group.pool.poolLabel,
			isSubWindow: group.pool.isSubWindow,
			hasUsageData,
			hasExplicitLimit: explicitUsdLimit !== null,
			sampleCount: group.cleanObs.length,
			totalSampleCount: group.allObs.length,
			totalDeltaPercent,
			estimatedCapacityUsd,
			effectiveCapacityUsd,
			effectiveMultiplier,
			diagnostics: solver ? solver.diagnostics : null,
			models: solver ? solver.models : [],
			usdDistribution: computeMetricDistribution(
				group.cleanObs.map((o) => o.impliedCapacityUsd),
			),
			tokensDistribution: computeMetricDistribution(
				group.cleanObs.map((o) => o.impliedCapacityTokens),
			),
			requestsDistribution: computeMetricDistribution(
				group.cleanObs.map((o) => o.impliedCapacityRequests),
			),
			sessionsDistribution: computeMetricDistribution(
				group.cleanObs.map((o) => o.impliedCapacitySessions),
			),
			latestObservationAt,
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
			monthlyUsd: number;
			cadence: QuotaWindowCadence;
		}
	>();
	for (const est of windowEstimates) {
		if (
			est.isSubWindow ||
			est.impliedMonthlyUsd === null ||
			est.impliedMonthlyUsd <= 0
		) {
			continue;
		}
		const current = poolBindings.get(est.poolKey);
		if (!current || est.impliedMonthlyUsd < current.monthlyUsd) {
			poolBindings.set(est.poolKey, {
				windowId: est.windowId,
				windowMinutes: est.windowMinutes,
				estimatedCapacityUsd: est.estimatedCapacityUsd,
				monthlyUsd: est.impliedMonthlyUsd,
				cadence: est.cadence,
			});
		}
	}

	const observedModels = new Set<string>();
	for (const obs of input.observations) {
		for (const item of getObservationModels(obs)) {
			const m = item.model.trim();
			if (m && m !== OTHER_MODEL_KEY) observedModels.add(m);
		}
	}
	for (const rec of periodUsage) {
		const m = rec.model.trim();
		if (m) observedModels.add(m);
	}

	const combinedCapacity = combinePoolCapacities(
		input.providerId,
		Array.from(poolBindings.entries()).map(([poolKey, binding]) => ({
			poolKey,
			capacityUsd: binding.monthlyUsd,
			cadence: binding.cadence,
		})),
		observedModels,
	);
	const estimatedMonthlyCapacityUsd = combinedCapacity.capacityUsd;
	const bindingCadence = combinedCapacity.bindingCadence;

	const effectivePeriodDays = Math.max(1, input.actualPeriodDays);
	const periodMonths = effectivePeriodDays / 30;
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

	// Consistent period capacity directly prorated from estimatedMonthlyCapacityUsd
	// (no contradictory recency/regime overrides).
	const periodCapacityUsd =
		estimatedMonthlyCapacityUsd !== null && estimatedMonthlyCapacityUsd > 0
			? estimatedMonthlyCapacityUsd * periodMonths
			: null;
	const utilizationRatio =
		periodCapacityUsd !== null && periodCapacityUsd > 0
			? input.actualUsageUsd / periodCapacityUsd
			: null;

	// Build pool-level summaries.
	const poolsMap = new Map<string, QuotaWindowCapacityEstimate[]>();
	for (const est of windowEstimates) {
		const list = poolsMap.get(est.poolKey);
		if (list) list.push(est);
		else poolsMap.set(est.poolKey, [est]);
	}

	const pools: QuotaPoolValueSummary[] = [];
	for (const [poolKey, poolWindows] of poolsMap.entries()) {
		const binding = poolBindings.get(poolKey);
		const matcher = poolModelMatcher(input.providerId, poolKey);
		let poolPeriodUsd = 0;
		let poolPeriodTokens = 0;
		let poolPeriodRequests = 0;
		for (const rec of periodUsage) {
			if (!matcher(rec.model)) continue;
			poolPeriodRequests += 1;
			poolPeriodTokens += Math.max(
				0,
				Number.isFinite(rec.tokens) ? rec.tokens : 0,
			);
			if (rec.hasPrice && Number.isFinite(rec.costUsd) && rec.costUsd > 0) {
				poolPeriodUsd += rec.costUsd;
			}
		}
		const poolLabel =
			poolWindows.find((w) => w.poolLabel)?.poolLabel ?? poolKey;
		const poolSamples = poolWindows.reduce(
			(s, w) => s + (w.isSubWindow ? 0 : w.sampleCount),
			0,
		);
		const poolMonthly = binding?.monthlyUsd ?? null;
		pools.push({
			poolKey,
			poolLabel,
			hasUsageData: poolWindows.some((w) => w.hasUsageData),
			sampleCount: poolSamples,
			bindingCadence: binding?.cadence ?? null,
			bindingWindowId: binding?.windowId ?? null,
			estimatedMonthlyCapacityUsd: poolMonthly,
			planMultiplier:
				hasPositivePrice && poolMonthly !== null && price.monthlyPriceUsd
					? poolMonthly / price.monthlyPriceUsd
					: null,
			periodUsageUsd: poolPeriodUsd,
			periodTokens: poolPeriodTokens,
			periodRequests: poolPeriodRequests,
			windows: poolWindows,
		});
	}

	const cleanObservations = input.observations.filter(
		isCleanCapacityObservation,
	);
	const detailedHistory = buildValueHistoryDetailed({
		providerId: input.providerId,
		observations: cleanObservations,
		windowMetaById,
		monthlyPriceUsd: price.monthlyPriceUsd,
		solverByGroup,
	});

	const totalObservations = cleanObservations.length;
	const totalDeltaPercent = cleanObservations.reduce(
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
		pools,
		history: detailedHistory.history,
		weeklyModelSeries: detailedHistory.weeklyModelSeries,
		weeklyNormalizedHistory: detailedHistory.weeklyNormalizedHistory,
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
