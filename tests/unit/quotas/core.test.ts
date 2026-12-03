import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QUOTA_PROVIDER_IDS } from "@shared/types";
import {
	buildQuotaWindow,
	computePaceExpectedPercent,
	DEFAULT_HTTP_TIMEOUT_MS,
	DefaultQuotaRegistry,
	decodeGoKeyringPassword,
	decodeJwtClaims,
	decodeSecurityPassword,
	formatResetCountdown,
	normalizeDurationMs,
	normalizeDurationSeconds,
	normalizeResetTime,
	parseDotEnv,
	parseGhHostsYaml,
	parseSimpleToml,
	readFirstExistingJsonc,
	readInternetPasswordEntry,
	readKeychainEntry,
	readKeychainPassword,
	readVscdbItemValues,
	redactSecrets,
	requestQuotaJson,
	stripJsoncComments,
} from "../../../src/quotas";
import type { ExecFn, FetchFn } from "../../../src/quotas/types";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "ct-quotas-core-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("reset-time normalizer", () => {
	const now = 1_750_000_000_000;

	test("normalizes epoch seconds, epoch ms, ISO-8601, UTC space timestamps, and durations", () => {
		expect(normalizeResetTime(1_750_003_600, now)).toBe(1_750_003_600_000);
		expect(normalizeResetTime(1_750_003_600_123, now)).toBe(1_750_003_600_123);
		expect(normalizeResetTime("1750003600", now)).toBe(1_750_003_600_000);
		expect(normalizeResetTime("2025-06-15T12:30:00Z", now)).toBe(
			Date.parse("2025-06-15T12:30:00Z"),
		);
		expect(normalizeResetTime("2025-06-15 12:30:00", now)).toBe(
			Date.parse("2025-06-15T12:30:00Z"),
		);
		expect(normalizeResetTime("2025-07-01", now)).toBe(
			Date.parse("2025-07-01T00:00:00Z"),
		);
		expect(normalizeResetTime("2h 30m", now)).toBe(now + 9_000_000);
		expect(normalizeDurationSeconds(120, now)).toBe(now + 120_000);
		expect(normalizeDurationMs(45_000, now)).toBe(now + 45_000);
		expect(normalizeResetTime(null, now)).toBeNull();
		expect(normalizeResetTime(-5, now)).toBeNull();
		expect(normalizeResetTime("invalid-date", now)).toBeNull();
	});
});

describe("pace and window formatting", () => {
	const now = 1_750_000_000_000;

	test("computes expected pace percent and countdown without middle dots or semicolons", () => {
		const resetsAt = now + 150 * 60_000; // halfway through 300m window
		expect(computePaceExpectedPercent(resetsAt, 300, now)).toBe(50);
		expect(computePaceExpectedPercent(now - 1000, 300, now)).toBe(100);
		expect(computePaceExpectedPercent(now + 400 * 60_000, 300, now)).toBe(0);

		const countdown = formatResetCountdown(now + 90 * 60_000, now);
		expect(countdown).toBe("Resets in 1h 30m");
		expect(countdown).not.toContain("·");
		expect(countdown).not.toContain(";");
		expect(countdown).not.toContain("；");

		const win = buildQuotaWindow({
			id: "five_hour",
			label: "5-hour session",
			remainingPercent: 72,
			windowMinutes: 300,
			resetsAt,
			nowMs: now,
		});
		expect(win.usedPercent).toBe(28);
		expect(win.remainingPercent).toBe(72);
		expect(win.paceExpectedPercent).toBe(50);
	});
});

describe("http wrapper and classification", () => {
	test("classifies 401, 429 with Retry-After, 500, and redacts secrets", async () => {
		const fetch401: FetchFn = async (_url, init) => {
			expect((init?.headers as Record<string, string>)?.Accept).toBe(
				"application/json",
			);
			return new Response(
				JSON.stringify({
					error: { message: "Invalid Bearer sk-ant-secret-token-12345" },
				}),
				{ status: 401 },
			);
		};
		const res401 = await requestQuotaJson(fetch401, "https://example.com");
		expect(res401.classification).toBe("expired");
		expect(res401.errorMessage).not.toContain("sk-ant-secret-token-12345");

		const fetch429: FetchFn = async () =>
			new Response("Too Many Requests", {
				status: 429,
				headers: { "Retry-After": "45" },
			});
		const res429 = await requestQuotaJson(fetch429, "https://example.com");
		expect(res429.classification).toBe("rate_limited");
		expect(res429.retryAfterMs).toBe(45_000);

		const fetch502: FetchFn = async () =>
			new Response("Bad Gateway", { status: 502 });
		const res502 = await requestQuotaJson(fetch502, "https://example.com");
		expect(res502.classification).toBe("unavailable");

		expect(redactSecrets("Bearer abcdefgh123456")).toBe("Bearer [redacted]");
		expect(DEFAULT_HTTP_TIMEOUT_MS).toBe(12_000);
	});

	test("enriches bare Error with code, preserves URLs when truncating, and times out stalled response bodies", async () => {
		const fetchBareCode: FetchFn = async () =>
			new Response(
				JSON.stringify({ message: "Error", code: "unauthenticated" }),
				{ status: 401 },
			);
		const resCode = await requestQuotaJson(
			fetchBareCode,
			"https://example.com",
		);
		expect(resCode.errorMessage).toBe("Error: unauthenticated");

		const longMsg = `${"A".repeat(255)} see https://console.example.com/settings/api-keys/very/long/path`;
		const fetchLongUrl: FetchFn = async () =>
			new Response(JSON.stringify({ message: longMsg }), { status: 401 });
		const resLong = await requestQuotaJson(fetchLongUrl, "https://example.com");
		expect(resLong.errorMessage).not.toContain("https://console.example.com/");
		expect(resLong.errorMessage).not.toMatch(/\bsee$/);

		const fetchStalledBody: FetchFn = async () =>
			({
				ok: true,
				status: 200,
				headers: new Headers(),
				text: () => new Promise<string>(() => {}),
				arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
			}) as unknown as Response;
		const resTimeout = await requestQuotaJson(
			fetchStalledBody,
			"https://example.com",
			{ timeoutMs: 30 },
		);
		expect(resTimeout.ok).toBe(false);
		expect(resTimeout.errorCode).toBe("timeout");
	});
});

describe("keychain helper", () => {
	test("blocks keychain execution when skipLiveProbes is true", async () => {
		let called = false;
		const execFn: ExecFn = async () => {
			called = true;
			return { stdout: "", stderr: "", exitCode: 0 };
		};
		const res = await readKeychainEntry(
			{ execFn, platform: "darwin", skipLiveProbes: true },
			{ service: "https://zed.dev" },
		);
		expect(res).toBeNull();
		expect(called).toBe(false);

		const internetRes = await readInternetPasswordEntry(
			{ execFn, platform: "darwin", skipLiveProbes: true },
			{ server: "https://zed.dev" },
		);
		expect(internetRes).toBeNull();
		expect(called).toBe(false);
	});

	test("reads both acct attribute and -w password on darwin when skipLiveProbes is false", async () => {
		const execFn: ExecFn = async (_cmd, args) => {
			if (args.includes("-w")) {
				return { stdout: "zed_secret_token\n", stderr: "", exitCode: 0 };
			}
			return {
				stdout: `keychain: "/Users/test/Library/Keychains/login.keychain-db"\n    "acct"<blob>="user_99"\n    "svce"<blob>="https://zed.dev"\n`,
				stderr: "",
				exitCode: 0,
			};
		};
		const res = await readKeychainEntry(
			{ execFn, platform: "darwin", skipLiveProbes: false },
			{ service: "https://zed.dev" },
		);
		expect(res).toEqual({
			account: "user_99",
			password: "zed_secret_token",
		});
	});

	test("readKeychainPassword invokes security once, supports hex-encoded JSON secrets, go-keyring-base64, and find-internet-password", async () => {
		let calls = 0;
		const jsonSecret = '{"access_token":"tok_123"}\n';
		const hexSecret = Buffer.from(jsonSecret, "utf8").toString("hex");
		const execFn: ExecFn = async (_cmd, args) => {
			calls += 1;
			if (args[0] === "find-generic-password" && args.includes("-w")) {
				return { stdout: `${hexSecret}\n`, stderr: "", exitCode: 0 };
			}
			if (args[0] === "find-internet-password") {
				if (args.includes("-w")) {
					return { stdout: "inet_tok_42\n", stderr: "", exitCode: 0 };
				}
				return {
					stdout: '    "acct"<blob>="zed_uid_7"\n',
					stderr: "",
					exitCode: 0,
				};
			}
			return { stdout: "", stderr: "", exitCode: 1 };
		};

		const pw = await readKeychainPassword(
			{ execFn, platform: "darwin", skipLiveProbes: false },
			{ service: "Codex Auth" },
		);
		expect(calls).toBe(1);
		expect(pw).toBe('{"access_token":"tok_123"}');

		// Plain hex API keys must not be corrupted by hex decoding
		const rawHexKey = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
		expect(decodeSecurityPassword(rawHexKey)).toBe(rawHexKey);

		// Go keyring base64 decoding
		const encodedGh = `go-keyring-base64:${Buffer.from("gho_decoded_999").toString("base64")}`;
		expect(decodeGoKeyringPassword(encodedGh)).toBe("gho_decoded_999");
		expect(decodeGoKeyringPassword("plain_token")).toBe("plain_token");
		expect(decodeGoKeyringPassword("go-keyring-base64:!!!not-base64!!!")).toBe(
			"go-keyring-base64:!!!not-base64!!!",
		);

		const inet = await readInternetPasswordEntry(
			{ execFn, platform: "darwin", skipLiveProbes: false },
			{ server: "https://zed.dev" },
		);
		expect(inet).toEqual({ account: "zed_uid_7", password: "inet_tok_42" });

		const nonDarwinInet = await readInternetPasswordEntry(
			{ execFn, platform: "linux", skipLiveProbes: false },
			{ server: "https://zed.dev" },
		);
		expect(nonDarwinInet).toBeNull();
	});
});

describe("credentials helpers", () => {
	test("parses env, toml, gh hosts.yml (including v2.40+ nested users), JSONC, JWT claims, and SQLite vscdb UTF-16LE blobs", async () => {
		expect(parseDotEnv('FACTORY_API_KEY="fk-123"\n# comment\n')).toEqual({
			FACTORY_API_KEY: "fk-123",
		});
		expect(
			parseSimpleToml('api_key = "devin-tok"\norganization = "org_123"\n'),
		).toEqual({
			api_key: "devin-tok",
			organization: "org_123",
		});
		expect(
			parseGhHostsYaml(
				"github.com:\n    user: alice\n    oauth_token: gho_abc123\n",
			),
		).toBe("gho_abc123");
		expect(
			parseGhHostsYaml(
				[
					"github.com:",
					"    git_protocol: https",
					"    users:",
					"        alice:",
					"            oauth_token: gho_alice",
					"        bob:",
					"            oauth_token: gho_bob",
					"    user: bob",
				].join("\n"),
			),
		).toBe("gho_bob");

		const jsoncRaw = [
			"{",
			"  // top comment",
			'  "server_url": "https://zed.dev", /* inline // comment */',
			'  "note": "keep /* literal */ and , ] intact",',
			'  "list": [1, 2,],',
			"}",
		].join("\n");
		const parsedJsonc = JSON.parse(stripJsoncComments(jsoncRaw)) as Record<
			string,
			unknown
		>;
		expect(parsedJsonc.server_url).toBe("https://zed.dev");
		expect(parsedJsonc.note).toBe("keep /* literal */ and , ] intact");
		expect(parsedJsonc.list).toEqual([1, 2]);

		const dir = makeTempDir();
		const jsoncPath = join(dir, "settings.json");
		writeFileSync(jsoncPath, jsoncRaw, "utf8");
		const jsoncRes = await readFirstExistingJsonc<{ server_url?: string }>([
			jsoncPath,
		]);
		expect(jsoncRes.ok).toBe(true);
		if (jsoncRes.ok) {
			expect(jsoncRes.data.server_url).toBe("https://zed.dev");
		}

		const payload = Buffer.from(
			JSON.stringify({ email: "dev@example.com", sub: "u1" }),
		).toString("base64url");
		expect(decodeJwtClaims(`hdr.${payload}.sig`)?.email).toBe(
			"dev@example.com",
		);

		const dbPath = join(dir, "state.vscdb");
		const db = new Database(dbPath);
		db.run("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)");
		const utf16Blob = Buffer.from(
			JSON.stringify({ planName: "Windsurf Pro" }),
			"utf16le",
		);
		db.run("INSERT INTO ItemTable (key, value) VALUES (?, ?)", [
			"cursorAuth/accessToken",
			"cursor-jwt",
		]);
		db.run("INSERT INTO ItemTable (key, value) VALUES (?, ?)", [
			"windsurf.settings.cachedPlanInfo",
			utf16Blob,
		]);
		db.close();

		const values = readVscdbItemValues(dbPath, [
			"cursorAuth/accessToken",
			"windsurf.settings.cachedPlanInfo",
		]);
		expect(values["cursorAuth/accessToken"]).toBe("cursor-jwt");
		expect(
			JSON.parse(values["windsurf.settings.cachedPlanInfo"] ?? "{}"),
		).toEqual({
			planName: "Windsurf Pro",
		});
	});
});

describe("DefaultQuotaRegistry", () => {
	test("registers all 29 canonical quota providers", () => {
		const registry = new DefaultQuotaRegistry();
		expect(registry.listIds()).toEqual([...QUOTA_PROVIDER_IDS]);
		expect(registry.listIds()).toHaveLength(29);
	});

	test("bounds concurrency to 4 and deduplicates concurrent in-flight probes", async () => {
		const adapters = QUOTA_PROVIDER_IDS.slice(0, 8).map((id) => ({
			id,
			displayName: id,
			tier: "A" as const,
			defaultEnabled: true,
			harnessId: null,
			async probe(ctx: { nowMs: number; fetchFn: FetchFn }) {
				await ctx.fetchFn(`https://mock/${id}`);
				return {
					providerId: id,
					accountKey: "default",
					displayName: id,
					harnessId: null,
					credentialStatus: "valid" as const,
					fetchStatus: "ok" as const,
					authSource: "manual_config" as const,
					planName: null,
					accountLabel: null,
					windows: [],
					extraUsage: null,
					resetCreditsCount: null,
					errorCode: null,
					errorMessage: null,
					fetchedAt: ctx.nowMs,
					lastValidAt: ctx.nowMs,
					stale: false,
				};
			},
		}));

		const registry = new DefaultQuotaRegistry(adapters);
		let active = 0;
		let maxActive = 0;
		let callCount = 0;

		const fetchFn: FetchFn = async () => {
			callCount += 1;
			active += 1;
			maxActive = Math.max(maxActive, active);
			await new Promise((r) => setTimeout(r, 20));
			active -= 1;
			return new Response("{}", { status: 200 });
		};

		const [first, second] = await Promise.all([
			registry.probeAll({ fetchFn, concurrency: 4, nowMs: 1_750_000_000_000 }),
			registry.probeAll({ fetchFn, concurrency: 4, nowMs: 1_750_000_000_000 }),
		]);

		expect(first).toHaveLength(8);
		expect(second).toHaveLength(8);
		expect(maxActive).toBeLessThanOrEqual(4);
		expect(callCount).toBe(8);
	});
});
