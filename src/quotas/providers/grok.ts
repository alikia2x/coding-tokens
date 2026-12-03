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
import { requestQuotaBytes, requestQuotaJson } from "../http";
import { buildQuotaWindow } from "../pace";
import { normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import {
	createAdapterMeta,
	httpFailureSnapshot,
	missingCredentialSnapshot,
	parseErrorSnapshot,
} from "./helpers";

interface GrokAuthEntry {
	key?: string;
	access_token?: string;
	refresh_token?: string;
	expires_at?: number | string;
}

interface GrokAuthFile {
	key?: string;
	access_token?: string;
	refresh_token?: string;
	expires_at?: number | string;
	tokens?: Record<string, GrokAuthEntry>;
	"https://auth.x.ai::*"?: GrokAuthEntry;
}

interface GrokSettingsResponse {
	subscription_tier_display?: string | null;
	tier?: string | null;
	email?: string | null;
}

interface ProtobufScan {
	fixed32: Array<{ path: number[]; value: number; order: number }>;
	varints: Array<{ path: number[]; value: number }>;
}

const GROK_BILLING_URL =
	"https://grok.com/grok_api_v2.GrokBuildBilling/GetGrokCreditsConfig";
const GROK_SETTINGS_URL = "https://cli-chat-proxy.grok.com/v1/settings";

const meta = createAdapterMeta("grok");

function readVarint(
	buf: Uint8Array,
	pos: number,
): { value: number; next: number } | null {
	let result = 0;
	let multiplier = 1;
	let index = pos;
	for (let i = 0; i < 10 && index < buf.length; i++) {
		const byte = buf[index++];
		if (byte === undefined) {
			break;
		}
		result += (byte & 0x7f) * multiplier;
		if ((byte & 0x80) === 0) {
			return { value: result, next: index };
		}
		multiplier *= 128;
	}
	return null;
}

function scanProtobuf(
	buf: Uint8Array,
	path: number[],
	scan: ProtobufScan,
): void {
	let pos = 0;
	let order = scan.fixed32.length;
	while (pos < buf.length) {
		const tagRes = readVarint(buf, pos);
		if (!tagRes) {
			break;
		}
		pos = tagRes.next;
		const fieldNumber = Math.floor(tagRes.value / 8);
		const wireType = tagRes.value & 0x07;
		if (fieldNumber <= 0) {
			break;
		}
		const fieldPath = [...path, fieldNumber];
		if (wireType === 0) {
			const valRes = readVarint(buf, pos);
			if (!valRes) {
				break;
			}
			pos = valRes.next;
			scan.varints.push({ path: fieldPath, value: valRes.value });
		} else if (wireType === 1) {
			if (pos + 8 > buf.length) {
				break;
			}
			pos += 8;
		} else if (wireType === 2) {
			const lenRes = readVarint(buf, pos);
			if (!lenRes || pos + lenRes.value > buf.length) {
				break;
			}
			pos = lenRes.next;
			const slice = buf.subarray(pos, pos + lenRes.value);
			pos += lenRes.value;
			if (slice.length > 0 && path.length < 6) {
				scanProtobuf(slice, fieldPath, scan);
			}
		} else if (wireType === 5) {
			if (pos + 4 > buf.length) {
				break;
			}
			const view = new DataView(buf.buffer, buf.byteOffset + pos, 4);
			const floatVal = view.getFloat32(0, true);
			pos += 4;
			scan.fixed32.push({
				path: fieldPath,
				value: floatVal,
				order: order++,
			});
		} else {
			break;
		}
	}
}

export function extractGrpcWebPayloads(data: Uint8Array): {
	payloads: Uint8Array[];
	grpcStatus: number | null;
	grpcMessage: string | null;
} {
	const payloads: Uint8Array[] = [];
	let grpcStatus: number | null = null;
	let grpcMessage: string | null = null;
	let idx = 0;

	while (idx + 5 <= data.length) {
		const flags = data[idx] ?? 0;
		const view = new DataView(data.buffer, data.byteOffset + idx + 1, 4);
		const length = view.getUint32(0, false);
		const start = idx + 5;
		const end = start + length;
		if (end > data.length) {
			break;
		}
		const slice = data.subarray(start, end);
		if ((flags & 0x80) === 0) {
			payloads.push(slice);
		} else {
			const trailer = new TextDecoder().decode(slice);
			for (const line of trailer.split(/\r?\n/)) {
				const colon = line.indexOf(":");
				if (colon <= 0) {
					continue;
				}
				const k = line.slice(0, colon).trim().toLowerCase();
				const v = line.slice(colon + 1).trim();
				if (k === "grpc-status") {
					const parsed = Number.parseInt(v, 10);
					if (!Number.isNaN(parsed)) {
						grpcStatus = parsed;
					}
				} else if (k === "grpc-message") {
					try {
						grpcMessage = decodeURIComponent(v);
					} catch {
						grpcMessage = v;
					}
				}
			}
		}
		idx = end;
	}

	if (payloads.length === 0 && idx === 0 && data.length > 0) {
		const first = data[0] ?? 0;
		const wire = first & 0x07;
		if (first >> 3 > 0 && [0, 1, 2, 5].includes(wire)) {
			payloads.push(data);
		}
	}

	return { payloads, grpcStatus, grpcMessage };
}

export function parseGrokBillingBytes(
	data: Uint8Array,
	nowMs: number,
): { usedPercent: number; resetsAt: number | null } | null {
	const { payloads } = extractGrpcWebPayloads(data);
	if (payloads.length === 0) {
		return null;
	}
	const scan: ProtobufScan = { fixed32: [], varints: [] };
	for (const payload of payloads) {
		scanProtobuf(payload, [], scan);
	}

	const percentCandidates = scan.fixed32
		.filter(
			(f) =>
				f.path[f.path.length - 1] === 1 &&
				Number.isFinite(f.value) &&
				f.value >= 0 &&
				f.value <= 100,
		)
		.sort((a, b) => a.path.length - b.path.length || a.order - b.order);

	const nowSecs = Math.floor(nowMs / 1000);
	const resetCandidates = scan.varints.filter(
		(v) =>
			v.value >= 1_700_000_000 && v.value <= 2_100_000_000 && v.value > nowSecs,
	);
	const exactReset = resetCandidates
		.filter(
			(v) =>
				v.path.length === 3 &&
				v.path[0] === 1 &&
				v.path[1] === 5 &&
				v.path[2] === 1,
		)
		.sort((a, b) => a.value - b.value)[0];
	const resetSec =
		exactReset?.value ??
		resetCandidates.sort((a, b) => a.value - b.value)[0]?.value ??
		null;

	let usedPercent: number | null = percentCandidates[0]?.value ?? null;
	const hasUsagePeriod = scan.varints.some(
		(v) =>
			(v.path[0] === 1 && v.path[1] === 6) ||
			(v.path.length === 3 &&
				v.path[0] === 1 &&
				v.path[1] === 8 &&
				v.path[2] === 1 &&
				(v.value === 1 || v.value === 2)),
	);
	if (
		usedPercent === null &&
		scan.fixed32.length === 0 &&
		resetSec !== null &&
		hasUsagePeriod
	) {
		usedPercent = 0;
	}
	if (usedPercent === null) {
		return null;
	}
	return {
		usedPercent,
		resetsAt: resetSec !== null ? resetSec * 1000 : null,
	};
}

function selectGrokAuthEntry(file: GrokAuthFile): GrokAuthEntry | null {
	if (file["https://auth.x.ai::*"]) {
		return file["https://auth.x.ai::*"];
	}
	if (file.tokens) {
		const oidc = file.tokens["https://auth.x.ai::*"];
		if (oidc) {
			return oidc;
		}
		for (const entry of Object.values(file.tokens)) {
			if (entry?.key || entry?.access_token) {
				return entry;
			}
		}
	}
	if (file.key || file.access_token) {
		return file;
	}
	return null;
}

export const grokAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		let token = readManualApiKey(ctx);
		let authSource: QuotaAuthSource = token ? "manual_config" : "none";
		let authEntry: GrokAuthEntry | null = null;

		if (!token) {
			const envCred = readFirstMatchingEnv(ctx.env, [
				"GROK_API_KEY",
				"GROK_ACCESS_TOKEN",
			]);
			if (envCred) {
				token = envCred.value;
				authSource = "env_var";
			}
		}

		if (!token) {
			const grokHome = ctx.env.GROK_HOME
				? ctx.env.GROK_HOME
				: join(ctx.platformPaths.getHomeDir(), ".grok");
			const authPath = join(grokHome, "auth.json");
			const fileRes = await readJsonFileIfExists<GrokAuthFile>(authPath);
			if (fileRes.ok) {
				authEntry = selectGrokAuthEntry(fileRes.data);
				const candidate = authEntry?.key ?? authEntry?.access_token;
				if (candidate) {
					token = candidate.trim();
					authSource = "credential_file";
				}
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

		const expiresAt = normalizeResetTime(authEntry?.expires_at, ctx.nowMs);
		if (expiresAt !== null && expiresAt <= ctx.nowMs) {
			const hasRefresh = Boolean(authEntry?.refresh_token);
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: hasRefresh ? "refresh_pending" : "expired",
					fetchStatus: hasRefresh ? "unavailable" : "error",
					authSource,
					errorCode: hasRefresh ? "refresh_pending" : "token_expired",
					errorMessage: "Grok OAuth token has expired",
				},
				ctx.nowMs,
			);
		}

		const [billingRes, settingsRes] = await Promise.all([
			requestQuotaBytes(ctx.fetchFn, GROK_BILLING_URL, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/grpc-web+proto",
					"x-grpc-web": "1",
					Origin: "https://grok.com",
				},
				accept: "application/grpc-web+proto",
				body: new Uint8Array(5),
				nowMs: ctx.nowMs,
			}),
			requestQuotaJson<GrokSettingsResponse>(ctx.fetchFn, GROK_SETTINGS_URL, {
				headers: { Authorization: `Bearer ${token}` },
				nowMs: ctx.nowMs,
			}),
		]);

		if (!billingRes.ok) {
			return httpFailureSnapshot(meta, authSource, billingRes, ctx.nowMs);
		}

		const bytes = billingRes.rawBytes ?? new Uint8Array();
		const { grpcStatus, grpcMessage } = extractGrpcWebPayloads(bytes);
		if (grpcStatus !== null && grpcStatus !== 0) {
			const msg = grpcMessage ?? `gRPC error ${grpcStatus}`;
			const isAuth =
				grpcStatus === 16 ||
				(grpcStatus === 7 &&
					/bad-credentials|unauthenticated|invalid|expired/i.test(msg));
			return buildQuotaSnapshot(
				meta,
				{
					credentialStatus: isAuth ? "expired" : "valid",
					fetchStatus: "error",
					authSource,
					errorCode: `grpc_${grpcStatus}`,
					errorMessage: msg,
				},
				ctx.nowMs,
			);
		}

		const parsed = parseGrokBillingBytes(bytes, ctx.nowMs);
		if (!parsed) {
			return parseErrorSnapshot(
				meta,
				authSource,
				ctx.nowMs,
				"Could not locate usage percent in Grok billing response",
			);
		}

		const windows: QuotaWindow[] = [
			buildQuotaWindow({
				id: "session",
				label: "Usage quota",
				usedPercent: parsed.usedPercent,
				resetsAt: parsed.resetsAt,
				isPrimary: true,
				nowMs: ctx.nowMs,
			}),
		];

		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource,
				planName:
					settingsRes.data?.subscription_tier_display ??
					settingsRes.data?.tier ??
					null,
				accountLabel: settingsRes.data?.email ?? null,
				windows,
			},
			ctx.nowMs,
		);
	},
};
