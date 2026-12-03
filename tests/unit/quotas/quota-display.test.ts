import { describe, expect, test } from "bun:test";
import {
	computeDailyTarget,
	computeWindowPace,
	filterVisibleAntigravityWindows,
	formatCompactCountdown,
	formatMenuBarReadout,
	formatMenuBarWindowPrefix,
	NAMED_WINDOW_SHORT_LABELS,
	PROVIDER_ACCENT_COLORS,
	resolveWindowRemainingPercent,
	resolveWindowUsedPercent,
	selectAutomaticWindow,
	selectMenuBarWindow,
} from "@shared/quota-display";
import {
	QUOTA_PROVIDER_IDS,
	type QuotaPaceStage,
	type QuotaProviderId,
	type QuotaProviderSnapshot,
	type QuotaWindow,
} from "@shared/types";

const NOW_MS = Date.UTC(2026, 4, 15, 12, 0, 0); // 2026-05-15T12:00:00Z
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function makeWindow(overrides: Partial<QuotaWindow> = {}): QuotaWindow {
	return {
		id: "primary",
		label: "5-hour session",
		usedPercent: 40,
		remainingPercent: 60,
		windowMinutes: 300,
		resetsAt: NOW_MS + 2 * HOUR,
		resetDescription: "Resets in 2h",
		usedAmount: null,
		limitAmount: null,
		unit: null,
		isPrimary: true,
		paceExpectedPercent: 60,
		...overrides,
	};
}

function makeSnapshot(
	providerId: QuotaProviderId,
	windows: QuotaWindow[],
	overrides: Partial<QuotaProviderSnapshot> = {},
): QuotaProviderSnapshot {
	return {
		providerId,
		accountKey: "default",
		displayName: providerId,
		harnessId: null,
		credentialStatus: "valid",
		fetchStatus: "ok",
		authSource: "credential_file",
		planName: "Pro",
		accountLabel: "dev@example.com",
		windows,
		extraUsage: null,
		resetCreditsCount: null,
		errorCode: null,
		errorMessage: null,
		fetchedAt: NOW_MS,
		lastValidAt: NOW_MS,
		stale: false,
		...overrides,
	};
}

describe("shared/quota-display", () => {
	test("defines valid hex accent colors for every canonical quota provider", () => {
		for (const id of QUOTA_PROVIDER_IDS) {
			expect(PROVIDER_ACCENT_COLORS[id]).toMatch(/^#[0-9A-Fa-f]{6}$/);
		}
		expect(PROVIDER_ACCENT_COLORS.codex).toBe("#49A3B0");
		expect(PROVIDER_ACCENT_COLORS.claude).toBe("#CC7C5E");
		expect(PROVIDER_ACCENT_COLORS.antigravity).toBe("#60BA7E");
		expect(PROVIDER_ACCENT_COLORS.commandcode).toBe("#8C4EDD");
	});

	test("resolves used and remaining percents with clamping and amount fallback", () => {
		const fromAmounts = makeWindow({
			usedPercent: null,
			remainingPercent: null,
			usedAmount: 35,
			limitAmount: 70,
		});
		expect(resolveWindowUsedPercent(fromAmounts)).toBe(50);
		expect(resolveWindowRemainingPercent(fromAmounts)).toBe(50);

		const outOfBounds = makeWindow({
			usedPercent: 120,
			remainingPercent: -20,
		});
		expect(resolveWindowUsedPercent(outOfBounds)).toBe(100);
		expect(resolveWindowRemainingPercent(outOfBounds)).toBe(0);
	});

	test("formatCompactCountdown uses ceiling-minute rounding and supports Xd Ym format", () => {
		expect(formatCompactCountdown(null, NOW_MS)).toBeNull();
		expect(formatCompactCountdown(NOW_MS, NOW_MS)).toBeNull();
		expect(formatCompactCountdown(NOW_MS + 999, NOW_MS)).toBeNull();
		expect(formatCompactCountdown(NOW_MS + 1_000, NOW_MS)).toBe("1m");
		expect(formatCompactCountdown(NOW_MS + 44 * MIN + 1_000, NOW_MS)).toBe(
			"45m",
		);
		expect(formatCompactCountdown(NOW_MS + 2 * HOUR + 15 * MIN, NOW_MS)).toBe(
			"2h 15m",
		);
		expect(formatCompactCountdown(NOW_MS + 2 * HOUR, NOW_MS)).toBe("2h");
		expect(formatCompactCountdown(NOW_MS + 3 * DAY + 4 * HOUR, NOW_MS)).toBe(
			"3d 4h",
		);
		expect(formatCompactCountdown(NOW_MS + 3 * DAY + 12 * MIN, NOW_MS)).toBe(
			"3d 12m",
		);
		expect(formatCompactCountdown(NOW_MS + 3 * DAY, NOW_MS)).toBe("3d");
	});

	test("computeWindowPace classifies all 7 stages, gates early/exhausted windows, and enables Codex headroom hint", () => {
		// Halfway through 7-day window -> expectedUsedPercent = 50%
		const weeklyMidReset = NOW_MS + 3.5 * DAY;
		const stageCases: Array<[number, QuotaPaceStage]> = [
			[51, "on_track"],
			[55, "slightly_ahead"],
			[60, "ahead"],
			[70, "far_ahead"],
			[45, "slightly_behind"],
			[40, "behind"],
			[20, "far_behind"],
		];
		for (const [usedPercent, expectedStage] of stageCases) {
			const pace = computeWindowPace(
				makeWindow({
					id: "secondary",
					windowMinutes: 10_080,
					usedPercent,
					remainingPercent: 100 - usedPercent,
					resetsAt: weeklyMidReset,
				}),
				"claude",
				NOW_MS,
			);
			expect(pace?.stage).toBe(expectedStage);
			expect(pace?.expectedUsedPercent).toBeCloseTo(50, 3);
			expect(pace?.deltaPercent).toBeCloseTo(usedPercent - 50, 3);
		}

		// Ahead of pace -> finite etaSeconds, willLastToReset = false
		const ahead = computeWindowPace(
			makeWindow({
				windowMinutes: 10_080,
				usedPercent: 75,
				remainingPercent: 25,
				resetsAt: weeklyMidReset,
			}),
			"codex",
			NOW_MS,
		);
		expect(ahead?.willLastToReset).toBe(false);
		expect(ahead?.etaSeconds).toBeCloseTo((3.5 * DAY) / 3 / 1000, 0);

		// Codex far behind with >= 1.5x headroom -> showsHeadroomHint = true
		const codexReserve = computeWindowPace(
			makeWindow({
				windowMinutes: 10_080,
				usedPercent: 20,
				remainingPercent: 80,
				resetsAt: weeklyMidReset,
			}),
			"codex",
			NOW_MS,
		);
		expect(codexReserve?.willLastToReset).toBe(true);
		expect(codexReserve?.etaSeconds).toBeNull();
		expect(codexReserve?.speedMultiplierToReset).toBeCloseTo(4, 3);
		expect(codexReserve?.showsHeadroomHint).toBe(true);

		// Same numbers on Claude -> showsHeadroomHint = false
		const claudeReserve = computeWindowPace(
			makeWindow({
				windowMinutes: 10_080,
				usedPercent: 20,
				remainingPercent: 80,
				resetsAt: weeklyMidReset,
			}),
			"claude",
			NOW_MS,
		);
		expect(claudeReserve?.showsHeadroomHint).toBe(false);

		// Displayability gates: exhausted (100% used) or <3% expected elapsed -> null
		expect(
			computeWindowPace(
				makeWindow({
					windowMinutes: 10_080,
					usedPercent: 100,
					remainingPercent: 0,
					resetsAt: weeklyMidReset,
				}),
				"codex",
				NOW_MS,
			),
		).toBeNull();
		expect(
			computeWindowPace(
				makeWindow({
					windowMinutes: 10_080,
					usedPercent: 10,
					remainingPercent: 90,
					resetsAt: NOW_MS + 6.9 * DAY,
				}),
				"codex",
				NOW_MS,
			),
		).toBeNull();
	});

	test("computeWindowPace infers calendar-month duration for commandcode 43200m monthly windows in 31-day months", () => {
		// Reset at June 1, 2026 00:00 UTC -> calendar month May has 31 days (44640m).
		// On May 1 at 12:00 UTC, 30.5 days remain (> 30d sentinel), and 2 days in (May 3 00:00 UTC) ~6.45% elapsed.
		const resetJune1 = Date.UTC(2026, 5, 1, 0, 0, 0);
		const may3 = Date.UTC(2026, 4, 3, 0, 0, 0);
		const pace = computeWindowPace(
			makeWindow({
				id: "monthly_credits",
				label: "Monthly",
				windowMinutes: 43_200,
				usedPercent: 12,
				remainingPercent: 88,
				resetsAt: resetJune1,
			}),
			"commandcode",
			may3,
		);
		expect(pace).not.toBeNull();
		// 2 / 31 = 6.4516%
		expect(pace?.expectedUsedPercent).toBeCloseTo((2 / 31) * 100, 2);
	});

	test("computeDailyTarget computes USD and percent daily allowances using local calendar day boundaries", () => {
		const localNow = new Date(2026, 4, 15, 14, 0, 0).getTime();
		// Reset at local midnight May 18 00:00 -> days between start of May 15 and May 18 = 3, midnight adds 0 -> 3 days
		const midnightReset = new Date(2026, 4, 18, 0, 0, 0).getTime();
		const usdTarget = computeDailyTarget(
			makeWindow({
				id: "monthly_credits",
				windowMinutes: 43_200,
				usedAmount: 40,
				limitAmount: 70,
				unit: "USD",
				resetsAt: midnightReset,
			}),
			"commandcode",
			localNow,
		);
		expect(usdTarget).toEqual({ amount: 10, unit: "USD", dayCount: 3 });

		// Midday reset May 18 12:00 -> adds 1 day -> 4 days
		const middayReset = new Date(2026, 4, 18, 12, 0, 0).getTime();
		const pctTarget = computeDailyTarget(
			makeWindow({
				id: "monthly",
				windowMinutes: 43_200,
				usedPercent: 20,
				remainingPercent: 80,
				usedAmount: null,
				limitAmount: null,
				unit: null,
				resetsAt: middayReset,
			}),
			"cursor",
			localNow,
		);
		expect(pctTarget).toEqual({ amount: 20, unit: "%", dayCount: 4 });

		// Non-monthly 5-hour window -> null
		expect(
			computeDailyTarget(
				makeWindow({ id: "primary", windowMinutes: 300 }),
				"codex",
				localNow,
			),
		).toBeNull();
	});

	test("filterVisibleAntigravityWindows hides idle families unless every family is idle", () => {
		const geminiOnlyActive = makeSnapshot("antigravity", [
			makeWindow({
				id: "antigravity-quota-summary-gemini-5h",
				label: "Gemini 5-hour",
				usedPercent: 16,
				remainingPercent: 84,
			}),
			makeWindow({
				id: "antigravity-quota-summary-gemini-weekly",
				label: "Gemini weekly",
				usedPercent: 0,
				remainingPercent: 100,
				windowMinutes: 10_080,
			}),
			makeWindow({
				id: "antigravity-quota-summary-3p-5h",
				label: "Claude/GPT 5-hour",
				usedPercent: 0,
				remainingPercent: 100,
			}),
			makeWindow({
				id: "antigravity-quota-summary-3p-weekly",
				label: "Claude/GPT weekly",
				usedPercent: 0,
				remainingPercent: 100,
				windowMinutes: 10_080,
			}),
		]);
		expect(
			filterVisibleAntigravityWindows(geminiOnlyActive).map((w) => w.id),
		).toEqual([
			"antigravity-quota-summary-gemini-5h",
			"antigravity-quota-summary-gemini-weekly",
		]);

		// When all families are 0% used -> show all windows
		const allIdle = makeSnapshot("antigravity", [
			makeWindow({
				id: "antigravity-quota-summary-gemini-5h",
				label: "Gemini 5-hour",
				usedPercent: 0,
				remainingPercent: 100,
			}),
			makeWindow({
				id: "antigravity-quota-summary-3p-5h",
				label: "Claude/GPT 5-hour",
				usedPercent: 0,
				remainingPercent: 100,
			}),
		]);
		expect(filterVisibleAntigravityWindows(allIdle)).toHaveLength(2);
	});

	test("selectAutomaticWindow and selectMenuBarWindow honor Antigravity usable-max, ETA priority, and legacy IDs", () => {
		// Antigravity: prefers usable (<100%) highest usedPercent over exhausted 100%
		const agySnap = makeSnapshot("antigravity", [
			makeWindow({
				id: "antigravity-quota-summary-gemini-5h",
				label: "Gemini 5-hour",
				usedPercent: 100,
				remainingPercent: 0,
				windowMinutes: 300,
				resetsAt: NOW_MS + HOUR,
			}),
			makeWindow({
				id: "antigravity-quota-summary-gemini-weekly",
				label: "Gemini weekly",
				usedPercent: 16,
				remainingPercent: 84,
				windowMinutes: 10_080,
				resetsAt: NOW_MS + 4 * DAY,
			}),
			makeWindow({
				id: "antigravity-quota-summary-3p-5h",
				label: "Claude/GPT 5-hour",
				usedPercent: 16,
				remainingPercent: 84,
				windowMinutes: 300,
				resetsAt: NOW_MS + 2 * HOUR,
			}),
		]);
		// Tie at 16% -> earliest future resetsAt wins (3p-5h resets in 2h vs gemini-weekly in 4d)
		expect(selectAutomaticWindow(agySnap, NOW_MS)?.id).toBe(
			"antigravity-quota-summary-3p-5h",
		);

		// Legacy ID preference maps cleanly to CodexBar summary ID
		expect(selectMenuBarWindow(agySnap, "gemini_weekly", NOW_MS)?.id).toBe(
			"antigravity-quota-summary-gemini-weekly",
		);
		expect(selectMenuBarWindow(agySnap, "session", NOW_MS)?.id).toBe(
			"antigravity-quota-summary-gemini-5h",
		);
		expect(selectMenuBarWindow(agySnap, "weekly", NOW_MS)?.id).toBe(
			"antigravity-quota-summary-gemini-weekly",
		);

		// Non-Antigravity: shorter finite pace ETA beats higher raw usedPercent without ETA
		const codexSnap = makeSnapshot("codex", [
			makeWindow({
				id: "primary",
				label: "5-hour session",
				usedPercent: 60,
				remainingPercent: 40,
				windowMinutes: 300,
				resetsAt: NOW_MS + 4 * HOUR, // 1h elapsed -> rate 60%/h -> ETA 40m (< 4h remaining!)
			}),
			makeWindow({
				id: "secondary",
				label: "Weekly",
				usedPercent: 70,
				remainingPercent: 30,
				windowMinutes: 10_080,
				resetsAt: NOW_MS + 1 * DAY, // 6d elapsed -> 70% used -> will last to reset (no ETA)
			}),
		]);
		expect(selectAutomaticWindow(codexSnap, NOW_MS)?.id).toBe("primary");

		// Exhausted window beats finite ETA on non-Antigravity
		const codexExhausted = makeSnapshot("codex", [
			makeWindow({
				id: "primary",
				usedPercent: 60,
				remainingPercent: 40,
				windowMinutes: 300,
				resetsAt: NOW_MS + 4 * HOUR,
			}),
			makeWindow({
				id: "secondary",
				usedPercent: 100,
				remainingPercent: 0,
				windowMinutes: 10_080,
				resetsAt: NOW_MS + 2 * DAY,
			}),
		]);
		expect(selectAutomaticWindow(codexExhausted, NOW_MS)?.id).toBe("secondary");
	});

	test("formatMenuBarWindowPrefix and formatMenuBarReadout match CodexBar G W 84% readout with zero middle dots or semicolons", () => {
		expect(
			NAMED_WINDOW_SHORT_LABELS["antigravity-quota-summary-gemini-weekly"],
		).toBe("G W");

		const agySnap = makeSnapshot("antigravity", [
			makeWindow({
				id: "antigravity-quota-summary-gemini-5h",
				label: "Gemini 5-hour",
				usedPercent: 10,
				remainingPercent: 90,
				windowMinutes: 300,
				resetsAt: NOW_MS + 2 * HOUR,
			}),
			makeWindow({
				id: "antigravity-quota-summary-gemini-weekly",
				label: "Gemini weekly",
				usedPercent: 16,
				remainingPercent: 84,
				windowMinutes: 10_080,
				resetsAt: NOW_MS + 3 * DAY + 4 * HOUR,
			}),
		]);

		const gwReadout = formatMenuBarReadout(agySnap, {
			trayProviderWindows: {
				antigravity: "antigravity-quota-summary-gemini-weekly",
			},
			trayTextMode: "percent",
			trayShowWindowLabel: true,
			nowMs: NOW_MS,
		});
		expect(gwReadout.prefix).toBe("G W");
		expect(gwReadout.percentText).toBe("84%");
		expect(gwReadout.text).toBe("G W 84%");

		// Explicit named window still keeps its short label even when trayShowWindowLabel is false
		const explicitHiddenLabel = formatMenuBarReadout(agySnap, {
			trayProviderWindows: {
				antigravity: "antigravity-quota-summary-gemini-weekly",
			},
			trayShowWindowLabel: false,
			nowMs: NOW_MS,
		});
		expect(explicitHiddenLabel.text).toBe("G W 84%");

		// Both mode, reset_time mode, pace mode, icon_only mode
		const bothReadout = formatMenuBarReadout(agySnap, {
			trayProviderWindows: {
				antigravity: "antigravity-quota-summary-gemini-weekly",
			},
			trayTextMode: "both",
			trayResetTimeStyle: "countdown",
			nowMs: NOW_MS,
		});
		expect(bothReadout.text).toBe("G W 84% 3d 4h");
		expect(bothReadout.text).not.toMatch(/[·;；|•]/);

		const paceReadout = formatMenuBarReadout(agySnap, {
			trayProviderWindows: {
				antigravity: "antigravity-quota-summary-gemini-weekly",
			},
			trayTextMode: "pace",
			nowMs: NOW_MS,
		});
		expect(paceReadout.paceDeltaText).toBe("-39%");
		expect(paceReadout.text).toBe("G W 84% -39%");

		const iconOnly = formatMenuBarReadout(agySnap, {
			trayTextMode: "icon_only",
			nowMs: NOW_MS,
		});
		expect(iconOnly.text).toBe("");

		// Single-window provider omits prefix
		const singleWindow = makeWindow({
			id: "monthly",
			label: "Monthly",
			windowMinutes: 43_200,
			usedPercent: 25,
			remainingPercent: 75,
		});
		const singleSnap = makeSnapshot("cursor", [singleWindow]);
		expect(formatMenuBarWindowPrefix(singleSnap, singleWindow, true)).toBe("");
		expect(
			formatMenuBarReadout(singleSnap, {
				trayTextMode: "percent",
				trayShowUsed: true,
				nowMs: NOW_MS,
			}).text,
		).toBe("25%");
	});
});
