import {
	computeDailyTarget,
	computeWindowPace,
	resolveWindowUsedPercent,
} from "@shared/quota-display";
import type {
	QuotaHistoryPoint,
	QuotaHistorySeries,
	QuotaProviderId,
	QuotaSessionEquivalent,
	QuotaWindow,
} from "@shared/types";

export { computeDailyTarget, computeWindowPace };

export function clampPercent(value: number | null | undefined): number | null {
	if (value === null || value === undefined || !Number.isFinite(value)) {
		return null;
	}
	const clamped = Math.max(0, Math.min(100, value));
	return Math.round(clamped * 100) / 100;
}

export function computePaceExpectedPercent(
	resetsAt: number | null,
	windowMinutes: number | null,
	nowMs: number = Date.now(),
): number | null {
	if (resetsAt === null || windowMinutes === null || windowMinutes <= 0) {
		return null;
	}
	const windowMs = windowMinutes * 60_000;
	const startAt = resetsAt - windowMs;
	if (nowMs <= startAt) {
		return 0;
	}
	if (nowMs >= resetsAt) {
		return 100;
	}
	const elapsed = nowMs - startAt;
	return (
		Math.round(Math.max(0, Math.min(100, (elapsed / windowMs) * 100)) * 10) / 10
	);
}

export function formatResetCountdown(
	resetsAt: number | null,
	nowMs: number = Date.now(),
): string | null {
	if (resetsAt === null || !Number.isFinite(resetsAt)) {
		return null;
	}
	const diffMs = resetsAt - nowMs;
	if (diffMs <= 0) {
		return "Resets soon";
	}
	const totalMinutes = Math.floor(diffMs / 60_000);
	const days = Math.floor(totalMinutes / (24 * 60));
	const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
	const mins = totalMinutes % 60;

	if (days > 0) {
		return hours > 0 ? `Resets in ${days}d ${hours}h` : `Resets in ${days}d`;
	}
	if (hours > 0) {
		return mins > 0 ? `Resets in ${hours}h ${mins}m` : `Resets in ${hours}h`;
	}
	if (mins > 0) {
		return `Resets in ${mins}m`;
	}
	return "Resets in <1m";
}

export interface BuildWindowInput {
	id: string;
	label: string;
	poolKey?: string;
	poolLabel?: string;
	isSubWindow?: boolean;
	usedPercent?: number | null;
	remainingPercent?: number | null;
	windowMinutes?: number | null;
	resetsAt?: number | null;
	resetDescription?: string | null;
	usedAmount?: number | null;
	limitAmount?: number | null;
	unit?: string | null;
	isPrimary?: boolean;
	nowMs?: number;
}

export function buildQuotaWindow(input: BuildWindowInput): QuotaWindow {
	const nowMs = input.nowMs ?? Date.now();
	const usedAmount =
		typeof input.usedAmount === "number" && Number.isFinite(input.usedAmount)
			? input.usedAmount
			: null;
	const limitAmount =
		typeof input.limitAmount === "number" && Number.isFinite(input.limitAmount)
			? input.limitAmount
			: null;

	let usedPercent = clampPercent(input.usedPercent);
	let remainingPercent = clampPercent(input.remainingPercent);

	if (usedPercent === null && remainingPercent !== null) {
		usedPercent = clampPercent(100 - remainingPercent);
	}
	if (remainingPercent === null && usedPercent !== null) {
		remainingPercent = clampPercent(100 - usedPercent);
	}
	if (
		usedPercent === null &&
		usedAmount !== null &&
		limitAmount !== null &&
		limitAmount > 0
	) {
		usedPercent = clampPercent((usedAmount / limitAmount) * 100);
		remainingPercent =
			usedPercent === null ? null : clampPercent(100 - usedPercent);
	}

	const windowMinutes =
		typeof input.windowMinutes === "number" &&
		Number.isFinite(input.windowMinutes) &&
		input.windowMinutes > 0
			? Math.round(input.windowMinutes)
			: null;
	const resetsAt =
		typeof input.resetsAt === "number" && Number.isFinite(input.resetsAt)
			? Math.round(input.resetsAt)
			: null;
	const resetDescription =
		input.resetDescription !== undefined
			? input.resetDescription
			: formatResetCountdown(resetsAt, nowMs);
	const paceExpectedPercent = computePaceExpectedPercent(
		resetsAt,
		windowMinutes,
		nowMs,
	);

	return {
		id: input.id,
		label: input.label,
		...(input.poolKey !== undefined ? { poolKey: input.poolKey } : {}),
		...(input.poolLabel !== undefined ? { poolLabel: input.poolLabel } : {}),
		...(input.isSubWindow !== undefined
			? { isSubWindow: input.isSubWindow }
			: {}),
		usedPercent,
		remainingPercent,
		windowMinutes,
		resetsAt,
		resetDescription,
		usedAmount,
		limitAmount,
		unit: input.unit ?? null,
		isPrimary: Boolean(input.isPrimary),
		paceExpectedPercent,
	};
}

const SESSION_WINDOW_MINUTES = 300;
const WEEKLY_WINDOW_MINUTES = 10_080;
const SESSION_DURATION_MS = SESSION_WINDOW_MINUTES * 60_000;
const WEEKLY_DURATION_MS = WEEKLY_WINDOW_MINUTES * 60_000;
const RESET_TOLERANCE_MS = 120_000;
const MIN_SESSION_EQUIVALENT_SAMPLES = 3;
const MAX_SESSION_EQUIVALENT_SAMPLES = 7;

interface SessionGroup {
	resetsAt: number;
	entries: QuotaHistoryPoint[];
	maximumUsedPercent: number;
}

interface BurnObservation {
	sessionUsedPercent: number;
	weeklyEntry: QuotaHistoryPoint;
}

function isHistorySeriesArray(
	input: readonly QuotaHistoryPoint[] | readonly QuotaHistorySeries[],
): input is readonly QuotaHistorySeries[] {
	return input.length > 0 && "points" in (input[0] as object);
}

function flattenHistoryPoints(
	input: readonly QuotaHistoryPoint[] | readonly QuotaHistorySeries[],
): QuotaHistoryPoint[] {
	if (input.length === 0) {
		return [];
	}
	if (isHistorySeriesArray(input)) {
		const out: QuotaHistoryPoint[] = [];
		for (const series of input) {
			for (const pt of series.points) {
				out.push(pt);
			}
		}
		return out;
	}
	return [...input];
}

function isGeminiAntigravityWindow(win: QuotaWindow): boolean {
	const id = win.id.toLowerCase();
	const label = win.label.toLowerCase();
	return id.includes("gemini") || label.includes("gemini");
}

function selectSessionAndWeeklyWindows(
	currentWindows: readonly QuotaWindow[],
	providerId: QuotaProviderId,
): {
	sessionWindow: QuotaWindow;
	weeklyWindow: QuotaWindow;
	sessionWindowIds: Set<string>;
	weeklyWindowIds: Set<string>;
} | null {
	if (providerId === "antigravity") {
		const geminiWindows = currentWindows.filter(isGeminiAntigravityWindow);
		const sessionWindow = geminiWindows.find(
			(w) => w.windowMinutes === SESSION_WINDOW_MINUTES,
		);
		const weeklyWindow = geminiWindows.find(
			(w) => w.windowMinutes === WEEKLY_WINDOW_MINUTES,
		);
		if (!sessionWindow || !weeklyWindow) {
			return null;
		}
		return {
			sessionWindow,
			weeklyWindow,
			sessionWindowIds: new Set([
				sessionWindow.id,
				"antigravity-quota-summary-gemini-5h",
				"gemini_5h",
			]),
			weeklyWindowIds: new Set([
				weeklyWindow.id,
				"antigravity-quota-summary-gemini-weekly",
				"gemini_weekly",
			]),
		};
	}

	const sessionWindow =
		currentWindows.find(
			(w) => w.windowMinutes === SESSION_WINDOW_MINUTES && w.isPrimary,
		) ?? currentWindows.find((w) => w.windowMinutes === SESSION_WINDOW_MINUTES);
	const weeklyWindow =
		currentWindows.find(
			(w) =>
				w.windowMinutes === WEEKLY_WINDOW_MINUTES &&
				(w.id === "secondary" || w.id === "seven_day" || w.id === "weekly"),
		) ?? currentWindows.find((w) => w.windowMinutes === WEEKLY_WINDOW_MINUTES);

	if (!sessionWindow || !weeklyWindow) {
		return null;
	}
	return {
		sessionWindow,
		weeklyWindow,
		sessionWindowIds: new Set([sessionWindow.id]),
		weeklyWindowIds: new Set([weeklyWindow.id]),
	};
}

function isPlausibleReset(
	resetsAt: number,
	capturedAt: number,
	durationMs: number,
): boolean {
	const remaining = resetsAt - capturedAt;
	return (
		Number.isFinite(remaining) &&
		remaining >= -RESET_TOLERANCE_MS &&
		remaining <= durationMs + RESET_TOLERANCE_MS
	);
}

function nearestEntry(
	targetMs: number,
	entries: readonly QuotaHistoryPoint[],
	toleranceMs: number,
	requireNotAfterTarget = false,
): QuotaHistoryPoint | null {
	let lower = 0;
	let upper = entries.length;
	while (lower < upper) {
		const mid = (lower + upper) >> 1;
		const item = entries[mid];
		if (item && item.capturedAt < targetMs) {
			lower = mid + 1;
		} else {
			upper = mid;
		}
	}

	const candidates: QuotaHistoryPoint[] = [];
	if (lower < entries.length) {
		const item = entries[lower];
		if (item) candidates.push(item);
	}
	if (lower > 0) {
		const item = entries[lower - 1];
		if (item) candidates.push(item);
	}

	let best: QuotaHistoryPoint | null = null;
	let bestDist = Number.POSITIVE_INFINITY;
	for (const candidate of candidates) {
		if (requireNotAfterTarget && candidate.capturedAt > targetMs) {
			continue;
		}
		const dist = Math.abs(candidate.capturedAt - targetMs);
		if (dist <= toleranceMs && dist < bestDist) {
			best = candidate;
			bestDist = dist;
		}
	}
	return best;
}

function computeNormalizedBurn(
	group: SessionGroup,
	weeklyEntries: readonly QuotaHistoryPoint[],
): number | null {
	const firstSessionEntry = group.entries[0];
	const lastSessionEntry = group.entries[group.entries.length - 1];
	if (!firstSessionEntry || !lastSessionEntry) {
		return null;
	}

	const observations: BurnObservation[] = [];
	const windowStart = group.resetsAt - SESSION_DURATION_MS;
	const weeklyStart = nearestEntry(
		windowStart,
		weeklyEntries,
		RESET_TOLERANCE_MS,
		true,
	);
	if (weeklyStart && weeklyStart.capturedAt < firstSessionEntry.capturedAt) {
		observations.push({
			sessionUsedPercent: 0,
			weeklyEntry: weeklyStart,
		});
	}

	for (const sessionEntry of group.entries) {
		const weeklyEntry = nearestEntry(
			sessionEntry.capturedAt,
			weeklyEntries,
			0,
			false,
		);
		if (!weeklyEntry) {
			continue;
		}
		observations.push({
			sessionUsedPercent: sessionEntry.usedPercent,
			weeklyEntry,
		});
	}

	if (group.maximumUsedPercent >= 100) {
		const weeklyEnd = nearestEntry(
			group.resetsAt,
			weeklyEntries,
			RESET_TOLERANCE_MS,
			true,
		);
		if (weeklyEnd && lastSessionEntry.capturedAt < weeklyEnd.capturedAt) {
			observations.push({
				sessionUsedPercent: 100,
				weeklyEntry: weeklyEnd,
			});
		}
	}

	observations.sort((a, b) => {
		if (a.weeklyEntry.capturedAt !== b.weeklyEntry.capturedAt) {
			return a.weeklyEntry.capturedAt - b.weeklyEntry.capturedAt;
		}
		return a.sessionUsedPercent - b.sessionUsedPercent;
	});

	const start = observations[0];
	const end = observations[observations.length - 1];
	if (!start || !end) {
		return null;
	}
	if (start.weeklyEntry.capturedAt >= end.weeklyEntry.capturedAt) {
		return null;
	}
	if (
		start.weeklyEntry.resetsAt === null ||
		end.weeklyEntry.resetsAt === null ||
		Math.abs(start.weeklyEntry.resetsAt - end.weeklyEntry.resetsAt) >
			RESET_TOLERANCE_MS
	) {
		return null;
	}

	const sessionConsumption = end.sessionUsedPercent - start.sessionUsedPercent;
	const weeklyBurn =
		end.weeklyEntry.usedPercent - start.weeklyEntry.usedPercent;
	if (
		!Number.isFinite(sessionConsumption) ||
		sessionConsumption <= 0 ||
		!Number.isFinite(weeklyBurn) ||
		weeklyBurn <= 0
	) {
		return null;
	}

	const fullAllowanceBurn = (100 * weeklyBurn) / sessionConsumption;
	return Number.isFinite(fullAllowanceBurn) && fullAllowanceBurn > 0
		? fullAllowanceBurn
		: null;
}

export function estimateSessionEquivalents(
	historyPoints: readonly QuotaHistoryPoint[] | readonly QuotaHistorySeries[],
	currentWindows: readonly QuotaWindow[],
	providerId: QuotaProviderId,
	nowMs: number = Date.now(),
): QuotaSessionEquivalent | null {
	const pair = selectSessionAndWeeklyWindows(currentWindows, providerId);
	if (!pair) {
		return null;
	}

	const { sessionWindow, weeklyWindow, sessionWindowIds, weeklyWindowIds } =
		pair;
	const weeklyUsed = resolveWindowUsedPercent(weeklyWindow);
	if (
		weeklyWindow.resetsAt === null ||
		!Number.isFinite(weeklyWindow.resetsAt) ||
		weeklyUsed === null
	) {
		return null;
	}

	const remainingWeeklyPercent = Math.max(0, Math.min(100, 100 - weeklyUsed));
	if (remainingWeeklyPercent <= 0) {
		return null;
	}

	const currentSessionResetsAt = sessionWindow.resetsAt;
	if (currentSessionResetsAt !== null) {
		const sessionRemaining = currentSessionResetsAt - nowMs;
		if (
			!Number.isFinite(sessionRemaining) ||
			sessionRemaining <= 0 ||
			sessionRemaining > SESSION_DURATION_MS + RESET_TOLERANCE_MS
		) {
			return null;
		}
	}

	const weeklyRemaining = weeklyWindow.resetsAt - nowMs;
	if (
		!Number.isFinite(weeklyRemaining) ||
		weeklyRemaining <= 0 ||
		weeklyRemaining > WEEKLY_DURATION_MS + RESET_TOLERANCE_MS
	) {
		return null;
	}

	const flatPoints = flattenHistoryPoints(historyPoints);
	const sessionEntries = flatPoints
		.filter(
			(pt) =>
				sessionWindowIds.has(pt.windowId) &&
				Number.isFinite(pt.capturedAt) &&
				Number.isFinite(pt.usedPercent) &&
				pt.usedPercent >= 0 &&
				pt.usedPercent <= 100 &&
				pt.resetsAt !== null &&
				Number.isFinite(pt.resetsAt) &&
				isPlausibleReset(pt.resetsAt, pt.capturedAt, SESSION_DURATION_MS),
		)
		.sort((a, b) => a.capturedAt - b.capturedAt);

	const weeklyEntries = flatPoints
		.filter(
			(pt) =>
				weeklyWindowIds.has(pt.windowId) &&
				Number.isFinite(pt.capturedAt) &&
				Number.isFinite(pt.usedPercent) &&
				pt.usedPercent >= 0 &&
				pt.usedPercent <= 100 &&
				pt.resetsAt !== null &&
				Number.isFinite(pt.resetsAt) &&
				isPlausibleReset(pt.resetsAt, pt.capturedAt, WEEKLY_DURATION_MS),
		)
		.sort((a, b) => a.capturedAt - b.capturedAt);

	if (sessionEntries.length === 0 || weeklyEntries.length === 0) {
		return null;
	}

	const groups: SessionGroup[] = [];
	for (const entry of sessionEntries) {
		const resetsAt = entry.resetsAt as number;
		const lastGroup = groups[groups.length - 1];
		if (
			lastGroup &&
			Math.abs(lastGroup.resetsAt - resetsAt) <= RESET_TOLERANCE_MS
		) {
			lastGroup.entries.push(entry);
			lastGroup.maximumUsedPercent = Math.max(
				lastGroup.maximumUsedPercent,
				entry.usedPercent,
			);
		} else {
			if (lastGroup && lastGroup.resetsAt > resetsAt) {
				groups.length = 0;
			}
			groups.push({
				resetsAt,
				entries: [entry],
				maximumUsedPercent: entry.usedPercent,
			});
		}
	}

	const completedActiveGroups: SessionGroup[] = [];
	for (let i = groups.length - 1; i >= 0; i--) {
		const group = groups[i];
		if (!group) continue;
		const precedesCurrent =
			currentSessionResetsAt === null
				? true
				: group.resetsAt < currentSessionResetsAt - RESET_TOLERANCE_MS;
		if (
			precedesCurrent &&
			group.resetsAt <= nowMs &&
			group.maximumUsedPercent > 0
		) {
			completedActiveGroups.push(group);
			if (completedActiveGroups.length >= MAX_SESSION_EQUIVALENT_SAMPLES) {
				break;
			}
		}
	}

	const burns: number[] = [];
	for (const group of completedActiveGroups) {
		const burn = computeNormalizedBurn(group, weeklyEntries);
		if (burn !== null) {
			burns.push(burn);
		}
	}

	if (burns.length < MIN_SESSION_EQUIVALENT_SAMPLES) {
		return null;
	}

	burns.sort((a, b) => a - b);
	const mid = Math.floor(burns.length / 2);
	const median =
		burns.length % 2 === 0
			? ((burns[mid - 1] ?? 0) + (burns[mid] ?? 0)) / 2
			: (burns[mid] ?? 0);
	if (!Number.isFinite(median) || median <= 0) {
		return null;
	}

	const estimatedSessionsLeft = remainingWeeklyPercent / median;
	if (!Number.isFinite(estimatedSessionsLeft) || estimatedSessionsLeft < 0) {
		return null;
	}

	const windowsUntilReset = Math.floor(
		Math.max(0, weeklyRemaining) / SESSION_DURATION_MS,
	);

	return {
		estimatedSessionsLeft,
		windowsUntilReset,
		medianWeeklyBurnPerSession: median,
		sampleCount: burns.length,
	};
}
