import type {
	QuotaAuthSource,
	QuotaExtraUsage,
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
import { normalizeDurationSeconds } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
	parseErrorSnapshot,
} from "./helpers";

interface AmpSecretsFile {
	apiKey?: string;
	token?: string;
	"https://ampcode.com/"?: string;
}

interface AmpDisplayBalanceResponse {
	ok?: boolean;
	result?: {
		displayText?: string;
	};
	error?: {
		message?: string;
	};
}

const AMP_USAGE_URL = "https://ampcode.com/api/internal?userDisplayBalanceInfo";

const meta = createAdapterMeta("amp");

export function parseAmpDisplayText(
	text: string,
	nowMs: number,
): {
	planName: string | null;
	windows: QuotaWindow[];
	extraUsage: QuotaExtraUsage | null;
} {
	const windows: QuotaWindow[] = [];
	let planName: string | null = null;
	let extraUsage: QuotaExtraUsage | null = null;

	// Amp Free: $X/$Y remaining
	const freeDollarMatch =
		/Amp Free:\s*\$([0-9]+(?:\.[0-9]+)?)\s*\/\s*\$([0-9]+(?:\.[0-9]+)?)\s+remaining/i.exec(
			text,
		);
	if (freeDollarMatch?.[1] && freeDollarMatch[2]) {
		const remaining = Number(freeDollarMatch[1]);
		const total = Number(freeDollarMatch[2]);
		planName = "Amp Free";
		windows.push(
			buildQuotaWindow({
				id: "amp_free",
				label: "Amp Free",
				usedAmount: Math.max(0, total - remaining),
				limitAmount: total,
				unit: "USD",
				isPrimary: true,
				nowMs,
			}),
		);
	} else {
		const freePctMatch = /Amp Free:\s*([0-9]+(?:\.[0-9]+)?)%\s+remaining/i.exec(
			text,
		);
		if (freePctMatch?.[1]) {
			planName = "Amp Free";
			windows.push(
				buildQuotaWindow({
					id: "amp_free",
					label: "Amp Free",
					remainingPercent: Number(freePctMatch[1]),
					isPrimary: true,
					nowMs,
				}),
			);
		}
	}

	// Amp <Tier> Tier: agent usage $X of $Y remaining ... resets upon renewal in N days
	const tierMatch =
		/Amp\s+([A-Za-z0-9 ]+?)\s+Tier:.*?\$([0-9]+(?:\.[0-9]+)?)\s+of\s+\$([0-9]+(?:\.[0-9]+)?)\s+remaining/i.exec(
			text,
		);
	if (tierMatch?.[1] && tierMatch[2] && tierMatch[3]) {
		const tierName = tierMatch[1].trim();
		const remaining = Number(tierMatch[2]);
		const total = Number(tierMatch[3]);
		planName = `Amp ${tierName}`;
		const daysMatch = /resets upon renewal in\s+([0-9]+)\s+day/i.exec(text);
		const resetsAt = daysMatch?.[1]
			? normalizeDurationSeconds(Number(daysMatch[1]) * 86_400, nowMs)
			: null;
		windows.push(
			buildQuotaWindow({
				id: "plan_usage",
				label: `${planName} usage`,
				usedAmount: Math.max(0, total - remaining),
				limitAmount: total,
				windowMinutes: 43_200,
				resetsAt,
				unit: "USD",
				isPrimary: windows.length === 0,
				nowMs,
			}),
		);
	}

	const indivMatch =
		/Individual credits:\s*\$([0-9]+(?:\.[0-9]+)?)\s+remaining/i.exec(text);
	if (indivMatch?.[1]) {
		const rem = Number(indivMatch[1]);
		extraUsage = {
			enabled: true,
			usedAmount: null,
			limitAmount: null,
			remainingAmount: Number.isFinite(rem) ? rem : null,
			currency: "USD",
			unit: "USD",
			label: "Individual credits",
		};
	}

	return { planName, windows, extraUsage };
}

export const ampAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let apiKey = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = apiKey ? "manual_config" : "none";

		if (!apiKey) {
			const envCred = readFirstMatchingEnv(ctx.env, ["AMP_API_KEY"]);
			if (envCred) {
				apiKey = envCred.value;
				authSource = "env_var";
			}
		}

		if (!apiKey) {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("amp") ?? [];
			const fileRes = await readFirstExistingJson<AmpSecretsFile>(paths);
			if (fileRes.ok) {
				const raw =
					fileRes.data["https://ampcode.com/"] ??
					fileRes.data.apiKey ??
					fileRes.data.token;
				if (typeof raw === "string" && raw.trim()) {
					apiKey = raw.trim();
					authSource = "credential_file";
				}
			} else if (fileRes.reason === "parse_error") {
				return parseErrorSnapshot(
					meta,
					"credential_file",
					ctx.nowMs,
					fileRes.error,
				);
			}
		}

		if (apiKey) {
			const res = await requestQuotaJson<AmpDisplayBalanceResponse>(
				ctx.fetchFn,
				AMP_USAGE_URL,
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${apiKey}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						method: "userDisplayBalanceInfo",
						params: {},
					}),
					nowMs: ctx.nowMs,
				},
			);

			if (!res.ok || !res.data) {
				return httpFailureSnapshot(meta, authSource, res, ctx.nowMs);
			}

			if (res.data.ok === false) {
				return buildQuotaSnapshot(
					meta,
					{
						credentialStatus: "valid",
						fetchStatus: "error",
						authSource,
						errorCode: "api_error",
						errorMessage:
							res.data.error?.message ?? "Amp balance request failed",
					},
					ctx.nowMs,
				);
			}

			const displayText = res.data.result?.displayText ?? "";
			const parsed = parseAmpDisplayText(displayText, ctx.nowMs);
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: "valid",
					fetchStatus: "ok",
					authSource,
					planName: parsed.planName,
					windows: parsed.windows,
					extraUsage: parsed.extraUsage,
				},
				ctx.nowMs,
			);
		}

		if (!ctx.skipLiveProbes) {
			const cliRes = await ctx.execFn("amp", ["usage"], { timeoutMs: 4000 });
			if (cliRes.exitCode === 0 && cliRes.stdout.trim()) {
				const parsed = parseAmpDisplayText(cliRes.stdout, ctx.nowMs);
				if (parsed.windows.length > 0 || parsed.extraUsage) {
					return buildQuotaSnapshot(
						meta,
						{
							credentialStatus: "valid",
							fetchStatus: "ok",
							authSource: "cli_probe",
							planName: parsed.planName,
							windows: parsed.windows,
							extraUsage: parsed.extraUsage,
						},
						ctx.nowMs,
					);
				}
			}
		}

		return missingCredentialSnapshot(meta, ctx.nowMs);
	},
};
