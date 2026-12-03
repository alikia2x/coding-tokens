import type {
	QuotaAuthSource,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	readFirstExistingJsonc,
	readManualApiKey,
} from "../credentials";
import { requestQuotaJson } from "../http";
import { readInternetPasswordEntry, readKeychainEntry } from "../keychain";
import { buildQuotaWindow } from "../pace";
import { normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
} from "./helpers";

interface ZedSettingsJson {
	server_url?: string;
	credentials_url?: string;
}

interface ZedMeResponse {
	user?: {
		id?: string | number;
		github_login?: string | null;
		name?: string | null;
	};
	plan?: {
		plan?: string | null;
		plan_v3?: string | null;
		has_overdue_invoices?: boolean;
		subscription_period?: {
			started_at?: string | number | null;
			ended_at?: string | number | null;
		} | null;
		usage?: {
			edit_predictions?: {
				used?: number | null;
				limit?: "unlimited" | number | { limited?: number | null } | null;
			} | null;
		} | null;
	} | null;
}

const meta = createAdapterMeta("zed");

function resolveZedApiUrl(serverOrCredUrl: string): string {
	const clean = serverOrCredUrl.replace(/\/+$/, "");
	if (clean.includes("staging.zed.dev")) {
		return "https://cloud.staging.zed.dev/client/users/me";
	}
	return "https://cloud.zed.dev/client/users/me";
}

function parseZedManualToken(
	raw: string,
): { userId: string; token: string } | null {
	const trimmed = raw.trim();
	const spaceIdx = trimmed.indexOf(" ");
	if (spaceIdx > 0) {
		return {
			userId: trimmed.slice(0, spaceIdx).trim(),
			token: trimmed.slice(spaceIdx + 1).trim(),
		};
	}
	const colonIdx = trimmed.indexOf(":");
	if (colonIdx > 0) {
		return {
			userId: trimmed.slice(0, colonIdx).trim(),
			token: trimmed.slice(colonIdx + 1).trim(),
		};
	}
	return null;
}

export const zedAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let userId: string | null = null;
		let accessToken: string | null = null;
		let authSource: QuotaAuthSource = "none";
		let credUrl = "https://zed.dev";

		const paths = ctx.platformPaths.resolveQuotaPaths?.("zed") ?? [];
		const settingsRes = await readFirstExistingJsonc<ZedSettingsJson>(paths);
		if (settingsRes.ok) {
			const configuredUrl =
				settingsRes.data.credentials_url?.trim() ||
				settingsRes.data.server_url?.trim();
			if (configuredUrl) {
				credUrl = configuredUrl;
			}
		}

		const manual = readManualApiKey(ctx);
		if (manual) {
			const parsed = parseZedManualToken(manual);
			if (parsed) {
				userId = parsed.userId;
				accessToken = parsed.token;
				authSource = "manual_config";
			}
		}

		if (!accessToken) {
			const kcEntry =
				(await readInternetPasswordEntry(ctx, { server: credUrl })) ??
				(await readKeychainEntry(ctx, { service: credUrl }));
			if (kcEntry?.account && kcEntry.password) {
				userId = kcEntry.account;
				accessToken = kcEntry.password;
				authSource = "keychain";
			}
		}

		if (!userId || !accessToken) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const apiUrl = resolveZedApiUrl(credUrl);
		const res = await requestQuotaJson<ZedMeResponse>(ctx.fetchFn, apiUrl, {
			headers: {
				Authorization: `${userId} ${accessToken}`,
			},
			nowMs: ctx.nowMs,
		});

		if (!res.ok || !res.data) {
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs, {
				accountKey: userId,
			});
		}

		const plan = res.data.plan;
		const resetsAt = normalizeResetTime(
			plan?.subscription_period?.ended_at,
			ctx.nowMs,
		);
		const windows: QuotaWindow[] = [];
		const ep = plan?.usage?.edit_predictions;
		if (ep) {
			const rawLimit = ep.limit;
			if (rawLimit === "unlimited") {
				windows.push(
					buildQuotaWindow({
						id: "edit_predictions",
						label: "Edit predictions",
						usedPercent: 0,
						remainingPercent: 100,
						usedAmount: ep.used ?? 0,
						limitAmount: null,
						windowMinutes: 43_200,
						resetsAt,
						unit: "unlimited",
						isPrimary: true,
						nowMs: ctx.nowMs,
					}),
				);
			} else {
				const limitNum =
					typeof rawLimit === "number"
						? rawLimit
						: rawLimit && typeof rawLimit === "object"
							? (rawLimit.limited ?? null)
							: null;
				if (limitNum !== null || typeof ep.used === "number") {
					windows.push(
						buildQuotaWindow({
							id: "edit_predictions",
							label: "Edit predictions",
							usedAmount: ep.used ?? 0,
							limitAmount: limitNum,
							windowMinutes: 43_200,
							resetsAt,
							unit: "predictions",
							isPrimary: true,
							nowMs: ctx.nowMs,
						}),
					);
				}
			}
		}

		return buildQuotaSnapshot(
			meta,
			{
				accountKey: userId,
				credentialStatus: plan?.has_overdue_invoices ? "expired" : "valid",
				fetchStatus: "ok",
				authSource,
				planName: plan?.plan_v3 ?? plan?.plan ?? null,
				accountLabel:
					res.data.user?.github_login ?? res.data.user?.name ?? userId,
				windows,
				errorCode: plan?.has_overdue_invoices ? "overdue_invoices" : null,
				errorMessage: plan?.has_overdue_invoices
					? "Zed account has overdue invoices"
					: null,
			},
			ctx.nowMs,
		);
	},
};
