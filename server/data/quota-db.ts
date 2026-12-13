import type {
	HarnessName,
	QuotaAuthSource,
	QuotaCredentialStatus,
	QuotaExtraUsage,
	QuotaFetchStatus,
	QuotaHistoryPoint,
	QuotaHistorySeries,
	QuotaProviderId,
	QuotaProviderSnapshot,
	QuotaResetCredit,
	QuotaWindow,
} from "@shared/types";
import { mergeCodexBarHistory } from "./codexbar";
import type { StoreDatabase } from "./database";

const DEDUP_WINDOW_MS = 60_000;
const DAY_MS = 86_400_000;

interface QuotaProviderMeta {
	displayName: string;
	harnessId: HarnessName | null;
}

const QUOTA_PROVIDER_META: Record<QuotaProviderId, QuotaProviderMeta> = {
	claude: { displayName: "Claude", harnessId: "claude" },
	codex: { displayName: "Codex", harnessId: "codex" },
	gemini: { displayName: "Gemini", harnessId: "gemini" },
	copilot: { displayName: "GitHub Copilot", harnessId: "copilot" },
	cursor: { displayName: "Cursor", harnessId: "cursor" },
	antigravity: { displayName: "Antigravity", harnessId: "antigravity" },
	kiro: { displayName: "Kiro", harnessId: "kiro" },
	amp: { displayName: "Amp", harnessId: "amp" },
	kimi: { displayName: "Kimi Code", harnessId: "kimi" },
	zai: { displayName: "Z.AI", harnessId: null },
	minimax: { displayName: "MiniMax", harnessId: null },
	"opencode-go": { displayName: "OpenCode Go", harnessId: "opencode" },
	kilo: { displayName: "Kilo", harnessId: "kilo" },
	factory: { displayName: "Factory Droid", harnessId: "factory" },
	devin: { displayName: "Devin", harnessId: null },
	windsurf: { displayName: "Windsurf", harnessId: "windsurf" },
	jetbrains: { displayName: "JetBrains AI", harnessId: null },
	zed: { displayName: "Zed AI", harnessId: "zed" },
	commandcode: { displayName: "Command Code", harnessId: "commandcode" },
	mimo: { displayName: "Xiaomi MiMo", harnessId: null },
	zenmux: { displayName: "ZenMux", harnessId: null },
	"ollama-cloud": { displayName: "Ollama Cloud", harnessId: null },
	volcengine: { displayName: "Volcengine", harnessId: null },
	alibaba: { displayName: "Alibaba Cloud", harnessId: null },
	qwencloud: { displayName: "Qwen Cloud", harnessId: null },
	openrouter: { displayName: "OpenRouter", harnessId: null },
	grok: { displayName: "Grok", harnessId: null },
	augment: { displayName: "Augment Code", harnessId: "augment" },
	warp: { displayName: "Warp", harnessId: null },
};

interface QuotaSnapshotRow {
	id: number;
	provider_id: string;
	account_key: string;
	credential_status: string;
	fetch_status: string;
	auth_source: string;
	plan_name: string | null;
	account_label: string | null;
	primary_used_percent: number | null;
	secondary_used_percent: number | null;
	primary_resets_at: number | null;
	secondary_resets_at: number | null;
	windows_json: string;
	extra_usage_json: string | null;
	reset_credits_count: number | null;
	reset_credits_json: string | null;
	error_code: string | null;
	error_message: string | null;
	fetched_at: number;
}

const ensuredResetCreditsColumn = new WeakSet<StoreDatabase>();

function ensureResetCreditsColumn(db: StoreDatabase): void {
	if (ensuredResetCreditsColumn.has(db)) {
		return;
	}
	const cols = new Set(
		db
			.query<{ name: string }, []>("PRAGMA table_info(quota_snapshots)")
			.all()
			.map((row) => row.name),
	);
	if (cols.size > 0 && !cols.has("reset_credits_json")) {
		db.exec("ALTER TABLE quota_snapshots ADD COLUMN reset_credits_json TEXT;");
	}
	ensuredResetCreditsColumn.add(db);
}

export interface ReadQuotaHistoryOptions {
	includeImports?: boolean;
	providerId?: QuotaProviderId;
	accountKey?: string;
	windowId?: string;
	from: number;
	until: number;
}

function parseWindowsJson(raw: string): QuotaWindow[] {
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? (parsed as QuotaWindow[]) : [];
	} catch {
		return [];
	}
}

function parseExtraUsageJson(raw: string | null): QuotaExtraUsage | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object"
			? (parsed as QuotaExtraUsage)
			: null;
	} catch {
		return null;
	}
}

function parseResetCreditsJson(
	raw: string | null,
): QuotaResetCredit[] | undefined {
	if (!raw) return undefined;
	try {
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return undefined;
		return parsed
			.filter(
				(item): item is Record<string, unknown> =>
					Boolean(item) && typeof item === "object" && !Array.isArray(item),
			)
			.map((item) => ({
				id: typeof item.id === "string" ? item.id : "",
				expiresAt:
					typeof item.expiresAt === "number" && Number.isFinite(item.expiresAt)
						? item.expiresAt
						: null,
				grantedAt:
					typeof item.grantedAt === "number" && Number.isFinite(item.grantedAt)
						? item.grantedAt
						: null,
				resetType: typeof item.resetType === "string" ? item.resetType : null,
			}));
	} catch {
		return undefined;
	}
}

function normalizeResetCreditsSignature(
	credits: readonly QuotaResetCredit[] | undefined,
): string | null {
	if (credits === undefined) return null;
	return JSON.stringify(
		credits.map((c) => ({
			id: c.id,
			expiresAt: c.expiresAt,
			grantedAt: c.grantedAt,
			resetType: c.resetType,
		})),
	);
}

function normalizeWindowsSignature(windows: readonly QuotaWindow[]): string {
	return JSON.stringify(
		windows.map((w) => ({
			id: w.id,
			usedPercent: w.usedPercent,
			remainingPercent: w.remainingPercent,
			resetsAt: w.resetsAt,
			usedAmount: w.usedAmount,
			limitAmount: w.limitAmount,
			unit: w.unit,
			isPrimary: w.isPrimary,
		})),
	);
}

function normalizeExtraUsageSignature(
	extra: QuotaExtraUsage | null,
): string | null {
	if (!extra) return null;
	return JSON.stringify({
		enabled: extra.enabled,
		usedAmount: extra.usedAmount,
		limitAmount: extra.limitAmount,
		remainingAmount: extra.remainingAmount,
		currency: extra.currency,
		unit: extra.unit,
		label: extra.label,
	});
}

function extractPrimaryAndSecondaryWindows(windows: readonly QuotaWindow[]): {
	primary: QuotaWindow | null;
	secondary: QuotaWindow | null;
} {
	if (windows.length === 0) {
		return { primary: null, secondary: null };
	}
	const primary = windows.find((w) => w.isPrimary) ?? windows[0] ?? null;
	const secondary = windows.find((w) => w !== primary) ?? null;
	return { primary, secondary };
}

function shouldInsertSnapshot(
	latest: QuotaSnapshotRow | undefined,
	snapshot: QuotaProviderSnapshot,
): boolean {
	if (!latest) return true;

	const statusChanged =
		latest.credential_status !== snapshot.credentialStatus ||
		latest.fetch_status !== snapshot.fetchStatus;

	if (snapshot.fetchStatus !== "ok") {
		return (
			statusChanged ||
			(latest.error_code ?? null) !== (snapshot.errorCode ?? null) ||
			(latest.error_message ?? null) !== (snapshot.errorMessage ?? null)
		);
	}

	if (statusChanged) return true;

	const deltaMs = snapshot.fetchedAt - latest.fetched_at;
	if (deltaMs < 0 || deltaMs >= DEDUP_WINDOW_MS) {
		return true;
	}

	if ((latest.plan_name ?? null) !== (snapshot.planName ?? null)) return true;
	if ((latest.account_label ?? null) !== (snapshot.accountLabel ?? null))
		return true;
	if (
		(latest.reset_credits_count ?? null) !==
		(snapshot.resetCreditsCount ?? null)
	) {
		return true;
	}

	const prevWindows = parseWindowsJson(latest.windows_json);
	if (
		normalizeWindowsSignature(prevWindows) !==
		normalizeWindowsSignature(snapshot.windows)
	) {
		return true;
	}

	const prevExtra = parseExtraUsageJson(latest.extra_usage_json);
	if (
		normalizeExtraUsageSignature(prevExtra) !==
		normalizeExtraUsageSignature(snapshot.extraUsage)
	) {
		return true;
	}

	const prevCredits = parseResetCreditsJson(latest.reset_credits_json);
	if (
		normalizeResetCreditsSignature(prevCredits) !==
		normalizeResetCreditsSignature(snapshot.resetCredits)
	) {
		return true;
	}

	return false;
}

function resolveProviderMeta(providerId: string): QuotaProviderMeta {
	return (
		QUOTA_PROVIDER_META[providerId as QuotaProviderId] ?? {
			displayName: providerId,
			harnessId: null,
		}
	);
}

function isTransientFetchFailure(fetchStatus: string): boolean {
	return (
		fetchStatus === "rate_limited" ||
		fetchStatus === "unavailable" ||
		fetchStatus === "error"
	);
}

function isCredentialCleared(credentialStatus: string): boolean {
	return (
		credentialStatus === "missing" ||
		credentialStatus === "expired" ||
		credentialStatus === "discontinued"
	);
}

export function insertQuotaSnapshots(
	db: StoreDatabase,
	snapshots: readonly QuotaProviderSnapshot[],
	retentionDays?: number,
): void {
	if (snapshots.length === 0) return;
	ensureResetCreditsColumn(db);

	const readLatestStmt = db.prepare<QuotaSnapshotRow, [string, string]>(
		`SELECT id, provider_id, account_key, credential_status, fetch_status, auth_source,
			plan_name, account_label, primary_used_percent, secondary_used_percent,
			primary_resets_at, secondary_resets_at, windows_json, extra_usage_json,
			reset_credits_count, reset_credits_json, error_code, error_message, fetched_at
		FROM quota_snapshots
		WHERE provider_id = ? AND account_key = ?
		ORDER BY fetched_at DESC, id DESC
		LIMIT 1`,
	);

	const insertStmt = db.prepare(
		`INSERT INTO quota_snapshots (
			provider_id, account_key, credential_status, fetch_status, auth_source,
			plan_name, account_label, primary_used_percent, secondary_used_percent,
			primary_resets_at, secondary_resets_at, windows_json, extra_usage_json,
			reset_credits_count, reset_credits_json, error_code, error_message, fetched_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);

	const updateFetchedAtStmt = db.prepare(
		"UPDATE quota_snapshots SET fetched_at = ? WHERE id = ?",
	);

	db.transaction(() => {
		for (const snapshot of snapshots) {
			const accountKey = snapshot.accountKey ?? "";
			const latest = readLatestStmt.get(snapshot.providerId, accountKey) as
				| QuotaSnapshotRow
				| undefined;

			if (!shouldInsertSnapshot(latest, snapshot)) {
				if (
					latest &&
					snapshot.fetchStatus !== "ok" &&
					snapshot.fetchedAt > latest.fetched_at
				) {
					updateFetchedAtStmt.run(snapshot.fetchedAt, latest.id);
				}
				continue;
			}

			const isOk = snapshot.fetchStatus === "ok";
			const windows = isOk ? snapshot.windows : [];
			const extraUsage = isOk ? snapshot.extraUsage : null;
			const resetCreditsJson =
				isOk && snapshot.resetCredits !== undefined
					? JSON.stringify(snapshot.resetCredits)
					: null;
			const { primary, secondary } = extractPrimaryAndSecondaryWindows(windows);

			insertStmt.run(
				snapshot.providerId,
				accountKey,
				snapshot.credentialStatus,
				snapshot.fetchStatus,
				snapshot.authSource,
				snapshot.planName ?? null,
				snapshot.accountLabel ?? null,
				primary?.usedPercent ?? null,
				secondary?.usedPercent ?? null,
				primary?.resetsAt ?? null,
				secondary?.resetsAt ?? null,
				JSON.stringify(windows),
				extraUsage ? JSON.stringify(extraUsage) : null,
				snapshot.resetCreditsCount ?? null,
				resetCreditsJson,
				snapshot.errorCode ?? null,
				snapshot.errorMessage ?? null,
				snapshot.fetchedAt,
			);
		}

		if (
			typeof retentionDays === "number" &&
			Number.isFinite(retentionDays) &&
			retentionDays > 0
		) {
			const referenceNow = snapshots.reduce(
				(max, item) => Math.max(item.fetchedAt, max),
				0,
			);
			const cutoffMs =
				(referenceNow > 0 ? referenceNow : Date.now()) - retentionDays * DAY_MS;
			db.query("DELETE FROM quota_snapshots WHERE fetched_at < ?").run(
				cutoffMs,
			);
		}
	})();
}

export function readLatestQuotaSnapshots(
	db: StoreDatabase,
): QuotaProviderSnapshot[] {
	ensureResetCreditsColumn(db);
	const latestRows = db
		.query<QuotaSnapshotRow, []>(
			`SELECT id, provider_id, account_key, credential_status, fetch_status, auth_source,
				plan_name, account_label, primary_used_percent, secondary_used_percent,
				primary_resets_at, secondary_resets_at, windows_json, extra_usage_json,
				reset_credits_count, reset_credits_json, error_code, error_message, fetched_at
			FROM (
				SELECT *,
					ROW_NUMBER() OVER (
						PARTITION BY provider_id, account_key
						ORDER BY fetched_at DESC, id DESC
					) AS rn
				FROM quota_snapshots
			)
			WHERE rn = 1
			ORDER BY provider_id ASC, account_key ASC`,
		)
		.all();

	const readPriorOkStmt = db.prepare<QuotaSnapshotRow, [string, string]>(
		`SELECT id, provider_id, account_key, credential_status, fetch_status, auth_source,
			plan_name, account_label, primary_used_percent, secondary_used_percent,
			primary_resets_at, secondary_resets_at, windows_json, extra_usage_json,
			reset_credits_count, reset_credits_json, error_code, error_message, fetched_at
		FROM quota_snapshots
		WHERE provider_id = ? AND account_key = ? AND fetch_status = 'ok'
		ORDER BY fetched_at DESC, id DESC
		LIMIT 1`,
	);

	return latestRows.map((row) => {
		const meta = resolveProviderMeta(row.provider_id);
		const providerId = row.provider_id as QuotaProviderId;

		if (row.fetch_status === "ok") {
			const resetCredits = parseResetCreditsJson(row.reset_credits_json);
			return {
				providerId,
				accountKey: row.account_key,
				displayName: meta.displayName,
				harnessId: meta.harnessId,
				credentialStatus: row.credential_status as QuotaCredentialStatus,
				fetchStatus: row.fetch_status as QuotaFetchStatus,
				authSource: row.auth_source as QuotaAuthSource,
				planName: row.plan_name,
				accountLabel: row.account_label,
				windows: parseWindowsJson(row.windows_json),
				extraUsage: parseExtraUsageJson(row.extra_usage_json),
				resetCreditsCount: row.reset_credits_count,
				...(resetCredits !== undefined ? { resetCredits } : {}),
				errorCode: row.error_code,
				errorMessage: row.error_message,
				fetchedAt: row.fetched_at,
				lastValidAt: row.fetched_at,
				stale: false,
			};
		}

		if (
			!isCredentialCleared(row.credential_status) &&
			isTransientFetchFailure(row.fetch_status)
		) {
			const priorOk = readPriorOkStmt.get(row.provider_id, row.account_key) as
				| QuotaSnapshotRow
				| undefined;
			if (priorOk) {
				const resetCredits =
					parseResetCreditsJson(row.reset_credits_json) ??
					parseResetCreditsJson(priorOk.reset_credits_json);
				return {
					providerId,
					accountKey: row.account_key,
					displayName: meta.displayName,
					harnessId: meta.harnessId,
					credentialStatus: row.credential_status as QuotaCredentialStatus,
					fetchStatus: row.fetch_status as QuotaFetchStatus,
					authSource: row.auth_source as QuotaAuthSource,
					planName: row.plan_name ?? priorOk.plan_name,
					accountLabel: row.account_label ?? priorOk.account_label,
					windows: parseWindowsJson(priorOk.windows_json),
					extraUsage: parseExtraUsageJson(priorOk.extra_usage_json),
					resetCreditsCount:
						row.reset_credits_count ?? priorOk.reset_credits_count,
					...(resetCredits !== undefined ? { resetCredits } : {}),
					errorCode: row.error_code,
					errorMessage: row.error_message,
					fetchedAt: row.fetched_at,
					lastValidAt: priorOk.fetched_at,
					stale: true,
				};
			}
		}

		return {
			providerId,
			accountKey: row.account_key,
			displayName: meta.displayName,
			harnessId: meta.harnessId,
			credentialStatus: row.credential_status as QuotaCredentialStatus,
			fetchStatus: row.fetch_status as QuotaFetchStatus,
			authSource: row.auth_source as QuotaAuthSource,
			planName: row.plan_name,
			accountLabel: row.account_label,
			windows: [],
			extraUsage: null,
			resetCreditsCount: row.reset_credits_count,
			errorCode: row.error_code,
			errorMessage: row.error_message,
			fetchedAt: row.fetched_at,
			lastValidAt: null,
			stale: false,
		};
	});
}

// Older Antigravity snapshots predate the quota-summary bucket prefix.
function historyWindowId(provider: string, id: string): string {
	if (provider !== "antigravity" || !/^(gemini|3p)_(5h|weekly)$/.test(id))
		return id;
	return `antigravity-quota-summary-${id.replace("_", "-")}`;
}

export function readQuotaHistory(
	db: StoreDatabase,
	options: ReadQuotaHistoryOptions,
): QuotaHistorySeries[] {
	const clauses: string[] = [
		"fetch_status = 'ok'",
		"fetched_at >= ?",
		"fetched_at <= ?",
	];
	const params: Array<string | number> = [options.from, options.until];

	if (options.providerId !== undefined) {
		clauses.push("provider_id = ?");
		params.push(options.providerId);
	}
	if (options.accountKey !== undefined) {
		clauses.push("account_key = ?");
		params.push(options.accountKey);
	}

	const rows = db
		.query<
			{
				provider_id: string;
				plan_name: string | null;
				windows_json: string;
				fetched_at: number;
			},
			Array<string | number>
		>(
			`SELECT provider_id, plan_name, windows_json, fetched_at
			FROM quota_snapshots
			WHERE ${clauses.join(" AND ")}
			ORDER BY fetched_at ASC, id ASC`,
		)
		.all(...params);

	const seriesMap = new Map<string, QuotaHistorySeries>();

	for (const row of rows) {
		const windows = parseWindowsJson(row.windows_json);
		const filterId =
			options.windowId === undefined
				? undefined
				: historyWindowId(row.provider_id, options.windowId);
		for (const win of windows) {
			const windowId = historyWindowId(row.provider_id, win.id);
			if (filterId !== undefined && windowId !== filterId) {
				continue;
			}
			if (win.usedPercent === null || !Number.isFinite(win.usedPercent)) {
				continue;
			}

			const key = `${row.provider_id}\0${windowId}`;
			let series = seriesMap.get(key);
			if (!series) {
				series = {
					providerId: row.provider_id as QuotaProviderId,
					windowId,
					windowLabel: win.label,
					points: [],
				};
				seriesMap.set(key, series);
			} else if (win.label) {
				series.windowLabel = win.label;
			}

			const point: QuotaHistoryPoint = {
				capturedAt: row.fetched_at,
				windowId,
				usedPercent: win.usedPercent,
				resetsAt: win.resetsAt,
				planName: row.plan_name,
			};
			series.points.push(point);
		}
	}

	if (options.includeImports) mergeCodexBarHistory(db, options, seriesMap);
	return Array.from(seriesMap.values());
}

export function pruneQuotaSnapshots(
	db: StoreDatabase,
	cutoffMs: number,
): number {
	const result = db
		.query("DELETE FROM quota_snapshots WHERE fetched_at < ?")
		.run(cutoffMs);
	return result.changes;
}
