import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
	QuotaAuthSource,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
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
	parseErrorSnapshot,
} from "./helpers";

const ANTIGRAVITY_SUMMARY_ID_PREFIX = "antigravity-quota-summary-";

export interface AntigravityBucket {
	id?: string;
	bucket_id?: string;
	bucketId?: string;
	modelId?: string;
	name?: string;
	label?: string;
	display_name?: string;
	displayName?: string;
	description?: string | null;
	window?: string;
	remaining_fraction?: number | null;
	remainingFraction?: number | null;
	remaining?: {
		remaining_fraction?: number | null;
		remainingFraction?: number | null;
		case?: string | null;
		value?: number | null;
	} | null;
	reset_time?: string | number | null;
	resetTime?: string | number | null;
	disabled?: boolean;
}

export interface AntigravityGroup {
	id?: string;
	name?: string;
	label?: string;
	display_name?: string;
	displayName?: string;
	description?: string | null;
	buckets?: AntigravityBucket[];
}

export interface AntigravityQuotaSummaryData {
	plan_name?: string | null;
	account_email?: string | null;
	description?: string | null;
	groups?: AntigravityGroup[];
	buckets?: AntigravityBucket[];
}

interface AntigravityCliResponse {
	status?: string;
	command?: {
		name?: string;
		data?: AntigravityQuotaSummaryData;
	};
}

export interface AntigravityRpcResponse {
	userStatus?: {
		email?: string | null;
		userTier?: {
			id?: string | null;
			name?: string | null;
			description?: string | null;
		} | null;
		planStatus?: {
			planInfo?: {
				planName?: string | null;
				planDisplayName?: string | null;
				displayName?: string | null;
				productName?: string | null;
				planShortName?: string | null;
				teamsTier?: string | null;
			} | null;
		} | null;
		cascadeModelConfigData?: {
			clientModelConfigs?: Array<{
				label?: string;
				modelOrAlias?: { model?: string };
				quotaInfo?: {
					remainingFraction?: number | null;
					resetTime?: string | null;
				};
			}>;
		} | null;
	} | null;
}

interface GoogleAvailableModelsResponse {
	models?: Record<
		string,
		{
			displayName?: string;
			quotaInfo?: {
				remainingFraction?: number | null;
				resetTime?: string | null;
			};
		}
	>;
}

interface NormalizedAntigravityBucket {
	id: string;
	label: string;
	poolKey: string;
	poolLabel: string;
	isSubWindow: boolean;
	remainingFraction: number;
	windowMinutes: number | null;
	resetsAt: number | null;
	resetDescription?: string | null;
	windowRank: number;
}

function resolveAntigravityPool(
	id: string,
	label: string,
	groupLabel?: string | null,
): { poolKey: string; poolLabel: string; isSubWindow: boolean } {
	const combined = `${id} ${label} ${groupLabel ?? ""}`.toLowerCase();
	if (combined.includes("gemini")) {
		return { poolKey: "gemini", poolLabel: "Gemini", isSubWindow: false };
	}
	if (
		combined.includes("3p") ||
		combined.includes("claude") ||
		combined.includes("gpt") ||
		combined.includes("sonnet") ||
		combined.includes("opus") ||
		combined.includes("haiku")
	) {
		return { poolKey: "3p", poolLabel: "Claude/GPT", isSubWindow: false };
	}
	if (groupLabel?.trim()) {
		const slug = groupLabel
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "_");
		return {
			poolKey: slug || "default",
			poolLabel: groupLabel.trim(),
			isSubWindow: false,
		};
	}
	return { poolKey: "default", poolLabel: "Default", isSubWindow: false };
}

const meta = createAdapterMeta("antigravity");

function nonEmpty(raw: string | null | undefined): string | null {
	const trimmed = raw?.trim();
	return trimmed ? trimmed : null;
}

export function normalizeAntigravityPlanName(
	raw: string | null | undefined,
): string | null {
	const trimmed = nonEmpty(raw);
	if (!trimmed) {
		return null;
	}
	const lower = trimmed.toLowerCase();
	if (lower === "ultra" || lower === "google ai ultra") {
		return "Google AI Ultra";
	}
	return trimmed;
}

function extractCsrfAndPid(
	psOutput: string,
): { pid: string; csrf: string } | null {
	for (const line of psOutput.split(/\r?\n/)) {
		if (!line.includes("language_server")) {
			continue;
		}
		if (!line.includes("antigravity") && !line.includes("csrf_token")) {
			continue;
		}
		const pidMatch = /^\s*(\d+)\s+/.exec(line);
		const csrfMatch = /--csrf_token(?:=|\s+)([^\s]+)/.exec(line);
		if (pidMatch?.[1] && csrfMatch?.[1]) {
			return { pid: pidMatch[1], csrf: csrfMatch[1] };
		}
	}
	return null;
}

function extractListenPort(lsofOutput: string): number | null {
	for (const line of lsofOutput.split(/\r?\n/)) {
		const match = /:(\d+)\s+\(LISTEN\)/.exec(line);
		if (match?.[1]) {
			const port = Number.parseInt(match[1], 10);
			if (port > 0 && port < 65536) {
				return port;
			}
		}
	}
	return null;
}

function normalizeGroupName(raw: string | undefined): string | null {
	const trimmed = raw?.trim();
	if (!trimmed) {
		return null;
	}
	const lower = trimmed.toLowerCase();
	if (lower.includes("gemini") && !/\d/.test(trimmed)) {
		return "Gemini";
	}
	if (lower.includes("claude") || lower.includes("gpt")) {
		return "Claude/GPT";
	}
	return trimmed;
}

function groupSortRank(name: string | null): number {
	if (!name) return 2;
	const lower = name.toLowerCase();
	if (lower === "gemini" || (lower.includes("gemini") && !/\d/.test(name))) {
		return 0;
	}
	if (lower.includes("claude") || lower.includes("gpt")) {
		return 1;
	}
	return 2;
}

function classifyBucketWindow(
	bucket: AntigravityBucket,
	rawId: string,
	bucketLabel: string,
): {
	windowMinutes: number | null;
	windowTag: "5-hour" | "weekly" | null;
	windowRank: number;
} {
	const explicit = bucket.window?.trim();
	const sources = explicit ? [explicit] : [rawId, bucketLabel];
	for (const source of sources) {
		const normalized = source.trim().toLowerCase().replace(/_/g, "-");
		if (!normalized) continue;
		if (
			normalized === "5h" ||
			normalized === "session" ||
			normalized === "5-hour" ||
			normalized === "five-hour" ||
			normalized === "five hour" ||
			normalized.endsWith("-5h") ||
			normalized.endsWith("-session") ||
			normalized.endsWith("-5-hour") ||
			normalized.endsWith("-five-hour") ||
			normalized.includes("5-hour") ||
			normalized.includes("five-hour") ||
			normalized.includes("five hour")
		) {
			return { windowMinutes: 300, windowTag: "5-hour", windowRank: 0 };
		}
		if (
			normalized === "weekly" ||
			normalized === "7d" ||
			normalized === "week" ||
			normalized.endsWith("-weekly") ||
			normalized.includes("weekly")
		) {
			return { windowMinutes: 10_080, windowTag: "weekly", windowRank: 1 };
		}
	}
	return { windowMinutes: null, windowTag: null, windowRank: 2 };
}

function extractBucketRemaining(bucket: AntigravityBucket): number | null {
	const oneofValue =
		bucket.remaining?.case === undefined ||
		bucket.remaining.case === null ||
		bucket.remaining.case === "remainingFraction"
			? bucket.remaining?.value
			: null;
	const candidates = [
		bucket.remaining_fraction,
		bucket.remainingFraction,
		bucket.remaining?.remaining_fraction,
		bucket.remaining?.remainingFraction,
		oneofValue,
	];
	for (const c of candidates) {
		if (typeof c === "number" && Number.isFinite(c)) {
			return c;
		}
	}
	return null;
}

function extractAntigravityResetDescription(
	raw: string | null | undefined,
): string | null {
	const trimmed = nonEmpty(raw);
	if (!trimmed) {
		return null;
	}
	const marker = "fully refresh in ";
	const idx = trimmed.toLowerCase().indexOf(marker);
	if (idx >= 0) {
		const suffix = trimmed
			.slice(idx + marker.length)
			.trim()
			.replace(/\.+$/, "")
			.trim();
		if (suffix) {
			return `Resets in ${suffix}`;
		}
	}
	return trimmed;
}

function normalizeSummaryBucketId(rawId: string): string {
	const trimmed = rawId.trim().toLowerCase();
	if (trimmed.startsWith(ANTIGRAVITY_SUMMARY_ID_PREFIX)) {
		const rest = trimmed
			.slice(ANTIGRAVITY_SUMMARY_ID_PREFIX.length)
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "");
		return `${ANTIGRAVITY_SUMMARY_ID_PREFIX}${rest || "bucket"}`;
	}
	const slug = trimmed.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	return `${ANTIGRAVITY_SUMMARY_ID_PREFIX}${slug || "bucket"}`;
}

function buildWindowsFromBuckets(
	buckets: Array<{
		id: string;
		label: string;
		poolKey?: string;
		poolLabel?: string;
		isSubWindow?: boolean;
		remainingFraction: number;
		windowMinutes?: number | null;
		resetsAt: number | null;
		resetDescription?: string | null;
	}>,
	nowMs: number,
): QuotaWindow[] {
	let primaryIndex = 0;
	let lowest = Infinity;
	for (const [index, bucket] of buckets.entries()) {
		if (bucket.remainingFraction < lowest) {
			lowest = bucket.remainingFraction;
			primaryIndex = index;
		}
	}
	return buckets.map((bucket, idx) => {
		const pool =
			bucket.poolKey !== undefined
				? {
						poolKey: bucket.poolKey,
						poolLabel: bucket.poolLabel ?? bucket.poolKey,
						isSubWindow: bucket.isSubWindow ?? false,
					}
				: resolveAntigravityPool(bucket.id, bucket.label);
		return buildQuotaWindow({
			id: bucket.id,
			label: bucket.label,
			poolKey: pool.poolKey,
			poolLabel: pool.poolLabel,
			isSubWindow: pool.isSubWindow,
			remainingPercent:
				Math.max(0, Math.min(1, bucket.remainingFraction)) * 100,
			windowMinutes: bucket.windowMinutes ?? null,
			resetsAt: bucket.resetsAt,
			...(bucket.resetsAt === null && bucket.resetDescription !== undefined
				? { resetDescription: bucket.resetDescription }
				: {}),
			isPrimary: idx === primaryIndex,
			nowMs,
		});
	});
}

export function resolveAgyBinaryCandidates(ctx: QuotaProbeContext): string[] {
	const candidates: string[] = [];
	const seen = new Set<string>();
	const add = (candidate: string | undefined) => {
		const trimmed = candidate?.trim();
		if (trimmed && !seen.has(trimmed)) {
			seen.add(trimmed);
			candidates.push(trimmed);
		}
	};

	add(ctx.env.ANTIGRAVITY_CLI_PATH);
	add("agy");

	const home = ctx.platformPaths.getHomeDir();
	for (const path of [
		join(home, ".local", "bin", "agy"),
		join(home, ".gemini", "bin", "agy"),
		"/opt/homebrew/bin/agy",
		"/usr/local/bin/agy",
		"/Applications/Gemini.app/Contents/Helpers/agy",
		join(home, "Applications", "Gemini.app", "Contents", "Helpers", "agy"),
	]) {
		if (existsSync(path)) {
			add(path);
		}
	}

	return candidates;
}

export function parseQuotaSummaryReport(
	data: AntigravityQuotaSummaryData,
	nowMs: number,
): QuotaWindow[] {
	const items: NormalizedAntigravityBucket[] = [];
	const seen = new Set<string>();

	const groups = Array.isArray(data.groups) ? [...data.groups] : [];
	const indexedGroups = groups.map((group, idx) => ({
		group,
		idx,
		normalizedName: normalizeGroupName(
			group.display_name ?? group.displayName ?? group.name ?? group.label,
		),
	}));
	indexedGroups.sort((a, b) => {
		const rankDiff =
			groupSortRank(a.normalizedName) - groupSortRank(b.normalizedName);
		return rankDiff !== 0 ? rankDiff : a.idx - b.idx;
	});

	const collectBuckets = (
		rawBuckets: AntigravityBucket[],
		groupLabel: string | null,
	) => {
		const groupItems: NormalizedAntigravityBucket[] = [];
		for (const b of rawBuckets) {
			if (b.disabled === true) {
				continue;
			}
			const rem = extractBucketRemaining(b);
			const rawId =
				b.bucketId ??
				b.bucket_id ??
				b.id ??
				b.modelId ??
				b.display_name ??
				b.displayName ??
				b.label ??
				b.name;
			if (rem === null || !rawId) {
				continue;
			}
			const id = normalizeSummaryBucketId(rawId);
			if (seen.has(id)) {
				continue;
			}
			seen.add(id);

			const bucketLabel = (
				b.display_name ??
				b.displayName ??
				b.label ??
				b.name ??
				rawId
			).trim();
			const { windowMinutes, windowTag, windowRank } = classifyBucketWindow(
				b,
				rawId,
				bucketLabel,
			);
			let label: string;
			if (groupLabel && windowTag) {
				label = `${groupLabel} ${windowTag}`;
			} else if (groupLabel) {
				label =
					bucketLabel && bucketLabel !== groupLabel
						? `${groupLabel} ${bucketLabel}`
						: groupLabel;
			} else {
				label = bucketLabel || rawId;
			}

			const resetsAt = normalizeResetTime(b.reset_time ?? b.resetTime, nowMs);
			const resetDescription =
				resetsAt === null
					? extractAntigravityResetDescription(b.description)
					: undefined;

			const pool = resolveAntigravityPool(id, label, groupLabel);
			groupItems.push({
				id,
				label,
				poolKey: pool.poolKey,
				poolLabel: pool.poolLabel,
				isSubWindow: pool.isSubWindow,
				remainingFraction: rem,
				windowMinutes,
				resetsAt,
				resetDescription,
				windowRank,
			});
		}
		groupItems.sort((a, b) => a.windowRank - b.windowRank);
		items.push(...groupItems);
	};

	for (const { group, normalizedName } of indexedGroups) {
		collectBuckets(group.buckets ?? [], normalizedName);
	}
	if (Array.isArray(data.buckets) && data.buckets.length > 0) {
		collectBuckets(data.buckets, null);
	}

	return buildWindowsFromBuckets(items, nowMs);
}

export function parseUserStatusResponse(
	payload: AntigravityRpcResponse,
	nowMs: number,
): {
	planName: string | null;
	accountLabel: string | null;
	windows: QuotaWindow[];
} | null {
	const userStatus = payload.userStatus;
	if (!userStatus) {
		return null;
	}
	const planInfo = userStatus.planStatus?.planInfo;
	const rawPlan =
		nonEmpty(userStatus.userTier?.name) ??
		nonEmpty(userStatus.userTier?.description) ??
		nonEmpty(planInfo?.planDisplayName) ??
		nonEmpty(planInfo?.displayName) ??
		nonEmpty(planInfo?.productName) ??
		nonEmpty(planInfo?.planName) ??
		nonEmpty(planInfo?.planShortName);
	const planName = normalizeAntigravityPlanName(rawPlan);

	const configs = userStatus.cascadeModelConfigData?.clientModelConfigs ?? [];
	const seen = new Set<string>();
	const items: Array<{
		id: string;
		label: string;
		remainingFraction: number;
		windowMinutes: number | null;
		resetsAt: number | null;
	}> = [];
	for (const cfg of configs) {
		const rem = cfg.quotaInfo?.remainingFraction;
		const rawId = cfg.modelOrAlias?.model ?? cfg.label;
		if (typeof rem !== "number" || !rawId) {
			continue;
		}
		const id = rawId.toLowerCase().replace(/[^a-z0-9]+/g, "_");
		if (seen.has(id)) {
			continue;
		}
		seen.add(id);
		items.push({
			id,
			label: cfg.label ?? rawId,
			remainingFraction: rem,
			windowMinutes: null,
			resetsAt: normalizeResetTime(cfg.quotaInfo?.resetTime, nowMs),
		});
	}

	return {
		planName,
		accountLabel: nonEmpty(userStatus.email),
		windows: buildWindowsFromBuckets(items, nowMs),
	};
}

export const antigravityAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let accessToken = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = accessToken ? "manual_config" : "none";

		if (!accessToken) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"ANTIGRAVITY_ACCESS_TOKEN",
				"ANTIGRAVITY_API_KEY",
			]);
			if (envCred) {
				accessToken = envCred.value;
				authSource = "env_var";
			}
		}

		if (!accessToken) {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("antigravity") ?? [];
			for (const root of paths) {
				const oauthCandidate = `${root}/oauth_creds.json`;
				if (existsSync(oauthCandidate)) {
					const fileRes = await readJsonFileIfExists<{ access_token?: string }>(
						oauthCandidate,
					);
					const trimmedToken = fileRes.ok
						? fileRes.data.access_token?.trim()
						: undefined;
					if (trimmedToken) {
						accessToken = trimmedToken;
						authSource = "credential_file";
						break;
					} else if (!fileRes.ok && fileRes.reason === "parse_error") {
						return parseErrorSnapshot(
							meta,
							"credential_file",
							ctx.nowMs,
							fileRes.error,
						);
					}
				}
			}
		}

		if (accessToken) {
			const res = await requestQuotaJson<GoogleAvailableModelsResponse>(
				ctx.fetchFn,
				"https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${accessToken}`,
						"Content-Type": "application/json",
					},
					body: "{}",
					nowMs: ctx.nowMs,
				},
			);
			if (!res.ok || !res.data) {
				return httpFailureSnapshot(meta, authSource, res, ctx.nowMs);
			}
			const items: Array<{
				id: string;
				label: string;
				remainingFraction: number;
				windowMinutes: number | null;
				resetsAt: number | null;
			}> = [];
			const seen = new Set<string>();
			for (const [modelId, info] of Object.entries(res.data.models ?? {})) {
				const rem = info.quotaInfo?.remainingFraction;
				if (typeof rem !== "number") {
					continue;
				}
				const id = modelId.toLowerCase().replace(/[^a-z0-9]+/g, "_");
				if (seen.has(id)) {
					continue;
				}
				seen.add(id);
				items.push({
					id,
					label: info.displayName ?? modelId,
					remainingFraction: rem,
					windowMinutes: null,
					resetsAt: normalizeResetTime(info.quotaInfo?.resetTime, ctx.nowMs),
				});
			}
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: "valid",
					fetchStatus: "ok",
					authSource,
					windows: buildWindowsFromBuckets(items, ctx.nowMs),
				},
				ctx.nowMs,
			);
		}

		if (ctx.skipLiveProbes) {
			return missingCredentialSnapshot(
				meta,
				ctx.nowMs,
				"Live process and CLI probes skipped",
			);
		}

		// Strategy 1: agy CLI (`agy usage --json`)
		for (const agyBin of resolveAgyBinaryCandidates(ctx)) {
			const cliRes = await ctx.execFn(agyBin, ["usage", "--json"], {
				env: { AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
				timeoutMs: 25_000,
			});
			if (cliRes.exitCode !== 0 || !cliRes.stdout.trim()) {
				continue;
			}
			try {
				const parsed = JSON.parse(cliRes.stdout) as AntigravityCliResponse;
				const cmdNameOk =
					parsed.command?.name === undefined || parsed.command.name === "usage";
				if (parsed.status === "SUCCESS" && cmdNameOk && parsed.command?.data) {
					const data = parsed.command.data;
					const windows = parseQuotaSummaryReport(data, ctx.nowMs);
					return buildQuotaSnapshot(
						meta,
						{
							credentialStatus: "valid",
							fetchStatus: "ok",
							authSource: "cli_probe",
							planName: normalizeAntigravityPlanName(data.plan_name),
							accountLabel: nonEmpty(data.account_email),
							windows,
						},
						ctx.nowMs,
					);
				}
			} catch {
				return buildQuotaSnapshot(
					meta,
					{
						credentialStatus: "parse_error",
						fetchStatus: "error",
						authSource: "cli_probe",
						errorCode: "parse_error",
						errorMessage: "Failed to parse agy usage JSON output",
					},
					ctx.nowMs,
				);
			}
		}

		// Strategy 2: Legacy local Antigravity language server RPC fallback
		const psRes = await ctx.execFn("ps", ["-axo", "pid=,command="], {
			timeoutMs: 2500,
		});
		if (psRes.exitCode === 0) {
			const procInfo = extractCsrfAndPid(psRes.stdout);
			if (procInfo) {
				const lsofRes = await ctx.execFn(
					"lsof",
					["-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-p", procInfo.pid],
					{ timeoutMs: 2500 },
				);
				const port =
					lsofRes.exitCode === 0 ? extractListenPort(lsofRes.stdout) : null;
				if (port !== null) {
					const rpcRes = await requestQuotaJson<AntigravityRpcResponse>(
						ctx.fetchFn,
						`http://127.0.0.1:${port}/exa.language_server_pb.LanguageServerService/GetUserStatus`,
						{
							method: "POST",
							headers: {
								"Connect-Protocol-Version": "1",
								"X-Codeium-Csrf-Token": procInfo.csrf,
								"Content-Type": "application/json",
							},
							body: JSON.stringify({ metadata: { ideName: "antigravity" } }),
							timeoutMs: 3000,
							nowMs: ctx.nowMs,
						},
					);
					if (rpcRes.ok && rpcRes.data) {
						const parsedRpc = parseUserStatusResponse(rpcRes.data, ctx.nowMs);
						if (parsedRpc) {
							return buildQuotaSnapshot(
								meta,
								{
									credentialStatus: "valid",
									fetchStatus: "ok",
									authSource: "local_rpc",
									planName: parsedRpc.planName,
									accountLabel: parsedRpc.accountLabel,
									windows: parsedRpc.windows,
								},
								ctx.nowMs,
							);
						}
					}
				}
			}
		}

		return missingCredentialSnapshot(meta, ctx.nowMs);
	},
};
