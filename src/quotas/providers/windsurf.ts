import type {
	QuotaAuthSource,
	QuotaExtraUsage,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	readFirstMatchingEnv,
	readManualApiKey,
	readVscdbItemValues,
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

interface WindsurfPlanInfo {
	planName?: string | null;
	teamsTier?: string | null;
	endTimestamp?: string | number | null;
	quotaUsage?: {
		dailyRemainingPercent?: number | null;
		weeklyRemainingPercent?: number | null;
		dailyResetAtUnix?: number | null;
		weeklyResetAtUnix?: number | null;
	} | null;
	planStatus?: {
		planInfo?: {
			planName?: string | null;
			monthlyPromptCredits?: number | null;
			monthlyFlowCredits?: number | null;
		};
		usedPromptCredits?: number | null;
		usedFlowCredits?: number | null;
		availableFlexCredits?: number | null;
		planEnd?: string | number | null;
	} | null;
	userStatus?: {
		email?: string | null;
		planStatus?: WindsurfPlanInfo["planStatus"];
	} | null;
}

const WINDSURF_PLAN_URL =
	"https://server.codeium.com/exa.seat_management_pb.SeatManagementService/GetPlanStatus";

const meta = createAdapterMeta("windsurf");

function parseWindsurfPlanPayload(
	data: WindsurfPlanInfo,
	authSource: QuotaAuthSource,
	nowMs: number,
): QuotaProviderSnapshot {
	const windows: QuotaWindow[] = [];
	const q = data.quotaUsage;
	if (q) {
		if (typeof q.dailyRemainingPercent === "number") {
			windows.push(
				buildQuotaWindow({
					id: "daily",
					label: "Daily",
					poolKey: "default",
					poolLabel: "Default",
					isSubWindow: false,
					remainingPercent: q.dailyRemainingPercent,
					windowMinutes: 1440,
					resetsAt: normalizeResetTime(q.dailyResetAtUnix, nowMs),
					isPrimary: true,
					nowMs,
				}),
			);
		}
		if (typeof q.weeklyRemainingPercent === "number") {
			windows.push(
				buildQuotaWindow({
					id: "weekly",
					label: "Weekly",
					poolKey: "default",
					poolLabel: "Default",
					isSubWindow: false,
					remainingPercent: q.weeklyRemainingPercent,
					windowMinutes: 10_080,
					resetsAt: normalizeResetTime(q.weeklyResetAtUnix, nowMs),
					isPrimary: windows.length === 0,
					nowMs,
				}),
			);
		}
	}

	const status = data.planStatus ?? data.userStatus?.planStatus;
	let extraUsage: QuotaExtraUsage | null = null;
	const resetsAt = normalizeResetTime(
		status?.planEnd ?? data.endTimestamp,
		nowMs,
	);

	if (windows.length === 0 && status) {
		const promptLimit = status.planInfo?.monthlyPromptCredits ?? null;
		const promptUsed = status.usedPromptCredits ?? null;
		if (promptLimit && promptLimit > 0 && promptUsed !== null) {
			windows.push(
				buildQuotaWindow({
					id: "prompt_credits",
					label: "Prompt credits",
					poolKey: "prompt_credits",
					poolLabel: "Prompt credits",
					isSubWindow: false,
					usedAmount: promptUsed,
					limitAmount: promptLimit,
					windowMinutes: 43_200,
					resetsAt,
					unit: "credits",
					isPrimary: true,
					nowMs,
				}),
			);
		}
		const flowLimit = status.planInfo?.monthlyFlowCredits ?? null;
		const flowUsed = status.usedFlowCredits ?? null;
		if (flowLimit && flowLimit > 0 && flowUsed !== null) {
			windows.push(
				buildQuotaWindow({
					id: "flow_credits",
					label: "Flow credits",
					poolKey: "flow_credits",
					poolLabel: "Flow credits",
					isSubWindow: false,
					usedAmount: flowUsed,
					limitAmount: flowLimit,
					windowMinutes: 43_200,
					resetsAt,
					unit: "credits",
					isPrimary: windows.length === 0,
					nowMs,
				}),
			);
		}
		if (typeof status.availableFlexCredits === "number") {
			extraUsage = {
				enabled: status.availableFlexCredits > 0,
				usedAmount: null,
				limitAmount: null,
				remainingAmount: status.availableFlexCredits,
				currency: null,
				unit: "credits",
				label: "Flex credits",
			};
		}
	}

	const planName =
		status?.planInfo?.planName ?? data.planName ?? data.teamsTier ?? null;
	return buildQuotaSnapshot(
		meta,
		{
			credentialStatus: "valid",
			fetchStatus: "ok",
			authSource,
			planName,
			accountLabel: data.userStatus?.email ?? null,
			windows,
			extraUsage,
		},
		nowMs,
	);
}

export const windsurfAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let apiKey = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = apiKey ? "manual_config" : "none";

		if (!apiKey) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"WINDSURF_API_KEY",
				"CODEIUM_API_KEY",
			]);
			if (envCred) {
				apiKey = envCred.value;
				authSource = "env_var";
			}
		}

		if (apiKey) {
			const res = await requestQuotaJson<WindsurfPlanInfo>(
				ctx.fetchFn,
				WINDSURF_PLAN_URL,
				{
					method: "POST",
					headers: {
						"Connect-Protocol-Version": "1",
						"Content-Type": "application/json",
					},
					body: JSON.stringify({ apiKey }),
					nowMs: ctx.nowMs,
				},
			);
			if (!res.ok || !res.data) {
				return httpFailureSnapshot(meta, authSource, res, ctx.nowMs);
			}
			return parseWindsurfPlanPayload(res.data, authSource, ctx.nowMs);
		}

		const dbPaths = ctx.platformPaths.resolveQuotaPaths?.("windsurf") ?? [];
		for (const dbPath of dbPaths) {
			const items = readVscdbItemValues(dbPath, [
				"windsurf.settings.cachedPlanInfo",
			]);
			const raw = items["windsurf.settings.cachedPlanInfo"];
			if (raw) {
				try {
					const parsed = JSON.parse(raw) as unknown;
					if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
						return parseErrorSnapshot(
							meta,
							"local_db",
							ctx.nowMs,
							"Windsurf cachedPlanInfo must be a JSON object",
						);
					}
					return parseWindsurfPlanPayload(
						parsed as WindsurfPlanInfo,
						"local_db",
						ctx.nowMs,
					);
				} catch {
					return parseErrorSnapshot(
						meta,
						"local_db",
						ctx.nowMs,
						"Failed to parse Windsurf cachedPlanInfo",
					);
				}
			}
		}

		return missingCredentialSnapshot(meta, ctx.nowMs);
	},
};
