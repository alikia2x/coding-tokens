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
	ollamacloud: "ollama-cloud",
	xai: "grok",
};

const QUOTA_PROVIDER_SET = new Set<string>(QUOTA_PROVIDER_IDS);

function resolveCodexBarProvider(slug: string): QuotaProviderId | null {
	const normalized = slug.trim().toLowerCase();
	if (QUOTA_PROVIDER_SET.has(normalized)) {
		return normalized as QuotaProviderId;
	}
	return CODEXBAR_PROVIDER_ALIASES[normalized] ?? null;
}

const windows = {
	session: ["primary", "5-hour session"],
	weekly: ["secondary", "Weekly"],
	monthly: ["monthly", "Monthly"],
	daily: ["daily", "Daily"],
	opus: ["opus", "Weekly Opus"],
	antigravityClaudeGPT: ["claude-gpt", "Claude/GPT"],
	antigravityClaudeGPTSession: ["claude-gpt-5h", "Claude/GPT 5-hour"],
	antigravityClaudeGPTWeekly: ["claude-gpt-weekly", "Claude/GPT weekly"],
	antigravityGemini: ["gemini", "Gemini"],
} as const;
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
	accounts: Record<string, Group[]>;
	unscoped: Group[];
}

export class CodexBarNotFoundError extends Error {
	constructor(message = "No supported CodexBar quota history found") {
		super(message);
		this.name = "CodexBarNotFoundError";
	}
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
		const insert = db.query(
			"INSERT INTO codexbar_history VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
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
			const safeKey = typeof key === "string" ? key : "";
			const time =
				typeof e.capturedAt === "string" ? Date.parse(e.capturedAt) : NaN;
			if (
				!Object.hasOwn(windows, name) ||
				!Number.isFinite(time) ||
				!Number.isFinite(e.usedPercent) ||
				e.usedPercent < 0 ||
				e.usedPercent > 100
			) {
				counts.skipped++;
				return;
			}
			const [id, label] = windows[name as keyof typeof windows];
			const account =
				provider === "codex"
					? /^codex:[^:]+:[^:]+:([\da-f-]{36})$/i.exec(safeKey)?.[1]
					: undefined;
			const accountKey =
				account ??
				(safeKey
					? `codexbar-${createHash("sha256").update(safeKey).digest("hex")}`
					: "codexbar-unscoped");
			const reset =
				typeof e.resetsAt === "string" ? Date.parse(e.resetsAt) : NaN;
			const result = insert.run(
				provider,
				accountKey,
				provider === "codex" ? id : name,
				label,
				time,
				e.usedPercent,
				Number.isFinite(reset) ? reset : null,
			);
			if (result.changes) counts.inserted++;
			else counts.duplicates++;
		}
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
				const groups: [string, Group[]][] = Object.entries(
					history?.accounts ?? {},
				);
				if (Array.isArray(history?.unscoped)) {
					groups.push(["", history.unscoped]);
				}
				for (const [key, list] of groups) {
					if (!Array.isArray(list)) continue;
					for (const group of list) {
						if (!group || !Array.isArray(group.entries)) continue;
						for (const item of group.entries)
							add(provider, key, group.name, item);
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
				const name =
					sample.windowKind === "secondary" && sample.windowMinutes === 10080
						? "weekly"
						: sample.windowKind === "primary" && sample.windowMinutes === 300
							? "session"
							: "";
				add(
					provider,
					typeof sample.accountKey === "string" ? sample.accountKey : "",
					name,
					{
						...sample,
						capturedAt: sample.sampledAt,
					},
				);
			}
		}
		if (!counts.inserted && !counts.duplicates)
			throw new CodexBarNotFoundError();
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
	if (
		!db
			.query(
				"SELECT 1 FROM sqlite_master WHERE type='table' AND name='codexbar_history'",
			)
			.get()
	)
		return;
	// Only link an exact account when native history has no competing identity.
	const native = db
		.query<{ account_key: string }, []>(
			"SELECT DISTINCT account_key FROM quota_snapshots WHERE provider_id='codex' AND fetch_status='ok' LIMIT 2",
		)
		.all();
	const linked =
		options.accountKey ?? (native.length === 1 ? native[0]?.account_key : null);
	const rows = db
		.query<
			ImportedPoint,
			(string | number | null)[]
		>(`SELECT * FROM codexbar_history WHERE fetched_at BETWEEN ?1 AND ?2
 AND (?3 IS NULL OR provider_id=?3) AND (?4 IS NULL OR account_key=?4) ORDER BY fetched_at`)
		.all(
			options.from,
			options.until,
			options.providerId ?? null,
			options.accountKey ?? null,
		);
	const tags = new Map<string, string>();
	const touched = new Map<QuotaHistorySeries, Set<number>>();
	for (const row of rows) {
		const matched =
			row.provider_id === "codex" &&
			row.account_key === linked &&
			!linked.startsWith("codexbar-");
		let windowId = row.window_id;
		if (!matched) {
			let tag = tags.get(row.account_key);
			if (!tag) {
				tag = createHash("sha256")
					.update(row.account_key)
					.digest("hex")
					.slice(0, 16);
				tags.set(row.account_key, tag);
			}
			windowId = `codexbar-${tag}-${row.window_id}`;
		}
		if (options.windowId !== undefined && options.windowId !== windowId)
			continue;
		const key = `${row.provider_id}\0${windowId}`;
		let item = series.get(key);
		if (!item) {
			item = {
				providerId: row.provider_id,
				windowId,
				windowLabel: row.label,
				points: [],
			};
			series.set(key, item);
		}
		let seen = touched.get(item);
		if (!seen) {
			seen = new Set(item.points.map((p) => p.capturedAt));
			touched.set(item, seen);
		}
		if (!seen.has(row.fetched_at))
			item.points.push({
				capturedAt: row.fetched_at,
				windowId,
				usedPercent: row.used,
				resetsAt: row.resets_at,
				planName: null,
			});
	}
	for (const item of touched.keys())
		item.points.sort((a, b) => a.capturedAt - b.capturedAt);
}
