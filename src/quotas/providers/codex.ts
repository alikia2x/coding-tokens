import type {
	QuotaAuthSource,
	QuotaExtraUsage,
	QuotaProviderSnapshot,
	QuotaResetCredit,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	decodeJwtClaims,
	readFirstMatchingJson,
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

interface CodexAuthJson {
	auth_mode?: string;
	last_refresh?: string | number;
	tokens?: {
		access_token?: string;
		id_token?: string;
		refresh_token?: string;
		account_id?: string;
	};
	openai?: {
		type?: string;
		access?: string;
		refresh?: string;
		accountId?: string;
		expires?: number;
	};
}

interface CodexRateWindowRaw {
	used_percent?: number | null;
	limit_window_seconds?: number | null;
	reset_at?: number | string | null;
}

type NumericLike = number | string | null | undefined;

interface CodexSpendControlLimitRaw {
	limit?: NumericLike;
	used?: NumericLike;
	remaining_percent?: NumericLike;
	remainingPercent?: NumericLike;
	reset_at?: number | string | null;
	resets_at?: number | string | null;
	resetsAt?: number | string | null;
}

interface CodexAdditionalRateLimitRaw {
	limit_name?: string | null;
	metered_feature?: string | null;
	rate_limit?: {
		primary_window?: CodexRateWindowRaw | null;
		secondary_window?: CodexRateWindowRaw | null;
	} | null;
}

interface CodexUsageResponse {
	plan_type?: string | null;
	rate_limit?: {
		primary_window?: CodexRateWindowRaw | null;
		secondary_window?: CodexRateWindowRaw | null;
		individual_limit?: CodexSpendControlLimitRaw | null;
		individualLimit?: CodexSpendControlLimitRaw | null;
	} | null;
	individual_limit?: CodexSpendControlLimitRaw | null;
	individualLimit?: CodexSpendControlLimitRaw | null;
	spend_control?: {
		individual_limit?: CodexSpendControlLimitRaw | null;
		individualLimit?: CodexSpendControlLimitRaw | null;
	} | null;
	spendControl?: {
		individual_limit?: CodexSpendControlLimitRaw | null;
		individualLimit?: CodexSpendControlLimitRaw | null;
	} | null;
	additional_rate_limits?: CodexAdditionalRateLimitRaw[] | null;
	credits?: {
		has_credits?: boolean;
		unlimited?: boolean;
		balance?: string | number | null;
	} | null;
}

interface CodexResetCreditRaw {
	id?: string | null;
	status?: string | null;
	expires_at?: number | string | null;
	granted_at?: number | string | null;
	reset_type?: string | null;
}

interface CodexResetCreditsResponse {
	available_count?: number | null;
	credits?: CodexResetCreditRaw[] | null;
}

interface ExtractedCodexAuth {
	accessToken: string;
	idToken: string | null;
	refreshToken: string | null;
	accountId: string | null;
	accountLabel: string | null;
}

const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const CODEX_RESET_CREDITS_URL =
	"https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";

function parseNumeric(raw: NumericLike): number | null {
	if (typeof raw === "number") {
		return Number.isFinite(raw) ? raw : null;
	}
	if (typeof raw === "string" && raw.trim() !== "") {
		const parsed = Number(raw.trim());
		return Number.isFinite(parsed) ? parsed : null;
	}
	return null;
}

function extractJwtPlanType(
	claims: Record<string, unknown> | null,
): string | null {
	if (!claims) {
		return null;
	}
	const authObj = claims["https://api.openai.com/auth"] as
		| Record<string, unknown>
		| undefined;
	const raw =
		(typeof authObj?.chatgpt_plan_type === "string"
			? authObj.chatgpt_plan_type
			: null) ??
		(typeof claims.chatgpt_plan_type === "string"
			? claims.chatgpt_plan_type
			: null);
	const trimmed = raw?.trim();
	return trimmed ? trimmed : null;
}

function extractCodexAuthFromJson(
	data: CodexAuthJson,
): ExtractedCodexAuth | null {
	if (data.tokens?.access_token?.trim()) {
		let accountLabel: string | null = null;
		const idToken = data.tokens.id_token?.trim() || null;
		if (idToken) {
			const claims = decodeJwtClaims(idToken);
			const profile = claims?.["https://api.openai.com/profile"] as
				| Record<string, unknown>
				| undefined;
			if (typeof claims?.email === "string") {
				accountLabel = claims.email;
			} else if (typeof profile?.email === "string") {
				accountLabel = profile.email;
			}
		}
		return {
			accessToken: data.tokens.access_token.trim(),
			idToken,
			refreshToken: data.tokens.refresh_token?.trim() || null,
			accountId: data.tokens.account_id ?? null,
			accountLabel,
		};
	}
	if (data.openai?.type === "oauth" && data.openai.access?.trim()) {
		return {
			accessToken: data.openai.access.trim(),
			idToken: null,
			refreshToken: data.openai.refresh?.trim() || null,
			accountId: data.openai.accountId ?? null,
			accountLabel: null,
		};
	}
	return null;
}

function resolveWindowMinutes(
	raw: CodexRateWindowRaw | null | undefined,
): number | null {
	if (
		typeof raw?.limit_window_seconds === "number" &&
		Number.isFinite(raw.limit_window_seconds) &&
		raw.limit_window_seconds > 0
	) {
		return Math.round(raw.limit_window_seconds / 60);
	}
	return null;
}

function classifyWindowRole(
	raw: CodexRateWindowRaw | null | undefined,
): "session" | "weekly" | "unknown" {
	const minutes = resolveWindowMinutes(raw);
	if (minutes === 300) {
		return "session";
	}
	if (minutes === 10_080) {
		return "weekly";
	}
	return "unknown";
}

function normalizePrimarySecondaryRaw(
	primary: CodexRateWindowRaw | null | undefined,
	secondary: CodexRateWindowRaw | null | undefined,
): {
	primary: CodexRateWindowRaw | null;
	secondary: CodexRateWindowRaw | null;
} {
	const p =
		primary &&
		primary.used_percent !== null &&
		primary.used_percent !== undefined
			? primary
			: null;
	const s =
		secondary &&
		secondary.used_percent !== null &&
		secondary.used_percent !== undefined
			? secondary
			: null;

	if (p && s) {
		const pRole = classifyWindowRole(p);
		const sRole = classifyWindowRole(s);
		if (pRole === "weekly" && sRole !== "weekly") {
			return { primary: s, secondary: p };
		}
		return { primary: p, secondary: s };
	}
	if (p && !s) {
		return classifyWindowRole(p) === "weekly"
			? { primary: null, secondary: p }
			: { primary: p, secondary: null };
	}
	if (!p && s) {
		return classifyWindowRole(s) === "weekly"
			? { primary: null, secondary: s }
			: { primary: s, secondary: null };
	}
	return { primary: null, secondary: null };
}

function windowLabelFromMinutes(
	minutes: number | null,
	fallback: string,
): string {
	if (minutes === null) {
		return fallback;
	}
	if (minutes <= 300) {
		return `${Math.round(minutes / 60)}-hour session`;
	}
	if (minutes >= 10_080) {
		return "Weekly";
	}
	return fallback;
}

function isSparkAdditionalLimit(extra: CodexAdditionalRateLimitRaw): boolean {
	const values = [extra.limit_name, extra.metered_feature]
		.filter((v): v is string => typeof v === "string")
		.map((v) => v.toLowerCase());
	return values.some((v) => v.includes("spark"));
}

function parseAvailableResetCredits(
	data: CodexResetCreditsResponse | null | undefined,
	nowMs: number,
): { credits: QuotaResetCredit[]; count: number } | null {
	if (!data) {
		return null;
	}
	const rawList = Array.isArray(data.credits) ? data.credits : [];
	const available: QuotaResetCredit[] = [];
	for (let i = 0; i < rawList.length; i++) {
		const item = rawList[i];
		if (item?.status !== "available") {
			continue;
		}
		const expiresAt = normalizeResetTime(item.expires_at, nowMs);
		if (expiresAt !== null && expiresAt <= nowMs) {
			continue;
		}
		const grantedAt = normalizeResetTime(item.granted_at, nowMs);
		available.push({
			id: item.id?.trim() || `credit-${i}`,
			expiresAt,
			grantedAt,
			resetType: item.reset_type?.trim() || null,
		});
	}

	available.sort((a, b) => {
		if (a.expiresAt !== b.expiresAt) {
			if (a.expiresAt === null) return 1;
			if (b.expiresAt === null) return -1;
			return a.expiresAt - b.expiresAt;
		}
		return a.id.localeCompare(b.id);
	});

	const fallbackCount =
		typeof data.available_count === "number" &&
		Number.isFinite(data.available_count) &&
		data.available_count >= 0
			? Math.round(data.available_count)
			: 0;
	const count = available.length > 0 ? available.length : fallbackCount;

	return { credits: available, count };
}

const meta = createAdapterMeta("codex");

export const codexAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let accessToken = readManualApiKey(ctx);
		let idToken: string | null = null;
		let refreshToken: string | null = null;
		let accountId: string | null = null;
		let accountLabel: string | null = null;
		let authSource: QuotaAuthSource = accessToken ? "manual_config" : "none";

		if (!accessToken) {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("codex") ?? [];
			const fileRes = await readFirstMatchingJson<
				CodexAuthJson,
				ExtractedCodexAuth
			>(paths, extractCodexAuthFromJson);
			if (fileRes.ok) {
				accessToken = fileRes.value.accessToken;
				idToken = fileRes.value.idToken;
				refreshToken = fileRes.value.refreshToken;
				accountId = fileRes.value.accountId;
				accountLabel = fileRes.value.accountLabel;
				authSource = "credential_file";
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
			const kcRaw = await readKeychainPassword(ctx, { service: "Codex Auth" });
			if (kcRaw) {
				try {
					const parsed = JSON.parse(kcRaw) as CodexAuthJson;
					const extracted = extractCodexAuthFromJson(parsed);
					if (extracted) {
						accessToken = extracted.accessToken;
						idToken = extracted.idToken;
						refreshToken = extracted.refreshToken;
						accountId = extracted.accountId;
						accountLabel = extracted.accountLabel;
						authSource = "keychain";
					}
				} catch {
					accessToken = kcRaw.trim();
					authSource = "keychain";
				}
			}
		}

		if (!accessToken) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const accessClaims = decodeJwtClaims(accessToken);
		const idClaims = idToken ? decodeJwtClaims(idToken) : null;
		if (!accountLabel && accessClaims) {
			const profile = accessClaims["https://api.openai.com/profile"] as
				| Record<string, unknown>
				| undefined;
			if (typeof accessClaims.email === "string") {
				accountLabel = accessClaims.email;
			} else if (typeof profile?.email === "string") {
				accountLabel = profile.email;
			}
		}

		if (
			typeof accessClaims?.exp === "number" &&
			accessClaims.exp * 1000 <= ctx.nowMs &&
			refreshToken
		) {
			return buildQuotaSnapshot(
				meta,
				{
					accountKey: accountId ?? "default",
					credentialStatus: "refresh_pending",
					fetchStatus: "unavailable",
					authSource,
					accountLabel,
					errorCode: "refresh_pending",
					errorMessage:
						"Codex OAuth access token expired and waits for Codex CLI refresh",
				},
				ctx.nowMs,
			);
		}

		const headers: Record<string, string> = {
			Authorization: `Bearer ${accessToken}`,
			"User-Agent": "codex-cli",
		};
		if (accountId) {
			headers["ChatGPT-Account-Id"] = accountId;
		}

		const [res, creditsRes] = await Promise.all([
			requestQuotaJson<CodexUsageResponse>(ctx.fetchFn, CODEX_USAGE_URL, {
				headers,
				nowMs: ctx.nowMs,
			}),
			requestQuotaJson<CodexResetCreditsResponse>(
				ctx.fetchFn,
				CODEX_RESET_CREDITS_URL,
				{
					headers: {
						...headers,
						"OpenAI-Beta": "codex-1",
						originator: "Codex Desktop",
					},
					nowMs: ctx.nowMs,
				},
			),
		]);

		if (!res.ok || !res.data) {
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs, {
				accountKey: accountId ?? undefined,
				accountLabel,
			});
		}

		const windows: QuotaWindow[] = [];
		const pushRateWindow = (
			id: string,
			label: string,
			raw: CodexRateWindowRaw | null | undefined,
			isPrimary: boolean,
			poolKey: string,
			poolLabel: string,
			useMinutesLabel = true,
		) => {
			if (!raw || raw.used_percent === null || raw.used_percent === undefined) {
				return;
			}
			const windowMinutes = resolveWindowMinutes(raw);
			const resetsAt = normalizeResetTime(raw.reset_at, ctx.nowMs);
			windows.push(
				buildQuotaWindow({
					id,
					label: useMinutesLabel
						? windowLabelFromMinutes(windowMinutes, label)
						: label,
					poolKey,
					poolLabel,
					isSubWindow: false,
					usedPercent: raw.used_percent,
					windowMinutes,
					resetsAt,
					isPrimary,
					nowMs: ctx.nowMs,
				}),
			);
		};

		const normalizedRateWindows = normalizePrimarySecondaryRaw(
			res.data.rate_limit?.primary_window,
			res.data.rate_limit?.secondary_window,
		);
		pushRateWindow(
			"primary",
			"5-hour session",
			normalizedRateWindows.primary,
			true,
			"default",
			"Codex",
		);
		pushRateWindow(
			"secondary",
			"Weekly",
			normalizedRateWindows.secondary,
			windows.length === 0,
			"default",
			"Codex",
		);

		if (Array.isArray(res.data.additional_rate_limits)) {
			const seenExtraIds = new Set<string>();
			for (const extra of res.data.additional_rate_limits) {
				if (isSparkAdditionalLimit(extra)) {
					const sparkCandidates: Array<{
						raw: CodexRateWindowRaw | null | undefined;
						fallbackKind: "fiveHour" | "weekly";
					}> = [
						{ raw: extra.rate_limit?.primary_window, fallbackKind: "fiveHour" },
						{ raw: extra.rate_limit?.secondary_window, fallbackKind: "weekly" },
					];
					for (const { raw, fallbackKind } of sparkCandidates) {
						if (
							!raw ||
							raw.used_percent === null ||
							raw.used_percent === undefined
						) {
							continue;
						}
						const mins = resolveWindowMinutes(raw);
						const kind: "fiveHour" | "weekly" =
							mins !== null && mins > 0 && mins <= 360
								? "fiveHour"
								: mins !== null && mins >= 8_640
									? "weekly"
									: fallbackKind;
						const id =
							kind === "fiveHour" ? "codex-spark" : "codex-spark-weekly";
						const label =
							kind === "fiveHour" ? "Codex Spark 5-hour" : "Codex Spark Weekly";
						if (seenExtraIds.has(id)) {
							continue;
						}
						seenExtraIds.add(id);
						pushRateWindow(
							id,
							label,
							raw,
							false,
							"codex-spark",
							"Codex Spark",
							false,
						);
					}
					continue;
				}

				const baseName =
					extra.limit_name?.trim() ||
					extra.metered_feature?.trim() ||
					"Additional limit";
				const slug = baseName.toLowerCase().replace(/[^a-z0-9]+/g, "_");
				const id = `${slug}_primary`;
				if (seenExtraIds.has(id)) {
					continue;
				}
				const extraWindow =
					extra.rate_limit?.primary_window ??
					extra.rate_limit?.secondary_window;
				if (extraWindow) {
					seenExtraIds.add(id);
					pushRateWindow(
						id,
						baseName,
						extraWindow,
						false,
						slug,
						baseName,
						false,
					);
				}
			}
		}

		const individualLimit =
			res.data.individual_limit ??
			res.data.individualLimit ??
			res.data.rate_limit?.individual_limit ??
			res.data.rate_limit?.individualLimit ??
			res.data.spend_control?.individual_limit ??
			res.data.spend_control?.individualLimit ??
			res.data.spendControl?.individual_limit ??
			res.data.spendControl?.individualLimit ??
			null;

		const capLimit = parseNumeric(individualLimit?.limit);
		let capUsed: number | null = null;
		let capRemaining: number | null = null;
		if (capLimit !== null && capLimit > 0) {
			const explicitUsed = parseNumeric(individualLimit?.used);
			const remPct =
				parseNumeric(individualLimit?.remaining_percent) ??
				parseNumeric(individualLimit?.remainingPercent);
			capUsed =
				explicitUsed !== null
					? explicitUsed
					: remPct !== null
						? (capLimit * Math.max(0, Math.min(100, 100 - remPct))) / 100
						: 0;
			capRemaining = Math.max(0, capLimit - capUsed);
		}

		let extraUsage: QuotaExtraUsage | null = null;
		const isUnlimited = Boolean(res.data.credits?.unlimited);
		const numericBalance = parseNumeric(res.data.credits?.balance);
		if (res.data.credits || (capLimit !== null && capLimit > 0)) {
			extraUsage = {
				enabled: Boolean(
					res.data.credits?.has_credits ||
						isUnlimited ||
						(capLimit !== null && capLimit > 0),
				),
				usedAmount: capUsed,
				limitAmount: capLimit !== null && capLimit > 0 ? capLimit : null,
				remainingAmount:
					numericBalance !== null ? numericBalance : capRemaining,
				currency: "Credits",
				unit: isUnlimited ? "unlimited" : "Credits",
				label: "Credits",
			};
		}

		const parsedCredits = creditsRes.ok
			? parseAvailableResetCredits(creditsRes.data, ctx.nowMs)
			: null;
		const resetCreditsCount = parsedCredits ? parsedCredits.count : null;
		const resetCredits = parsedCredits ? parsedCredits.credits : undefined;

		const planName =
			res.data.plan_type?.trim() ||
			extractJwtPlanType(idClaims) ||
			extractJwtPlanType(accessClaims) ||
			null;

		const snapshot = buildQuotaSnapshot(
			meta,
			{
				accountKey: accountId ?? "default",
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName,
				accountLabel,
				windows,
				extraUsage,
				resetCreditsCount,
			},
			ctx.nowMs,
		);
		if (resetCredits !== undefined) {
			snapshot.resetCredits = resetCredits;
		}
		return snapshot;
	},
};
