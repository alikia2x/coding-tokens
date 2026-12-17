import { join } from "node:path";
import type {
	QuotaAuthSource,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	parseGhHostsYaml,
	readFirstMatchingEnv,
	readJsonFileIfExists,
	readManualApiKey,
	readTextFileIfExists,
} from "../credentials";
import { requestQuotaJson } from "../http";
import { decodeGoKeyringPassword, readKeychainPassword } from "../keychain";
import { buildQuotaWindow } from "../pace";
import { normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
} from "./helpers";

interface CopilotSnapshotItem {
	percent_remaining?: number | null;
	entitlement?: number | null;
	remaining?: number | null;
	unlimited?: boolean;
}

interface CopilotUserResponse {
	copilot_plan?: string | null;
	access_type_sku?: string | null;
	quota_reset_date?: string | null;
	quota_reset_date_utc?: string | null;
	quota_snapshots?: {
		premium_interactions?: CopilotSnapshotItem | null;
		chat?: CopilotSnapshotItem | null;
		completions?: CopilotSnapshotItem | null;
	} | null;
}

const COPILOT_USER_URL = "https://api.github.com/copilot_internal/user";

function extractGithubCopilotOAuthToken(
	data: Record<string, unknown>,
): string | null {
	for (const [hostKey, entry] of Object.entries(data)) {
		const lower = hostKey.trim().toLowerCase();
		if (lower !== "github.com" && !lower.startsWith("github.com:")) {
			continue;
		}
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			continue;
		}
		const token = (entry as { oauth_token?: unknown }).oauth_token;
		if (typeof token === "string" && token.trim()) {
			return token.trim();
		}
	}
	return null;
}

function resolveGithubCopilotConfigPaths(ctx: QuotaProbeContext): string[] {
	const paths: string[] = [];
	const xdgConfig = ctx.env.XDG_CONFIG_HOME?.trim();
	if (xdgConfig) {
		paths.push(
			join(xdgConfig, "github-copilot", "apps.json"),
			join(xdgConfig, "github-copilot", "hosts.json"),
		);
	}
	const home = ctx.platformPaths.getHomeDir();
	paths.push(
		join(home, ".config", "github-copilot", "apps.json"),
		join(home, ".config", "github-copilot", "hosts.json"),
	);
	return Array.from(new Set(paths));
}

function buildCopilotWindow(
	id: string,
	label: string,
	item: CopilotSnapshotItem | null | undefined,
	resetsAt: number | null,
	isPrimary: boolean,
	nowMs: number,
): QuotaWindow | null {
	if (!item) {
		return null;
	}
	if (item.unlimited) {
		return buildQuotaWindow({
			id,
			label,
			poolKey: id,
			poolLabel: label,
			isSubWindow: false,
			usedPercent: 0,
			remainingPercent: 100,
			windowMinutes: 43_200,
			resetsAt,
			unit: "unlimited",
			isPrimary,
			nowMs,
		});
	}
	if (
		typeof item.entitlement === "number" &&
		item.entitlement <= 0 &&
		(item.remaining === null ||
			item.remaining === undefined ||
			item.remaining <= 0)
	) {
		return null;
	}
	const usedAmount =
		typeof item.entitlement === "number" && typeof item.remaining === "number"
			? Math.max(0, item.entitlement - item.remaining)
			: null;
	return buildQuotaWindow({
		id,
		label,
		poolKey: id,
		poolLabel: label,
		isSubWindow: false,
		remainingPercent: item.percent_remaining ?? null,
		windowMinutes: 43_200,
		resetsAt,
		usedAmount,
		limitAmount: item.entitlement ?? null,
		unit: "requests",
		isPrimary,
		nowMs,
	});
}

const meta = createAdapterMeta("copilot");

export const copilotAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let token = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = token ? "manual_config" : "none";

		if (!token) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"COPILOT_API_TOKEN",
				"GH_TOKEN",
				"GITHUB_TOKEN",
			]);
			if (envCred) {
				token = envCred.value;
				authSource = "env_var";
			}
		}

		if (!token) {
			for (const configPath of resolveGithubCopilotConfigPaths(ctx)) {
				const fileRes =
					await readJsonFileIfExists<Record<string, unknown>>(configPath);
				if (fileRes.ok) {
					const found = extractGithubCopilotOAuthToken(fileRes.data);
					if (found) {
						token = found;
						authSource = "credential_file";
						break;
					}
				}
			}
		}

		if (!token) {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("copilot") ?? [];
			for (const hostsPath of paths) {
				const text = await readTextFileIfExists(hostsPath);
				if (text) {
					const parsed = parseGhHostsYaml(text, "github.com");
					if (parsed) {
						token = parsed;
						authSource = "credential_file";
						break;
					}
				}
			}
		}

		if (!token) {
			const kc = await readKeychainPassword(ctx, { service: "gh:github.com" });
			if (kc) {
				token = decodeGoKeyringPassword(kc.trim()).trim();
				authSource = "keychain";
			}
		}

		if (!token) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const res = await requestQuotaJson<CopilotUserResponse>(
			ctx.fetchFn,
			COPILOT_USER_URL,
			{
				headers: {
					Accept: "application/json",
					Authorization: `token ${token}`,
					"X-Github-Api-Version": "2025-04-01",
					"Editor-Version": "vscode/1.96.2",
					"Editor-Plugin-Version": "copilot-chat/0.26.7",
					"User-Agent": "GitHubCopilotChat/0.26.7",
				},
				nowMs: ctx.nowMs,
			},
		);

		if (!res.ok || !res.data) {
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs);
		}

		if (res.data.access_type_sku === "subscription_ended") {
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: "expired",
					fetchStatus: "error",
					authSource,
					planName: res.data.copilot_plan ?? null,
					errorCode: "subscription_ended",
					errorMessage: "GitHub Copilot subscription has ended",
				},
				ctx.nowMs,
			);
		}

		const resetsAt = normalizeResetTime(
			res.data.quota_reset_date_utc ?? res.data.quota_reset_date,
			ctx.nowMs,
		);
		const windows: QuotaWindow[] = [];
		const premium = buildCopilotWindow(
			"premium",
			"Premium",
			res.data.quota_snapshots?.premium_interactions,
			resetsAt,
			true,
			ctx.nowMs,
		);
		if (premium) {
			windows.push(premium);
		}
		const chat = buildCopilotWindow(
			"chat",
			"Chat",
			res.data.quota_snapshots?.chat,
			resetsAt,
			windows.length === 0,
			ctx.nowMs,
		);
		if (chat) {
			windows.push(chat);
		}

		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName: res.data.copilot_plan ?? null,
				windows,
			},
			ctx.nowMs,
		);
	},
};
