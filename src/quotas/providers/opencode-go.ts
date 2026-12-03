import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
	QuotaAuthSource,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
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

interface OpenCodeAuthJson {
	"opencode-go"?: { key?: string; type?: string };
	opencode?: { key?: string; type?: string };
	key?: string;
}

interface OpenCodeGoWindowRaw {
	percent?: number | null;
	usedPercent?: number | null;
	resetsAt?: number | string | null;
	resetAt?: number | string | null;
}

interface OpenCodeGoUsageResponse {
	plan?: string | null;
	planName?: string | null;
	usage?: {
		rolling?: OpenCodeGoWindowRaw | null;
		weekly?: OpenCodeGoWindowRaw | null;
		monthly?: OpenCodeGoWindowRaw | null;
	} | null;
	rolling?: OpenCodeGoWindowRaw | null;
	weekly?: OpenCodeGoWindowRaw | null;
	monthly?: OpenCodeGoWindowRaw | null;
}

const OPENCODE_GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";

const meta = createAdapterMeta("opencode-go");

function readOpenCodeDbKey(dbPath: string): string | null {
	if (!existsSync(dbPath)) {
		return null;
	}
	const handle = openSafeReadonlyDatabase(dbPath);
	if (!handle) {
		return null;
	}
	try {
		const tables = tablesIn(handle.db);
		if (!tables.has("credential")) {
			return null;
		}
		const rows = handle.db
			.query<Record<string, unknown>, []>(
				"SELECT * FROM credential WHERE integration_id IN ('opencode-go', 'opencode') LIMIT 5",
			)
			.all();
		for (const row of rows) {
			for (const col of ["key", "api_key", "token", "value", "data"]) {
				const val = row[col];
				if (typeof val === "string" && val.trim()) {
					if (val.trim().startsWith("{")) {
						try {
							const parsed = JSON.parse(val) as {
								key?: string;
								apiKey?: string;
							};
							const candidate = parsed.key ?? parsed.apiKey;
							if (candidate) {
								return candidate.trim();
							}
						} catch {
							// Not JSON
						}
					} else {
						return val.trim();
					}
				}
			}
		}
		return null;
	} catch {
		return null;
	} finally {
		handle.close();
	}
}

export const opencodeGoAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let apiKey = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = apiKey ? "manual_config" : "none";

		if (!apiKey) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"OPENCODE_GO_API_KEY",
				"OPENCODE_API_KEY",
			]);
			if (envCred) {
				apiKey = envCred.value;
				authSource = "env_var";
			}
		}

		const paths = ctx.platformPaths.resolveQuotaPaths?.("opencode-go") ?? [];
		if (!apiKey) {
			const fileRes = await readFirstMatchingJson<OpenCodeAuthJson, string>(
				paths,
				(data) => {
					const candidate =
						data["opencode-go"]?.key ?? data.opencode?.key ?? data.key;
					return typeof candidate === "string" && candidate.trim()
						? candidate.trim()
						: null;
				},
			);
			if (fileRes.ok) {
				apiKey = fileRes.value;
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

		if (!apiKey) {
			for (const authPath of paths) {
				const dbPath = join(dirname(authPath), "opencode.db");
				const fromDb = readOpenCodeDbKey(dbPath);
				if (fromDb) {
					apiKey = fromDb;
					authSource = "local_db";
					break;
				}
			}
		}

		if (!apiKey) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const res = await requestQuotaJson<OpenCodeGoUsageResponse>(
			ctx.fetchFn,
			OPENCODE_GO_USAGE_URL,
			{
				headers: {
					Authorization: `Bearer ${apiKey}`,
				},
				nowMs: ctx.nowMs,
			},
		);

		if (!res.ok || !res.data) {
			if (res.status === 403) {
				return buildQuotaSnapshot(
					meta,
					{
						credentialStatus: "valid",
						fetchStatus: "not_configured",
						authSource,
						errorCode: "no_subscription",
						errorMessage:
							res.errorMessage ?? "No active OpenCode Go subscription",
					},
					ctx.nowMs,
				);
			}
			return httpFailureSnapshot(meta, authSource, res, ctx.nowMs);
		}

		const usage = res.data.usage ?? res.data;
		const windows: QuotaWindow[] = [];
		const pushWin = (
			id: string,
			label: string,
			windowMinutes: number,
			raw: OpenCodeGoWindowRaw | null | undefined,
		) => {
			if (!raw) {
				return;
			}
			const pct = raw.percent ?? raw.usedPercent;
			if (typeof pct !== "number") {
				return;
			}
			const resetsAt =
				pct === 0
					? null
					: normalizeResetTime(raw.resetsAt ?? raw.resetAt, ctx.nowMs);
			windows.push(
				buildQuotaWindow({
					id,
					label,
					usedPercent: pct,
					windowMinutes,
					resetsAt,
					isPrimary: windows.length === 0,
					nowMs: ctx.nowMs,
				}),
			);
		};

		pushWin("rolling", "5-hour rolling", 300, usage.rolling);
		pushWin("weekly", "Weekly", 10_080, usage.weekly);
		pushWin("monthly", "Monthly", 43_200, usage.monthly);

		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName: res.data.planName ?? res.data.plan ?? "Go",
				windows,
			},
			ctx.nowMs,
		);
	},
};
