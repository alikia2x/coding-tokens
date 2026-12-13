import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { QuotaHistorySeries, QuotaProviderId } from "@shared/types";
import { defaultPlatformPathService } from "../../src/platform/paths";
import type { StoreDatabase } from "./database";
import type { ReadQuotaHistoryOptions } from "./quota-db";

const files = {
	codex: "codex",
	antigravity: "antigravity",
	commandcode: "commandcode",
	"opencode-go": "opencodego",
} as const;
type Provider = keyof typeof files;
const windows = {
	session: ["primary", "5-hour session"],
	weekly: ["secondary", "Weekly"],
	monthly: ["monthly", "Monthly"],
	antigravityClaudeGPT: ["claude-gpt", "Claude/GPT"],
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

export function importCodexBar(
	db: StoreDatabase,
	providers?: QuotaProviderId[],
	root = join(
		defaultPlatformPathService.getHomeDir(),
		"Library",
		"Application Support",
	),
) {
	const counts = { inserted: 0, duplicates: 0, skipped: 0 };
	return db.transaction(() => {
		db.exec(`CREATE TABLE IF NOT EXISTS codexbar_history (
 provider_id TEXT NOT NULL, account_key TEXT NOT NULL, window_id TEXT NOT NULL,
 label TEXT NOT NULL, fetched_at INTEGER NOT NULL, used REAL NOT NULL, resets_at INTEGER,
 PRIMARY KEY(provider_id,account_key,window_id,fetched_at)) WITHOUT ROWID`);
		const insert = db.query(
			"INSERT INTO codexbar_history VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
		);
		function add(provider: Provider, key: string, name: string, e: Entry) {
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
				provider === "codex" && typeof key === "string"
					? /^codex:[^:]+:[^:]+:([\da-f-]{36})$/i.exec(key)?.[1]
					: undefined;
			const accountKey =
				account ??
				(key
					? `codexbar-${createHash("sha256").update(key).digest("hex")}`
					: "codexbar-unscoped");
			const reset = e.resetsAt ? Date.parse(e.resetsAt) : NaN;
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
		for (const provider of Object.keys(files) as Provider[]) {
			if (providers && !providers.includes(provider)) continue;
			const path = join(
				root,
				"com.steipete.codexbar",
				"history",
				`${files[provider]}.json`,
			);
			if (!existsSync(path)) continue;
			const history: History = JSON.parse(readFileSync(path, "utf8"));
			const groups: [string, Group[]][] = Object.entries(
				history.accounts ?? {},
			);
			groups.push(["", history.unscoped ?? []]);
			for (const [key, list] of groups)
				for (const group of list)
					for (const entry of group.entries)
						add(provider, key, group.name, entry);
		}
		const log = join(root, "CodexBar", "usage-history.jsonl");
		if ((!providers || providers.includes("codex")) && existsSync(log)) {
			for (const line of readFileSync(log, "utf8").split("\n")) {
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
				if (sample?.provider !== "codex") continue;
				const name =
					sample.windowKind === "secondary" && sample.windowMinutes === 10080
						? "weekly"
						: sample.windowKind === "primary" && sample.windowMinutes === 300
							? "session"
							: "";
				add("codex", sample.accountKey ?? "", name, {
					...sample,
					capturedAt: sample.sampledAt,
				});
			}
		}
		if (!counts.inserted && !counts.duplicates)
			throw new Error("No supported CodexBar quota history found");
		return counts;
	})();
}

interface ImportedPoint {
	provider_id: Provider;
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
	const touched = new Map<QuotaHistorySeries, Set<number>>();
	for (const row of rows) {
		const matched =
			row.provider_id === "codex" &&
			row.account_key === linked &&
			!linked.startsWith("codexbar-");
		const tag =
			row.account_key === "codexbar-unscoped"
				? ""
				: row.account_key.replace(/^codexbar-/, "").slice(0, 8);
		const windowId = matched
			? row.window_id
			: `codexbar-${row.account_key}-${row.window_id}`;
		if (options.windowId !== undefined && options.windowId !== windowId)
			continue;
		const key = `${row.provider_id}\0${windowId}`;
		let item = series.get(key);
		if (!item) {
			item = {
				providerId: row.provider_id,
				windowId,
				windowLabel: matched
					? row.label
					: `${row.label} (CodexBar${tag ? ` ${tag}` : ""})`,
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
