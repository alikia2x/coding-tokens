import {
	QUOTA_PROVIDER_CATALOG,
	type QuotaProviderCatalogEntry,
} from "@shared/quota-providers";
import type {
	QuotaAuthSource,
	QuotaCredentialStatus,
	QuotaProviderId,
	QuotaProviderSnapshot,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	readFirstMatchingEnv,
	readManualApiKey,
} from "../credentials";
import { classificationToFetchStatus, type HttpResponseResult } from "../http";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";

export type QuotaMetaEntry = QuotaProviderCatalogEntry;
export { QUOTA_PROVIDER_CATALOG };

export function createAdapterMeta(
	id: QuotaProviderId,
): Pick<
	QuotaProviderAdapter,
	"id" | "displayName" | "tier" | "defaultEnabled" | "harnessId"
> {
	const meta = QUOTA_PROVIDER_CATALOG[id];
	return {
		id,
		displayName: meta.displayName,
		tier: meta.tier,
		defaultEnabled: meta.tier === "A",
		harnessId: meta.harnessId,
	};
}

export function missingCredentialSnapshot(
	adapter: Pick<QuotaProviderAdapter, "id" | "displayName" | "harnessId">,
	nowMs: number,
	message?: string,
): QuotaProviderSnapshot {
	return buildQuotaSnapshot(
		adapter,
		{
			credentialStatus: "missing",
			fetchStatus: "not_configured",
			authSource: "none",
			errorCode: "credentials_missing",
			errorMessage: message ?? null,
		},
		nowMs,
	);
}

export function parseErrorSnapshot(
	adapter: Pick<QuotaProviderAdapter, "id" | "displayName" | "harnessId">,
	authSource: QuotaAuthSource,
	nowMs: number,
	message: string,
): QuotaProviderSnapshot {
	return buildQuotaSnapshot(
		adapter,
		{
			credentialStatus: "parse_error",
			fetchStatus: "error",
			authSource,
			errorCode: "parse_error",
			errorMessage: message,
		},
		nowMs,
	);
}

export function httpFailureSnapshot(
	adapter: Pick<QuotaProviderAdapter, "id" | "displayName" | "harnessId">,
	authSource: QuotaAuthSource,
	res: HttpResponseResult<unknown>,
	nowMs: number,
	options?: {
		accountKey?: string;
		accountLabel?: string | null;
		planName?: string | null;
		credentialStatus?: QuotaCredentialStatus;
		errorMessage?: string;
	},
): QuotaProviderSnapshot {
	const credentialStatus: QuotaCredentialStatus =
		options?.credentialStatus ??
		(res.classification === "expired" ? "expired" : "valid");
	const fetchStatus = classificationToFetchStatus(res.classification);
	return buildQuotaSnapshot(
		adapter,
		{
			accountKey: options?.accountKey,
			credentialStatus,
			fetchStatus,
			authSource,
			accountLabel: options?.accountLabel ?? null,
			planName: options?.planName ?? null,
			errorCode: res.errorCode ?? `http_${res.status}`,
			errorMessage:
				options?.errorMessage ??
				res.errorMessage ??
				(res.classification === "expired"
					? "Authentication token was rejected"
					: "Failed to fetch quota"),
		},
		nowMs,
	);
}

export function resolveManualOrEnv(
	ctx: QuotaProbeContext,
	envKeys: string[],
): { token: string; authSource: QuotaAuthSource } | null {
	const manual = readManualApiKey(ctx);
	if (manual) {
		return { token: manual, authSource: "manual_config" };
	}
	const envCred = readFirstMatchingEnv(ctx.env, envKeys);
	if (envCred) {
		return { token: envCred.value, authSource: "env_var" };
	}
	return null;
}
