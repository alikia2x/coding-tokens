import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DEFAULT_SETTINGS,
	type QuotaProviderSnapshot,
	type StoreStreamEvent,
} from "@shared/types";
import { openStoreDatabase } from "../../../server/data/database";
import {
	insertQuotaSnapshots,
	readLatestQuotaSnapshots,
	readQuotaHistory,
} from "../../../server/data/quota-db";
import { QuotaService } from "../../../server/data/quotas";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import {
	defaultQuotaRegistry,
	redactSecrets,
	requestQuotaJson,
} from "../../../src/quotas";
import { antigravityAdapter } from "../../../src/quotas/providers/antigravity";
import { claudeAdapter } from "../../../src/quotas/providers/claude";
import { codexAdapter } from "../../../src/quotas/providers/codex";
import { commandcodeAdapter } from "../../../src/quotas/providers/commandcode";
import { copilotAdapter } from "../../../src/quotas/providers/copilot";
import { devinAdapter } from "../../../src/quotas/providers/devin";
import { geminiAdapter } from "../../../src/quotas/providers/gemini";
import { opencodeGoAdapter } from "../../../src/quotas/providers/opencode-go";
import { volcengineAdapter } from "../../../src/quotas/providers/volcengine";
import { zedAdapter } from "../../../src/quotas/providers/zed";
import type {
	ExecFn,
	FetchFn,
	QuotaProbeContext,
} from "../../../src/quotas/types";

const tempDirs: string[] = [];

function makeTempEnv() {
	const root = mkdtempSync(join(tmpdir(), "ct-quotas-challenger-"));
	tempDirs.push(root);
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	const dbPath = join(root, "test.db");
	const platformPaths = new DefaultPlatformPathService({
		platform: () => "darwin",
		homedir: () => home,
		get: (key: string) => (key === "HOME" ? home : undefined),
	});
	return { root, home, dbPath, platformPaths };
}

function makeProbeCtx(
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
		nowMs: 1_750_000_000_000,
		skipLiveProbes: true,
		config: {},
		platform: "darwin",
		...overrides,
	};
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("Quota Provider Edge Cases & Secret Safety", () => {
	test("claude never mutates credential file mtime or contents across valid, expired, and 429 responses", async () => {
		const { home, platformPaths } = makeTempEnv();
		const credDir = join(home, ".claude");
		mkdirSync(credDir, { recursive: true });
		const credPath = join(credDir, ".credentials.json");
		const originalPayload = JSON.stringify(
			{
				claudeAiOauth: {
					accessToken: "sk-ant-oat-immutable-test",
					refreshToken: "sk-ant-ort-refresh-test",
					expiresAt: 1_750_003_600_000,
					subscriptionType: "max",
				},
			},
			null,
			2,
		);
		writeFileSync(credPath, originalPayload, "utf8");
		const beforeStat = statSync(credPath);

		// 1. Valid 200
		const okSnap = await claudeAdapter.probe(
			makeProbeCtx(platformPaths, {
				nowMs: 1_750_000_000_000,
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							five_hour: { utilization: 35, resets_at: "2025-06-15T16:00:00Z" },
						}),
						{ status: 200 },
					),
			}),
		);
		expect(okSnap.fetchStatus).toBe("ok");

		// 2. 429 with HTTP-date Retry-After
		const retryDate = new Date(1_750_000_090_000).toUTCString();
		const rateSnap = await claudeAdapter.probe(
			makeProbeCtx(platformPaths, {
				nowMs: 1_750_000_000_000,
				fetchFn: async () =>
					new Response("Rate limit exceeded", {
						status: 429,
						headers: { "Retry-After": retryDate },
					}),
			}),
		);
		expect(rateSnap.fetchStatus).toBe("rate_limited");
		expect(rateSnap.windows).toHaveLength(0);

		// 3. Expired token -> refresh_pending without touching file
		const expSnap = await claudeAdapter.probe(
			makeProbeCtx(platformPaths, {
				nowMs: 1_750_005_000_000,
			}),
		);
		expect(expSnap.credentialStatus).toBe("refresh_pending");
		expect(expSnap.windows).toHaveLength(0);

		const afterStat = statSync(credPath);
		expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);
		expect(readFileSync(credPath, "utf8")).toBe(originalPayload);
	});

	test("handles HTML 502 error pages and non-JSON 200 responses without fabricating 0%", async () => {
		const fetch502Html: FetchFn = async () =>
			new Response(
				"<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>nginx</body></html>",
				{
					status: 502,
					headers: { "content-type": "text/html" },
				},
			);
		const res502 = await requestQuotaJson(fetch502Html, "https://example.com");
		expect(res502.ok).toBe(false);
		expect(res502.classification).toBe("unavailable");
		expect(res502.errorCode).toBe("http_502");
		expect(res502.errorMessage).toContain("HTTP 502:");

		const fetch200Html: FetchFn = async () =>
			new Response("<html><body>Sign in required</body></html>", {
				status: 200,
				headers: { "content-type": "text/html" },
			});
		const res200Html = await requestQuotaJson(
			fetch200Html,
			"https://example.com",
		);
		expect(res200Html.ok).toBe(false);
		expect(res200Html.classification).toBe("error");
		expect(res200Html.errorCode).toBe("invalid_json");

		const { home, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".claude"), { recursive: true });
		writeFileSync(
			join(home, ".claude", ".credentials.json"),
			JSON.stringify({
				claudeAiOauth: {
					accessToken: "sk-ant-oat-html502",
					expiresAt: 1_750_003_600_000,
				},
			}),
		);
		const snap = await claudeAdapter.probe(
			makeProbeCtx(platformPaths, { fetchFn: fetch502Html }),
		);
		expect(snap.fetchStatus).toBe("unavailable");
		expect(snap.windows).toHaveLength(0);
	});

	test("clamps negative/over-100 percentages and handles NaN/missing resets cleanly", async () => {
		const { home, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".claude"), { recursive: true });
		writeFileSync(
			join(home, ".claude", ".credentials.json"),
			JSON.stringify({
				claudeAiOauth: {
					accessToken: "sk-ant-oat-bounds",
					expiresAt: 1_750_003_600_000,
				},
			}),
		);

		const snap = await claudeAdapter.probe(
			makeProbeCtx(platformPaths, {
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							five_hour: { utilization: 135, resets_at: null },
							seven_day: { utilization: -12, resets_at: undefined },
							seven_day_opus: { utilization: Number.NaN, resets_at: "bad" },
						}),
						{ status: 200 },
					),
			}),
		);

		expect(snap.fetchStatus).toBe("ok");
		const fiveH = snap.windows.find((w) => w.id === "five_hour");
		const sevenD = snap.windows.find((w) => w.id === "seven_day");
		expect(fiveH?.usedPercent).toBe(100);
		expect(fiveH?.remainingPercent).toBe(0);
		expect(fiveH?.resetsAt).toBeNull();
		expect(sevenD?.usedPercent).toBe(0);
		expect(sevenD?.remainingPercent).toBe(100);
		expect(sevenD?.resetsAt).toBeNull();
	});

	test("no built-in or optional provider fabricates 0% when credentials are missing", async () => {
		const { platformPaths } = makeTempEnv();
		const snaps = await defaultQuotaRegistry.probeAll({
			platformPaths,
			env: {},
			nowMs: 1_750_000_000_000,
			skipLiveProbes: true,
			includeDisabled: true,
			fetchFn: async () => new Response("unexpected", { status: 500 }),
			execFn: async () => ({ stdout: "", stderr: "", exitCode: 1 }),
		});

		expect(snaps.length).toBe(29);
		for (const snap of snaps) {
			expect(snap.credentialStatus).toBe("missing");
			expect(snap.fetchStatus).toBe("not_configured");
			expect(snap.windows).toHaveLength(0);
		}
	});

	// REGRESSION PROBE 1: redactSecrets misses GitHub underscore tokens (gho_, ghp_, ghu_) when not preceded by "token "
	test("REGRESSION: redactSecrets and copilot errorMessage must redact gho_/ghp_/ghu_ underscore tokens", async () => {
		const rawToken = "gho_SuperSecretToken987654321";
		expect(redactSecrets(`Credential ${rawToken} rejected`)).not.toContain(
			rawToken,
		);
		expect(
			redactSecrets("Credential ghp_AnotherSecret12345678 rejected"),
		).not.toContain("ghp_AnotherSecret12345678");

		const { platformPaths } = makeTempEnv();
		const snap = await copilotAdapter.probe(
			makeProbeCtx(platformPaths, {
				env: { GH_TOKEN: rawToken },
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							message: `Rejected credential ${rawToken}`,
						}),
						{ status: 401 },
					),
			}),
		);
		expect(snap.credentialStatus).toBe("expired");
		expect(snap.errorMessage).not.toContain(rawToken);
	});

	// REGRESSION PROBE 2: volcengine fabricates 0% used when Used/Percent fields are absent
	test("REGRESSION: volcengine must not fabricate 0% used when Used/Percent fields are missing", async () => {
		const { platformPaths } = makeTempEnv();
		const snap = await volcengineAdapter.probe(
			makeProbeCtx(platformPaths, {
				config: { apiKey: "ak-test:sk-test", region: "cn-beijing" },
				fetchFn: async (url, init) => {
					const u = String(url);
					expect(init?.method).toBe("POST");
					if (u.includes("GetAFPUsage")) {
						return new Response(JSON.stringify({ Result: {} }), {
							status: 200,
						});
					}
					return new Response(
						JSON.stringify({
							Result: {
								QuotaUsage: [{ Level: "5h" }],
							},
						}),
						{ status: 200 },
					);
				},
			}),
		);

		for (const win of snap.windows) {
			expect(win.usedPercent).not.toBe(0);
		}
	});

	// Verify gemini and antigravity clamp out-of-range remainingFraction (>1 or <0) from JSON
	test("gemini and antigravity clamp negative and over-100% remainingFraction values cleanly", async () => {
		const { home, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".gemini"), { recursive: true });
		writeFileSync(
			join(home, ".gemini", "oauth_creds.json"),
			JSON.stringify({
				access_token: "ya29.test",
				expiry_date: 1_750_003_600_000,
			}),
		);

		const gemSnap = await geminiAdapter.probe(
			makeProbeCtx(platformPaths, {
				fetchFn: async (url) => {
					const u = String(url);
					if (u.includes("loadCodeAssist")) {
						return new Response(
							JSON.stringify({ currentTier: { id: "standard", name: "Pro" } }),
							{ status: 200 },
						);
					}
					return new Response(
						JSON.stringify({
							buckets: [
								{
									modelId: "gemini-2.5-pro",
									remainingFraction: 1.4,
								},
								{
									modelId: "gemini-2.5-flash",
									remainingFraction: -0.2,
								},
							],
						}),
						{ status: 200 },
					);
				},
			}),
		);
		const proWin = gemSnap.windows.find((w) => w.id === "gemini_pro");
		const flashWin = gemSnap.windows.find((w) => w.id === "gemini_flash");
		expect(proWin?.remainingPercent).toBe(100);
		expect(proWin?.usedPercent).toBe(0);
		expect(flashWin?.remainingPercent).toBe(0);
		expect(flashWin?.usedPercent).toBe(100);

		const agySnap = await antigravityAdapter.probe(
			makeProbeCtx(platformPaths, {
				config: { apiKey: "agy-tok" },
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							models: {
								"gemini-pro": {
									displayName: "Gemini Pro",
									quotaInfo: { remainingFraction: 1.5 },
								},
								"claude-sonnet": {
									displayName: "Claude Sonnet",
									quotaInfo: { remainingFraction: -0.5 },
								},
							},
						}),
						{ status: 200 },
					),
			}),
		);
		expect(
			agySnap.windows.find((w) => w.id === "gemini_pro")?.remainingPercent,
		).toBe(100);
		expect(
			agySnap.windows.find((w) => w.id === "claude_sonnet")?.remainingPercent,
		).toBe(0);
	});

	// REGRESSION PROBE 4: JSON `null` and truncated JSON credential files
	test("REGRESSION: credential files containing JSON null or truncated JSON report parse_error instead of throwing or returning missing", async () => {
		const { home, platformPaths } = makeTempEnv();

		// 1. Codex auth.json containing JSON "null" should not throw TypeError
		mkdirSync(join(home, ".codex"), { recursive: true });
		writeFileSync(join(home, ".codex", "auth.json"), "null", "utf8");
		const codexNull = await codexAdapter.probe(makeProbeCtx(platformPaths));
		expect(codexNull.credentialStatus).toBe("parse_error");

		// 2. OpenCode Go auth.json containing truncated JSON should report parse_error, not missing
		const opencodeDir = join(
			home,
			"Library",
			"Application Support",
			"opencode",
		);
		mkdirSync(opencodeDir, { recursive: true });
		writeFileSync(join(opencodeDir, "auth.json"), "{truncated", "utf8");
		const ocTrunc = await opencodeGoAdapter.probe(makeProbeCtx(platformPaths));
		expect(ocTrunc.credentialStatus).toBe("parse_error");

		// 3. Command Code auth.json containing truncated JSON should report parse_error, not missing
		const ccDir = join(home, ".commandcode");
		mkdirSync(ccDir, { recursive: true });
		writeFileSync(join(ccDir, "auth.json"), "", "utf8");
		const ccEmpty = await commandcodeAdapter.probe(makeProbeCtx(platformPaths));
		expect(ccEmpty.credentialStatus).toBe("parse_error");
	});
});

describe("Quota Persistence, Cooldown, Retention & Concurrency", () => {
	test("preserves multi-account isolation, stale retention + recovery, and quotaHistoryRetentionDays pruning", () => {
		const { dbPath } = makeTempEnv();
		const db = openStoreDatabase(dbPath);
		const now = 1_750_000_000_000;
		const DAY = 86_400_000;

		const makeOkSnap = (
			accountKey: string,
			usedPercent: number,
			fetchedAt: number,
		): QuotaProviderSnapshot => ({
			providerId: "codex",
			accountKey,
			displayName: "Codex",
			harnessId: "codex",
			credentialStatus: "valid",
			fetchStatus: "ok",
			authSource: "credential_file",
			planName: "Pro",
			accountLabel: `${accountKey}@example.com`,
			windows: [
				{
					id: "primary",
					label: "5-hour session",
					usedPercent,
					remainingPercent: 100 - usedPercent,
					windowMinutes: 300,
					resetsAt: fetchedAt + 3_600_000,
					resetDescription: "Resets in 1h",
					usedAmount: null,
					limitAmount: null,
					unit: null,
					isPrimary: true,
					paceExpectedPercent: 20,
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

		// Insert old history beyond 7-day retention + two distinct accounts
		insertQuotaSnapshots(db, [makeOkSnap("work", 15, now - 10 * DAY)], 30);
		insertQuotaSnapshots(
			db,
			[
				makeOkSnap("work", 40, now - 120_000),
				makeOkSnap("personal", 70, now - 120_000),
			],
			7,
		);

		// Old 10-day snapshot pruned by retentionDays = 7
		const workHistory = readQuotaHistory(db, {
			providerId: "codex",
			accountKey: "work",
			from: now - 30 * DAY,
			until: now,
		});
		expect(workHistory[0]?.points.map((p) => p.usedPercent)).toEqual([40]);

		// Personal account isolated from work account
		const personalHistory = readQuotaHistory(db, {
			providerId: "codex",
			accountKey: "personal",
			from: now - 30 * DAY,
			until: now,
		});
		expect(personalHistory[0]?.points.map((p) => p.usedPercent)).toEqual([70]);

		// Transient 429 on work only marks work stale while personal stays ok
		insertQuotaSnapshots(db, [
			{
				...makeOkSnap("work", 0, now - 60_000),
				fetchStatus: "rate_limited",
				windows: [],
				errorCode: "http_429",
				errorMessage: "HTTP 429",
				lastValidAt: null,
			},
		]);
		const latestAfter429 = readLatestQuotaSnapshots(db);
		const workStale = latestAfter429.find((s) => s.accountKey === "work");
		const personalOk = latestAfter429.find((s) => s.accountKey === "personal");
		expect(workStale?.stale).toBe(true);
		expect(workStale?.windows[0]?.usedPercent).toBe(40);
		expect(personalOk?.stale).toBe(false);
		expect(personalOk?.windows[0]?.usedPercent).toBe(70);

		// Recovery back to ok clears stale flag
		insertQuotaSnapshots(db, [makeOkSnap("work", 45, now)]);
		const latestRecovered = readLatestQuotaSnapshots(db);
		const workRecovered = latestRecovered.find((s) => s.accountKey === "work");
		expect(workRecovered?.stale).toBe(false);
		expect(workRecovered?.fetchStatus).toBe("ok");
		expect(workRecovered?.windows[0]?.usedPercent).toBe(45);

		db.close();
	});

	test("QuotaService enforces 429 cooldown with HTTP-date Retry-After and clears cooldown upon recovery", async () => {
		const { home, dbPath, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".claude"), { recursive: true });
		writeFileSync(
			join(home, ".claude", ".credentials.json"),
			JSON.stringify({
				claudeAiOauth: {
					accessToken: "sk-ant-oat-cooldown",
					expiresAt: 1_750_050_000_000,
				},
			}),
		);

		let now = 1_750_000_000_000;
		let fetchCalls = 0;
		let return429 = true;
		const db = openStoreDatabase(dbPath);
		const events: StoreStreamEvent[] = [];

		const service = new QuotaService({
			getDb: () => db,
			getSettings: () => ({ ...DEFAULT_SETTINGS }),
			emitEvent: (ev) => events.push(ev),
			platformPaths,
			skipLiveProbes: true,
			skipAutoQuotaRefresh: true,
			nowFn: () => now,
			fetchFn: async () => {
				fetchCalls += 1;
				if (return429) {
					return new Response("Too Many Requests", {
						status: 429,
						headers: {
							"Retry-After": new Date(now + 90_000).toUTCString(),
						},
					});
				}
				return new Response(
					JSON.stringify({
						five_hour: { utilization: 25, resets_at: now + 3_600_000 },
					}),
					{ status: 200 },
				);
			},
		});

		// First refresh hits 429 -> sets 90s cooldown
		await service.refresh(["claude"]);
		expect(fetchCalls).toBe(1);

		// 30s later with respectCooldown: true -> suppressed
		now += 30_000;
		await service.refresh(["claude"], { respectCooldown: true });
		expect(fetchCalls).toBe(1);

		// 95s later -> cooldown expired -> probes and recovers
		now += 65_000;
		return429 = false;
		const recovered = await service.refresh(["claude"], {
			respectCooldown: true,
		});
		expect(fetchCalls).toBe(2);
		expect(
			recovered.providers.find((p) => p.providerId === "claude")?.fetchStatus,
		).toBe("ok");

		service.dispose();
		db.close();
	});

	// REGRESSION PROBE 5: Concurrent targeted refresh(["claude"]) should deduplicate via singleflight
	test("REGRESSION: concurrent QuotaService.refresh(['claude']) calls deduplicate network requests", async () => {
		const { home, dbPath, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".claude"), { recursive: true });
		writeFileSync(
			join(home, ".claude", ".credentials.json"),
			JSON.stringify({
				claudeAiOauth: {
					accessToken: "sk-ant-oat-singleflight",
					expiresAt: 1_750_050_000_000,
				},
			}),
		);

		const db = openStoreDatabase(dbPath);
		let fetchCount = 0;

		const service = new QuotaService({
			getDb: () => db,
			getSettings: () => ({ ...DEFAULT_SETTINGS }),
			emitEvent: () => {},
			platformPaths,
			skipLiveProbes: true,
			skipAutoQuotaRefresh: true,
			nowFn: () => 1_750_000_000_000,
			fetchFn: async () => {
				fetchCount += 1;
				await new Promise((r) => setTimeout(r, 20));
				return new Response(
					JSON.stringify({
						five_hour: { utilization: 18, resets_at: 1_750_003_600_000 },
					}),
					{ status: 200 },
				);
			},
		});

		await Promise.all([
			service.refresh(["claude"]),
			service.refresh(["claude"]),
		]);
		expect(fetchCount).toBe(1);

		service.dispose();
		db.close();
	});

	// REGRESSION PROBE 6: accountKey mismatch between 200 OK and HTTP error in codex/devin/zed/commandcode
	test("REGRESSION: codex, devin, zed, and commandcode preserve accountKey on HTTP errors so stale retention and 401 clearing work", async () => {
		const { home, dbPath, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".codex"), { recursive: true });
		writeFileSync(
			join(home, ".codex", "auth.json"),
			JSON.stringify({
				tokens: {
					access_token: "codex-tok",
					account_id: "acct_work_42",
				},
			}),
		);

		let mode: "ok" | "429" | "401" = "ok";
		let now = 1_750_000_000_000;
		const db = openStoreDatabase(dbPath);
		const service = new QuotaService({
			getDb: () => db,
			getSettings: () => ({ ...DEFAULT_SETTINGS }),
			emitEvent: () => {},
			platformPaths,
			skipLiveProbes: true,
			skipAutoQuotaRefresh: true,
			nowFn: () => now,
			fetchFn: async (url) => {
				const u = String(url);
				if (u.includes("rate-limit-reset-credits")) {
					return new Response(JSON.stringify({ credits: [] }), { status: 200 });
				}
				if (mode === "429") {
					return new Response("Too Many Requests", {
						status: 429,
						headers: { "Retry-After": "60" },
					});
				}
				if (mode === "401") {
					return new Response("Unauthorized", { status: 401 });
				}
				return new Response(
					JSON.stringify({
						plan_type: "pro",
						rate_limit: {
							primary_window: {
								used_percent: 55,
								limit_window_seconds: 18000,
								reset_at: 1_750_003_600,
							},
						},
					}),
					{ status: 200 },
				);
			},
		});

		// 1. Initial OK stored under acct_work_42
		const p1 = await service.refresh(["codex"]);
		expect(p1.providers).toHaveLength(1);
		expect(p1.providers[0]?.accountKey).toBe("acct_work_42");
		expect(p1.providers[0]?.windows[0]?.usedPercent).toBe(55);

		// 2. Transient 429 must retain stale windows under the SAME accountKey (not create a second "default" snapshot)
		now += 61_000;
		mode = "429";
		const p2 = await service.refresh(["codex"]);
		const codexAfter429 = p2.providers.filter((p) => p.providerId === "codex");
		expect(codexAfter429).toHaveLength(1);
		expect(codexAfter429[0]?.accountKey).toBe("acct_work_42");
		expect(codexAfter429[0]?.fetchStatus).toBe("rate_limited");
		expect(codexAfter429[0]?.stale).toBe(true);
		expect(codexAfter429[0]?.windows[0]?.usedPercent).toBe(55);

		// 3. 401 expired must clear windows on acct_work_42
		now += 61_000;
		mode = "401";
		const p3 = await service.refresh(["codex"]);
		const codexAfter401 = p3.providers.filter((p) => p.providerId === "codex");
		expect(codexAfter401).toHaveLength(1);
		expect(codexAfter401[0]?.credentialStatus).toBe("expired");
		expect(codexAfter401[0]?.windows).toHaveLength(0);

		service.dispose();
		db.close();

		// Direct adapter check for devin & zed preserving accountKey on HTTP 429
		const devinErr = await devinAdapter.probe(
			makeProbeCtx(platformPaths, {
				config: { apiKey: "dev-tok", region: "org-99" },
				fetchFn: async () => new Response("Too Many Requests", { status: 429 }),
			}),
		);
		expect(devinErr.accountKey).toBe("org-99");

		const zedErr = await zedAdapter.probe(
			makeProbeCtx(platformPaths, {
				config: { apiKey: "user_777 zed-secret" },
				fetchFn: async () => new Response("Too Many Requests", { status: 429 }),
			}),
		);
		expect(zedErr.accountKey).toBe("user_777");
	});

	test("QuotaService skips status() computation during CodexBar import/clear when no SSE listeners exist", () => {
		const { home, dbPath, platformPaths } = makeTempEnv();
		const historyDir = join(
			home,
			"Library",
			"Application Support",
			"com.steipete.codexbar",
			"history",
		);
		mkdirSync(historyDir, { recursive: true });
		writeFileSync(
			join(historyDir, "codex.json"),
			JSON.stringify({
				unscoped: [
					{
						name: "weekly",
						entries: [{ capturedAt: "2026-07-18T09:00:00Z", usedPercent: 22 }],
					},
				],
			}),
		);

		const db = openStoreDatabase(dbPath);
		let hasListeners = false;
		let statusCalls = 0;
		const events: StoreStreamEvent[] = [];

		const service = new QuotaService({
			getDb: () => db,
			getSettings: () => ({ ...DEFAULT_SETTINGS }),
			emitEvent: (ev) => events.push(ev),
			hasEventListeners: () => hasListeners,
			platformPaths,
			skipLiveProbes: true,
			skipAutoQuotaRefresh: true,
			nowFn: () => 1_750_000_000_000,
		});
		const origStatus = service.status.bind(service);
		service.status = () => {
			statusCalls += 1;
			return origStatus();
		};

		try {
			expect(service.importCodexBarHistory()).toMatchObject({ inserted: 1 });
			expect(service.clearCodexBarHistory()).toMatchObject({
				deletedPoints: 1,
				clearedProviders: 1,
			});
			expect(statusCalls).toBe(0);
			expect(events).toHaveLength(0);

			hasListeners = true;
			expect(service.importCodexBarHistory()).toMatchObject({ inserted: 1 });
			expect(service.clearCodexBarHistory()).toMatchObject({
				deletedPoints: 1,
				clearedProviders: 1,
			});
			expect(statusCalls).toBe(2);
			expect(events).toHaveLength(2);
		} finally {
			service.dispose();
			db.close();
		}
	});
});
