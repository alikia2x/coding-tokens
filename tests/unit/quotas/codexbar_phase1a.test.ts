import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DEFAULT_SETTINGS,
	type DesktopPopoverAction,
	type QuotaHistoryPoint,
	type QuotaProviderSnapshot,
	type QuotaWindow,
} from "@shared/types";
import { handleApi } from "../../../server/api";
import { openStoreDatabase } from "../../../server/data/database";
import {
	insertQuotaSnapshots,
	readLatestQuotaSnapshots,
} from "../../../server/data/quota-db";
import { QuotaService } from "../../../server/data/quotas";
import { DataStore, normalizeSettings } from "../../../server/data/store";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { estimateSessionEquivalents } from "../../../src/quotas/pace";
import {
	parseQuotaSummaryReport,
	parseUserStatusResponse,
	resolveAgyBinaryCandidates,
} from "../../../src/quotas/providers/antigravity";
import { codexAdapter } from "../../../src/quotas/providers/codex";
import { commandcodeAdapter } from "../../../src/quotas/providers/commandcode";
import type {
	ExecFn,
	FetchFn,
	QuotaProbeContext,
} from "../../../src/quotas/types";

const tempDirs: string[] = [];
const NOW_MS = Date.UTC(2026, 4, 15, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function makeTempEnv() {
	const root = mkdtempSync(join(tmpdir(), "ct-phase1a-"));
	tempDirs.push(root);
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	const dbPath = join(root, "test.sqlite");
	const platformPaths = new DefaultPlatformPathService({
		platform: () => "darwin",
		homedir: () => home,
		get: (name: string) =>
			name === "HOME"
				? home
				: name === "XDG_CONFIG_HOME"
					? join(home, ".config")
					: name === "XDG_DATA_HOME"
						? join(home, ".local", "share")
						: undefined,
	});
	return { root, home, dbPath, platformPaths };
}

function makeCtx(
	platformPaths: DefaultPlatformPathService,
	overrides: Partial<QuotaProbeContext> = {},
): QuotaProbeContext {
	const noopFetch: FetchFn = async () =>
		new Response("unexpected network call", { status: 500 });
	const noopExec: ExecFn = async () => ({
		stdout: "",
		stderr: "",
		exitCode: 1,
	});
	return {
		fetchFn: noopFetch,
		execFn: noopExec,
		platformPaths,
		env: {},
		nowMs: NOW_MS,
		skipLiveProbes: true,
		config: {},
		platform: "darwin",
		...overrides,
	};
}

function makeJwt(payload: Record<string, unknown>): string {
	const header = Buffer.from(JSON.stringify({ alg: "HS256" })).toString(
		"base64url",
	);
	const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
	return `${header}.${body}.sig`;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("Session-equivalent burn estimator & QuotaService enrichment", () => {
	function buildCompletedSessionHistory(
		sessionWindowId: string,
		weeklyWindowId: string,
		weeklyResetsAt: number,
		sessions: Array<{
			sessionResetsAt: number;
			startSessionPct: number;
			endSessionPct: number;
			startWeeklyPct: number;
			endWeeklyPct: number;
		}>,
	): QuotaHistoryPoint[] {
		const points: QuotaHistoryPoint[] = [];
		for (const s of sessions) {
			const tStart = s.sessionResetsAt - 4 * HOUR;
			const tEnd = s.sessionResetsAt - 1 * HOUR;
			points.push(
				{
					capturedAt: tStart,
					windowId: sessionWindowId,
					usedPercent: s.startSessionPct,
					resetsAt: s.sessionResetsAt,
					planName: "Pro",
				},
				{
					capturedAt: tStart,
					windowId: weeklyWindowId,
					usedPercent: s.startWeeklyPct,
					resetsAt: weeklyResetsAt,
					planName: "Pro",
				},
				{
					capturedAt: tEnd,
					windowId: sessionWindowId,
					usedPercent: s.endSessionPct,
					resetsAt: s.sessionResetsAt,
					planName: "Pro",
				},
				{
					capturedAt: tEnd,
					windowId: weeklyWindowId,
					usedPercent: s.endWeeklyPct,
					resetsAt: weeklyResetsAt,
					planName: "Pro",
				},
			);
		}
		return points;
	}

	test("computes median weekly burn per full session across 3..7 completed active sessions and pairs Antigravity Gemini only", () => {
		const weeklyResetsAt = NOW_MS + 3 * DAY; // 72h -> 14 full 5h windows until reset
		const currentWindows: QuotaWindow[] = [
			{
				id: "primary",
				label: "5-hour session",
				usedPercent: 20,
				remainingPercent: 80,
				windowMinutes: 300,
				resetsAt: NOW_MS + 3 * HOUR,
				resetDescription: "Resets in 3h",
				usedAmount: null,
				limitAmount: null,
				unit: null,
				isPrimary: true,
				paceExpectedPercent: 40,
			},
			{
				id: "secondary",
				label: "Weekly",
				usedPercent: 40,
				remainingPercent: 60,
				windowMinutes: 10_080,
				resetsAt: weeklyResetsAt,
				resetDescription: "Resets in 3d",
				usedAmount: null,
				limitAmount: null,
				unit: null,
				isPrimary: false,
				paceExpectedPercent: 57,
			},
		];

		// Only 2 completed sessions -> returns null (minimum 3 required)
		const twoSessions = buildCompletedSessionHistory(
			"primary",
			"secondary",
			weeklyResetsAt,
			[
				{
					sessionResetsAt: NOW_MS - 30 * HOUR,
					startSessionPct: 10,
					endSessionPct: 60, // +50% session
					startWeeklyPct: 5,
					endWeeklyPct: 10, // +5% weekly -> 10% per full session
				},
				{
					sessionResetsAt: NOW_MS - 20 * HOUR,
					startSessionPct: 0,
					endSessionPct: 50,
					startWeeklyPct: 10,
					endWeeklyPct: 15, // 10% per full session
				},
			],
		);
		expect(
			estimateSessionEquivalents(twoSessions, currentWindows, "codex", NOW_MS),
		).toBeNull();

		// 3 completed sessions with burns 10%, 12%, 20% -> median = 12%, remaining weekly 60% -> 5.0 sessions left
		const threeSessions = buildCompletedSessionHistory(
			"primary",
			"secondary",
			weeklyResetsAt,
			[
				{
					sessionResetsAt: NOW_MS - 40 * HOUR,
					startSessionPct: 0,
					endSessionPct: 50,
					startWeeklyPct: 0,
					endWeeklyPct: 5, // 10% per full session
				},
				{
					sessionResetsAt: NOW_MS - 25 * HOUR,
					startSessionPct: 10,
					endSessionPct: 60,
					startWeeklyPct: 5,
					endWeeklyPct: 11, // 12% per full session
				},
				{
					sessionResetsAt: NOW_MS - 10 * HOUR,
					startSessionPct: 0,
					endSessionPct: 50,
					startWeeklyPct: 11,
					endWeeklyPct: 21, // 20% per full session
				},
			],
		);
		const estimate = estimateSessionEquivalents(
			threeSessions,
			currentWindows,
			"codex",
			NOW_MS,
		);
		expect(estimate).not.toBeNull();
		expect(estimate?.sampleCount).toBe(3);
		expect(estimate?.medianWeeklyBurnPerSession).toBeCloseTo(12, 3);
		expect(estimate?.estimatedSessionsLeft).toBeCloseTo(5, 3);
		expect(estimate?.windowsUntilReset).toBe(14);

		// Antigravity: only 3p windows present -> must NOT pair 3p family!
		const [sessionBase, weeklyBase] = currentWindows;
		if (!sessionBase || !weeklyBase) {
			throw new Error("Expected session and weekly windows");
		}
		const agyOnly3p: QuotaWindow[] = [
			{
				...sessionBase,
				id: "antigravity-quota-summary-3p-5h",
				label: "Claude/GPT 5-hour",
			},
			{
				...weeklyBase,
				id: "antigravity-quota-summary-3p-weekly",
				label: "Claude/GPT weekly",
			},
		];
		const threeSessions3p = buildCompletedSessionHistory(
			"antigravity-quota-summary-3p-5h",
			"antigravity-quota-summary-3p-weekly",
			weeklyResetsAt,
			[
				{
					sessionResetsAt: NOW_MS - 40 * HOUR,
					startSessionPct: 0,
					endSessionPct: 50,
					startWeeklyPct: 0,
					endWeeklyPct: 5,
				},
				{
					sessionResetsAt: NOW_MS - 25 * HOUR,
					startSessionPct: 0,
					endSessionPct: 50,
					startWeeklyPct: 5,
					endWeeklyPct: 10,
				},
				{
					sessionResetsAt: NOW_MS - 10 * HOUR,
					startSessionPct: 0,
					endSessionPct: 50,
					startWeeklyPct: 10,
					endWeeklyPct: 15,
				},
			],
		);
		expect(
			estimateSessionEquivalents(
				threeSessions3p,
				agyOnly3p,
				"antigravity",
				NOW_MS,
			),
		).toBeNull();
	});

	test("QuotaService.status enriches snapshots with sessionEquivalent from SQLite history", () => {
		const { dbPath, platformPaths } = makeTempEnv();
		const db = openStoreDatabase(dbPath);
		const weeklyResetsAt = NOW_MS + 2 * DAY; // 48h -> 9 windows until reset

		const makeSnap = (
			fetchedAt: number,
			sessionUsed: number,
			sessionResetsAt: number,
			weeklyUsed: number,
		): QuotaProviderSnapshot => ({
			providerId: "claude",
			accountKey: "acct-1",
			displayName: "Claude",
			harnessId: "claude",
			credentialStatus: "valid",
			fetchStatus: "ok",
			authSource: "credential_file",
			planName: "Max",
			accountLabel: "dev@example.com",
			windows: [
				{
					id: "five_hour",
					label: "5-hour session",
					usedPercent: sessionUsed,
					remainingPercent: 100 - sessionUsed,
					windowMinutes: 300,
					resetsAt: sessionResetsAt,
					resetDescription: null,
					usedAmount: null,
					limitAmount: null,
					unit: null,
					isPrimary: true,
					paceExpectedPercent: null,
				},
				{
					id: "seven_day",
					label: "Weekly",
					usedPercent: weeklyUsed,
					remainingPercent: 100 - weeklyUsed,
					windowMinutes: 10_080,
					resetsAt: weeklyResetsAt,
					resetDescription: null,
					usedAmount: null,
					limitAmount: null,
					unit: null,
					isPrimary: false,
					paceExpectedPercent: null,
				},
			],
			extraUsage: null,
			resetCreditsCount: null,
			errorCode: null,
			errorMessage: null,
			fetchedAt,
			lastValidAt: fetchedAt,
			stale: false,
		});

		try {
			// Insert 3 completed active sessions + current snapshot
			insertQuotaSnapshots(db, [
				makeSnap(NOW_MS - 44 * HOUR, 0, NOW_MS - 40 * HOUR, 0),
				makeSnap(NOW_MS - 41 * HOUR, 50, NOW_MS - 40 * HOUR, 5),
				makeSnap(NOW_MS - 34 * HOUR, 0, NOW_MS - 30 * HOUR, 5),
				makeSnap(NOW_MS - 31 * HOUR, 50, NOW_MS - 30 * HOUR, 10),
				makeSnap(NOW_MS - 24 * HOUR, 0, NOW_MS - 20 * HOUR, 10),
				makeSnap(NOW_MS - 21 * HOUR, 50, NOW_MS - 20 * HOUR, 15),
				makeSnap(NOW_MS - 5 * MIN, 10, NOW_MS + 4 * HOUR, 20),
			]);

			const service = new QuotaService({
				getDb: () => db,
				getSettings: () => ({ ...DEFAULT_SETTINGS }),
				emitEvent: () => {},
				platformPaths,
				skipLiveProbes: true,
				skipAutoQuotaRefresh: true,
				nowFn: () => NOW_MS,
			});

			const status = service.status();
			const claude = status.providers.find((p) => p.providerId === "claude");
			expect(claude?.sessionEquivalent).toBeDefined();
			expect(claude?.sessionEquivalent?.sampleCount).toBe(3);
			expect(claude?.sessionEquivalent?.medianWeeklyBurnPerSession).toBeCloseTo(
				10,
				3,
			);
			// 80% weekly remaining / 10% per session = 8.0 sessions left
			expect(claude?.sessionEquivalent?.estimatedSessionsLeft).toBeCloseTo(
				8,
				3,
			);
			expect(claude?.sessionEquivalent?.windowsUntilReset).toBe(9);
			service.dispose();
		} finally {
			db.close();
		}
	});
});

describe("Provider fixes: Antigravity, Codex, Command Code", () => {
	test("antigravity prefers userTier over planInfo, maps ultra to Google AI Ultra, parses oneof remaining & reset descriptions, and leaves unknown buckets with null windowMinutes", () => {
		const rpcParsed = parseUserStatusResponse(
			{
				userStatus: {
					email: "ultra@example.com",
					userTier: { name: "ultra" },
					planStatus: { planInfo: { planName: "Pro" } },
					cascadeModelConfigData: {
						clientModelConfigs: [
							{
								label: "Gemini 2.5 Pro",
								modelOrAlias: { model: "gemini-2.5-pro" },
								quotaInfo: { remainingFraction: 0.72 },
							},
						],
					},
				},
			},
			NOW_MS,
		);
		expect(rpcParsed?.planName).toBe("Google AI Ultra");
		expect(rpcParsed?.windows[0]?.windowMinutes).toBeNull();

		const fallbackPlanParsed = parseUserStatusResponse(
			{
				userStatus: {
					planStatus: {
						planInfo: {
							planDisplayName: "Google AI Pro",
							planName: "pro-internal",
						},
					},
				},
			},
			NOW_MS,
		);
		expect(fallbackPlanParsed?.planName).toBe("Google AI Pro");

		const windows = parseQuotaSummaryReport(
			{
				groups: [
					{
						displayName: "Gemini",
						buckets: [
							{
								bucketId: "gemini-weekly",
								displayName: "Weekly",
								remaining: { case: "remainingFraction", value: 0.84 },
								description: "Your quota will fully refresh in 3d 4h.",
							},
							{
								bucketId: "custom-preview",
								displayName: "Preview",
								remaining: { case: "remainingFraction", value: 0.9 },
							},
							{
								bucketId: "ignored-oneof",
								displayName: "Ignored",
								remaining: { case: "unavailable", value: 0 },
							},
						],
					},
				],
			},
			NOW_MS,
		);
		expect(windows.map((w) => w.id)).toEqual([
			"antigravity-quota-summary-gemini-weekly",
			"antigravity-quota-summary-custom-preview",
		]);
		expect(windows[0]?.label).toBe("Gemini weekly");
		expect(windows[0]?.remainingPercent).toBe(84);
		expect(windows[0]?.resetDescription).toBe("Resets in 3d 4h");
		expect(windows[0]?.windowMinutes).toBe(10_080);
		expect(windows[1]?.windowMinutes).toBeNull();

		// Gemini.app helper path check
		const { home, platformPaths } = makeTempEnv();
		const helperDir = join(
			home,
			"Applications",
			"Gemini.app",
			"Contents",
			"Helpers",
		);
		mkdirSync(helperDir, { recursive: true });
		const helperBin = join(helperDir, "agy");
		writeFileSync(helperBin, "#!/bin/sh\n");
		const candidates = resolveAgyBinaryCandidates(makeCtx(platformPaths));
		expect(candidates).toContain(helperBin);
	});

	test("codex sends originator header, parses sorted resetCredits, normalizes swapped windows, emits both Spark windows, and resolves JWT chatgpt_plan_type fallback", async () => {
		const { home, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".codex"), { recursive: true });
		const idJwt = makeJwt({
			email: "spark@openai.com",
			"https://api.openai.com/auth": { chatgpt_plan_type: "pro" },
		});
		const accessJwt = makeJwt({
			exp: Math.floor((NOW_MS + 3_600_000) / 1000),
		});
		writeFileSync(
			join(home, ".codex", "auth.json"),
			JSON.stringify({
				tokens: {
					access_token: accessJwt,
					id_token: idJwt,
					account_id: "acct_spark",
				},
			}),
		);

		let creditsOriginator: string | undefined;
		const snap = await codexAdapter.probe(
			makeCtx(platformPaths, {
				fetchFn: async (url, init) => {
					const u = String(url);
					const hdrs = (init?.headers ?? {}) as Record<string, string>;
					if (u.includes("rate-limit-reset-credits")) {
						creditsOriginator = hdrs.originator;
						return new Response(
							JSON.stringify({
								available_count: 2,
								credits: [
									{
										id: "cred-later",
										status: "available",
										expires_at: Math.floor((NOW_MS + 5 * DAY) / 1000),
										granted_at: Math.floor((NOW_MS - DAY) / 1000),
										reset_type: "weekly",
									},
									{
										id: "cred-expired",
										status: "available",
										expires_at: Math.floor((NOW_MS - HOUR) / 1000),
									},
									{
										id: "cred-sooner",
										status: "available",
										expires_at: Math.floor((NOW_MS + 2 * DAY) / 1000),
										granted_at: Math.floor((NOW_MS - 2 * DAY) / 1000),
										reset_type: "session",
									},
									{
										id: "cred-used",
										status: "redeemed",
									},
								],
							}),
							{ status: 200 },
						);
					}
					return new Response(
						JSON.stringify({
							// plan_type omitted -> must fall back to JWT chatgpt_plan_type
							rate_limit: {
								// Intentionally swapped: weekly in primary_window, 5h in secondary_window
								primary_window: {
									used_percent: 32,
									limit_window_seconds: 604_800,
									reset_at: Math.floor((NOW_MS + 4 * DAY) / 1000),
								},
								secondary_window: {
									used_percent: 0,
									limit_window_seconds: 18_000,
									reset_at: Math.floor((NOW_MS + 5 * HOUR) / 1000),
								},
							},
							additional_rate_limits: [
								{
									limit_name: "GPT-5.3-Codex-Spark",
									rate_limit: {
										primary_window: {
											used_percent: 15,
											limit_window_seconds: 18_000,
											reset_at: Math.floor((NOW_MS + 3 * HOUR) / 1000),
										},
										secondary_window: {
											used_percent: 45,
											limit_window_seconds: 604_800,
											reset_at: Math.floor((NOW_MS + 6 * DAY) / 1000),
										},
									},
								},
							],
						}),
						{ status: 200 },
					);
				},
			}),
		);

		expect(creditsOriginator).toBe("Codex Desktop");
		expect(snap.fetchStatus).toBe("ok");
		expect(snap.planName).toBe("pro");
		expect(snap.resetCreditsCount).toBe(2);
		expect(snap.resetCredits?.map((c) => c.id)).toEqual([
			"cred-sooner",
			"cred-later",
		]);

		// Normalized primary = 5-hour session (0% with resetsAt preserved!), secondary = Weekly
		expect(snap.windows[0]?.id).toBe("primary");
		expect(snap.windows[0]?.label).toBe("5-hour session");
		expect(snap.windows[0]?.windowMinutes).toBe(300);
		expect(snap.windows[0]?.resetsAt).toBe(NOW_MS + 5 * HOUR);
		expect(snap.windows[1]?.id).toBe("secondary");
		expect(snap.windows[1]?.label).toBe("Weekly");
		expect(snap.windows[1]?.windowMinutes).toBe(10_080);

		// Both Spark windows emitted
		const spark5h = snap.windows.find((w) => w.id === "codex-spark");
		const sparkW = snap.windows.find((w) => w.id === "codex-spark-weekly");
		expect(spark5h?.label).toBe("Codex Spark 5-hour");
		expect(spark5h?.usedPercent).toBe(15);
		expect(sparkW?.label).toBe("Codex Spark Weekly");
		expect(sparkW?.usedPercent).toBe(45);
	});

	test("commandcode maps CommandCodePlanCatalog display names, labels 5-hour/Weekly/Monthly, handles free-tier fallback, and sets USD currency on purchasedCredits", async () => {
		const { platformPaths } = makeTempEnv();

		// 1. Paid plan (individual-goat -> "GOAT", $70) + purchasedCredits USD
		const paidSnap = await commandcodeAdapter.probe(
			makeCtx(platformPaths, {
				config: { apiKey: "cc-paid-key" },
				fetchFn: async (url) => {
					const u = String(url);
					if (u.includes("whoami")) {
						return new Response(
							JSON.stringify({ email: "goat@cc.ai", org: { id: "org_p1" } }),
							{ status: 200 },
						);
					}
					if (u.includes("credits")) {
						return new Response(
							JSON.stringify({
								credits: {
									monthlyCredits: "35",
									purchasedCredits: "12.5",
									windowLimits: {
										fiveHour: { cap: 10, used: 2 },
										weekly: { cap: 50, used: 10 },
									},
								},
							}),
							{ status: 200 },
						);
					}
					return new Response(
						JSON.stringify({
							data: {
								planId: "individual-goat",
								currentPeriodEnd: NOW_MS + 10 * DAY,
							},
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(paidSnap.planName).toBe("GOAT");
		expect(paidSnap.windows.map((w) => w.label)).toEqual([
			"5-hour",
			"Weekly",
			"Monthly",
		]);
		expect(paidSnap.windows.map((w) => w.windowMinutes)).toEqual([
			300, 10_080, 43_200,
		]);
		expect(paidSnap.extraUsage?.currency).toBe("USD");
		expect(paidSnap.extraUsage?.remainingAmount).toBe(12.5);

		// 2. Free-tier fallback (no planId, purchasedCredits > 0) -> Monthly window at 0% used
		const freeSnap = await commandcodeAdapter.probe(
			makeCtx(platformPaths, {
				config: { apiKey: "cc-free-key" },
				fetchFn: async (url) => {
					const u = String(url);
					if (u.includes("whoami")) {
						return new Response(
							JSON.stringify({ email: "free@cc.ai", org: { id: "org_free" } }),
							{ status: 200 },
						);
					}
					if (u.includes("credits")) {
						return new Response(
							JSON.stringify({
								credits: {
									monthlyCredits: "0",
									purchasedCredits: "5",
								},
							}),
							{ status: 200 },
						);
					}
					return new Response(JSON.stringify({ data: {} }), { status: 200 });
				},
			}),
		);
		expect(freeSnap.windows).toHaveLength(1);
		expect(freeSnap.windows[0]?.label).toBe("Monthly");
		expect(freeSnap.windows[0]?.usedPercent).toBe(0);
		expect(freeSnap.windows[0]?.windowMinutes).toBe(43_200);
	});
});

describe("Persistence & API: resetCredits SQLite round-trip, new tray settings, and popover-action route", () => {
	test("resetCredits persists across SQLite insert, readLatest, and stale transient failure fallback", () => {
		const { dbPath } = makeTempEnv();
		const db = openStoreDatabase(dbPath);
		try {
			const credits = [
				{
					id: "cred-1",
					expiresAt: NOW_MS + 2 * DAY,
					grantedAt: NOW_MS - DAY,
					resetType: "weekly",
				},
			];
			const okSnap: QuotaProviderSnapshot = {
				providerId: "codex",
				accountKey: "acct-rc",
				displayName: "Codex",
				harnessId: "codex",
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource: "credential_file",
				planName: "pro",
				accountLabel: "codex@example.com",
				windows: [],
				extraUsage: null,
				resetCreditsCount: 1,
				resetCredits: credits,
				errorCode: null,
				errorMessage: null,
				fetchedAt: NOW_MS,
				lastValidAt: NOW_MS,
				stale: false,
			};
			insertQuotaSnapshots(db, [okSnap]);
			const roundTripped = readLatestQuotaSnapshots(db).find(
				(s) => s.providerId === "codex",
			);
			expect(roundTripped?.resetCredits).toEqual(credits);

			// Transient 503 preserves resetCredits via priorOk hydration
			insertQuotaSnapshots(db, [
				{
					...okSnap,
					fetchStatus: "unavailable",
					resetCredits: undefined,
					resetCreditsCount: null,
					fetchedAt: NOW_MS + 60_000,
				},
			]);
			const staleHydrated = readLatestQuotaSnapshots(db).find(
				(s) => s.providerId === "codex",
			);
			expect(staleHydrated?.stale).toBe(true);
			expect(staleHydrated?.resetCredits).toEqual(credits);
		} finally {
			db.close();
		}
	});

	test("normalizeSettings & DataStore persist brand_with_text, current_selection, icon_only, trayShowWindowLabel, trayProviderWindows, and traySelectedProvider", () => {
		const { dbPath } = makeTempEnv();
		const ds = new DataStore();
		try {
			ds.configure({
				dbPath,
				skipAutoPricingRefresh: true,
				skipAutoQuotaRefresh: true,
				skipLiveProbes: true,
			});

			// Defaults match CodexBar parity
			const defaults = ds.readSettings();
			expect(defaults.trayIconStyle).toBe("brand_with_text");
			expect(defaults.trayMergedSource).toBe("current_selection");
			expect(defaults.trayShowWindowLabel).toBe(true);
			expect(defaults.trayProviderWindows).toEqual({});
			expect(defaults.traySelectedProvider).toBeNull();

			const updated = ds.writeSettings({
				trayIconStyle: "brand_with_text",
				trayTextMode: "icon_only",
				trayMergedSource: "current_selection",
				trayShowWindowLabel: false,
				trayProviderWindows: {
					antigravity: "antigravity-quota-summary-gemini-weekly",
					codex: "weekly",
				},
				traySelectedProvider: "antigravity",
			});
			expect(updated.trayTextMode).toBe("icon_only");
			expect(updated.trayShowWindowLabel).toBe(false);
			expect(updated.trayProviderWindows).toEqual({
				antigravity: "antigravity-quota-summary-gemini-weekly",
				codex: "weekly",
			});
			expect(updated.traySelectedProvider).toBe("antigravity");

			const reloaded = ds.readSettings();
			expect(reloaded.trayProviderWindows).toEqual({
				antigravity: "antigravity-quota-summary-gemini-weekly",
				codex: "weekly",
			});
			expect(reloaded.traySelectedProvider).toBe("antigravity");

			// Invalid keys/values in trayProviderWindows and traySelectedProvider are sanitized
			const sanitized = normalizeSettings({
				trayProviderWindows: {
					codex: "  weekly  ",
					not_a_provider: "session",
				} as unknown as Record<string, string>,
				traySelectedProvider: "invalid_id" as unknown as "codex",
			});
			expect(sanitized.trayProviderWindows).toEqual({ codex: "weekly" });
			expect(sanitized.traySelectedProvider).toBeNull();
		} finally {
			ds.close();
		}
	});

	test("POST /api/desktop/popover-action validates payloads and invokes onPopoverAction callback", async () => {
		const received: DesktopPopoverAction[] = [];
		const makeReq = (body: unknown) =>
			new Request("http://127.0.0.1:4317/api/desktop/popover-action", {
				method: "POST",
				headers: {
					Host: "127.0.0.1:4317",
					Origin: "http://127.0.0.1:4317",
					"Content-Type": "application/json",
				},
				body: JSON.stringify(body),
			});

		const okRes = await handleApi(
			makeReq({
				type: "select-provider",
				providerId: "antigravity",
				height: 420.4,
			}),
			new URL("http://127.0.0.1:4317/api/desktop/popover-action"),
			{ onPopoverAction: (action) => received.push(action) },
		);
		expect(okRes.status).toBe(200);
		expect(await okRes.json()).toEqual({ ok: true, supported: true });
		expect(received).toEqual([
			{ type: "select-provider", providerId: "antigravity", height: 420 },
		]);

		const badTypeRes = await handleApi(
			makeReq({ type: "rm-rf" }),
			new URL("http://127.0.0.1:4317/api/desktop/popover-action"),
			{ onPopoverAction: (action) => received.push(action) },
		);
		expect(badTypeRes.status).toBe(400);

		const badProviderRes = await handleApi(
			makeReq({ type: "select-provider", providerId: "unknown_provider" }),
			new URL("http://127.0.0.1:4317/api/desktop/popover-action"),
			{ onPopoverAction: (action) => received.push(action) },
		);
		expect(badProviderRes.status).toBe(400);

		const badHeightRes = await handleApi(
			makeReq({ type: "resize", height: 50_000 }),
			new URL("http://127.0.0.1:4317/api/desktop/popover-action"),
			{ onPopoverAction: (action) => received.push(action) },
		);
		expect(badHeightRes.status).toBe(400);

		// Also verify PUT /api/settings accepts the new tray fields and rejects unknown provider keys
		const badSettingsRes = await handleApi(
			new Request("http://127.0.0.1:4317/api/settings", {
				method: "PUT",
				headers: {
					Host: "127.0.0.1:4317",
					Origin: "http://127.0.0.1:4317",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					trayProviderWindows: { bogus_provider: "weekly" },
				}),
			}),
			new URL("http://127.0.0.1:4317/api/settings"),
		);
		expect(badSettingsRes.status).toBe(400);
	});
});
