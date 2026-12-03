import { createHash, createHmac } from "node:crypto";
import type {
	QuotaAuthSource,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	readFirstMatchingEnv,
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

const VOLCENGINE_HOST = "open.volcengineapi.com";
const VOLCENGINE_VERSION = "2024-01-01";
const VOLCENGINE_SERVICE = "ark";
const VOLCENGINE_SIGNED_HEADERS = "host;x-date;x-content-sha256;content-type";
const VOLCENGINE_CONTENT_TYPE = "application/json";

interface VolcengineAfpWindow {
	Quota?: number | string;
	Used?: number | string;
	ResetTime?: number | string | null;
}

interface VolcengineCodingUsageItem {
	Level?: string;
	Type?: string;
	Period?: string;
	Label?: string;
	Window?: string;
	Percent?: number | string;
	UsedPercent?: number | string;
	UsagePercent?: number | string;
	ResetTime?: number | string | null;
	ResetTimestamp?: number | string | null;
}

interface VolcengineResponse {
	ResponseMetadata?: {
		Error?: {
			Code?: string;
			Message?: string;
		};
	};
	Error?: {
		Code?: string;
		Message?: string;
	};
	Result?: {
		AFPFiveHour?: VolcengineAfpWindow;
		AFPWeekly?: VolcengineAfpWindow;
		AFPMonthly?: VolcengineAfpWindow;
		QuotaUsage?: VolcengineCodingUsageItem[];
		Usages?: VolcengineCodingUsageItem[];
		Details?: VolcengineCodingUsageItem[];
	};
}

const meta = createAdapterMeta("volcengine");

function sha256Hex(data: string | Uint8Array): string {
	return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(
	key: string | Uint8Array,
	data: string | Uint8Array,
): Buffer {
	return createHmac("sha256", key).update(data).digest();
}

function parseAkSk(
	raw: string,
): { accessKeyId: string; secretAccessKey: string } | null {
	const trimmed = raw.trim();
	if (!trimmed) {
		return null;
	}
	if (trimmed.startsWith("{")) {
		try {
			const parsed = JSON.parse(trimmed) as {
				accessKeyId?: string;
				secretAccessKey?: string;
				ak?: string;
				sk?: string;
			};
			const ak = parsed.accessKeyId ?? parsed.ak;
			const sk = parsed.secretAccessKey ?? parsed.sk;
			if (ak && sk) {
				return { accessKeyId: ak.trim(), secretAccessKey: sk.trim() };
			}
		} catch {
			return null;
		}
	}
	const colonIdx = trimmed.indexOf(":");
	if (colonIdx > 0 && colonIdx < trimmed.length - 1) {
		return {
			accessKeyId: trimmed.slice(0, colonIdx).trim(),
			secretAccessKey: trimmed.slice(colonIdx + 1).trim(),
		};
	}
	return null;
}

function formatVolcTimestamp(nowMs: number): {
	xDate: string;
	dateScope: string;
} {
	const d = new Date(nowMs);
	const yyyy = d.getUTCFullYear().toString().padStart(4, "0");
	const mm = (d.getUTCMonth() + 1).toString().padStart(2, "0");
	const dd = d.getUTCDate().toString().padStart(2, "0");
	const hh = d.getUTCHours().toString().padStart(2, "0");
	const mi = d.getUTCMinutes().toString().padStart(2, "0");
	const ss = d.getUTCSeconds().toString().padStart(2, "0");
	const dateScope = `${yyyy}${mm}${dd}`;
	return { xDate: `${dateScope}T${hh}${mi}${ss}Z`, dateScope };
}

export function buildVolcengineCanonicalQuery(
	action: string,
	region: string,
): string {
	const pairs: Array<[string, string]> = [
		["Action", action],
		["Region", region],
		["Version", VOLCENGINE_VERSION],
	];
	pairs.sort((a, b) => a[0].localeCompare(b[0]));
	return pairs
		.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
		.join("&");
}

export function signVolcengineRequest(params: {
	accessKeyId: string;
	secretAccessKey: string;
	region: string;
	canonicalQuery: string;
	body?: string;
	nowMs: number;
}): {
	authorization: string;
	xDate: string;
	xContentSha256: string;
} {
	const { xDate, dateScope } = formatVolcTimestamp(params.nowMs);
	const xContentSha256 = sha256Hex(params.body ?? "");

	const canonicalHeaders =
		`host:${VOLCENGINE_HOST}\n` +
		`x-date:${xDate}\n` +
		`x-content-sha256:${xContentSha256}\n` +
		`content-type:${VOLCENGINE_CONTENT_TYPE}\n`;

	const canonicalRequest = [
		"POST",
		"/",
		params.canonicalQuery,
		canonicalHeaders,
		VOLCENGINE_SIGNED_HEADERS,
		xContentSha256,
	].join("\n");

	const credentialScope = `${dateScope}/${params.region}/${VOLCENGINE_SERVICE}/request`;
	const stringToSign = [
		"HMAC-SHA256",
		xDate,
		credentialScope,
		sha256Hex(canonicalRequest),
	].join("\n");

	const kDate = hmacSha256(params.secretAccessKey, dateScope);
	const kRegion = hmacSha256(kDate, params.region);
	const kService = hmacSha256(kRegion, VOLCENGINE_SERVICE);
	const kSigning = hmacSha256(kService, "request");
	const signature = hmacSha256(kSigning, stringToSign).toString("hex");

	return {
		authorization: `HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${VOLCENGINE_SIGNED_HEADERS}, Signature=${signature}`,
		xDate,
		xContentSha256,
	};
}

function isVolcAuthErrorCode(code: string): boolean {
	const lower = code.toLowerCase();
	return (
		lower.includes("auth") ||
		lower.includes("signature") ||
		lower.includes("accessdenied") ||
		lower.includes("denied") ||
		lower.includes("unauthorized") ||
		lower.includes("forbidden") ||
		lower.includes("credential") ||
		lower.includes("token")
	);
}

function toNum(v: number | string | undefined): number | null {
	if (typeof v === "number") {
		return Number.isFinite(v) ? v : null;
	}
	if (typeof v === "string" && v.trim()) {
		const n = Number(v.trim());
		return Number.isFinite(n) ? n : null;
	}
	return null;
}

function parseAfpWindows(
	result: NonNullable<VolcengineResponse["Result"]>,
	nowMs: number,
): QuotaWindow[] {
	const windows: QuotaWindow[] = [];
	const specs: Array<[keyof typeof result, string, string, number]> = [
		["AFPFiveHour", "five_hour", "5-hour session", 300],
		["AFPWeekly", "weekly", "Weekly", 10_080],
		["AFPMonthly", "monthly", "Monthly", 43_200],
	];
	for (const [key, id, label, mins] of specs) {
		const raw = result[key] as VolcengineAfpWindow | undefined;
		if (!raw) {
			continue;
		}
		const quota = toNum(raw.Quota);
		if (!quota || quota <= 0) {
			continue;
		}
		const used = toNum(raw.Used);
		if (used === null) {
			continue;
		}
		windows.push(
			buildQuotaWindow({
				id,
				label,
				usedAmount: used,
				limitAmount: quota,
				windowMinutes: mins,
				resetsAt: normalizeResetTime(raw.ResetTime, nowMs),
				isPrimary: windows.length === 0,
				nowMs,
			}),
		);
	}
	return windows;
}

function parseCodingPlanWindows(
	result: NonNullable<VolcengineResponse["Result"]>,
	nowMs: number,
): QuotaWindow[] {
	const arr = result.QuotaUsage ?? result.Usages ?? result.Details ?? [];
	const windows: QuotaWindow[] = [];
	for (const item of arr) {
		const labelRaw = (
			item.Level ??
			item.Type ??
			item.Period ??
			item.Label ??
			item.Window ??
			""
		).toLowerCase();
		let spec: { id: string; label: string; mins: number } | null = null;
		if (
			["session", "5h", "fivehour", "five_hour", "rolling_5h"].includes(
				labelRaw,
			)
		) {
			spec = { id: "five_hour", label: "5-hour session", mins: 300 };
		} else if (["weekly", "week", "7d"].includes(labelRaw)) {
			spec = { id: "weekly", label: "Weekly", mins: 10_080 };
		} else if (["monthly", "month"].includes(labelRaw)) {
			spec = { id: "monthly", label: "Monthly", mins: 43_200 };
		}
		if (!spec) {
			continue;
		}
		const pct =
			toNum(item.Percent) ??
			toNum(item.UsedPercent) ??
			toNum(item.UsagePercent);
		if (pct === null) {
			continue;
		}
		windows.push(
			buildQuotaWindow({
				id: spec.id,
				label: spec.label,
				usedPercent: pct,
				windowMinutes: spec.mins,
				resetsAt: normalizeResetTime(
					item.ResetTime ?? item.ResetTimestamp,
					nowMs,
				),
				isPrimary: windows.length === 0,
				nowMs,
			}),
		);
	}
	return windows;
}

export const volcengineAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let accessKeyId: string | null = null;
		let secretAccessKey: string | null = null;
		let authSource: QuotaAuthSource = "none";

		const manual = readManualApiKey(ctx);
		if (manual) {
			const parsed = parseAkSk(manual);
			if (parsed) {
				accessKeyId = parsed.accessKeyId;
				secretAccessKey = parsed.secretAccessKey;
				authSource = "manual_config";
			}
		}

		if (!accessKeyId || !secretAccessKey) {
			const akEnv = readFirstMatchingEnv(ctx.env, ["VOLCENGINE_ACCESS_KEY_ID"]);
			const skEnv = readFirstMatchingEnv(ctx.env, [
				"VOLCENGINE_SECRET_ACCESS_KEY",
			]);
			if (akEnv && skEnv) {
				accessKeyId = akEnv.value;
				secretAccessKey = skEnv.value;
				authSource = "env_var";
			}
		}

		if (!accessKeyId || !secretAccessKey) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const region = ctx.config.region?.trim() || "cn-beijing";

		const resolvedAk = accessKeyId;
		const resolvedSk = secretAccessKey;

		const callAction = async (action: string) => {
			const canonicalQuery = buildVolcengineCanonicalQuery(action, region);
			const sig = signVolcengineRequest({
				accessKeyId: resolvedAk,
				secretAccessKey: resolvedSk,
				region,
				canonicalQuery,
				body: "",
				nowMs: ctx.nowMs,
			});
			return requestQuotaJson<VolcengineResponse>(
				ctx.fetchFn,
				`https://${VOLCENGINE_HOST}/?${canonicalQuery}`,
				{
					method: "POST",
					headers: {
						"X-Date": sig.xDate,
						"X-Content-Sha256": sig.xContentSha256,
						"Content-Type": VOLCENGINE_CONTENT_TYPE,
						Authorization: sig.authorization,
					},
					body: "",
					nowMs: ctx.nowMs,
				},
			);
		};

		const afpRes = await callAction("GetAFPUsage");
		if (afpRes.classification === "expired") {
			return httpFailureSnapshot(meta, authSource, afpRes, ctx.nowMs);
		}

		const afpErr =
			afpRes.data?.ResponseMetadata?.Error ?? afpRes.data?.Error ?? null;
		if (afpErr?.Code && isVolcAuthErrorCode(afpErr.Code)) {
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: "expired",
					fetchStatus: "error",
					authSource,
					errorCode: afpErr.Code,
					errorMessage: afpErr.Message ?? "Volcengine authentication failed",
				},
				ctx.nowMs,
			);
		}

		if (afpRes.ok && afpRes.data?.Result && !afpErr) {
			const afpWindows = parseAfpWindows(afpRes.data.Result, ctx.nowMs);
			if (afpWindows.length > 0) {
				return buildQuotaSnapshot(
					meta,
					{
						credentialStatus: "valid",
						fetchStatus: "ok",
						authSource,
						planName: "Agent Plan",
						windows: afpWindows,
					},
					ctx.nowMs,
				);
			}
		}

		const cpRes = await callAction("GetCodingPlanUsage");
		if (!cpRes.ok || !cpRes.data) {
			return httpFailureSnapshot(meta, authSource, cpRes, ctx.nowMs);
		}

		const cpErr =
			cpRes.data.ResponseMetadata?.Error ?? cpRes.data.Error ?? null;
		if (cpErr) {
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus:
						cpErr.Code && isVolcAuthErrorCode(cpErr.Code) ? "expired" : "valid",
					fetchStatus: "error",
					authSource,
					errorCode: cpErr.Code ?? "api_error",
					errorMessage:
						cpErr.Message ?? "Volcengine Coding Plan request failed",
				},
				ctx.nowMs,
			);
		}

		const result = cpRes.data.Result;
		const windows = result ? parseCodingPlanWindows(result, ctx.nowMs) : [];
		const rawArr =
			result?.QuotaUsage ?? result?.Usages ?? result?.Details ?? [];
		if (Array.isArray(rawArr) && rawArr.length > 0 && windows.length === 0) {
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: "valid",
					fetchStatus: "error",
					authSource,
					errorCode: "invalid_payload",
					errorMessage: "Volcengine response missing quota usage values",
				},
				ctx.nowMs,
			);
		}
		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName: "Coding Plan",
				windows,
			},
			ctx.nowMs,
		);
	},
};
