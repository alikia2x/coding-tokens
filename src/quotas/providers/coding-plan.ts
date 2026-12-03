import type { QuotaProviderSnapshot, QuotaWindow } from "@shared/types";
import { buildQuotaSnapshot } from "../credentials";
import { requestQuotaJson } from "../http";
import { buildQuotaWindow } from "../pace";
import { normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
	resolveManualOrEnv,
} from "./helpers";

// ── 1. Xiaomi MiMo ──────────────────────────────────────────────────────────
const mimoMeta = createAdapterMeta("mimo");

interface MimoResponse {
	plan_name?: string | null;
	quota?: {
		total_credits?: number | null;
		used_credits?: number | null;
		remaining_credits?: number | null;
		period?: {
			end_at?: string | number | null;
		} | null;
	} | null;
}

export const mimoAdapter: QuotaProviderAdapter = {
	...mimoMeta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		const cred = resolveManualOrEnv(ctx, ["MIMO_API_KEY"]);
		if (!cred) {
			return missingCredentialSnapshot(mimoMeta, ctx.nowMs);
		}
		const host =
			ctx.config.region === "sgp"
				? "token-plan-sgp.xiaomimimo.com"
				: "token-plan-cn.xiaomimimo.com";
		const res = await requestQuotaJson<MimoResponse>(
			ctx.fetchFn,
			`https://${host}/v1/platform/token_plan`,
			{
				headers: { Authorization: `Bearer ${cred.token}` },
				nowMs: ctx.nowMs,
			},
		);
		if (!res.ok || !res.data) {
			return httpFailureSnapshot(mimoMeta, cred.authSource, res, ctx.nowMs);
		}
		const q = res.data.quota;
		const windows: QuotaWindow[] = [];
		if (q && typeof q.total_credits === "number" && q.total_credits > 0) {
			const used =
				typeof q.used_credits === "number"
					? q.used_credits
					: typeof q.remaining_credits === "number"
						? Math.max(0, q.total_credits - q.remaining_credits)
						: null;
			windows.push(
				buildQuotaWindow({
					id: "token_plan",
					label: "Token Plan",
					usedAmount: used,
					limitAmount: q.total_credits,
					windowMinutes: 43_200,
					resetsAt: normalizeResetTime(q.period?.end_at, ctx.nowMs),
					unit: "credits",
					isPrimary: true,
					nowMs: ctx.nowMs,
				}),
			);
		}
		return buildQuotaSnapshot(
			mimoMeta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource: cred.authSource,
				planName: res.data.plan_name ?? null,
				windows,
			},
			ctx.nowMs,
		);
	},
};

// ── 2. ZenMux ───────────────────────────────────────────────────────────────
const zenmuxMeta = createAdapterMeta("zenmux");

interface ZenMuxWindowRaw {
	usage_percentage?: number | null;
	used_flows?: number | null;
	max_flows?: number | null;
	resets_at?: string | number | null;
}

interface ZenMuxResponse {
	success?: boolean;
	message?: string;
	data?: {
		plan?: { tier?: string | null } | null;
		account_status?: string | null;
		quota_5_hour?: ZenMuxWindowRaw | null;
		quota_7_day?: ZenMuxWindowRaw | null;
	} | null;
}

export const zenmuxAdapter: QuotaProviderAdapter = {
	...zenmuxMeta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		const cred = resolveManualOrEnv(ctx, [
			"ZENMUX_MANAGEMENT_API_KEY",
			"ZENMUX_API_KEY",
		]);
		if (!cred) {
			return missingCredentialSnapshot(zenmuxMeta, ctx.nowMs);
		}
		const res = await requestQuotaJson<ZenMuxResponse>(
			ctx.fetchFn,
			"https://zenmux.ai/api/v1/management/subscription/detail",
			{
				headers: { Authorization: `Bearer ${cred.token}` },
				nowMs: ctx.nowMs,
			},
		);
		if (!res.ok || !res.data) {
			return httpFailureSnapshot(zenmuxMeta, cred.authSource, res, ctx.nowMs);
		}
		if (res.data.success === false || !res.data.data) {
			return buildQuotaSnapshot(
				zenmuxMeta,
				{
					credentialStatus: "valid",
					fetchStatus: "error",
					authSource: cred.authSource,
					errorCode: "zenmux_error",
					errorMessage: res.data.message ?? "ZenMux request failed",
				},
				ctx.nowMs,
			);
		}
		const d = res.data.data;
		const windows: QuotaWindow[] = [];
		const pushZm = (
			id: string,
			label: string,
			mins: number,
			raw: ZenMuxWindowRaw | null | undefined,
		) => {
			if (!raw) {
				return;
			}
			const pct =
				typeof raw.usage_percentage === "number"
					? raw.usage_percentage <= 1
						? raw.usage_percentage * 100
						: raw.usage_percentage
					: null;
			windows.push(
				buildQuotaWindow({
					id,
					label,
					usedPercent: pct,
					usedAmount: raw.used_flows ?? null,
					limitAmount: raw.max_flows ?? null,
					windowMinutes: mins,
					resetsAt: normalizeResetTime(raw.resets_at, ctx.nowMs),
					isPrimary: windows.length === 0,
					nowMs: ctx.nowMs,
				}),
			);
		};
		pushZm("five_hour", "5-hour session", 300, d.quota_5_hour);
		pushZm("weekly", "Weekly", 10_080, d.quota_7_day);

		return buildQuotaSnapshot(
			zenmuxMeta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource: cred.authSource,
				planName: d.plan?.tier ?? null,
				windows,
			},
			ctx.nowMs,
		);
	},
};

// ── 3. Ollama Cloud ─────────────────────────────────────────────────────────
const ollamaMeta = createAdapterMeta("ollama-cloud");

interface OllamaBalanceResponse {
	plan?: string | null;
	included?: {
		balance_usd?: number | null;
		allowance_usd?: number | null;
		period?: { until?: string | number | null } | null;
		session?: {
			remaining_percent?: number | null;
			resets_at?: string | number | null;
		} | null;
		weekly?: {
			remaining_percent?: number | null;
			resets_at?: string | number | null;
		} | null;
	} | null;
}

export const ollamaCloudAdapter: QuotaProviderAdapter = {
	...ollamaMeta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		const cred = resolveManualOrEnv(ctx, ["OLLAMA_API_KEY", "OLLAMA_KEY"]);
		if (!cred) {
			return missingCredentialSnapshot(ollamaMeta, ctx.nowMs);
		}
		const res = await requestQuotaJson<OllamaBalanceResponse>(
			ctx.fetchFn,
			"https://ollama.com/api/balance",
			{
				headers: { Authorization: `Bearer ${cred.token}` },
				nowMs: ctx.nowMs,
			},
		);
		if (!res.ok || !res.data) {
			return httpFailureSnapshot(ollamaMeta, cred.authSource, res, ctx.nowMs);
		}
		const inc = res.data.included;
		const windows: QuotaWindow[] = [];
		if (
			inc &&
			typeof inc.allowance_usd === "number" &&
			inc.allowance_usd > 0 &&
			typeof inc.balance_usd === "number"
		) {
			windows.push(
				buildQuotaWindow({
					id: "included",
					label: "Included balance",
					usedAmount: Math.max(0, inc.allowance_usd - inc.balance_usd),
					limitAmount: inc.allowance_usd,
					windowMinutes: 43_200,
					resetsAt: normalizeResetTime(inc.period?.until, ctx.nowMs),
					unit: "USD",
					isPrimary: true,
					nowMs: ctx.nowMs,
				}),
			);
		}
		if (inc?.session && typeof inc.session.remaining_percent === "number") {
			windows.push(
				buildQuotaWindow({
					id: "session",
					label: "Session",
					remainingPercent: inc.session.remaining_percent,
					windowMinutes: 300,
					resetsAt: normalizeResetTime(inc.session.resets_at, ctx.nowMs),
					isPrimary: windows.length === 0,
					nowMs: ctx.nowMs,
				}),
			);
		}
		if (inc?.weekly && typeof inc.weekly.remaining_percent === "number") {
			windows.push(
				buildQuotaWindow({
					id: "weekly",
					label: "Weekly",
					remainingPercent: inc.weekly.remaining_percent,
					windowMinutes: 10_080,
					resetsAt: normalizeResetTime(inc.weekly.resets_at, ctx.nowMs),
					isPrimary: windows.length === 0,
					nowMs: ctx.nowMs,
				}),
			);
		}

		return buildQuotaSnapshot(
			ollamaMeta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource: cred.authSource,
				planName: res.data.plan ?? null,
				windows,
			},
			ctx.nowMs,
		);
	},
};

// ── 4. Alibaba Cloud ────────────────────────────────────────────────────────
const alibabaMeta = createAdapterMeta("alibaba");

interface AlibabaCodingPlanResponse {
	code?: string | number;
	message?: string;
	data?: {
		codingPlanInstanceInfos?: Array<{
			planName?: string | null;
			instanceName?: string | null;
			codingPlanQuotaInfo?: {
				per5HourUsedQuota?: number | null;
				per5HourTotalQuota?: number | null;
				per5HourQuotaNextRefreshTime?: number | string | null;
				perWeekUsedQuota?: number | null;
				perWeekTotalQuota?: number | null;
				perWeekQuotaNextRefreshTime?: number | string | null;
				perBillMonthUsedQuota?: number | null;
				perBillMonthTotalQuota?: number | null;
				perBillMonthQuotaNextRefreshTime?: number | string | null;
			} | null;
		}>;
	} | null;
}

export const alibabaAdapter: QuotaProviderAdapter = {
	...alibabaMeta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		const cred = resolveManualOrEnv(ctx, [
			"ALIBABA_API_KEY",
			"DASHSCOPE_API_KEY",
		]);
		if (!cred) {
			return missingCredentialSnapshot(alibabaMeta, ctx.nowMs);
		}
		const isCn = ctx.config.region === "cn";
		const host = isCn
			? "bailian.console.aliyun.com"
			: "modelstudio.console.alibabacloud.com";
		const regionId = isCn ? "cn-beijing" : "ap-southeast-1";
		const commodityCode = isCn
			? "sfm_codingplan_public_cn"
			: "sfm_codingplan_public_intl";

		const url = `https://${host}/data/api.json?action=zeldaEasy.broadscope-bailian.codingPlan.queryCodingPlanInstanceInfoV2&product=broadscope-bailian&api=queryCodingPlanInstanceInfoV2&currentRegionId=${regionId}`;
		const res = await requestQuotaJson<AlibabaCodingPlanResponse>(
			ctx.fetchFn,
			url,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${cred.token}`,
					"x-api-key": cred.token,
					"X-DashScope-API-Key": cred.token,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					queryCodingPlanInstanceInfoRequest: { commodityCode },
				}),
				nowMs: ctx.nowMs,
			},
		);

		if (!res.ok || !res.data) {
			return httpFailureSnapshot(alibabaMeta, cred.authSource, res, ctx.nowMs);
		}

		const instance = res.data.data?.codingPlanInstanceInfos?.[0];
		const info = instance?.codingPlanQuotaInfo;
		const windows: QuotaWindow[] = [];

		if (info) {
			const pushAli = (
				id: string,
				label: string,
				mins: number,
				used: number | null | undefined,
				total: number | null | undefined,
				nextRefresh: number | string | null | undefined,
			) => {
				if (
					typeof total !== "number" ||
					total <= 0 ||
					typeof used !== "number"
				) {
					return;
				}
				windows.push(
					buildQuotaWindow({
						id,
						label,
						usedAmount: used,
						limitAmount: total,
						windowMinutes: mins,
						resetsAt: normalizeResetTime(nextRefresh, ctx.nowMs),
						unit: "requests",
						isPrimary: windows.length === 0,
						nowMs: ctx.nowMs,
					}),
				);
			};

			pushAli(
				"five_hour",
				"5-hour session",
				300,
				info.per5HourUsedQuota,
				info.per5HourTotalQuota,
				info.per5HourQuotaNextRefreshTime,
			);
			pushAli(
				"weekly",
				"Weekly",
				10_080,
				info.perWeekUsedQuota,
				info.perWeekTotalQuota,
				info.perWeekQuotaNextRefreshTime,
			);
			pushAli(
				"monthly",
				"Monthly",
				43_200,
				info.perBillMonthUsedQuota,
				info.perBillMonthTotalQuota,
				info.perBillMonthQuotaNextRefreshTime,
			);
		}

		return buildQuotaSnapshot(
			alibabaMeta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource: cred.authSource,
				planName: instance?.planName ?? instance?.instanceName ?? null,
				windows,
			},
			ctx.nowMs,
		);
	},
};

// ── 5. Qwen Cloud ───────────────────────────────────────────────────────────
const qwenMeta = createAdapterMeta("qwencloud");

interface QwenCloudResponse {
	planName?: string | null;
	data?: {
		planName?: string | null;
		usedPercent?: number | null;
		usedAmount?: number | null;
		limitAmount?: number | null;
		resetsAt?: string | number | null;
		windows?: Array<{
			id?: string;
			label?: string;
			usedPercent?: number;
			resetsAt?: string | number | null;
		}>;
	} | null;
}

export const qwencloudAdapter: QuotaProviderAdapter = {
	...qwenMeta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		const cred = resolveManualOrEnv(ctx, [
			"QWENCLOUD_API_KEY",
			"QWEN_CLOUD_API_KEY",
		]);
		if (!cred) {
			return missingCredentialSnapshot(qwenMeta, ctx.nowMs);
		}

		const endpoint =
			ctx.config.region === "intl"
				? "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/quota"
				: "https://cs-data.qwencloud.com/api/v1/quota";
		const res = await requestQuotaJson<QwenCloudResponse>(
			ctx.fetchFn,
			endpoint,
			{
				headers: { Authorization: `Bearer ${cred.token}` },
				nowMs: ctx.nowMs,
			},
		);
		if (!res.ok || !res.data) {
			return httpFailureSnapshot(qwenMeta, cred.authSource, res, ctx.nowMs);
		}
		const d = res.data.data;
		const windows: QuotaWindow[] = [];
		if (d && Array.isArray(d.windows) && d.windows.length > 0) {
			for (const w of d.windows) {
				windows.push(
					buildQuotaWindow({
						id: w.id ?? `window_${windows.length + 1}`,
						label: w.label ?? "Usage",
						usedPercent: w.usedPercent ?? null,
						resetsAt: normalizeResetTime(w.resetsAt, ctx.nowMs),
						isPrimary: windows.length === 0,
						nowMs: ctx.nowMs,
					}),
				);
			}
		} else if (
			d &&
			(typeof d.usedPercent === "number" ||
				(typeof d.limitAmount === "number" && d.limitAmount > 0))
		) {
			windows.push(
				buildQuotaWindow({
					id: "plan_usage",
					label: "Usage",
					usedPercent: d.usedPercent ?? null,
					usedAmount: d.usedAmount ?? null,
					limitAmount: d.limitAmount ?? null,
					resetsAt: normalizeResetTime(d.resetsAt, ctx.nowMs),
					isPrimary: true,
					nowMs: ctx.nowMs,
				}),
			);
		}

		return buildQuotaSnapshot(
			qwenMeta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource: cred.authSource,
				planName: d?.planName ?? res.data.planName ?? null,
				windows,
			},
			ctx.nowMs,
		);
	},
};
