import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import type {
	QuotaAuthSource,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	decodeJwtClaims,
	readJsonFileIfExists,
	readManualApiKey,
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
	parseErrorSnapshot,
} from "./helpers";

interface GeminiOAuthCreds {
	access_token?: string;
	refresh_token?: string;
	expiry_date?: number | string;
	id_token?: string;
	[key: string]: unknown;
}

interface GeminiTokenRefreshResponse {
	access_token?: string;
	expires_in?: number;
	id_token?: string;
	error?: string;
	error_description?: string;
}

interface GeminiOAuthClient {
	clientId: string;
	clientSecret: string;
}

interface GeminiLoadCodeAssistResponse {
	currentTier?: { id?: string; name?: string } | null;
	paidTier?: { id?: string; name?: string } | null;
	ineligibleTiers?: Array<{
		reasonCode?: string;
		reasonMessage?: string;
	}> | null;
	cloudaicompanionProject?: string | { id?: string; projectId?: string } | null;
}

interface GeminiQuotaBucket {
	modelId?: string;
	remainingFraction?: number;
	resetTime?: string | number;
}

interface GeminiRetrieveUserQuotaResponse {
	buckets?: GeminiQuotaBucket[];
}

const LOAD_CODE_ASSIST_URL =
	"https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
const RETRIEVE_QUOTA_URL =
	"https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota";
const OAUTH_TOKEN_REFRESH_URL = "https://oauth2.googleapis.com/token";

const DISCONTINUED_REASON_CODES = new Set([
	"UNSUPPORTED_CLIENT",
	"SUBSCRIPTION_REQUIRED",
	"INELIGIBLE",
]);

function parseOAuthClientFromJs(content: string): GeminiOAuthClient | null {
	const idMatch =
		/(?:const|let|var)?\s*OAUTH_CLIENT_ID\s*=\s*['"]([\w.-]+)['"]\s*;?/.exec(
			content,
		);
	const secretMatch =
		/(?:const|let|var)?\s*OAUTH_CLIENT_SECRET\s*=\s*['"]([\w-]+)['"]\s*;?/.exec(
			content,
		);
	if (idMatch?.[1] && secretMatch?.[1]) {
		return { clientId: idMatch[1], clientSecret: secretMatch[1] };
	}
	return null;
}

function readOAuthClientFromFile(filePath: string): GeminiOAuthClient | null {
	if (!filePath || !existsSync(filePath)) {
		return null;
	}
	try {
		return parseOAuthClientFromJs(readFileSync(filePath, "utf8"));
	} catch {
		return null;
	}
}

function extractRelativeJsImports(content: string): string[] {
	const found = new Set<string>();
	const patterns = [
		/(?:import|export)\s+(?:[^;]*?\s+from\s+)?["'](\.\/[^"']+\.js)["']/g,
		/import\(\s*["'](\.\/[^"']+\.js)["']\s*\)/g,
	];
	for (const pattern of patterns) {
		for (const match of content.matchAll(pattern)) {
			if (match[1]) {
				found.add(match[1]);
			}
		}
	}
	return Array.from(found);
}

function extractOAuthClientFromBundle(
	packageRoot: string,
): GeminiOAuthClient | null {
	const bundleRoot = join(packageRoot, "bundle");
	const entryPath = join(bundleRoot, "gemini.js");
	if (!existsSync(entryPath)) {
		return null;
	}
	const pending = [entryPath];
	const visited = new Set<string>();

	while (pending.length > 0) {
		const current = pending.shift();
		if (!current || visited.has(current)) {
			continue;
		}
		visited.add(current);
		let content: string;
		try {
			content = readFileSync(current, "utf8");
		} catch {
			continue;
		}
		const creds = parseOAuthClientFromJs(content);
		if (creds) {
			return creds;
		}
		for (const rel of extractRelativeJsImports(content)) {
			const nextPath = resolve(dirname(current), rel);
			if (nextPath.startsWith(bundleRoot) && !visited.has(nextPath)) {
				pending.push(nextPath);
			}
		}
	}

	try {
		for (const file of readdirSync(bundleRoot)) {
			if (!file.endsWith(".js")) {
				continue;
			}
			const candidate = join(bundleRoot, file);
			if (visited.has(candidate)) {
				continue;
			}
			const creds = readOAuthClientFromFile(candidate);
			if (creds) {
				return creds;
			}
		}
	} catch {
		// Ignore directory read failure
	}

	return null;
}

function findGeminiPackageRoot(startPath: string): string | null {
	let current = dirname(startPath);
	for (let depth = 0; depth < 8; depth++) {
		const pkgCandidates = [
			join(current, "package.json"),
			join(
				current,
				"libexec",
				"lib",
				"node_modules",
				"@google",
				"gemini-cli",
				"package.json",
			),
			join(
				current,
				"lib",
				"node_modules",
				"@google",
				"gemini-cli",
				"package.json",
			),
		];
		for (const pkgPath of pkgCandidates) {
			if (!existsSync(pkgPath)) {
				continue;
			}
			try {
				const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
					name?: string;
				};
				if (pkg.name === "@google/gemini-cli") {
					return dirname(pkgPath);
				}
			} catch {
				// Ignore invalid package.json
			}
		}
		const parent = dirname(current);
		if (parent === current) {
			break;
		}
		current = parent;
	}
	return null;
}

function extractOAuthClientFromBinaryPath(
	binaryPath: string,
): GeminiOAuthClient | null {
	let realPath = binaryPath;
	try {
		realPath = realpathSync(binaryPath);
	} catch {
		// Keep original path
	}

	const oauthFile = join("dist", "src", "code_assist", "oauth2.js");
	const packageRoot = findGeminiPackageRoot(realPath);
	if (packageRoot) {
		for (const candidate of [
			join(packageRoot, oauthFile),
			join(
				packageRoot,
				"node_modules",
				"@google",
				"gemini-cli-core",
				oauthFile,
			),
		]) {
			const creds = readOAuthClientFromFile(candidate);
			if (creds) {
				return creds;
			}
		}
		const fromBundle = extractOAuthClientFromBundle(packageRoot);
		if (fromBundle) {
			return fromBundle;
		}
	}

	const binDir = dirname(realPath);
	const baseDir = dirname(binDir);
	const oauthSubpath = join(
		"node_modules",
		"@google",
		"gemini-cli",
		"node_modules",
		"@google",
		"gemini-cli-core",
		oauthFile,
	);
	for (const candidate of [
		join(baseDir, "libexec", "lib", oauthSubpath),
		join(baseDir, "lib", oauthSubpath),
		join(
			baseDir,
			"share",
			"gemini-cli",
			"node_modules",
			"@google",
			"gemini-cli-core",
			oauthFile,
		),
		join(baseDir, "..", "gemini-cli-core", oauthFile),
		join(baseDir, "node_modules", "@google", "gemini-cli-core", oauthFile),
	]) {
		const creds = readOAuthClientFromFile(candidate);
		if (creds) {
			return creds;
		}
	}

	return null;
}

async function resolveGeminiOAuthClient(
	ctx: QuotaProbeContext,
): Promise<GeminiOAuthClient | null> {
	const envClientId = ctx.env.GEMINI_OAUTH_CLIENT_ID?.trim();
	const envClientSecret = ctx.env.GEMINI_OAUTH_CLIENT_SECRET?.trim();
	if (envClientId && envClientSecret) {
		return { clientId: envClientId, clientSecret: envClientSecret };
	}

	const envOAuth2Js = ctx.env.GEMINI_OAUTH2_JS_PATH?.trim();
	if (envOAuth2Js) {
		const fromEnvFile = readOAuthClientFromFile(envOAuth2Js);
		if (fromEnvFile) {
			return fromEnvFile;
		}
	}

	const binaryCandidates: string[] = [];
	const seen = new Set<string>();
	const addCandidate = (p: string | undefined) => {
		const trimmed = p?.trim();
		if (trimmed && !seen.has(trimmed)) {
			seen.add(trimmed);
			binaryCandidates.push(trimmed);
		}
	};

	const pathEnv = ctx.env.PATH ?? "";
	for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
		const candidate = join(dir, "gemini");
		if (existsSync(candidate)) {
			addCandidate(candidate);
		}
	}

	const home = ctx.platformPaths.getHomeDir();
	for (const fallback of [
		join(home, ".local", "bin", "gemini"),
		join(home, ".bun", "bin", "gemini"),
		join(home, ".npm-global", "bin", "gemini"),
		"/opt/homebrew/bin/gemini",
		"/usr/local/bin/gemini",
	]) {
		if (existsSync(fallback)) {
			addCandidate(fallback);
		}
	}

	if (binaryCandidates.length === 0) {
		const whichRes = await ctx.execFn("which", ["gemini"], { timeoutMs: 2000 });
		if (whichRes.exitCode === 0 && whichRes.stdout.trim()) {
			addCandidate(whichRes.stdout.trim().split(/\r?\n/)[0]);
		}
	}

	for (const binPath of binaryCandidates) {
		const creds = extractOAuthClientFromBinaryPath(binPath);
		if (creds) {
			return creds;
		}
	}

	return null;
}

function persistRefreshedOAuthCreds(
	oauthPath: string,
	existing: GeminiOAuthCreds,
	refreshed: GeminiTokenRefreshResponse,
	nowMs: number,
): void {
	try {
		const updated: GeminiOAuthCreds = {
			...existing,
			access_token: refreshed.access_token ?? existing.access_token,
		};
		if (
			typeof refreshed.expires_in === "number" &&
			Number.isFinite(refreshed.expires_in) &&
			refreshed.expires_in > 0
		) {
			updated.expiry_date = Math.round(nowMs + refreshed.expires_in * 1000);
		}
		if (typeof refreshed.id_token === "string" && refreshed.id_token.trim()) {
			updated.id_token = refreshed.id_token.trim();
		}
		writeFileSync(oauthPath, `${JSON.stringify(updated, null, 2)}\n`, {
			encoding: "utf8",
			mode: 0o600,
		});
	} catch {
		// Best-effort persistence: do not fail live quota fetch if file is read-only
	}
}

function bucketGroup(modelId: string): "pro" | "flash" | "lite" {
	const lower = modelId.toLowerCase();
	if (lower.includes("lite")) {
		return "lite";
	}
	if (lower.includes("pro")) {
		return "pro";
	}
	return "flash";
}

function buildGeminiWindows(
	buckets: GeminiQuotaBucket[],
	nowMs: number,
): QuotaWindow[] {
	const groups = new Map<
		"pro" | "flash" | "lite",
		{ minRemaining: number; resetsAt: number | null }
	>();

	for (const bucket of buckets) {
		if (!bucket.modelId || typeof bucket.remainingFraction !== "number") {
			continue;
		}
		const group = bucketGroup(bucket.modelId);
		const rem = Math.max(0, Math.min(1, bucket.remainingFraction));
		const resetMs = normalizeResetTime(bucket.resetTime, nowMs);
		const existing = groups.get(group);
		if (!existing) {
			groups.set(group, { minRemaining: rem, resetsAt: resetMs });
		} else {
			if (rem < existing.minRemaining) {
				existing.minRemaining = rem;
			}
			if (
				resetMs !== null &&
				(existing.resetsAt === null || resetMs < existing.resetsAt)
			) {
				existing.resetsAt = resetMs;
			}
		}
	}

	const defs: Array<{
		key: "pro" | "flash" | "lite";
		id: string;
		label: string;
		poolKey: string;
		poolLabel: string;
	}> = [
		{
			key: "pro",
			id: "gemini_pro",
			label: "Gemini Pro",
			poolKey: "pro",
			poolLabel: "Gemini Pro",
		},
		{
			key: "flash",
			id: "gemini_flash",
			label: "Gemini Flash",
			poolKey: "flash",
			poolLabel: "Gemini Flash",
		},
		{
			key: "lite",
			id: "gemini_flash_lite",
			label: "Gemini Flash Lite",
			poolKey: "flash_lite",
			poolLabel: "Gemini Flash Lite",
		},
	];

	const windows: QuotaWindow[] = [];
	for (const def of defs) {
		const entry = groups.get(def.key);
		if (!entry) {
			continue;
		}
		const remainingPercent = entry.minRemaining * 100;
		windows.push(
			buildQuotaWindow({
				id: def.id,
				label: def.label,
				poolKey: def.poolKey,
				poolLabel: def.poolLabel,
				isSubWindow: false,
				remainingPercent,
				windowMinutes: 1440,
				resetsAt: entry.resetsAt,
				isPrimary: windows.length === 0,
				nowMs,
			}),
		);
	}
	return windows;
}

const meta = createAdapterMeta("gemini");

export const geminiAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let accessToken = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = accessToken ? "manual_config" : "none";
		let creds: GeminiOAuthCreds | null = null;
		let oauthFilePath: string | null = null;
		let accountLabel: string | null = null;

		if (!accessToken) {
			const kcRaw = await readKeychainPassword(ctx, {
				service: "gemini-cli-oauth",
				account: "main-account",
			});
			if (kcRaw) {
				try {
					creds = JSON.parse(kcRaw) as GeminiOAuthCreds;
					if (creds.access_token) {
						accessToken = creds.access_token.trim();
						authSource = "keychain";
					}
				} catch {
					return parseErrorSnapshot(
						meta,
						"keychain",
						ctx.nowMs,
						"Failed to parse Gemini keychain credentials",
					);
				}
			}
		}

		if (!accessToken) {
			const paths = ctx.platformPaths.resolveQuotaPaths?.("gemini") ?? [];
			const oauthPath = paths.find((p) => p.endsWith("oauth_creds.json"));
			if (oauthPath) {
				const fileRes = await readJsonFileIfExists<GeminiOAuthCreds>(oauthPath);
				if (fileRes.ok && fileRes.data.access_token) {
					creds = fileRes.data;
					oauthFilePath = oauthPath;
					accessToken = fileRes.data.access_token.trim();
					authSource = "credential_file";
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

		if (!accessToken) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		if (creds?.id_token) {
			const claims = decodeJwtClaims(creds.id_token);
			if (typeof claims?.email === "string") {
				accountLabel = claims.email;
			}
		}

		const expiresAt = normalizeResetTime(creds?.expiry_date, ctx.nowMs);
		if (expiresAt !== null && expiresAt <= ctx.nowMs) {
			if (creds?.refresh_token) {
				let refreshed = false;
				if (!ctx.skipLiveProbes) {
					const oauthClient = await resolveGeminiOAuthClient(ctx);
					if (oauthClient) {
						const body = new URLSearchParams({
							client_id: oauthClient.clientId,
							client_secret: oauthClient.clientSecret,
							refresh_token: creds.refresh_token,
							grant_type: "refresh_token",
						}).toString();
						const refreshRes =
							await requestQuotaJson<GeminiTokenRefreshResponse>(
								ctx.fetchFn,
								OAUTH_TOKEN_REFRESH_URL,
								{
									method: "POST",
									headers: {
										"Content-Type": "application/x-www-form-urlencoded",
									},
									body,
									nowMs: ctx.nowMs,
								},
							);

						if (refreshRes.ok && refreshRes.data?.access_token?.trim()) {
							accessToken = refreshRes.data.access_token.trim();
							if (refreshRes.data.id_token) {
								const claims = decodeJwtClaims(refreshRes.data.id_token);
								if (typeof claims?.email === "string") {
									accountLabel = claims.email;
								}
							}
							if (authSource === "credential_file" && oauthFilePath) {
								persistRefreshedOAuthCreds(
									oauthFilePath,
									creds,
									refreshRes.data,
									ctx.nowMs,
								);
							}
							refreshed = true;
						} else if (
							refreshRes.data?.error === "invalid_grant" ||
							refreshRes.text.includes("invalid_grant")
						) {
							return buildQuotaSnapshot(
								meta,
								{
									credentialStatus: "expired",
									fetchStatus: "error",
									authSource,
									accountLabel,
									errorCode: "invalid_grant",
									errorMessage:
										"Gemini OAuth refresh token has expired or been revoked",
								},
								ctx.nowMs,
							);
						}
					}
				}
				if (!refreshed) {
					return buildQuotaSnapshot(
						meta,
						{
							credentialStatus: "refresh_pending",
							fetchStatus: "unavailable",
							authSource,
							accountLabel,
							errorCode: "refresh_pending",
							errorMessage:
								"Gemini OAuth access token expired and waits for Gemini CLI refresh",
						},
						ctx.nowMs,
					);
				}
			} else {
				return buildQuotaSnapshot(
					meta,
					{
						credentialStatus: "expired",
						fetchStatus: "error",
						authSource,
						accountLabel,
						errorCode: "token_expired",
						errorMessage: "Gemini OAuth token has expired",
					},
					ctx.nowMs,
				);
			}
		}

		const authHeaders = {
			Authorization: `Bearer ${accessToken}`,
			"Content-Type": "application/json",
		};

		const loadRes = await requestQuotaJson<GeminiLoadCodeAssistResponse>(
			ctx.fetchFn,
			LOAD_CODE_ASSIST_URL,
			{
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({
					metadata: { ideType: "GEMINI_CLI", pluginType: "GEMINI" },
				}),
				nowMs: ctx.nowMs,
			},
		);

		let projectId: string | null = null;
		let planName: string | null = null;

		if (loadRes.ok && loadRes.data) {
			const hasActiveTier = Boolean(
				loadRes.data.currentTier || loadRes.data.paidTier,
			);
			const isDiscontinued =
				!hasActiveTier &&
				Array.isArray(loadRes.data.ineligibleTiers) &&
				loadRes.data.ineligibleTiers.some(
					(t) => t.reasonCode && DISCONTINUED_REASON_CODES.has(t.reasonCode),
				);
			if (isDiscontinued) {
				return buildQuotaSnapshot(
					meta,
					{
						credentialStatus: "discontinued",
						fetchStatus: "unavailable",
						authSource,
						accountLabel,
						errorCode: "personal_discontinued",
						errorMessage:
							"Gemini Code Assist personal free tier is discontinued or ineligible",
					},
					ctx.nowMs,
				);
			}

			planName =
				loadRes.data.paidTier?.name ??
				loadRes.data.currentTier?.name ??
				loadRes.data.paidTier?.id ??
				loadRes.data.currentTier?.id ??
				null;
			const rawProj = loadRes.data.cloudaicompanionProject;
			if (typeof rawProj === "string" && rawProj.trim()) {
				projectId = rawProj.trim();
			} else if (rawProj && typeof rawProj === "object") {
				projectId = rawProj.id ?? rawProj.projectId ?? null;
			}
		} else if (!loadRes.ok && loadRes.classification === "expired") {
			if (loadRes.text.includes("SUBSCRIPTION_REQUIRED")) {
				return buildQuotaSnapshot(
					meta,
					{
						credentialStatus: "discontinued",
						fetchStatus: "unavailable",
						authSource,
						accountLabel,
						errorCode: "subscription_required",
						errorMessage:
							"Gemini Code Assist personal quota requires an active subscription",
					},
					ctx.nowMs,
				);
			}
			return httpFailureSnapshot(meta, authSource, loadRes, ctx.nowMs, {
				accountLabel,
			});
		}

		const quotaRes = await requestQuotaJson<GeminiRetrieveUserQuotaResponse>(
			ctx.fetchFn,
			RETRIEVE_QUOTA_URL,
			{
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify(projectId ? { project: projectId } : {}),
				nowMs: ctx.nowMs,
			},
		);

		if (!quotaRes.ok || !quotaRes.data) {
			if (
				quotaRes.status === 403 &&
				quotaRes.text.includes("SUBSCRIPTION_REQUIRED")
			) {
				return buildQuotaSnapshot(
					meta,
					{
						credentialStatus: "discontinued",
						fetchStatus: "unavailable",
						authSource,
						accountLabel,
						planName,
						errorCode: "subscription_required",
						errorMessage:
							"Gemini Code Assist personal quota requires an active subscription",
					},
					ctx.nowMs,
				);
			}
			return httpFailureSnapshot(meta, authSource, quotaRes, ctx.nowMs, {
				accountLabel,
				planName,
			});
		}

		const windows = buildGeminiWindows(quotaRes.data.buckets ?? [], ctx.nowMs);
		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName,
				accountLabel,
				windows,
			},
			ctx.nowMs,
		);
	},
};
