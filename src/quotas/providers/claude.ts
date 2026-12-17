import type {
	QuotaAuthSource,
	QuotaExtraUsage,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	readFirstExistingJson,
	readFirstMatchingEnv,
	readManualApiKey,
} from "../credentials";
import { requestQuotaJson } from "../http";
import { readKeychainPassword } from "../keychain";
import { buildQuotaWindow } from "../pace";
import { normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
	parseErrorSnapshot,
} from "./helpers";

interface ClaudeOAuthCredentials {
	accessToken?: string;
	refreshToken?: string;
	expiresAt?: number | string;
	refreshTokenExpiresAt?: number | string;
	subscriptionType?: string;
	rateLimitTier?: string;
}

interface ClaudeCredentialsFile {
	claudeAiOauth?: ClaudeOAuthCredentials;
	"claude.ai_oauth"?: ClaudeOAuthCredentials;
	accessToken?: string;
}

interface ClaudeUsageWindowRaw {
	utilization?: number | null;
	resets_at?: string | number | null;
}

interface ClaudeScopedLimitRaw {
	kind?: string;
	group?: string;
	percent?: number | null;
	utilization?: number | null;
	resets_at?: string | number | null;
	scope?: {
		surface?: string | null;
		model?: {
			id?: string | null;
			display_name?: string | null;
		} | null;
	} | null;
}

interface ClaudeUsageResponse {
	five_hour?: ClaudeUsageWindowRaw | null;
	seven_day?: ClaudeUsageWindowRaw | null;
	seven_day_opus?: ClaudeUsageWindowRaw | null;
	seven_day_sonnet?: ClaudeUsageWindowRaw | null;
	seven_day_fable?: ClaudeUsageWindowRaw | null;
	limits?: ClaudeScopedLimitRaw[] | null;
	extra_usage?: {
		is_enabled?: boolean;
		monthly_limit?: number | null;
		used_credits?: number | null;
		utilization?: number | null;
		currency?: string | null;
	} | null;
}

const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

function parseClaudeCredentialsPayload(
	raw: unknown,
): ClaudeOAuthCredentials | null {
	if (!raw || typeof raw !== "object") {
		return null;
	}
	const obj = raw as ClaudeCredentialsFile;
	const oauth = obj.claudeAiOauth ?? obj["claude.ai_oauth"];
	if (oauth && typeof oauth === "object") {
		return oauth;
	}
	if (typeof obj.accessToken === "string" && obj.accessToken.trim()) {
		return { accessToken: obj.accessToken.trim() };
	}
	return null;
}

function buildClaudeWindows(
	data: ClaudeUsageResponse,
	nowMs: number,
): QuotaWindow[] {
	const windows: QuotaWindow[] = [];
	const pushStandard = (
		id: string,
		label: string,
		windowMinutes: number,
		raw: ClaudeUsageWindowRaw | null | undefined,
		isPrimary: boolean,
		isSubWindow: boolean,
	) => {
		if (!raw || raw.utilization === null || raw.utilization === undefined) {
			return;
		}
		const resetsAt = normalizeResetTime(raw.resets_at, nowMs);
		windows.push(
			buildQuotaWindow({
				id,
				label,
				poolKey: "default",
				poolLabel: "Claude",
				isSubWindow,
				usedPercent: raw.utilization,
				windowMinutes,
				resetsAt,
				isPrimary,
				nowMs,
			}),
		);
	};

	pushStandard("five_hour", "5-hour session", 300, data.five_hour, true, false);
	pushStandard(
		"seven_day",
		"Weekly",
		10_080,
		data.seven_day,
		windows.length === 0,
		false,
	);
	pushStandard(
		"seven_day_opus",
		"Weekly Opus",
		10_080,
		data.seven_day_opus,
		false,
		true,
	);
	pushStandard(
		"seven_day_sonnet",
		"Weekly Sonnet",
		10_080,
		data.seven_day_sonnet,
		false,
		true,
	);
	pushStandard(
		"seven_day_fable",
		"Weekly Fable",
		10_080,
		data.seven_day_fable,
		false,
		true,
	);

	if (Array.isArray(data.limits)) {
		const seenIds = new Set(windows.map((w) => w.id));
		for (const limit of data.limits) {
			if (
				limit.kind !== "weekly_scoped" ||
				limit.group !== "weekly" ||
				(limit.scope?.surface !== null && limit.scope?.surface !== undefined)
			) {
				continue;
			}
			const pct = limit.percent ?? limit.utilization;
			if (typeof pct !== "number" || !Number.isFinite(pct)) {
				continue;
			}
			const modelName =
				limit.scope?.model?.display_name ?? limit.scope?.model?.id;
			if (!modelName) {
				continue;
			}
			const normalizedSlug = modelName
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "_");
			const id = `seven_day_${normalizedSlug}`;
			if (seenIds.has(id)) {
				continue;
			}
			seenIds.add(id);
			windows.push(
				buildQuotaWindow({
					id,
					label: `Weekly ${modelName}`,
					poolKey: "default",
					poolLabel: "Claude",
					isSubWindow: true,
					usedPercent: pct,
					windowMinutes: 10_080,
					resetsAt: normalizeResetTime(limit.resets_at, nowMs),
					isPrimary: false,
					nowMs,
				}),
			);
		}
	}

	return windows;
}

const meta = createAdapterMeta("claude");

export const claudeAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let accessToken = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = accessToken ? "manual_config" : "none";
		let oauth: ClaudeOAuthCredentials | null = null;

		if (!accessToken) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"CLAUDE_CODE_OAUTH_TOKEN",
			]);
			if (envCred) {
				accessToken = envCred.value;
				authSource = "env_var";
			}
		}

		if (!accessToken) {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("claude") ?? [];
			const fileRes = await readFirstExistingJson<unknown>(paths);
			if (fileRes.ok) {
				oauth = parseClaudeCredentialsPayload(fileRes.data);
				if (oauth?.accessToken) {
					accessToken = oauth.accessToken.trim();
					authSource = "credential_file";
				}
			} else if (fileRes.reason === "parse_error") {
				return parseErrorSnapshot(
					meta,
					"credential_file",
					ctx.nowMs,
					fileRes.error,
				);
			}
		}

		if (!accessToken) {
			const kcRaw = await readKeychainPassword(ctx, {
				service: "Claude Code-credentials",
			});
			if (kcRaw) {
				try {
					const parsed = JSON.parse(kcRaw) as unknown;
					oauth = parseClaudeCredentialsPayload(parsed);
					if (oauth?.accessToken) {
						accessToken = oauth.accessToken.trim();
						authSource = "keychain";
					}
				} catch {
					if (kcRaw.trim().startsWith("sk-ant-")) {
						accessToken = kcRaw.trim();
						authSource = "keychain";
					} else {
						return parseErrorSnapshot(
							meta,
							"keychain",
							ctx.nowMs,
							"Failed to parse Claude keychain credentials",
						);
					}
				}
			}
		}

		if (!accessToken) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const planName = oauth?.subscriptionType ?? oauth?.rateLimitTier ?? null;
		const expiresAt = normalizeResetTime(oauth?.expiresAt, ctx.nowMs);
		if (expiresAt !== null && expiresAt <= ctx.nowMs) {
			const refreshExpiresAt = normalizeResetTime(
				oauth?.refreshTokenExpiresAt,
				ctx.nowMs,
			);
			const canRefreshElsewhere =
				Boolean(oauth?.refreshToken) &&
				(refreshExpiresAt === null || refreshExpiresAt > ctx.nowMs);
			if (canRefreshElsewhere) {
				return buildQuotaSnapshot(
					meta,
					{
						credentialStatus: "refresh_pending",
						fetchStatus: "unavailable",
						authSource,
						planName,
						errorCode: "refresh_pending",
						errorMessage:
							"OAuth access token expired and waits for Claude Code refresh",
					},
					ctx.nowMs,
				);
			}
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: "expired",
					fetchStatus: "error",
					authSource,
					planName,
					errorCode: "token_expired",
					errorMessage: "Claude OAuth token has expired",
				},
				ctx.nowMs,
			);
		}

		const res = await requestQuotaJson<ClaudeUsageResponse>(
			ctx.fetchFn,
			CLAUDE_USAGE_URL,
			{
				headers: {
					Authorization: `Bearer ${accessToken}`,
					"anthropic-beta": "oauth-2025-04-20",
				},
				nowMs: ctx.nowMs,
			},
		);

		if (!res.ok || !res.data) {
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs, {
				planName,
			});
		}

		const windows = buildClaudeWindows(res.data, ctx.nowMs);
		let extraUsage: QuotaExtraUsage | null = null;
		if (res.data.extra_usage) {
			const ex = res.data.extra_usage;
			const limit =
				typeof ex.monthly_limit === "number" ? ex.monthly_limit / 100 : null;
			const used =
				typeof ex.used_credits === "number" ? ex.used_credits / 100 : null;
			const remaining =
				limit !== null && used !== null ? Math.max(0, limit - used) : null;
			extraUsage = {
				enabled: Boolean(ex.is_enabled),
				usedAmount: used,
				limitAmount: limit,
				remainingAmount: remaining,
				currency: ex.currency ?? "USD",
				unit: ex.currency ?? "USD",
				label: "Extra usage",
			};
		}

		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName,
				windows,
				extraUsage,
			},
			ctx.nowMs,
		);
	},
};
