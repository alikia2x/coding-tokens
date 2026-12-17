import type {
	QuotaAuthSource,
	QuotaExtraUsage,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	parseDotEnv,
	readFirstMatchingEnv,
	readJsonFileIfExists,
	readManualApiKey,
	readTextFileIfExists,
} from "../credentials";
import { requestQuotaJson } from "../http";
import { buildQuotaWindow } from "../pace";
import { normalizeDurationSeconds, normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
	parseErrorSnapshot,
} from "./helpers";

interface FactoryAuthJson {
	access_token?: string;
	accessToken?: string;
	apiKey?: string;
	email?: string;
}

interface FactoryLimitWindowRaw {
	usedPercent?: number | null;
	windowEnd?: string | number | null;
	secondsRemaining?: number | null;
}

interface FactoryBillingLimitsResponse {
	usesTokenRateLimitsBilling?: boolean;
	planName?: string | null;
	extraUsageBalanceCents?: number | null;
	limits?: {
		standard?: {
			fiveHour?: FactoryLimitWindowRaw | null;
			weekly?: FactoryLimitWindowRaw | null;
			monthly?: FactoryLimitWindowRaw | null;
		} | null;
		core?: {
			fiveHour?: FactoryLimitWindowRaw | null;
			weekly?: FactoryLimitWindowRaw | null;
		} | null;
	} | null;
}

interface FactoryLegacyUsageResponse {
	plan?: string | null;
	standard?: {
		userTokens?: number | null;
		orgTotalTokensUsed?: number | null;
		totalAllowance?: number | null;
		usedRatio?: number | null;
		endDate?: string | number | null;
	} | null;
	premium?: {
		userTokens?: number | null;
		totalAllowance?: number | null;
		usedRatio?: number | null;
	} | null;
}

const FACTORY_LIMITS_URL = "https://api.factory.ai/api/billing/limits";
const FACTORY_LEGACY_URL =
	"https://app.factory.ai/api/organization/subscription/usage?useCache=true";

const meta = createAdapterMeta("factory");

export const factoryAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let token = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = token ? "manual_config" : "none";
		let accountLabel: string | null = null;

		if (!token) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"FACTORY_API_KEY",
				"FACTORY_BEARER_TOKEN",
			]);
			if (envCred) {
				token = envCred.value;
				authSource = "env_var";
			}
		}

		if (!token) {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("factory") ?? [];
			for (const filePath of paths) {
				if (filePath.endsWith(".env")) {
					const text = await readTextFileIfExists(filePath);
					if (text) {
						const parsed = parseDotEnv(text);
						const raw = parsed.FACTORY_API_KEY ?? parsed.FACTORY_BEARER_TOKEN;
						if (raw) {
							token = raw;
							authSource = "credential_file";
							break;
						}
					}
				} else if (filePath.endsWith(".json")) {
					const jsonRes = await readJsonFileIfExists<FactoryAuthJson>(filePath);
					if (jsonRes.ok) {
						accountLabel = jsonRes.data.email ?? null;
						const raw =
							jsonRes.data.access_token ??
							jsonRes.data.accessToken ??
							jsonRes.data.apiKey;
						if (raw) {
							token = raw.trim();
							authSource = "credential_file";
							break;
						}
					} else if (jsonRes.reason === "parse_error") {
						return parseErrorSnapshot(
							meta,
							"credential_file",
							ctx.nowMs,
							jsonRes.error,
						);
					}
				}
			}
		}

		if (!token) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const headers = {
			Authorization: `Bearer ${token}`,
			"x-factory-client": "web-app",
		};

		const limitsRes = await requestQuotaJson<FactoryBillingLimitsResponse>(
			ctx.fetchFn,
			FACTORY_LIMITS_URL,
			{ headers, nowMs: ctx.nowMs },
		);

		if (
			limitsRes.ok &&
			limitsRes.data?.usesTokenRateLimitsBilling &&
			limitsRes.data.limits
		) {
			const windows: QuotaWindow[] = [];
			const std = limitsRes.data.limits.standard;
			const pushRateWin = (
				id: string,
				label: string,
				mins: number,
				raw: FactoryLimitWindowRaw | null | undefined,
				poolKey: string,
				poolLabel: string,
			) => {
				if (!raw || typeof raw.usedPercent !== "number") {
					return;
				}
				const resetsAt =
					normalizeResetTime(raw.windowEnd, ctx.nowMs) ??
					normalizeDurationSeconds(raw.secondsRemaining, ctx.nowMs);
				windows.push(
					buildQuotaWindow({
						id,
						label,
						poolKey,
						poolLabel,
						isSubWindow: false,
						usedPercent: raw.usedPercent,
						windowMinutes: mins,
						resetsAt,
						isPrimary: windows.length === 0,
						nowMs: ctx.nowMs,
					}),
				);
			};

			pushRateWin(
				"five_hour",
				"5-hour session",
				300,
				std?.fiveHour,
				"standard",
				"Standard",
			);
			pushRateWin(
				"weekly",
				"Weekly",
				10_080,
				std?.weekly,
				"standard",
				"Standard",
			);
			pushRateWin(
				"monthly",
				"Monthly",
				43_200,
				std?.monthly,
				"standard",
				"Standard",
			);

			const core = limitsRes.data.limits.core;
			if (core) {
				pushRateWin(
					"core_five_hour",
					"Core 5-hour",
					300,
					core.fiveHour,
					"core",
					"Core",
				);
				pushRateWin(
					"core_weekly",
					"Core weekly",
					10_080,
					core.weekly,
					"core",
					"Core",
				);
			}

			let extraUsage: QuotaExtraUsage | null = null;
			if (typeof limitsRes.data.extraUsageBalanceCents === "number") {
				extraUsage = {
					enabled: true,
					usedAmount: null,
					limitAmount: null,
					remainingAmount: limitsRes.data.extraUsageBalanceCents / 100,
					currency: "USD",
					unit: "USD",
					label: "Extra usage balance",
				};
			}

			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: "valid",
					fetchStatus: "ok",
					authSource,
					planName: limitsRes.data.planName ?? null,
					accountLabel,
					windows,
					extraUsage,
				},
				ctx.nowMs,
			);
		}

		if (!limitsRes.ok && limitsRes.classification === "expired") {
			return httpFailureSnapshot(meta, authSource, limitsRes, ctx.nowMs, {
				accountLabel,
			});
		}

		const legacyRes = await requestQuotaJson<FactoryLegacyUsageResponse>(
			ctx.fetchFn,
			FACTORY_LEGACY_URL,
			{ headers, nowMs: ctx.nowMs },
		);

		if (!legacyRes.ok || !legacyRes.data) {
			return httpFailureSnapshot(
				meta,
				authSource,
				legacyRes.status ? legacyRes : limitsRes,
				ctx.nowMs,
				{ accountLabel },
			);
		}

		const windows: QuotaWindow[] = [];
		const std = legacyRes.data.standard;
		if (std) {
			const used = std.orgTotalTokensUsed ?? std.userTokens ?? null;
			const limit = std.totalAllowance ?? null;
			const usedPct =
				typeof std.usedRatio === "number" ? std.usedRatio * 100 : null;
			windows.push(
				buildQuotaWindow({
					id: "standard",
					label: "Standard tokens",
					poolKey: "standard",
					poolLabel: "Standard tokens",
					isSubWindow: false,
					usedPercent: usedPct,
					usedAmount: used,
					limitAmount: limit,
					windowMinutes: 43_200,
					resetsAt: normalizeResetTime(std.endDate, ctx.nowMs),
					unit: "tokens",
					isPrimary: true,
					nowMs: ctx.nowMs,
				}),
			);
		}
		const prem = legacyRes.data.premium;
		if (prem && (prem.totalAllowance || typeof prem.usedRatio === "number")) {
			windows.push(
				buildQuotaWindow({
					id: "premium",
					label: "Premium tokens",
					poolKey: "premium",
					poolLabel: "Premium tokens",
					isSubWindow: false,
					usedPercent:
						typeof prem.usedRatio === "number" ? prem.usedRatio * 100 : null,
					usedAmount: prem.userTokens ?? null,
					limitAmount: prem.totalAllowance ?? null,
					unit: "tokens",
					isPrimary: windows.length === 0,
					nowMs: ctx.nowMs,
				}),
			);
		}

		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName: legacyRes.data.plan ?? null,
				accountLabel,
				windows,
			},
			ctx.nowMs,
		);
	},
};
