import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	QUOTA_PROVIDER_IDS,
	type QuotaHistorySeries,
	type QuotaProviderId,
} from "@shared/types";
import type { StoreDatabase } from "./database";
import type { ReadQuotaHistoryOptions } from "./quota-db";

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
		return Array.isArray(history.unscoped)
			? { rawKey: "", groups: history.unscoped, authoritative: true }
			: null;
	}

	if (
		preferred &&
		history.accounts &&
		Array.isArray(history.accounts[preferred])
	) {
		return {
			rawKey: preferred,
			groups: history.accounts[preferred],
			authoritative: true,
		};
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
				authoritative: Boolean(preferred),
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

/**
 * Heals pre-existing polluted `codexbar_history` rows (and any `codexbar-*`
 * capacity observations) in place without modifying native `quota_snapshots`.
 * Idempotent: subsequent runs on a clean database perform zero mutations.
 */
export function decontaminateCodexBarHistory(db: StoreDatabase): {
	deleted: number;
	updated: number;
} {
	if (!tableExists(db, "codexbar_history")) {
		return { deleted: 0, updated: 0 };
	}

	return db.transaction(() => {
		let deleted = 0;
		let updated = 0;

		// 1. Remap legacy CodexBar window IDs and labels to canonical native IDs.
		const distinctWindows = db
			.query<{ provider_id: string; window_id: string; label: string }, []>(
				"SELECT DISTINCT provider_id, window_id, label FROM codexbar_history",
			)
			.all();

		const insertMappedStmt = db.prepare(
			`INSERT OR IGNORE INTO codexbar_history
				(provider_id, account_key, window_id, label, fetched_at, used, resets_at)
			SELECT provider_id, account_key, ?1, ?2, fetched_at, used, resets_at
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
			} else if (targetLabel !== row.label) {
				const upd = updateLabelStmt.run(
					targetLabel,
					row.provider_id,
					row.window_id,
					row.label,
				);
				updated += upd.changes;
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
			deleted += res.changes;
		}

		// 3. Remove duplicate/abandoned `codexbar-*` accounts per provider.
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
					if (
						!nativeKeys.has(row.account_key) &&
						row.account_key.startsWith("codexbar-")
					) {
						deleted += deleteAccountStmt.run(pid, row.account_key).changes;
					}
				}
				continue;
			}
			if (rows.length > 1) {
				const primaryKey = selectPrimaryCodexBarAccountKey(rows);
				for (const row of rows) {
					if (
						row.account_key !== primaryKey &&
						row.account_key.startsWith("codexbar-")
					) {
						deleted += deleteAccountStmt.run(pid, row.account_key).changes;
					}
				}
			}
		}

		// 4. Remove any `codexbar-*` window entries if they leaked into capacity observations.
		if (tableExists(db, "quota_capacity_observations")) {
			const obsDel = db
				.query(
					"DELETE FROM quota_capacity_observations WHERE window_id LIKE 'codexbar-%'",
				)
				.run();
			deleted += obsDel.changes;
		}

		return { deleted, updated };
	})();
}

export function importCodexBar(db: StoreDatabase, root: string) {
	const counts = { inserted: 0, duplicates: 0, skipped: 0 };
	return db.transaction(() => {
		db.exec(`CREATE TABLE IF NOT EXISTS codexbar_history (
 provider_id TEXT NOT NULL, account_key TEXT NOT NULL, window_id TEXT NOT NULL,
 label TEXT NOT NULL, fetched_at INTEGER NOT NULL, used REAL NOT NULL, resets_at INTEGER,
 PRIMARY KEY(provider_id,account_key,window_id,fetched_at)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_codexbar_history_time ON codexbar_history (fetched_at);
CREATE INDEX IF NOT EXISTS idx_codexbar_history_provider_time ON codexbar_history (provider_id, fetched_at);`);

		decontaminateCodexBarHistory(db);

		const updatedProviders = new Set<QuotaProviderId>();
		const insert = db.query(
			"INSERT INTO codexbar_history VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
		);
		const deleteOtherCodexBarAccounts = db.prepare(
			"DELETE FROM codexbar_history WHERE provider_id = ?1 AND account_key != ?2 AND account_key LIKE 'codexbar-%'",
		);

		function add(
			provider: QuotaProviderId,
			key: string,
			name: string,
			e: Entry,
		) {
			if (!e || typeof e !== "object") {
				counts.skipped++;
				return;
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
				counts.skipped++;
				return;
			}
			const [windowId, label] = resolvedWindow;
			const accountKey = resolveCodexBarAccountKey(provider, key);
			const reset =
				typeof e.resetsAt === "string" ? Date.parse(e.resetsAt) : NaN;
			const result = insert.run(
				provider,
				accountKey,
				windowId,
				label,
				time,
				e.usedPercent,
				Number.isFinite(reset) ? reset : null,
			);
			if (result.changes) {
				counts.inserted++;
				updatedProviders.add(provider);
			} else {
				counts.duplicates++;
			}
		}

		const activeAccountKeysByProvider = new Map<QuotaProviderId, string>();
		const nativeHasSummary = hasNativeAntigravitySummary(db);

		const historyDir = join(root, "com.steipete.codexbar", "history");
		if (existsSync(historyDir)) {
			for (const entry of readdirSync(historyDir).sort()) {
				if (!entry.endsWith(".json")) continue;
				const provider = resolveCodexBarProvider(entry.slice(0, -5));
				if (!provider) continue;
				let history: History;
				try {
					history = JSON.parse(readFileSync(join(historyDir, entry), "utf8"));
				} catch {
					counts.skipped++;
					continue;
				}
				const selected = selectPreferredHistoryBucket(provider, history);
				if (!selected) continue;

				const resolvedAccountKey = resolveCodexBarAccountKey(
					provider,
					selected.rawKey,
				);
				if (selected.authoritative || selected.rawKey !== "") {
					activeAccountKeysByProvider.set(provider, resolvedAccountKey);
					const removed = deleteOtherCodexBarAccounts.run(
						provider,
						resolvedAccountKey,
					);
					if (removed.changes > 0) {
						updatedProviders.add(provider);
					}
				}

				const skipObservations =
					provider === "antigravity" &&
					(nativeHasSummary ||
						shouldSkipAntigravityObservationsInGroups(selected.groups));

				for (const group of selected.groups) {
					if (!group || !Array.isArray(group.entries)) continue;
					if (
						skipObservations &&
						ANTIGRAVITY_OBSERVATION_SERIES.has(group.name)
					) {
						continue;
					}
					for (const item of group.entries) {
						add(provider, selected.rawKey, group.name, item);
					}
				}
			}
		}

		const log = join(root, "CodexBar", "usage-history.jsonl");
		if (existsSync(log)) {
			let rawLog = "";
			try {
				rawLog = readFileSync(log, "utf8");
			} catch {
				counts.skipped++;
			}
			for (const line of rawLog.split("\n")) {
				if (!line.trim()) continue;
				let sample: Omit<Entry, "capturedAt"> & {
					provider: string;
					accountKey?: string;
					windowKind: string;
					windowMinutes: number;
					sampledAt: string;
				};
				try {
					sample = JSON.parse(line);
				} catch {
					counts.skipped++;
					continue;
				}
				const provider =
					typeof sample?.provider === "string"
						? resolveCodexBarProvider(sample.provider)
						: null;
				if (!provider) continue;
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
				add(provider, rawKey, name, {
					...sample,
					capturedAt: sample.sampledAt,
				});
			}
		}

		decontaminateCodexBarHistory(db);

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
			throw new CodexBarNotFoundError();
		}
		return counts;
	})();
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

	const nativeAccountsByProvider = readActiveNativeAccountKeys(db);
	const accountStats = db
		.query<AccountStatsRow, [string | null]>(
			`SELECT provider_id, account_key, MAX(fetched_at) AS max_fetched_at, COUNT(*) AS row_count
			FROM codexbar_history
			WHERE (?1 IS NULL OR provider_id = ?1)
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
			if (
				(canLinkSingleNative || canLinkDefaultWithoutNative) &&
				primaryCbKey &&
				primaryCbKey.startsWith("codexbar-")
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
					FROM codexbar_history WHERE provider_id = 'antigravity'`,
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
