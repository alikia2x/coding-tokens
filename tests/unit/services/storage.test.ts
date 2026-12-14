import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { UsageRecord } from "@shared/types";
import {
	openStoreDatabase,
	readHarnessRecords,
	readSessionMessages,
	readSessionTexts,
	readSetting,
	readSettingRows,
	readSourceState,
	replaceHarnessMessages,
	replaceHarnessRecords,
	replaceHarnessTexts,
	resolveDatabasePath,
	type SourceStateRow,
	writeSetting,
} from "../../../server/data/database";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";

describe("Services: StorageService & SQLite Persistence (Feature 7)", () => {
	const tmpDir = path.join(
		os.tmpdir(),
		`ct-unit-storage-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
	);

	function makeTempDbPath(name: string): string {
		return path.join(tmpDir, `${name}.db`);
	}

	const sampleState: SourceStateRow = {
		fingerprint: "fp-123456",
		indexedAt: 1700000000000,
		available: 1,
		warnings: JSON.stringify(["Warning sample"]),
	};

	// =========================================================================
	// Tier 1: Happy Path Tests
	// =========================================================================

	test("F7-T1-01: Database schema initialization with WAL mode and expected tables", () => {
		const dbPath = makeTempDbPath("init-schema");
		const db = openStoreDatabase(dbPath);

		// Verify PRAGMA journal_mode = WAL
		const pragmaMode = db
			.query<{ journal_mode: string }, []>("PRAGMA journal_mode;")
			.get();
		expect(pragmaMode?.journal_mode.toLowerCase()).toBe("wal");

		// Verify tables in sqlite_master
		const tables = db
			.query<{ name: string }, []>(
				"SELECT name FROM sqlite_master WHERE type='table' ORDER BY name ASC;",
			)
			.all()
			.map((t) => t.name);

		expect(tables).toContain("usage_records");
		expect(tables).toContain("session_messages");
		expect(tables).toContain("session_texts");
		expect(tables).toContain("source_state");
		expect(tables).toContain("settings");

		db.close();
	});

	test("F7-T1-02: Batch insert and retrieval of UsageRecord entities", () => {
		const dbPath = makeTempDbPath("batch-insert");
		const db = openStoreDatabase(dbPath);

		const records: UsageRecord[] = [
			{
				harness: "codex",
				sessionId: "sess-1",
				messageId: "msg-1",
				turnId: "turn-1",
				isSubagent: false,
				cwd: "/projects/repo-1",
				model: "GPT-4o",
				timestamp: 1700000001000,
				inputTokens: 1000,
				outputTokens: 500,
				cacheReadTokens: 200,
				cacheWriteTokens: 100,
				reasoningTokens: 50,
				costUsd: 0.025,
				costEstimated: false,
			},
			{
				harness: "codex",
				sessionId: "sess-1",
				messageId: "msg-2",
				turnId: "turn-2",
				isSubagent: true,
				cwd: "/projects/repo-1",
				model: "GPT-4o",
				timestamp: 1700000002000,
				inputTokens: 2000,
				outputTokens: 800,
				cacheReadTokens: 400,
				cacheWriteTokens: 200,
				reasoningTokens: 100,
				costUsd: 0.05,
				costEstimated: true,
			},
		];

		replaceHarnessRecords(db, "codex", records, sampleState);

		const loaded = readHarnessRecords(db, "codex");
		expect(loaded.length).toBe(2);

		expect(loaded[0]?.sessionId).toBe("sess-1");
		expect(loaded[0]?.messageId).toBe("msg-1");
		expect(loaded[0]?.turnId).toBe("turn-1");
		expect(loaded[0]?.isSubagent).toBeUndefined(); // false is mapped to undefined
		expect(loaded[0]?.inputTokens).toBe(1000);
		expect(loaded[0]?.costUsd).toBe(0.025);

		expect(loaded[1]?.messageId).toBe("msg-2");
		expect(loaded[1]?.isSubagent).toBe(true);
		expect(loaded[1]?.costEstimated).toBe(true);

		db.close();
	});

	test("F7-T1-03: Atomic persistence of SourceState metadata", () => {
		const dbPath = makeTempDbPath("source-state");
		const db = openStoreDatabase(dbPath);

		replaceHarnessRecords(db, "dsh", [], sampleState);

		const state = readSourceState(db, "dsh");
		expect(state).toBeDefined();
		expect(state?.fingerprint).toBe("fp-123456");
		expect(state?.indexedAt).toBe(1700000000000);
		expect(state?.available).toBe(1);
		expect(JSON.parse(state?.warnings ?? "[]")).toEqual(["Warning sample"]);

		// Non-existent harness returns null
		expect(readSourceState(db, "opencode")).toBeNull();

		db.close();
	});

	test("F7-T1-04: Session message counts and full text body storage", () => {
		const dbPath = makeTempDbPath("messages-texts");
		const db = openStoreDatabase(dbPath);

		const messages = new Map<string, number>([
			["sess-a", 15],
			["sess-b", 42],
		]);
		replaceHarnessMessages(db, "opencode", messages);

		const readMessages = readSessionMessages(db);
		expect(readMessages.get("opencode:sess-a")).toBe(15);
		expect(readMessages.get("opencode:sess-b")).toBe(42);

		const texts = new Map<string, string>([
			["sess-a", "Full conversation transcript for session A"],
			["sess-b", "Transcript content for session B"],
		]);
		replaceHarnessTexts(db, "opencode", texts);

		const readTexts = readSessionTexts(db);
		expect(readTexts.get("opencode:sess-a")).toBe(
			"Full conversation transcript for session A",
		);
		expect(readTexts.get("opencode:sess-b")).toBe(
			"Transcript content for session B",
		);

		db.close();
	});

	test("F7-T1-05: Settings key-value storage and JSON roundtrip", () => {
		const dbPath = makeTempDbPath("settings");
		const db = openStoreDatabase(dbPath);

		const settingsData = {
			theme: "dark",
			currency: "USD",
			refreshIntervalMs: 5000,
		};
		writeSetting(db, "app_config", JSON.stringify(settingsData));
		writeSetting(db, "active_profile", "dev");

		expect(readSetting(db, "active_profile")).toBe("dev");
		expect(readSetting(db, "missing_key")).toBeNull();

		const loadedJson = readSetting(db, "app_config");
		expect(loadedJson).toBeDefined();
		expect(JSON.parse(loadedJson as string)).toEqual(settingsData);

		const allSettings = readSettingRows(db);
		expect(allSettings.active_profile).toBe("dev");
		expect(allSettings.app_config).toBe(JSON.stringify(settingsData));

		db.close();
	});

	// =========================================================================
	// Tier 2: Boundary & Robustness Cases
	// =========================================================================

	test("F7-T2-01: Atomic transaction rollback on mid-batch failure", () => {
		const dbPath = makeTempDbPath("rollback");
		const db = openStoreDatabase(dbPath);

		// Seed initial record
		const initialRecord: UsageRecord = {
			harness: "codex",
			sessionId: "initial",
			messageId: "msg-init",
			cwd: null,
			model: "GPT-4o",
			timestamp: 1000,
			inputTokens: 100,
			outputTokens: 50,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			reasoningTokens: 0,
			costUsd: 0.001,
			costEstimated: false,
		};
		replaceHarnessRecords(db, "codex", [initialRecord], sampleState);
		expect(readHarnessRecords(db, "codex").length).toBe(1);

		// Execute failing transaction
		expect(() => {
			db.transaction(() => {
				db.prepare("DELETE FROM usage_records WHERE harness = ?").run("codex");
				// Force a syntax error / invalid table
				db.run("INSERT INTO non_existent_table VALUES (123);");
			})();
		}).toThrow();

		// Previous data should remain intact due to atomic rollback
		const recordsAfterFail = readHarnessRecords(db, "codex");
		expect(recordsAfterFail.length).toBe(1);
		expect(recordsAfterFail[0]?.sessionId).toBe("initial");

		db.close();
	});

	test("F7-T2-02: High-volume batch insert (5,000+ records) integrity", () => {
		const dbPath = makeTempDbPath("high-volume");
		const db = openStoreDatabase(dbPath);

		const count = 5000;
		const largeBatch: UsageRecord[] = [];
		for (let i = 0; i < count; i++) {
			largeBatch.push({
				harness: "opencode",
				sessionId: `session-${Math.floor(i / 10)}`,
				messageId: `msg-${i}`,
				cwd: null,
				model: "Claude 3.5 Sonnet",
				timestamp: 1700000000000 + i * 1000,
				inputTokens: 1000 + (i % 500),
				outputTokens: 200 + (i % 100),
				cacheReadTokens: 100,
				cacheWriteTokens: 50,
				reasoningTokens: 0,
				costUsd: 0.005,
				costEstimated: false,
			});
		}

		const startTime = performance.now();
		replaceHarnessRecords(db, "opencode", largeBatch, sampleState);
		const duration = performance.now() - startTime;

		// Verify high performance WAL transaction
		expect(duration).toBeLessThan(1000); // Well under 1s for 5,000 rows

		const loaded = readHarnessRecords(db, "opencode");
		expect(loaded.length).toBe(count);

		db.close();
	});

	test("F7-T2-03: Primary key conflict resolution updates existing row", () => {
		const dbPath = makeTempDbPath("pk-conflict");
		const db = openStoreDatabase(dbPath);

		const recordA: UsageRecord = {
			harness: "dsh",
			sessionId: "sess-shared",
			messageId: "msg-shared",
			cwd: null,
			model: "initial-model",
			timestamp: 1000,
			inputTokens: 100,
			outputTokens: 50,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			reasoningTokens: 0,
			costUsd: 0.001,
			costEstimated: false,
		};

		const recordB: UsageRecord = {
			...recordA,
			model: "updated-model",
			inputTokens: 9999,
		};

		// Inserting two records with same PK in same batch
		replaceHarnessRecords(db, "dsh", [recordA, recordB], sampleState);

		const rows = readHarnessRecords(db, "dsh");
		expect(rows.length).toBe(1);
		expect(rows[0]?.model).toBe("updated-model");
		expect(rows[0]?.inputTokens).toBe(9999);

		db.close();
	});

	test("F7-T2-04: Nullable and optional field permutations", () => {
		const dbPath = makeTempDbPath("nullables");
		const db = openStoreDatabase(dbPath);

		const sparseRecord: UsageRecord = {
			harness: "commandcode",
			sessionId: "sess-sparse",
			messageId: "msg-sparse",
			turnId: undefined,
			cwd: null,
			model: "Gemini 1.5 Pro",
			timestamp: null,
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			reasoningTokens: 0,
			costUsd: null,
			costEstimated: false,
		};

		replaceHarnessRecords(db, "commandcode", [sparseRecord], sampleState);

		const loaded = readHarnessRecords(db, "commandcode");
		expect(loaded.length).toBe(1);
		const row = loaded[0];
		expect(row?.turnId).toBeUndefined();
		expect(row?.cwd).toBeNull();
		expect(row?.timestamp).toBeNull();
		expect(row?.costUsd).toBeNull();

		db.close();
	});

	test("F7-T2-05: Checkpoint, database close, and re-opening integrity", () => {
		const dbPath = makeTempDbPath("checkpoint-reopen");
		let db = openStoreDatabase(dbPath);

		writeSetting(db, "persistence_test", "verified");
		db.close();

		// Re-open
		db = openStoreDatabase(dbPath);
		expect(readSetting(db, "persistence_test")).toBe("verified");
		db.close();
	});

	afterAll(() => {
		try {
			rmSync(tmpDir, { recursive: true, force: true });
		} catch {}
	});
});

describe("Database path resolution and migrations", () => {
	const tmpRoot = path.join(
		os.tmpdir(),
		`ct-db-migrations-test-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
	);

	afterAll(() => {
		try {
			rmSync(tmpRoot, { recursive: true, force: true });
		} catch {}
	});

	test("Path resolution precedence and platform default location", () => {
		const mockEnv = new MockOsEnvProvider({
			platform: "darwin",
			home: path.join(tmpRoot, "home"),
		});
		const mockPaths = new DefaultPlatformPathService(mockEnv);

		const explicit = resolveDatabasePath(
			{ dbPath: "/custom/my.db" },
			mockPaths,
		);
		expect(explicit).toBe("/custom/my.db");

		const origDbPath = process.env.CODING_TOKENS_DB_PATH;
		const origDb = process.env.CODING_TOKENS_DB;
		try {
			process.env.CODING_TOKENS_DB_PATH = "/env/path/my.db";
			const fromEnv = resolveDatabasePath({}, mockPaths);
			expect(fromEnv).toBe("/env/path/my.db");

			delete process.env.CODING_TOKENS_DB_PATH;
			process.env.CODING_TOKENS_DB = "/env/short/my.db";
			const fromShort = resolveDatabasePath({}, mockPaths);
			expect(fromShort).toBe("/env/short/my.db");
		} finally {
			if (origDbPath !== undefined)
				process.env.CODING_TOKENS_DB_PATH = origDbPath;
			else delete process.env.CODING_TOKENS_DB_PATH;
			if (origDb !== undefined) process.env.CODING_TOKENS_DB = origDb;
			else delete process.env.CODING_TOKENS_DB;
		}

		const standard = resolveDatabasePath({}, mockPaths);
		expect(standard).toBe(
			path.join(
				tmpRoot,
				"home",
				"Library",
				"Application Support",
				"coding-tokens",
				"coding-tokens.sqlite",
			),
		);
	});

	test("Upgrades legacy user_version=1 database missing session_texts", async () => {
		const { Database } = await import("bun:sqlite");
		const dbDir = path.join(tmpRoot, "legacy-v1-upgrade");
		mkdirSync(dbDir, { recursive: true });
		const dbPath = path.join(dbDir, "legacy.sqlite");

		const legacyDb = new Database(dbPath, { create: true });
		legacyDb.exec(`
			CREATE TABLE usage_records (
				harness TEXT NOT NULL,
				session_id TEXT NOT NULL,
				message_id TEXT NOT NULL,
				turn_id TEXT,
				is_subagent INTEGER NOT NULL DEFAULT 0,
				cwd TEXT,
				model TEXT NOT NULL,
				timestamp INTEGER,
				input_tokens INTEGER NOT NULL DEFAULT 0,
				output_tokens INTEGER NOT NULL DEFAULT 0,
				cache_read_tokens INTEGER NOT NULL DEFAULT 0,
				cache_write_tokens INTEGER NOT NULL DEFAULT 0,
				reasoning_tokens INTEGER NOT NULL DEFAULT 0,
				cost_usd REAL,
				cost_estimated INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (harness, session_id, message_id)
			);
			CREATE TABLE session_messages (
				harness TEXT NOT NULL,
				session_id TEXT NOT NULL,
				messages INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (harness, session_id)
			);
			CREATE TABLE source_state (
				harness TEXT PRIMARY KEY,
				fingerprint TEXT NOT NULL,
				indexed_at INTEGER NOT NULL,
				available INTEGER NOT NULL,
				warnings TEXT NOT NULL DEFAULT '[]'
			);
			CREATE TABLE settings (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL
			);
			PRAGMA user_version = 1;
		`);
		legacyDb.exec(`
			INSERT INTO usage_records (
				harness, session_id, message_id, turn_id, is_subagent, cwd, model,
				timestamp, input_tokens, output_tokens, cache_read_tokens,
				cache_write_tokens, reasoning_tokens, cost_usd, cost_estimated
			) VALUES (
				'codex', 'sess-v1', 'msg-1', NULL, 0, '/proj', 'gpt-4o',
				1000, 100, 50, 0, 0, 0, 0.25, 0
			), (
				'codex', 'sess-v1', 'msg-2', NULL, 0, '/proj', 'gpt-4o',
				1001, 100, 50, 0, 0, 0, 0.12, 1
			);
		`);
		legacyDb.close();

		const upgraded = openStoreDatabase(dbPath);
		try {
			const texts = readSessionTexts(upgraded);
			expect(texts.size).toBe(0);
			const version = upgraded
				.query<{ user_version: number }, []>("PRAGMA user_version")
				.get()?.user_version;
			expect(version).toBe(13);
			const quotaTable = upgraded
				.query<{ name: string }, []>(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'quota_snapshots'",
				)
				.get();
			expect(quotaTable?.name).toBe("quota_snapshots");
			const loaded = readHarnessRecords(upgraded, "codex");
			expect(loaded).toHaveLength(2);
			expect(loaded[0]?.rawModel).toBe("gpt-4o");
			expect(loaded[0]?.rawCostUsd).toBe(0.25);
			expect(loaded[1]?.rawModel).toBe("gpt-4o");
			expect(loaded[1]?.rawCostUsd).toBeNull();
		} finally {
			upgraded.close();
		}
	});

	test("Persists and reads subagent parentSessionId, subagentRole, and subagentType", () => {
		const db = openStoreDatabase(
			path.join(tmpRoot, "subagent-roundtrip.sqlite"),
		);
		try {
			replaceHarnessRecords(
				db,
				"codex",
				[
					{
						harness: "codex",
						sessionId: "sub-1",
						messageId: "msg-sub-1",
						isSubagent: true,
						parentSessionId: "parent-1",
						subagentRole: "explorer",
						subagentType: "thread_spawn",
						cwd: "/proj",
						model: "gpt-5",
						timestamp: 1000,
						inputTokens: 10,
						outputTokens: 5,
						cacheReadTokens: 0,
						cacheWriteTokens: 0,
						reasoningTokens: 0,
						costUsd: 0.01,
						costEstimated: false,
					},
				],
				{
					fingerprint: "fp-sub",
					indexedAt: 1000,
					available: 1,
					warnings: "[]",
				},
			);
			const rows = readHarnessRecords(db, "codex");
			expect(rows).toHaveLength(1);
			expect(rows[0]?.isSubagent).toBe(true);
			expect(rows[0]?.parentSessionId).toBe("parent-1");
			expect(rows[0]?.subagentRole).toBe("explorer");
			expect(rows[0]?.subagentType).toBe("thread_spawn");
		} finally {
			db.close();
		}
	});
});
