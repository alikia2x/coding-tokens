import type {
	HarnessName,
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

export interface QuotaMetaEntry {
	displayName: string;
	harnessId: HarnessName | null;
	tier: "A" | "B";
}

export const QUOTA_PROVIDER_CATALOG: Record<QuotaProviderId, QuotaMetaEntry> = {
	claude: { displayName: "Claude", harnessId: "claude", tier: "A" },
	codex: { displayName: "Codex", harnessId: "codex", tier: "A" },
	gemini: { displayName: "Gemini", harnessId: "gemini", tier: "A" },
	copilot: { displayName: "GitHub Copilot", harnessId: "copilot", tier: "A" },
	cursor: { displayName: "Cursor", harnessId: "cursor", tier: "A" },
	antigravity: {
		displayName: "Antigravity",
		harnessId: "antigravity",
		tier: "A",
	},
	kiro: { displayName: "Kiro", harnessId: "kiro", tier: "A" },
	amp: { displayName: "Amp", harnessId: "amp", tier: "A" },
	kimi: { displayName: "Kimi Code", harnessId: "kimi", tier: "A" },
	zai: { displayName: "Z.AI", harnessId: null, tier: "A" },
	minimax: { displayName: "MiniMax", harnessId: null, tier: "A" },
	"opencode-go": {
		displayName: "OpenCode Go",
		harnessId: "opencode",
		tier: "A",
	},
	kilo: { displayName: "Kilo", harnessId: "kilo", tier: "A" },
	factory: { displayName: "Factory Droid", harnessId: "factory", tier: "A" },
	devin: { displayName: "Devin", harnessId: null, tier: "A" },
	windsurf: { displayName: "Windsurf", harnessId: "windsurf", tier: "A" },
	jetbrains: { displayName: "JetBrains AI", harnessId: null, tier: "A" },
	zed: { displayName: "Zed AI", harnessId: "zed", tier: "A" },
	commandcode: {
		displayName: "Command Code",
		harnessId: "commandcode",
		tier: "A",
	},
	mimo: { displayName: "Xiaomi MiMo", harnessId: null, tier: "B" },
	zenmux: { displayName: "ZenMux", harnessId: null, tier: "B" },
	"ollama-cloud": { displayName: "Ollama Cloud", harnessId: null, tier: "B" },
	volcengine: { displayName: "Volcengine", harnessId: null, tier: "B" },
	alibaba: { displayName: "Alibaba Cloud", harnessId: null, tier: "B" },
	qwencloud: { displayName: "Qwen Cloud", harnessId: null, tier: "B" },
	openrouter: { displayName: "OpenRouter", harnessId: null, tier: "B" },
	grok: { displayName: "Grok", harnessId: null, tier: "B" },
	augment: { displayName: "Augment Code", harnessId: "augment", tier: "B" },
	warp: { displayName: "Warp", harnessId: null, tier: "B" },
};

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
