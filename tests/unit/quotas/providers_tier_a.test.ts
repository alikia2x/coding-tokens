import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QuotaProviderSettingEntry } from "@shared/types";
import type { PlatformPathService } from "../../../src/platform/paths";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { ampAdapter } from "../../../src/quotas/providers/amp";
import { antigravityAdapter } from "../../../src/quotas/providers/antigravity";
import { claudeAdapter } from "../../../src/quotas/providers/claude";
import { codexAdapter } from "../../../src/quotas/providers/codex";
import { commandcodeAdapter } from "../../../src/quotas/providers/commandcode";
import { copilotAdapter } from "../../../src/quotas/providers/copilot";
import { cursorAdapter } from "../../../src/quotas/providers/cursor";
import { devinAdapter } from "../../../src/quotas/providers/devin";
import { factoryAdapter } from "../../../src/quotas/providers/factory";
import { geminiAdapter } from "../../../src/quotas/providers/gemini";
import { jetbrainsAdapter } from "../../../src/quotas/providers/jetbrains";
import { kiloAdapter } from "../../../src/quotas/providers/kilo";
import { kimiAdapter } from "../../../src/quotas/providers/kimi";
import { kiroAdapter } from "../../../src/quotas/providers/kiro";
import { minimaxAdapter } from "../../../src/quotas/providers/minimax";
import { opencodeGoAdapter } from "../../../src/quotas/providers/opencode-go";
import { windsurfAdapter } from "../../../src/quotas/providers/windsurf";
import { zaiAdapter } from "../../../src/quotas/providers/zai";
import { zedAdapter } from "../../../src/quotas/providers/zed";
import type {
	ExecFn,
	FetchFn,
	QuotaProbeContext,
} from "../../../src/quotas/types";

const tempDirs: string[] = [];
const NOW_MS = 1_750_000_000_000;

function makeTempEnv(): { home: string; platformPaths: PlatformPathService } {
	const home = mkdtempSync(join(tmpdir(), "ct-tier-a-"));
	tempDirs.push(home);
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
						: name === "XDG_CACHE_HOME"
							? join(home, ".cache")
							: undefined,
	});
	return { home, platformPaths };
}

function makeCtx(overrides: {
	platformPaths: PlatformPathService;
	fetchFn?: FetchFn;
	execFn?: ExecFn;
	env?: Record<string, string | undefined>;
	config?: QuotaProviderSettingEntry;
	skipLiveProbes?: boolean;
	nowMs?: number;
}): QuotaProbeContext {
	return {
		fetchFn:
			overrides.fetchFn ??
			(async () => new Response("unexpected network call", { status: 500 })),
		execFn:
			overrides.execFn ??
			(async () => ({ stdout: "", stderr: "", exitCode: 1 })),
		platformPaths: overrides.platformPaths,
		env: overrides.env ?? {},
		nowMs: overrides.nowMs ?? NOW_MS,
		skipLiveProbes: overrides.skipLiveProbes ?? true,
		config: overrides.config ?? {},
		platform: "darwin",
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

describe("Tier A Quota Providers", () => {
	test("claude parses 5h, 7d, scoped weekly limits, extra_usage, and never mutates expired credentials", async () => {
		const { home, platformPaths } = makeTempEnv();
		const credsPath = join(home, ".claude", ".credentials.json");
		mkdirSync(join(home, ".claude"), { recursive: true });
		writeFileSync(
			credsPath,
			JSON.stringify({
				claudeAiOauth: {
					accessToken: "sk-ant-oat-valid",
					refreshToken: "rt-123",
					expiresAt: NOW_MS + 3600_000,
					subscriptionType: "max",
				},
			}),
		);

		const snap = await claudeAdapter.probe(
			makeCtx({
				platformPaths,
				fetchFn: async (_url, init) => {
					const hdrs = (init?.headers ?? {}) as Record<string, string>;
					expect(hdrs["anthropic-beta"]).toBe("oauth-2025-04-20");
					return new Response(
						JSON.stringify({
							five_hour: { utilization: 24, resets_at: "2025-06-15T16:00:00Z" },
							seven_day: { utilization: 48, resets_at: "2025-06-20T00:00:00Z" },
							limits: [
								{
									kind: "weekly_scoped",
									group: "weekly",
									percent: 12,
									resets_at: "2025-06-20T00:00:00Z",
									scope: {
										surface: null,
										model: { id: "sonnet", display_name: "Sonnet" },
									},
								},
							],
							extra_usage: {
								is_enabled: true,
								monthly_limit: 5000,
								used_credits: 1250,
								currency: "USD",
							},
						}),
						{ status: 200 },
					);
				},
			}),
		);

		expect(snap.fetchStatus).toBe("ok");
		expect(snap.planName).toBe("max");
		expect(snap.windows.map((w) => w.id)).toEqual([
			"five_hour",
			"seven_day",
			"seven_day_sonnet",
		]);
		expect(snap.windows.map((w) => w.poolKey)).toEqual([
			"default",
			"default",
			"default",
		]);
		expect(snap.windows.map((w) => w.isSubWindow)).toEqual([
			false,
			false,
			true,
		]);
		expect(snap.extraUsage?.usedAmount).toBe(12.5);
		expect(snap.extraUsage?.limitAmount).toBe(50);

		const expiredPayload = JSON.stringify({
			claudeAiOauth: {
				accessToken: "sk-ant-oat-expired",
				refreshToken: "rt-valid",
				expiresAt: NOW_MS - 10_000,
			},
		});
		writeFileSync(credsPath, expiredPayload);
		const expiredSnap = await claudeAdapter.probe(makeCtx({ platformPaths }));
		expect(expiredSnap.credentialStatus).toBe("refresh_pending");
		expect(expiredSnap.windows).toHaveLength(0);
		expect(readFileSync(credsPath, "utf8")).toBe(expiredPayload);
	});

	test("codex reads auth.json, wham usage, reset credits, and preserves reset on 0%", async () => {
		const { home, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".codex"), { recursive: true });
		writeFileSync(
			join(home, ".codex", "auth.json"),
			JSON.stringify({
				auth_mode: "chatgpt",
				tokens: { access_token: "tok-codex", account_id: "acct_1" },
			}),
		);

		const snap = await codexAdapter.probe(
			makeCtx({
				platformPaths,
				fetchFn: async (url) => {
					const u = String(url);
					if (u.includes("rate-limit-reset-credits")) {
						return new Response(
							JSON.stringify({
								credits: [{ status: "available" }, { status: "used" }],
							}),
							{ status: 200 },
						);
					}
					return new Response(
						JSON.stringify({
							plan_type: "pro",
							rate_limit: {
								primary_window: {
									used_percent: 0,
									limit_window_seconds: 18_000,
									reset_at: 1_750_010_000,
								},
								secondary_window: {
									used_percent: 35,
									limit_window_seconds: 604_800,
									reset_at: 1_750_500_000,
								},
							},
							credits: { has_credits: true, unlimited: false, balance: "14.5" },
						}),
						{ status: 200 },
					);
				},
			}),
		);

		expect(snap.fetchStatus).toBe("ok");
		expect(snap.planName).toBe("pro");
		expect(snap.windows[0]?.resetsAt).toBe(1_750_010_000_000);
		expect(snap.windows[0]?.poolKey).toBe("default");
		expect(snap.windows[1]?.usedPercent).toBe(35);
		expect(snap.windows[1]?.poolKey).toBe("default");
		expect(snap.extraUsage?.remainingAmount).toBe(14.5);
		expect(snap.resetCreditsCount).toBe(1);
	});

	test("gemini handles discontinued personal tier and bucket grouping", async () => {
		const { home, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".gemini"), { recursive: true });
		writeFileSync(
			join(home, ".gemini", "oauth_creds.json"),
			JSON.stringify({
				access_token: "gem-tok",
				expiry_date: NOW_MS + 3600_000,
			}),
		);

		const discSnap = await geminiAdapter.probe(
			makeCtx({
				platformPaths,
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							ineligibleTiers: [{ reasonCode: "UNSUPPORTED_CLIENT" }],
						}),
						{ status: 200 },
					),
			}),
		);
		expect(discSnap.credentialStatus).toBe("discontinued");
		expect(discSnap.windows).toHaveLength(0);

		const okSnap = await geminiAdapter.probe(
			makeCtx({
				platformPaths,
				fetchFn: async (url) => {
					if (String(url).includes("loadCodeAssist")) {
						return new Response(
							JSON.stringify({
								paidTier: { id: "g1-pro", name: "Gemini Code Assist Pro" },
								cloudaicompanionProject: "proj-1",
							}),
							{ status: 200 },
						);
					}
					return new Response(
						JSON.stringify({
							buckets: [
								{
									modelId: "gemini-2.5-pro",
									remainingFraction: 0.6,
									resetTime: "2025-06-16T00:00:00Z",
								},
								{
									modelId: "gemini-2.5-flash-lite",
									remainingFraction: 0.9,
									resetTime: "2025-06-16T00:00:00Z",
								},
							],
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(okSnap.fetchStatus).toBe("ok");
		expect(okSnap.windows.map((w) => w.id)).toEqual([
			"gemini_pro",
			"gemini_flash_lite",
		]);
		expect(okSnap.windows.map((w) => w.poolKey)).toEqual(["pro", "flash_lite"]);
		expect(okSnap.windows[0]?.usedPercent).toBe(40);
	});

	test("copilot parses hosts.yml and quota_snapshots", async () => {
		const { home, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".config", "gh"), { recursive: true });
		writeFileSync(
			join(home, ".config", "gh", "hosts.yml"),
			"github.com:\n  oauth_token: gho_copilot\n",
		);
		const snap = await copilotAdapter.probe(
			makeCtx({
				platformPaths,
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							copilot_plan: "individual_pro",
							quota_reset_date: "2025-07-01",
							quota_snapshots: {
								premium_interactions: {
									percent_remaining: 80,
									entitlement: 300,
									remaining: 240,
								},
								chat: { unlimited: true },
							},
						}),
						{ status: 200 },
					),
			}),
		);
		expect(snap.fetchStatus).toBe("ok");
		expect(snap.windows[0]?.usedAmount).toBe(60);
		expect(snap.windows[0]?.poolKey).toBe("premium");
		expect(snap.windows[1]?.unit).toBe("unlimited");
		expect(snap.windows[1]?.poolKey).toBe("chat");
	});

	test("cursor reads state.vscdb and skips encrypted safe storage without crashing", async () => {
		const { home, platformPaths } = makeTempEnv();
		const globalStorage = join(
			home,
			"Library",
			"Application Support",
			"Cursor",
			"User",
			"globalStorage",
		);
		mkdirSync(globalStorage, { recursive: true });
		const db = new Database(join(globalStorage, "state.vscdb"));
		db.run("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)");
		db.run("INSERT INTO ItemTable VALUES (?, ?)", [
			"cursorAuth/accessToken",
			"cursor-jwt-ok",
		]);
		db.run("INSERT INTO ItemTable VALUES (?, ?)", [
			"cursorAuth/cachedEmail",
			"alice@cursor.sh",
		]);
		db.close();

		const snap = await cursorAdapter.probe(
			makeCtx({
				platformPaths,
				fetchFn: async (url) => {
					if (String(url).includes("GetPlanInfo")) {
						return new Response(
							JSON.stringify({ planInfo: { planName: "Pro" } }),
							{ status: 200 },
						);
					}
					return new Response(
						JSON.stringify({
							billingCycleEnd: "2025-07-01T00:00:00Z",
							planUsage: { used: 1000, limit: 2000, totalPercentUsed: 50 },
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(snap.fetchStatus).toBe("ok");
		expect(snap.planName).toBe("Pro");
		expect(snap.accountLabel).toBe("alice@cursor.sh");
		expect(snap.windows[0]?.usedAmount).toBe(10);
	});

	test("antigravity respects skipLiveProbes and probes local RPC + agy fallback when allowed", async () => {
		const { platformPaths } = makeTempEnv();
		let psCalled = false;
		const skipped = await antigravityAdapter.probe(
			makeCtx({
				platformPaths,
				skipLiveProbes: true,
				execFn: async () => {
					psCalled = true;
					return { stdout: "", stderr: "", exitCode: 0 };
				},
			}),
		);
		expect(skipped.credentialStatus).toBe("missing");
		expect(psCalled).toBe(false);

		const cliSnap = await antigravityAdapter.probe(
			makeCtx({
				platformPaths,
				skipLiveProbes: false,
				execFn: async (cmd) => {
					if (cmd === "agy") {
						return {
							stdout: JSON.stringify({
								status: "SUCCESS",
								command: {
									data: {
										plan_name: "Pro",
										groups: [
											{
												buckets: [
													{
														id: "claude",
														label: "Claude",
														remaining_fraction: 0.75,
													},
												],
											},
										],
									},
								},
							}),
							stderr: "",
							exitCode: 0,
						};
					}
					return { stdout: "", stderr: "", exitCode: 1 };
				},
			}),
		);
		expect(cliSnap.fetchStatus).toBe("ok");
		expect(cliSnap.authSource).toBe("cli_probe");
		expect(cliSnap.windows[0]?.usedPercent).toBe(25);
	});

	test("kiro reads data.sqlite3 and targets eu-central-1 Q endpoint from ARN", async () => {
		const { home, platformPaths } = makeTempEnv();
		const kiroDir = join(home, "Library", "Application Support", "kiro-cli");
		mkdirSync(kiroDir, { recursive: true });
		const db = new Database(join(kiroDir, "data.sqlite3"));
		db.run("CREATE TABLE auth_kv (key TEXT PRIMARY KEY, value TEXT)");
		db.run("CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT)");
		db.run("INSERT INTO auth_kv VALUES (?, ?)", [
			"kirocli:odic:token",
			JSON.stringify({ access_token: "kiro-tok" }),
		]);
		db.run("INSERT INTO state VALUES (?, ?)", [
			"api.codewhisperer.profile",
			JSON.stringify({
				arn: "arn:aws:codewhisperer:eu-central-1:123456:profile/abc",
			}),
		]);
		db.close();

		let seenUrl = "";
		const snap = await kiroAdapter.probe(
			makeCtx({
				platformPaths,
				fetchFn: async (url) => {
					seenUrl = String(url);
					return new Response(
						JSON.stringify({
							subscriptionInfo: { subscriptionTitle: "Kiro Pro" },
							usageBreakdownList: [
								{
									resourceType: "CREDIT",
									displayName: "Credits",
									currentUsageWithPrecision: 150,
									usageLimitWithPrecision: 500,
									currentOveragesWithPrecision: 10,
								},
							],
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(seenUrl).toBe("https://q.eu-central-1.amazonaws.com/");
		expect(snap.fetchStatus).toBe("ok");
		expect(snap.windows[0]?.usedAmount).toBe(140);
	});

	test("amp, kimi, zai, minimax, opencode-go, kilo, factory, devin, windsurf, jetbrains, zed, and commandcode", async () => {
		const { home, platformPaths } = makeTempEnv();

		// Amp
		mkdirSync(join(home, ".local", "share", "amp"), { recursive: true });
		writeFileSync(
			join(home, ".local", "share", "amp", "secrets.json"),
			JSON.stringify({ apiKey: "amp-tok" }),
		);
		const ampSnap = await ampAdapter.probe(
			makeCtx({
				platformPaths,
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							ok: true,
							result: {
								displayText:
									"Amp Pro Tier: agent usage $12.50 of $50.00 remaining, resets upon renewal in 5 days\nIndividual credits: $8.25 remaining",
							},
						}),
						{ status: 200 },
					),
			}),
		);
		expect(ampSnap.planName).toBe("Amp Pro");
		expect(ampSnap.windows[0]?.usedAmount).toBe(37.5);
		expect(ampSnap.extraUsage?.remainingAmount).toBe(8.25);

		// Kimi
		const kimiSnap = await kimiAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "kimi-k", region: "global" },
				fetchFn: async (url) => {
					expect(String(url)).toContain("api.kimi.ai");
					return new Response(
						JSON.stringify({
							planName: "Allegretto",
							usages: {
								limit_5h: { used_ratio: 0.4, reset_time: NOW_MS + 3600_000 },
								limit_7d: { limit: 1000, remaining: 800 },
							},
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(kimiSnap.windows[0]?.usedPercent).toBe(40);
		expect(kimiSnap.windows[1]?.usedAmount).toBe(200);

		// Z.AI (raw auth without Bearer + prefers CREDIT_LIMIT over TOKENS_LIMIT)
		const zaiSnap = await zaiAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "zai-raw-key", region: "cn" },
				fetchFn: async (url, init) => {
					expect(String(url)).toContain("open.bigmodel.cn");
					const hdrs = (init?.headers ?? {}) as Record<string, string>;
					expect(hdrs.Authorization).toBe("zai-raw-key");
					return new Response(
						JSON.stringify({
							code: 200,
							success: true,
							data: {
								level: "Max",
								limits: [
									{ type: "TOKENS_LIMIT", unit: 3, usage: 100, remaining: 50 },
									{ type: "CREDIT_LIMIT", unit: 3, usage: 100, remaining: 80 },
								],
							},
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(zaiSnap.windows[0]?.usedPercent).toBe(20);
		expect(zaiSnap.windows[0]?.poolKey).toBe("default");

		// MiniMax
		const mmSnap = await minimaxAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "mm-key", region: "cn" },
				fetchFn: async (url) => {
					expect(String(url)).toContain("api.minimaxi.com");
					return new Response(
						JSON.stringify({
							base_resp: { status_code: 0 },
							model_remains: [
								{
									model_name: "general",
									current_interval_remaining_percent: 65,
									remains_time: 7_200_000,
									current_weekly_status: 1,
									current_weekly_remaining_percent: 88,
									weekly_remains_time: 200_000_000,
								},
							],
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(mmSnap.windows[0]?.usedPercent).toBe(35);
		expect(mmSnap.windows[0]?.resetsAt).toBe(NOW_MS + 7_200_000);
		expect(mmSnap.windows[1]?.usedPercent).toBe(12);

		// OpenCode Go
		const ocSnap = await opencodeGoAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "oc-key" },
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							usage: {
								rolling: { percent: 15, resetsAt: NOW_MS + 1000_000 },
								weekly: { percent: 0, resetsAt: NOW_MS + 2000_000 },
							},
						}),
						{ status: 200 },
					),
			}),
		);
		expect(ocSnap.windows[0]?.usedPercent).toBe(15);
		expect(ocSnap.windows[1]?.resetsAt).toBeNull();

		// Kilo
		const kiloSnap = await kiloAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "kilo-key" },
				fetchFn: async () =>
					new Response(
						JSON.stringify([
							{
								result: {
									data: {
										json: { totalBalance_mUsd: 12_000_000, creditBlocks: [] },
									},
								},
							},
							{
								result: {
									data: {
										json: {
											subscription: {
												tier: "Pro",
												currentPeriodUsageUsd: 5,
												currentPeriodBaseCreditsUsd: 20,
												currentPeriodBonusCreditsUsd: 5,
											},
										},
									},
								},
							},
						]),
						{ status: 200 },
					),
			}),
		);
		expect(kiloSnap.windows[0]?.usedPercent).toBe(20);
		expect(kiloSnap.extraUsage?.remainingAmount).toBe(12);

		// Factory
		mkdirSync(join(home, ".factory"), { recursive: true });
		writeFileSync(join(home, ".factory", ".env"), "FACTORY_API_KEY=fk-env\n");
		const facSnap = await factoryAdapter.probe(
			makeCtx({
				platformPaths,
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							usesTokenRateLimitsBilling: true,
							planName: "Pro",
							extraUsageBalanceCents: 1500,
							limits: {
								standard: {
									fiveHour: { usedPercent: 30, secondsRemaining: 3600 },
								},
							},
						}),
						{ status: 200 },
					),
			}),
		);
		expect(facSnap.windows[0]?.usedPercent).toBe(30);
		expect(facSnap.windows[0]?.poolKey).toBe("standard");
		expect(facSnap.extraUsage?.remainingAmount).toBe(15);

		// Devin (separate from Windsurf)
		mkdirSync(join(home, ".local", "share", "devin"), { recursive: true });
		writeFileSync(
			join(home, ".local", "share", "devin", "credentials.toml"),
			'api_key = "devin-k"\norganization = "org-abc"\n',
		);
		const devinSnap = await devinAdapter.probe(
			makeCtx({
				platformPaths,
				fetchFn: async (url, init) => {
					expect(String(url)).toContain("/api/org/org-abc/");
					const hdrs = (init?.headers ?? {}) as Record<string, string>;
					expect(hdrs["x-cog-org-id"]).toBe("org-abc");
					return new Response(
						JSON.stringify({
							plan_name: "Team",
							daily_percentage: 22,
							weekly_percentage: 44,
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(devinSnap.fetchStatus).toBe("ok");
		expect(devinSnap.windows[0]?.usedPercent).toBe(22);

		// Windsurf local state.vscdb
		const wsStorage = join(
			home,
			"Library",
			"Application Support",
			"Windsurf",
			"User",
			"globalStorage",
		);
		mkdirSync(wsStorage, { recursive: true });
		const wsDb = new Database(join(wsStorage, "state.vscdb"));
		wsDb.run("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)");
		wsDb.run("INSERT INTO ItemTable VALUES (?, ?)", [
			"windsurf.settings.cachedPlanInfo",
			Buffer.from(
				JSON.stringify({
					planName: "Pro",
					quotaUsage: { dailyRemainingPercent: 85, weeklyRemainingPercent: 90 },
				}),
				"utf16le",
			),
		]);
		wsDb.close();
		const wsSnap = await windsurfAdapter.probe(makeCtx({ platformPaths }));
		expect(wsSnap.fetchStatus).toBe("ok");
		expect(wsSnap.windows[0]?.usedPercent).toBe(15);
		expect(wsSnap.windows[0]?.poolKey).toBe("default");

		// JetBrains XML + 100,000 topUp scaling
		const jbOptDir = join(
			home,
			"Library",
			"Application Support",
			"JetBrains",
			"IntelliJIdea2025.1",
			"options",
		);
		mkdirSync(jbOptDir, { recursive: true });
		writeFileSync(
			join(jbOptDir, "AIAssistantQuotaManager2.xml"),
			`<application><component name="AIAssistantQuotaManager2">
        <option name="quotaInfo" value="{&quot;type&quot;:&quot;Pro&quot;,&quot;tariffQuota&quot;:{&quot;current&quot;:20,&quot;maximum&quot;:100},&quot;topUpQuota&quot;:{&quot;available&quot;:250000,&quot;maximum&quot;:500000}}" />
        <option name="nextRefill" value="{&quot;next&quot;:&quot;2025-07-01T00:00:00Z&quot;}" />
      </component></application>`,
		);
		const jbSnap = await jetbrainsAdapter.probe(makeCtx({ platformPaths }));
		expect(jbSnap.fetchStatus).toBe("ok");
		expect(jbSnap.windows[0]?.usedPercent).toBe(20);
		expect(jbSnap.extraUsage?.remainingAmount).toBe(2.5);
		expect(jbSnap.extraUsage?.limitAmount).toBe(5);

		// Zed keychain acct + -w Authorization header
		const zedSnap = await zedAdapter.probe(
			makeCtx({
				platformPaths,
				skipLiveProbes: false,
				execFn: async (_cmd, args) => {
					if (args.includes("-w")) {
						return { stdout: "zed_tok_99\n", stderr: "", exitCode: 0 };
					}
					return {
						stdout: '    "acct"<blob>="usr_42"\n',
						stderr: "",
						exitCode: 0,
					};
				},
				fetchFn: async (_url, init) => {
					const hdrs = (init?.headers ?? {}) as Record<string, string>;
					expect(hdrs.Authorization).toBe("usr_42 zed_tok_99");
					return new Response(
						JSON.stringify({
							user: { github_login: "alice" },
							plan: {
								plan_v3: "zed_pro",
								usage: { edit_predictions: { used: 40, limit: 2000 } },
							},
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(zedSnap.fetchStatus).toBe("ok");
		expect(zedSnap.accountLabel).toBe("alice");
		expect(zedSnap.windows[0]?.usedAmount).toBe(40);

		// Command Code
		const ccSnap = await commandcodeAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "cc-tok" },
				fetchFn: async (url) => {
					const u = String(url);
					if (u.includes("whoami")) {
						return new Response(
							JSON.stringify({ email: "dev@cc.ai", org: { id: "org_1" } }),
							{ status: 200 },
						);
					}
					if (u.includes("credits")) {
						return new Response(
							JSON.stringify({
								windowLimits: { fiveHour: { usedPercent: 18 } },
							}),
							{ status: 200 },
						);
					}
					return new Response(JSON.stringify({ data: { planId: "pro" } }), {
						status: 200,
					});
				},
			}),
		);
		expect(ccSnap.fetchStatus).toBe("ok");
		expect(ccSnap.planName).toBe("pro");
		expect(ccSnap.windows[0]?.usedPercent).toBe(18);
	});
});
