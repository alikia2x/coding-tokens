import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { HarnessName, SourceStateRow, UsageRecord } from "@shared/types";
import {
	defaultPlatformPathService,
	type PlatformPathService,
} from "../../src/platform/paths";
import {
	openSqliteDatabase,
	type SqliteDatabase,
} from "../../src/platform/sqlite-driver";
import type { SessionDiscoveryItem } from "../../src/providers/types";
import type { SessionMeta, SessionSource } from "./catalog";
import { decontaminateCodexBarHistory } from "./codexbar";
import { sessionKey } from "./totals";

export type { SourceStateRow };

export type StoreDatabase = SqliteDatabase;

export interface DatabasePathOptions {
	dbPath?: string;
}

export function resolveDatabasePath(
	options: DatabasePathOptions = {},
	pathService: PlatformPathService = defaultPlatformPathService,
): string {
	if (options.dbPath) {
		return pathService.normalize(options.dbPath);
	}

	const envPath =
		process.env.CODING_TOKENS_DB_PATH ?? process.env.CODING_TOKENS_DB;
	if (envPath) {
		return pathService.normalize(pathService.expandPath(envPath));
	}

	return pathService.normalize(
		path.join(pathService.getDataDir("coding-tokens"), "coding-tokens.sqlite"),
	);
}

interface Migration {
	version: number;
	name: string;
	up: (db: SqliteDatabase) => void;
}

const MIGRATIONS: Migration[] = [
	{
		version: 1,
		name: "initial_schema",
		up: (db) => {
			db.exec(`
				CREATE TABLE IF NOT EXISTS usage_records (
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
				CREATE INDEX IF NOT EXISTS usage_records_harness_timestamp
					ON usage_records (harness, timestamp);
				CREATE TABLE IF NOT EXISTS session_messages (
					harness TEXT NOT NULL,
					session_id TEXT NOT NULL,
					messages INTEGER NOT NULL DEFAULT 0,
					PRIMARY KEY (harness, session_id)
				);
				CREATE TABLE IF NOT EXISTS session_texts (
					harness TEXT NOT NULL,
					session_id TEXT NOT NULL,
					body TEXT NOT NULL,
					PRIMARY KEY (harness, session_id)
				);
				CREATE TABLE IF NOT EXISTS source_state (
					harness TEXT PRIMARY KEY,
					fingerprint TEXT NOT NULL,
					indexed_at INTEGER NOT NULL,
					available INTEGER NOT NULL,
					warnings TEXT NOT NULL DEFAULT '[]'
				);
				CREATE TABLE IF NOT EXISTS settings (
					key TEXT PRIMARY KEY,
					value TEXT NOT NULL
				);
			`);
		},
	},
	{
		version: 2,
		name: "fts5_and_performance_indexes",
		up: (db) => {
			db.exec(`
				CREATE TABLE IF NOT EXISTS session_texts (
					harness TEXT NOT NULL,
					session_id TEXT NOT NULL,
					body TEXT NOT NULL,
					PRIMARY KEY (harness, session_id)
				);
				CREATE INDEX IF NOT EXISTS usage_records_timestamp
					ON usage_records (timestamp);
				CREATE INDEX IF NOT EXISTS usage_records_session
					ON usage_records (harness, session_id);
				CREATE INDEX IF NOT EXISTS usage_records_model
					ON usage_records (model);
				CREATE VIRTUAL TABLE IF NOT EXISTS fts_session_text USING fts5(
					harness UNINDEXED,
					session_id UNINDEXED,
					body,
					tokenize = 'unicode61'
				);
				DELETE FROM fts_session_text;
				INSERT INTO fts_session_text (harness, session_id, body)
				SELECT harness, session_id, body FROM session_texts;
			`);
		},
	},
	{
		version: 3,
		name: "ensure_session_texts_table",
		up: (db) => {
			db.exec(`
				CREATE TABLE IF NOT EXISTS session_texts (
					harness TEXT NOT NULL,
					session_id TEXT NOT NULL,
					body TEXT NOT NULL,
					PRIMARY KEY (harness, session_id)
				);
			`);
		},
	},
	{
		version: 4,
		name: "session_catalog_and_file_stamps",
		up: (db) => {
			db.exec(`
				CREATE TABLE IF NOT EXISTS session_catalog (
					harness TEXT NOT NULL,
					session_id TEXT NOT NULL,
					title TEXT NOT NULL,
					cwd TEXT,
					started_at INTEGER,
					is_subagent INTEGER NOT NULL DEFAULT 0,
					is_review INTEGER NOT NULL DEFAULT 0,
					has_transcript INTEGER NOT NULL DEFAULT 0,
					source_kind TEXT,
					source_path TEXT,
					PRIMARY KEY (harness, session_id)
				);
				CREATE TABLE IF NOT EXISTS session_file_stamps (
					harness TEXT NOT NULL,
					session_id TEXT NOT NULL,
					file_path TEXT NOT NULL,
					mtime_ms REAL NOT NULL,
					size_bytes INTEGER NOT NULL,
					PRIMARY KEY (harness, session_id, file_path)
				);
			`);
		},
	},
	{
		version: 5,
		name: "preserve_raw_pricing_fields",
		up: (db) => {
			const cols = new Set(
				db
					.query<{ name: string }, []>("PRAGMA table_info(usage_records)")
					.all()
					.map((row) => row.name),
			);
			if (!cols.has("raw_model")) {
				db.exec("ALTER TABLE usage_records ADD COLUMN raw_model TEXT;");
			}
			if (!cols.has("raw_cost_usd")) {
				db.exec("ALTER TABLE usage_records ADD COLUMN raw_cost_usd REAL;");
			}
			db.exec(`
				UPDATE usage_records
				SET raw_model = model,
					raw_cost_usd = CASE WHEN cost_estimated = 0 THEN cost_usd ELSE NULL END
				WHERE raw_model IS NULL;
			`);
		},
	},
	{
		version: 6,
		name: "add_is_review_and_pricing_model",
		up: (db) => {
			const cols = new Set(
				db
					.query<{ name: string }, []>("PRAGMA table_info(usage_records)")
					.all()
					.map((row) => row.name),
			);
			if (!cols.has("is_review")) {
				db.exec(
					"ALTER TABLE usage_records ADD COLUMN is_review INTEGER NOT NULL DEFAULT 0;",
				);
			}
			if (!cols.has("pricing_model")) {
				db.exec("ALTER TABLE usage_records ADD COLUMN pricing_model TEXT;");
			}
		},
	},
	{
		version: 7,
		name: "reindex_antigravity_and_opencode",
		up: (db) => {
			db.exec(
				"DELETE FROM source_state WHERE harness IN ('antigravity', 'opencode');",
			);
			const tables = new Set(
				db
					.query<{ name: string }, []>(
						"SELECT name FROM sqlite_master WHERE type = 'table'",
					)
					.all()
					.map((row) => row.name),
			);
			if (tables.has("session_file_stamps")) {
				db.exec(
					"DELETE FROM session_file_stamps WHERE harness IN ('antigravity', 'opencode');",
				);
			}
		},
	},
	{
		version: 8,
		name: "add_subagent_metadata_and_reindex",
		up: (db) => {
			const usageCols = new Set(
				db
					.query<{ name: string }, []>("PRAGMA table_info(usage_records)")
					.all()
					.map((row) => row.name),
			);
			if (!usageCols.has("parent_session_id")) {
				db.exec("ALTER TABLE usage_records ADD COLUMN parent_session_id TEXT;");
			}
			if (!usageCols.has("subagent_role")) {
				db.exec("ALTER TABLE usage_records ADD COLUMN subagent_role TEXT;");
			}
			if (!usageCols.has("subagent_type")) {
				db.exec("ALTER TABLE usage_records ADD COLUMN subagent_type TEXT;");
			}

			const tables = new Set(
				db
					.query<{ name: string }, []>(
						"SELECT name FROM sqlite_master WHERE type = 'table'",
					)
					.all()
					.map((row) => row.name),
			);
			if (tables.has("session_catalog")) {
				const catalogCols = new Set(
					db
						.query<{ name: string }, []>("PRAGMA table_info(session_catalog)")
						.all()
						.map((row) => row.name),
				);
				if (!catalogCols.has("parent_session_id")) {
					db.exec(
						"ALTER TABLE session_catalog ADD COLUMN parent_session_id TEXT;",
					);
				}
				if (!catalogCols.has("subagent_role")) {
					db.exec("ALTER TABLE session_catalog ADD COLUMN subagent_role TEXT;");
				}
				if (!catalogCols.has("subagent_type")) {
					db.exec("ALTER TABLE session_catalog ADD COLUMN subagent_type TEXT;");
				}
				db.exec(
					"CREATE INDEX IF NOT EXISTS session_catalog_parent ON session_catalog (harness, parent_session_id);",
				);
			}

			db.exec("DELETE FROM source_state;");
			if (tables.has("session_file_stamps")) {
				db.exec("DELETE FROM session_file_stamps;");
			}
		},
	},
	{
		version: 9,
		name: "rebuild_subagent_catalog_titles",
		up: (db) => {
			db.exec(
				"DELETE FROM source_state WHERE harness IN ('antigravity', 'codex', 'dsh', 'opencode');",
			);
			const tables = new Set(
				db
					.query<{ name: string }, []>(
						"SELECT name FROM sqlite_master WHERE type = 'table'",
					)
					.all()
					.map((row) => row.name),
			);
			if (tables.has("session_file_stamps")) {
				db.exec(
					"DELETE FROM session_file_stamps WHERE harness IN ('antigravity', 'codex', 'dsh', 'opencode');",
				);
			}
		},
	},
	{
		version: 10,
		name: "create_quota_snapshots",
		up: (db) => {
			db.exec(`
				CREATE TABLE IF NOT EXISTS quota_snapshots (
					id INTEGER PRIMARY KEY AUTOINCREMENT,
					provider_id TEXT NOT NULL,
					account_key TEXT NOT NULL DEFAULT '',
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
					error_code TEXT,
					error_message TEXT,
					fetched_at INTEGER NOT NULL
				);
				CREATE INDEX IF NOT EXISTS idx_quota_snapshots_provider_time
					ON quota_snapshots (provider_id, account_key, fetched_at DESC);
				CREATE INDEX IF NOT EXISTS idx_quota_snapshots_time
					ON quota_snapshots (fetched_at DESC);
			`);
		},
	},
	{
		version: 11,
		name: "decontaminate_codexbar_history",
		up: (db) => {
			decontaminateCodexBarHistory(db);
		},
	},
	{
		version: 12,
		name: "purge_stale_quota_capacity_observations",
		up: (db) => {
			const table = db
				.query<{ name: string }, []>(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'quota_capacity_observations'",
				)
				.get();
			if (table) {
				db.exec("DELETE FROM quota_capacity_observations;");
			}
		},
	},
	{
		version: 13,
		name: "add_dominant_model_and_refresh_quota_capacity_observations",
		up: (db) => {
			const table = db
				.query<{ name: string }, []>(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'quota_capacity_observations'",
				)
				.get();
			if (table) {
				const cols = new Set(
					db
						.query<{ name: string }, []>(
							"PRAGMA table_info(quota_capacity_observations)",
						)
						.all()
						.map((row) => row.name),
				);
				if (!cols.has("dominant_model")) {
					db.exec(
						"ALTER TABLE quota_capacity_observations ADD COLUMN dominant_model TEXT;",
					);
				}
				db.exec("DELETE FROM quota_capacity_observations;");
			}
		},
	},
	{
		version: 14,
		name: "add_models_json_and_refresh_quota_capacity_observations",
		up: (db) => {
			const table = db
				.query<{ name: string }, []>(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'quota_capacity_observations'",
				)
				.get();
			if (table) {
				const cols = new Set(
					db
						.query<{ name: string }, []>(
							"PRAGMA table_info(quota_capacity_observations)",
						)
						.all()
						.map((row) => row.name),
				);
				if (!cols.has("models_json")) {
					db.exec(
						"ALTER TABLE quota_capacity_observations ADD COLUMN models_json TEXT;",
					);
				}
				db.exec("DELETE FROM quota_capacity_observations;");
			}
		},
	},
	{
		version: 15,
		name: "rebuild_fts_trigram_index",
		up: (db) => {
			db.exec(`
				CREATE TABLE IF NOT EXISTS session_texts (
					harness TEXT NOT NULL,
					session_id TEXT NOT NULL,
					body TEXT NOT NULL,
					PRIMARY KEY (harness, session_id)
				);
				DROP TABLE IF EXISTS fts_session_text;
				CREATE VIRTUAL TABLE fts_session_text USING fts5(
					harness UNINDEXED,
					session_id UNINDEXED,
					body,
					tokenize = 'trigram case_sensitive 0 remove_diacritics 1'
				);
				INSERT INTO fts_session_text (harness, session_id, body)
				SELECT harness, session_id, body FROM session_texts;
			`);
		},
	},
];

const LATEST_MIGRATION_VERSION =
	MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

export function runMigrations(db: SqliteDatabase): void {
	const currentVersion =
		db.query<{ user_version: number }, []>("PRAGMA user_version").get()
			?.user_version ?? 0;

	for (const migration of MIGRATIONS) {
		if (migration.version > currentVersion) {
			db.transaction(() => {
				migration.up(db);
				db.exec(`PRAGMA user_version = ${migration.version};`);
			})();
		}
	}
}

const initializedDbPaths = new Set<string>();

function ensureUsageRecordColumns(db: SqliteDatabase): void {
	const cols = new Set(
		db
			.query<{ name: string }, []>("PRAGMA table_info(usage_records)")
			.all()
			.map((row) => row.name),
	);
	if (!cols.has("is_review")) {
		db.exec(
			"ALTER TABLE usage_records ADD COLUMN is_review INTEGER NOT NULL DEFAULT 0;",
		);
	}
	if (!cols.has("pricing_model")) {
		db.exec("ALTER TABLE usage_records ADD COLUMN pricing_model TEXT;");
	}
	if (!cols.has("parent_session_id")) {
		db.exec("ALTER TABLE usage_records ADD COLUMN parent_session_id TEXT;");
	}
	if (!cols.has("subagent_role")) {
		db.exec("ALTER TABLE usage_records ADD COLUMN subagent_role TEXT;");
	}
	if (!cols.has("subagent_type")) {
		db.exec("ALTER TABLE usage_records ADD COLUMN subagent_type TEXT;");
	}

	const catalogCols = new Set(
		db
			.query<{ name: string }, []>("PRAGMA table_info(session_catalog)")
			.all()
			.map((row) => row.name),
	);
	if (catalogCols.size > 0) {
		if (!catalogCols.has("parent_session_id")) {
			db.exec("ALTER TABLE session_catalog ADD COLUMN parent_session_id TEXT;");
		}
		if (!catalogCols.has("subagent_role")) {
			db.exec("ALTER TABLE session_catalog ADD COLUMN subagent_role TEXT;");
		}
		if (!catalogCols.has("subagent_type")) {
			db.exec("ALTER TABLE session_catalog ADD COLUMN subagent_type TEXT;");
		}
	}
}

export function openStoreDatabase(dbPath: string): StoreDatabase {
	const resolvedPath = path.resolve(dbPath);
	const existed = existsSync(resolvedPath);
	if (!existed) {
		mkdirSync(path.dirname(resolvedPath), { recursive: true });
	}
	const db = openSqliteDatabase(resolvedPath);
	db.exec("PRAGMA busy_timeout = 5000;");
	db.exec("PRAGMA synchronous = NORMAL;");
	db.exec("PRAGMA cache_size = -65536;");
	db.exec("PRAGMA temp_store = MEMORY;");

	const userVersion =
		db.query<{ user_version: number }, []>("PRAGMA user_version").get()
			?.user_version ?? 0;
	if (
		!existed ||
		!initializedDbPaths.has(resolvedPath) ||
		userVersion < LATEST_MIGRATION_VERSION
	) {
		db.exec("PRAGMA journal_mode = WAL;");
		runMigrations(db);
		ensureUsageRecordColumns(db);
		initializedDbPaths.add(resolvedPath);
	}

	return db;
}

export function readSourceState(
	db: StoreDatabase,
	harness: HarnessName,
): SourceStateRow | null {
	const row = db
		.query<
			{
				fingerprint: string;
				indexed_at: number;
				available: number;
				warnings: string;
			},
			[string]
		>(
			"SELECT fingerprint, indexed_at, available, warnings FROM source_state WHERE harness = ?",
		)
		.get(harness);
	if (!row) return null;
	return {
		fingerprint: row.fingerprint,
		indexedAt: row.indexed_at,
		available: row.available,
		warnings: row.warnings,
	};
}

export function readAllSourceStates(
	db: StoreDatabase,
): Map<HarnessName, SourceStateRow> {
	const rows = db
		.query<
			{
				harness: HarnessName;
				fingerprint: string;
				indexed_at: number;
				available: number;
				warnings: string;
			},
			[]
		>(
			"SELECT harness, fingerprint, indexed_at, available, warnings FROM source_state",
		)
		.all();
	const map = new Map<HarnessName, SourceStateRow>();
	for (const row of rows) {
		map.set(row.harness, {
			fingerprint: row.fingerprint,
			indexedAt: row.indexed_at,
			available: row.available,
			warnings: row.warnings,
		});
	}
	return map;
}

export function readHarnessRecords(
	db: StoreDatabase,
	harness: HarnessName,
): UsageRecord[] {
	const rows = db
		.query<
			{
				harness: HarnessName;
				session_id: string;
				message_id: string;
				turn_id: string | null;
				is_subagent: number;
				is_review: number;
				parent_session_id: string | null;
				subagent_role: string | null;
				subagent_type: string | null;
				cwd: string | null;
				model: string;
				raw_model: string | null;
				pricing_model: string | null;
				timestamp: number | null;
				input_tokens: number;
				output_tokens: number;
				cache_read_tokens: number;
				cache_write_tokens: number;
				reasoning_tokens: number;
				cost_usd: number | null;
				raw_cost_usd: number | null;
				cost_estimated: number;
			},
			[HarnessName]
		>(
			`SELECT harness, session_id, message_id, turn_id, is_subagent, is_review,
				parent_session_id, subagent_role, subagent_type, cwd, model,
				raw_model, pricing_model, timestamp, input_tokens, output_tokens, cache_read_tokens,
				cache_write_tokens, reasoning_tokens, cost_usd, raw_cost_usd, cost_estimated
			FROM usage_records WHERE harness = ?`,
		)
		.all(harness);
	return rows.map((row) => ({
		harness: row.harness,
		sessionId: row.session_id,
		messageId: row.message_id,
		turnId: row.turn_id ?? undefined,
		isSubagent: row.is_subagent === 1 || undefined,
		isReview: row.is_review === 1 || undefined,
		...(row.parent_session_id
			? { parentSessionId: row.parent_session_id }
			: {}),
		...(row.subagent_role ? { subagentRole: row.subagent_role } : {}),
		...(row.subagent_type ? { subagentType: row.subagent_type } : {}),
		cwd: row.cwd,
		model: row.model,
		rawModel: row.raw_model ?? row.model,
		pricingModel: row.pricing_model ?? undefined,
		timestamp: row.timestamp,
		inputTokens: row.input_tokens,
		outputTokens: row.output_tokens,
		cacheReadTokens: row.cache_read_tokens,
		cacheWriteTokens: row.cache_write_tokens,
		reasoningTokens: row.reasoning_tokens,
		costUsd: row.cost_usd,
		rawCostUsd: row.raw_cost_usd,
		costEstimated: row.cost_estimated === 1,
	}));
}

export function readSessionMessages(db: StoreDatabase): Map<string, number> {
	const rows = db
		.query<{ harness: HarnessName; session_id: string; messages: number }, []>(
			"SELECT harness, session_id, messages FROM session_messages",
		)
		.all();
	return new Map(
		rows.map((row) => [`${row.harness}:${row.session_id}`, row.messages]),
	);
}

export function replaceHarnessMessages(
	db: StoreDatabase,
	harness: HarnessName,
	messages: ReadonlyMap<string, number>,
): void {
	const remove = db.prepare("DELETE FROM session_messages WHERE harness = ?");
	const insert = db.prepare(
		"INSERT OR REPLACE INTO session_messages (harness, session_id, messages) VALUES (?, ?, ?)",
	);
	db.transaction(() => {
		remove.run(harness);
		for (const [sessionId, count] of messages)
			insert.run(harness, sessionId, count);
	})();
}

export function readSessionTexts(db: StoreDatabase): Map<string, string> {
	const rows = db
		.query<{ harness: HarnessName; session_id: string; body: string }, []>(
			"SELECT harness, session_id, body FROM session_texts",
		)
		.all();
	return new Map(
		rows.map((row) => [`${row.harness}:${row.session_id}`, row.body]),
	);
}

export function replaceHarnessTexts(
	db: StoreDatabase,
	harness: HarnessName,
	texts: ReadonlyMap<string, string>,
): void {
	const remove = db.prepare("DELETE FROM session_texts WHERE harness = ?");
	const insert = db.prepare(
		"INSERT OR REPLACE INTO session_texts (harness, session_id, body) VALUES (?, ?, ?)",
	);
	let removeFts = null;
	let insertFts = null;
	try {
		removeFts = db.prepare("DELETE FROM fts_session_text WHERE harness = ?");
		insertFts = db.prepare(
			"INSERT INTO fts_session_text (harness, session_id, body) VALUES (?, ?, ?)",
		);
	} catch {}

	db.transaction(() => {
		remove.run(harness);
		if (removeFts) removeFts.run(harness);
		for (const [sessionId, body] of texts) {
			insert.run(harness, sessionId, body);
			if (insertFts) insertFts.run(harness, sessionId, body);
		}
	})();
}

export function replaceHarnessRecords(
	db: StoreDatabase,
	harness: HarnessName,
	records: UsageRecord[],
	state: SourceStateRow,
): void {
	const insert = db.prepare(
		`INSERT OR REPLACE INTO usage_records (
			harness, session_id, message_id, turn_id, is_subagent, is_review,
			parent_session_id, subagent_role, subagent_type, cwd, model,
			raw_model, pricing_model, timestamp, input_tokens, output_tokens, cache_read_tokens,
			cache_write_tokens, reasoning_tokens, cost_usd, raw_cost_usd, cost_estimated
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const remove = db.prepare("DELETE FROM usage_records WHERE harness = ?");
	const upsertState = db.prepare(
		`INSERT OR REPLACE INTO source_state
			(harness, fingerprint, indexed_at, available, warnings)
		VALUES (?, ?, ?, ?, ?)`,
	);
	db.transaction(() => {
		remove.run(harness);
		for (const record of records) {
			const rawModel = record.rawModel ?? record.pricingModel ?? record.model;
			const rawCostUsd =
				record.rawCostUsd !== undefined
					? record.rawCostUsd
					: record.costEstimated
						? null
						: record.costUsd;
			insert.run(
				record.harness,
				record.sessionId,
				record.messageId,
				record.turnId ?? null,
				record.isSubagent ? 1 : 0,
				record.isReview ? 1 : 0,
				record.parentSessionId ?? null,
				record.subagentRole ?? null,
				record.subagentType ?? null,
				record.cwd,
				record.model,
				rawModel,
				record.pricingModel ?? null,
				record.timestamp,
				record.inputTokens,
				record.outputTokens,
				record.cacheReadTokens,
				record.cacheWriteTokens,
				record.reasoningTokens,
				record.costUsd,
				rawCostUsd,
				record.costEstimated ? 1 : 0,
			);
		}
		upsertState.run(
			harness,
			state.fingerprint,
			state.indexedAt,
			state.available,
			state.warnings,
		);
	})();
}

export function readSetting(db: StoreDatabase, key: string): string | null {
	const row = db
		.query<{ value: string }, [string]>(
			"SELECT value FROM settings WHERE key = ?",
		)
		.get(key);
	return row?.value ?? null;
}

export function writeSetting(
	db: StoreDatabase,
	key: string,
	value: string,
): void {
	db.query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(
		key,
		value,
	);
}

export function readSettingRows(db: StoreDatabase): Record<string, string> {
	const rows = db
		.query<{ key: string; value: string }, []>(
			"SELECT key, value FROM settings",
		)
		.all();
	return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

export interface FileStampRow {
	sessionId: string;
	filePath: string;
	mtimeMs: number;
	sizeBytes: number;
}

export function readSessionFileStamps(
	db: StoreDatabase,
	harness: HarnessName,
): FileStampRow[] {
	return db
		.query<
			{
				session_id: string;
				file_path: string;
				mtime_ms: number;
				size_bytes: number;
			},
			[HarnessName]
		>(
			"SELECT session_id, file_path, mtime_ms, size_bytes FROM session_file_stamps WHERE harness = ?",
		)
		.all(harness)
		.map((row) => ({
			sessionId: row.session_id,
			filePath: row.file_path,
			mtimeMs: row.mtime_ms,
			sizeBytes: row.size_bytes,
		}));
}

export function readCatalogMap(db: StoreDatabase): Map<string, SessionMeta> {
	const rows = db
		.query<
			{
				harness: HarnessName;
				session_id: string;
				title: string;
				cwd: string | null;
				started_at: number | null;
				is_subagent: number;
				is_review: number;
				has_transcript: number;
				parent_session_id: string | null;
				subagent_role: string | null;
				subagent_type: string | null;
				source_kind: string | null;
				source_path: string | null;
			},
			[]
		>(
			`SELECT harness, session_id, title, cwd, started_at, is_subagent,
				is_review, has_transcript, parent_session_id, subagent_role, subagent_type,
				source_kind, source_path
			FROM session_catalog`,
		)
		.all();
	const entries = new Map<string, SessionMeta>();
	for (const row of rows) {
		const source: SessionSource | null =
			row.source_kind && row.source_path
				? {
						kind: row.source_kind as SessionSource["kind"],
						path: row.source_path,
					}
				: null;
		const key = sessionKey({ harness: row.harness, sessionId: row.session_id });
		entries.set(key, {
			key,
			harness: row.harness,
			sessionId: row.session_id,
			title: row.title,
			cwd: row.cwd,
			startedAt: row.started_at,
			isSubagent: row.is_subagent === 1,
			isReview: row.is_review === 1,
			hasTranscript: row.has_transcript === 1,
			parentSessionId: row.parent_session_id ?? null,
			subagentRole: row.subagent_role ?? null,
			subagentType: row.subagent_type ?? null,
			source,
		});
	}
	return entries;
}

export function replaceHarnessCatalog(
	db: StoreDatabase,
	harness: HarnessName,
	entries: ReadonlyMap<string, SessionMeta>,
): void {
	const remove = db.prepare("DELETE FROM session_catalog WHERE harness = ?");
	const insert = db.prepare(
		`INSERT OR REPLACE INTO session_catalog (
			harness, session_id, title, cwd, started_at, is_subagent,
			is_review, has_transcript, parent_session_id, subagent_role, subagent_type,
			source_kind, source_path
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	db.transaction(() => {
		remove.run(harness);
		for (const meta of entries.values()) {
			if (meta.harness !== harness) continue;
			insert.run(
				meta.harness,
				meta.sessionId,
				meta.title,
				meta.cwd,
				meta.startedAt,
				meta.isSubagent ? 1 : 0,
				meta.isReview ? 1 : 0,
				meta.hasTranscript ? 1 : 0,
				meta.parentSessionId ?? null,
				meta.subagentRole ?? null,
				meta.subagentType ?? null,
				meta.source?.kind ?? null,
				meta.source?.path ?? null,
			);
		}
	})();
}

interface SessionDeltaOptions {
	changedSessionIds: ReadonlySet<string>;
	removedSessionIds: ReadonlySet<string>;
	records: readonly UsageRecord[];
	messages: ReadonlyMap<string, number>;
	texts: ReadonlyMap<string, string>;
	discoveredItems: readonly SessionDiscoveryItem[];
	catalogEntries: ReadonlyMap<string, SessionMeta>;
	state?: SourceStateRow;
}

function applySessionDeltaTransaction(
	db: StoreDatabase,
	harness: HarnessName,
	options: SessionDeltaOptions,
): void {
	const affected = new Set([
		...options.changedSessionIds,
		...options.removedSessionIds,
	]);
	const deleteRecords = db.prepare(
		"DELETE FROM usage_records WHERE harness = ? AND session_id = ?",
	);
	const insertRecord = db.prepare(
		`INSERT OR REPLACE INTO usage_records (
			harness, session_id, message_id, turn_id, is_subagent, is_review,
			parent_session_id, subagent_role, subagent_type, cwd, model,
			raw_model, pricing_model, timestamp, input_tokens, output_tokens, cache_read_tokens,
			cache_write_tokens, reasoning_tokens, cost_usd, raw_cost_usd, cost_estimated
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const deleteMsg = db.prepare(
		"DELETE FROM session_messages WHERE harness = ? AND session_id = ?",
	);
	const insertMsg = db.prepare(
		"INSERT OR REPLACE INTO session_messages (harness, session_id, messages) VALUES (?, ?, ?)",
	);
	const deleteText = db.prepare(
		"DELETE FROM session_texts WHERE harness = ? AND session_id = ?",
	);
	const insertText = db.prepare(
		"INSERT OR REPLACE INTO session_texts (harness, session_id, body) VALUES (?, ?, ?)",
	);
	let deleteFts = null;
	let insertFts = null;
	try {
		deleteFts = db.prepare(
			"DELETE FROM fts_session_text WHERE harness = ? AND session_id = ?",
		);
		insertFts = db.prepare(
			"INSERT INTO fts_session_text (harness, session_id, body) VALUES (?, ?, ?)",
		);
	} catch {}
	const deleteCatalog = db.prepare(
		"DELETE FROM session_catalog WHERE harness = ? AND session_id = ?",
	);
	const insertCatalog = db.prepare(
		`INSERT OR REPLACE INTO session_catalog (
			harness, session_id, title, cwd, started_at, is_subagent,
			is_review, has_transcript, parent_session_id, subagent_role, subagent_type,
			source_kind, source_path
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const deleteStamp = db.prepare(
		"DELETE FROM session_file_stamps WHERE harness = ? AND session_id = ?",
	);
	const insertStamp = db.prepare(
		`INSERT OR REPLACE INTO session_file_stamps
			(harness, session_id, file_path, mtime_ms, size_bytes)
		VALUES (?, ?, ?, ?, ?)`,
	);
	const upsertState = options.state
		? db.prepare(
				`INSERT OR REPLACE INTO source_state
					(harness, fingerprint, indexed_at, available, warnings)
				VALUES (?, ?, ?, ?, ?)`,
			)
		: null;

	db.transaction(() => {
		for (const sessionId of affected) {
			deleteRecords.run(harness, sessionId);
			deleteMsg.run(harness, sessionId);
			deleteText.run(harness, sessionId);
			if (deleteFts) deleteFts.run(harness, sessionId);
			deleteCatalog.run(harness, sessionId);
			deleteStamp.run(harness, sessionId);
		}
		for (const record of options.records) {
			if (!options.changedSessionIds.has(record.sessionId)) continue;
			const rawModel = record.rawModel ?? record.pricingModel ?? record.model;
			const rawCostUsd =
				record.rawCostUsd !== undefined
					? record.rawCostUsd
					: record.costEstimated
						? null
						: record.costUsd;
			insertRecord.run(
				record.harness,
				record.sessionId,
				record.messageId,
				record.turnId ?? null,
				record.isSubagent ? 1 : 0,
				record.isReview ? 1 : 0,
				record.parentSessionId ?? null,
				record.subagentRole ?? null,
				record.subagentType ?? null,
				record.cwd,
				record.model,
				rawModel,
				record.pricingModel ?? null,
				record.timestamp,
				record.inputTokens,
				record.outputTokens,
				record.cacheReadTokens,
				record.cacheWriteTokens,
				record.reasoningTokens,
				record.costUsd,
				rawCostUsd,
				record.costEstimated ? 1 : 0,
			);
		}
		for (const sessionId of options.changedSessionIds) {
			const msgCount = options.messages.get(sessionId);
			if (msgCount !== undefined) {
				insertMsg.run(harness, sessionId, msgCount);
			}
			const text = options.texts.get(sessionId);
			if (text) {
				insertText.run(harness, sessionId, text);
				if (insertFts) insertFts.run(harness, sessionId, text);
			}
			const key = sessionKey({ harness, sessionId });
			const meta = options.catalogEntries.get(key);
			if (meta) {
				insertCatalog.run(
					meta.harness,
					meta.sessionId,
					meta.title,
					meta.cwd,
					meta.startedAt,
					meta.isSubagent ? 1 : 0,
					meta.isReview ? 1 : 0,
					meta.hasTranscript ? 1 : 0,
					meta.parentSessionId ?? null,
					meta.subagentRole ?? null,
					meta.subagentType ?? null,
					meta.source?.kind ?? null,
					meta.source?.path ?? null,
				);
			}
		}
		for (const item of options.discoveredItems) {
			if (!options.changedSessionIds.has(item.sessionId)) continue;
			insertStamp.run(
				harness,
				item.sessionId,
				item.filePath,
				item.mtimeMs,
				item.sizeBytes,
			);
		}
		if (upsertState && options.state) {
			upsertState.run(
				harness,
				options.state.fingerprint,
				options.state.indexedAt,
				options.state.available,
				options.state.warnings,
			);
		}
	})();
}

/**
 * Commits a partial batch of updated sessions for a harness without advancing
 * `source_state.fingerprint`, allowing streaming persistence and safe resume.
 */
export function upsertHarnessSessionBatch(
	db: StoreDatabase,
	harness: HarnessName,
	options: {
		sessionIds: ReadonlySet<string>;
		records: readonly UsageRecord[];
		messages: ReadonlyMap<string, number>;
		texts: ReadonlyMap<string, string>;
		discoveredItems: readonly SessionDiscoveryItem[];
		catalogEntries: ReadonlyMap<string, SessionMeta>;
	},
): void {
	if (options.sessionIds.size === 0) return;
	applySessionDeltaTransaction(db, harness, {
		changedSessionIds: options.sessionIds,
		removedSessionIds: new Set(),
		records: options.records,
		messages: options.messages,
		texts: options.texts,
		discoveredItems: options.discoveredItems,
		catalogEntries: options.catalogEntries,
	});
}

/**
 * Removes deleted sessions for a harness and records its final `source_state`
 * once all parsing batches have completed.
 */
export function finalizeHarnessSyncState(
	db: StoreDatabase,
	harness: HarnessName,
	options: {
		removedSessionIds: ReadonlySet<string>;
		state: SourceStateRow;
	},
): void {
	applySessionDeltaTransaction(db, harness, {
		changedSessionIds: new Set(),
		removedSessionIds: options.removedSessionIds,
		records: [],
		messages: new Map(),
		texts: new Map(),
		discoveredItems: [],
		catalogEntries: new Map(),
		state: options.state,
	});
}

export function replaceHarnessAll(
	db: StoreDatabase,
	harness: HarnessName,
	options: {
		records: readonly UsageRecord[];
		messages: ReadonlyMap<string, number>;
		texts: ReadonlyMap<string, string>;
		discoveredItems: readonly SessionDiscoveryItem[];
		catalogEntries: ReadonlyMap<string, SessionMeta>;
		state: SourceStateRow;
	},
): void {
	const removeRecords = db.prepare(
		"DELETE FROM usage_records WHERE harness = ?",
	);
	const insertRecord = db.prepare(
		`INSERT OR REPLACE INTO usage_records (
			harness, session_id, message_id, turn_id, is_subagent, is_review,
			parent_session_id, subagent_role, subagent_type, cwd, model,
			raw_model, pricing_model, timestamp, input_tokens, output_tokens, cache_read_tokens,
			cache_write_tokens, reasoning_tokens, cost_usd, raw_cost_usd, cost_estimated
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const removeMessages = db.prepare(
		"DELETE FROM session_messages WHERE harness = ?",
	);
	const insertMessage = db.prepare(
		"INSERT OR REPLACE INTO session_messages (harness, session_id, messages) VALUES (?, ?, ?)",
	);
	const removeTexts = db.prepare("DELETE FROM session_texts WHERE harness = ?");
	const insertText = db.prepare(
		"INSERT OR REPLACE INTO session_texts (harness, session_id, body) VALUES (?, ?, ?)",
	);
	let removeFts = null;
	let insertFts = null;
	try {
		removeFts = db.prepare("DELETE FROM fts_session_text WHERE harness = ?");
		insertFts = db.prepare(
			"INSERT INTO fts_session_text (harness, session_id, body) VALUES (?, ?, ?)",
		);
	} catch {}
	const removeStamps = db.prepare(
		"DELETE FROM session_file_stamps WHERE harness = ?",
	);
	const insertStamp = db.prepare(
		`INSERT OR REPLACE INTO session_file_stamps
			(harness, session_id, file_path, mtime_ms, size_bytes)
		VALUES (?, ?, ?, ?, ?)`,
	);
	const removeCatalog = db.prepare(
		"DELETE FROM session_catalog WHERE harness = ?",
	);
	const insertCatalog = db.prepare(
		`INSERT OR REPLACE INTO session_catalog (
			harness, session_id, title, cwd, started_at, is_subagent,
			is_review, has_transcript, parent_session_id, subagent_role, subagent_type,
			source_kind, source_path
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const upsertState = db.prepare(
		`INSERT OR REPLACE INTO source_state
			(harness, fingerprint, indexed_at, available, warnings)
		VALUES (?, ?, ?, ?, ?)`,
	);

	db.transaction(() => {
		removeRecords.run(harness);
		for (const record of options.records) {
			const rawModel = record.rawModel ?? record.pricingModel ?? record.model;
			const rawCostUsd =
				record.rawCostUsd !== undefined
					? record.rawCostUsd
					: record.costEstimated
						? null
						: record.costUsd;
			insertRecord.run(
				record.harness,
				record.sessionId,
				record.messageId,
				record.turnId ?? null,
				record.isSubagent ? 1 : 0,
				record.isReview ? 1 : 0,
				record.parentSessionId ?? null,
				record.subagentRole ?? null,
				record.subagentType ?? null,
				record.cwd,
				record.model,
				rawModel,
				record.pricingModel ?? null,
				record.timestamp,
				record.inputTokens,
				record.outputTokens,
				record.cacheReadTokens,
				record.cacheWriteTokens,
				record.reasoningTokens,
				record.costUsd,
				rawCostUsd,
				record.costEstimated ? 1 : 0,
			);
		}

		removeMessages.run(harness);
		for (const [sessionId, count] of options.messages) {
			insertMessage.run(harness, sessionId, count);
		}

		removeTexts.run(harness);
		if (removeFts) removeFts.run(harness);
		for (const [sessionId, body] of options.texts) {
			insertText.run(harness, sessionId, body);
			if (insertFts) insertFts.run(harness, sessionId, body);
		}

		removeStamps.run(harness);
		for (const item of options.discoveredItems) {
			insertStamp.run(
				harness,
				item.sessionId,
				item.filePath,
				item.mtimeMs,
				item.sizeBytes,
			);
		}

		removeCatalog.run(harness);
		for (const meta of options.catalogEntries.values()) {
			if (meta.harness !== harness) continue;
			insertCatalog.run(
				meta.harness,
				meta.sessionId,
				meta.title,
				meta.cwd,
				meta.startedAt,
				meta.isSubagent ? 1 : 0,
				meta.isReview ? 1 : 0,
				meta.hasTranscript ? 1 : 0,
				meta.parentSessionId ?? null,
				meta.subagentRole ?? null,
				meta.subagentType ?? null,
				meta.source?.kind ?? null,
				meta.source?.path ?? null,
			);
		}

		upsertState.run(
			harness,
			options.state.fingerprint,
			options.state.indexedAt,
			options.state.available,
			options.state.warnings,
		);
	})();
}

export function searchSessionTextKeysFts(
	db: StoreDatabase,
	ftsQuery: string,
	limit?: number,
): Set<string> | null {
	if (!ftsQuery.trim()) return new Set();
	try {
		const sql = limit
			? "SELECT DISTINCT harness, session_id FROM fts_session_text WHERE fts_session_text MATCH ? LIMIT ?"
			: "SELECT DISTINCT harness, session_id FROM fts_session_text WHERE fts_session_text MATCH ?";
		const rows = limit
			? db
					.query<
						{ harness: HarnessName; session_id: string },
						[string, number]
					>(sql)
					.all(ftsQuery, limit)
			: db
					.query<{ harness: HarnessName; session_id: string }, [string]>(sql)
					.all(ftsQuery);
		return new Set(rows.map((row) => `${row.harness}:${row.session_id}`));
	} catch {
		return null;
	}
}

export function readSessionTextsByKeys(
	db: StoreDatabase,
	keys: readonly string[],
): Map<string, string> {
	const result = new Map<string, string>();
	if (!keys.length) return result;
	const parsed: Array<{ harness: string; sessionId: string }> = [];
	for (const key of keys) {
		const sep = key.indexOf(":");
		if (sep <= 0) continue;
		parsed.push({
			harness: key.slice(0, sep),
			sessionId: key.slice(sep + 1),
		});
	}
	const chunkSize = 200;
	for (let i = 0; i < parsed.length; i += chunkSize) {
		const chunk = parsed.slice(i, i + chunkSize);
		const clauses = chunk
			.map(() => "(harness = ? AND session_id = ?)")
			.join(" OR ");
		const params: string[] = [];
		for (const item of chunk) {
			params.push(item.harness, item.sessionId);
		}
		const rows = db
			.query<
				{ harness: HarnessName; session_id: string; body: string },
				string[]
			>(`SELECT harness, session_id, body FROM session_texts WHERE ${clauses}`)
			.all(...params);
		for (const row of rows) {
			result.set(`${row.harness}:${row.session_id}`, row.body);
		}
	}
	return result;
}

export function searchSessionTextKeysBySubstring(
	db: StoreDatabase,
	terms: readonly string[],
): Set<string> {
	const cleanTerms = terms.map((t) => t.trim().toLowerCase()).filter(Boolean);
	if (!cleanTerms.length) return new Set();
	const clauses = cleanTerms
		.map(() => "instr(lower(body), ?) > 0")
		.join(" OR ");
	const rows = db
		.query<{ harness: HarnessName; session_id: string }, string[]>(
			`SELECT harness, session_id FROM session_texts WHERE ${clauses}`,
		)
		.all(...cleanTerms);
	return new Set(rows.map((row) => `${row.harness}:${row.session_id}`));
}

export function searchSessionTextsBySubstring(
	db: StoreDatabase,
	terms: readonly string[],
): Map<string, string> {
	const cleanTerms = terms.map((t) => t.trim().toLowerCase()).filter(Boolean);
	if (!cleanTerms.length) return new Map();
	const clauses = cleanTerms
		.map(() => "instr(lower(body), ?) > 0")
		.join(" OR ");
	const rows = db
		.query<
			{ harness: HarnessName; session_id: string; body: string },
			string[]
		>(`SELECT harness, session_id, body FROM session_texts WHERE ${clauses}`)
		.all(...cleanTerms);
	return new Map(
		rows.map((row) => [`${row.harness}:${row.session_id}`, row.body]),
	);
}

export interface RecordPricingUpdate {
	harness: HarnessName;
	sessionId: string;
	messageId: string;
	model: string;
	costUsd: number | null;
	costEstimated: boolean;
}

export function updateRecordPricingBatch(
	db: StoreDatabase,
	updates: readonly RecordPricingUpdate[],
): void {
	if (!updates.length) return;
	const stmt = db.prepare(
		`UPDATE usage_records
		SET model = ?, cost_usd = ?, cost_estimated = ?
		WHERE harness = ? AND session_id = ? AND message_id = ?`,
	);
	db.transaction(() => {
		for (const item of updates) {
			stmt.run(
				item.model,
				item.costUsd,
				item.costEstimated ? 1 : 0,
				item.harness,
				item.sessionId,
				item.messageId,
			);
		}
	})();
}
