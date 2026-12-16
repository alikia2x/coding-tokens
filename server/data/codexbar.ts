import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type CodexBarClearResult,
	type CodexBarImportStatus,
	QUOTA_PROVIDER_IDS,
	type QuotaHistorySeries,
	type QuotaProviderId,
} from "@shared/types";
import type { StoreDatabase } from "./database";
import type { ReadQuotaHistoryOptions } from "./quota-db";

export const CODEXBAR_IMPORT_LOGIC_VERSION = 2;
export const CODEXBAR_IMPORT_LOGIC_VERSION_KEY =
	"codexbar_import_logic_version";
export const CODEXBAR_IMPORTED_AT_KEY = "codexbar_imported_at";

const CODEXBAR_PROVIDER_ALIASES: Record<string, QuotaProviderId> = {
	opencodego: "opencode-go",
	ollama: "ollama-cloud",
	ollamacloud: "ollama-cloud",
	xai: "grok",
};

const QUOTA_PROVIDER_SET = new Set<string>(QUOTA_PROVIDER_IDS);

const CODEX_ACCOUNT_UUID_RE = /^codex:[^:]+:[^:]+:([\da-f-]{36})$/i;

const ANTIGRAVITY_STRUCTURED_WINDOW_IDS = new Set([
	"antigravity-quota-summary-gemini-5h",
	"antigravity-quota-summary-gemini-weekly",
	"antigravity-quota-summary-3p-5h",
	"antigravity-quota-summary-3p-weekly",
]);

const ANTIGRAVITY_OBSERVATION_SERIES = new Set([
	"antigravityGemini",
	"antigravityClaudeGPT",
	"gemini",
	"claude-gpt",
]);

const CODEXBAR_WINDOW_MAP: Partial<
	Record<QuotaProviderId, Record<string, readonly [string, string]>>
> = {
	antigravity: {
		session: ["antigravity-quota-summary-gemini-5h", "Gemini 5-hour"],
		weekly: ["antigravity-quota-summary-gemini-weekly", "Gemini weekly"],
		antigravityClaudeGPTSession: [
			"antigravity-quota-summary-3p-5h",
			"Claude/GPT 5-hour",
		],
		antigravityClaudeGPTWeekly: [
			"antigravity-quota-summary-3p-weekly",
			"Claude/GPT weekly",
		],
		antigravityGemini: ["antigravityGemini", "Gemini"],
		antigravityClaudeGPT: ["antigravityClaudeGPT", "Claude/GPT"],
		// Legacy/alias IDs normalized to canonical Antigravity summary windows.
		primary: ["antigravity-quota-summary-gemini-5h", "Gemini 5-hour"],
		secondary: ["antigravity-quota-summary-gemini-weekly", "Gemini weekly"],
		"claude-gpt-5h": ["antigravity-quota-summary-3p-5h", "Claude/GPT 5-hour"],
		"claude-gpt-weekly": [
			"antigravity-quota-summary-3p-weekly",
			"Claude/GPT weekly",
		],
		gemini_5h: ["antigravity-quota-summary-gemini-5h", "Gemini 5-hour"],
		gemini_weekly: ["antigravity-quota-summary-gemini-weekly", "Gemini weekly"],
		"3p_5h": ["antigravity-quota-summary-3p-5h", "Claude/GPT 5-hour"],
		"3p_weekly": ["antigravity-quota-summary-3p-weekly", "Claude/GPT weekly"],
		gemini: ["antigravityGemini", "Gemini"],
		"claude-gpt": ["antigravityClaudeGPT", "Claude/GPT"],
		"antigravity-quota-summary-gemini-5h": [
			"antigravity-quota-summary-gemini-5h",
			"Gemini 5-hour",
		],
		"antigravity-quota-summary-gemini-weekly": [
			"antigravity-quota-summary-gemini-weekly",
			"Gemini weekly",
		],
		"antigravity-quota-summary-3p-5h": [
			"antigravity-quota-summary-3p-5h",
			"Claude/GPT 5-hour",
		],
		"antigravity-quota-summary-3p-weekly": [
			"antigravity-quota-summary-3p-weekly",
			"Claude/GPT weekly",
		],
	},
	codex: {
		session: ["primary", "5-hour session"],
		weekly: ["secondary", "Weekly"],
		monthly: ["monthly", "Monthly"],
		primary: ["primary", "5-hour session"],
		secondary: ["secondary", "Weekly"],
	},
	claude: {
		session: ["five_hour", "5-hour session"],
		weekly: ["seven_day", "Weekly"],
		opus: ["seven_day_opus", "Weekly Opus"],
		five_hour: ["five_hour", "5-hour session"],
		seven_day: ["seven_day", "Weekly"],
		seven_day_opus: ["seven_day_opus", "Weekly Opus"],
	},
	"opencode-go": {
		session: ["rolling", "5-hour rolling"],
		weekly: ["weekly", "Weekly"],
		monthly: ["monthly", "Monthly"],
		rolling: ["rolling", "5-hour rolling"],
	},
	commandcode: {
		session: ["five_hour", "5-hour session"],
		weekly: ["weekly", "Weekly"],
		monthly: ["monthly_credits", "Monthly credits"],
		five_hour: ["five_hour", "5-hour session"],
		monthly_credits: ["monthly_credits", "Monthly credits"],
	},
	kimi: {
		session: ["five_hour", "5-hour session"],
		weekly: ["seven_day", "Weekly"],
		five_hour: ["five_hour", "5-hour session"],
		seven_day: ["seven_day", "Weekly"],
	},
	minimax: {
		session: ["five_hour", "5-hour session"],
		weekly: ["weekly", "Weekly"],
		monthly: ["monthly", "Monthly"],
		five_hour: ["five_hour", "5-hour session"],
	},
	factory: {
		session: ["five_hour", "5-hour session"],
		weekly: ["weekly", "Weekly"],
		monthly: ["monthly", "Monthly"],
		five_hour: ["five_hour", "5-hour session"],
	},
	volcengine: {
		session: ["five_hour", "5-hour session"],
		weekly: ["weekly", "Weekly"],
		monthly: ["monthly", "Monthly"],
		five_hour: ["five_hour", "5-hour session"],
	},
	alibaba: {
		session: ["five_hour", "5-hour session"],
		weekly: ["weekly", "Weekly"],
		monthly: ["monthly", "Monthly"],
		five_hour: ["five_hour", "5-hour session"],
	},
	qwencloud: {
		session: ["five_hour", "5-hour session"],
		weekly: ["weekly", "Weekly"],
		monthly: ["monthly", "Monthly"],
		five_hour: ["five_hour", "5-hour session"],
	},
};

const DEFAULT_CODEXBAR_WINDOWS: Record<string, readonly [string, string]> = {
	session: ["session", "5-hour session"],
	weekly: ["weekly", "Weekly"],
	monthly: ["monthly", "Monthly"],
	daily: ["daily", "Daily"],
	opus: ["opus", "Weekly Opus"],
};

const IMPORTABLE_SERIES_NAMES = new Set([
	"session",
	"weekly",
	"monthly",
	"daily",
	"opus",
	"antigravityClaudeGPT",
	"antigravityClaudeGPTSession",
	"antigravityClaudeGPTWeekly",
	"antigravityGemini",
]);

function resolveCodexBarProvider(slug: string): QuotaProviderId | null {
	const normalized = slug.trim().toLowerCase();
	if (QUOTA_PROVIDER_SET.has(normalized)) {
		return normalized as QuotaProviderId;
	}
	return CODEXBAR_PROVIDER_ALIASES[normalized] ?? null;
}

function resolveCodexBarWindow(
	provider: QuotaProviderId,
	name: string,
): readonly [string, string] | null {
	const mapped = CODEXBAR_WINDOW_MAP[provider]?.[name];
	if (mapped) return mapped;
	return DEFAULT_CODEXBAR_WINDOWS[name] ?? null;
}

function resolveCodexBarAccountKey(
	provider: QuotaProviderId,
	rawKey: string,
): string {
	const safeKey = typeof rawKey === "string" ? rawKey : "";
	const account =
		provider === "codex" ? CODEX_ACCOUNT_UUID_RE.exec(safeKey)?.[1] : undefined;
	return (
		account ??
		(safeKey
			? `codexbar-${createHash("sha256").update(safeKey).digest("hex")}`
			: "codexbar-unscoped")
	);
}

interface Entry {
	capturedAt: string;
	usedPercent: number;
	resetsAt?: string;
}

interface Group {
	name: string;
	entries: Entry[];
}

interface History {
	preferredAccountKey?: string | null;
	accounts?: Record<string, Group[]>;
	unscoped?: Group[];
}

interface SelectedBucket {
	rawKey: string;
	groups: Group[];
	authoritative: boolean;
}

function isValidEntry(entry: unknown): entry is Entry {
	if (!entry || typeof entry !== "object") return false;
	const candidate = entry as Partial<Entry>;
	const time =
		typeof candidate.capturedAt === "string"
			? Date.parse(candidate.capturedAt)
			: NaN;
	return (
		Number.isFinite(time) &&
		typeof candidate.usedPercent === "number" &&
		Number.isFinite(candidate.usedPercent) &&
		candidate.usedPercent >= 0 &&
		candidate.usedPercent <= 100
	);
}

function measureGroups(groups: Group[]): {
	count: number;
	maxTime: number;
} {
	let count = 0;
	let maxTime = -Infinity;
	for (const group of groups) {
		if (
			!group ||
			!IMPORTABLE_SERIES_NAMES.has(group.name) ||
			!Array.isArray(group.entries)
		) {
			continue;
		}
		for (const item of group.entries) {
			if (!isValidEntry(item)) continue;
			count++;
			const time = Date.parse(item.capturedAt);
			if (time > maxTime) maxTime = time;
		}
	}
	return { count, maxTime };
}

/**
 * Selects the single active account bucket from a CodexBar provider history JSON.
 * Respects `preferredAccountKey` when present; otherwise selects the most recently
 * active scoped account (tie-breaking on Codex UUID identity) or falls back to `unscoped`.
 */
function selectPreferredHistoryBucket(
	provider: QuotaProviderId,
	history: History | null | undefined,
): SelectedBucket | null {
	if (!history || typeof history !== "object") return null;

	const preferred =
		typeof history.preferredAccountKey === "string"
			? history.preferredAccountKey.trim()
			: "";

	if (preferred === "__unscoped__") {
		if (
			Array.isArray(history.unscoped) &&
			measureGroups(history.unscoped).count > 0
		) {
			return { rawKey: "", groups: history.unscoped, authoritative: true };
		}
	}

	if (
		preferred &&
		history.accounts &&
		Array.isArray(history.accounts[preferred])
	) {
		const preferredGroups = history.accounts[preferred];
		if (measureGroups(preferredGroups).count > 0) {
			return {
				rawKey: preferred,
				groups: preferredGroups,
				authoritative: true,
			};
		}
	}

	const accountCandidates: Array<{
		rawKey: string;
		groups: Group[];
		maxTime: number;
		hasUuid: boolean;
		count: number;
	}> = [];
	for (const [rawKey, groups] of Object.entries(history.accounts ?? {})) {
		if (!Array.isArray(groups)) continue;
		const stats = measureGroups(groups);
		if (stats.count === 0) continue;
		accountCandidates.push({
			rawKey,
			groups,
			maxTime: stats.maxTime,
			hasUuid: provider === "codex" && CODEX_ACCOUNT_UUID_RE.test(rawKey),
			count: stats.count,
		});
	}

	if (accountCandidates.length > 0) {
		accountCandidates.sort((a, b) => {
			if (a.maxTime !== b.maxTime) return b.maxTime - a.maxTime;
			if (a.hasUuid !== b.hasUuid) return a.hasUuid ? -1 : 1;
			if (a.count !== b.count) return b.count - a.count;
			return a.rawKey.localeCompare(b.rawKey);
		});
		const winner = accountCandidates[0];
		if (winner) {
			return {
				rawKey: winner.rawKey,
				groups: winner.groups,
				authoritative: false,
			};
		}
	}

	if (Array.isArray(history.unscoped)) {
		return { rawKey: "", groups: history.unscoped, authoritative: false };
	}

	return null;
}

function shouldSkipAntigravityObservationsInGroups(groups: Group[]): boolean {
	let maxStructuredTime: number | null = null;
	let maxObservationTime: number | null = null;
	for (const group of groups) {
		if (!group || !Array.isArray(group.entries)) continue;
		const isObservation = ANTIGRAVITY_OBSERVATION_SERIES.has(group.name);
		const isStructured =
			group.name === "session" ||
			group.name === "weekly" ||
			group.name === "antigravityClaudeGPTSession" ||
			group.name === "antigravityClaudeGPTWeekly";
		if (!isObservation && !isStructured) continue;
		for (const item of group.entries) {
			if (!isValidEntry(item)) continue;
			const time = Date.parse(item.capturedAt);
			if (isStructured) {
				if (maxStructuredTime === null || time > maxStructuredTime) {
					maxStructuredTime = time;
				}
			} else if (maxObservationTime === null || time > maxObservationTime) {
				maxObservationTime = time;
			}
		}
	}
	return (
		maxStructuredTime !== null &&
		(maxObservationTime === null || maxStructuredTime >= maxObservationTime)
	);
}

function tableExists(db: StoreDatabase, name: string): boolean {
	return Boolean(
		db
			.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
			.get(name),
	);
}

function isReadOnlySqliteError(error: unknown, db?: StoreDatabase): boolean {
	const msg = error instanceof Error ? error.message : String(error);
	if (/readonly|read-only/i.test(msg)) {
		return true;
	}
	if (/unable to open database file/i.test(msg) && db) {
		try {
			const mode = db
				.query<{ journal_mode: string }, []>("PRAGMA journal_mode")
				.get()?.journal_mode;
			return mode?.toLowerCase() === "wal";
		} catch {
			return false;
		}
	}
	return false;
}

function readSettingSafe(db: StoreDatabase, key: string): string | null {
	if (!tableExists(db, "settings")) {
		return null;
	}
	const row = db
		.query<{ value: string }, [string]>(
			"SELECT value FROM settings WHERE key = ?",
		)
		.get(key);
	return row?.value ?? null;
}

function parseNonNegativeIntSetting(raw: string | null): number | null {
	if (raw === null) return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const parsed = Number(trimmed);
	return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function ensureSettingsTable(db: StoreDatabase): void {
	db.exec(
		"CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
	);
}

function writeSettingSafe(db: StoreDatabase, key: string, value: string): void {
	ensureSettingsTable(db);
	db.query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(
		key,
		value,
	);
}

function deleteSettingSafe(db: StoreDatabase, key: string): void {
	if (!tableExists(db, "settings")) {
		return;
	}
	db.query("DELETE FROM settings WHERE key = ?").run(key);
}

function getCodexBarColumns(db: StoreDatabase): Set<string> {
	return new Set(
		db
			.query<{ name: string }, []>("PRAGMA table_info(codexbar_history)")
			.all()
			.map((row) => row.name),
	);
}

function ensureCodexBarColumns(db: StoreDatabase): Set<string> {
	const cols = getCodexBarColumns(db);
	if (cols.size === 0) return cols;
	if (!cols.has("source")) {
		db.exec(
			"ALTER TABLE codexbar_history ADD COLUMN source TEXT NOT NULL DEFAULT 'history_json';",
		);
		cols.add("source");
	}
	if (!cols.has("imported_at")) {
		db.exec("ALTER TABLE codexbar_history ADD COLUMN imported_at INTEGER;");
		cols.add("imported_at");
	}
	return cols;
}

function ensureCodexBarTableAndColumns(db: StoreDatabase): void {
	db.exec(`CREATE TABLE IF NOT EXISTS codexbar_history (
 provider_id TEXT NOT NULL, account_key TEXT NOT NULL, window_id TEXT NOT NULL,
 label TEXT NOT NULL, fetched_at INTEGER NOT NULL, used REAL NOT NULL, resets_at INTEGER,
 source TEXT NOT NULL DEFAULT 'history_json', imported_at INTEGER,
 PRIMARY KEY(provider_id,account_key,window_id,fetched_at)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_codexbar_history_time ON codexbar_history (fetched_at);
CREATE INDEX IF NOT EXISTS idx_codexbar_history_provider_time ON codexbar_history (provider_id, fetched_at);`);
	ensureCodexBarColumns(db);
}

function readActiveNativeAccountKeys(
	db: StoreDatabase,
): Map<QuotaProviderId, string[]> {
	const result = new Map<QuotaProviderId, string[]>();
	if (!tableExists(db, "quota_snapshots")) return result;
	const rows = db
		.query<{ provider_id: string; account_key: string }, []>(
			"SELECT DISTINCT provider_id, account_key FROM quota_snapshots WHERE fetch_status = 'ok'",
		)
		.all();
	const grouped = new Map<QuotaProviderId, string[]>();
	for (const row of rows) {
		const pid = row.provider_id as QuotaProviderId;
		const list = grouped.get(pid) ?? [];
		list.push(row.account_key);
		grouped.set(pid, list);
	}
	for (const [pid, keys] of grouped) {
		const nonDefault = keys.filter((k) => k !== "default" && k !== "");
		result.set(pid, nonDefault.length > 0 ? nonDefault : keys);
	}
	return result;
}

function hasNativeAntigravitySummary(db: StoreDatabase): boolean {
	if (!tableExists(db, "quota_snapshots")) return false;
	return Boolean(
		db
			.query(
				"SELECT 1 FROM quota_snapshots WHERE provider_id = 'antigravity' AND fetch_status = 'ok' AND windows_json LIKE '%antigravity-quota-summary-%' LIMIT 1",
			)
			.get(),
	);
}

interface AccountStatsRow {
	provider_id: string;
	account_key: string;
	max_fetched_at: number;
	row_count: number;
}

function selectPrimaryCodexBarAccountKey(
	accounts: readonly AccountStatsRow[],
): string | null {
	if (accounts.length === 0) return null;
	const sorted = [...accounts].sort((a, b) => {
		if (a.max_fetched_at !== b.max_fetched_at) {
			return b.max_fetched_at - a.max_fetched_at;
		}
		const aOpaque = a.account_key.startsWith("codexbar-");
		const bOpaque = b.account_key.startsWith("codexbar-");
		if (aOpaque !== bOpaque) return aOpaque ? 1 : -1;
		if (a.row_count !== b.row_count) return b.row_count - a.row_count;
		return a.account_key.localeCompare(b.account_key);
	});
	return sorted[0]?.account_key ?? null;
}

export class CodexBarNotFoundError extends Error {
	constructor(message = "No supported CodexBar quota history found") {
		super(message);
		this.name = "CodexBarNotFoundError";
	}
}

export class CodexBarImportError extends Error {
	constructor(message = "Failed to read or parse CodexBar quota history") {
		super(message);
		this.name = "CodexBarImportError";
	}
}

interface DecontaminateResult {
	deleted: number;
	updated: number;
	mutatedProviders: Set<QuotaProviderId>;
}

function decontaminateCodexBarHistoryInternal(
	db: StoreDatabase,
): DecontaminateResult {
	if (!tableExists(db, "codexbar_history")) {
		return { deleted: 0, updated: 0, mutatedProviders: new Set() };
	}

	return db.transaction(() => {
		const cols = ensureCodexBarColumns(db);
		let deleted = 0;
		let updated = 0;
		const mutatedProviders = new Set<QuotaProviderId>();

		// 0. Remove any synthetic backfill rows if they exist from prior versions.
		if (cols.has("source")) {
			const backfillProviders = db
				.query<{ provider_id: string }, []>(
					"SELECT DISTINCT provider_id FROM codexbar_history WHERE source IN ('backfill', 'usage_history:backfill')",
				)
				.all();
			if (backfillProviders.length > 0) {
				const delBackfill = db
					.query(
						"DELETE FROM codexbar_history WHERE source IN ('backfill', 'usage_history:backfill')",
					)
					.run();
				deleted += delBackfill.changes;
				for (const row of backfillProviders) {
					mutatedProviders.add(row.provider_id as QuotaProviderId);
				}
			}
		}

		// 1. Remap legacy CodexBar window IDs and labels to canonical native IDs.
		const distinctWindows = db
			.query<{ provider_id: string; window_id: string; label: string }, []>(
				"SELECT DISTINCT provider_id, window_id, label FROM codexbar_history",
			)
			.all();

		const insertMappedStmt = db.prepare(
			`INSERT OR IGNORE INTO codexbar_history
				(provider_id, account_key, window_id, label, fetched_at, used, resets_at, source, imported_at)
			SELECT provider_id, account_key, ?1, ?2, fetched_at, used, resets_at, source, imported_at
			FROM codexbar_history
			WHERE provider_id = ?3 AND window_id = ?4 AND label = ?5`,
		);
		const deleteOldWindowStmt = db.prepare(
			"DELETE FROM codexbar_history WHERE provider_id = ?1 AND window_id = ?2 AND label = ?3",
		);
		const updateLabelStmt = db.prepare(
			"UPDATE codexbar_history SET label = ?1 WHERE provider_id = ?2 AND window_id = ?3 AND label = ?4",
		);

		for (const row of distinctWindows) {
			const resolved = resolveCodexBarWindow(
				row.provider_id as QuotaProviderId,
				row.window_id,
			);
			if (!resolved) continue;
			const [targetId, targetLabel] = resolved;
			if (targetId !== row.window_id) {
				const ins = insertMappedStmt.run(
					targetId,
					targetLabel,
					row.provider_id,
					row.window_id,
					row.label,
				);
				const del = deleteOldWindowStmt.run(
					row.provider_id,
					row.window_id,
					row.label,
				);
				updated += ins.changes;
				deleted += Math.max(0, del.changes - ins.changes);
				if (ins.changes > 0 || del.changes > 0) {
					mutatedProviders.add(row.provider_id as QuotaProviderId);
				}
			} else if (targetLabel !== row.label) {
				const upd = updateLabelStmt.run(
					targetLabel,
					row.provider_id,
					row.window_id,
					row.label,
				);
				updated += upd.changes;
				if (upd.changes > 0) {
					mutatedProviders.add(row.provider_id as QuotaProviderId);
				}
			}
		}

		// 2. Remove stale cadence-less Antigravity observation rows when structured data supersedes them.
		const structuredSummary = db
			.query<{ max_t: number | null }, []>(
				`SELECT MAX(fetched_at) AS max_t FROM codexbar_history
				WHERE provider_id = 'antigravity'
				AND window_id IN (
					'antigravity-quota-summary-gemini-5h',
					'antigravity-quota-summary-gemini-weekly',
					'antigravity-quota-summary-3p-5h',
					'antigravity-quota-summary-3p-weekly'
				)`,
			)
			.get();
		const obsSummary = db
			.query<{ max_t: number | null }, []>(
				`SELECT MAX(fetched_at) AS max_t FROM codexbar_history
				WHERE provider_id = 'antigravity'
				AND window_id IN ('antigravityGemini', 'antigravityClaudeGPT', 'gemini', 'claude-gpt')`,
			)
			.get();
		const nativeHasSummary = hasNativeAntigravitySummary(db);
		if (
			obsSummary?.max_t !== null &&
			obsSummary?.max_t !== undefined &&
			(nativeHasSummary ||
				(structuredSummary?.max_t !== null &&
					structuredSummary?.max_t !== undefined &&
					structuredSummary.max_t >= obsSummary.max_t))
		) {
			const res = db
				.query(
					`DELETE FROM codexbar_history
					WHERE provider_id = 'antigravity'
					AND window_id IN ('antigravityGemini', 'antigravityClaudeGPT', 'gemini', 'claude-gpt')`,
				)
				.run();
			if (res.changes > 0) {
				deleted += res.changes;
				mutatedProviders.add("antigravity");
			}
		}

		// 3. Remove duplicate, abandoned, or superseded accounts per provider (including UUIDs).
		const nativeAccounts = readActiveNativeAccountKeys(db);
		const accountStats = db
			.query<AccountStatsRow, []>(
				`SELECT provider_id, account_key, MAX(fetched_at) AS max_fetched_at, COUNT(*) AS row_count
				FROM codexbar_history
				GROUP BY provider_id, account_key`,
			)
			.all();
		const byProvider = new Map<QuotaProviderId, AccountStatsRow[]>();
		for (const row of accountStats) {
			const pid = row.provider_id as QuotaProviderId;
			const list = byProvider.get(pid) ?? [];
			list.push(row);
			byProvider.set(pid, list);
		}

		const deleteAccountStmt = db.prepare(
			"DELETE FROM codexbar_history WHERE provider_id = ?1 AND account_key = ?2",
		);
		for (const [pid, rows] of byProvider) {
			const nativeKeys = new Set(nativeAccounts.get(pid) ?? []);
			const matchedNative = rows.filter((r) => nativeKeys.has(r.account_key));
			if (matchedNative.length > 0) {
				for (const row of rows) {
					if (!nativeKeys.has(row.account_key)) {
						const ch = deleteAccountStmt.run(pid, row.account_key).changes;
						if (ch > 0) {
							deleted += ch;
							mutatedProviders.add(pid);
						}
					}
				}
				continue;
			}
			if (rows.length > 1) {
				const primaryKey = selectPrimaryCodexBarAccountKey(rows);
				for (const row of rows) {
					if (row.account_key !== primaryKey) {
						const ch = deleteAccountStmt.run(pid, row.account_key).changes;
						if (ch > 0) {
							deleted += ch;
							mutatedProviders.add(pid);
						}
					}
				}
			}
		}

		// 4. Remove leaked `codexbar-*` window entries and purge observations for mutated providers.
		if (tableExists(db, "quota_capacity_observations")) {
			const obsDel = db
				.query(
					"DELETE FROM quota_capacity_observations WHERE window_id LIKE 'codexbar-%'",
				)
				.run();
			deleted += obsDel.changes;
			if (mutatedProviders.size > 0) {
				const deleteProviderObs = db.prepare(
					"DELETE FROM quota_capacity_observations WHERE provider_id = ?1",
				);
				for (const pid of mutatedProviders) {
					deleteProviderObs.run(pid);
				}
			}
		}

		return { deleted, updated, mutatedProviders };
	})();
}

/**
 * Heals pre-existing polluted `codexbar_history` rows (and any `codexbar-*`
 * capacity observations) in place without modifying native `quota_snapshots`.
 * Idempotent: subsequent runs on a clean database perform zero mutations.
 */
export function decontaminateCodexBarHistory(db: StoreDatabase): {
	deleted: number;
	updated: number;
} {
	const { deleted, updated } = decontaminateCodexBarHistoryInternal(db);
	return { deleted, updated };
}

const ensuredImportLogicVersion = new WeakSet<StoreDatabase>();

/**
 * Ensures `codexbar_history` and derived capacity observations match the current
 * `CODEXBAR_IMPORT_LOGIC_VERSION`, reconciling stale versions automatically.
 * Safe to call on read-only SQLite connections.
 */
export function ensureCodexBarImportLogicVersion(db: StoreDatabase): void {
	if (ensuredImportLogicVersion.has(db)) {
		return;
	}
	if (!tableExists(db, "codexbar_history")) {
		return;
	}
	const stored = parseNonNegativeIntSetting(
		readSettingSafe(db, CODEXBAR_IMPORT_LOGIC_VERSION_KEY),
	);
	if (stored === CODEXBAR_IMPORT_LOGIC_VERSION) {
		ensuredImportLogicVersion.add(db);
		return;
	}
	try {
		db.transaction(() => {
			const presentProviders = db
				.query<{ provider_id: string }, []>(
					"SELECT DISTINCT provider_id FROM codexbar_history",
				)
				.all()
				.map((r) => r.provider_id as QuotaProviderId);
			const res = decontaminateCodexBarHistoryInternal(db);
			const affectedProviders = new Set<QuotaProviderId>([
				...presentProviders,
				...res.mutatedProviders,
			]);
			if (
				affectedProviders.size > 0 &&
				tableExists(db, "quota_capacity_observations")
			) {
				const deleteProviderObs = db.prepare(
					"DELETE FROM quota_capacity_observations WHERE provider_id = ?1",
				);
				for (const pid of affectedProviders) {
					deleteProviderObs.run(pid);
				}
			}
			writeSettingSafe(
				db,
				CODEXBAR_IMPORT_LOGIC_VERSION_KEY,
				String(CODEXBAR_IMPORT_LOGIC_VERSION),
			);
		})();
		ensuredImportLogicVersion.add(db);
	} catch (error) {
		if (isReadOnlySqliteError(error, db)) {
			return;
		}
		throw error;
	}
}

export function getCodexBarImportStatus(
	db: StoreDatabase,
): CodexBarImportStatus {
	ensureCodexBarImportLogicVersion(db);
	const storedVersion = parseNonNegativeIntSetting(
		readSettingSafe(db, CODEXBAR_IMPORT_LOGIC_VERSION_KEY),
	);
	const logicVersion = storedVersion ?? CODEXBAR_IMPORT_LOGIC_VERSION;

	if (!tableExists(db, "codexbar_history")) {
		return {
			totalPoints: 0,
			providerCount: 0,
			providers: [],
			earliestAt: null,
			latestAt: null,
			importedAt: null,
			logicVersion,
		};
	}

	const cols = getCodexBarColumns(db);
	const hasImportedAtCol = cols.has("imported_at");
	const summary = db
		.query<
			{
				total_points: number;
				earliest_at: number | null;
				latest_at: number | null;
				max_imported_at: number | null;
			},
			[]
		>(
			`SELECT
				COUNT(*) AS total_points,
				MIN(fetched_at) AS earliest_at,
				MAX(fetched_at) AS latest_at,
				${hasImportedAtCol ? "MAX(imported_at)" : "NULL"} AS max_imported_at
			FROM codexbar_history`,
		)
		.get();

	const totalPoints = summary?.total_points ?? 0;
	if (totalPoints === 0) {
		return {
			totalPoints: 0,
			providerCount: 0,
			providers: [],
			earliestAt: null,
			latestAt: null,
			importedAt: null,
			logicVersion,
		};
	}

	const providers = db
		.query<{ provider_id: string }, []>(
			"SELECT DISTINCT provider_id FROM codexbar_history ORDER BY provider_id ASC",
		)
		.all()
		.map((r) => r.provider_id)
		.filter((id): id is QuotaProviderId => QUOTA_PROVIDER_SET.has(id));

	const storedImportedAt = parseNonNegativeIntSetting(
		readSettingSafe(db, CODEXBAR_IMPORTED_AT_KEY),
	);
	const importedAt =
		storedImportedAt ??
		(typeof summary?.max_imported_at === "number" &&
		Number.isFinite(summary.max_imported_at) &&
		summary.max_imported_at > 0
			? summary.max_imported_at
			: null);

	return {
		totalPoints,
		providerCount: providers.length,
		providers,
		earliestAt: summary?.earliest_at ?? null,
		latestAt: summary?.latest_at ?? null,
		importedAt,
		logicVersion,
	};
}

export function clearCodexBarHistory(db: StoreDatabase): CodexBarClearResult {
	ensuredImportLogicVersion.delete(db);
	return db.transaction(() => {
		let deletedPoints = 0;
		const affectedProviders = tableExists(db, "codexbar_history")
			? db
					.query<{ provider_id: string }, []>(
						"SELECT DISTINCT provider_id FROM codexbar_history",
					)
					.all()
					.map((r) => r.provider_id)
			: [];
		const clearedProviders = affectedProviders.length;

		if (tableExists(db, "codexbar_history")) {
			deletedPoints = db.query("DELETE FROM codexbar_history").run().changes;
		}

		if (
			affectedProviders.length > 0 &&
			tableExists(db, "quota_capacity_observations")
		) {
			const deleteProviderObs = db.prepare(
				"DELETE FROM quota_capacity_observations WHERE provider_id = ?1",
			);
			for (const pid of affectedProviders) {
				deleteProviderObs.run(pid);
			}
		}

		deleteSettingSafe(db, CODEXBAR_IMPORTED_AT_KEY);
		if (tableExists(db, "settings")) {
			writeSettingSafe(
				db,
				CODEXBAR_IMPORT_LOGIC_VERSION_KEY,
				String(CODEXBAR_IMPORT_LOGIC_VERSION),
			);
		}

		return { deletedPoints, clearedProviders };
	})();
}

interface ParsedCodexBarCandidate {
	provider: QuotaProviderId;
	accountKey: string;
	rawWindowName: string;
	windowId: string;
	label: string;
	fetchedAt: number;
	used: number;
	resetsAt: number | null;
	source: string;
}

interface LoadedCodexBarImportInput {
	candidates: ParsedCodexBarCandidate[];
	exclusiveAccountByProvider: Map<QuotaProviderId, string>;
	skipped: number;
	errors: string[];
}

function loadCodexBarImportInput(root: string): LoadedCodexBarImportInput {
	const candidates: ParsedCodexBarCandidate[] = [];
	const activeAccountKeysByProvider = new Map<QuotaProviderId, string>();
	const exclusiveAccountByProvider = new Map<QuotaProviderId, string>();
	const errors: string[] = [];
	let skipped = 0;

	function pushCandidate(
		provider: QuotaProviderId,
		key: string,
		name: string,
		e: Entry,
		source: string,
	): boolean {
		if (!e || typeof e !== "object") {
			skipped++;
			return false;
		}
		const time =
			typeof e.capturedAt === "string" ? Date.parse(e.capturedAt) : NaN;
		const resolvedWindow = resolveCodexBarWindow(provider, name);
		if (
			!resolvedWindow ||
			!IMPORTABLE_SERIES_NAMES.has(name) ||
			!Number.isFinite(time) ||
			!Number.isFinite(e.usedPercent) ||
			e.usedPercent < 0 ||
			e.usedPercent > 100
		) {
			skipped++;
			return false;
		}
		const [windowId, label] = resolvedWindow;
		const accountKey = resolveCodexBarAccountKey(provider, key);
		const reset = typeof e.resetsAt === "string" ? Date.parse(e.resetsAt) : NaN;
		candidates.push({
			provider,
			accountKey,
			rawWindowName: name,
			windowId,
			label,
			fetchedAt: time,
			used: e.usedPercent,
			resetsAt: Number.isFinite(reset) ? reset : null,
			source,
		});
		return true;
	}

	const historyDir = join(root, "com.steipete.codexbar", "history");
	let historyDirExists = false;
	try {
		historyDirExists = existsSync(historyDir);
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		errors.push(`Failed to inspect CodexBar history directory: ${msg}`);
	}

	if (historyDirExists) {
		let dirEntries: string[] = [];
		try {
			dirEntries = readdirSync(historyDir).sort();
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			errors.push(`Failed to read CodexBar history directory: ${msg}`);
		}

		for (const entry of dirEntries) {
			if (!entry.endsWith(".json")) continue;
			const provider = resolveCodexBarProvider(entry.slice(0, -5));
			if (!provider) continue;

			let rawJson: string;
			try {
				rawJson = readFileSync(join(historyDir, entry), "utf8");
			} catch (error) {
				skipped++;
				const msg = error instanceof Error ? error.message : String(error);
				errors.push(`Failed to read ${entry}: ${msg}`);
				continue;
			}

			let parsedUnknown: unknown;
			try {
				parsedUnknown = JSON.parse(rawJson);
			} catch (error) {
				skipped++;
				const msg = error instanceof Error ? error.message : String(error);
				errors.push(`Corrupt JSON in ${entry}: ${msg}`);
				continue;
			}

			if (
				!parsedUnknown ||
				typeof parsedUnknown !== "object" ||
				Array.isArray(parsedUnknown)
			) {
				skipped++;
				errors.push(`Invalid CodexBar history object in ${entry}`);
				continue;
			}

			const history = parsedUnknown as History;
			const selected = selectPreferredHistoryBucket(provider, history);
			if (!selected) continue;

			const resolvedAccountKey = resolveCodexBarAccountKey(
				provider,
				selected.rawKey,
			);
			if (selected.authoritative || selected.rawKey !== "") {
				activeAccountKeysByProvider.set(provider, resolvedAccountKey);
				exclusiveAccountByProvider.set(provider, resolvedAccountKey);
			}

			const skipObservations =
				provider === "antigravity" &&
				shouldSkipAntigravityObservationsInGroups(selected.groups);

			for (const group of selected.groups) {
				if (!group || !Array.isArray(group.entries)) continue;
				if (
					skipObservations &&
					ANTIGRAVITY_OBSERVATION_SERIES.has(group.name)
				) {
					continue;
				}
				for (const item of group.entries) {
					pushCandidate(
						provider,
						selected.rawKey,
						group.name,
						item,
						"history_json",
					);
				}
			}
		}
	}

	const log = join(root, "CodexBar", "usage-history.jsonl");
	let logExists = false;
	try {
		logExists = existsSync(log);
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		errors.push(`Failed to inspect CodexBar usage history log: ${msg}`);
	}

	if (logExists) {
		let rawLog = "";
		let logReadFailed = false;
		try {
			rawLog = readFileSync(log, "utf8");
		} catch (error) {
			skipped++;
			logReadFailed = true;
			const msg = error instanceof Error ? error.message : String(error);
			errors.push(`Failed to read usage-history.jsonl: ${msg}`);
		}

		if (!logReadFailed) {
			let jsonlParseErrors = 0;
			let jsonlValidCount = 0;
			for (const line of rawLog.split("\n")) {
				if (!line.trim()) continue;
				let sampleUnknown: unknown;
				try {
					sampleUnknown = JSON.parse(line);
				} catch {
					skipped++;
					jsonlParseErrors++;
					continue;
				}
				if (
					!sampleUnknown ||
					typeof sampleUnknown !== "object" ||
					Array.isArray(sampleUnknown)
				) {
					skipped++;
					jsonlParseErrors++;
					continue;
				}
				const sample = sampleUnknown as Omit<Entry, "capturedAt"> & {
					provider?: unknown;
					accountKey?: unknown;
					source?: unknown;
					windowKind?: unknown;
					windowMinutes?: unknown;
					sampledAt?: unknown;
				};
				const provider =
					typeof sample.provider === "string"
						? resolveCodexBarProvider(sample.provider)
						: null;
				if (!provider) continue;

				const sampleSource =
					typeof sample.source === "string" && sample.source.trim()
						? sample.source.trim().toLowerCase()
						: "live";
				if (sampleSource === "backfill") {
					continue;
				}

				const rawKey =
					typeof sample.accountKey === "string" ? sample.accountKey : "";
				const expectedAccountKey = activeAccountKeysByProvider.get(provider);
				if (
					expectedAccountKey !== undefined &&
					resolveCodexBarAccountKey(provider, rawKey) !== expectedAccountKey
				) {
					continue;
				}
				const mins = sample.windowMinutes;
				const hasValidMinutes =
					typeof mins === "number" && Number.isFinite(mins);
				const name =
					sample.windowKind === "secondary" &&
					hasValidMinutes &&
					mins >= 10070 &&
					mins <= 10090
						? "weekly"
						: sample.windowKind === "primary" &&
								hasValidMinutes &&
								mins >= 295 &&
								mins <= 305
							? "session"
							: "";
				if (
					pushCandidate(
						provider,
						rawKey,
						name,
						{
							...sample,
							capturedAt:
								typeof sample.sampledAt === "string" ? sample.sampledAt : "",
						},
						`usage_history:${sampleSource}`,
					)
				) {
					jsonlValidCount++;
				}
			}
			if (jsonlParseErrors > 0 && jsonlValidCount === 0) {
				errors.push("Corrupt JSON lines in usage-history.jsonl");
			}
		}
	}

	return {
		candidates,
		exclusiveAccountByProvider,
		skipped,
		errors,
	};
}

export function importCodexBar(
	db: StoreDatabase,
	root: string,
	nowMs = Date.now(),
) {
	ensuredImportLogicVersion.delete(db);
	const input = loadCodexBarImportInput(root);
	const nativeHasSummary = hasNativeAntigravitySummary(db);
	const candidates = nativeHasSummary
		? input.candidates.filter(
				(item) =>
					!(
						item.provider === "antigravity" &&
						ANTIGRAVITY_OBSERVATION_SERIES.has(item.rawWindowName)
					),
			)
		: input.candidates;
	if (candidates.length === 0) {
		if (input.errors.length > 0) {
			throw new CodexBarImportError(input.errors[0]);
		}
		throw new CodexBarNotFoundError();
	}

	const counts = { inserted: 0, duplicates: 0, skipped: input.skipped };
	const result = db.transaction(() => {
		ensureCodexBarTableAndColumns(db);

		const storedVersion = parseNonNegativeIntSetting(
			readSettingSafe(db, CODEXBAR_IMPORT_LOGIC_VERSION_KEY),
		);
		const preExistingProviders =
			storedVersion !== CODEXBAR_IMPORT_LOGIC_VERSION
				? db
						.query<{ provider_id: string }, []>(
							"SELECT DISTINCT provider_id FROM codexbar_history",
						)
						.all()
						.map((r) => r.provider_id as QuotaProviderId)
				: [];

		const decontamBefore = decontaminateCodexBarHistoryInternal(db);
		const updatedProviders = new Set<QuotaProviderId>([
			...preExistingProviders,
			...decontamBefore.mutatedProviders,
		]);

		const insert = db.query(
			`INSERT INTO codexbar_history
				(provider_id, account_key, window_id, label, fetched_at, used, resets_at, source, imported_at)
			VALUES (?,?,?,?,?,?,?,?,?)
			ON CONFLICT DO NOTHING`,
		);
		const deleteOtherCodexBarAccounts = db.prepare(
			"DELETE FROM codexbar_history WHERE provider_id = ?1 AND account_key != ?2",
		);

		for (const [
			provider,
			resolvedAccountKey,
		] of input.exclusiveAccountByProvider) {
			const removed = deleteOtherCodexBarAccounts.run(
				provider,
				resolvedAccountKey,
			);
			if (removed.changes > 0) {
				updatedProviders.add(provider);
			}
		}

		for (const item of candidates) {
			const insertResult = insert.run(
				item.provider,
				item.accountKey,
				item.windowId,
				item.label,
				item.fetchedAt,
				item.used,
				item.resetsAt,
				item.source,
				nowMs,
			);
			if (insertResult.changes) {
				counts.inserted++;
				updatedProviders.add(item.provider);
			} else {
				counts.duplicates++;
			}
		}

		const decontamAfter = decontaminateCodexBarHistoryInternal(db);
		for (const pid of decontamAfter.mutatedProviders) {
			updatedProviders.add(pid);
		}

		if (
			updatedProviders.size > 0 &&
			tableExists(db, "quota_capacity_observations")
		) {
			const deleteProviderObservations = db.prepare(
				"DELETE FROM quota_capacity_observations WHERE provider_id = ?1",
			);
			for (const providerId of updatedProviders) {
				deleteProviderObservations.run(providerId);
			}
		}

		if (!counts.inserted && !counts.duplicates) {
			if (input.errors.length > 0) {
				throw new CodexBarImportError(input.errors[0]);
			}
			throw new CodexBarNotFoundError();
		}

		writeSettingSafe(
			db,
			CODEXBAR_IMPORT_LOGIC_VERSION_KEY,
			String(CODEXBAR_IMPORT_LOGIC_VERSION),
		);
		writeSettingSafe(db, CODEXBAR_IMPORTED_AT_KEY, String(nowMs));

		return counts;
	})();
	ensuredImportLogicVersion.add(db);
	return result;
}

interface ImportedPoint {
	provider_id: QuotaProviderId;
	account_key: string;
	window_id: string;
	label: string;
	fetched_at: number;
	used: number;
	resets_at: number | null;
}

export function mergeCodexBarHistory(
	db: StoreDatabase,
	options: ReadQuotaHistoryOptions,
	series: Map<string, QuotaHistorySeries>,
) {
	if (!tableExists(db, "codexbar_history")) return;

	ensureCodexBarImportLogicVersion(db);

	const cols = getCodexBarColumns(db);
	const sourceFilter = cols.has("source")
		? "AND source NOT IN ('backfill', 'usage_history:backfill')"
		: "";

	const nativeAccountsByProvider = readActiveNativeAccountKeys(db);
	const accountStats = db
		.query<AccountStatsRow, [string | null]>(
			`SELECT provider_id, account_key, MAX(fetched_at) AS max_fetched_at, COUNT(*) AS row_count
			FROM codexbar_history
			WHERE (?1 IS NULL OR provider_id = ?1)
			${sourceFilter}
			GROUP BY provider_id, account_key`,
		)
		.all(options.providerId ?? null);

	const statsByProvider = new Map<QuotaProviderId, AccountStatsRow[]>();
	for (const stat of accountStats) {
		const pid = stat.provider_id as QuotaProviderId;
		const list = statsByProvider.get(pid) ?? [];
		list.push(stat);
		statsByProvider.set(pid, list);
	}

	// Resolve which codexbar_history account_key(s) are eligible per provider.
	const allowedAccountKeysByProvider = new Map<QuotaProviderId, Set<string>>();
	for (const [pid, stats] of statsByProvider) {
		const nativeKeys = nativeAccountsByProvider.get(pid) ?? [];
		const nativeSet = new Set(nativeKeys);
		const primaryCbKey = selectPrimaryCodexBarAccountKey(stats);

		if (options.accountKey !== undefined) {
			const exact = stats.filter((s) => s.account_key === options.accountKey);
			if (exact.length > 0) {
				allowedAccountKeysByProvider.set(
					pid,
					new Set(exact.map((s) => s.account_key)),
				);
				continue;
			}
			const canLinkSingleNative =
				nativeKeys.length === 1 && nativeKeys[0] === options.accountKey;
			const canLinkDefaultWithoutNative =
				nativeKeys.length === 0 && options.accountKey === "default";
			const allowNonOpaqueLink = options.accountKey === "default";
			if (
				(canLinkSingleNative || canLinkDefaultWithoutNative) &&
				primaryCbKey &&
				(primaryCbKey.startsWith("codexbar-") || allowNonOpaqueLink)
			) {
				allowedAccountKeysByProvider.set(pid, new Set([primaryCbKey]));
			}
			continue;
		}

		const matchedNative = stats.filter((s) => nativeSet.has(s.account_key));
		if (matchedNative.length > 0) {
			allowedAccountKeysByProvider.set(
				pid,
				new Set(matchedNative.map((s) => s.account_key)),
			);
		} else if (primaryCbKey) {
			allowedAccountKeysByProvider.set(pid, new Set([primaryCbKey]));
		}
	}

	if (allowedAccountKeysByProvider.size === 0) return;

	// Check whether Antigravity structured data supersedes cadence-less observation rows.
	let suppressAntigravityObservations = false;
	if (
		(!options.providerId || options.providerId === "antigravity") &&
		statsByProvider.has("antigravity")
	) {
		const hasNative =
			hasNativeAntigravitySummary(db) ||
			Array.from(series.values()).some(
				(s) =>
					s.providerId === "antigravity" &&
					ANTIGRAVITY_STRUCTURED_WINDOW_IDS.has(s.windowId),
			);
		if (hasNative) {
			suppressAntigravityObservations = true;
		} else {
			const agTiming = db
				.query<{ max_structured: number | null; max_obs: number | null }, []>(
					`SELECT
						MAX(CASE WHEN window_id IN (
							'session', 'weekly', 'antigravityClaudeGPTSession', 'antigravityClaudeGPTWeekly',
							'antigravity-quota-summary-gemini-5h', 'antigravity-quota-summary-gemini-weekly',
							'antigravity-quota-summary-3p-5h', 'antigravity-quota-summary-3p-weekly'
						) THEN fetched_at END) AS max_structured,
						MAX(CASE WHEN window_id IN (
							'antigravityGemini', 'antigravityClaudeGPT', 'gemini', 'claude-gpt'
						) THEN fetched_at END) AS max_obs
					FROM codexbar_history WHERE provider_id = 'antigravity' ${sourceFilter}`,
				)
				.get();
			if (
				agTiming?.max_structured !== null &&
				agTiming?.max_structured !== undefined &&
				(agTiming.max_obs === null ||
					agTiming.max_obs === undefined ||
					agTiming.max_structured >= agTiming.max_obs)
			) {
				suppressAntigravityObservations = true;
			}
		}
	}

	const rows = db
		.query<ImportedPoint, [number, number, string | null]>(
			`SELECT provider_id, account_key, window_id, label, fetched_at, used, resets_at
			FROM codexbar_history
			WHERE fetched_at BETWEEN ?1 AND ?2
			AND (?3 IS NULL OR provider_id = ?3)
			${sourceFilter}
			ORDER BY fetched_at`,
		)
		.all(options.from, options.until, options.providerId ?? null);

	const touched = new Map<QuotaHistorySeries, Set<number>>();
	for (const row of rows) {
		const allowedKeys = allowedAccountKeysByProvider.get(row.provider_id);
		if (!allowedKeys?.has(row.account_key)) continue;

		if (
			row.provider_id === "antigravity" &&
			suppressAntigravityObservations &&
			ANTIGRAVITY_OBSERVATION_SERIES.has(row.window_id)
		) {
			continue;
		}

		const resolved = resolveCodexBarWindow(row.provider_id, row.window_id);
		const [windowId, windowLabel] = resolved ?? [row.window_id, row.label];

		if (options.windowId !== undefined) {
			const filterResolved = resolveCodexBarWindow(
				row.provider_id,
				options.windowId,
			);
			const normalizedFilterId = filterResolved?.[0] ?? options.windowId;
			if (normalizedFilterId !== windowId) continue;
		}

		const key = `${row.provider_id}\0${windowId}`;
		let item = series.get(key);
		if (!item) {
			item = {
				providerId: row.provider_id,
				windowId,
				windowLabel,
				points: [],
			};
			series.set(key, item);
		}
		let seen = touched.get(item);
		if (!seen) {
			seen = new Set(item.points.map((p) => p.capturedAt));
			touched.set(item, seen);
		}
		if (!seen.has(row.fetched_at)) {
			seen.add(row.fetched_at);
			item.points.push({
				capturedAt: row.fetched_at,
				windowId,
				usedPercent: row.used,
				resetsAt: row.resets_at,
				planName: null,
			});
		}
	}

	for (const item of touched.keys()) {
		item.points.sort((a, b) => a.capturedAt - b.capturedAt);
	}
}
