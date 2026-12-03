import type {
	QuotaAuthSource,
	QuotaExtraUsage,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	decodeJwtClaims,
	readManualApiKey,
	readVscdbItemValues,
} from "../credentials";
import { requestQuotaJson } from "../http";
import { readKeychainPassword } from "../keychain";
import { buildQuotaWindow } from "../pace";
import { normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
} from "./helpers";

interface CursorConnectUsageResponse {
	billingCycleEnd?: number | string | null;
	billingCycleStart?: number | string | null;
	planUsage?: {
		limit?: number | null;
		used?: number | null;
		remaining?: number | null;
		totalPercentUsed?: number | null;
		autoPercentUsed?: number | null;
		apiPercentUsed?: number | null;
	} | null;
	spendLimitUsage?: {
		individualLimit?: number | null;
		individualUsed?: number | null;
		individualRemaining?: number | null;
	} | null;
	individualUsage?: {
		plan?: {
			used?: number | null;
			limit?: number | null;
			remaining?: number | null;
			totalPercentUsed?: number | null;
		} | null;
		onDemand?: {
			enabled?: boolean;
			used?: number | null;
			limit?: number | null;
			remaining?: number | null;
		} | null;
	} | null;
	membershipType?: string | null;
	planName?: string | null;
}

interface CursorPlanInfoResponse {
	planInfo?: {
		planName?: string | null;
	} | null;
}

const CURSOR_USAGE_RPC =
	"https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage";
const CURSOR_PLAN_RPC =
	"https://api2.cursor.sh/aiserver.v1.DashboardService/GetPlanInfo";
const CURSOR_WEB_USAGE_URL = "https://cursor.com/api/usage-summary";
const JWT_EXPIRY_BUFFER_MS = 60_000;

const meta = createAdapterMeta("cursor");

function extractCursorUserId(sub: unknown): string | null {
	if (typeof sub !== "string") {
		return null;
	}
	const userId = sub.split("|").pop()?.trim() ?? "";
	if (!userId || !/^[A-Za-z0-9._-]+$/.test(userId)) {
		return null;
	}
	return userId;
}

export const cursorAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let token = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = token ? "manual_config" : "none";
		let accountLabel: string | null = null;

		if (!token) {
			const dbPaths = ctx.platformPaths.resolveQuotaPaths?.("cursor") ?? [];
			for (const dbPath of dbPaths) {
				const items = readVscdbItemValues(dbPath, [
					"cursorAuth/accessToken",
					"cursorAuth/cachedEmail",
				]);
				const rawToken = items["cursorAuth/accessToken"]?.trim();
				if (items["cursorAuth/cachedEmail"]) {
					accountLabel = items["cursorAuth/cachedEmail"].trim();
				}
				if (rawToken) {
					if (rawToken.startsWith("cursor-safe-storage:")) {
						return buildQuotaSnapshot(
							meta,
							{
								credentialStatus: "missing",
								fetchStatus: "not_configured",
								authSource: "local_db",
								accountLabel,
								errorCode: "encrypted_storage",
								errorMessage:
									"Cursor token uses OS Safe Storage and requires manual configuration",
							},
							ctx.nowMs,
						);
					}
					token = rawToken;
					authSource = "local_db";
					break;
				}
			}
		}

		if (!token) {
			const kc = await readKeychainPassword(ctx, {
				service: "cursor-access-token",
			});
			if (kc) {
				token = kc.trim();
				authSource = "keychain";
			}
		}

		if (!token) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const isSessionCookie =
			token.includes("WorkosCursorSessionToken=") || token.startsWith("user_");

		const jwtClaims = !isSessionCookie ? decodeJwtClaims(token) : null;
		if (!accountLabel && typeof jwtClaims?.email === "string") {
			accountLabel = jwtClaims.email;
		}

		if (
			jwtClaims &&
			typeof jwtClaims.exp === "number" &&
			jwtClaims.exp * 1000 <= ctx.nowMs + JWT_EXPIRY_BUFFER_MS
		) {
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: "expired",
					fetchStatus: "error",
					authSource,
					accountLabel,
					errorCode: "token_expired",
					errorMessage: "Cursor local session token has expired",
				},
				ctx.nowMs,
			);
		}

		let res:
			| Awaited<ReturnType<typeof requestQuotaJson<CursorConnectUsageResponse>>>
			| undefined;
		let planName: string | null = null;

		if (isSessionCookie) {
			const cookieHeader = token.includes("WorkosCursorSessionToken=")
				? token
				: `WorkosCursorSessionToken=${token}`;
			res = await requestQuotaJson<CursorConnectUsageResponse>(
				ctx.fetchFn,
				CURSOR_WEB_USAGE_URL,
				{
					headers: {
						Accept: "application/json",
						Cookie: cookieHeader,
					},
					nowMs: ctx.nowMs,
				},
			);
		} else {
			const jwtUserId = extractCursorUserId(jwtClaims?.sub);
			let shouldTryConnectRpc = true;

			if (jwtUserId) {
				const cookieHeader = `WorkosCursorSessionToken=${jwtUserId}%3A%3A${token}`;
				const webRes = await requestQuotaJson<CursorConnectUsageResponse>(
					ctx.fetchFn,
					CURSOR_WEB_USAGE_URL,
					{
						headers: {
							Accept: "application/json",
							Cookie: cookieHeader,
						},
						nowMs: ctx.nowMs,
					},
				);
				if (webRes.ok || webRes.errorCode !== "invalid_json") {
					res = webRes;
					shouldTryConnectRpc = false;
				}
			}

			if (shouldTryConnectRpc) {
				const rpcHeaders = {
					Authorization: `Bearer ${token}`,
					"Connect-Protocol-Version": "1",
					"Content-Type": "application/json",
				};
				res = await requestQuotaJson<CursorConnectUsageResponse>(
					ctx.fetchFn,
					CURSOR_USAGE_RPC,
					{
						method: "POST",
						headers: rpcHeaders,
						body: "{}",
						nowMs: ctx.nowMs,
					},
				);
				if (res.ok) {
					const planRes = await requestQuotaJson<CursorPlanInfoResponse>(
						ctx.fetchFn,
						CURSOR_PLAN_RPC,
						{
							method: "POST",
							headers: rpcHeaders,
							body: "{}",
							nowMs: ctx.nowMs,
						},
					);
					if (planRes.ok) {
						planName = planRes.data?.planInfo?.planName ?? null;
					}
				}
			}
		}

		if (!res?.ok || !res.data) {
			if (!res) {
				return missingCredentialSnapshot(meta, ctx.nowMs);
			}
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs, {
				accountLabel,
				planName,
			});
		}

		const data = res.data;
		planName = planName ?? data.planName ?? data.membershipType ?? null;
		const resetsAt = normalizeResetTime(data.billingCycleEnd, ctx.nowMs);
		const windows: QuotaWindow[] = [];

		const planUsage = data.planUsage ?? data.individualUsage?.plan ?? null;
		if (planUsage) {
			const usedUsd =
				typeof planUsage.used === "number" ? planUsage.used / 100 : null;
			const limitUsd =
				typeof planUsage.limit === "number" ? planUsage.limit / 100 : null;
			windows.push(
				buildQuotaWindow({
					id: "plan_usage",
					label: "Plan usage",
					usedPercent: planUsage.totalPercentUsed ?? null,
					windowMinutes: 43_200,
					resetsAt,
					usedAmount: usedUsd,
					limitAmount: limitUsd,
					unit: "USD",
					isPrimary: true,
					nowMs: ctx.nowMs,
				}),
			);
		}

		let extraUsage: QuotaExtraUsage | null = null;
		const onDemand = data.individualUsage?.onDemand;
		const spend = data.spendLimitUsage;
		if (onDemand) {
			const used =
				typeof onDemand.used === "number" ? onDemand.used / 100 : null;
			const limit =
				typeof onDemand.limit === "number" ? onDemand.limit / 100 : null;
			const remaining =
				typeof onDemand.remaining === "number"
					? onDemand.remaining / 100
					: used !== null && limit !== null
						? Math.max(0, limit - used)
						: null;
			extraUsage = {
				enabled: Boolean(onDemand.enabled),
				usedAmount: used,
				limitAmount: limit,
				remainingAmount: remaining,
				currency: "USD",
				unit: "USD",
				label: "On-demand",
			};
		} else if (
			spend &&
			(typeof spend.individualLimit === "number" ||
				typeof spend.individualUsed === "number")
		) {
			const used =
				typeof spend.individualUsed === "number"
					? spend.individualUsed / 100
					: null;
			const limit =
				typeof spend.individualLimit === "number"
					? spend.individualLimit / 100
					: null;
			const remaining =
				typeof spend.individualRemaining === "number"
					? spend.individualRemaining / 100
					: null;
			extraUsage = {
				enabled: (limit ?? 0) > 0,
				usedAmount: used,
				limitAmount: limit,
				remainingAmount: remaining,
				currency: "USD",
				unit: "USD",
				label: "On-demand",
			};
		}

		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName,
				accountLabel,
				windows,
				extraUsage,
			},
			ctx.nowMs,
		);
	},
};
