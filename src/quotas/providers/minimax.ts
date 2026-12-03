import type {
	QuotaAuthSource,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	readFirstMatchingEnv,
	readManualApiKey,
} from "../credentials";
import { requestQuotaJson } from "../http";
import { buildQuotaWindow } from "../pace";
import { normalizeDurationMs, normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
} from "./helpers";

interface MiniMaxModelRemain {
	model_name?: string;
	current_interval_total_count?: number | null;
	current_interval_usage_count?: number | null;
	current_interval_remaining_percent?: number | null;
	remains_time?: number | null;
	end_time?: number | string | null;
	current_weekly_status?: number | null;
	current_weekly_remaining_percent?: number | null;
	current_weekly_total_count?: number | null;
	current_weekly_usage_count?: number | null;
	weekly_remains_time?: number | null;
	weekly_end_time?: number | string | null;
}

interface MiniMaxRemainsResponse {
	base_resp?: {
		status_code?: number;
		status_msg?: string;
	};
	plan_name?: string | null;
	model_remains?: MiniMaxModelRemain[];
	current_interval_remaining_percent?: number | null;
	remains_time?: number | null;
	end_time?: number | string | null;
	current_weekly_status?: number | null;
	current_weekly_remaining_percent?: number | null;
	weekly_remains_time?: number | null;
	weekly_end_time?: number | string | null;
}

const meta = createAdapterMeta("minimax");

export const minimaxAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let apiKey = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = apiKey ? "manual_config" : "none";
		let isCnRegion = ctx.config.region === "cn";

		if (!apiKey) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"MINIMAX_API_KEY",
				"MINIMAX_TOKEN_PLAN_CN_KEY",
				"MINIMAX_TOKEN_PLAN_GLOBAL_KEY",
			]);
			if (envCred) {
				apiKey = envCred.value;
				authSource = "env_var";
				if (envCred.key === "MINIMAX_TOKEN_PLAN_CN_KEY") {
					isCnRegion = true;
				}
			}
		}

		if (!apiKey) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const endpoint = isCnRegion
			? "https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains"
			: "https://api.minimax.io/v1/api/openplatform/coding_plan/remains";

		const res = await requestQuotaJson<MiniMaxRemainsResponse>(
			ctx.fetchFn,
			endpoint,
			{
				headers: {
					Authorization: `Bearer ${apiKey}`,
				},
				nowMs: ctx.nowMs,
			},
		);

		if (!res.ok || !res.data) {
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs);
		}

		const statusCode = res.data.base_resp?.status_code;
		if (typeof statusCode === "number" && statusCode !== 0) {
			const isExpired = statusCode === 1004 || statusCode === 2049;
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: isExpired ? "expired" : "valid",
					fetchStatus: "error",
					authSource,
					errorCode: `minimax_${statusCode}`,
					errorMessage:
						res.data.base_resp?.status_msg ?? "MiniMax quota request failed",
				},
				ctx.nowMs,
			);
		}

		const item: MiniMaxModelRemain =
			res.data.model_remains?.find((m) => m.model_name === "general") ??
			res.data.model_remains?.[0] ??
			res.data;

		const windows: QuotaWindow[] = [];

		let sessionRemaining = item.current_interval_remaining_percent ?? null;
		let sessionUsedAmount: number | null = null;
		let sessionLimitAmount: number | null = null;
		if (
			sessionRemaining === null &&
			typeof item.current_interval_total_count === "number" &&
			item.current_interval_total_count > 0 &&
			typeof item.current_interval_usage_count === "number"
		) {
			sessionLimitAmount = item.current_interval_total_count;
			sessionUsedAmount = item.current_interval_usage_count;
			sessionRemaining = Math.max(
				0,
				((sessionLimitAmount - sessionUsedAmount) / sessionLimitAmount) * 100,
			);
		}

		if (sessionRemaining !== null || sessionLimitAmount !== null) {
			const resetsAt =
				normalizeResetTime(item.end_time, ctx.nowMs) ??
				normalizeDurationMs(item.remains_time, ctx.nowMs);
			windows.push(
				buildQuotaWindow({
					id: "five_hour",
					label: "5-hour session",
					remainingPercent: sessionRemaining,
					usedAmount: sessionUsedAmount,
					limitAmount: sessionLimitAmount,
					windowMinutes: 300,
					resetsAt,
					isPrimary: true,
					nowMs: ctx.nowMs,
				}),
			);
		}

		const weeklyActive =
			item.current_weekly_status === 1 ||
			item.current_weekly_status === 2 ||
			typeof item.current_weekly_remaining_percent === "number";
		if (weeklyActive) {
			const resetsAt =
				normalizeResetTime(item.weekly_end_time, ctx.nowMs) ??
				normalizeDurationMs(item.weekly_remains_time, ctx.nowMs);
			windows.push(
				buildQuotaWindow({
					id: "weekly",
					label: "Weekly",
					remainingPercent: item.current_weekly_remaining_percent ?? null,
					usedAmount: item.current_weekly_usage_count ?? null,
					limitAmount: item.current_weekly_total_count ?? null,
					windowMinutes: 10_080,
					resetsAt,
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
				planName: res.data.plan_name ?? null,
				windows,
			},
			ctx.nowMs,
		);
	},
};
