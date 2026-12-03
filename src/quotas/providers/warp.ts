import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
	QuotaAuthSource,
	QuotaExtraUsage,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import { buildQuotaSnapshot, readJsonFileIfExists } from "../credentials";
import { requestQuotaJson } from "../http";
import { buildQuotaWindow } from "../pace";
import { normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
	parseErrorSnapshot,
	resolveManualOrEnv,
} from "./helpers";

const warpMeta = createAdapterMeta("warp");

interface WarpRequestLimitInfo {
	requestsUsedSinceLastRefresh?: number | null;
	requestLimit?: number | null;
	nextRefreshTime?: string | number | null;
	isUnlimited?: boolean;
	bonusGrants?: Array<{
		requestCreditsRemaining?: number | null;
		requestCreditsTotal?: number | null;
	}>;
}

interface WarpGraphqlResponse {
	data?: {
		user?: {
			user?: {
				email?: string | null;
				requestLimitInfo?: WarpRequestLimitInfo | null;
			} | null;
			requestLimitInfo?: WarpRequestLimitInfo | null;
		} | null;
	} | null;
	requestLimitInfo?: WarpRequestLimitInfo | null;
	planName?: string | null;
}

export const warpAdapter: QuotaProviderAdapter = {
	...warpMeta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		const cred = resolveManualOrEnv(ctx, ["WARP_API_KEY", "WARP_TOKEN"]);
		let limitInfo: WarpRequestLimitInfo | null = null;
		let accountLabel: string | null = null;
		let planName: string | null = null;
		let authSource: QuotaAuthSource = cred?.authSource ?? "none";

		if (cred) {
			const res = await requestQuotaJson<WarpGraphqlResponse>(
				ctx.fetchFn,
				"https://app.warp.dev/graphql/v2?op=GetRequestLimitInfo",
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${cred.token}`,
						"Content-Type": "application/json",
						"User-Agent": "Warp/1.0",
						"x-warp-client-id": "warp-app",
					},
					body: JSON.stringify({
						query:
							"query GetRequestLimitInfo { user { user { email requestLimitInfo { requestLimit requestsUsedSinceLastRefresh nextRefreshTime isUnlimited } } } }",
						operationName: "GetRequestLimitInfo",
					}),
					nowMs: ctx.nowMs,
				},
			);
			if (!res.ok || !res.data) {
				return httpFailureSnapshot(warpMeta, cred.authSource, res, ctx.nowMs);
			}
			accountLabel = res.data.data?.user?.user?.email ?? null;
			limitInfo =
				res.data.data?.user?.user?.requestLimitInfo ??
				res.data.data?.user?.requestLimitInfo ??
				res.data.requestLimitInfo ??
				null;
			planName = res.data.planName ?? null;
		} else {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("warp") ?? [];
			for (const p of paths) {
				const candidate = p.endsWith("usage.json")
					? p
					: join(p, "warp-cache", "usage.json");
				if (!existsSync(candidate)) {
					continue;
				}
				const fileRes =
					await readJsonFileIfExists<WarpGraphqlResponse>(candidate);
				if (fileRes.ok) {
					limitInfo =
						fileRes.data.requestLimitInfo ??
						fileRes.data.data?.user?.user?.requestLimitInfo ??
						fileRes.data.data?.user?.requestLimitInfo ??
						null;
					planName = fileRes.data.planName ?? null;
					accountLabel = fileRes.data.data?.user?.user?.email ?? null;
					authSource = "credential_file";
					break;
				} else if (fileRes.reason === "parse_error") {
					return parseErrorSnapshot(
						warpMeta,
						"credential_file",
						ctx.nowMs,
						fileRes.error,
					);
				}
			}
		}

		if (!limitInfo) {
			return missingCredentialSnapshot(warpMeta, ctx.nowMs);
		}

		const windows: QuotaWindow[] = [];
		const resetsAt = normalizeResetTime(limitInfo.nextRefreshTime, ctx.nowMs);
		if (limitInfo.isUnlimited) {
			windows.push(
				buildQuotaWindow({
					id: "ai_requests",
					label: "AI Requests",
					usedPercent: 0,
					remainingPercent: 100,
					usedAmount: limitInfo.requestsUsedSinceLastRefresh ?? 0,
					limitAmount: null,
					windowMinutes: 43_200,
					resetsAt,
					unit: "unlimited",
					isPrimary: true,
					nowMs: ctx.nowMs,
				}),
			);
		} else if (typeof limitInfo.requestLimit === "number") {
			windows.push(
				buildQuotaWindow({
					id: "ai_requests",
					label: "AI Requests",
					usedAmount: limitInfo.requestsUsedSinceLastRefresh ?? 0,
					limitAmount: limitInfo.requestLimit,
					windowMinutes: 43_200,
					resetsAt,
					unit: "requests",
					isPrimary: true,
					nowMs: ctx.nowMs,
				}),
			);
		}

		let extraUsage: QuotaExtraUsage | null = null;
		if (
			Array.isArray(limitInfo.bonusGrants) &&
			limitInfo.bonusGrants.length > 0
		) {
			const rem = limitInfo.bonusGrants.reduce(
				(sum, g) => sum + (g.requestCreditsRemaining ?? 0),
				0,
			);
			const total = limitInfo.bonusGrants.reduce(
				(sum, g) => sum + (g.requestCreditsTotal ?? 0),
				0,
			);
			if (total > 0 || rem > 0) {
				extraUsage = {
					enabled: true,
					usedAmount: total > 0 ? Math.max(0, total - rem) : null,
					limitAmount: total > 0 ? total : null,
					remainingAmount: rem,
					currency: null,
					unit: "credits",
					label: "Bonus credits",
				};
			}
		}

		return buildQuotaSnapshot(
			warpMeta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName,
				accountLabel,
				windows,
				extraUsage,
			},
			ctx.nowMs,
		);
	},
};
