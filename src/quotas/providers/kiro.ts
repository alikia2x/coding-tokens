import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type {
	QuotaAuthSource,
	QuotaExtraUsage,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import {
	buildQuotaSnapshot,
	readFirstMatchingEnv,
	readJsonFileIfExists,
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

interface KiroTokenPayload {
	access_token?: string;
	accessToken?: string;
	refresh_token?: string;
	refreshToken?: string;
	expires_at?: string | number;
	expiresAt?: string | number;
}

interface KiroUsageLimitsResponse {
	subscriptionInfo?: {
		subscriptionTitle?: string | null;
	} | null;
	userInfo?: {
		email?: string | null;
	} | null;
	nextDateReset?: number | string | null;
	usageBreakdownList?: Array<{
		resourceType?: string;
		displayName?: string;
		currentUsage?: number | null;
		currentUsageWithPrecision?: number | null;
		usageLimit?: number | null;
		usageLimitWithPrecision?: number | null;
		currentOverages?: number | null;
		currentOveragesWithPrecision?: number | null;
		overageCapWithPrecision?: number | null;
		bonuses?: Array<{
			currentUsage?: number;
			usageLimit?: number;
			status?: string;
		}>;
	}>;
}

const meta = createAdapterMeta("kiro");

function readKiroSqliteCreds(dbPath: string): {
	token: KiroTokenPayload;
	profileArn: string | null;
} | null {
	if (!existsSync(dbPath)) {
		return null;
	}
	const handle = openSafeReadonlyDatabase(dbPath);
	if (!handle) {
		return null;
	}
	try {
		const tables = tablesIn(handle.db);
		if (!tables.has("auth_kv")) {
			return null;
		}
		const kvRows = handle.db
			.query<{ key: string; value: string }, []>(
				"SELECT key, value FROM auth_kv WHERE key IN ('kirocli:odic:token', 'kirocli:social:token')",
			)
			.all();
		let token: KiroTokenPayload | null = null;
		for (const row of kvRows) {
			try {
				const parsed = JSON.parse(row.value) as KiroTokenPayload;
				if (parsed.access_token || parsed.accessToken) {
					token = parsed;
					break;
				}
			} catch {
				// Ignore malformed row
			}
		}
		if (!token) {
			return null;
		}
		let profileArn: string | null = null;
		if (tables.has("state")) {
			const stateRow = handle.db
				.query<{ value: string }, []>(
					"SELECT value FROM state WHERE key = 'api.codewhisperer.profile' LIMIT 1",
				)
				.get();
			if (stateRow?.value) {
				try {
					const prof = JSON.parse(stateRow.value) as { arn?: string };
					profileArn = prof.arn ?? null;
				} catch {
					// Ignore malformed state
				}
			}
		}
		return { token, profileArn };
	} catch {
		return null;
	} finally {
		handle.close();
	}
}

function resolveKiroEndpoint(profileArn: string | null): string {
	if (profileArn) {
		const parts = profileArn.split(":");
		const region = parts[3];
		if (region && region !== "us-east-1") {
			return `https://q.${region}.amazonaws.com/`;
		}
	}
	return "https://codewhisperer.us-east-1.amazonaws.com/";
}

export const kiroAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let accessToken = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = accessToken ? "manual_config" : "none";
		let profileArn: string | null = null;
		let tokenMeta: KiroTokenPayload | null = null;

		if (!accessToken) {
			const envCred = readFirstMatchingEnv(ctx.env, ["KIRO_ACCESS_TOKEN"]);
			if (envCred) {
				accessToken = envCred.value;
				authSource = "env_var";
			}
		}

		if (!accessToken) {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("kiro") ?? [];
			for (const root of paths) {
				const dbCandidate = root.endsWith(".sqlite3")
					? root
					: join(root, "data.sqlite3");
				const fromDb = readKiroSqliteCreds(dbCandidate);
				if (fromDb) {
					tokenMeta = fromDb.token;
					accessToken =
						fromDb.token.access_token ?? fromDb.token.accessToken ?? null;
					profileArn = fromDb.profileArn;
					if (accessToken) {
						authSource = "local_db";
						break;
					}
				}

				if (existsSync(root) && !root.endsWith(".sqlite3")) {
					try {
						for (const file of readdirSync(root)) {
							if (!file.endsWith(".json")) {
								continue;
							}
							const res = await readJsonFileIfExists<KiroTokenPayload>(
								join(root, file),
							);
							if (res.ok && (res.data.accessToken || res.data.access_token)) {
								tokenMeta = res.data;
								accessToken =
									res.data.accessToken ?? res.data.access_token ?? null;
								authSource = "credential_file";
								break;
							}
						}
					} catch {
						// Ignore non-directory paths
					}
					if (accessToken) {
						break;
					}
				}
			}
		}

		if (!accessToken) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const expiresAt = normalizeResetTime(
			tokenMeta?.expires_at ?? tokenMeta?.expiresAt,
			ctx.nowMs,
		);
		if (expiresAt !== null && expiresAt <= ctx.nowMs) {
			const hasRefresh = Boolean(
				tokenMeta?.refresh_token ?? tokenMeta?.refreshToken,
			);
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: hasRefresh ? "refresh_pending" : "expired",
					fetchStatus: hasRefresh ? "unavailable" : "error",
					authSource,
					errorCode: hasRefresh ? "refresh_pending" : "token_expired",
					errorMessage: hasRefresh
						? "Kiro OAuth token expired and awaits Kiro CLI refresh"
						: "Kiro OAuth token has expired",
				},
				ctx.nowMs,
			);
		}

		const endpoint = resolveKiroEndpoint(profileArn);
		const res = await requestQuotaJson<KiroUsageLimitsResponse>(
			ctx.fetchFn,
			endpoint,
			{
				method: "POST",
				headers: {
					"X-Amz-Target": "AmazonCodeWhispererService.GetUsageLimits",
					"Content-Type": "application/x-amz-json-1.0",
					Authorization: `Bearer ${accessToken}`,
				},
				body: JSON.stringify(profileArn ? { profileArn } : {}),
				nowMs: ctx.nowMs,
			},
		);

		if (!res.ok || !res.data) {
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs);
		}

		const breakdown =
			res.data.usageBreakdownList?.find((b) => b.resourceType === "CREDIT") ??
			res.data.usageBreakdownList?.[0];
		const windows: QuotaWindow[] = [];
		let extraUsage: QuotaExtraUsage | null = null;

		if (breakdown) {
			const totalUsed =
				breakdown.currentUsageWithPrecision ?? breakdown.currentUsage ?? 0;
			const overages =
				breakdown.currentOveragesWithPrecision ??
				breakdown.currentOverages ??
				0;
			const planUsed = Math.max(0, totalUsed - overages);
			const planLimit =
				breakdown.usageLimitWithPrecision ?? breakdown.usageLimit ?? null;
			const resetsAt = normalizeResetTime(res.data.nextDateReset, ctx.nowMs);

			windows.push(
				buildQuotaWindow({
					id: "credits",
					label: breakdown.displayName ?? "Credits",
					usedAmount: planUsed,
					limitAmount: planLimit,
					windowMinutes: 43_200,
					resetsAt,
					unit: "credits",
					isPrimary: true,
					nowMs: ctx.nowMs,
				}),
			);

			const activeBonus = (breakdown.bonuses ?? []).reduce(
				(acc, b) => {
					if (b.status === "EXHAUSTED" || b.status === "EXPIRED") {
						return acc;
					}
					return {
						used: acc.used + (b.currentUsage ?? 0),
						limit: acc.limit + (b.usageLimit ?? 0),
					};
				},
				{ used: 0, limit: 0 },
			);

			if (
				activeBonus.limit > 0 ||
				typeof breakdown.overageCapWithPrecision === "number"
			) {
				extraUsage = {
					enabled: true,
					usedAmount: activeBonus.limit > 0 ? activeBonus.used : overages,
					limitAmount:
						activeBonus.limit > 0
							? activeBonus.limit
							: (breakdown.overageCapWithPrecision ?? null),
					remainingAmount:
						activeBonus.limit > 0
							? Math.max(0, activeBonus.limit - activeBonus.used)
							: null,
					currency: null,
					unit: "credits",
					label: activeBonus.limit > 0 ? "Bonus credits" : "Overages",
				};
			}
		}

		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName: res.data.subscriptionInfo?.subscriptionTitle ?? null,
				accountLabel: res.data.userInfo?.email ?? null,
				windows,
				extraUsage,
			},
			ctx.nowMs,
		);
	},
};
