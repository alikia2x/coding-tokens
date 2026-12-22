import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { QuotaProviderConfig, QuotaProviderSnapshot } from "@shared/types";
import { openStoreDatabase } from "../../../server/data/database";
import {
	insertQuotaSnapshots,
	pruneQuotaSnapshots,
} from "../../../server/data/quota-db";
import {
	computeQuotaValuePayload,
	QUOTA_VALUE_LOGIC_VERSION,
	QUOTA_VALUE_LOGIC_VERSION_KEY,
	queryQuotaCycleSessions,
	queryQuotaValueCycles,
} from "../../../server/data/quota-value";
import {
	openSqliteDatabase,
	type SqliteDatabase,
} from "../../../src/platform/sqlite-driver";

const HOUR_MS = 3_600_000;

function createTestDb(): SqliteDatabase {
	const db = openSqliteDatabase(":memory:");
	db.exec(`
		CREATE TABLE usage_records (
			harness TEXT NOT NULL,
			session_id TEXT NOT NULL,
			message_id TEXT NOT NULL,
			model TEXT NOT NULL,
			timestamp INTEGER,
			input_tokens INTEGER NOT NULL DEFAULT 0,
			output_tokens INTEGER NOT NULL DEFAULT 0,
			cache_read_tokens INTEGER NOT NULL DEFAULT 0,
			cache_write_tokens INTEGER NOT NULL DEFAULT 0,
			cost_usd REAL,
			PRIMARY KEY (harness, session_id, message_id)
		);
		CREATE TABLE quota_snapshots (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			provider_id TEXT NOT NULL,
			account_key TEXT NOT NULL,
			credential_status TEXT NOT NULL,
			fetch_status TEXT NOT NULL,
			auth_source TEXT NOT NULL,
			plan_name TEXT,
			account_label TEXT,
			primary_used_percent REAL,
			secondary_used_percent REAL,
			primary_resets_at INTEGER,
			secondary_resets_at INTEGER,
			windows_json TEXT NOT NULL,
			extra_usage_json TEXT,
			reset_credits_count INTEGER,
			reset_credits_json TEXT,
			error_code TEXT,
			error_message TEXT,
			fetched_at INTEGER NOT NULL
		);
	`);
	return db;
}

describe("computeQuotaValuePayload persistence and pricing", () => {
	test("persists cycle observations so history survives snapshot pruning and honors price overrides", () => {
		const db = createTestDb();
		const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0);
		const cycleStart = nowMs - 6 * HOUR_MS;
		const resetsAt = cycleStart + 5 * HOUR_MS;

		db.query(
			`INSERT INTO usage_records (harness, session_id, message_id, model, timestamp, input_tokens, output_tokens, cost_usd)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			"codex",
			"sess-1",
			"msg-1",
			"gpt-5",
			cycleStart + HOUR_MS,
			500_000,
			100_000,
			10,
		);

		const snap1: QuotaProviderSnapshot = {
			providerId: "codex",
			accountKey: "acct-1",
			displayName: "Codex",
			harnessId: "codex",
			credentialStatus: "valid",
			fetchStatus: "ok",
			authSource: "credential_file",
			planName: "plus",
			accountLabel: "user@example.com",
			windows: [
				{
					id: "secondary",
					label: "Weekly",
					usedPercent: 0,
					remainingPercent: 100,
					windowMinutes: 10_080,
					resetsAt,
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
			fetchedAt: cycleStart + 5 * 60_000,
			lastValidAt: cycleStart + 5 * 60_000,
			stale: false,
		};
		const baseWindow = snap1.windows[0];
		if (!baseWindow) {
			throw new Error("Expected initial window");
		}
		const snap2: QuotaProviderSnapshot = {
			...snap1,
			windows: [
				{
					...baseWindow,
					usedPercent: 20,
					remainingPercent: 80,
				},
			],
			fetchedAt: cycleStart + 2 * HOUR_MS,
			lastValidAt: cycleStart + 2 * HOUR_MS,
		};

		insertQuotaSnapshots(db, [snap1, snap2]);

		const defaultConfigs: QuotaProviderConfig[] = [
			{
				providerId: "codex",
				enabled: true,
				hasManualKey: false,
				monthlyPriceUsd: null,
			},
		];

		const first = computeQuotaValuePayload(db, [snap2], defaultConfigs, {
			nowMs,
		});
		expect(first.providers).toHaveLength(1);
		const codex = first.providers[0];
		if (!codex) throw new Error("Expected codex report");
		// $10 for 20% weekly => $50/wk => $50 * (30/7) ≈ $214.29/mo => / $20 ≈ 10.71x
		expect(codex.monthlyPriceUsd).toBe(20);
		expect(codex.windows[0]?.estimatedCapacityUsd).toBeCloseTo(50, 3);
		expect(codex.planMultiplier).toBeCloseTo((50 * (30 / 7)) / 20, 2);
		expect(codex.realizedMultiplier).toBeCloseTo(0.5, 3);

		expect(codex?.history[0]?.dominantModel).toBe("gpt-5");

		// Prune all raw quota snapshots; persisted observation should still survive!
		pruneQuotaSnapshots(db, nowMs + HOUR_MS);

		const overrideConfigs: QuotaProviderConfig[] = [
			{
				providerId: "codex",
				enabled: true,
				hasManualKey: false,
				monthlyPriceUsd: 10,
			},
		];
		const afterPrune = computeQuotaValuePayload(db, [snap2], overrideConfigs, {
			nowMs,
		});
		const codexAfter = afterPrune.providers[0];
		if (!codexAfter) throw new Error("Expected codex report after prune");
		expect(codexAfter.totalObservations).toBe(1);
		expect(codexAfter.history[0]?.dominantModel).toBe("gpt-5");
		expect(codexAfter.monthlyPriceUsd).toBe(10);
		expect(codexAfter.priceSource).toBe("user");
		expect(codexAfter.planMultiplier).toBeCloseTo((50 * (30 / 7)) / 10, 2);
		expect(codexAfter.realizedMultiplier).toBeCloseTo(1, 3);
	});

	test("attributes opencode-go and commandcode records across harnesses without cross-contamination and resolves history planName fallback", () => {
		const db = openSqliteDatabase(":memory:");
		db.exec(`
			CREATE TABLE usage_records (
				harness TEXT NOT NULL,
				session_id TEXT NOT NULL,
				message_id TEXT NOT NULL,
				model TEXT NOT NULL,
				raw_model TEXT,
				pricing_model TEXT,
				timestamp INTEGER,
				input_tokens INTEGER NOT NULL DEFAULT 0,
				output_tokens INTEGER NOT NULL DEFAULT 0,
				cache_read_tokens INTEGER NOT NULL DEFAULT 0,
				cache_write_tokens INTEGER NOT NULL DEFAULT 0,
				cost_usd REAL,
				PRIMARY KEY (harness, session_id, message_id)
			);
			CREATE TABLE quota_snapshots (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				provider_id TEXT NOT NULL,
				account_key TEXT NOT NULL,
				credential_status TEXT NOT NULL,
				fetch_status TEXT NOT NULL,
				auth_source TEXT NOT NULL,
				plan_name TEXT,
				account_label TEXT,
				primary_used_percent REAL,
				secondary_used_percent REAL,
				primary_resets_at INTEGER,
				secondary_resets_at INTEGER,
				windows_json TEXT NOT NULL,
				extra_usage_json TEXT,
				reset_credits_count INTEGER,
				reset_credits_json TEXT,
				error_code TEXT,
				error_message TEXT,
				fetched_at INTEGER NOT NULL
			);
		`);

		const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0);
		const insertUsage = db.prepare(
			`INSERT INTO usage_records (
				harness, session_id, message_id, model, raw_model, pricing_model,
				timestamp, input_tokens, output_tokens, cost_usd
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);

		// opencode harness has mixed providers: opencode-go, commandcode, command-c, and unrelated chn-gemini
		insertUsage.run(
			"opencode",
			"s-og",
			"m1",
			"GLM 5.2",
			"opencode-go/glm-5.2",
			"opencode-go/glm-5.2",
			nowMs - 2 * HOUR_MS,
			1000,
			200,
			0.06,
		);
		insertUsage.run(
			"opencode",
			"s-cc1",
			"m2",
			"DeepSeek V4.1",
			"commandcode/deepseek/deepseek-v4.1",
			"commandcode/deepseek/deepseek-v4.1",
			nowMs - 2 * HOUR_MS,
			5000,
			1000,
			9.15,
		);
		insertUsage.run(
			"opencode",
			"s-cc2",
			"m3",
			"Minimax M4",
			"command-c/minimax-m4",
			"command-c/minimax-m4",
			nowMs - 2 * HOUR_MS,
			4000,
			800,
			3.92,
		);
		insertUsage.run(
			"opencode",
			"s-other",
			"m4",
			"Gemini 3.8 Flash",
			"chn-gemini/gemini-3.8-flash",
			"chn-gemini/gemini-3.8-flash",
			nowMs - 2 * HOUR_MS,
			10000,
			2000,
			12.5,
		);
		// dsh harness using command-code prefix + native commandcode harness
		insertUsage.run(
			"dsh",
			"s-dsh",
			"m5",
			"DeepSeek V4.1 Flash",
			"command-code/deepseek/deepseek-v4.1-flash",
			"command-code/deepseek/deepseek-v4.1-flash",
			nowMs - HOUR_MS,
			3000,
			500,
			1.5,
		);
		insertUsage.run(
			"commandcode",
			"s-native",
			"m6",
			"DeepSeek V4.1 Flash",
			"deepseek/deepseek-v4.1-flash",
			null,
			nowMs - HOUR_MS,
			2000,
			400,
			2.4,
		);

		// Seed earlier opencode-go snapshot with planName="Go", while latest snapshot has planName=null
		const ogHistSnap: QuotaProviderSnapshot = {
			providerId: "opencode-go",
			accountKey: "default",
			displayName: "OpenCode Go",
			harnessId: "opencode",
			credentialStatus: "valid",
			fetchStatus: "ok",
			authSource: "credential_file",
			planName: "Go",
			accountLabel: null,
			windows: [
				{
					id: "monthly",
					label: "Monthly",
					usedPercent: 0,
					remainingPercent: 100,
					windowMinutes: 43_200,
					resetsAt: nowMs + 20 * 24 * HOUR_MS,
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
			fetchedAt: nowMs - 4 * HOUR_MS,
			lastValidAt: nowMs - 4 * HOUR_MS,
			stale: false,
		};
		insertQuotaSnapshots(db, [ogHistSnap]);

		const ogLatest: QuotaProviderSnapshot = {
			...ogHistSnap,
			fetchStatus: "error",
			planName: null,
			windows: [],
			fetchedAt: nowMs,
		};
		const ccLatest: QuotaProviderSnapshot = {
			providerId: "commandcode",
			accountKey: "default",
			displayName: "Command Code",
			harnessId: "commandcode",
			credentialStatus: "valid",
			fetchStatus: "ok",
			authSource: "credential_file",
			planName: "individual-goat",
			accountLabel: null,
			windows: [
				{
					id: "monthly_credits",
					label: "Monthly",
					usedPercent: 24.2,
					remainingPercent: 75.8,
					windowMinutes: 43_200,
					resetsAt: nowMs + 20 * 24 * HOUR_MS,
					resetDescription: null,
					usedAmount: 16.97,
					limitAmount: 70,
					unit: "USD",
					isPrimary: true,
					paceExpectedPercent: null,
				},
			],
			extraUsage: null,
			resetCreditsCount: null,
			errorCode: null,
			errorMessage: null,
			fetchedAt: nowMs,
			lastValidAt: nowMs,
			stale: false,
		};

		const payload = computeQuotaValuePayload(db, [ogLatest, ccLatest], [], {
			nowMs,
			periodDays: 30,
			historyDays: 90,
		});

		const og = payload.providers.find((p) => p.providerId === "opencode-go");
		expect(og).toBeDefined();
		expect(og?.actualUsageUsd).toBeCloseTo(0.06, 4);
		expect(og?.actualRequests).toBe(1);
		expect(og?.planName).toBe("Go");
		expect(og?.monthlyPriceUsd).toBe(10);

		const cc = payload.providers.find((p) => p.providerId === "commandcode");
		expect(cc).toBeDefined();
		expect(cc?.actualUsageUsd).toBeCloseTo(9.15 + 3.92 + 1.5 + 2.4, 4);
		expect(cc?.actualRequests).toBe(4);
		expect(cc?.monthlyPriceUsd).toBe(10);
		expect(cc?.estimatedMonthlyCapacityUsd).toBe(70);
		expect(cc?.planMultiplier).toBeCloseTo(7, 4);
	});

	test("v12 migration purges stale quota_capacity_observations while preserving snapshots and usage_records", () => {
		const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ct-v12-migration-"));
		try {
			const dbPath = path.join(tmpDir, "legacy-v11.sqlite");
			const seed = openStoreDatabase(dbPath);
			seed.exec(`
				CREATE TABLE IF NOT EXISTS quota_capacity_observations (
					provider_id TEXT NOT NULL,
					account_key TEXT NOT NULL,
					window_id TEXT NOT NULL,
					resets_at_bucket INTEGER NOT NULL,
					resets_at INTEGER NOT NULL,
					window_label TEXT NOT NULL,
					window_minutes INTEGER NOT NULL,
					pool_key TEXT NOT NULL,
					cycle_start_ms INTEGER NOT NULL,
					cycle_end_ms INTEGER NOT NULL,
					start_percent REAL NOT NULL,
					end_percent REAL NOT NULL,
					delta_percent REAL NOT NULL,
					usage_usd REAL NOT NULL,
					tokens INTEGER NOT NULL,
					requests INTEGER NOT NULL,
					sessions INTEGER NOT NULL,
					priced_record_ratio REAL NOT NULL,
					implied_capacity_usd REAL NOT NULL,
					implied_capacity_tokens REAL NOT NULL,
					implied_capacity_requests REAL NOT NULL,
					implied_capacity_sessions REAL NOT NULL,
					updated_at INTEGER NOT NULL,
					PRIMARY KEY (provider_id, account_key, window_id, resets_at_bucket)
				);
				INSERT INTO quota_capacity_observations VALUES (
					'antigravity', 'default', 'antigravity-quota-summary-gemini-5h',
					100, 100000, 'Gemini 5-hour', 300, 'gemini', 1000, 90000,
					0, 10, 10, 50, 1000, 10, 1, 1, 500, 10000, 100, 10, 90000
				);
				INSERT INTO usage_records (
					harness, session_id, message_id, model, timestamp, input_tokens, output_tokens, cost_usd
				) VALUES ('codex', 's1', 'm1', 'gpt-5', 1740000000000, 100, 50, 0.25);
				PRAGMA user_version = 11;
			`);
			seed.exec("PRAGMA journal_mode = DELETE;");
			seed.close();

			const migrated = openStoreDatabase(dbPath);
			try {
				const version = migrated
					.query<{ user_version: number }, []>("PRAGMA user_version")
					.get()?.user_version;
				expect(version).toBe(15);

				const cols = new Set(
					migrated
						.query<{ name: string }, []>(
							"PRAGMA table_info(quota_capacity_observations)",
						)
						.all()
						.map((r) => r.name),
				);
				expect(cols.has("dominant_model")).toBe(true);
				expect(cols.has("models_json")).toBe(true);

				const obsCount = migrated
					.query<{ c: number }, []>(
						"SELECT COUNT(*) AS c FROM quota_capacity_observations",
					)
					.get()?.c;
				expect(obsCount).toBe(0);

				const usageCount = migrated
					.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM usage_records")
					.get()?.c;
				expect(usageCount).toBe(1);
			} finally {
				migrated.close();
			}
		} finally {
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("persists token-weighted pricedRecordRatio and dominantModel across v12->v13 migration and readonly fallback", () => {
		const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ct-v13-migration-"));
		try {
			const dbPath = path.join(tmpDir, "legacy-v12.sqlite");
			const seed = openStoreDatabase(dbPath);
			seed.exec(`
				DROP TABLE IF EXISTS quota_capacity_observations;
				CREATE TABLE quota_capacity_observations (
					provider_id TEXT NOT NULL,
					account_key TEXT NOT NULL,
					window_id TEXT NOT NULL,
					resets_at_bucket INTEGER NOT NULL,
					resets_at INTEGER NOT NULL,
					window_label TEXT NOT NULL,
					window_minutes INTEGER NOT NULL,
					pool_key TEXT NOT NULL,
					cycle_start_ms INTEGER NOT NULL,
					cycle_end_ms INTEGER NOT NULL,
					start_percent REAL NOT NULL,
					end_percent REAL NOT NULL,
					delta_percent REAL NOT NULL,
					usage_usd REAL NOT NULL,
					tokens INTEGER NOT NULL,
					requests INTEGER NOT NULL,
					sessions INTEGER NOT NULL,
					priced_record_ratio REAL NOT NULL,
					implied_capacity_usd REAL NOT NULL,
					implied_capacity_tokens REAL NOT NULL,
					implied_capacity_requests REAL NOT NULL,
					implied_capacity_sessions REAL NOT NULL,
					updated_at INTEGER NOT NULL,
					PRIMARY KEY (provider_id, account_key, window_id, resets_at_bucket)
				);
				INSERT INTO quota_capacity_observations VALUES (
					'codex', 'default', 'secondary', 100, 100000, 'Weekly', 10080, 'default',
					1000, 90000, 0, 20, 20, 10, 1000, 10, 1, 0.5, 50, 5000, 50, 5, 90000
				);
				PRAGMA user_version = 12;
			`);
			seed.exec("PRAGMA journal_mode = DELETE;");
			seed.close();

			const migrated = openStoreDatabase(dbPath);
			try {
				const version = migrated
					.query<{ user_version: number }, []>("PRAGMA user_version")
					.get()?.user_version;
				expect(version).toBe(15);

				const cols = new Set(
					migrated
						.query<{ name: string }, []>(
							"PRAGMA table_info(quota_capacity_observations)",
						)
						.all()
						.map((r) => r.name),
				);
				expect(cols.has("dominant_model")).toBe(true);
				expect(cols.has("models_json")).toBe(true);

				const obsCount = migrated
					.query<{ c: number }, []>(
						"SELECT COUNT(*) AS c FROM quota_capacity_observations",
					)
					.get()?.c;
				expect(obsCount).toBe(0);
			} finally {
				migrated.close();
			}
		} finally {
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("stale QUOTA_VALUE_LOGIC_VERSION automatically purges cached observations and updates settings", () => {
		const db = createTestDb();
		const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0);
		db.exec(`
			CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
			CREATE TABLE quota_capacity_observations (
				provider_id TEXT NOT NULL,
				account_key TEXT NOT NULL,
				window_id TEXT NOT NULL,
				resets_at_bucket INTEGER NOT NULL,
				resets_at INTEGER NOT NULL,
				window_label TEXT NOT NULL,
				window_minutes INTEGER NOT NULL,
				pool_key TEXT NOT NULL,
				cycle_start_ms INTEGER NOT NULL,
				cycle_end_ms INTEGER NOT NULL,
				start_percent REAL NOT NULL,
				end_percent REAL NOT NULL,
				delta_percent REAL NOT NULL,
				usage_usd REAL NOT NULL,
				tokens INTEGER NOT NULL,
				requests INTEGER NOT NULL,
				sessions INTEGER NOT NULL,
				priced_record_ratio REAL NOT NULL,
				dominant_model TEXT,
				implied_capacity_usd REAL NOT NULL,
				implied_capacity_tokens REAL NOT NULL,
				implied_capacity_requests REAL NOT NULL,
				implied_capacity_sessions REAL NOT NULL,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (provider_id, account_key, window_id, resets_at_bucket)
			);
			INSERT INTO quota_capacity_observations VALUES (
				'codex', 'default', 'secondary', 100, 100000, 'Weekly', 10080, 'default',
				1000, 90000, 0, 20, 20, 10, 1000, 10, 1, 1, 'gpt-5', 50, 5000, 50, 5, 90000
			);
		`);
		db.query("INSERT INTO settings (key, value) VALUES (?, ?)").run(
			QUOTA_VALUE_LOGIC_VERSION_KEY,
			"1",
		);

		computeQuotaValuePayload(db, [], [], { nowMs });

		expect(
			db
				.query<{ c: number }, []>(
					"SELECT COUNT(*) AS c FROM quota_capacity_observations",
				)
				.get()?.c,
		).toBe(0);
		expect(
			db
				.query<{ value: string }, [string]>(
					"SELECT value FROM settings WHERE key = ?",
				)
				.get(QUOTA_VALUE_LOGIC_VERSION_KEY)?.value,
		).toBe(String(QUOTA_VALUE_LOGIC_VERSION));
	});

	test("readonly DB skips stale quota_capacity_observations when version is missing or older, and rethrows non-readonly errors", () => {
		const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ct-qv-readonly-"));
		try {
			const dbPath = path.join(tmpDir, "readonly-stale.sqlite");
			const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0);
			const cycleStart = nowMs - 6 * HOUR_MS;
			const resetsAt = cycleStart + 5 * HOUR_MS;

			const seed = openStoreDatabase(dbPath);
			seed.exec(`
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
			seed
				.query(
					`INSERT INTO usage_records (harness, session_id, message_id, model, timestamp, input_tokens, output_tokens, cost_usd)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					"codex",
					"sess-ro",
					"msg-ro",
					"gpt-5",
					cycleStart + HOUR_MS,
					500_000,
					100_000,
					10,
				);

			const snap1: QuotaProviderSnapshot = {
				providerId: "codex",
				accountKey: "acct-ro",
				displayName: "Codex",
				harnessId: "codex",
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource: "credential_file",
				planName: "plus",
				accountLabel: "user@example.com",
				windows: [
					{
						id: "secondary",
						label: "Weekly",
						usedPercent: 0,
						remainingPercent: 100,
						windowMinutes: 10_080,
						resetsAt,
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
				fetchedAt: cycleStart + 5 * 60_000,
				lastValidAt: cycleStart + 5 * 60_000,
				stale: false,
			};
			const baseWindow = snap1.windows[0];
			if (!baseWindow) throw new Error("Expected baseWindow");
			const snap2: QuotaProviderSnapshot = {
				...snap1,
				windows: [{ ...baseWindow, usedPercent: 20, remainingPercent: 80 }],
				fetchedAt: cycleStart + 2 * HOUR_MS,
				lastValidAt: cycleStart + 2 * HOUR_MS,
			};
			insertQuotaSnapshots(seed, [snap1, snap2]);

			// Insert an obviously bogus stale persisted observation with an older version (1)
			const bogusBucket = Math.round((resetsAt - 10 * HOUR_MS) / 300_000);
			seed.exec(`
				INSERT INTO quota_capacity_observations VALUES (
					'codex', 'acct-ro', 'secondary', ${bogusBucket}, ${resetsAt - 10 * HOUR_MS},
					'Weekly', 10080, 'default', ${cycleStart - 10 * HOUR_MS}, ${cycleStart - 8 * HOUR_MS},
					0, 10, 10, 9999, 1000, 1, 1, 1, 'gpt-5', 99999, 10000, 10, 10, ${cycleStart - 8 * HOUR_MS}
				);
				INSERT OR REPLACE INTO settings (key, value) VALUES ('${QUOTA_VALUE_LOGIC_VERSION_KEY}', '1');
			`);
			seed.exec("PRAGMA journal_mode = DELETE;");
			seed.close();

			const roDb = openSqliteDatabase(dbPath, { readonly: true });
			try {
				const payload = computeQuotaValuePayload(roDb, [snap2], [], { nowMs });
				const codex = payload.providers[0];
				// Must ignore stale 99999 observation and recompute from snapshots ($10 / 20% = $50).
				expect(codex?.totalObservations).toBe(1);
				expect(codex?.windows[0]?.estimatedCapacityUsd).toBeCloseTo(50, 3);
			} finally {
				roDb.close();
			}

			// Missing version key on readonly DB also ignores stale persisted observations.
			const writable = openStoreDatabase(dbPath);
			writable
				.query("DELETE FROM settings WHERE key = ?")
				.run(QUOTA_VALUE_LOGIC_VERSION_KEY);
			writable.exec("PRAGMA journal_mode = DELETE;");
			writable.close();

			const roMissingVersion = openSqliteDatabase(dbPath, { readonly: true });
			try {
				const payload = computeQuotaValuePayload(
					roMissingVersion,
					[snap2],
					[],
					{ nowMs },
				);
				const codex = payload.providers[0];
				expect(codex?.totalObservations).toBe(1);
				expect(codex?.windows[0]?.estimatedCapacityUsd).toBeCloseTo(50, 3);
			} finally {
				roMissingVersion.close();
			}

			// Non-readonly unexpected errors (such as a closed DB) are rethrown, not swallowed.
			const closedDb = createTestDb();
			closedDb.close();
			expect(() =>
				computeQuotaValuePayload(closedDb, [], [], { nowMs }),
			).toThrow();
		} finally {
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("persists models_json and queries cycles and cycle sessions joined with session_catalog", () => {
		const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ct-qv-cycles-"));
		try {
			const dbPath = path.join(tmpDir, "cycles.sqlite");
			const db = openStoreDatabase(dbPath);
			try {
				const nowMs = Date.UTC(2026, 9, 10, 12, 0, 0);
				const cycleStart = nowMs - 6 * HOUR_MS;
				const resetsAt = cycleStart + 5 * HOUR_MS;

				db.query(
					`INSERT INTO session_catalog (harness, session_id, title, cwd, started_at, is_subagent, is_review, has_transcript)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				).run(
					"codex",
					"sess-alpha",
					"Implement Ridge solver",
					"/repo/coding-tokens",
					cycleStart,
					0,
					0,
					1,
				);

				const insertUsage = db.prepare(
					`INSERT INTO usage_records (harness, session_id, message_id, model, timestamp, input_tokens, output_tokens, cost_usd)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				);
				insertUsage.run(
					"codex",
					"sess-alpha",
					"m1",
					"GPT-6.1 Sol",
					cycleStart + 30 * 60_000,
					400_000,
					100_000,
					8,
				);
				insertUsage.run(
					"codex",
					"sess-beta",
					"m2",
					"GPT-6.3 Astra",
					cycleStart + 90 * 60_000,
					300_000,
					50_000,
					4,
				);

				const snap0: QuotaProviderSnapshot = {
					providerId: "codex",
					accountKey: "acct-1",
					displayName: "Codex",
					harnessId: "codex",
					credentialStatus: "valid",
					fetchStatus: "ok",
					authSource: "credential_file",
					planName: "plus",
					accountLabel: null,
					windows: [
						{
							id: "primary",
							label: "5-hour session",
							poolKey: "default",
							poolLabel: "Codex",
							isSubWindow: false,
							usedPercent: 0,
							remainingPercent: 100,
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
					fetchedAt: cycleStart + 5 * 60_000,
					lastValidAt: cycleStart + 5 * 60_000,
					stale: false,
				};
				const win0 = snap0.windows[0];
				if (!win0) throw new Error("Expected window");
				const snap1: QuotaProviderSnapshot = {
					...snap0,
					windows: [{ ...win0, usedPercent: 60, remainingPercent: 40 }],
					fetchedAt: cycleStart + 2 * HOUR_MS,
					lastValidAt: cycleStart + 2 * HOUR_MS,
				};
				insertQuotaSnapshots(db, [snap0, snap1]);

				const cycles = queryQuotaValueCycles(db, [snap1], [], {
					providerId: "codex",
					pool: "default",
					windowType: "five_hour",
					model: "GPT-6.3 Astra",
					nowMs,
				});
				expect(cycles.total).toBe(1);
				expect(cycles.cycles[0]?.models).toHaveLength(2);
				expect(cycles.cycles[0]?.isClean).toBe(true);

				// Prune snapshots; persisted models_json must still allow cycle queries!
				pruneQuotaSnapshots(db, nowMs + HOUR_MS);
				const cyclesAfterPrune = queryQuotaValueCycles(db, [snap1], [], {
					providerId: "codex",
					nowMs,
				});
				expect(cyclesAfterPrune.total).toBe(1);
				expect(cyclesAfterPrune.cycles[0]?.models[0]?.model).toBe(
					"GPT-6.1 Sol",
				);

				const c0 = cyclesAfterPrune.cycles[0];
				if (!c0) throw new Error("Expected cycle");
				const sessPayload = queryQuotaCycleSessions(db, {
					providerId: "codex",
					poolKey: c0.poolKey,
					startMs: c0.cycleStartMs,
					endMs: c0.cycleEndMs,
				});
				expect(sessPayload.sessions).toHaveLength(2);
				expect(sessPayload.sessions[0]?.sessionId).toBe("sess-alpha");
				expect(sessPayload.sessions[0]?.title).toBe("Implement Ridge solver");
				expect(sessPayload.sessions[0]?.hasTranscript).toBe(true);
				expect(sessPayload.sessions[0]?.projectName).toBe("coding-tokens");
				expect(sessPayload.sessions[1]?.sessionId).toBe("sess-beta");
				expect(sessPayload.sessions[1]?.title).toBe("Untitled session");
			} finally {
				db.close();
			}
		} finally {
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("supports accountKey filtering, multi-provider providerIds without 500 truncation, explicit disabled providerId, and trimmed session models", () => {
		const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ct-qv-filters-"));
		try {
			const dbPath = path.join(tmpDir, "filters.sqlite");
			const db = openStoreDatabase(dbPath);
			try {
				const nowMs = Date.UTC(2026, 9, 20, 12, 0, 0);
				const cycleStart = nowMs - 4 * HOUR_MS;
				const resetsAt = cycleStart + 5 * HOUR_MS;

				const insertUsage = db.prepare(
					`INSERT INTO usage_records (harness, session_id, message_id, model, timestamp, input_tokens, output_tokens, cost_usd)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				);
				insertUsage.run(
					"codex",
					"sess-trim",
					"m1",
					"  GPT-6.1 Sol  ",
					cycleStart + 30 * 60_000,
					200_000,
					50_000,
					5,
				);
				insertUsage.run(
					"antigravity",
					"sess-ag",
					"m2",
					"Gemini 4 Hydrogen",
					cycleStart + 45 * 60_000,
					200_000,
					50_000,
					10,
				);

				const makeSnap = (
					providerId: "codex" | "antigravity" | "claude",
					harnessId: "codex" | "antigravity" | "claude",
					accountKey: string,
					windowId: string,
					fetchedAt: number,
					usedPercent: number,
					winReset = resetsAt,
				): QuotaProviderSnapshot => ({
					providerId,
					accountKey,
					displayName: providerId,
					harnessId,
					credentialStatus: "valid",
					fetchStatus: "ok",
					authSource: "credential_file",
					planName: null,
					accountLabel: null,
					windows: [
						{
							id: windowId,
							label: windowId,
							usedPercent,
							remainingPercent: 100 - usedPercent,
							windowMinutes: 300,
							resetsAt: winReset,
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

				const codexAcct1Start = makeSnap(
					"codex",
					"codex",
					"acct-1",
					"primary",
					cycleStart + 5 * 60_000,
					0,
				);
				const codexAcct1End = makeSnap(
					"codex",
					"codex",
					"acct-1",
					"primary",
					cycleStart + 2 * HOUR_MS,
					50,
				);
				const codexAcct2Start = makeSnap(
					"codex",
					"codex",
					"acct-2",
					"primary",
					cycleStart + 5 * 60_000,
					0,
				);
				const codexAcct2End = makeSnap(
					"codex",
					"codex",
					"acct-2",
					"primary",
					cycleStart + 2 * HOUR_MS,
					25,
				);
				const agStart = makeSnap(
					"antigravity",
					"antigravity",
					"ag-1",
					"antigravity-quota-summary-gemini-5h",
					cycleStart + 5 * 60_000,
					0,
				);
				const agEnd = makeSnap(
					"antigravity",
					"antigravity",
					"ag-1",
					"antigravity-quota-summary-gemini-5h",
					cycleStart + 2 * HOUR_MS,
					20,
				);

				insertQuotaSnapshots(db, [
					codexAcct1Start,
					codexAcct1End,
					codexAcct2Start,
					codexAcct2End,
					agStart,
					agEnd,
				]);

				// Ensure quota_capacity_observations table exists before seeding >500 claude observations.
				const claudeSnap = makeSnap(
					"claude",
					"claude",
					"default",
					"five_hour",
					nowMs,
					10,
				);
				computeQuotaValuePayload(
					db,
					[codexAcct1End, codexAcct2End, agEnd],
					[],
					{ nowMs },
				);
				db.query(
					"INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
				).run(QUOTA_VALUE_LOGIC_VERSION_KEY, String(QUOTA_VALUE_LOGIC_VERSION));

				const insertObs = db.prepare(
					`INSERT INTO quota_capacity_observations (
						provider_id, account_key, window_id, resets_at_bucket, resets_at,
						window_label, window_minutes, pool_key, cycle_start_ms, cycle_end_ms,
						start_percent, end_percent, delta_percent, usage_usd, tokens, requests, sessions,
						priced_record_ratio, dominant_model, models_json,
						implied_capacity_usd, implied_capacity_tokens, implied_capacity_requests, implied_capacity_sessions, updated_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				);
				for (let i = 0; i < 520; i++) {
					const endMs = nowMs - (i + 1) * 60_000;
					const resetMs = endMs + 5 * HOUR_MS;
					const bucket = Math.round(resetMs / 300_000) + i * 10;
					insertObs.run(
						"claude",
						"default",
						"five_hour",
						bucket,
						resetMs,
						"5-hour",
						300,
						"default",
						endMs - HOUR_MS,
						endMs,
						0,
						20,
						20,
						10,
						100_000,
						5,
						1,
						1,
						"Claude Sonnet 5.5",
						"[]",
						50,
						500_000,
						25,
						5,
						nowMs,
					);
				}

				const allSnaps = [codexAcct1End, codexAcct2End, agEnd, claudeSnap];

				// 1. accountKey filtering isolates acct-1 vs acct-2
				const acct2Only = queryQuotaValueCycles(db, allSnaps, [], {
					providerId: "codex",
					accountKey: "acct-2",
					nowMs,
				});
				expect(acct2Only.total).toBe(1);
				expect(acct2Only.cycles[0]?.accountKey).toBe("acct-2");

				// 2. providerIds filters before limit, avoiding 500-row claude truncation
				const multiProvider = queryQuotaValueCycles(db, allSnaps, [], {
					providerIds: ["codex", "antigravity"],
					limit: 10,
					nowMs,
				});
				expect(multiProvider.total).toBe(3);
				expect(
					multiProvider.cycles.every(
						(c) => c.providerId === "codex" || c.providerId === "antigravity",
					),
				).toBe(true);

				// 3. computeQuotaValuePayload honors explicit providerId even when config enabled=false
				const disabledConfigs: QuotaProviderConfig[] = [
					{
						providerId: "codex",
						enabled: false,
						hasManualKey: false,
						monthlyPriceUsd: null,
					},
				];
				const disabledAll = computeQuotaValuePayload(
					db,
					[codexAcct1End],
					disabledConfigs,
					{ nowMs },
				);
				expect(disabledAll.providers).toHaveLength(0);

				const explicitDisabled = computeQuotaValuePayload(
					db,
					[codexAcct1End],
					disabledConfigs,
					{ providerId: "codex", nowMs },
				);
				expect(explicitDisabled.providers).toHaveLength(1);
				expect(explicitDisabled.providers[0]?.providerId).toBe("codex");

				// 4. queryQuotaCycleSessions trims row.model cleanly
				const sessTrimmed = queryQuotaCycleSessions(db, {
					providerId: "codex",
					poolKey: "default",
					startMs: cycleStart,
					endMs: cycleStart + 2 * HOUR_MS,
					model: "GPT-6.1 Sol",
				});
				expect(sessTrimmed.sessions).toHaveLength(1);
				expect(sessTrimmed.sessions[0]?.models[0]?.model).toBe("GPT-6.1 Sol");
			} finally {
				db.close();
			}
		} finally {
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
