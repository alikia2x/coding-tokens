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
	QuotaValueCycleSessionsPayload,
	QuotaValueCyclesPayload,
	StoreStreamEvent,
} from "@shared/types";
import { handleApi } from "../../server/api";
import { CODEXBAR_IMPORT_LOGIC_VERSION } from "../../server/data/codexbar";
import { openStoreDatabase } from "../../server/data/database";
import { insertQuotaSnapshots } from "../../server/data/quota-db";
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

	test("exposes /api/quotas/value/cycles, /api/quotas/value/cycles/sessions, and CLI quotas value --cycles", async () => {
		const { dbPath, platformPaths } = makeTempWorkspace();
		const nowMs = Date.now();
		const cycleStart = nowMs - 4 * 3_600_000;
		const resetsAt = cycleStart + 5 * 3_600_000;

		// Seed SQLite DB with usage_records, session_catalog, and two quota_snapshots
		const seed = openStoreDatabase(dbPath);
		seed
			.query(
				`INSERT INTO session_catalog (harness, session_id, title, cwd, started_at, is_subagent, is_review, has_transcript)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				"codex",
				"sess-cli-1",
				"Verify cycle API",
				"/repo/app",
				cycleStart,
				0,
				0,
				1,
			);
		seed
			.query(
				`INSERT INTO usage_records (harness, session_id, message_id, model, timestamp, input_tokens, output_tokens, cost_usd)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				"codex",
				"sess-cli-1",
				"msg-1",
				"GPT-6.1 Sol",
				cycleStart + 30 * 60_000,
				200_000,
				50_000,
				4.5,
			);
		const makeSnap = (fetchedAt: number, usedPercent: number) => ({
			providerId: "codex" as const,
			accountKey: "acct-1",
			displayName: "Codex",
			harnessId: "codex" as const,
			credentialStatus: "valid" as const,
			fetchStatus: "ok" as const,
			authSource: "credential_file" as const,
			planName: "plus",
			accountLabel: null,
			windows: [
				{
					id: "primary",
					label: "5-hour session",
					poolKey: "default",
					poolLabel: "Codex",
					isSubWindow: false,
					usedPercent,
					remainingPercent: 100 - usedPercent,
					windowMinutes: 300,
					resetsAt,
					resetDescription: null,
					usedAmount: null,
					limitAmount: null,
					unit: null,
					isPrimary: true,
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
		insertQuotaSnapshots(seed, [
			makeSnap(cycleStart + 5 * 60_000, 0),
			makeSnap(cycleStart + 2 * 3_600_000, 50),
		]);
		seed.close();

		store.configure({
			dbPath,
			quotaPlatformPaths: platformPaths,
			useIndexWorker: false,
			skipAutoPricingRefresh: true,
			skipAutoQuotaRefresh: true,
			skipLiveProbes: true,
		});

		const cyclesRes = await handleApi(
			apiRequest(
				"/api/quotas/value/cycles?provider=codex&pool=default&windowType=five_hour&model=GPT-6.1%20Sol&limit=10&offset=0",
			),
			new URL(
				"http://127.0.0.1:4190/api/quotas/value/cycles?provider=codex&pool=default&windowType=five_hour&model=GPT-6.1%20Sol&limit=10&offset=0",
			),
		);
		expect(cyclesRes.status).toBe(200);
		const cyclesBody = (await cyclesRes.json()) as QuotaValueCyclesPayload;
		expect(cyclesBody.total).toBe(1);
		const cycle = cyclesBody.cycles[0];
		expect(cycle?.poolKey).toBe("default");
		expect(cycle?.windowType).toBe("five_hour");
		expect(cycle?.impliedCapacityUsd).toBeCloseTo(9, 4);

		// Session lookup for that cycle
		const sessUrl = `/api/quotas/value/cycles/sessions?provider=codex&pool=default&startMs=${cycle?.cycleStartMs}&endMs=${cycle?.cycleEndMs}`;
		const sessRes = await handleApi(
			apiRequest(sessUrl),
			new URL(`http://127.0.0.1:4190${sessUrl}`),
		);
		expect(sessRes.status).toBe(200);
		const sessBody = (await sessRes.json()) as QuotaValueCycleSessionsPayload;
		expect(sessBody.sessions).toHaveLength(1);
		expect(sessBody.sessions[0]?.title).toBe("Verify cycle API");
		expect(sessBody.sessions[0]?.harness).toBe("codex");
		expect(sessBody.sessions[0]?.sessionId).toBe("sess-cli-1");

		// Validation checks
		const badCycles = await handleApi(
			apiRequest("/api/quotas/value/cycles?limit=0"),
			new URL("http://127.0.0.1:4190/api/quotas/value/cycles?limit=0"),
		);
		expect(badCycles.status).toBe(400);
		const badSess = await handleApi(
			apiRequest(
				"/api/quotas/value/cycles/sessions?provider=codex&startMs=200&endMs=100",
			),
			new URL(
				"http://127.0.0.1:4190/api/quotas/value/cycles/sessions?provider=codex&startMs=200&endMs=100",
			),
		);
		expect(badSess.status).toBe(400);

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

		const cliValueTable = await runCli([
			"value",
			"--db",
			dbPath,
			"--provider",
			"codex",
			"--no-color",
			"--quiet",
		]);
		expect(cliValueTable).toContain("GPT-6.1 Sol");
		expect(cliValueTable).not.toContain("·");
		expect(cliValueTable).not.toContain(";");
		expect(cliValueTable).not.toContain("；");

		const cliCyclesJson = await runCli([
			"value",
			"--cycles",
			"--db",
			dbPath,
			"--provider",
			"codex",
			"--pool",
			"default",
			"--window",
			"five_hour",
			"--model",
			"GPT-6.1 Sol",
			"--limit",
			"5",
			"--format",
			"json",
			"--quiet",
		]);
		const parsedCycles = JSON.parse(cliCyclesJson) as QuotaValueCyclesPayload;
		expect(parsedCycles.total).toBe(1);
		expect(parsedCycles.cycles[0]?.dominantModel).toBe("GPT-6.1 Sol");

		const cliCyclesTable = await runCli([
			"value",
			"--cycles",
			"--db",
			dbPath,
			"--no-color",
			"--quiet",
		]);
		expect(cliCyclesTable).toContain("GPT-6.1 Sol");
		expect(cliCyclesTable).not.toContain("·");
		expect(cliCyclesTable).not.toContain(";");
		expect(cliCyclesTable).not.toContain("；");
	});

	test("validates periodDays/historyDays, empty provider params, accountKey cycles filter, and repeated --provider CLI flags", async () => {
		const { dbPath, platformPaths } = makeTempWorkspace();
		const nowMs = Date.now();
		const cycleStart = nowMs - 4 * 3_600_000;
		const resetsAt = cycleStart + 5 * 3_600_000;

		const seed = openStoreDatabase(dbPath);
		const insertUsage = seed.prepare(
			`INSERT INTO usage_records (harness, session_id, message_id, model, timestamp, input_tokens, output_tokens, cost_usd)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		insertUsage.run(
			"codex",
			"sess-a1",
			"m1",
			"GPT-6.1 Sol",
			cycleStart + 30 * 60_000,
			200_000,
			50_000,
			4,
		);
		insertUsage.run(
			"antigravity",
			"sess-ag",
			"m2",
			"Gemini 4 Hydrogen",
			cycleStart + 45 * 60_000,
			200_000,
			50_000,
			8,
		);

		const makeSnap = (
			providerId: "codex" | "antigravity",
			harnessId: "codex" | "antigravity",
			accountKey: string,
			windowId: string,
			fetchedAt: number,
			usedPercent: number,
		) => ({
			providerId,
			accountKey,
			displayName: providerId,
			harnessId,
			credentialStatus: "valid" as const,
			fetchStatus: "ok" as const,
			authSource: "credential_file" as const,
			planName: null,
			accountLabel: null,
			windows: [
				{
					id: windowId,
					label: windowId,
					usedPercent,
					remainingPercent: 100 - usedPercent,
					windowMinutes: 300,
					resetsAt,
					resetDescription: null,
					usedAmount: null,
					limitAmount: null,
					unit: null,
					isPrimary: true,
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

		insertQuotaSnapshots(seed, [
			makeSnap("codex", "codex", "acct-1", "primary", cycleStart + 60_000, 0),
			makeSnap(
				"codex",
				"codex",
				"acct-1",
				"primary",
				cycleStart + 2 * 3_600_000,
				40,
			),
			makeSnap("codex", "codex", "acct-2", "primary", cycleStart + 60_000, 0),
			makeSnap(
				"codex",
				"codex",
				"acct-2",
				"primary",
				cycleStart + 2 * 3_600_000,
				20,
			),
			makeSnap(
				"antigravity",
				"antigravity",
				"ag-acct",
				"antigravity-quota-summary-gemini-5h",
				cycleStart + 60_000,
				0,
			),
			makeSnap(
				"antigravity",
				"antigravity",
				"ag-acct",
				"antigravity-quota-summary-gemini-5h",
				cycleStart + 2 * 3_600_000,
				25,
			),
		]);
		seed.close();

		store.configure({
			dbPath,
			quotaPlatformPaths: platformPaths,
			useIndexWorker: false,
			skipAutoPricingRefresh: true,
			skipAutoQuotaRefresh: true,
			skipLiveProbes: true,
		});

		// Invalid periodDays / historyDays -> 400
		for (const badPath of [
			"/api/quotas/value?periodDays=0",
			"/api/quotas/value?periodDays=-5",
			"/api/quotas/value?periodDays=1.5",
			"/api/quotas/value?historyDays=0",
			"/api/quotas/value?historyDays=3.2",
			"/api/quotas/value/cycles?historyDays=0",
			"/api/quotas/value/cycles?historyDays=-1",
			"/api/quotas/value/cycles?historyDays=2.5",
		]) {
			const res = await handleApi(
				apiRequest(badPath),
				new URL(`http://127.0.0.1:4190${badPath}`),
			);
			expect(res.status).toBe(400);
		}

		// Empty ?provider= behaves as unset (200) and ?provider=&providerId=codex falls back to providerId
		const emptyProviderValue = await handleApi(
			apiRequest("/api/quotas/value?provider="),
			new URL("http://127.0.0.1:4190/api/quotas/value?provider="),
		);
		expect(emptyProviderValue.status).toBe(200);

		const emptyProviderCycles = await handleApi(
			apiRequest("/api/quotas/value/cycles?provider=&providerId=codex"),
			new URL(
				"http://127.0.0.1:4190/api/quotas/value/cycles?provider=&providerId=codex",
			),
		);
		expect(emptyProviderCycles.status).toBe(200);
		const emptyCyclesJson =
			(await emptyProviderCycles.json()) as QuotaValueCyclesPayload;
		expect(emptyCyclesJson.cycles.every((c) => c.providerId === "codex")).toBe(
			true,
		);

		// accountKey filter on /api/quotas/value/cycles
		const acctCyclesRes = await handleApi(
			apiRequest("/api/quotas/value/cycles?provider=codex&accountKey=acct-2"),
			new URL(
				"http://127.0.0.1:4190/api/quotas/value/cycles?provider=codex&accountKey=acct-2",
			),
		);
		expect(acctCyclesRes.status).toBe(200);
		const acctCyclesBody =
			(await acctCyclesRes.json()) as QuotaValueCyclesPayload;
		expect(acctCyclesBody.total).toBe(1);
		expect(acctCyclesBody.cycles[0]?.accountKey).toBe("acct-2");

		store.close();

		// Repeated --provider flags on CLI `quotas value --cycles`
		const captured: string[] = [];
		const origLog = console.log;
		console.log = (...args: unknown[]) => {
			captured.push(args.map((a) => String(a)).join(" "));
		};
		try {
			await runQuotasCommand([
				"value",
				"--cycles",
				"--db",
				dbPath,
				"--provider",
				"codex",
				"--provider",
				"antigravity",
				"--format",
				"json",
				"--quiet",
			]);
		} finally {
			console.log = origLog;
		}
		const cliMulti = JSON.parse(captured.join("\n")) as QuotaValueCyclesPayload;
		expect(cliMulti.total).toBe(3);
		expect(cliMulti.cycles.some((c) => c.providerId === "codex")).toBe(true);
		expect(cliMulti.cycles.some((c) => c.providerId === "antigravity")).toBe(
			true,
		);
	});
});
