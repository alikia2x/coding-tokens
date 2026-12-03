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
import { normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
	parseErrorSnapshot,
} from "./helpers";

interface KiloAuthJson {
	kilo?: { access?: string; token?: string };
	access_token?: string;
	access?: string;
	apiKey?: string;
}

interface KiloCreditBlock {
	amount_mUsd?: number;
	balance_mUsd?: number;
	expires_at?: string | number | null;
}

interface KiloTrpcBatchItem<T> {
	result?: {
		data?: {
			json?: T;
		};
	};
}

interface KiloCreditBlocksJson {
	creditBlocks?: KiloCreditBlock[];
	totalBalance_mUsd?: number;
}

interface KiloPassStateJson {
	subscription?: {
		tier?: string | null;
		planName?: string | null;
		currentPeriodUsageUsd?: number | null;
		currentPeriodBaseCreditsUsd?: number | null;
		currentPeriodBonusCreditsUsd?: number | null;
		nextBillingAt?: string | number | null;
	} | null;
}

const KILO_TRPC_URL =
	"https://api.kilo.ai/api/trpc/user.getCreditBlocks,kiloPass.getState,user.getAutoTopUpPaymentMethod?batch=1&input=%7B%220%22%3A%7B%22json%22%3Anull%7D%2C%221%22%3A%7B%22json%22%3Anull%7D%2C%222%22%3A%7B%22json%22%3Anull%7D%7D";

const meta = createAdapterMeta("kilo");

export const kiloAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let token = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = token ? "manual_config" : "none";

		if (!token) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"KILO_API_KEY",
				"KILOCODE_API_KEY",
			]);
			if (envCred) {
				token = envCred.value;
				authSource = "env_var";
			}
		}

		if (!token) {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("kilo") ?? [];
			const fileRes = await readFirstExistingJson<KiloAuthJson>(paths);
			if (fileRes.ok) {
				const raw =
					fileRes.data.kilo?.access ??
					fileRes.data.kilo?.token ??
					fileRes.data.access_token ??
					fileRes.data.access ??
					fileRes.data.apiKey;
				if (typeof raw === "string" && raw.trim()) {
					token = raw.trim();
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

		if (!token) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const res = await requestQuotaJson<
			[
				KiloTrpcBatchItem<KiloCreditBlocksJson>,
				KiloTrpcBatchItem<KiloPassStateJson>,
				KiloTrpcBatchItem<Record<string, unknown>>,
			]
		>(ctx.fetchFn, KILO_TRPC_URL, {
			headers: {
				Authorization: `Bearer ${token}`,
			},
			nowMs: ctx.nowMs,
		});

		if (!res.ok || !Array.isArray(res.data)) {
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs);
		}

		const creditData = res.data[0]?.result?.data?.json;
		const passData = res.data[1]?.result?.data?.json;
		const windows: QuotaWindow[] = [];
		let extraUsage: QuotaExtraUsage | null = null;
		let planName: string | null = null;

		const sub = passData?.subscription;
		if (sub) {
			planName = sub.planName ?? sub.tier ?? "Kilo Pass";
			const limitUsd =
				(sub.currentPeriodBaseCreditsUsd ?? 0) +
				(sub.currentPeriodBonusCreditsUsd ?? 0);
			const usedUsd = sub.currentPeriodUsageUsd ?? null;
			if (limitUsd > 0 && usedUsd !== null) {
				windows.push(
					buildQuotaWindow({
						id: "kilo_pass",
						label: "Kilo Pass",
						usedAmount: usedUsd,
						limitAmount: limitUsd,
						windowMinutes: 43_200,
						resetsAt: normalizeResetTime(sub.nextBillingAt, ctx.nowMs),
						unit: "USD",
						isPrimary: true,
						nowMs: ctx.nowMs,
					}),
				);
			}
		}

		if (creditData) {
			const blocks = creditData.creditBlocks ?? [];
			const totalUsd = blocks.reduce(
				(sum, b) => sum + (b.amount_mUsd ?? 0) / 1e6,
				0,
			);
			const balanceUsd =
				typeof creditData.totalBalance_mUsd === "number"
					? creditData.totalBalance_mUsd / 1e6
					: blocks.reduce((sum, b) => sum + (b.balance_mUsd ?? 0) / 1e6, 0);

			if (windows.length === 0 && totalUsd > 0) {
				windows.push(
					buildQuotaWindow({
						id: "credits",
						label: "Credits",
						usedAmount: Math.max(0, totalUsd - balanceUsd),
						limitAmount: totalUsd,
						unit: "USD",
						isPrimary: true,
						nowMs: ctx.nowMs,
					}),
				);
			} else if (balanceUsd > 0 || totalUsd > 0) {
				extraUsage = {
					enabled: true,
					usedAmount: totalUsd > 0 ? Math.max(0, totalUsd - balanceUsd) : null,
					limitAmount: totalUsd > 0 ? totalUsd : null,
					remainingAmount: balanceUsd,
					currency: "USD",
					unit: "USD",
					label: "Credit blocks",
				};
			}
		}

		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName,
				windows,
				extraUsage,
			},
			ctx.nowMs,
		);
	},
};
