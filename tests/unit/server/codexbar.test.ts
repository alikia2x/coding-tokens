import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { QuotaProviderSnapshot, QuotaWindow } from "@shared/types";
import {
	CODEXBAR_IMPORT_LOGIC_VERSION,
	CODEXBAR_IMPORT_LOGIC_VERSION_KEY,
	CodexBarImportError,
	CodexBarNotFoundError,
	clearCodexBarHistory,
	decontaminateCodexBarHistory,
	getCodexBarImportStatus,
	importCodexBar,
} from "../../../server/data/codexbar";
import {
	openStoreDatabase,
	readSetting,
	writeSetting,
} from "../../../server/data/database";
import {
	insertQuotaSnapshots,
	readQuotaHistory,
} from "../../../server/data/quota-db";
import { computeQuotaValuePayload } from "../../../server/data/quota-value";
import { openSqliteDatabase } from "../../../src/platform/sqlite-driver";

function makeWindow(overrides: Partial<QuotaWindow> = {}): QuotaWindow {
	return {
		id: "five_hour",
		label: "5-hour session",
		usedPercent: 25,
		remainingPercent: 75,
		windowMinutes: 300,
		resetsAt: 1_750_018_000_000,
		resetDescription: null,
		usedAmount: null,
		limitAmount: null,
		unit: null,
		isPrimary: true,
		paceExpectedPercent: null,
		...overrides,
	};
}

function makeSnapshot(
	overrides: Partial<QuotaProviderSnapshot> = {},
): QuotaProviderSnapshot {
	return {
		providerId: "antigravity",
		accountKey: "default",
		displayName: "Antigravity",
		harnessId: "antigravity",
		credentialStatus: "valid",
		fetchStatus: "ok",
		authSource: "cli_probe",
		planName: null,
		accountLabel: null,
		windows: [],
		extraUsage: null,
		resetCreditsCount: null,
		errorCode: null,
		errorMessage: null,
		fetchedAt: 1_765_700_000_000,
		lastValidAt: 1_765_700_000_000,
		stale: false,
		...overrides,
	};
}

function sha256(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

describe("CodexBar history import, merging, and DB decontamination", () => {
	const tmpRoot = path.join(
		os.tmpdir(),
		`ct-codexbar-test-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
	);

	function makeDir(name: string): string {
		const dir = path.join(tmpRoot, name);
		mkdirSync(dir, { recursive: true });
		return dir;
	}

	afterAll(() => {
		try {
			rmSync(tmpRoot, { recursive: true, force: true });
		} catch {}
	});

	test("Antigravity imports only preferredAccountKey, suppresses stale cadence-less observations, and merges cleanly with native quota-summary windows", () => {
		const db = openStoreDatabase(path.join(makeDir("ag-db"), "store.sqlite"));
		const root = makeDir("ag-root");
		const historyDir = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(historyDir, { recursive: true });

		const tOld = Date.parse("2026-11-02T07:00:00Z");
		const tObs = Date.parse("2026-11-15T11:30:00Z");
		const tRecent = Date.parse("2026-12-14T16:00:00Z");
		const tNative = Date.parse("2026-12-14T17:00:00Z");

		const oldAccount =
			"7bca0a3720bc510c1e0f5031fb277739ceb2d8173e2835e46503a3caaf182b6e";
		const preferredAccount =
			"f3854619d2a97eddd74c65a4923ca0b53a0fe13e3db84abedc4dbb1f535c1d24";

		writeFileSync(
			path.join(historyDir, "antigravity.json"),
			JSON.stringify({
				version: 1,
				preferredAccountKey: preferredAccount,
				unscoped: [],
				accounts: {
					[oldAccount]: [
						{
							name: "antigravityClaudeGPT",
							windowMinutes: 0,
							entries: [
								{
									capturedAt: new Date(tOld).toISOString(),
									usedPercent: 21,
								},
							],
						},
						{
							name: "antigravityGemini",
							windowMinutes: 0,
							entries: [
								{
									capturedAt: new Date(tOld).toISOString(),
									usedPercent: 91,
								},
							],
						},
						{
							name: "session",
							windowMinutes: 300,
							entries: [
								{
									capturedAt: new Date(tOld).toISOString(),
									usedPercent: 10,
								},
							],
						},
						{
							name: "weekly",
							windowMinutes: 10080,
							entries: [
								{
									capturedAt: new Date(tOld).toISOString(),
									usedPercent: 93,
								},
							],
						},
					],
					[preferredAccount]: [
						{
							name: "antigravityClaudeGPT",
							windowMinutes: 0,
							entries: [
								{
									capturedAt: new Date(tObs).toISOString(),
									usedPercent: 0,
								},
							],
						},
						{
							name: "antigravityGemini",
							windowMinutes: 0,
							entries: [
								{
									capturedAt: new Date(tObs).toISOString(),
									usedPercent: 72,
								},
							],
						},
						{
							name: "session",
							windowMinutes: 300,
							entries: [
								{
									capturedAt: new Date(tOld).toISOString(),
									usedPercent: 9.6,
									resetsAt: new Date(tOld + 2 * 3600_000).toISOString(),
								},
								{
									capturedAt: new Date(tRecent).toISOString(),
									usedPercent: 11.6,
									resetsAt: new Date(tRecent + 2 * 3600_000).toISOString(),
								},
							],
						},
						{
							name: "weekly",
							windowMinutes: 10080,
							entries: [
								{
									capturedAt: new Date(tOld).toISOString(),
									usedPercent: 93.3,
									resetsAt: new Date(tOld + 6 * 3600_000).toISOString(),
								},
								{
									capturedAt: new Date(tRecent).toISOString(),
									usedPercent: 38.7,
									resetsAt: new Date(tRecent + 4 * 86_400_000).toISOString(),
								},
							],
						},
					],
				},
			}),
		);

		try {
			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "antigravity",
					accountKey: "default",
					fetchedAt: tNative,
					windows: [
						makeWindow({
							id: "antigravity-quota-summary-gemini-5h",
							label: "Gemini 5-hour",
							usedPercent: 12.8,
							windowMinutes: 300,
							resetsAt: tRecent + 2 * 3600_000,
						}),
						makeWindow({
							id: "antigravity-quota-summary-gemini-weekly",
							label: "Gemini weekly",
							usedPercent: 39.5,
							windowMinutes: 10080,
							resetsAt: tRecent + 4 * 86_400_000,
							isPrimary: false,
						}),
						makeWindow({
							id: "antigravity-quota-summary-3p-5h",
							label: "Claude/GPT 5-hour",
							usedPercent: 0,
							windowMinutes: 300,
							resetsAt: null,
							isPrimary: false,
						}),
						makeWindow({
							id: "antigravity-quota-summary-3p-weekly",
							label: "Claude/GPT weekly",
							usedPercent: 0,
							windowMinutes: 10080,
							resetsAt: null,
							isPrimary: false,
						}),
					],
				}),
			]);

			const res = importCodexBar(db, root);
			expect(res).toEqual({ inserted: 4, duplicates: 0, skipped: 0 });

			const unfiltered = readQuotaHistory(db, {
				providerId: "antigravity",
				includeImports: true,
				from: 0,
				until: tNative + 1000,
			});
			expect(unfiltered.map((s) => s.windowId).sort()).toEqual([
				"antigravity-quota-summary-3p-5h",
				"antigravity-quota-summary-3p-weekly",
				"antigravity-quota-summary-gemini-5h",
				"antigravity-quota-summary-gemini-weekly",
			]);
			expect(unfiltered.map((s) => s.windowLabel).sort()).toEqual([
				"Claude/GPT 5-hour",
				"Claude/GPT weekly",
				"Gemini 5-hour",
				"Gemini weekly",
			]);

			const gemini5h = unfiltered.find(
				(s) => s.windowId === "antigravity-quota-summary-gemini-5h",
			);
			expect(gemini5h?.points.map((p) => p.usedPercent)).toEqual([
				9.6, 11.6, 12.8,
			]);
			expect(gemini5h?.points.map((p) => p.capturedAt)).toEqual([
				tOld,
				tRecent,
				tNative,
			]);

			// accountKey="default" queries (used by quota-value analytics) also receive linked CodexBar points.
			const byDefaultAccount = readQuotaHistory(db, {
				providerId: "antigravity",
				accountKey: "default",
				includeImports: true,
				from: 0,
				until: tNative + 1000,
			});
			expect(
				byDefaultAccount.find(
					(s) => s.windowId === "antigravity-quota-summary-gemini-5h",
				)?.points,
			).toHaveLength(3);
		} finally {
			db.close();
		}
	});

	test("Antigravity preserves cadence-less observation series only when no structured data exists, then suppresses them once structured snapshots arrive", () => {
		const db = openStoreDatabase(
			path.join(makeDir("ag-obs-db"), "store.sqlite"),
		);
		const root = makeDir("ag-obs-root");
		const historyDir = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(historyDir, { recursive: true });
		const t0 = Date.parse("2026-11-05T10:00:00Z");
		const tNative = Date.parse("2026-12-14T10:00:00Z");

		writeFileSync(
			path.join(historyDir, "antigravity.json"),
			JSON.stringify({
				version: 1,
				unscoped: [
					{
						name: "antigravityGemini",
						windowMinutes: 0,
						entries: [
							{ capturedAt: new Date(t0).toISOString(), usedPercent: 14 },
						],
					},
					{
						name: "antigravityClaudeGPT",
						windowMinutes: 0,
						entries: [
							{ capturedAt: new Date(t0).toISOString(), usedPercent: 3 },
						],
					},
				],
			}),
		);

		try {
			expect(importCodexBar(db, root)).toEqual({
				inserted: 2,
				duplicates: 0,
				skipped: 0,
			});
			const beforeNative = readQuotaHistory(db, {
				providerId: "antigravity",
				includeImports: true,
				from: 0,
				until: tNative,
			});
			expect(beforeNative.map((s) => s.windowLabel).sort()).toEqual([
				"Claude/GPT",
				"Gemini",
			]);

			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "antigravity",
					accountKey: "default",
					fetchedAt: tNative,
					windows: [
						makeWindow({
							id: "antigravity-quota-summary-gemini-5h",
							label: "Gemini 5-hour",
							usedPercent: 10,
							windowMinutes: 300,
						}),
					],
				}),
			]);

			const afterNative = readQuotaHistory(db, {
				providerId: "antigravity",
				includeImports: true,
				from: 0,
				until: tNative + 1000,
			});
			expect(afterNative.map((s) => s.windowId)).toEqual([
				"antigravity-quota-summary-gemini-5h",
			]);
		} finally {
			db.close();
		}
	});

	test("Command Code, OpenCode Go, and Claude map CodexBar series to native window IDs and merge without duplicates", () => {
		const db = openStoreDatabase(
			path.join(makeDir("multi-db"), "store.sqlite"),
		);
		const root = makeDir("multi-root");
		const historyDir = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(historyDir, { recursive: true });
		const tCb = Date.parse("2026-12-10T10:00:00Z");
		const tNative = Date.parse("2026-12-14T10:00:00Z");

		writeFileSync(
			path.join(historyDir, "commandcode.json"),
			JSON.stringify({
				unscoped: [
					{
						name: "session",
						entries: [
							{ capturedAt: new Date(tCb).toISOString(), usedPercent: 15 },
						],
					},
					{
						name: "weekly",
						entries: [
							{ capturedAt: new Date(tCb).toISOString(), usedPercent: 32 },
						],
					},
				],
			}),
		);
		writeFileSync(
			path.join(historyDir, "opencodego.json"),
			JSON.stringify({
				unscoped: [
					{
						name: "session",
						entries: [
							{ capturedAt: new Date(tCb).toISOString(), usedPercent: 7 },
						],
					},
					{
						name: "weekly",
						entries: [
							{ capturedAt: new Date(tCb).toISOString(), usedPercent: 36 },
						],
					},
					{
						name: "monthly",
						entries: [
							{ capturedAt: new Date(tCb).toISOString(), usedPercent: 28 },
						],
					},
				],
			}),
		);
		writeFileSync(
			path.join(historyDir, "claude.json"),
			JSON.stringify({
				unscoped: [
					{
						name: "session",
						entries: [
							{ capturedAt: new Date(tCb).toISOString(), usedPercent: 11 },
						],
					},
					{
						name: "weekly",
						entries: [
							{ capturedAt: new Date(tCb).toISOString(), usedPercent: 44 },
						],
					},
					{
						name: "opus",
						entries: [
							{ capturedAt: new Date(tCb).toISOString(), usedPercent: 19 },
						],
					},
				],
			}),
		);

		try {
			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "commandcode",
					displayName: "Command Code",
					harnessId: "commandcode",
					accountKey: "default",
					fetchedAt: tNative,
					windows: [
						makeWindow({
							id: "five_hour",
							label: "5-hour session",
							usedPercent: 20,
						}),
						makeWindow({
							id: "weekly",
							label: "Weekly",
							usedPercent: 40,
							windowMinutes: 10080,
							isPrimary: false,
						}),
						makeWindow({
							id: "monthly_credits",
							label: "Monthly credits",
							usedPercent: 50,
							windowMinutes: 43200,
							isPrimary: false,
						}),
					],
				}),
				makeSnapshot({
					providerId: "claude",
					displayName: "Claude",
					harnessId: "claude",
					accountKey: "default",
					fetchedAt: tNative,
					windows: [
						makeWindow({
							id: "five_hour",
							label: "5-hour session",
							usedPercent: 25,
						}),
						makeWindow({
							id: "seven_day",
							label: "Weekly",
							usedPercent: 55,
							windowMinutes: 10080,
							isPrimary: false,
						}),
						makeWindow({
							id: "seven_day_opus",
							label: "Weekly Opus",
							usedPercent: 22,
							windowMinutes: 10080,
							isPrimary: false,
						}),
					],
				}),
			]);

			expect(importCodexBar(db, root)).toEqual({
				inserted: 8,
				duplicates: 0,
				skipped: 0,
			});

			const cc = readQuotaHistory(db, {
				providerId: "commandcode",
				includeImports: true,
				from: 0,
				until: tNative + 1000,
			});
			expect(cc.map((s) => s.windowId).sort()).toEqual([
				"five_hour",
				"monthly_credits",
				"weekly",
			]);
			expect(
				cc
					.find((s) => s.windowId === "five_hour")
					?.points.map((p) => p.usedPercent),
			).toEqual([15, 20]);

			const og = readQuotaHistory(db, {
				providerId: "opencode-go",
				includeImports: true,
				from: 0,
				until: tNative + 1000,
			});
			expect(og.map((s) => `${s.windowId}:${s.windowLabel}`).sort()).toEqual([
				"monthly:Monthly",
				"rolling:5-hour rolling",
				"weekly:Weekly",
			]);

			const cl = readQuotaHistory(db, {
				providerId: "claude",
				includeImports: true,
				from: 0,
				until: tNative + 1000,
			});
			expect(cl.map((s) => s.windowId).sort()).toEqual([
				"five_hour",
				"seven_day",
				"seven_day_opus",
			]);
			expect(
				cl
					.find((s) => s.windowId === "seven_day")
					?.points.map((p) => p.usedPercent),
			).toEqual([44, 55]);
		} finally {
			db.close();
		}
	});

	test("v10->v11 migration automatically heals polluted codexbar_history idempotently while preserving native quota_snapshots", () => {
		const dbDir = makeDir("polluted-v10");
		const dbPath = path.join(dbDir, "polluted.sqlite");

		// Seed a clean v10 database first, then downgrade PRAGMA user_version to 10 with polluted rows.
		const setupDb = openStoreDatabase(dbPath);
		const tOld = Date.parse("2026-11-03T10:00:00Z");
		const tObs = Date.parse("2026-11-15T10:00:00Z");
		const tRecent = Date.parse("2026-12-14T16:00:00Z");
		const tNative = Date.parse("2026-12-14T17:00:00Z");
		const codexUuid = "401bbc3c-2942-402a-96ab-e1b043114ee8";

		insertQuotaSnapshots(setupDb, [
			makeSnapshot({
				providerId: "antigravity",
				accountKey: "default",
				fetchedAt: tNative,
				windows: [
					makeWindow({
						id: "antigravity-quota-summary-gemini-5h",
						label: "Gemini 5-hour",
						usedPercent: 12,
						windowMinutes: 300,
					}),
					makeWindow({
						id: "antigravity-quota-summary-gemini-weekly",
						label: "Gemini weekly",
						usedPercent: 39,
						windowMinutes: 10080,
						isPrimary: false,
					}),
				],
			}),
			makeSnapshot({
				providerId: "codex",
				displayName: "Codex",
				harnessId: "codex",
				accountKey: codexUuid,
				fetchedAt: tNative,
				windows: [
					makeWindow({
						id: "primary",
						label: "5-hour session",
						usedPercent: 5,
					}),
					makeWindow({
						id: "secondary",
						label: "Weekly",
						usedPercent: 8,
						windowMinutes: 10080,
						isPrimary: false,
					}),
				],
			}),
			makeSnapshot({
				providerId: "commandcode",
				displayName: "Command Code",
				harnessId: "commandcode",
				accountKey: "default",
				fetchedAt: tNative,
				windows: [
					makeWindow({
						id: "five_hour",
						label: "5-hour session",
						usedPercent: 0,
					}),
					makeWindow({
						id: "weekly",
						label: "Weekly",
						usedPercent: 0,
						windowMinutes: 10080,
						isPrimary: false,
					}),
				],
			}),
		]);
		setupDb.close();

		const raw = new Database(dbPath);
		raw.exec(`
			CREATE TABLE IF NOT EXISTS codexbar_history (
				provider_id TEXT NOT NULL, account_key TEXT NOT NULL, window_id TEXT NOT NULL,
				label TEXT NOT NULL, fetched_at INTEGER NOT NULL, used REAL NOT NULL, resets_at INTEGER,
				PRIMARY KEY(provider_id,account_key,window_id,fetched_at)
			) WITHOUT ROWID;
			CREATE TABLE IF NOT EXISTS quota_capacity_observations (
				provider_id TEXT NOT NULL, account_key TEXT NOT NULL, window_id TEXT NOT NULL,
				resets_at_bucket INTEGER NOT NULL, resets_at INTEGER NOT NULL,
				window_label TEXT NOT NULL, window_minutes INTEGER NOT NULL, pool_key TEXT NOT NULL,
				cycle_start_ms INTEGER NOT NULL, cycle_end_ms INTEGER NOT NULL,
				start_percent REAL NOT NULL, end_percent REAL NOT NULL, delta_percent REAL NOT NULL,
				usage_usd REAL NOT NULL, tokens INTEGER NOT NULL, requests INTEGER NOT NULL,
				sessions INTEGER NOT NULL, priced_record_ratio REAL NOT NULL,
				implied_capacity_usd REAL NOT NULL, implied_capacity_tokens REAL NOT NULL,
				implied_capacity_requests REAL NOT NULL, implied_capacity_sessions REAL NOT NULL,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (provider_id, account_key, window_id, resets_at_bucket)
			);
			PRAGMA user_version = 10;
		`);
		const oldHash = `codexbar-${sha256("old-antigravity")}`;
		const activeHash = `codexbar-${sha256("active-antigravity")}`;
		const ins = raw.prepare(
			"INSERT INTO codexbar_history VALUES (?,?,?,?,?,?,?)",
		);
		// Abandoned Antigravity account + observation rows
		ins.run(
			"antigravity",
			oldHash,
			"session",
			"5-hour session",
			tOld,
			10,
			null,
		);
		ins.run("antigravity", oldHash, "weekly", "Weekly", tOld, 90, null);
		ins.run(
			"antigravity",
			oldHash,
			"antigravityGemini",
			"Gemini",
			tOld,
			91,
			null,
		);
		ins.run(
			"antigravity",
			oldHash,
			"antigravityClaudeGPT",
			"Claude/GPT",
			tOld,
			21,
			null,
		);
		// Active Antigravity account with legacy names + stale observation rows
		ins.run(
			"antigravity",
			activeHash,
			"antigravityGemini",
			"Gemini",
			tObs,
			55,
			null,
		);
		ins.run(
			"antigravity",
			activeHash,
			"antigravityClaudeGPT",
			"Claude/GPT",
			tObs,
			0,
			null,
		);
		ins.run(
			"antigravity",
			activeHash,
			"session",
			"5-hour session",
			tRecent,
			11,
			null,
		);
		ins.run("antigravity", activeHash, "weekly", "Weekly", tRecent, 38, null);
		// Command Code & OpenCode Go unmapped session rows
		ins.run(
			"commandcode",
			"codexbar-unscoped",
			"session",
			"5-hour session",
			tRecent,
			4,
			null,
		);
		ins.run(
			"opencode-go",
			"codexbar-unscoped",
			"session",
			"5-hour session",
			tRecent,
			9,
			null,
		);
		// Codex valid UUID + stray codexbar-unscoped pollution
		ins.run("codex", codexUuid, "secondary", "Weekly", tRecent, 7, null);
		ins.run(
			"codex",
			"codexbar-unscoped",
			"secondary",
			"Weekly",
			tOld,
			99,
			null,
		);
		raw.exec(
			`INSERT INTO quota_capacity_observations VALUES (
				'antigravity', 'default', 'codexbar-junk-session', 1, 1000, '5-hour session',
				300, 'default', 0, 1000, 0, 10, 10, 1, 100, 1, 1, 1, 10, 1000, 10, 10, 1000
			)`,
		);
		raw.close();

		// Opening the DB automatically triggers v11 decontamination.
		const healed = openStoreDatabase(dbPath);
		try {
			const version = healed
				.query<{ user_version: number }, []>("PRAGMA user_version")
				.get()?.user_version;
			expect(version).toBe(13);

			// Native quota_snapshots are completely untouched.
			const nativeCount = healed
				.query<{ c: number }, []>("SELECT count(*) AS c FROM quota_snapshots")
				.get()?.c;
			expect(nativeCount).toBe(3);

			// Decontamination is strictly idempotent.
			expect(decontaminateCodexBarHistory(healed)).toEqual({
				deleted: 0,
				updated: 0,
			});

			const agSeries = readQuotaHistory(healed, {
				providerId: "antigravity",
				includeImports: true,
				from: 0,
				until: tNative + 1000,
			});
			expect(agSeries.map((s) => s.windowId).sort()).toEqual([
				"antigravity-quota-summary-gemini-5h",
				"antigravity-quota-summary-gemini-weekly",
			]);
			expect(
				agSeries
					.find((s) => s.windowId === "antigravity-quota-summary-gemini-5h")
					?.points.map((p) => p.usedPercent),
			).toEqual([11, 12]);

			const ccSeries = readQuotaHistory(healed, {
				providerId: "commandcode",
				includeImports: true,
				from: 0,
				until: tNative + 1000,
			});
			expect(ccSeries.map((s) => s.windowId).sort()).toEqual([
				"five_hour",
				"weekly",
			]);

			const ogSeries = readQuotaHistory(healed, {
				providerId: "opencode-go",
				includeImports: true,
				from: 0,
				until: tNative + 1000,
			});
			expect(ogSeries.map((s) => `${s.windowId}:${s.windowLabel}`)).toEqual([
				"rolling:5-hour rolling",
			]);

			const codexSeries = readQuotaHistory(healed, {
				providerId: "codex",
				includeImports: true,
				from: 0,
				until: tNative + 1000,
			});
			expect(codexSeries.map((s) => s.windowId).sort()).toEqual([
				"primary",
				"secondary",
			]);
			expect(
				codexSeries
					.find((s) => s.windowId === "secondary")
					?.points.map((p) => p.usedPercent),
			).toEqual([7, 8]);
		} finally {
			healed.close();
		}
	});

	test("readQuotaHistory on a readonly unmigrated polluted DB still deduplicates and normalizes series without writing", () => {
		const dbDir = makeDir("readonly-polluted");
		const dbPath = path.join(dbDir, "unmigrated.sqlite");
		const seed = openStoreDatabase(dbPath);
		const t0 = Date.parse("2026-11-03T10:00:00Z");
		const t1 = Date.parse("2026-12-14T16:00:00Z");
		const t2 = Date.parse("2026-12-14T17:00:00Z");
		insertQuotaSnapshots(seed, [
			makeSnapshot({
				providerId: "antigravity",
				accountKey: "default",
				fetchedAt: t2,
				windows: [
					makeWindow({
						id: "antigravity-quota-summary-gemini-5h",
						label: "Gemini 5-hour",
						usedPercent: 12,
						windowMinutes: 300,
					}),
				],
			}),
		]);
		seed.exec(`
			CREATE TABLE codexbar_history (
				provider_id TEXT NOT NULL, account_key TEXT NOT NULL, window_id TEXT NOT NULL,
				label TEXT NOT NULL, fetched_at INTEGER NOT NULL, used REAL NOT NULL, resets_at INTEGER,
				PRIMARY KEY(provider_id,account_key,window_id,fetched_at)
			) WITHOUT ROWID;
		`);
		const ins = seed.prepare(
			"INSERT INTO codexbar_history VALUES (?,?,?,?,?,?,?)",
		);
		ins.run(
			"antigravity",
			"codexbar-older",
			"session",
			"5-hour session",
			t0,
			50,
			null,
		);
		ins.run(
			"antigravity",
			"codexbar-newer",
			"session",
			"5-hour session",
			t1,
			11,
			null,
		);
		ins.run(
			"antigravity",
			"codexbar-newer",
			"antigravityGemini",
			"Gemini",
			t0,
			80,
			null,
		);
		seed.exec("PRAGMA journal_mode = DELETE;");
		seed.close();

		const ro = openSqliteDatabase(dbPath, { readonly: true });
		try {
			const series = readQuotaHistory(ro, {
				providerId: "antigravity",
				includeImports: true,
				from: 0,
				until: t2 + 1000,
			});
			expect(series).toHaveLength(1);
			expect(series[0]?.windowId).toBe("antigravity-quota-summary-gemini-5h");
			expect(series[0]?.points.map((p) => p.usedPercent)).toEqual([11, 12]);
		} finally {
			ro.close();
		}
	});

	test("re-importing after switching preferredAccountKey replaces stale codexbar account rows and updates quota value analytics", () => {
		const db = openStoreDatabase(
			path.join(makeDir("switch-db"), "store.sqlite"),
		);
		const root = makeDir("switch-root");
		const historyDir = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(historyDir, { recursive: true });

		const t0 = Date.parse("2026-12-10T10:00:00Z");
		const t1 = t0 + 3_600_000;
		const t2 = t0 + 2 * 3_600_000;
		const reset1 = t0 + 5 * 3_600_000;

		writeFileSync(
			path.join(historyDir, "antigravity.json"),
			JSON.stringify({
				version: 1,
				preferredAccountKey: "acc-a",
				accounts: {
					"acc-a": [
						{
							name: "session",
							entries: [
								{
									capturedAt: new Date(t0).toISOString(),
									usedPercent: 10,
									resetsAt: new Date(reset1).toISOString(),
								},
							],
						},
					],
					"acc-b": [
						{
							name: "session",
							entries: [
								{
									capturedAt: new Date(t1).toISOString(),
									usedPercent: 20,
									resetsAt: new Date(reset1).toISOString(),
								},
								{
									capturedAt: new Date(t2).toISOString(),
									usedPercent: 40,
									resetsAt: new Date(reset1).toISOString(),
								},
							],
						},
					],
				},
			}),
		);

		try {
			expect(importCodexBar(db, root)).toEqual({
				inserted: 1,
				duplicates: 0,
				skipped: 0,
			});

			// Switch preferredAccountKey to acc-b and re-import.
			writeFileSync(
				path.join(historyDir, "antigravity.json"),
				JSON.stringify({
					version: 1,
					preferredAccountKey: "acc-b",
					accounts: {
						"acc-a": [
							{
								name: "session",
								entries: [
									{
										capturedAt: new Date(t0).toISOString(),
										usedPercent: 10,
										resetsAt: new Date(reset1).toISOString(),
									},
								],
							},
						],
						"acc-b": [
							{
								name: "session",
								entries: [
									{
										capturedAt: new Date(t1).toISOString(),
										usedPercent: 20,
										resetsAt: new Date(reset1).toISOString(),
									},
									{
										capturedAt: new Date(t2).toISOString(),
										usedPercent: 40,
										resetsAt: new Date(reset1).toISOString(),
									},
								],
							},
						],
					},
				}),
			);

			expect(importCodexBar(db, root)).toEqual({
				inserted: 2,
				duplicates: 0,
				skipped: 0,
			});

			const snap = makeSnapshot({
				providerId: "antigravity",
				accountKey: "default",
				fetchedAt: t2 + 60_000,
				windows: [
					makeWindow({
						id: "antigravity-quota-summary-gemini-5h",
						label: "Gemini 5-hour",
						usedPercent: 40,
						windowMinutes: 300,
						resetsAt: reset1,
					}),
				],
			});
			insertQuotaSnapshots(db, [snap]);
			db.query(
				`INSERT INTO usage_records (
					harness, session_id, message_id, model, timestamp,
					input_tokens, output_tokens, cost_usd, cost_estimated
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				"antigravity",
				"ag-sess-1",
				"ag-msg-1",
				"gemini-2.5-pro",
				t1 + 60_000,
				100_000,
				20_000,
				4.5,
				0,
			);

			const series = readQuotaHistory(db, {
				providerId: "antigravity",
				includeImports: true,
				from: 0,
				until: t2 + 120_000,
			});
			expect(series).toHaveLength(1);
			expect(series[0]?.points.map((p) => p.usedPercent)).toEqual([20, 40, 40]);

			const valueReport = computeQuotaValuePayload(
				db,
				[snap],
				[
					{
						providerId: "antigravity",
						enabled: true,
						hasManualKey: false,
						maskedKey: null,
						monthlyPriceUsd: 20,
					},
				],
				{
					providerId: "antigravity",
					nowMs: t2 + 120_000,
					periodDays: 30,
					historyDays: 90,
				},
			);
			expect(valueReport.providers).toHaveLength(1);
			expect(
				valueReport.providers[0]?.totalObservations,
			).toBeGreaterThanOrEqual(1);
		} finally {
			db.close();
		}
	});

	test("imports ollama alias and canonical usage-history.jsonl windowMinutes ranges", () => {
		const db = openStoreDatabase(
			path.join(makeDir("ollama-jsonl-db"), "store.sqlite"),
		);
		const root = makeDir("ollama-jsonl-root");
		const jsonlDir = path.join(root, "CodexBar");
		mkdirSync(jsonlDir, { recursive: true });

		const t0 = Date.parse("2026-12-10T10:00:00Z");
		const t1 = t0 + 30 * 60_000;
		const t2 = t0 + 60 * 60_000;

		writeFileSync(
			path.join(jsonlDir, "usage-history.jsonl"),
			[
				JSON.stringify({
					provider: "ollama",
					windowKind: "primary",
					windowMinutes: 295,
					sampledAt: new Date(t0).toISOString(),
					usedPercent: 12,
				}),
				JSON.stringify({
					provider: "ollama",
					windowKind: "primary",
					windowMinutes: 305,
					sampledAt: new Date(t1).toISOString(),
					usedPercent: 24,
				}),
				JSON.stringify({
					provider: "ollama",
					windowKind: "secondary",
					windowMinutes: 10070,
					sampledAt: new Date(t0).toISOString(),
					usedPercent: 5,
				}),
				JSON.stringify({
					provider: "ollama",
					windowKind: "secondary",
					windowMinutes: 10090,
					sampledAt: new Date(t2).toISOString(),
					usedPercent: 15,
				}),
				// Out-of-range windowMinutes should be skipped
				JSON.stringify({
					provider: "ollama",
					windowKind: "primary",
					windowMinutes: 290,
					sampledAt: new Date(t2).toISOString(),
					usedPercent: 99,
				}),
			].join("\n"),
		);

		try {
			expect(importCodexBar(db, root)).toEqual({
				inserted: 4,
				duplicates: 0,
				skipped: 1,
			});

			const series = readQuotaHistory(db, {
				providerId: "ollama-cloud",
				includeImports: true,
				from: 0,
				until: t2 + 60_000,
			});
			expect(series.map((s) => s.windowId).sort()).toEqual([
				"session",
				"weekly",
			]);
			expect(
				series
					.find((s) => s.windowId === "session")
					?.points.map((p) => p.usedPercent),
			).toEqual([12, 24]);
			expect(
				series
					.find((s) => s.windowId === "weekly")
					?.points.map((p) => p.usedPercent),
			).toEqual([5, 15]);
		} finally {
			db.close();
		}
	});

	test("importCodexBar clears stale quota_capacity_observations for updated providers when preferredAccountKey switches", () => {
		const db = openStoreDatabase(
			path.join(makeDir("stale-obs-db"), "store.sqlite"),
		);
		const root = makeDir("stale-obs-root");
		const historyDir = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(historyDir, { recursive: true });

		const t0 = Date.parse("2026-12-01T10:00:00Z");
		const resetA = t0 + 5 * 3_600_000;
		const t1 = Date.parse("2026-12-10T10:00:00Z");
		const t2 = t1 + 2 * 3_600_000;
		const resetB = t1 + 5 * 3_600_000;

		const writeHistory = (preferred: string) => {
			writeFileSync(
				path.join(historyDir, "antigravity.json"),
				JSON.stringify({
					version: 1,
					preferredAccountKey: preferred,
					accounts: {
						"acc-a": [
							{
								name: "session",
								entries: [
									{
										capturedAt: new Date(t0).toISOString(),
										usedPercent: 0,
										resetsAt: new Date(resetA).toISOString(),
									},
									{
										capturedAt: new Date(t0 + 3_600_000).toISOString(),
										usedPercent: 50,
										resetsAt: new Date(resetA).toISOString(),
									},
								],
							},
						],
						"acc-b": [
							{
								name: "session",
								entries: [
									{
										capturedAt: new Date(t1).toISOString(),
										usedPercent: 0,
										resetsAt: new Date(resetB).toISOString(),
									},
									{
										capturedAt: new Date(t2).toISOString(),
										usedPercent: 40,
										resetsAt: new Date(resetB).toISOString(),
									},
								],
							},
						],
					},
				}),
			);
		};

		try {
			writeHistory("acc-a");
			importCodexBar(db, root);

			const snap = makeSnapshot({
				providerId: "antigravity",
				accountKey: "default",
				fetchedAt: t2 + 60_000,
				windows: [
					makeWindow({
						id: "antigravity-quota-summary-gemini-5h",
						label: "Gemini 5-hour",
						usedPercent: 40,
						windowMinutes: 300,
						resetsAt: resetB,
					}),
				],
			});
			insertQuotaSnapshots(db, [snap]);

			const insUsage = db.prepare(
				`INSERT INTO usage_records (
					harness, session_id, message_id, model, timestamp,
					input_tokens, output_tokens, cost_usd, cost_estimated
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			);
			insUsage.run(
				"antigravity",
				"ag-a",
				"msg-a",
				"gemini-2.5-pro",
				t0 + 1800_000,
				100_000,
				20_000,
				10,
				0,
			);
			insUsage.run(
				"antigravity",
				"ag-b",
				"msg-b",
				"gemini-2.5-pro",
				t1 + 1800_000,
				100_000,
				20_000,
				8,
				0,
			);

			const firstPayload = computeQuotaValuePayload(
				db,
				[snap],
				[
					{
						providerId: "antigravity",
						enabled: true,
						hasManualKey: false,
						maskedKey: null,
						monthlyPriceUsd: 20,
					},
				],
				{
					providerId: "antigravity",
					nowMs: t2 + 120_000,
					periodDays: 30,
					historyDays: 90,
				},
			);
			expect(firstPayload.providers[0]?.totalObservations).toBe(1);
			expect(firstPayload.providers[0]?.history[0]?.resetsAt).toBe(resetA);

			// Seed an unrelated provider observation to verify we don't wipe other providers.
			db.query(
				`INSERT INTO quota_capacity_observations (
					provider_id, account_key, window_id, resets_at_bucket, resets_at,
					window_label, window_minutes, pool_key, cycle_start_ms, cycle_end_ms,
					start_percent, end_percent, delta_percent, usage_usd, tokens, requests,
					sessions, priced_record_ratio, implied_capacity_usd, implied_capacity_tokens,
					implied_capacity_requests, implied_capacity_sessions, updated_at
				) VALUES (
					'codex', 'default', 'primary', 1, 1000, '5-hour session',
					300, 'default', 0, 1000, 0, 10, 10, 1, 100, 1, 1, 1, 10, 1000, 10, 10, 1000
				)`,
			).run();

			// Switch preferredAccountKey to acc-b and re-import.
			writeHistory("acc-b");
			importCodexBar(db, root);

			const remainingAgObs = db
				.query<{ c: number }, []>(
					"SELECT count(*) AS c FROM quota_capacity_observations WHERE provider_id = 'antigravity'",
				)
				.get()?.c;
			expect(remainingAgObs).toBe(0);

			const remainingCodexObs = db
				.query<{ c: number }, []>(
					"SELECT count(*) AS c FROM quota_capacity_observations WHERE provider_id = 'codex'",
				)
				.get()?.c;
			expect(remainingCodexObs).toBe(1);

			const secondPayload = computeQuotaValuePayload(
				db,
				[snap],
				[
					{
						providerId: "antigravity",
						enabled: true,
						hasManualKey: false,
						maskedKey: null,
						monthlyPriceUsd: 20,
					},
				],
				{
					providerId: "antigravity",
					nowMs: t2 + 120_000,
					periodDays: 30,
					historyDays: 90,
				},
			);
			expect(secondPayload.providers[0]?.totalObservations).toBe(1);
			expect(secondPayload.providers[0]?.history[0]?.resetsAt).toBe(resetB);
			expect(
				secondPayload.providers[0]?.windows[0]?.estimatedCapacityUsd,
			).toBeCloseTo(20, 4);
		} finally {
			db.close();
		}
	});

	test("getCodexBarImportStatus and clearCodexBarHistory provide full reversibility while preserving native quota_snapshots", () => {
		const db = openStoreDatabase(
			path.join(makeDir("clear-db"), "store.sqlite"),
		);
		const root = makeDir("clear-root");
		const historyDir = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(historyDir, { recursive: true });

		const t0 = Date.parse("2026-12-10T10:00:00Z");
		const t1 = t0 + 3_600_000;
		const importedAt = Date.parse("2026-12-15T12:00:00Z");

		writeFileSync(
			path.join(historyDir, "claude.json"),
			JSON.stringify({
				unscoped: [
					{
						name: "session",
						entries: [
							{ capturedAt: new Date(t0).toISOString(), usedPercent: 18 },
							{ capturedAt: new Date(t1).toISOString(), usedPercent: 32 },
						],
					},
				],
			}),
		);
		writeFileSync(
			path.join(historyDir, "codex.json"),
			JSON.stringify({
				unscoped: [
					{
						name: "weekly",
						entries: [
							{ capturedAt: new Date(t0).toISOString(), usedPercent: 14 },
						],
					},
				],
			}),
		);

		try {
			expect(getCodexBarImportStatus(db)).toEqual({
				totalPoints: 0,
				providerCount: 0,
				providers: [],
				earliestAt: null,
				latestAt: null,
				importedAt: null,
				logicVersion: CODEXBAR_IMPORT_LOGIC_VERSION,
			});

			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "claude",
					displayName: "Claude",
					harnessId: "claude",
					accountKey: "default",
					fetchedAt: t1 + 60_000,
					windows: [makeWindow({ id: "five_hour", usedPercent: 40 })],
				}),
			]);

			expect(importCodexBar(db, root, importedAt)).toEqual({
				inserted: 3,
				duplicates: 0,
				skipped: 0,
			});

			expect(getCodexBarImportStatus(db)).toEqual({
				totalPoints: 3,
				providerCount: 2,
				providers: ["claude", "codex"],
				earliestAt: t0,
				latestAt: t1,
				importedAt,
				logicVersion: CODEXBAR_IMPORT_LOGIC_VERSION,
			});

			db.exec(`
				CREATE TABLE IF NOT EXISTS quota_capacity_observations (
					provider_id TEXT NOT NULL, account_key TEXT NOT NULL, window_id TEXT NOT NULL,
					resets_at_bucket INTEGER NOT NULL, resets_at INTEGER NOT NULL,
					window_label TEXT NOT NULL, window_minutes INTEGER NOT NULL, pool_key TEXT NOT NULL,
					cycle_start_ms INTEGER NOT NULL, cycle_end_ms INTEGER NOT NULL,
					start_percent REAL NOT NULL, end_percent REAL NOT NULL, delta_percent REAL NOT NULL,
					usage_usd REAL NOT NULL, tokens INTEGER NOT NULL, requests INTEGER NOT NULL,
					sessions INTEGER NOT NULL, priced_record_ratio REAL NOT NULL, dominant_model TEXT,
					implied_capacity_usd REAL NOT NULL, implied_capacity_tokens REAL NOT NULL,
					implied_capacity_requests REAL NOT NULL, implied_capacity_sessions REAL NOT NULL,
					updated_at INTEGER NOT NULL,
					PRIMARY KEY (provider_id, account_key, window_id, resets_at_bucket)
				);
				INSERT INTO quota_capacity_observations VALUES (
					'claude', 'default', 'five_hour', 1, 1000, '5-hour session',
					300, 'default', 0, 1000, 0, 10, 10, 1, 100, 1, 1, 1, 'claude-sonnet-4-5', 10, 1000, 10, 10, 1000
				);
			`);

			expect(clearCodexBarHistory(db)).toEqual({
				deletedPoints: 3,
				clearedProviders: 2,
			});

			expect(getCodexBarImportStatus(db)).toEqual({
				totalPoints: 0,
				providerCount: 0,
				providers: [],
				earliestAt: null,
				latestAt: null,
				importedAt: null,
				logicVersion: CODEXBAR_IMPORT_LOGIC_VERSION,
			});

			// Native snapshots survive clear; derived observations and codexbar_history are gone.
			expect(
				db
					.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM quota_snapshots")
					.get()?.c,
			).toBe(1);
			expect(
				db
					.query<{ c: number }, []>(
						"SELECT COUNT(*) AS c FROM quota_capacity_observations",
					)
					.get()?.c,
			).toBe(0);
			expect(clearCodexBarHistory(db)).toEqual({
				deletedPoints: 0,
				clearedProviders: 0,
			});
		} finally {
			db.close();
		}
	});

	test("filters synthetic backfill points from usage-history.jsonl and records live provenance", () => {
		const db = openStoreDatabase(
			path.join(makeDir("backfill-db"), "store.sqlite"),
		);
		const root = makeDir("backfill-root");
		const jsonlDir = path.join(root, "CodexBar");
		mkdirSync(jsonlDir, { recursive: true });

		const t0 = Date.parse("2026-12-10T10:00:00Z");
		const t1 = t0 + 30 * 60_000;

		writeFileSync(
			path.join(jsonlDir, "usage-history.jsonl"),
			[
				JSON.stringify({
					provider: "codex",
					windowKind: "secondary",
					windowMinutes: 10080,
					source: "backfill",
					sampledAt: new Date(t0).toISOString(),
					usedPercent: 15,
				}),
				JSON.stringify({
					provider: "codex",
					windowKind: "secondary",
					windowMinutes: 10080,
					source: "live",
					sampledAt: new Date(t1).toISOString(),
					usedPercent: 25,
				}),
			].join("\n"),
		);

		try {
			expect(importCodexBar(db, root, t1)).toEqual({
				inserted: 1,
				duplicates: 0,
				skipped: 0,
			});

			const rows = db
				.query<{ used: number; source: string }, []>(
					"SELECT used, source FROM codexbar_history",
				)
				.all();
			expect(rows).toEqual([{ used: 25, source: "usage_history:live" }]);

			// A file with only synthetic backfill points reports not found.
			const backfillOnlyRoot = makeDir("backfill-only-root");
			mkdirSync(path.join(backfillOnlyRoot, "CodexBar"), { recursive: true });
			writeFileSync(
				path.join(backfillOnlyRoot, "CodexBar", "usage-history.jsonl"),
				JSON.stringify({
					provider: "codex",
					windowKind: "secondary",
					windowMinutes: 10080,
					source: "backfill",
					sampledAt: new Date(t0).toISOString(),
					usedPercent: 15,
				}),
			);
			expect(() => importCodexBar(db, backfillOnlyRoot)).toThrow(
				CodexBarNotFoundError,
			);
		} finally {
			db.close();
		}
	});

	test("stale CODEXBAR_IMPORT_LOGIC_VERSION auto-reconciles on read and decontamination purges observations when inserted is 0", () => {
		const db = openStoreDatabase(
			path.join(makeDir("logic-heal-db"), "store.sqlite"),
		);
		const root = makeDir("logic-heal-root");
		const historyDir = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(historyDir, { recursive: true });

		const t0 = Date.parse("2026-12-10T10:00:00Z");
		writeFileSync(
			path.join(historyDir, "claude.json"),
			JSON.stringify({
				unscoped: [
					{
						name: "session",
						entries: [
							{ capturedAt: new Date(t0).toISOString(), usedPercent: 20 },
						],
					},
				],
			}),
		);

		try {
			// Seed a legacy polluted state with version=1 in settings.
			db.exec(`
				CREATE TABLE IF NOT EXISTS codexbar_history (
					provider_id TEXT NOT NULL, account_key TEXT NOT NULL, window_id TEXT NOT NULL,
					label TEXT NOT NULL, fetched_at INTEGER NOT NULL, used REAL NOT NULL, resets_at INTEGER,
					source TEXT NOT NULL DEFAULT 'history_json', imported_at INTEGER,
					PRIMARY KEY(provider_id,account_key,window_id,fetched_at)
				) WITHOUT ROWID;
				CREATE TABLE IF NOT EXISTS quota_capacity_observations (
					provider_id TEXT NOT NULL, account_key TEXT NOT NULL, window_id TEXT NOT NULL,
					resets_at_bucket INTEGER NOT NULL, resets_at INTEGER NOT NULL,
					window_label TEXT NOT NULL, window_minutes INTEGER NOT NULL, pool_key TEXT NOT NULL,
					cycle_start_ms INTEGER NOT NULL, cycle_end_ms INTEGER NOT NULL,
					start_percent REAL NOT NULL, end_percent REAL NOT NULL, delta_percent REAL NOT NULL,
					usage_usd REAL NOT NULL, tokens INTEGER NOT NULL, requests INTEGER NOT NULL,
					sessions INTEGER NOT NULL, priced_record_ratio REAL NOT NULL, dominant_model TEXT,
					implied_capacity_usd REAL NOT NULL, implied_capacity_tokens REAL NOT NULL,
					implied_capacity_requests REAL NOT NULL, implied_capacity_sessions REAL NOT NULL,
					updated_at INTEGER NOT NULL,
					PRIMARY KEY (provider_id, account_key, window_id, resets_at_bucket)
				);
			`);
			db.query("INSERT INTO codexbar_history VALUES (?,?,?,?,?,?,?,?,?)").run(
				"claude",
				"codexbar-unscoped",
				"five_hour",
				"5-hour session",
				t0,
				20,
				null,
				"history_json",
				t0,
			);
			db.query("INSERT INTO codexbar_history VALUES (?,?,?,?,?,?,?,?,?)").run(
				"claude",
				"codexbar-unscoped",
				"five_hour",
				"5-hour session",
				t0 + 60_000,
				30,
				null,
				"usage_history:backfill",
				t0,
			);
			db.exec(`
				INSERT INTO quota_capacity_observations VALUES (
					'claude', 'default', 'five_hour', 1, 1000, '5-hour session',
					300, 'default', 0, 1000, 0, 10, 10, 1, 100, 1, 1, 1, 'claude-sonnet-4-5', 10, 1000, 10, 10, 1000
				);
			`);
			writeSetting(db, CODEXBAR_IMPORT_LOGIC_VERSION_KEY, "1");

			// Reading triggers automatic reconciliation: removes backfill row, purges observations, bumps version.
			const series = readQuotaHistory(db, {
				providerId: "claude",
				includeImports: true,
				from: 0,
				until: t0 + 120_000,
			});
			expect(series[0]?.points.map((p) => p.usedPercent)).toEqual([20]);
			expect(readSetting(db, CODEXBAR_IMPORT_LOGIC_VERSION_KEY)).toBe(
				String(CODEXBAR_IMPORT_LOGIC_VERSION),
			);
			expect(
				db
					.query<{ c: number }, []>(
						"SELECT COUNT(*) AS c FROM quota_capacity_observations WHERE provider_id = 'claude'",
					)
					.get()?.c,
			).toBe(0);

			// Re-insert observation + polluted legacy window ID at current version, then re-import with 0 new rows.
			db.query("INSERT INTO codexbar_history VALUES (?,?,?,?,?,?,?,?,?)").run(
				"claude",
				"codexbar-unscoped",
				"session",
				"session",
				t0 + 120_000,
				40,
				null,
				"history_json",
				t0,
			);
			db.exec(`
				INSERT INTO quota_capacity_observations VALUES (
					'claude', 'default', 'five_hour', 1, 1000, '5-hour session',
					300, 'default', 0, 1000, 0, 10, 10, 1, 100, 1, 1, 1, 'claude-sonnet-4-5', 10, 1000, 10, 10, 1000
				);
			`);
			// Remove the extra t0+120_000 point by keeping root at t0 only -> inserted: 0, duplicates: 1
			const res = importCodexBar(db, root, t0 + 200_000);
			expect(res).toEqual({ inserted: 0, duplicates: 1, skipped: 0 });
			expect(
				db
					.query<{ c: number }, []>(
						"SELECT COUNT(*) AS c FROM quota_capacity_observations WHERE provider_id = 'claude'",
					)
					.get()?.c,
			).toBe(0);
		} finally {
			db.close();
		}
	});

	test("distinguishes corrupt or unreadable files from missing CodexBar history", () => {
		const db = openStoreDatabase(path.join(makeDir("err-db"), "store.sqlite"));
		try {
			// Missing directory -> CodexBarNotFoundError
			const missingRoot = path.join(tmpRoot, "does-not-exist");
			expect(() => importCodexBar(db, missingRoot)).toThrow(
				CodexBarNotFoundError,
			);

			// Corrupt provider JSON -> CodexBarImportError
			const corruptJsonRoot = makeDir("corrupt-json-root");
			const historyDir = path.join(
				corruptJsonRoot,
				"com.steipete.codexbar",
				"history",
			);
			mkdirSync(historyDir, { recursive: true });
			writeFileSync(path.join(historyDir, "codex.json"), "{ invalid json");
			expect(() => importCodexBar(db, corruptJsonRoot)).toThrow(
				CodexBarImportError,
			);

			// Corrupt JSONL lines -> CodexBarImportError
			const corruptJsonlRoot = makeDir("corrupt-jsonl-root");
			mkdirSync(path.join(corruptJsonlRoot, "CodexBar"), { recursive: true });
			writeFileSync(
				path.join(corruptJsonlRoot, "CodexBar", "usage-history.jsonl"),
				"not json at all\n",
			);
			expect(() => importCodexBar(db, corruptJsonlRoot)).toThrow(
				CodexBarImportError,
			);

			// Unreadable history path (regular file where directory expected) -> CodexBarImportError
			const badDirRoot = makeDir("bad-dir-root");
			mkdirSync(path.join(badDirRoot, "com.steipete.codexbar"), {
				recursive: true,
			});
			writeFileSync(
				path.join(badDirRoot, "com.steipete.codexbar", "history"),
				"not a directory",
			);
			expect(() => importCodexBar(db, badDirRoot)).toThrow(CodexBarImportError);
		} finally {
			db.close();
		}
	});

	test("cleans superseded Codex UUID accounts on preferredAccountKey switch and links UUID history when native Codex uses default", () => {
		const db = openStoreDatabase(
			path.join(makeDir("codex-uuid-db"), "store.sqlite"),
		);
		const root = makeDir("codex-uuid-root");
		const historyDir = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(historyDir, { recursive: true });

		const uuidA = "11111111-1111-4111-8111-111111111111";
		const uuidB = "22222222-2222-4222-8222-222222222222";
		const rawKeyA = `codex:v1:provider-account:${uuidA}`;
		const rawKeyB = `codex:v1:provider-account:${uuidB}`;

		const t0 = Date.parse("2026-12-10T10:00:00Z");
		const t1 = t0 + 3_600_000;
		const resetB = t0 + 5 * 3_600_000;

		const writeCodex = (preferred: string) => {
			writeFileSync(
				path.join(historyDir, "codex.json"),
				JSON.stringify({
					version: 1,
					preferredAccountKey: preferred,
					accounts: {
						[rawKeyA]: [
							{
								name: "session",
								entries: [
									{
										capturedAt: new Date(t0).toISOString(),
										usedPercent: 10,
										resetsAt: new Date(resetB).toISOString(),
									},
								],
							},
						],
						[rawKeyB]: [
							{
								name: "session",
								entries: [
									{
										capturedAt: new Date(t0).toISOString(),
										usedPercent: 0,
										resetsAt: new Date(resetB).toISOString(),
									},
									{
										capturedAt: new Date(t1).toISOString(),
										usedPercent: 30,
										resetsAt: new Date(resetB).toISOString(),
									},
								],
							},
						],
					},
				}),
			);
		};

		try {
			writeCodex(rawKeyA);
			expect(importCodexBar(db, root)).toEqual({
				inserted: 1,
				duplicates: 0,
				skipped: 0,
			});

			writeCodex(rawKeyB);
			expect(importCodexBar(db, root)).toEqual({
				inserted: 2,
				duplicates: 0,
				skipped: 0,
			});

			const accountKeys = db
				.query<{ account_key: string }, []>(
					"SELECT DISTINCT account_key FROM codexbar_history WHERE provider_id = 'codex'",
				)
				.all()
				.map((r) => r.account_key);
			expect(accountKeys).toEqual([uuidB]);

			// Native Codex uses accountKey: "default" -> readQuotaHistory & value analytics must still merge uuidB!
			const nativeSnap = makeSnapshot({
				providerId: "codex",
				displayName: "Codex",
				harnessId: "codex",
				accountKey: "default",
				fetchedAt: t1 + 60_000,
				windows: [
					makeWindow({
						id: "primary",
						label: "5-hour session",
						usedPercent: 30,
						windowMinutes: 300,
						resetsAt: resetB,
					}),
				],
			});
			insertQuotaSnapshots(db, [nativeSnap]);
			db.query(
				`INSERT INTO usage_records (
					harness, session_id, message_id, model, timestamp,
					input_tokens, output_tokens, cost_usd, cost_estimated
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				"codex",
				"codex-s1",
				"codex-m1",
				"gpt-5",
				t0 + 1800_000,
				100_000,
				20_000,
				6,
				0,
			);

			const linked = readQuotaHistory(db, {
				providerId: "codex",
				accountKey: "default",
				includeImports: true,
				from: 0,
				until: t1 + 120_000,
			});
			expect(
				linked
					.find((s) => s.windowId === "primary")
					?.points.map((p) => p.usedPercent),
			).toEqual([0, 30, 30]);

			const value = computeQuotaValuePayload(
				db,
				[nativeSnap],
				[
					{
						providerId: "codex",
						enabled: true,
						hasManualKey: false,
						maskedKey: null,
						monthlyPriceUsd: 20,
					},
				],
				{
					providerId: "codex",
					nowMs: t1 + 120_000,
					periodDays: 30,
					historyDays: 90,
				},
			);
			expect(value.providers[0]?.totalObservations).toBe(1);
			expect(value.providers[0]?.windows[0]?.estimatedCapacityUsd).toBeCloseTo(
				20,
				4,
			);
		} finally {
			db.close();
		}
	});

	test("clearCodexBarHistory scopes quota_capacity_observations deletion to providers with codexbar_history", () => {
		const db = openStoreDatabase(
			path.join(makeDir("clear-scoped-db"), "store.sqlite"),
		);
		const root = makeDir("clear-scoped-root");
		const historyDir = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(historyDir, { recursive: true });
		const t0 = Date.parse("2026-12-10T10:00:00Z");

		writeFileSync(
			path.join(historyDir, "claude.json"),
			JSON.stringify({
				unscoped: [
					{
						name: "session",
						entries: [
							{ capturedAt: new Date(t0).toISOString(), usedPercent: 25 },
						],
					},
				],
			}),
		);

		try {
			importCodexBar(db, root, t0);
			db.exec(`
				CREATE TABLE IF NOT EXISTS quota_capacity_observations (
					provider_id TEXT NOT NULL, account_key TEXT NOT NULL, window_id TEXT NOT NULL,
					resets_at_bucket INTEGER NOT NULL, resets_at INTEGER NOT NULL,
					window_label TEXT NOT NULL, window_minutes INTEGER NOT NULL, pool_key TEXT NOT NULL,
					cycle_start_ms INTEGER NOT NULL, cycle_end_ms INTEGER NOT NULL,
					start_percent REAL NOT NULL, end_percent REAL NOT NULL, delta_percent REAL NOT NULL,
					usage_usd REAL NOT NULL, tokens INTEGER NOT NULL, requests INTEGER NOT NULL,
					sessions INTEGER NOT NULL, priced_record_ratio REAL NOT NULL, dominant_model TEXT,
					implied_capacity_usd REAL NOT NULL, implied_capacity_tokens REAL NOT NULL,
					implied_capacity_requests REAL NOT NULL, implied_capacity_sessions REAL NOT NULL,
					updated_at INTEGER NOT NULL,
					PRIMARY KEY (provider_id, account_key, window_id, resets_at_bucket)
				);
				INSERT INTO quota_capacity_observations VALUES
					('claude', 'default', 'five_hour', 1, 1000, '5-hour session',
					 300, 'default', 0, 1000, 0, 10, 10, 1, 100, 1, 1, 1, 'claude-sonnet-4-5', 10, 1000, 10, 10, 1000),
					('kimi', 'default', 'five_hour', 1, 1000, '5-hour session',
					 300, 'default', 0, 1000, 0, 20, 20, 2, 200, 2, 1, 1, 'kimi-k2', 10, 1000, 10, 10, 1000);
			`);

			expect(clearCodexBarHistory(db)).toEqual({
				deletedPoints: 1,
				clearedProviders: 1,
			});

			const remainingProviders = db
				.query<{ provider_id: string }, []>(
					"SELECT provider_id FROM quota_capacity_observations",
				)
				.all()
				.map((r) => r.provider_id);
			expect(remainingProviders).toEqual(["kimi"]);

			// Second clear when codexbar_history is empty also preserves native-only observations.
			expect(clearCodexBarHistory(db)).toEqual({
				deletedPoints: 0,
				clearedProviders: 0,
			});
			expect(
				db
					.query<{ c: number }, []>(
						"SELECT COUNT(*) AS c FROM quota_capacity_observations WHERE provider_id = 'kimi'",
					)
					.get()?.c,
			).toBe(1);
		} finally {
			db.close();
		}
	});

	test("selectPreferredHistoryBucket falls back to active populated buckets when preferredAccountKey is empty", () => {
		const db = openStoreDatabase(
			path.join(makeDir("empty-preferred-db"), "store.sqlite"),
		);
		const root = makeDir("empty-preferred-root");
		const historyDir = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(historyDir, { recursive: true });
		const t0 = Date.parse("2026-12-10T10:00:00Z");

		writeFileSync(
			path.join(historyDir, "claude.json"),
			JSON.stringify({
				preferredAccountKey: "empty-account",
				accounts: {
					"empty-account": [{ name: "session", entries: [] }],
					"active-account": [
						{
							name: "session",
							entries: [
								{ capturedAt: new Date(t0).toISOString(), usedPercent: 42 },
							],
						},
					],
				},
			}),
		);
		writeFileSync(
			path.join(historyDir, "codex.json"),
			JSON.stringify({
				preferredAccountKey: "__unscoped__",
				unscoped: [],
				accounts: {
					"codex:v1:provider-account:33333333-3333-4333-8333-333333333333": [
						{
							name: "weekly",
							entries: [
								{ capturedAt: new Date(t0).toISOString(), usedPercent: 18 },
							],
						},
					],
				},
			}),
		);

		try {
			expect(importCodexBar(db, root, t0)).toEqual({
				inserted: 2,
				duplicates: 0,
				skipped: 0,
			});

			const claudeSeries = readQuotaHistory(db, {
				providerId: "claude",
				includeImports: true,
				from: 0,
				until: t0 + 1000,
			});
			expect(claudeSeries[0]?.points.map((p) => p.usedPercent)).toEqual([42]);

			const codexAccounts = db
				.query<{ account_key: string }, []>(
					"SELECT DISTINCT account_key FROM codexbar_history WHERE provider_id = 'codex'",
				)
				.all()
				.map((r) => r.account_key);
			expect(codexAccounts).toEqual(["33333333-3333-4333-8333-333333333333"]);
		} finally {
			db.close();
		}
	});

	test("filters superseded Antigravity fallback observations before candidate checks and caches logic version per DB", () => {
		const db = openStoreDatabase(
			path.join(makeDir("ag-superseded-db"), "store.sqlite"),
		);
		const root = makeDir("ag-superseded-root");
		const historyDir = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(historyDir, { recursive: true });
		const t0 = Date.parse("2026-12-10T10:00:00Z");

		writeFileSync(
			path.join(historyDir, "antigravity.json"),
			JSON.stringify({
				unscoped: [
					{
						name: "antigravityGemini",
						entries: [
							{ capturedAt: new Date(t0).toISOString(), usedPercent: 35 },
						],
					},
				],
			}),
		);

		try {
			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "antigravity",
					accountKey: "default",
					fetchedAt: t0,
					windows: [
						makeWindow({
							id: "antigravity-quota-summary-gemini-5h",
							label: "Gemini 5-hour",
							usedPercent: 12,
							windowMinutes: 300,
						}),
					],
				}),
			]);

			// Only superseded Antigravity observations exist while native summary exists -> CodexBarNotFoundError cleanly before transaction.
			expect(() => importCodexBar(db, root, t0)).toThrow(CodexBarNotFoundError);

			// Adding a valid provider alongside superseded Antigravity observations succeeds and commits.
			writeFileSync(
				path.join(historyDir, "claude.json"),
				JSON.stringify({
					unscoped: [
						{
							name: "session",
							entries: [
								{ capturedAt: new Date(t0).toISOString(), usedPercent: 19 },
							],
						},
					],
				}),
			);
			expect(importCodexBar(db, root, t0)).toEqual({
				inserted: 1,
				duplicates: 0,
				skipped: 0,
			});

			// Repeated reads work via WeakSet cache, while clearCodexBarHistory resets the cache.
			expect(getCodexBarImportStatus(db).totalPoints).toBe(1);
			expect(getCodexBarImportStatus(db).totalPoints).toBe(1);

			expect(clearCodexBarHistory(db)).toEqual({
				deletedPoints: 1,
				clearedProviders: 1,
			});

			// After clear, re-inserting a legacy backfill row with downgraded version reconciles reliably on read.
			db.query("INSERT INTO codexbar_history VALUES (?,?,?,?,?,?,?,?,?)").run(
				"claude",
				"codexbar-unscoped",
				"five_hour",
				"5-hour session",
				t0,
				22,
				null,
				"usage_history:backfill",
				t0,
			);
			writeSetting(db, CODEXBAR_IMPORT_LOGIC_VERSION_KEY, "1");
			const healedStatus = getCodexBarImportStatus(db);
			expect(healedStatus.totalPoints).toBe(0);
			expect(readSetting(db, CODEXBAR_IMPORT_LOGIC_VERSION_KEY)).toBe(
				String(CODEXBAR_IMPORT_LOGIC_VERSION),
			);
		} finally {
			db.close();
		}
	});
});
