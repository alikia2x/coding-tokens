import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
	AppSettings,
	HarnessReportPayload,
	OverviewPayload,
	QuotaHistoryPayload,
	QuotaProviderConfig,
	QuotaStatusPayload,
	SessionDetailPayload,
	SessionsPayload,
	UsageTotals,
} from "@shared/types";
import { KNOWN_HARNESS_NAMES, QUOTA_PROVIDER_IDS } from "@shared/types";
import { handleApi } from "../../server/api";
import { store } from "../../server/data/store";
import { DefaultPlatformPathService } from "../../src/platform/paths";
import type { FetchFn } from "../../src/quotas/types";
import { seedAmpFixtures } from "../fixtures/harnesses/amp/builder";
import { seedCrushFixtures } from "../fixtures/harnesses/crush/builder";
import { seedFactoryFixtures } from "../fixtures/harnesses/factory/builder";
import { seedKiloFixtures } from "../fixtures/harnesses/kilo/builder";
import { seedZedDb } from "../fixtures/harnesses/zed/builder";

const FIXTURES_DIR = path.resolve(import.meta.dir, "../fixtures/harnesses");

const TARGET_HARNESSES = [
	"gemini",
	"kimi",
	"zed",
	"crush",
	"kilo",
	"roo",
	"factory",
	"amp",
] as const;

function sumTokens(totals: UsageTotals): number {
	return (
		totals.inputTokens +
		totals.outputTokens +
		totals.cacheReadTokens +
		totals.cacheWriteTokens
	);
}

describe("Black-Box E2E Acceptance Suite (R1 + R2 + R3)", () => {
	const suiteTmp = mkdtempSync(path.join(os.tmpdir(), "ct-acceptance-e2e-"));
	const mockHome = path.join(suiteTmp, "home");
	const xdgConfigHome = path.join(suiteTmp, "xdg-config");
	const xdgDataHome = path.join(suiteTmp, "xdg-data");
	const xdgCacheHome = path.join(suiteTmp, "xdg-cache");
	const serverDbPath = path.join(suiteTmp, "acceptance-server.sqlite");
	const quotaDbPath = path.join(suiteTmp, "acceptance-quota.sqlite");
	const cliDbPath = path.join(suiteTmp, "acceptance-cli.sqlite");

	const isolatedEnv: Record<string, string> = {};
	const secretZaiKey = "zai-e2e-secret-key-4321";

	let harnessProc: Bun.Subprocess<"ignore", "pipe", "pipe"> | null = null;
	let harnessBaseUrl = "";

	let quotaServer: ReturnType<typeof Bun.serve> | null = null;
	let quotaBaseUrl = "";

	function emptyDir(name: string): string {
		const dir = path.join(suiteTmp, "empty", name);
		mkdirSync(dir, { recursive: true });
		return dir;
	}

	async function startIsolatedHarnessServer(
		env: Record<string, string>,
	): Promise<{ proc: Bun.Subprocess<"ignore", "pipe", "pipe">; url: string }> {
		const storeModulePath = path.resolve(process.cwd(), "server/data/store.ts");
		const startModulePath = path.resolve(process.cwd(), "server/start.ts");
		const bootstrapPath = path.join(suiteTmp, "harness-server-boot.ts");
		writeFileSync(
			bootstrapPath,
			`
import { store } from ${JSON.stringify(storeModulePath)};
import { startServer } from ${JSON.stringify(startModulePath)};

const dbPath = process.env.CODING_TOKENS_DB;
if (!dbPath) throw new Error("Missing CODING_TOKENS_DB");

store.configure({
	dbPath,
	useIndexWorker: false,
	skipAutoPricingRefresh: true,
	skipAutoQuotaRefresh: true,
	skipLiveProbes: true,
});

await store.start();
await store.ensureReady();

const srv = startServer({
	port: 0,
	hostname: "127.0.0.1",
	dbPath,
	useIndexWorker: false,
});

console.log(JSON.stringify({ port: srv.port }));

const shutdown = () => {
	srv.server.stop(true);
	store.close();
	process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
`,
		);

		const proc = Bun.spawn(["bun", "run", bootstrapPath], {
			cwd: process.cwd(),
			env,
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
		});

		const reader = proc.stdout.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		const deadline = Date.now() + 20_000;

		while (Date.now() < deadline) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			for (const line of buffer.split(/\r?\n/)) {
				const trimmed = line.trim();
				if (!trimmed.startsWith("{")) continue;
				try {
					const parsed = JSON.parse(trimmed) as { port?: number };
					if (typeof parsed.port === "number" && parsed.port > 0) {
						reader.releaseLock();
						return { proc, url: `http://127.0.0.1:${parsed.port}` };
					}
				} catch {
					// Wait for complete JSON line
				}
			}
		}

		const stderr = await new Response(proc.stderr).text();
		proc.kill("SIGKILL");
		throw new Error(
			`Isolated harness server failed to start within timeout. Output: ${buffer}\nStderr: ${stderr}`,
		);
	}

	beforeAll(async () => {
		mkdirSync(mockHome, { recursive: true });
		mkdirSync(xdgConfigHome, { recursive: true });
		mkdirSync(xdgDataHome, { recursive: true });
		mkdirSync(xdgCacheHome, { recursive: true });

		const geminiDir = path.join(suiteTmp, "harnesses", "gemini");
		const kimiShareDir = path.join(suiteTmp, "harnesses", "kimi-share");
		const kimiCodeDir = path.join(suiteTmp, "harnesses", "kimi-code");
		const zedDir = path.join(suiteTmp, "harnesses", "zed");
		const crushDir = path.join(suiteTmp, "harnesses", "crush");
		const factoryDir = path.join(suiteTmp, "harnesses", "factory");
		const ampDir = path.join(suiteTmp, "harnesses", "amp");
		const claudeDir = path.join(mockHome, ".claude");
		mkdirSync(claudeDir, { recursive: true });

		cpSync(path.join(FIXTURES_DIR, "gemini"), geminiDir, { recursive: true });
		cpSync(path.join(FIXTURES_DIR, "kimi", "share"), kimiShareDir, {
			recursive: true,
		});
		cpSync(path.join(FIXTURES_DIR, "kimi", "code"), kimiCodeDir, {
			recursive: true,
		});
		seedZedDb(zedDir);
		seedCrushFixtures(crushDir);
		seedKiloFixtures(mockHome);
		seedFactoryFixtures(factoryDir);
		seedAmpFixtures(ampDir);

		// Seed Roo fixtures in VS Code globalStorage (darwin + linux XDG layout)
		const rooDarwinStorage = path.join(
			mockHome,
			"Library",
			"Application Support",
			"Code",
			"User",
			"globalStorage",
			"rooveterinaryinc.roo-cline",
		);
		const rooLinuxStorage = path.join(
			xdgConfigHome,
			"Code",
			"User",
			"globalStorage",
			"rooveterinaryinc.roo-cline",
		);
		cpSync(path.join(FIXTURES_DIR, "roo"), rooDarwinStorage, {
			recursive: true,
		});
		cpSync(path.join(FIXTURES_DIR, "roo"), rooLinuxStorage, {
			recursive: true,
		});

		// Mirror legacy Kilo extension storage for Linux XDG layout as well
		const kiloDarwinStorage = path.join(
			mockHome,
			"Library",
			"Application Support",
			"Code",
			"User",
			"globalStorage",
			"kilocode.kilo-code",
		);
		const kiloLinuxStorage = path.join(
			xdgConfigHome,
			"Code",
			"User",
			"globalStorage",
			"kilocode.kilo-code",
		);
		cpSync(kiloDarwinStorage, kiloLinuxStorage, { recursive: true });

		// Seed isolated Claude credential file for quota API tests
		writeFileSync(
			path.join(claudeDir, ".credentials.json"),
			JSON.stringify({
				claudeAiOauth: {
					accessToken: "sk-ant-oat-acceptance-test",
					expiresAt: Date.now() + 3_600_000,
					subscriptionType: "max",
				},
			}),
		);

		Object.assign(isolatedEnv, {
			PATH: process.env.PATH ?? "",
			TMPDIR: suiteTmp,
			NODE_ENV: "test",
			HOME: mockHome,
			XDG_CONFIG_HOME: xdgConfigHome,
			XDG_DATA_HOME: xdgDataHome,
			XDG_CACHE_HOME: xdgCacheHome,
			CODING_TOKENS_DB: serverDbPath,
			CODING_TOKENS_DB_PATH: serverDbPath,
			CODEX_HOME: emptyDir("codex"),
			DSH_HOME: emptyDir("dsh"),
			OPENCODE_DATA_DIR: emptyDir("opencode"),
			OPENCODE_DB: path.join(emptyDir("opencode-db"), "opencode.db"),
			COMMANDCODE_HOME: emptyDir("commandcode"),
			ANTIGRAVITY_HOME: emptyDir("antigravity"),
			T3_USER_DATA_DIR: emptyDir("t3"),
			CLAUDE_CONFIG_DIR: emptyDir("claude-sessions"),
			AIDER_HOME: emptyDir("aider"),
			GOOSE_PATH_ROOT: emptyDir("goose"),
			OPENHANDS_DIR: emptyDir("openhands"),
			OPENHANDS_CONVERSATIONS_DIR: path.join(
				emptyDir("openhands"),
				"conversations",
			),
			GEMINI_CLI_HOME: geminiDir,
			QWEN_HOME: emptyDir("qwen"),
			KIMI_SHARE_DIR: kimiShareDir,
			KIMI_CODE_HOME: kimiCodeDir,
			VIBE_HOME: emptyDir("vibe"),
			ZED_DATA_DIR: zedDir,
			ZED_CONFIG_DIR: emptyDir("zed-config"),
			CRUSH_DATA_DIR: crushDir,
			HERMES_HOME: emptyDir("hermes"),
			PI_CODING_AGENT_DIR: emptyDir("pi"),
			KILO_DATA_DIR: path.join(mockHome, ".local", "share", "kilo"),
			OPENCLAW_HOME: emptyDir("openclaw"),
			CODEBUFF_DATA_DIR: emptyDir("codebuff"),
			FREEBUFF_DATA_DIR: emptyDir("freebuff"),
			FORGE_DIR: emptyDir("forge"),
			GPTME_LOGS_HOME: emptyDir("gptme"),
			IFLOW_HOME: emptyDir("iflow"),
			MUX_HOME: emptyDir("mux"),
			FACTORY_HOME: factoryDir,
			AMP_DATA_DIR: ampDir,
			KIRO_HOME: emptyDir("kiro"),
			JUNIE_HOME: emptyDir("junie"),
			AUGMENT_HOME: emptyDir("augment"),
			DEVIN_HOME: emptyDir("devin"),
			JETBRAINS_CONFIG_DIR: emptyDir("jetbrains"),
		});

		const started = await startIsolatedHarnessServer(isolatedEnv);
		harnessProc = started.proc;
		harnessBaseUrl = started.url;

		// Configure in-process store for Quota & Settings HTTP API with deterministic fetchFn
		const quotaFetchFn: FetchFn = async (url) => {
			const u = String(url);
			if (u.includes("api.anthropic.com")) {
				return new Response(
					JSON.stringify({
						five_hour: {
							utilization: 35,
							resets_at: new Date(Date.now() + 3_600_000).toISOString(),
						},
						seven_day: {
							utilization: 18,
							resets_at: new Date(Date.now() + 5 * 86_400_000).toISOString(),
						},
					}),
					{ status: 200 },
				);
			}
			if (u.includes("api.z.ai")) {
				return new Response(
					JSON.stringify({
						code: 200,
						success: true,
						data: {
							level: "Pro",
							limits: [
								{ type: "CREDIT_LIMIT", unit: 3, usage: 100, remaining: 60 },
							],
						},
					}),
					{ status: 200 },
				);
			}
			return new Response("Not Found", { status: 404 });
		};

		const quotaPlatformPaths = new DefaultPlatformPathService({
			platform: () =>
				process.platform === "win32" || process.platform === "linux"
					? process.platform
					: "darwin",
			homedir: () => mockHome,
			get: (k: string) =>
				k === "CLAUDE_CONFIG_DIR" ? claudeDir : isolatedEnv[k],
		});

		store.close();
		store.configure({
			dbPath: quotaDbPath,
			useIndexWorker: false,
			skipAutoPricingRefresh: true,
			skipAutoQuotaRefresh: true,
			skipLiveProbes: true,
			quotaFetchFn,
			quotaPlatformPaths,
		});

		quotaServer = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch(request) {
				return handleApi(request, new URL(request.url));
			},
		});
		quotaBaseUrl = `http://127.0.0.1:${quotaServer.port}`;
	});

	afterAll(async () => {
		quotaServer?.stop(true);
		store.close();
		if (harnessProc) {
			harnessProc.kill("SIGTERM");
			await harnessProc.exited.catch(() => undefined);
		}
		rmSync(suiteTmp, { recursive: true, force: true });
	});

	describe("1. End-to-End Harness Indexing & HTTP API", () => {
		test("GET /api/harnesses exposes all 36 harnesses and indexes target fixtures without host leakage", async () => {
			const res = await fetch(`${harnessBaseUrl}/api/harnesses`);
			expect(res.status).toBe(200);
			const payload = (await res.json()) as HarnessReportPayload;

			expect(payload.rows).toHaveLength(KNOWN_HARNESS_NAMES.length);

			for (const harnessId of TARGET_HARNESSES) {
				const row = payload.rows.find((r) => r.harness === harnessId);
				expect(row).toBeDefined();
				expect(row?.available).toBe(true);
				expect(row?.totals.requests).toBeGreaterThan(0);
				expect(row ? sumTokens(row.totals) : 0).toBeGreaterThan(0);
			}

			// Unseeded harnesses must remain empty in the isolated workspace
			for (const unseeded of ["codex", "claude", "cline", "aider"] as const) {
				const row = payload.rows.find((r) => r.harness === unseeded);
				expect(row).toBeDefined();
				expect(row?.available).toBe(false);
				expect(row?.totals.requests).toBe(0);
			}
		});

		test("GET /api/overview aggregates usage across all seeded newly added harnesses", async () => {
			const res = await fetch(`${harnessBaseUrl}/api/overview`);
			expect(res.status).toBe(200);
			const payload = (await res.json()) as OverviewPayload;

			expect(payload.totals.sessions).toBeGreaterThanOrEqual(14);
			expect(payload.totals.requests).toBeGreaterThanOrEqual(14);
			expect(sumTokens(payload.totals)).toBeGreaterThan(0);

			const harnessKeys = new Set(payload.harnesses.map((h) => h.key));
			for (const harnessId of TARGET_HARNESSES) {
				expect(harnessKeys.has(harnessId)).toBe(true);
			}
		});

		test("GET /api/sessions separates Kilo and Roo cleanly, skips imported Zed threads, and preserves subagents & Crush cost", async () => {
			const res = await fetch(`${harnessBaseUrl}/api/sessions`);
			expect(res.status).toBe(200);
			const payload = (await res.json()) as SessionsPayload;

			const byHarness = new Map<string, typeof payload.sessions>();
			for (const s of payload.sessions) {
				const list = byHarness.get(s.harness) ?? [];
				list.push(s);
				byHarness.set(s.harness, list);
			}

			const geminiIds = (byHarness.get("gemini") ?? []).map((s) => s.sessionId);
			expect(geminiIds).toContain("gem-chat-1");
			expect(geminiIds).toContain("gem-headless-1");

			const kimiIds = (byHarness.get("kimi") ?? []).map((s) => s.sessionId);
			expect(kimiIds).toContain("kimi-sess-1");
			expect(kimiIds).toContain("kimi-sess-1:sub-1");

			const zedSessions = byHarness.get("zed") ?? [];
			const zedIds = zedSessions.map((s) => s.sessionId);
			expect(zedIds).toContain("zed-thread-main");
			expect(zedIds).toContain("zed-thread-sub");
			expect(zedIds).not.toContain("zed-thread-imported");
			const zedSub = zedSessions.find((s) => s.sessionId === "zed-thread-sub");
			expect(zedSub?.isSubagent).toBe(true);
			expect(zedSub?.parentSessionId).toBe("zed-thread-main");

			const crushSessions = byHarness.get("crush") ?? [];
			const crushRoot = crushSessions.find(
				(s) => s.sessionId === "crush-root-1",
			);
			expect(crushRoot).toBeDefined();
			expect(crushRoot?.totals.costUsd).toBeCloseTo(0.0875, 5);

			const factorySessions = byHarness.get("factory") ?? [];
			const factoryChild = factorySessions.find(
				(s) => s.sessionId === "fac-child-2002",
			);
			expect(factoryChild?.isSubagent).toBe(true);
			expect(factoryChild?.parentSessionId).toBe("fac-parent-1001");

			const ampIds = (byHarness.get("amp") ?? []).map((s) => s.sessionId);
			expect(ampIds).toContain("T-amp-101");

			// Critical non-overlap check: Kilo vs Roo
			const kiloIds = (byHarness.get("kilo") ?? []).map((s) => s.sessionId);
			const rooIds = (byHarness.get("roo") ?? []).map((s) => s.sessionId);

			expect(kiloIds).toContain("kilo-sql-main");
			expect(kiloIds).toContain("kilo-sql-sub");
			expect(kiloIds).toContain("kilo-legacy-task-1");
			expect(kiloIds).not.toContain("task-roo-101");
			expect(kiloIds).not.toContain("task-roo-102");

			expect(rooIds).toContain("task-roo-101");
			expect(rooIds).toContain("task-roo-102");
			expect(rooIds).not.toContain("kilo-legacy-task-1");
			expect(rooIds).not.toContain("neighbor-kilo");
			expect(rooIds).not.toContain("kilo-sql-main");
			expect(rooIds).not.toContain("kilo-sql-sub");

			// Transcript retrieval via HTTP for newly indexed harness
			const txRes = await fetch(
				`${harnessBaseUrl}/api/sessions/zed/zed-thread-main`,
			);
			expect(txRes.status).toBe(200);
			const txPayload = (await txRes.json()) as SessionDetailPayload;
			expect(txPayload.summary.sessionId).toBe("zed-thread-main");
			expect(txPayload.items.length).toBeGreaterThan(0);
		});
	});

	describe("2. End-to-End Quota & Settings HTTP API", () => {
		test("persists and masks secrets across /api/quotas/config and /api/quotas, records history, and validates /api/settings", async () => {
			// Save manual key for zai
			const saveCfgRes = await fetch(`${quotaBaseUrl}/api/quotas/config`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					providerId: "zai",
					enabled: true,
					region: "global",
					apiKey: secretZaiKey,
				}),
			});
			expect(saveCfgRes.status).toBe(200);
			const saveCfgRaw = await saveCfgRes.text();
			expect(saveCfgRaw).not.toContain(secretZaiKey);
			const savedCfg = JSON.parse(saveCfgRaw) as QuotaProviderConfig;
			expect(savedCfg.providerId).toBe("zai");
			expect(savedCfg.enabled).toBe(true);
			expect(savedCfg.region).toBe("global");
			expect(savedCfg.hasManualKey).toBe(true);
			expect(savedCfg.maskedKey).toBe("zai-••••4321");

			// Confirm config persistence via GET /api/quotas/config
			const getCfgRes = await fetch(`${quotaBaseUrl}/api/quotas/config`);
			expect(getCfgRes.status).toBe(200);
			const getCfgRaw = await getCfgRes.text();
			expect(getCfgRaw).not.toContain(secretZaiKey);
			const getCfgJson = JSON.parse(getCfgRaw) as {
				configs: QuotaProviderConfig[];
			};
			const zaiCfg = getCfgJson.configs.find((c) => c.providerId === "zai");
			expect(zaiCfg?.hasManualKey).toBe(true);
			expect(zaiCfg?.maskedKey).toBe("zai-••••4321");

			// Trigger live refresh against mocked quotaFetchFn
			const refreshRes = await fetch(`${quotaBaseUrl}/api/quotas/refresh`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ providerIds: ["claude", "zai"] }),
			});
			expect(refreshRes.status).toBe(200);
			const refreshPayload = (await refreshRes.json()) as QuotaStatusPayload;

			const claudeSnap = refreshPayload.providers.find(
				(p) => p.providerId === "claude",
			);
			expect(claudeSnap?.fetchStatus).toBe("ok");
			expect(claudeSnap?.credentialStatus).toBe("valid");
			expect(claudeSnap?.windows).toHaveLength(2);
			expect(
				claudeSnap?.windows.find((w) => w.id === "five_hour")?.usedPercent,
			).toBe(35);

			const zaiSnap = refreshPayload.providers.find(
				(p) => p.providerId === "zai",
			);
			expect(zaiSnap?.fetchStatus).toBe("ok");
			expect(zaiSnap?.planName).toBe("Pro");
			expect(zaiSnap?.windows[0]?.usedPercent).toBe(40);

			// Confirm GET /api/quotas never leaks raw secret
			const quotasRes = await fetch(`${quotaBaseUrl}/api/quotas`);
			expect(quotasRes.status).toBe(200);
			const quotasRaw = await quotasRes.text();
			expect(quotasRaw).not.toContain(secretZaiKey);

			// Confirm GET /api/quotas/history returns persisted series
			const historyRes = await fetch(
				`${quotaBaseUrl}/api/quotas/history?providerId=claude`,
			);
			expect(historyRes.status).toBe(200);
			const historyPayload = (await historyRes.json()) as QuotaHistoryPayload;
			expect(historyPayload.series.length).toBeGreaterThanOrEqual(1);
			const fiveHourSeries = historyPayload.series.find(
				(s) => s.windowId === "five_hour",
			);
			expect(fiveHourSeries?.points[0]?.usedPercent).toBe(35);

			// Settings validation rejects out-of-range refresh intervals & unknown tray mode
			const invalidRangeRes = await fetch(`${quotaBaseUrl}/api/settings`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ quotaAutoRefreshMinutes: 5000 }),
			});
			expect(invalidRangeRes.status).toBe(400);

			const invalidModeRes = await fetch(`${quotaBaseUrl}/api/settings`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ trayDisplayMode: "invalid_mode" }),
			});
			expect(invalidModeRes.status).toBe(400);

			// Valid settings persist across GET /api/settings
			const validSettingsRes = await fetch(`${quotaBaseUrl}/api/settings`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					quotaAutoRefreshMinutes: 15,
					quotaHistoryRetentionDays: 60,
					closeToTray: true,
					showTrayWindowTitle: true,
					trayDisplayMode: "lowest_remaining",
					trayPrimaryProvider: "claude",
				}),
			});
			expect(validSettingsRes.status).toBe(200);

			const getSettingsRes = await fetch(`${quotaBaseUrl}/api/settings`);
			expect(getSettingsRes.status).toBe(200);
			const persistedSettings = (await getSettingsRes.json()) as AppSettings;
			expect(persistedSettings.quotaAutoRefreshMinutes).toBe(15);
			expect(persistedSettings.quotaHistoryRetentionDays).toBe(60);
			expect(persistedSettings.trayDisplayMode).toBe("lowest_remaining");
			expect(persistedSettings.trayPrimaryProvider).toBe("claude");

			// Clear manual key
			const clearRes = await fetch(`${quotaBaseUrl}/api/quotas/config`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ providerId: "zai", apiKey: null }),
			});
			expect(clearRes.status).toBe(200);
			const clearedCfg = (await clearRes.json()) as QuotaProviderConfig;
			expect(clearedCfg.hasManualKey).toBe(false);
			expect(clearedCfg.maskedKey).toBeNull();
		});
	});

	describe("3. Black-Box CLI Subprocess Execution", () => {
		const cliHome = path.join(suiteTmp, "cli-home");
		const cliClaudeDir = emptyDir("cli-claude");
		const cliXdgConfig = emptyDir("cli-xdg-config");
		const cliXdgData = emptyDir("cli-xdg-data");
		const cliXdgCache = emptyDir("cli-xdg-cache");
		const cliKiloDir = emptyDir("cli-kilo");
		const cliZedDir = emptyDir("cli-zed");
		const cliGeminiDir = emptyDir("cli-gemini");
		const cliKimiShareDir = emptyDir("cli-kimi-share");
		const cliKimiCodeDir = emptyDir("cli-kimi-code");
		const cliFactoryDir = emptyDir("cli-factory");
		const cliAmpDir = emptyDir("cli-amp");

		async function runIsolatedCli(args: string[]) {
			mkdirSync(cliHome, { recursive: true });
			const cleanEnv: Record<string, string> = {
				...isolatedEnv,
				HOME: cliHome,
				XDG_CONFIG_HOME: cliXdgConfig,
				XDG_DATA_HOME: cliXdgData,
				XDG_CACHE_HOME: cliXdgCache,
				CLAUDE_CONFIG_DIR: cliClaudeDir,
				KILO_DATA_DIR: cliKiloDir,
				ZED_DATA_DIR: cliZedDir,
				GEMINI_CLI_HOME: cliGeminiDir,
				KIMI_SHARE_DIR: cliKimiShareDir,
				KIMI_CODE_HOME: cliKimiCodeDir,
				FACTORY_HOME: cliFactoryDir,
				AMP_DATA_DIR: cliAmpDir,
				CODING_TOKENS_DB: cliDbPath,
				CODING_TOKENS_DB_PATH: cliDbPath,
			};
			const proc = Bun.spawn(["bun", "run", "src/cli.ts", ...args], {
				cwd: process.cwd(),
				env: cleanEnv,
				stdout: "pipe",
				stderr: "pipe",
			});
			const [exitCode, stdout, stderr] = await Promise.all([
				proc.exited,
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
			]);
			return { exitCode, stdout, stderr };
		}

		test("bun run src/cli.ts quotas --all --format json returns valid schema in isolated env", async () => {
			const res = await runIsolatedCli([
				"quotas",
				"--all",
				"--format",
				"json",
				"--db",
				cliDbPath,
				"--quiet",
			]);
			expect(res.exitCode).toBe(0);

			const parsed = JSON.parse(res.stdout) as QuotaStatusPayload;
			expect(Array.isArray(parsed.providers)).toBe(true);
			expect(Array.isArray(parsed.configs)).toBe(true);
			expect(typeof parsed.refreshing).toBe("boolean");

			const returnedIds = new Set(parsed.providers.map((p) => p.providerId));
			for (const id of QUOTA_PROVIDER_IDS) {
				expect(returnedIds.has(id)).toBe(true);
			}

			for (const snap of parsed.providers) {
				expect(typeof snap.displayName).toBe("string");
				expect(snap.displayName.length).toBeGreaterThan(0);
				expect(Array.isArray(snap.windows)).toBe(true);
				expect(typeof snap.stale).toBe("boolean");
				expect(
					snap.windows.every(
						(w) => w.usedPercent === null || w.usedPercent >= 0,
					),
				).toBe(true);
			}

			expect(res.stdout).not.toContain("·");
			expect(res.stdout).not.toContain(";");
			expect(res.stdout).not.toContain("；");
		});

		test("CLI quotas --help and table output contain zero middle dots or semicolons", async () => {
			const helpRes = await runIsolatedCli(["quotas", "--help"]);
			expect(helpRes.exitCode).toBe(0);
			expect(helpRes.stdout).toContain("Usage:");
			expect(helpRes.stdout).toContain("--all");
			expect(helpRes.stdout).not.toContain("·");
			expect(helpRes.stdout).not.toContain(";");
			expect(helpRes.stdout).not.toContain("；");

			const tableRes = await runIsolatedCli([
				"quotas",
				"--all",
				"--db",
				cliDbPath,
				"--no-color",
				"--quiet",
			]);
			expect(tableRes.exitCode).toBe(0);
			expect(tableRes.stdout).toContain("Provider");
			expect(tableRes.stdout).toContain("Status");
			expect(tableRes.stdout).not.toContain("·");
			expect(tableRes.stdout).not.toContain(";");
			expect(tableRes.stdout).not.toContain("；");
		});
	});
});
