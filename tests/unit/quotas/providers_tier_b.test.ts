import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QuotaProviderSettingEntry } from "@shared/types";
import {
	DefaultPlatformPathService,
	type PlatformPathService,
} from "../../../src/platform/paths";
import { augmentAdapter } from "../../../src/quotas/providers/augment";
import {
	alibabaAdapter,
	mimoAdapter,
	ollamaCloudAdapter,
	qwencloudAdapter,
	zenmuxAdapter,
} from "../../../src/quotas/providers/coding-plan";
import { grokAdapter } from "../../../src/quotas/providers/grok";
import { openrouterAdapter } from "../../../src/quotas/providers/openrouter";
import { volcengineAdapter } from "../../../src/quotas/providers/volcengine";
import { warpAdapter } from "../../../src/quotas/providers/warp";
import type {
	ExecFn,
	FetchFn,
	QuotaProbeContext,
} from "../../../src/quotas/types";

const tempDirs: string[] = [];
const NOW_MS = 1_750_000_000_000;

function makeTempEnv(): { home: string; platformPaths: PlatformPathService } {
	const home = mkdtempSync(join(tmpdir(), "ct-tier-b-"));
	tempDirs.push(home);
	const platformPaths = new DefaultPlatformPathService({
		platform: () => "darwin",
		homedir: () => home,
		get: (name: string) =>
			name === "HOME"
				? home
				: name === "XDG_CACHE_HOME"
					? join(home, ".cache")
					: undefined,
	});
	return { home, platformPaths };
}

function makeCtx(overrides: {
	platformPaths: PlatformPathService;
	fetchFn?: FetchFn;
	execFn?: ExecFn;
	env?: Record<string, string | undefined>;
	config?: QuotaProviderSettingEntry;
	skipLiveProbes?: boolean;
}): QuotaProbeContext {
	return {
		fetchFn:
			overrides.fetchFn ??
			(async () => new Response("unexpected network call", { status: 500 })),
		execFn:
			overrides.execFn ??
			(async () => ({ stdout: "", stderr: "", exitCode: 1 })),
		platformPaths: overrides.platformPaths,
		env: overrides.env ?? {},
		nowMs: NOW_MS,
		skipLiveProbes: overrides.skipLiveProbes ?? true,
		config: overrides.config ?? {},
		platform: "darwin",
	};
}

function encodeVarint(value: number): number[] {
	const out: number[] = [];
	let v = value;
	while (v >= 0x80) {
		out.push((v & 0x7f) | 0x80);
		v = Math.floor(v / 128);
	}
	out.push(v);
	return out;
}

function buildGrokSyntheticFrame(
	percent: number,
	resetUnixSec: number,
): Uint8Array {
	// Nested field 1 -> { field 1 (fixed32 float): percent, field 5 -> { field 1 (varint): resetUnixSec } }
	const floatBuf = new Uint8Array(4);
	new DataView(floatBuf.buffer).setFloat32(0, percent, true);
	const field5Inner = [0x08, ...encodeVarint(resetUnixSec)];
	const field1Inner = [
		0x0d,
		...floatBuf,
		0x2a,
		field5Inner.length,
		...field5Inner,
	];
	const payload = [0x0a, field1Inner.length, ...field1Inner];
	const frame = new Uint8Array(5 + payload.length);
	frame[0] = 0x00;
	new DataView(frame.buffer).setUint32(1, payload.length, false);
	frame.set(payload, 5);
	return frame;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("Tier B Quota Providers", () => {
	test("mimo, zenmux, ollama-cloud, alibaba, qwencloud, and openrouter parse manual-key API responses", async () => {
		const { platformPaths } = makeTempEnv();

		// MiMo
		const mimoSnap = await mimoAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "tp-mimo", region: "sgp" },
				fetchFn: async (url) => {
					expect(String(url)).toContain("token-plan-sgp.xiaomimimo.com");
					return new Response(
						JSON.stringify({
							plan_name: "Standard",
							quota: {
								total_credits: 1000,
								used_credits: 250,
								period: { end_at: "2025-07-01 00:00:00" },
							},
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(mimoSnap.windows[0]?.usedPercent).toBe(25);
		expect(mimoSnap.windows[0]?.resetsAt).toBe(
			Date.parse("2025-07-01T00:00:00Z"),
		);

		// ZenMux
		const zmSnap = await zenmuxAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "zm-key" },
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							success: true,
							data: {
								plan: { tier: "pro" },
								quota_5_hour: {
									usage_percentage: 0.42,
									used_flows: 42,
									max_flows: 100,
								},
								quota_7_day: { usage_percentage: 0.15 },
							},
						}),
						{ status: 200 },
					),
			}),
		);
		expect(zmSnap.windows[0]?.usedPercent).toBe(42);
		expect(zmSnap.windows[1]?.usedPercent).toBe(15);

		// Ollama Cloud
		const olSnap = await ollamaCloudAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "ol-key" },
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							plan: "Pro",
							included: { balance_usd: 15, allowance_usd: 20 },
						}),
						{ status: 200 },
					),
			}),
		);
		expect(olSnap.windows[0]?.usedAmount).toBe(5);
		expect(olSnap.windows[0]?.usedPercent).toBe(25);

		// Alibaba
		const aliSnap = await alibabaAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "ali-key", region: "cn" },
				fetchFn: async (url) => {
					expect(String(url)).toContain("bailian.console.aliyun.com");
					return new Response(
						JSON.stringify({
							data: {
								codingPlanInstanceInfos: [
									{
										planName: "Bailian Coding",
										codingPlanQuotaInfo: {
											per5HourUsedQuota: 30,
											per5HourTotalQuota: 100,
											perWeekUsedQuota: 120,
											perWeekTotalQuota: 600,
										},
									},
								],
							},
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(aliSnap.windows[0]?.usedPercent).toBe(30);
		expect(aliSnap.windows[1]?.usedPercent).toBe(20);

		// Qwen Cloud
		const qwenMissing = await qwencloudAdapter.probe(
			makeCtx({ platformPaths }),
		);
		expect(qwenMissing.fetchStatus).toBe("not_configured");
		const qwenOk = await qwencloudAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "qw-key" },
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							data: { planName: "Qwen Pro", usedPercent: 19 },
						}),
						{ status: 200 },
					),
			}),
		);
		expect(qwenOk.windows[0]?.usedPercent).toBe(19);

		// OpenRouter
		const orSnap = await openrouterAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "or-key" },
				fetchFn: async (url) => {
					if (String(url).includes("/credits")) {
						return new Response(
							JSON.stringify({ data: { total_credits: 50, total_usage: 12 } }),
							{ status: 200 },
						);
					}
					return new Response(
						JSON.stringify({
							data: { label: "laptop", limit: 20, limit_remaining: 15 },
						}),
						{ status: 200 },
					);
				},
			}),
		);
		expect(orSnap.accountLabel).toBe("laptop");
		expect(orSnap.windows[0]?.usedAmount).toBe(5);
		expect(orSnap.extraUsage?.remainingAmount).toBe(38);
	});

	test("volcengine signs requests with HMAC-SHA256 SignedHeaders and falls back from GetAFPUsage to GetCodingPlanUsage", async () => {
		const { platformPaths } = makeTempEnv();
		const actions: string[] = [];

		const snap = await volcengineAdapter.probe(
			makeCtx({
				platformPaths,
				config: { apiKey: "AKID_TEST:SK_TEST", region: "cn-beijing" },
				fetchFn: async (url, init) => {
					const u = new URL(String(url));
					const action = u.searchParams.get("Action") ?? "";
					actions.push(action);
					const hdrs = (init?.headers ?? {}) as Record<string, string>;
					const auth = hdrs.Authorization ?? "";
					expect(auth).toContain("HMAC-SHA256 Credential=AKID_TEST/");
					expect(auth).toContain(
						"SignedHeaders=host;x-date;x-content-sha256;content-type",
					);
					if (action === "GetAFPUsage") {
						return new Response(JSON.stringify({ Result: {} }), {
							status: 200,
						});
					}
					return new Response(
						JSON.stringify({
							Result: {
								QuotaUsage: [{ Level: "session", Percent: 27 }],
							},
						}),
						{ status: 200 },
					);
				},
			}),
		);

		expect(actions).toEqual(["GetAFPUsage", "GetCodingPlanUsage"]);
		expect(snap.fetchStatus).toBe("ok");
		expect(snap.windows[0]?.usedPercent).toBe(27);
	});

	test("grok reads auth.json and decodes gRPC-web protobuf billing frame", async () => {
		const { home, platformPaths } = makeTempEnv();
		mkdirSync(join(home, ".grok"), { recursive: true });
		writeFileSync(
			join(home, ".grok", "auth.json"),
			JSON.stringify({
				tokens: {
					"https://auth.x.ai::*": {
						key: "grok-jwt",
						expires_at: NOW_MS + 3600_000,
					},
				},
			}),
		);

		const futureSec = Math.floor((NOW_MS + 7200_000) / 1000);
		const frame = buildGrokSyntheticFrame(37.5, futureSec);

		const snap = await grokAdapter.probe(
			makeCtx({
				platformPaths,
				fetchFn: async (url) => {
					if (String(url).includes("/v1/settings")) {
						return new Response(
							JSON.stringify({
								subscription_tier_display: "SuperGrok",
								email: "x@grok.ai",
							}),
							{ status: 200 },
						);
					}
					return new Response(Buffer.from(frame), { status: 200 });
				},
			}),
		);

		expect(snap.fetchStatus).toBe("ok");
		expect(snap.planName).toBe("SuperGrok");
		expect(snap.accountLabel).toBe("x@grok.ai");
		expect(snap.windows[0]?.usedPercent).toBe(37.5);
		expect(snap.windows[0]?.resetsAt).toBe(futureSec * 1000);
	});

	test("augment and warp handle CLI/cache and manual API paths", async () => {
		const { home, platformPaths } = makeTempEnv();

		const augSnap = await augmentAdapter.probe(
			makeCtx({
				platformPaths,
				skipLiveProbes: false,
				execFn: async () => ({
					stdout: JSON.stringify({
						planName: "Pro",
						creditsUsed: 50,
						creditsLimit: 500,
					}),
					stderr: "",
					exitCode: 0,
				}),
			}),
		);
		expect(augSnap.authSource).toBe("cli_probe");
		expect(augSnap.windows[0]?.usedPercent).toBe(10);

		const warpDir = join(home, ".cache", "warp-terminal", "warp-cache");
		mkdirSync(warpDir, { recursive: true });
		writeFileSync(
			join(warpDir, "usage.json"),
			JSON.stringify({
				planName: "Warp Pro",
				requestLimitInfo: {
					requestsUsedSinceLastRefresh: 75,
					requestLimit: 250,
				},
			}),
		);
		const warpSnap = await warpAdapter.probe(makeCtx({ platformPaths }));
		expect(warpSnap.fetchStatus).toBe("ok");
		expect(warpSnap.windows[0]?.usedPercent).toBe(30);
	});
});
