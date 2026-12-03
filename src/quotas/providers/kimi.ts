import type {
	QuotaAuthSource,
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
import { buildQuotaWindow } from "../pace";
import { normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
	parseErrorSnapshot,
} from "./helpers";

interface KimiCredentialsJson {
	access_token?: string;
	refresh_token?: string;
	expires_at?: number | string;
}

interface KimiLimitDetail {
	limit?: number | null;
	remaining?: number | null;
	used?: number | null;
	resetTime?: string | number | null;
	reset_time?: string | number | null;
	title?: string | null;
	used_ratio?: number | null;
}

interface KimiUsageResponse {
	planName?: string | null;
	usage?: KimiLimitDetail | null;
	limits?: Array<{
		window?: { duration?: number; timeUnit?: string };
		detail?: KimiLimitDetail | null;
	}> | null;
	usages?: {
		limit_5h?: KimiLimitDetail | null;
		limit_7d?: KimiLimitDetail | null;
		limit_month_total?: KimiLimitDetail | null;
		limit_month_code?: KimiLimitDetail | null;
	} | null;
}

const meta = createAdapterMeta("kimi");

function toWindowMinutes(window?: {
	duration?: number;
	timeUnit?: string;
}): number | null {
	if (!window?.duration || window.duration <= 0) {
		return null;
	}
	const unit = (window.timeUnit ?? "").toUpperCase();
	if (unit.includes("MINUTE")) {
		return window.duration;
	}
	if (unit.includes("HOUR")) {
		return window.duration * 60;
	}
	if (unit.includes("DAY")) {
		return window.duration * 1440;
	}
	return null;
}

function buildDetailWindow(
	id: string,
	label: string,
	detail: KimiLimitDetail,
	windowMinutes: number | null,
	isPrimary: boolean,
	nowMs: number,
): QuotaWindow {
	const limit = typeof detail.limit === "number" ? detail.limit : null;
	const remaining =
		typeof detail.remaining === "number" ? detail.remaining : null;
	const used =
		typeof detail.used === "number"
			? detail.used
			: limit !== null && remaining !== null
				? Math.max(0, limit - remaining)
				: null;
	const usedPercent =
		typeof detail.used_ratio === "number"
			? detail.used_ratio <= 1
				? detail.used_ratio * 100
				: detail.used_ratio
			: null;
	return buildQuotaWindow({
		id,
		label,
		usedPercent,
		usedAmount: used,
		limitAmount: limit,
		windowMinutes,
		resetsAt: normalizeResetTime(detail.resetTime ?? detail.reset_time, nowMs),
		isPrimary,
		nowMs,
	});
}

export const kimiAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let token = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = token ? "manual_config" : "none";
		let creds: KimiCredentialsJson | null = null;

		if (!token) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"KIMI_API_KEY",
				"KIMI_CODE_API_KEY",
				"KIMI_AUTH_TOKEN",
			]);
			if (envCred) {
				token = envCred.value;
				authSource = "env_var";
			}
		}

		if (!token) {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("kimi") ?? [];
			const fileRes = await readFirstExistingJson<KimiCredentialsJson>(paths);
			if (fileRes.ok && fileRes.data.access_token) {
				creds = fileRes.data;
				token = fileRes.data.access_token.trim();
				authSource = "credential_file";
			} else if (!fileRes.ok && fileRes.reason === "parse_error") {
				return parseErrorSnapshot(
					meta,
					"credential_file",
					ctx.nowMs,
					fileRes.error,
				);
			}
		}

		if (!token) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const expiresAt = normalizeResetTime(creds?.expires_at, ctx.nowMs);
		if (expiresAt !== null && expiresAt <= ctx.nowMs) {
			const hasRefresh = Boolean(creds?.refresh_token);
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: hasRefresh ? "refresh_pending" : "expired",
					fetchStatus: hasRefresh ? "unavailable" : "error",
					authSource,
					errorCode: hasRefresh ? "refresh_pending" : "token_expired",
					errorMessage: "Kimi Code credentials expired",
				},
				ctx.nowMs,
			);
		}

		const region = (ctx.config.region ?? "").trim().toLowerCase();
		const isInternational =
			region === "global" || region === "sgp" || region === "international";
		const baseUrl = isInternational
			? "https://api.kimi.ai/coding/v1/usages"
			: "https://api.kimi.com/coding/v1/usages";

		const res = await requestQuotaJson<KimiUsageResponse>(
			ctx.fetchFn,
			baseUrl,
			{
				headers: { Authorization: `Bearer ${token}` },
				nowMs: ctx.nowMs,
			},
		);

		if (!res.ok || !res.data) {
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs);
		}

		const windows: QuotaWindow[] = [];
		const data = res.data;

		if (Array.isArray(data.limits)) {
			for (const entry of data.limits) {
				if (!entry.detail) {
					continue;
				}
				const mins = toWindowMinutes(entry.window);
				const id = mins === 300 ? "five_hour" : `limit_${windows.length + 1}`;
				const label =
					entry.detail.title ??
					(mins === 300
						? "5-hour session"
						: mins === 10_080
							? "Weekly"
							: "Rate limit");
				windows.push(
					buildDetailWindow(
						id,
						label,
						entry.detail,
						mins,
						windows.length === 0,
						ctx.nowMs,
					),
				);
			}
		}

		if (data.usage) {
			windows.push(
				buildDetailWindow(
					"weekly",
					"Weekly",
					data.usage,
					10_080,
					windows.length === 0,
					ctx.nowMs,
				),
			);
		}

		if (windows.length === 0 && data.usages) {
			const entries: Array<
				[string, string, number | null, KimiLimitDetail | null | undefined]
			> = [
				["five_hour", "5-hour session", 300, data.usages.limit_5h],
				["seven_day", "Weekly", 10_080, data.usages.limit_7d],
				[
					"monthly_code",
					"Monthly coding",
					43_200,
					data.usages.limit_month_code,
				],
				[
					"monthly_total",
					"Monthly total",
					43_200,
					data.usages.limit_month_total,
				],
			];
			for (const [id, label, mins, detail] of entries) {
				if (!detail) {
					continue;
				}
				windows.push(
					buildDetailWindow(
						id,
						label,
						detail,
						mins,
						windows.length === 0,
						ctx.nowMs,
					),
				);
			}
		}

		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName: data.planName ?? null,
				windows,
			},
			ctx.nowMs,
		);
	},
};
