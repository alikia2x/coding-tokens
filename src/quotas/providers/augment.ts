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
	parseErrorSnapshot,
	resolveManualOrEnv,
} from "./helpers";

const augmentMeta = createAdapterMeta("augment");

interface AugmentCreditsResponse {
	planName?: string | null;
	subscriptionType?: string | null;
	creditsRemaining?: number | null;
	creditsLimit?: number | null;
	creditsUsed?: number | null;
	usagePercentage?: number | null;
	renewsAt?: string | number | null;
	email?: string | null;
}

export const augmentAdapter: QuotaProviderAdapter = {
	...augmentMeta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		const cred = resolveManualOrEnv(ctx, [
			"AUGMENT_API_TOKEN",
			"AUGMENT_SESSION_AUTH",
			"AUGMENT_API_KEY",
		]);

		if (cred) {
			const res = await requestQuotaJson<AugmentCreditsResponse>(
				ctx.fetchFn,
				"https://app.augmentcode.com/api/credits",
				{
					headers: { Authorization: `Bearer ${cred.token}` },
					nowMs: ctx.nowMs,
				},
			);
			if (!res.ok || !res.data) {
				return httpFailureSnapshot(
					augmentMeta,
					cred.authSource,
					res,
					ctx.nowMs,
				);
			}
			const d = res.data;
			const windows: QuotaWindow[] = [];
			if (
				typeof d.usagePercentage === "number" ||
				(typeof d.creditsLimit === "number" && d.creditsLimit > 0)
			) {
				const used =
					typeof d.creditsUsed === "number"
						? d.creditsUsed
						: typeof d.creditsLimit === "number" &&
								typeof d.creditsRemaining === "number"
							? Math.max(0, d.creditsLimit - d.creditsRemaining)
							: null;
				windows.push(
					buildQuotaWindow({
						id: "credits",
						label: "Credits",
						usedPercent: d.usagePercentage ?? null,
						usedAmount: used,
						limitAmount: d.creditsLimit ?? null,
						windowMinutes: 43_200,
						resetsAt: normalizeResetTime(d.renewsAt, ctx.nowMs),
						unit: "credits",
						isPrimary: true,
						nowMs: ctx.nowMs,
					}),
				);
			}
			return buildQuotaSnapshot(
				augmentMeta,
				{
					credentialStatus: "valid",
					fetchStatus: "ok",
					authSource: cred.authSource,
					planName: d.planName ?? d.subscriptionType ?? null,
					accountLabel: d.email ?? null,
					windows,
				},
				ctx.nowMs,
			);
		}

		if (!ctx.skipLiveProbes) {
			const cliRes = await ctx.execFn(
				"auggie",
				["account", "status", "--json"],
				{ timeoutMs: 4000 },
			);
			if (cliRes.exitCode === 0 && cliRes.stdout.trim()) {
				try {
					const raw = JSON.parse(cliRes.stdout) as unknown;
					if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
						return parseErrorSnapshot(
							augmentMeta,
							"cli_probe",
							ctx.nowMs,
							"auggie CLI output must be a JSON object",
						);
					}
					const parsed = raw as AugmentCreditsResponse;
					const windows: QuotaWindow[] = [];
					if (
						typeof parsed.creditsLimit === "number" &&
						parsed.creditsLimit > 0
					) {
						windows.push(
							buildQuotaWindow({
								id: "credits",
								label: "Credits",
								usedAmount: parsed.creditsUsed ?? null,
								limitAmount: parsed.creditsLimit,
								windowMinutes: 43_200,
								resetsAt: normalizeResetTime(parsed.renewsAt, ctx.nowMs),
								unit: "credits",
								isPrimary: true,
								nowMs: ctx.nowMs,
							}),
						);
					}
					return buildQuotaSnapshot(
						augmentMeta,
						{
							credentialStatus: "valid",
							fetchStatus: "ok",
							authSource: "cli_probe",
							planName: parsed.planName ?? parsed.subscriptionType ?? null,
							accountLabel: parsed.email ?? null,
							windows,
						},
						ctx.nowMs,
					);
				} catch {
					return parseErrorSnapshot(
						augmentMeta,
						"cli_probe",
						ctx.nowMs,
						"Failed to parse auggie account status JSON",
					);
				}
			}
		}

		return missingCredentialSnapshot(augmentMeta, ctx.nowMs);
	},
};
