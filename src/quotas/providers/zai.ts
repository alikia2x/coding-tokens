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
import { normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
} from "./helpers";

interface ZaiLimitEntry {
	type?: string;
	unit?: number;
	number?: number;
	usage?: number | null;
	currentValue?: number | null;
	remaining?: number | null;
	percentage?: number | null;
	nextResetTime?: number | string | null;
}

interface ZaiQuotaResponse {
	code?: number;
	success?: boolean;
	msg?: string;
	data?: {
		level?: string | null;
		planName?: string | null;
		limits?: ZaiLimitEntry[];
	} | null;
}

const meta = createAdapterMeta("zai");

function zaiBaseUrl(region?: string): string {
	if (region === "cn" || region === "bigmodel-cn") {
		return "https://open.bigmodel.cn";
	}
	return "https://api.z.ai";
}

function windowMinutesForZai(entry: ZaiLimitEntry): number | null {
	const count = entry.number ?? 1;
	if (entry.unit === 3) {
		return count * 60;
	}
	if (entry.unit === 6) {
		return count * 7 * 1440;
	}
	if (entry.unit === 5) {
		return 43_200;
	}
	return null;
}

function buildZaiWindow(
	id: string,
	label: string,
	entry: ZaiLimitEntry,
	isPrimary: boolean,
	nowMs: number,
	poolKey: string,
	poolLabel: string,
): QuotaWindow {
	const total =
		typeof entry.usage === "number" && entry.usage > 0 ? entry.usage : null;
	let usedPercent: number | null = null;
	let usedAmount: number | null = null;

	if (total !== null) {
		if (typeof entry.remaining === "number") {
			usedAmount = Math.max(0, total - entry.remaining);
			usedPercent = (usedAmount / total) * 100;
		} else if (typeof entry.currentValue === "number") {
			usedAmount = Math.max(0, entry.currentValue);
			usedPercent = (usedAmount / total) * 100;
		}
	}
	if (usedPercent === null && typeof entry.percentage === "number") {
		usedPercent = entry.percentage;
	}

	return buildQuotaWindow({
		id,
		label,
		poolKey,
		poolLabel,
		isSubWindow: false,
		usedPercent,
		usedAmount,
		limitAmount: total,
		windowMinutes: windowMinutesForZai(entry),
		resetsAt: normalizeResetTime(entry.nextResetTime, nowMs),
		isPrimary,
		nowMs,
	});
}

export const zaiAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let apiKey = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = apiKey ? "manual_config" : "none";

		if (!apiKey) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"ZAI_API_KEY",
				"GLM_API_KEY",
				"Z_AI_API_KEY",
			]);
			if (envCred) {
				apiKey = envCred.value;
				authSource = "env_var";
			}
		}

		if (!apiKey) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const base = zaiBaseUrl(ctx.config.region);
		const res = await requestQuotaJson<ZaiQuotaResponse>(
			ctx.fetchFn,
			`${base}/api/monitor/usage/quota/limit`,
			{
				headers: {
					Authorization: apiKey,
				},
				nowMs: ctx.nowMs,
			},
		);

		if (!res.ok || !res.data) {
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs);
		}

		if (res.data.success === false || (res.data.code && res.data.code >= 400)) {
			const msg = res.data.msg ?? "Z.AI quota query rejected";
			const noPlan = msg.toLowerCase().includes("coding plan");
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: noPlan ? "valid" : "expired",
					fetchStatus: noPlan ? "not_configured" : "error",
					authSource,
					errorCode: `zai_${res.data.code ?? "error"}`,
					errorMessage: msg,
				},
				ctx.nowMs,
			);
		}

		const limits = res.data.data?.limits ?? [];
		const pickByUnit = (unit: number): ZaiLimitEntry | undefined => {
			return (
				limits.find((l) => l.type === "CREDIT_LIMIT" && l.unit === unit) ??
				limits.find((l) => l.type === "TOKENS_LIMIT" && l.unit === unit)
			);
		};

		const windows: QuotaWindow[] = [];
		const session = pickByUnit(3);
		if (session) {
			windows.push(
				buildZaiWindow(
					"session",
					"5-hour session",
					session,
					true,
					ctx.nowMs,
					"default",
					"Coding Plan",
				),
			);
		}
		const weekly = pickByUnit(6);
		if (weekly) {
			windows.push(
				buildZaiWindow(
					"weekly",
					"Weekly",
					weekly,
					windows.length === 0,
					ctx.nowMs,
					"default",
					"Coding Plan",
				),
			);
		}
		const mcp = limits.find((l) => l.type === "TIME_LIMIT");
		if (mcp) {
			windows.push(
				buildZaiWindow(
					"mcp",
					"MCP tools",
					mcp,
					windows.length === 0,
					ctx.nowMs,
					"mcp",
					"MCP tools",
				),
			);
		}

		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName: res.data.data?.level ?? res.data.data?.planName ?? null,
				windows,
			},
			ctx.nowMs,
		);
	},
};
