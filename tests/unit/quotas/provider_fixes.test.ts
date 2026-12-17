import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DEFAULT_SETTINGS,
	type QuotaStatusPayload,
	type StoreStreamEvent,
} from "@shared/types";
import { nativeMenuModel } from "../../../desktop/native-menu";
import { openStoreDatabase } from "../../../server/data/database";
import {
	insertQuotaSnapshots,
	readLatestQuotaSnapshots,
	readQuotaHistory,
} from "../../../server/data/quota-db";
import { QuotaService } from "../../../server/data/quotas";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import {
	antigravityAdapter,
	parseQuotaSummaryReport,
	parseUserStatusResponse,
} from "../../../src/quotas/providers/antigravity";
import { codexAdapter } from "../../../src/quotas/providers/codex";
import { commandcodeAdapter } from "../../../src/quotas/providers/commandcode";
import { copilotAdapter } from "../../../src/quotas/providers/copilot";
import { cursorAdapter } from "../../../src/quotas/providers/cursor";
import { geminiAdapter } from "../../../src/quotas/providers/gemini";
import { jetbrainsAdapter } from "../../../src/quotas/providers/jetbrains";
import { kimiAdapter } from "../../../src/quotas/providers/kimi";
import { opencodeGoAdapter } from "../../../src/quotas/providers/opencode-go";
import { zedAdapter } from "../../../src/quotas/providers/zed";
import type {
	ExecFn,
	FetchFn,
	QuotaProbeContext,
} from "../../../src/quotas/types";

const tempDirs: string[] = [];
const NOW_MS = 1_750_000_000_000;

function makeTempEnv() {
	const root = mkdtempSync(join(tmpdir(), "ct-quotas-fixes-"));
	tempDirs.push(root);
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	const dbPath = join(root, "test.db");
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

describe("Quota Provider CodexBar Parity & Live Fixes", () => {
	test("Antigravity preserves idle quotas and an exhausted ninth window across all three sources", async () => {
		const { platformPaths, dbPath } = makeTempEnv();
		const buckets = Array.from({ length: 9 }, (_, i) => ({
			id: i === 0 ? "3p-5h" : `gemini-${i}`,
			remainingFraction: i === 8 ? 0 : i === 0 ? 1 : 0.6,
		}));
		const models = buckets.map(({ id, remainingFraction }) => ({
			label: id,
			quotaInfo: { remainingFraction },
		}));
		const cli = parseQuotaSummaryReport({ buckets }, NOW_MS);
		const rpc = parseUserStatusResponse(
			{
				userStatus: { cascadeModelConfigData: { clientModelConfigs: models } },
			},
			NOW_MS,
		);
		const snapshot = await antigravityAdapter.probe(
			makeCtx(platformPaths, {
				env: { ANTIGRAVITY_ACCESS_TOKEN: "fixture" },
				fetchFn: async () =>
					Response.json({
						models: Object.fromEntries(models.map((m) => [m.label, m])),
					}),
			}),
		);
		for (const windows of [cli, rpc?.windows, snapshot.windows]) {
			expect(windows).toHaveLength(9);
			expect(windows?.find((w) => w.isPrimary)?.remainingPercent).toBe(0);
		}
		const db = openStoreDatabase(dbPath);
		try {
			insertQuotaSnapshots(db, [{ ...snapshot, windows: cli }]);
			const providers = readLatestQuotaSnapshots(db);
			const series = readQuotaHistory(db, { from: NOW_MS, until: NOW_MS });
			expect(series).toHaveLength(9);
			const menu = nativeMenuModel(
				{
					providers,
					configs: [],
					refreshing: false,
					lastRefreshedAt: NOW_MS,
					nextRefreshAt: null,
				},
				DEFAULT_SETTINGS,
				true,
				NOW_MS,
			);
			const agy = menu.providers.find((p) => p.id === "antigravity");
			expect(agy?.rows).toHaveLength(9);
			expect(agy?.rows.map((row) => row.fill)).toContain(100);
			expect(agy?.fill).toBe(0);
		} finally {
			db.close();
		}
	});

	test("antigravity runs agy usage --json with auto-update disabled, orders 5h before weekly, normalizes labels, and skips disabled buckets", async () => {
		const { platformPaths } = makeTempEnv();
		let seenCmd = "";
		let seenArgs: string[] = [];
		let seenEnv: Record<string, string | undefined> | undefined;

		const snap = await antigravityAdapter.probe(
			makeCtx(platformPaths, {
				skipLiveProbes: false,
				env: { ANTIGRAVITY_CLI_PATH: "/custom/bin/agy" },
				execFn: async (cmd, args, opts) => {
					seenCmd = cmd;
					seenArgs = args;
					seenEnv = opts?.env;
					return {
						stdout: JSON.stringify({
							status: "SUCCESS",
							command: {
								name: "usage",
								data: {
									groups: [
										{
											name: "Gemini Models",
											buckets: [
												{
													id: "gemini-weekly",
													name: "Weekly Limit Remaining",
													window: "weekly",
													remaining_fraction: 0.87,
													reset_time: "2025-06-21T00:00:00Z",
												},
												{
													id: "gemini-5h",
													name: "Five Hour Limit Remaining",
													window: "5h",
													remaining_fraction: 0.7,
													reset_time: "2025-06-15T16:00:00Z",
												},
												{
													id: "gemini-disabled",
													name: "Disabled Bucket",
													window: "5h",
													remaining_fraction: 0,
													disabled: true,
												},
											],
										},
										{
											name: "Claude and GPT models",
											buckets: [
												{
													id: "3p-weekly",
													name: "Weekly Limit Remaining",
													window: "weekly",
													remaining: { remaining_fraction: 1 },
												},
												{
													id: "3p-5h",
													name: "Five Hour Limit Remaining",
													window: "5h",
													remaining: { value: 0.95 },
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
				},
			}),
		);

		expect(seenCmd).toBe("/custom/bin/agy");
		expect(seenArgs).toEqual(["usage", "--json"]);
		expect(seenEnv?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
		expect(snap.fetchStatus).toBe("ok");
		expect(snap.authSource).toBe("cli_probe");
		expect(snap.windows.map((w) => w.id)).toEqual([
			"antigravity-quota-summary-gemini-5h",
			"antigravity-quota-summary-gemini-weekly",
			"antigravity-quota-summary-3p-5h",
			"antigravity-quota-summary-3p-weekly",
		]);
		expect(snap.windows.map((w) => w.label)).toEqual([
			"Gemini 5-hour",
			"Gemini weekly",
			"Claude/GPT 5-hour",
			"Claude/GPT weekly",
		]);
		expect(snap.windows.map((w) => w.windowMinutes)).toEqual([
			300, 10_080, 300, 10_080,
		]);
		expect(snap.windows.map((w) => w.poolKey)).toEqual([
			"gemini",
			"gemini",
			"3p",
			"3p",
		]);
		expect(snap.windows.map((w) => w.poolLabel)).toEqual([
			"Gemini",
			"Gemini",
			"Claude/GPT",
			"Claude/GPT",
		]);
		expect(snap.windows.every((w) => w.isSubWindow === false)).toBe(true);
		expect(snap.windows[0]?.isPrimary).toBe(true);
		expect(snap.windows[0]?.usedPercent).toBe(30);
		expect(snap.windows[2]?.usedPercent).toBe(5);
	});

	test("commandcode computes rolling cap/used windows, treats monthlyCredits as remaining USD against plan catalog, and keeps accountKey stable across transient whoami errors", async () => {
		const { platformPaths } = makeTempEnv();
		let whoamiFails = false;

		const runProbe = (planId: string, monthlyCreditsGranted?: number) =>
			commandcodeAdapter.probe(
				makeCtx(platformPaths, {
					config: { apiKey: "cc-stable-key-123" },
					fetchFn: async (url) => {
						const u = String(url);
						if (u.includes("whoami")) {
							if (whoamiFails) {
								return new Response("Service Unavailable", { status: 503 });
							}
							return new Response(
								JSON.stringify({
									email: "dev@cc.ai",
									org: { id: "org_goat_42" },
								}),
								{ status: 200 },
							);
						}
						if (u.includes("credits")) {
							return new Response(
								JSON.stringify({
									credits: {
										monthlyCredits: "36.82",
										...(monthlyCreditsGranted !== undefined
											? { monthlyCreditsGranted }
											: {}),
										windowLimits: {
											fiveHour: {
												cap: "14",
												used: "3.5",
												resetAt: NOW_MS + 3_600_000,
											},
											weekly: {
												// Missing cap and usedPercent -> must be skipped
											},
										},
									},
								}),
								{ status: 200 },
							);
						}
						return new Response(
							JSON.stringify({
								success: true,
								data: {
									planId,
									currentPeriodEnd: NOW_MS + 86_400_000 * 6,
								},
							}),
							{ status: 200 },
						);
					},
				}),
			);

		const snap = await runProbe("individual-goat");
		expect(snap.fetchStatus).toBe("ok");
		expect(snap.accountKey).toBe("org_goat_42");
		expect(snap.windows.map((w) => w.id)).toEqual([
			"five_hour",
			"monthly_credits",
		]);
		expect(snap.windows[0]?.usedPercent).toBe(25);
		expect(snap.windows[0]?.usedAmount).toBe(3.5);
		expect(snap.windows[0]?.limitAmount).toBe(14);

		// individual-goat = $70 monthly grant, $36.82 remaining -> $33.18 used
		const monthly = snap.windows[1];
		expect(monthly?.limitAmount).toBe(70);
		expect(monthly?.usedAmount).toBeCloseTo(33.18, 2);
		expect(monthly?.usedPercent).toBeCloseTo(47.4, 1);
		expect(monthly?.remainingPercent).toBeCloseTo(52.6, 1);
		expect(monthly?.unit).toBe("USD");

		// Transient whoami 503 must preserve org_goat_42 instead of drifting to "default"
		whoamiFails = true;
		const snapDuringOutage = await runProbe("individual-goat");
		expect(snapDuringOutage.accountKey).toBe("org_goat_42");

		// Unknown plan without monthlyCreditsGranted must NOT fake limitAmount
		const unknownPlanSnap = await runProbe("custom-unknown-plan");
		expect(
			unknownPlanSnap.windows.find((w) => w.id === "monthly_credits"),
		).toBeUndefined();
	});

	test("copilot prefers COPILOT_API_TOKEN, reads github-copilot apps.json, decodes go-keyring-base64 keychain, and sends Accept header", async () => {
		const { home, platformPaths } = makeTempEnv();

		// 1. Env var precedence: COPILOT_API_TOKEN beats GH_TOKEN
		let seenAuth = "";
		let seenAccept = "";
		await copilotAdapter.probe(
			makeCtx(platformPaths, {
				env: { COPILOT_API_TOKEN: "ghu_copilot_first", GH_TOKEN: "gho_second" },
				fetchFn: async (_url, init) => {
					const hdrs = (init?.headers ?? {}) as Record<string, string>;
					seenAuth = hdrs.Authorization ?? "";
					seenAccept = hdrs.Accept ?? "";
					return new Response(
						JSON.stringify({ copilot_plan: "pro", quota_snapshots: {} }),
						{ status: 200 },
					);
				},
			}),
		);
		expect(seenAuth).toBe("token ghu_copilot_first");
		expect(seenAccept).toBe("application/json");

		// 2. ~/.config/github-copilot/apps.json beats gh hosts.yml
		mkdirSync(join(home, ".config", "github-copilot"), { recursive: true });
		writeFileSync(
			join(home, ".config", "github-copilot", "apps.json"),
			JSON.stringify({
				"github.com:Iv1.b507a08c87ecfe98": {
					user: "alice",
					oauth_token: "ghu_from_apps_json",
				},
			}),
		);
		mkdirSync(join(home, ".config", "gh"), { recursive: true });
		writeFileSync(
			join(home, ".config", "gh", "hosts.yml"),
			"github.com:\n  oauth_token: gho_from_hosts_yml\n",
		);
		await copilotAdapter.probe(
			makeCtx(platformPaths, {
				fetchFn: async (_url, init) => {
					seenAuth =
						((init?.headers ?? {}) as Record<string, string>).Authorization ??
						"";
					return new Response(
						JSON.stringify({ copilot_plan: "pro", quota_snapshots: {} }),
						{ status: 200 },
					);
				},
			}),
		);
		expect(seenAuth).toBe("token ghu_from_apps_json");

		// 3. Keychain go-keyring-base64 decoding
		const { platformPaths: cleanPaths } = makeTempEnv();
		const b64Token = `go-keyring-base64:${Buffer.from("gho_keychain_decoded").toString("base64")}`;
		const kcSnap = await copilotAdapter.probe(
			makeCtx(cleanPaths, {
				skipLiveProbes: false,
				execFn: async () => ({
					stdout: `${b64Token}\n`,
					stderr: "",
					exitCode: 0,
				}),
				fetchFn: async (_url, init) => {
					seenAuth =
						((init?.headers ?? {}) as Record<string, string>).Authorization ??
						"";
					return new Response(
						JSON.stringify({ copilot_plan: "individual", quota_snapshots: {} }),
						{ status: 200 },
					);
				},
			}),
		);
		expect(kcSnap.fetchStatus).toBe("ok");
		expect(kcSnap.authSource).toBe("keychain");
		expect(seenAuth).toBe("token gho_keychain_decoded");
	});

	test("cursor rejects expired JWT locally, uses WorkosCursorSessionToken web summary for valid JWT, and falls back to Connect RPC on non-JSON web response", async () => {
		const { home, platformPaths } = makeTempEnv();
		const storage = join(
			home,
			"Library",
			"Application Support",
			"Cursor",
			"User",
			"globalStorage",
		);
		mkdirSync(storage, { recursive: true });
		const dbPath = join(storage, "state.vscdb");

		const writeToken = (tok: string) => {
			const db = new Database(dbPath);
			db.run(
				"CREATE TABLE IF NOT EXISTS ItemTable (key TEXT PRIMARY KEY, value TEXT)",
			);
			db.run("INSERT OR REPLACE INTO ItemTable VALUES (?, ?)", [
				"cursorAuth/accessToken",
				tok,
			]);
			db.run("INSERT OR REPLACE INTO ItemTable VALUES (?, ?)", [
				"cursorAuth/cachedEmail",
				"dev@cursor.com",
			]);
			db.close();
		};

		// 1. Expired JWT -> immediate token_expired without calling network
		const expiredJwt = makeJwt({
			sub: "auth0|user_01EXPIRED",
			exp: Math.floor((NOW_MS - 120_000) / 1000),
		});
		writeToken(expiredJwt);
		let networkCalls = 0;
		const expSnap = await cursorAdapter.probe(
			makeCtx(platformPaths, {
				fetchFn: async () => {
					networkCalls += 1;
					return new Response("should not be called", { status: 500 });
				},
			}),
		);
		expect(networkCalls).toBe(0);
		expect(expSnap.credentialStatus).toBe("expired");
		expect(expSnap.errorCode).toBe("token_expired");
		expect(expSnap.errorMessage).toBe("Cursor local session token has expired");

		// 2. Valid JWT -> queries https://cursor.com/api/usage-summary with WorkosCursorSessionToken cookie
		const validJwt = makeJwt({
			sub: "auth0|user_01ACTIVE",
			exp: Math.floor((NOW_MS + 3_600_000) / 1000),
		});
		writeToken(validJwt);
		let seenUrl = "";
		let seenCookie = "";
		const webSnap = await cursorAdapter.probe(
			makeCtx(platformPaths, {
				fetchFn: async (url, init) => {
					seenUrl = String(url);
					seenCookie =
						((init?.headers ?? {}) as Record<string, string>).Cookie ?? "";
					return new Response(
						JSON.stringify({
							membershipType: "pro",
							billingCycleEnd: "2025-07-01T00:00:00Z",
							individualUsage: {
								plan: { used: 500, limit: 2000, totalPercentUsed: 25 },
							},
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(seenUrl).toBe("https://cursor.com/api/usage-summary");
		expect(seenCookie).toBe(
			`WorkosCursorSessionToken=user_01ACTIVE%3A%3A${validJwt}`,
		);
		expect(webSnap.fetchStatus).toBe("ok");
		expect(webSnap.windows[0]?.usedPercent).toBe(25);

		// 3. Non-JSON web response -> falls back to Connect RPC
		const urlsHit: string[] = [];
		const fallbackSnap = await cursorAdapter.probe(
			makeCtx(platformPaths, {
				fetchFn: async (url) => {
					const u = String(url);
					urlsHit.push(u);
					if (u.includes("usage-summary")) {
						return new Response("<html>Login</html>", { status: 200 });
					}
					if (u.includes("GetPlanInfo")) {
						return new Response(
							JSON.stringify({ planInfo: { planName: "Pro" } }),
							{ status: 200 },
						);
					}
					return new Response(
						JSON.stringify({
							planUsage: { used: 400, limit: 2000, totalPercentUsed: 20 },
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(urlsHit[0]).toContain("cursor.com/api/usage-summary");
		expect(urlsHit[1]).toContain("GetCurrentPeriodUsage");
		expect(fallbackSnap.fetchStatus).toBe("ok");
		expect(fallbackSnap.windows[0]?.usedPercent).toBe(20);
	});

	test("zed parses JSONC settings, gracefully defaults on corrupt settings, and tries internet-password before generic-password", async () => {
		const { home, platformPaths } = makeTempEnv();
		const zedDir = join(home, ".config", "zed");
		mkdirSync(zedDir, { recursive: true });
		writeFileSync(
			join(zedDir, "settings.json"),
			`{\n  // Zed JSONC settings\n  "server_url": "https://staging.zed.dev",\n}\n`,
		);

		const securityCommands: string[][] = [];
		const snap = await zedAdapter.probe(
			makeCtx(platformPaths, {
				skipLiveProbes: false,
				execFn: async (_cmd, args) => {
					securityCommands.push(args);
					if (args[0] === "find-internet-password") {
						if (args.includes("-w")) {
							return { stdout: "inet_secret\n", stderr: "", exitCode: 0 };
						}
						return {
							stdout: '    "acct"<blob>="user_inet"\n',
							stderr: "",
							exitCode: 0,
						};
					}
					return { stdout: "", stderr: "", exitCode: 1 };
				},
				fetchFn: async (url, init) => {
					expect(String(url)).toBe(
						"https://cloud.staging.zed.dev/client/users/me",
					);
					expect(
						((init?.headers ?? {}) as Record<string, string>).Authorization,
					).toBe("user_inet inet_secret");
					return new Response(
						JSON.stringify({
							user: { github_login: "zedder" },
							plan: { plan_v3: "zed_pro" },
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(snap.fetchStatus).toBe("ok");
		expect(securityCommands[0]?.[0]).toBe("find-internet-password");
		expect(securityCommands[0]).toContain("https://staging.zed.dev");

		// Corrupt settings.json must fall back to https://zed.dev instead of parse_error
		writeFileSync(join(zedDir, "settings.json"), "{ not valid json");
		const fallbackSnap = await zedAdapter.probe(
			makeCtx(platformPaths, {
				skipLiveProbes: true,
			}),
		);
		expect(fallbackSnap.credentialStatus).toBe("missing");
		expect(fallbackSnap.fetchStatus).toBe("not_configured");
	});

	test("jetbrains rejects Unknown/Error empty XML, falls back to idea.log tail, and prefers newer source", async () => {
		const { home, platformPaths } = makeTempEnv();
		const jbOptDir = join(
			home,
			"Library",
			"Application Support",
			"JetBrains",
			"DataGrip2025.3",
			"options",
		);
		mkdirSync(jbOptDir, { recursive: true });
		const xmlPath = join(jbOptDir, "AIAssistantQuotaManager2.xml");
		writeFileSync(
			xmlPath,
			`<application><component name="AIAssistantQuotaManager2">
        <option name="quotaInfo" value="{&quot;type&quot;:&quot;Unknown&quot;}" />
      </component></application>`,
		);

		// Empty Unknown XML with no log -> not_configured (never ok with empty windows)
		const emptySnap = await jetbrainsAdapter.probe(makeCtx(platformPaths));
		expect(emptySnap.credentialStatus).toBe("missing");
		expect(emptySnap.fetchStatus).toBe("not_configured");
		expect(emptySnap.windows).toHaveLength(0);

		// Add idea.log with Available(...) state -> recovered via log tail
		const logDir = join(home, "Library", "Logs", "JetBrains", "DataGrip2025.3");
		mkdirSync(logDir, { recursive: true });
		writeFileSync(
			join(logDir, "idea.log"),
			[
				"2025-06-15 10:00:00,000 [   100] INFO - #c.i.m.l.c.q.QuotaManager2Impl - New quota state is: Available(current=30, maximum=100, until=2025-07-01T00:00:00Z, tariffQuota=QuotaDetails(current=30, maximum=100, available=70))",
				"2025-06-15 10:00:01,000 [   101] INFO - #c.i.m.l.c.q.QuotaManager2Impl - New quota refill state is: Known(next=2025-07-01T00:00:00Z, tariff=QuotaRefillInfoTariff(amount=100, duration=P30D))",
			].join("\n"),
		);
		const logSnap = await jetbrainsAdapter.probe(makeCtx(platformPaths));
		expect(logSnap.fetchStatus).toBe("ok");
		expect(logSnap.windows[0]?.usedPercent).toBe(30);

		// Older valid XML + newer idea.log -> prefers newer idea.log
		writeFileSync(
			xmlPath,
			`<application><component name="AIAssistantQuotaManager2">
        <option name="quotaInfo" value="{&quot;type&quot;:&quot;Pro&quot;,&quot;tariffQuota&quot;:{&quot;current&quot;:10,&quot;maximum&quot;:100}}" />
      </component></application>`,
		);
		const olderDate = new Date("2025-06-01T00:00:00Z");
		utimesSync(xmlPath, olderDate, olderDate);
		const newerLogSnap = await jetbrainsAdapter.probe(makeCtx(platformPaths));
		expect(newerLogSnap.windows[0]?.usedPercent).toBe(30);
		expect(newerLogSnap.planName).toBe("Pro");
	});

	test("gemini refreshes expired oauth_creds.json via oauth2.googleapis.com, persists updated token, and maps invalid_grant to expired", async () => {
		const { home, platformPaths } = makeTempEnv();
		const geminiDir = join(home, ".gemini");
		mkdirSync(geminiDir, { recursive: true });
		const oauthPath = join(geminiDir, "oauth_creds.json");
		writeFileSync(
			oauthPath,
			JSON.stringify({
				access_token: "ya29.expired",
				refresh_token: "1//refresh_tok",
				expiry_date: NOW_MS - 60_000,
			}),
		);

		const newIdToken = makeJwt({ email: "refreshed@gmail.com" });
		const snap = await geminiAdapter.probe(
			makeCtx(platformPaths, {
				skipLiveProbes: false,
				env: {
					GEMINI_OAUTH_CLIENT_ID: "client-id-123",
					GEMINI_OAUTH_CLIENT_SECRET: "client-secret-456",
				},
				fetchFn: async (url, init) => {
					const u = String(url);
					if (u === "https://oauth2.googleapis.com/token") {
						expect(init?.method).toBe("POST");
						expect(String(init?.body)).toContain("grant_type=refresh_token");
						expect(String(init?.body)).toContain("client_id=client-id-123");
						return new Response(
							JSON.stringify({
								access_token: "ya29.fresh_token",
								expires_in: 3600,
								id_token: newIdToken,
							}),
							{ status: 200 },
						);
					}
					expect(
						((init?.headers ?? {}) as Record<string, string>).Authorization,
					).toBe("Bearer ya29.fresh_token");
					if (u.includes("loadCodeAssist")) {
						return new Response(
							JSON.stringify({ paidTier: { id: "g1-pro", name: "Pro" } }),
							{ status: 200 },
						);
					}
					return new Response(
						JSON.stringify({
							buckets: [{ modelId: "gemini-2.5-pro", remainingFraction: 0.85 }],
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(snap.fetchStatus).toBe("ok");
		expect(snap.accountLabel).toBe("refreshed@gmail.com");
		expect(snap.windows[0]?.usedPercent).toBe(15);

		const persisted = JSON.parse(readFileSync(oauthPath, "utf8")) as {
			access_token: string;
			refresh_token: string;
			expiry_date: number;
			id_token: string;
		};
		expect(persisted.access_token).toBe("ya29.fresh_token");
		expect(persisted.refresh_token).toBe("1//refresh_tok");
		expect(persisted.expiry_date).toBe(NOW_MS + 3_600_000);
		expect(persisted.id_token).toBe(newIdToken);

		// invalid_grant -> expired
		writeFileSync(
			oauthPath,
			JSON.stringify({
				access_token: "ya29.expired",
				refresh_token: "1//revoked",
				expiry_date: NOW_MS - 60_000,
			}),
		);
		const revokedSnap = await geminiAdapter.probe(
			makeCtx(platformPaths, {
				skipLiveProbes: false,
				env: {
					GEMINI_OAUTH_CLIENT_ID: "client-id-123",
					GEMINI_OAUTH_CLIENT_SECRET: "client-secret-456",
				},
				fetchFn: async () =>
					new Response(JSON.stringify({ error: "invalid_grant" }), {
						status: 400,
					}),
			}),
		);
		expect(revokedSnap.credentialStatus).toBe("expired");
		expect(revokedSnap.errorCode).toBe("invalid_grant");
	});

	test("codex uses Credits currency/unit, maps spend_control.individual_limit, checks JWT exp for refresh_pending, and skips empty auth files", async () => {
		const { home, platformPaths } = makeTempEnv();
		// Empty JSON at path 1 (~/.config/codex/auth.json) must not shadow real ~/.codex/auth.json
		mkdirSync(join(home, ".config", "codex"), { recursive: true });
		writeFileSync(join(home, ".config", "codex", "auth.json"), "{}");
		mkdirSync(join(home, ".codex"), { recursive: true });
		const validJwt = makeJwt({
			exp: Math.floor((NOW_MS + 3_600_000) / 1000),
			email: "codex@openai.com",
		});
		writeFileSync(
			join(home, ".codex", "auth.json"),
			JSON.stringify({
				tokens: {
					access_token: validJwt,
					refresh_token: "rt_codex",
					account_id: "acct_team",
				},
			}),
		);

		const snap = await codexAdapter.probe(
			makeCtx(platformPaths, {
				fetchFn: async (url) => {
					if (String(url).includes("rate-limit-reset-credits")) {
						return new Response(JSON.stringify({ credits: [] }), {
							status: 200,
						});
					}
					return new Response(
						JSON.stringify({
							plan_type: "team",
							rate_limit: {
								primary_window: {
									used_percent: 20,
									limit_window_seconds: 18_000,
								},
							},
							spend_control: {
								individual_limit: { limit: 100, used: 42 },
							},
							credits: { has_credits: true, unlimited: false, balance: "58" },
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(snap.fetchStatus).toBe("ok");
		expect(snap.extraUsage?.currency).toBe("Credits");
		expect(snap.extraUsage?.unit).toBe("Credits");
		expect(snap.extraUsage?.usedAmount).toBe(42);
		expect(snap.extraUsage?.limitAmount).toBe(100);
		expect(snap.extraUsage?.remainingAmount).toBe(58);

		// Expired JWT + refresh_token -> refresh_pending without hitting 401
		const expiredJwt = makeJwt({
			exp: Math.floor((NOW_MS - 60_000) / 1000),
		});
		writeFileSync(
			join(home, ".codex", "auth.json"),
			JSON.stringify({
				tokens: {
					access_token: expiredJwt,
					refresh_token: "rt_codex",
					account_id: "acct_team",
				},
			}),
		);
		const pendingSnap = await codexAdapter.probe(makeCtx(platformPaths));
		expect(pendingSnap.credentialStatus).toBe("refresh_pending");
		expect(pendingSnap.fetchStatus).toBe("unavailable");
	});

	test("kimi routes sgp and global to api.kimi.ai and cn to api.kimi.com, and opencode-go skips empty auth file", async () => {
		const { home, platformPaths } = makeTempEnv();
		const urls: string[] = [];
		for (const region of ["global", "sgp", "cn"]) {
			await kimiAdapter.probe(
				makeCtx(platformPaths, {
					config: { apiKey: "kimi-k", region },
					fetchFn: async (url) => {
						urls.push(String(url));
						return new Response(JSON.stringify({ usages: {} }), {
							status: 200,
						});
					},
				}),
			);
		}
		expect(urls[0]).toContain("api.kimi.ai");
		expect(urls[1]).toContain("api.kimi.ai");
		expect(urls[2]).toContain("api.kimi.com");

		// OpenCode Go skips empty auth.json in Application Support and reads ~/.local/share/opencode/auth.json
		const appSupportDir = join(
			home,
			"Library",
			"Application Support",
			"opencode",
		);
		const xdgDir = join(home, ".local", "share", "opencode");
		mkdirSync(appSupportDir, { recursive: true });
		mkdirSync(xdgDir, { recursive: true });
		writeFileSync(join(appSupportDir, "auth.json"), "{}");
		writeFileSync(
			join(xdgDir, "auth.json"),
			JSON.stringify({ "opencode-go": { key: "oc-real-key" } }),
		);
		let seenHeader = "";
		const ocSnap = await opencodeGoAdapter.probe(
			makeCtx(platformPaths, {
				fetchFn: async (_url, init) => {
					seenHeader =
						((init?.headers ?? {}) as Record<string, string>).Authorization ??
						"";
					return new Response(
						JSON.stringify({ usage: { rolling: { percent: 10 } } }),
						{ status: 200 },
					);
				},
			}),
		);
		expect(seenHeader).toBe("Bearer oc-real-key");
		expect(ocSnap.fetchStatus).toBe("ok");
	});

	test("QuotaService clears refreshing flag before returning/emitting quota:updated and triggers startup auto-refresh when stale", async () => {
		const { home, dbPath, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".claude"), { recursive: true });
		writeFileSync(
			join(home, ".claude", ".credentials.json"),
			JSON.stringify({
				claudeAiOauth: {
					accessToken: "sk-ant-oat-refresh-flag",
					expiresAt: NOW_MS + 3_600_000,
				},
			}),
		);

		const db = openStoreDatabase(dbPath);
		const updatedPayloads: QuotaStatusPayload[] = [];
		let fetchCount = 0;

		const service = new QuotaService({
			getDb: () => db,
			getSettings: () => ({ ...DEFAULT_SETTINGS }),
			emitEvent: (ev: StoreStreamEvent) => {
				if (ev.event === "quota:updated") {
					updatedPayloads.push(ev.data);
				}
			},
			platformPaths,
			skipLiveProbes: true,
			skipAutoQuotaRefresh: true,
			nowFn: () => NOW_MS,
			fetchFn: async () => {
				fetchCount += 1;
				return new Response(
					JSON.stringify({
						five_hour: { utilization: 12, resets_at: NOW_MS + 3_600_000 },
					}),
					{ status: 200 },
				);
			},
		});

		const result = await service.refresh(["claude"]);
		expect(result.refreshing).toBe(false);
		expect(updatedPayloads[updatedPayloads.length - 1]?.refreshing).toBe(false);
		expect(fetchCount).toBe(1);
		service.dispose();

		// Startup auto-refresh: reopen 48 minutes later with stale snapshot and verify startScheduler triggers refresh
		const staleNowMs = NOW_MS + 48 * 60_000;
		const prevNodeEnv = process.env.NODE_ENV;
		process.env.NODE_ENV = "development";
		let startupProbes = 0;
		const startupService = new QuotaService({
			getDb: () => db,
			getSettings: () => ({ ...DEFAULT_SETTINGS, quotaAutoRefreshMinutes: 5 }),
			emitEvent: () => {},
			platformPaths,
			skipLiveProbes: false,
			skipAutoQuotaRefresh: false,
			nowFn: () => staleNowMs,
			execFn: async () => ({ stdout: "", stderr: "", exitCode: 1 }),
			fetchFn: async (url) => {
				if (String(url).includes("api.anthropic.com")) {
					startupProbes += 1;
				}
				return new Response(
					JSON.stringify({
						five_hour: { utilization: 15, resets_at: staleNowMs + 3_600_000 },
					}),
					{ status: 200 },
				);
			},
		});
		try {
			startupService.startScheduler();
			// Wait a few microtasks/ticks for the non-blocking startup refresh to start
			for (let i = 0; i < 20 && startupProbes === 0; i++) {
				await new Promise((r) => setTimeout(r, 10));
			}
			expect(startupProbes).toBe(1);
		} finally {
			startupService.dispose();
			if (prevNodeEnv === undefined) {
				delete process.env.NODE_ENV;
			} else {
				process.env.NODE_ENV = prevNodeEnv;
			}
			db.close();
		}
	});
});
