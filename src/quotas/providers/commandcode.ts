import { createHash } from "node:crypto";
import { join } from "node:path";
import type {
	QuotaAuthSource,
	QuotaExtraUsage,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	readFirstMatchingEnv,
	readFirstMatchingJson,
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

interface CommandCodeConfigJson {
	apiKey?: string;
	accessToken?: string;
	token?: string;
	auth?: {
		accessToken?: string;
		token?: string;
		apiKey?: string;
	};
}

interface CommandCodeWhoamiResponse {
	email?: string | null;
	org?: {
		id?: string | null;
		name?: string | null;
	} | null;
	plan?: string | null;
}

type NumericLike = number | string | null | undefined;

interface CommandCodeWindowRaw {
	usedPercent?: NumericLike;
	used?: NumericLike;
	cap?: NumericLike;
	limit?: NumericLike;
	resetAt?: string | number | null;
	resetsAt?: string | number | null;
}

interface CommandCodeWindowLimits {
	fiveHour?: CommandCodeWindowRaw | null;
	weekly?: CommandCodeWindowRaw | null;
}

interface CommandCodeCreditsResponse {
	credits?: {
		monthlyCredits?: NumericLike;
		monthlyCreditsGranted?: NumericLike;
		purchasedCredits?: NumericLike;
		freeCredits?: NumericLike;
		resetAt?: string | number | null;
		resetsAt?: string | number | null;
		windowLimits?: CommandCodeWindowLimits | null;
	} | null;
	windowLimits?: CommandCodeWindowLimits | null;
}

interface CommandCodeSubscriptionResponse {
	data?: {
		planId?: string | null;
		currentPeriodEnd?: string | number | null;
	} | null;
}

const BASE_URL = "https://api.commandcode.ai";

interface CommandCodePlanCatalogEntry {
	displayName: string;
	monthlyCreditsUsd: number;
}

const COMMANDCODE_PLAN_CATALOG: Record<string, CommandCodePlanCatalogEntry> = {
	"individual-go": { displayName: "Go", monthlyCreditsUsd: 10 },
	"individual-go-v1": { displayName: "Go", monthlyCreditsUsd: 10 },
	"individual-goat": { displayName: "GOAT", monthlyCreditsUsd: 70 },
	"individual-pro": { displayName: "Pro", monthlyCreditsUsd: 30 },
	"individual-pro-v1": { displayName: "Pro", monthlyCreditsUsd: 80 },
	"individual-max": { displayName: "Max", monthlyCreditsUsd: 150 },
	"individual-ultra": { displayName: "Ultra", monthlyCreditsUsd: 300 },
};

// Remember last-known orgId per credential hash so transient whoami errors
// never drift accountKey between <orgId> and "default".
const lastKnownOrgByTokenHash = new Map<string, string>();

const meta = createAdapterMeta("commandcode");

function parseNumeric(value: NumericLike): number | null {
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : null;
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) {
			return null;
		}
		const n = Number(trimmed);
		return Number.isFinite(n) ? n : null;
	}
	return null;
}

function tokenFingerprint(token: string): string {
	return createHash("sha256").update(token).digest("hex").slice(0, 16);
}

function buildRollingWindow(
	id: string,
	label: string,
	raw: CommandCodeWindowRaw | null | undefined,
	windowMinutes: number,
	isPrimary: boolean,
	nowMs: number,
): QuotaWindow | null {
	if (!raw) {
		return null;
	}
	const cap = parseNumeric(raw.cap) ?? parseNumeric(raw.limit);
	const rawUsed = parseNumeric(raw.used);
	const explicitUsedPercent = parseNumeric(raw.usedPercent);

	const hasPositiveCap = cap !== null && cap > 0;
	const used = hasPositiveCap ? (rawUsed ?? 0) : rawUsed;
	const usedPercent = hasPositiveCap
		? ((used ?? 0) / cap) * 100
		: explicitUsedPercent;

	if (!hasPositiveCap && usedPercent === null) {
		return null;
	}

	return buildQuotaWindow({
		id,
		label,
		usedPercent,
		usedAmount: hasPositiveCap ? (used ?? 0) : null,
		limitAmount: hasPositiveCap ? cap : null,
		windowMinutes,
		resetsAt: normalizeResetTime(raw.resetAt ?? raw.resetsAt, nowMs),
		isPrimary,
		nowMs,
	});
}

export const commandcodeAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let token = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = token ? "manual_config" : "none";

		if (!token) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"COMMANDCODE_API_KEY",
				"COMMAND_CODE_API_KEY",
			]);
			if (envCred) {
				token = envCred.value;
				authSource = "env_var";
			}
		}

		if (!token) {
			const roots = ctx.platformPaths.resolveQuotaPaths?.("commandcode") ?? [];
			const candidates = roots.flatMap((r) => [
				join(r, "auth.json"),
				join(r, "config.json"),
			]);
			const fileRes = await readFirstMatchingJson<
				CommandCodeConfigJson,
				string
			>(candidates, (data) => {
				const raw =
					data.accessToken ??
					data.apiKey ??
					data.token ??
					data.auth?.accessToken ??
					data.auth?.apiKey ??
					data.auth?.token;
				return typeof raw === "string" && raw.trim() ? raw.trim() : null;
			});
			if (fileRes.ok) {
				token = fileRes.value;
				authSource = "credential_file";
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

		const tokenKey = tokenFingerprint(token);
		const headers = {
			Authorization: `Bearer ${token}`,
		};

		const whoamiRes = await requestQuotaJson<CommandCodeWhoamiResponse>(
			ctx.fetchFn,
			`${BASE_URL}/alpha/whoami?limits=1`,
			{ headers, nowMs: ctx.nowMs },
		);

		if (!whoamiRes.ok && whoamiRes.classification === "expired") {
			return httpFailureSnapshot(meta, authSource, whoamiRes, ctx.nowMs, {
				accountKey: lastKnownOrgByTokenHash.get(tokenKey),
			});
		}

		const freshOrgId = whoamiRes.data?.org?.id?.trim() || null;
		if (freshOrgId) {
			lastKnownOrgByTokenHash.set(tokenKey, freshOrgId);
		}
		const orgId = freshOrgId ?? lastKnownOrgByTokenHash.get(tokenKey) ?? null;
		const query = orgId ? `?orgId=${encodeURIComponent(orgId)}` : "";

		const [creditsRes, subRes] = await Promise.all([
			requestQuotaJson<CommandCodeCreditsResponse>(
				ctx.fetchFn,
				`${BASE_URL}/alpha/billing/credits${query}`,
				{ headers, nowMs: ctx.nowMs },
			),
			requestQuotaJson<CommandCodeSubscriptionResponse>(
				ctx.fetchFn,
				`${BASE_URL}/alpha/billing/subscriptions${query}`,
				{ headers, nowMs: ctx.nowMs },
			),
		]);

		if (!creditsRes.ok || !creditsRes.data) {
			return httpFailureSnapshot(meta, authSource, creditsRes, ctx.nowMs, {
				accountKey: orgId ?? undefined,
				accountLabel: whoamiRes.data?.email ?? null,
			});
		}

		const windows: QuotaWindow[] = [];
		const wl =
			creditsRes.data.windowLimits ??
			creditsRes.data.credits?.windowLimits ??
			null;
		const fiveHourWin = buildRollingWindow(
			"five_hour",
			"5-hour",
			wl?.fiveHour,
			300,
			true,
			ctx.nowMs,
		);
		if (fiveHourWin) {
			windows.push(fiveHourWin);
		}
		const weeklyWin = buildRollingWindow(
			"weekly",
			"Weekly",
			wl?.weekly,
			10_080,
			windows.length === 0,
			ctx.nowMs,
		);
		if (weeklyWin) {
			windows.push(weeklyWin);
		}

		const rawPlanId =
			subRes.data?.data?.planId?.trim() || whoamiRes.data?.plan?.trim() || null;
		const catalogPlan = rawPlanId
			? (COMMANDCODE_PLAN_CATALOG[rawPlanId.toLowerCase()] ?? null)
			: null;
		const planName = catalogPlan?.displayName ?? rawPlanId;

		const credits = creditsRes.data.credits;
		const resetsAt = normalizeResetTime(
			subRes.data?.data?.currentPeriodEnd ??
				credits?.resetsAt ??
				credits?.resetAt,
			ctx.nowMs,
		);

		const remainingMonthly = parseNumeric(credits?.monthlyCredits);
		const grantedExplicit = parseNumeric(credits?.monthlyCreditsGranted);
		const purchased = parseNumeric(credits?.purchasedCredits) ?? 0;
		const free = parseNumeric(credits?.freeCredits) ?? 0;
		const monthlyGrant =
			grantedExplicit !== null && grantedExplicit > 0
				? grantedExplicit
				: (catalogPlan?.monthlyCreditsUsd ?? null);

		if (
			monthlyGrant !== null &&
			monthlyGrant > 0 &&
			remainingMonthly !== null
		) {
			const usedAmount = Math.max(
				0,
				Math.min(monthlyGrant, monthlyGrant - remainingMonthly),
			);
			const usedPercent = (usedAmount / monthlyGrant) * 100;
			const remainingPercent = (remainingMonthly / monthlyGrant) * 100;
			windows.push(
				buildQuotaWindow({
					id: "monthly_credits",
					label: "Monthly",
					usedPercent,
					remainingPercent,
					usedAmount,
					limitAmount: monthlyGrant,
					windowMinutes: 43_200,
					resetsAt,
					unit: "USD",
					isPrimary: windows.length === 0,
					nowMs: ctx.nowMs,
				}),
			);
		} else if (
			monthlyGrant === null &&
			rawPlanId === null &&
			subRes.ok &&
			((remainingMonthly !== null && remainingMonthly > 0) || purchased > 0)
		) {
			windows.push(
				buildQuotaWindow({
					id: "monthly_credits",
					label: "Monthly",
					usedPercent: 0,
					remainingPercent: 100,
					usedAmount: null,
					limitAmount: null,
					windowMinutes: 43_200,
					resetsAt,
					unit: "USD",
					isPrimary: windows.length === 0,
					nowMs: ctx.nowMs,
				}),
			);
		}

		let extraUsage: QuotaExtraUsage | null = null;
		if (purchased > 0 || free > 0) {
			extraUsage = {
				enabled: true,
				usedAmount: null,
				limitAmount: null,
				remainingAmount: purchased + free,
				currency: "USD",
				unit: purchased > 0 ? "USD" : "credits",
				label:
					purchased > 0 && free === 0
						? "Purchased credits"
						: "Purchased and free credits",
			};
		}

		return buildQuotaSnapshot(
			meta,
			{
				accountKey: orgId ?? "default",
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName,
				accountLabel: whoamiRes.data?.email ?? null,
				windows,
				extraUsage,
			},
			ctx.nowMs,
		);
	},
};
