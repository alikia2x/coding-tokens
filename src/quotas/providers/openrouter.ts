import type {
	QuotaExtraUsage,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import { buildQuotaSnapshot } from "../credentials";
import { requestQuotaJson } from "../http";
import { buildQuotaWindow } from "../pace";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
	resolveManualOrEnv,
} from "./helpers";

const openrouterMeta = createAdapterMeta("openrouter");

interface OpenRouterCreditsResponse {
	data?: {
		total_credits?: number | null;
		total_usage?: number | null;
	} | null;
}

interface OpenRouterKeyResponse {
	data?: {
		label?: string | null;
		limit?: number | null;
		limit_remaining?: number | null;
		limit_reset?: string | null;
		usage?: number | null;
		usage_daily?: number | null;
		usage_weekly?: number | null;
		usage_monthly?: number | null;
		is_free_tier?: boolean;
	} | null;
}

export const openrouterAdapter: QuotaProviderAdapter = {
	...openrouterMeta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		const cred = resolveManualOrEnv(ctx, ["OPENROUTER_API_KEY"]);
		if (!cred) {
			return missingCredentialSnapshot(openrouterMeta, ctx.nowMs);
		}

		const headers = { Authorization: `Bearer ${cred.token}` };
		const [creditsRes, keyRes] = await Promise.all([
			requestQuotaJson<OpenRouterCreditsResponse>(
				ctx.fetchFn,
				"https://openrouter.ai/api/v1/credits",
				{ headers, nowMs: ctx.nowMs },
			),
			requestQuotaJson<OpenRouterKeyResponse>(
				ctx.fetchFn,
				"https://openrouter.ai/api/v1/key",
				{ headers, nowMs: ctx.nowMs },
			),
		]);

		if (!creditsRes.ok && !keyRes.ok) {
			return httpFailureSnapshot(
				openrouterMeta,
				cred.authSource,
				creditsRes,
				ctx.nowMs,
			);
		}

		const windows: QuotaWindow[] = [];
		const keyData = keyRes.data?.data;
		if (keyData && typeof keyData.limit === "number" && keyData.limit > 0) {
			const remaining = keyData.limit_remaining ?? null;
			const used =
				remaining !== null
					? Math.max(0, keyData.limit - remaining)
					: (keyData.usage ?? null);
			windows.push(
				buildQuotaWindow({
					id: "key_limit",
					label: "Key limit",
					usedAmount: used,
					limitAmount: keyData.limit,
					unit: "USD",
					isPrimary: true,
					nowMs: ctx.nowMs,
				}),
			);
		}

		const creditsData = creditsRes.data?.data;
		let extraUsage: QuotaExtraUsage | null = null;
		if (
			creditsData &&
			typeof creditsData.total_credits === "number" &&
			creditsData.total_credits > 0
		) {
			const used = creditsData.total_usage ?? 0;
			const rem = Math.max(0, creditsData.total_credits - used);
			if (windows.length === 0) {
				windows.push(
					buildQuotaWindow({
						id: "credits",
						label: "Account credits",
						usedAmount: used,
						limitAmount: creditsData.total_credits,
						unit: "USD",
						isPrimary: true,
						nowMs: ctx.nowMs,
					}),
				);
			} else {
				extraUsage = {
					enabled: true,
					usedAmount: used,
					limitAmount: creditsData.total_credits,
					remainingAmount: rem,
					currency: "USD",
					unit: "USD",
					label: "Account credits",
				};
			}
		}

		return buildQuotaSnapshot(
			openrouterMeta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource: cred.authSource,
				planName: keyData?.is_free_tier ? "Free" : "Pay as you go",
				accountLabel: keyData?.label ?? null,
				windows,
				extraUsage,
			},
			ctx.nowMs,
		);
	},
};
