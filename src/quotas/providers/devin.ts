import type {
	QuotaAuthSource,
	QuotaExtraUsage,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	parseSimpleToml,
	readFirstMatchingEnv,
	readManualApiKey,
	readTextFileIfExists,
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

interface DevinQuotaUsageResponse {
	plan_name?: string | null;
	daily_percentage?: number | null;
	daily_reset_at?: string | number | null;
	weekly_percentage?: number | null;
	weekly_reset_at?: string | number | null;
	monthly_percentage?: number | null;
	monthly_reset_at?: string | number | null;
	overage_balance?: number | null;
	overage_balance_cents?: number | null;
	account_email?: string | null;
}

const meta = createAdapterMeta("devin");

export const devinAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let token = readManualApiKey(ctx);
		let orgId: string | null = ctx.config.region?.trim() || null;
		let authSource: QuotaAuthSource = token ? "manual_config" : "none";

		if (!token) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"DEVIN_API_KEY",
				"DEVIN_TOKEN",
			]);
			if (envCred) {
				token = envCred.value;
				authSource = "env_var";
				orgId = orgId ?? ctx.env.DEVIN_ORG_ID?.trim() ?? null;
			}
		}

		if (!token) {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("devin") ?? [];
			for (const tomlPath of paths) {
				const text = await readTextFileIfExists(tomlPath);
				if (text) {
					const parsed = parseSimpleToml(text);
					const rawToken =
						parsed.api_key ?? parsed.bearer_token ?? parsed.token;
					if (rawToken) {
						token = rawToken;
						orgId = orgId ?? parsed.organization ?? parsed.org_id ?? null;
						authSource = "credential_file";
						break;
					}
				}
			}
		}

		if (!token) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const headers: Record<string, string> = {
			Authorization: `Bearer ${token}`,
		};
		if (orgId && (orgId.startsWith("org-") || orgId.startsWith("org_"))) {
			headers["x-cog-org-id"] = orgId;
		}

		const endpoint = orgId
			? `https://app.devin.ai/api/org/${encodeURIComponent(orgId)}/billing/quota/usage`
			: "https://app.devin.ai/api/v1/billing/quota/usage";

		const res = await requestQuotaJson<DevinQuotaUsageResponse>(
			ctx.fetchFn,
			endpoint,
			{ headers, nowMs: ctx.nowMs },
		);

		if (!res.ok || !res.data) {
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs, {
				accountKey: orgId ?? undefined,
			});
		}

		const windows: QuotaWindow[] = [];
		if (typeof res.data.daily_percentage === "number") {
			windows.push(
				buildQuotaWindow({
					id: "daily",
					label: "Daily",
					usedPercent: res.data.daily_percentage,
					windowMinutes: 1440,
					resetsAt: normalizeResetTime(res.data.daily_reset_at, ctx.nowMs),
					isPrimary: true,
					nowMs: ctx.nowMs,
				}),
			);
		}
		if (typeof res.data.weekly_percentage === "number") {
			windows.push(
				buildQuotaWindow({
					id: "weekly",
					label: "Weekly",
					usedPercent: res.data.weekly_percentage,
					windowMinutes: 10_080,
					resetsAt: normalizeResetTime(res.data.weekly_reset_at, ctx.nowMs),
					isPrimary: windows.length === 0,
					nowMs: ctx.nowMs,
				}),
			);
		}
		if (typeof res.data.monthly_percentage === "number") {
			windows.push(
				buildQuotaWindow({
					id: "monthly",
					label: "Monthly",
					usedPercent: res.data.monthly_percentage,
					windowMinutes: 43_200,
					resetsAt: normalizeResetTime(res.data.monthly_reset_at, ctx.nowMs),
					isPrimary: windows.length === 0,
					nowMs: ctx.nowMs,
				}),
			);
		}

		let extraUsage: QuotaExtraUsage | null = null;
		const overageUsd =
			typeof res.data.overage_balance === "number"
				? res.data.overage_balance
				: typeof res.data.overage_balance_cents === "number"
					? res.data.overage_balance_cents / 100
					: null;
		if (overageUsd !== null) {
			extraUsage = {
				enabled: true,
				usedAmount: null,
				limitAmount: null,
				remainingAmount: overageUsd,
				currency: "USD",
				unit: "USD",
				label: "Overage balance",
			};
		}

		return buildQuotaSnapshot(
			meta,
			{
				accountKey: orgId ?? "default",
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName: res.data.plan_name ?? null,
				accountLabel: res.data.account_email ?? null,
				windows,
				extraUsage,
			},
			ctx.nowMs,
		);
	},
};
