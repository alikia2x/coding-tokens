import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	CodexBarClearResult,
	CodexBarImportStatus,
	QuotaHistoryPayload,
	QuotaProviderConfig,
	QuotaStatusPayload,
	StoreStreamEvent,
} from "@shared/types";
import { handleApi } from "../../server/api";
import { CODEXBAR_IMPORT_LOGIC_VERSION } from "../../server/data/codexbar";
import { store } from "../../server/data/store";
import { runQuotasCommand } from "../../src/cli/commands/quotas";
import { DefaultPlatformPathService } from "../../src/platform/paths";
import type { FetchFn } from "../../src/quotas/types";

const tempDirs: string[] = [];

function makeTempWorkspace() {
	const root = mkdtempSync(join(tmpdir(), "ct-quotas-api-"));
	tempDirs.push(root);
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	const dbPath = join(root, "quotas-test.db");
	const platformPaths = new DefaultPlatformPathService({
		platform: () => "darwin",
		homedir: () => home,
		get: (k: string) => (k === "HOME" ? home : undefined),
	});
	return { root, home, dbPath, platformPaths };
}

function apiRequest(path: string, init?: RequestInit): Request {
	return new Request(`http://127.0.0.1:4190${path}`, init);
}

beforeEach(() => {
	store.close();
});

afterEach(() => {
	store.close();
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("Quotas Server API & CLI Integration", () => {
	test("only an explicit import writes local quota history", async () => {
		const { home, dbPath, platformPaths } = makeTempWorkspace();
		store.configure({
			dbPath,
			quotaPlatformPaths: platformPaths,
			useIndexWorker: false,
			skipAutoPricingRefresh: true,
			skipAutoQuotaRefresh: true,
			skipLiveProbes: true,
		});
		const dir = join(
			home,
			"Library",
			"Application Support",
			"com.steipete.codexbar",
			"history",
		);
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "codex.json"),
			JSON.stringify({
				unscoped: [
					{
						name: "weekly",
						entries: [{ capturedAt: "2026-07-18T09:00:00Z", usedPercent: 12 }],
					},
				],
			}),
		);
		async function request(confirm: boolean) {
			const req = apiRequest("/api/quotas/import-codexbar", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ confirm }),
			});
			return handleApi(req, new URL(req.url));
		}
		expect((await request(false)).status).toBe(400);
		expect(await (await request(true)).json()).toMatchObject({ inserted: 1 });
		expect(await (await request(true)).json()).toMatchObject({ inserted: 0 });
		const req = apiRequest(
			"/api/quotas/history?providerId=codex&from=0&until=1800000000000",
		);
		const result: QuotaHistoryPayload = await (
			await handleApi(req, new URL(req.url))
		).json();
		expect(result.series[0]?.points[0]?.usedPercent).toBe(12);
	});

	test("exposes CodexBar status/clear HTTP endpoints with SSE events, 422 corrupt handling, and CLI --status / --clear", async () => {
		const { home, dbPath, platformPaths } = makeTempWorkspace();
		store.configure({
			dbPath,
			quotaPlatformPaths: platformPaths,
			useIndexWorker: false,
			skipAutoPricingRefresh: true,
			skipAutoQuotaRefresh: true,
			skipLiveProbes: true,
		});

		const events: StoreStreamEvent[] = [];
		const unsubscribe = store.subscribeEvents((ev) => events.push(ev));

		try {
			// 1. Initial GET status is empty
			const emptyStatusRes = await handleApi(
				apiRequest("/api/quotas/import-codexbar"),
				new URL("http://127.0.0.1:4190/api/quotas/import-codexbar"),
			);
			expect(emptyStatusRes.status).toBe(200);
			expect((await emptyStatusRes.json()) as CodexBarImportStatus).toEqual({
				totalPoints: 0,
				providerCount: 0,
				providers: [],
				earliestAt: null,
				latestAt: null,
				importedAt: null,
				logicVersion: CODEXBAR_IMPORT_LOGIC_VERSION,
			});

			// 2. Missing CodexBar history -> 404
			const missingRes = await handleApi(
				apiRequest("/api/quotas/import-codexbar", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ confirm: true }),
				}),
				new URL("http://127.0.0.1:4190/api/quotas/import-codexbar"),
			);
			expect(missingRes.status).toBe(404);

			// 3. Corrupt CodexBar file -> 422 (distinct from 404)
			const dir = join(
				home,
				"Library",
				"Application Support",
				"com.steipete.codexbar",
				"history",
			);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "codex.json"), "{ bad json");
			const corruptRes = await handleApi(
				apiRequest("/api/quotas/import-codexbar", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ confirm: true }),
				}),
				new URL("http://127.0.0.1:4190/api/quotas/import-codexbar"),
			);
			expect(corruptRes.status).toBe(422);

			// 4. Valid import -> 200 + quota:updated SSE + populated GET status
			const t0 = Date.parse("2026-07-18T09:00:00Z");
			writeFileSync(
				join(dir, "codex.json"),
				JSON.stringify({
					unscoped: [
						{
							name: "weekly",
							entries: [
								{ capturedAt: new Date(t0).toISOString(), usedPercent: 18 },
							],
						},
					],
				}),
			);
			const okRes = await handleApi(
				apiRequest("/api/quotas/import-codexbar", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ confirm: true }),
				}),
				new URL("http://127.0.0.1:4190/api/quotas/import-codexbar"),
			);
			expect(okRes.status).toBe(200);
			expect(await okRes.json()).toEqual({
				inserted: 1,
				duplicates: 0,
				skipped: 0,
			});
			expect(events.filter((e) => e.event === "quota:updated")).toHaveLength(1);

			const filledStatusRes = await handleApi(
				apiRequest("/api/quotas/import-codexbar"),
				new URL("http://127.0.0.1:4190/api/quotas/import-codexbar"),
			);
			const filledStatus =
				(await filledStatusRes.json()) as CodexBarImportStatus;
			expect(filledStatus.totalPoints).toBe(1);
			expect(filledStatus.providers).toEqual(["codex"]);
			expect(filledStatus.earliestAt).toBe(t0);
			expect(filledStatus.latestAt).toBe(t0);
			expect(typeof filledStatus.importedAt).toBe("number");

			// 5. CLI --status & --clear (and clean table formatting without middle dots or semicolons)
			unsubscribe();
			store.close();

			const runCli = async (cliArgs: string[]) => {
				const captured: string[] = [];
				const origLog = console.log;
				console.log = (...args: unknown[]) => {
					captured.push(args.map((a) => String(a)).join(" "));
				};
				try {
					await runQuotasCommand(cliArgs);
				} finally {
					console.log = origLog;
				}
				return captured.join("\n");
			};

			const cliStatusJson = await runCli([
				"import-codexbar",
				"--status",
				"--db",
				dbPath,
				"--format",
				"json",
				"--quiet",
			]);
			expect(
				(JSON.parse(cliStatusJson) as CodexBarImportStatus).totalPoints,
			).toBe(1);

			const cliStatusTable = await runCli([
				"import-codexbar",
				"--status",
				"--db",
				dbPath,
				"--no-color",
			]);
			expect(cliStatusTable).not.toContain("·");
			expect(cliStatusTable).not.toContain(";");
			expect(cliStatusTable).not.toContain("；");

			const cliClearJson = await runCli([
				"import-codexbar",
				"--clear",
				"--db",
				dbPath,
				"--format",
				"json",
				"--quiet",
			]);
			expect(JSON.parse(cliClearJson) as CodexBarClearResult).toEqual({
				deletedPoints: 1,
				clearedProviders: 1,
			});

			// 6. Re-open store, import again, and verify DELETE /api/quotas/import-codexbar emits SSE and clears
			store.configure({
				dbPath,
				quotaPlatformPaths: platformPaths,
				useIndexWorker: false,
				skipAutoPricingRefresh: true,
				skipAutoQuotaRefresh: true,
				skipLiveProbes: true,
			});
			const events2: StoreStreamEvent[] = [];
			const unsub2 = store.subscribeEvents((ev) => events2.push(ev));
			store.importCodexBarHistory();
			const delRes = await handleApi(
				apiRequest("/api/quotas/import-codexbar", { method: "DELETE" }),
				new URL("http://127.0.0.1:4190/api/quotas/import-codexbar"),
			);
			expect(delRes.status).toBe(200);
			expect((await delRes.json()) as CodexBarClearResult).toEqual({
				deletedPoints: 1,
				clearedProviders: 1,
			});
			expect(events2.filter((e) => e.event === "quota:updated")).toHaveLength(
				2,
			);
			unsub2();
		} finally {
			unsubscribe();
		}
	});
	test("masks manual keys across config/status endpoints, retains stale windows on 429, clears on 401, and cleans up on store.close()", async () => {
		const { home, dbPath, platformPaths } = makeTempWorkspace();
		mkdirSync(join(home, ".claude"), { recursive: true });
		writeFileSync(
			join(home, ".claude", ".credentials.json"),
			JSON.stringify({
				claudeAiOauth: {
					accessToken: "sk-ant-oat-test",
					expiresAt: Date.now() + 3600_000,
					subscriptionType: "max",
				},
			}),
		);

		let mode: "ok" | "rate_limited" | "expired" = "ok";
		const secretZaiKey = "zai-super-secret-token-9876";

		const fetchFn: FetchFn = async (url) => {
			const u = String(url);
			if (u.includes("api.anthropic.com")) {
				if (mode === "rate_limited") {
					return new Response("Too Many Requests", {
						status: 429,
						headers: { "Retry-After": "120" },
					});
				}
				if (mode === "expired") {
					return new Response("Unauthorized", { status: 401 });
				}
				return new Response(
					JSON.stringify({
						five_hour: {
							utilization: 42,
							resets_at: new Date(Date.now() + 3600_000).toISOString(),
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

		store.configure({
			dbPath,
			useIndexWorker: false,
			skipAutoPricingRefresh: true,
			skipAutoQuotaRefresh: true,
			skipLiveProbes: true,
			quotaFetchFn: fetchFn,
			quotaPlatformPaths: platformPaths,
		});

		const events: StoreStreamEvent[] = [];
		const unsubscribe = store.subscribeEvents((ev) => events.push(ev));

		// 1. Save manual key for zai and verify secret masking
		const cfgRes = await handleApi(
			apiRequest("/api/quotas/config", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					providerId: "zai",
					enabled: true,
					region: "global",
					apiKey: secretZaiKey,
				}),
			}),
			new URL("http://127.0.0.1:4190/api/quotas/config"),
		);
		expect(cfgRes.status).toBe(200);
		const cfgText = await cfgRes.text();
		expect(cfgText).not.toContain(secretZaiKey);
		const cfgBody = JSON.parse(cfgText) as QuotaProviderConfig;
		expect(cfgBody.hasManualKey).toBe(true);
		expect(cfgBody.maskedKey).toBe("zai-••••9876");

		// 2. Refresh claude + zai -> ok + history persisted + quota:updated emitted
		const refreshRes = await handleApi(
			apiRequest("/api/quotas/refresh", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ providerIds: ["claude", "zai"] }),
			}),
			new URL("http://127.0.0.1:4190/api/quotas/refresh"),
		);
		expect(refreshRes.status).toBe(200);
		const refreshPayload = (await refreshRes.json()) as QuotaStatusPayload;
		const claudeOk = refreshPayload.providers.find(
			(p) => p.providerId === "claude",
		);
		expect(claudeOk?.fetchStatus).toBe("ok");
		expect(claudeOk?.windows[0]?.usedPercent).toBe(42);
		expect(events.some((e) => e.event === "quota:updated")).toBe(true);

		// 3. GET /api/quotas never leaks raw keys
		const statusRes = await handleApi(
			apiRequest("/api/quotas"),
			new URL("http://127.0.0.1:4190/api/quotas"),
		);
		const statusText = await statusRes.text();
		expect(statusText).not.toContain(secretZaiKey);

		// 4. GET /api/quotas/history returns claude series
		const historyRes = await handleApi(
			apiRequest("/api/quotas/history?providerId=claude"),
			new URL("http://127.0.0.1:4190/api/quotas/history?providerId=claude"),
		);
		expect(historyRes.status).toBe(200);
		const history = (await historyRes.json()) as QuotaHistoryPayload;
		expect(history.series.length).toBeGreaterThanOrEqual(1);
		expect(history.series[0]?.points[0]?.usedPercent).toBe(42);

		// 5. Transient 429 retains prior valid windows marked stale: true
		mode = "rate_limited";
		const staleRes = await handleApi(
			apiRequest("/api/quotas/refresh", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ providerIds: ["claude"] }),
			}),
			new URL("http://127.0.0.1:4190/api/quotas/refresh"),
		);
		const stalePayload = (await staleRes.json()) as QuotaStatusPayload;
		const claudeStale = stalePayload.providers.find(
			(p) => p.providerId === "claude",
		);
		expect(claudeStale?.fetchStatus).toBe("rate_limited");
		expect(claudeStale?.stale).toBe(true);
		expect(claudeStale?.windows[0]?.usedPercent).toBe(42);

		// 6. Auth 401 expired clears windows cleanly
		mode = "expired";
		const expRes = await handleApi(
			apiRequest("/api/quotas/refresh", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ providerIds: ["claude"] }),
			}),
			new URL("http://127.0.0.1:4190/api/quotas/refresh"),
		);
		const expPayload = (await expRes.json()) as QuotaStatusPayload;
		const claudeExpired = expPayload.providers.find(
			(p) => p.providerId === "claude",
		);
		expect(claudeExpired?.credentialStatus).toBe("expired");
		expect(claudeExpired?.windows).toHaveLength(0);

		// 7. Clear manual key with apiKey: null
		const clearRes = await handleApi(
			apiRequest("/api/quotas/config", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ providerId: "zai", apiKey: null }),
			}),
			new URL("http://127.0.0.1:4190/api/quotas/config"),
		);
		const clearedCfg = (await clearRes.json()) as QuotaProviderConfig;
		expect(clearedCfg.hasManualKey).toBe(false);
		expect(clearedCfg.maskedKey).toBeNull();

		// 8. Settings validation for quota & tray preferences + settings:updated SSE event
		const badSettingsRes = await handleApi(
			apiRequest("/api/settings", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ quotaAutoRefreshMinutes: 5000 }),
			}),
			new URL("http://127.0.0.1:4190/api/settings"),
		);
		expect(badSettingsRes.status).toBe(400);

		const okSettingsRes = await handleApi(
			apiRequest("/api/settings", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					quotaAutoRefreshMinutes: 10,
					quotaHistoryRetentionDays: 30,
					closeToTray: true,
					showTrayWindowTitle: false,
					trayDisplayMode: "primary_provider",
					trayPrimaryProvider: "claude",
				}),
			}),
			new URL("http://127.0.0.1:4190/api/settings"),
		);
		expect(okSettingsRes.status).toBe(200);
		expect(events.some((e) => e.event === "settings:updated")).toBe(true);

		unsubscribe();
		store.close();
	});

	test("CLI quotas command outputs clean JSON and table without middle dots or semicolons", async () => {
		const { dbPath } = makeTempWorkspace();
		const captured: string[] = [];
		const origLog = console.log;
		console.log = (...args: unknown[]) => {
			captured.push(args.map((a) => String(a)).join(" "));
		};
		try {
			await runQuotasCommand([
				"--db",
				dbPath,
				"--provider",
				"qwencloud",
				"--all",
				"--format",
				"json",
				"--quiet",
			]);
		} finally {
			console.log = origLog;
		}
		const output = captured.join("\n");
		const parsed = JSON.parse(output) as QuotaStatusPayload;
		expect(parsed.providers[0]?.providerId).toBe("qwencloud");
		expect(output).not.toContain("·");
		expect(output).not.toContain(";");
		expect(output).not.toContain("；");
	});
});
