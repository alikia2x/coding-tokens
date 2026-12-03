import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../../src/platform/paths";
import { calculateTokensCost } from "../../../../src/pricing/modelsdev";
import { CodebuffProvider } from "../../../../src/providers/codebuff";
import { OpenClawProvider } from "../../../../src/providers/openclaw";

const FIXTURES_DIR = path.resolve(
	import.meta.dir,
	"../../../fixtures/harnesses",
);

describe("Batch A: OpenClaw and Codebuff providers", () => {
	const tmpRoot = path.join(
		os.tmpdir(),
		`ct-batch-a-ocb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
	);

	afterAll(() => {
		rmSync(tmpRoot, { recursive: true, force: true });
	});

	describe("OpenClawProvider", () => {
		const openclawHome = path.join(FIXTURES_DIR, "openclaw");

		test("reads plain + .zst sessions, excludes codex-home, dedups forks, skips bookkeeping and codex-app-server mirrors", async () => {
			// Create a fake codex home so codex-app-server: mirror exclusion triggers
			const fakeHome = path.join(tmpRoot, "oc-home-with-codex");
			mkdirSync(path.join(fakeHome, ".codex", "sessions"), { recursive: true });
			const ocCopy = path.join(tmpRoot, "openclaw-copy");
			cpSync(openclawHome, ocCopy, { recursive: true });

			const paths = new DefaultPlatformPathService(
				new MockOsEnvProvider({
					platform: "darwin",
					home: fakeHome,
					env: { OPENCLAW_HOME: ocCopy },
				}),
			);
			const provider = new OpenClawProvider();
			expect(await provider.isAvailable(paths)).toBe(true);
			// 3 files: oc-main-1.jsonl, oc-fork-1.jsonl, oc-zst-1.jsonl.zst (codex-home excluded!)
			expect(await provider.computeFingerprint(paths)).toMatch(
				/^v12:3:[a-f0-9]+$/,
			);

			const sessions = await provider.discoverSessions(paths);
			expect(sessions.length).toBe(3);
			expect(sessions.some((s) => s.sessionId === "oc-codex-ignored")).toBe(
				false,
			);
			expect(sessions.some((s) => s.sessionId === "oc-zst-1")).toBe(true);

			const usage = await provider.readUsage(paths);
			// Unique usage rows:
			// 1. oc-a-1 from oc-main-1 (fork copy in oc-fork-1 deduped!)
			// 2. oc-a-2 from oc-fork-1
			// 3. oc-za-1 from oc-zst-1.jsonl.zst
			// Excluded: oc-mirror-1 (codex-app-server:), oc-bk-1 (openclaw-transcript / delivery-mirror), codex-home
			expect(usage.records.length).toBe(3);
			expect(usage.records.some((r) => r.model === "gpt-5.4")).toBe(false);
			expect(usage.records.some((r) => r.model === "delivery-mirror")).toBe(
				false,
			);

			const mainRec = usage.records.find((r) => r.messageId === "oc-a-1");
			expect(mainRec?.inputTokens).toBe(300);
			expect(mainRec?.outputTokens).toBe(90);
			expect(mainRec?.reasoningTokens).toBe(20);
			expect(mainRec?.cacheReadTokens).toBe(150);
			expect(mainRec?.cacheWriteTokens).toBe(25);
			expect(mainRec?.costUsd).toBe(0.011);

			const zstRec = usage.records.find((r) => r.sessionId === "oc-zst-1");
			expect(zstRec?.inputTokens).toBe(120);
			expect(zstRec?.outputTokens).toBe(30);
			expect(zstRec?.cacheReadTokens).toBe(40);

			if (!zstRec) throw new Error("Expected zstRec");
			const cost = calculateTokensCost(zstRec, {
				input: 1,
				output: 5,
				cacheRead: 0.1,
				cacheWrite: null,
				reasoning: null,
			});
			expect(cost).toBeCloseTo((120 * 1 + 30 * 5 + 40 * 0.1) / 1_000_000, 10);

			const zstTx = await provider.readTranscript(paths, "oc-zst-1");
			expect(zstTx).not.toBeNull();
			expect(
				zstTx?.items.some((i) => i.text?.includes("Archive intact.")),
			).toBe(true);

			const mainTx = await provider.readTranscript(paths, "oc-main-1");
			expect(
				mainTx?.items.some((i) => i.kind === "tool_call" && i.name === "read"),
			).toBe(true);
			expect(
				mainTx?.items.some((i) => i.text?.includes("Mirrored codex")),
			).toBe(false);
		});
	});

	describe("CodebuffProvider", () => {
		const cbDir = path.join(FIXTURES_DIR, "codebuff", "manicode");
		const fbDir = path.join(FIXTURES_DIR, "codebuff", "freebuff-desktop");
		const paths = new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: "/tmp/no-home",
				env: {
					CODEBUFF_DATA_DIR: cbDir,
					FREEBUFF_DATA_DIR: fbDir,
				},
			}),
		);
		const provider = new CodebuffProvider();

		test("discovers both Codebuff and Freebuff sessions with run-state cwd and chat-meta title", async () => {
			expect(await provider.isAvailable(paths)).toBe(true);
			expect(await provider.computeFingerprint(paths)).toMatch(
				/^v12:2:[a-f0-9]+$/,
			);

			const sessions = await provider.discoverSessions(paths);
			expect(sessions.length).toBe(2);

			const cbSess = sessions.find((s) => s.cwd === "/Users/dev/cb-app");
			expect(cbSess).toBeDefined();
			expect(cbSess?.title).toBe("Fix auth middleware");

			const fbSess = sessions.find((s) => s.title === "Explain caching");
			expect(fbSess).toBeDefined();
		});

		test("converts credits to USD cents, reads runState fallback without double-counting cached prompt tokens", async () => {
			const usage = await provider.readUsage(paths);
			expect(usage.records.length).toBe(2);

			const cbRec = usage.records.find((r) => r.messageId === "cb-a-1");
			expect(cbRec?.inputTokens).toBe(450);
			expect(cbRec?.outputTokens).toBe(110);
			expect(cbRec?.cacheReadTokens).toBe(200);
			expect(cbRec?.cacheWriteTokens).toBe(30);
			expect(cbRec?.costUsd).toBeCloseTo(0.025, 10); // 2.5 credits * $0.01

			// Freebuff runState fallback: promptTokens=500 with cachedTokens=200 -> uncached=300!
			const fbRec = usage.records.find((r) => r.messageId === "fb-a-1");
			expect(fbRec?.model).toBe("gpt-4o");
			expect(fbRec?.inputTokens).toBe(300);
			expect(fbRec?.outputTokens).toBe(75);
			expect(fbRec?.cacheReadTokens).toBe(200);

			if (!fbRec) throw new Error("Expected fbRec");
			const cost = calculateTokensCost(fbRec, {
				input: 2.5,
				output: 10,
				cacheRead: 1.25,
				cacheWrite: null,
				reasoning: null,
			});
			expect(cost).toBeCloseTo(
				(300 * 2.5 + 75 * 10 + 200 * 1.25) / 1_000_000,
				10,
			);
		});

		test("parses Codebuff blocks including reasoning, tool, and nested agent blocks", async () => {
			const sessions = await provider.discoverSessions(paths);
			const cbSess = sessions.find((s) => s.cwd === "/Users/dev/cb-app");
			if (!cbSess) throw new Error("Expected cbSess");
			const tx = await provider.readTranscript(paths, cbSess.sessionId);
			expect(tx).not.toBeNull();
			expect(tx?.items.some((i) => i.kind === "reasoning")).toBe(true);
			expect(
				tx?.items.some(
					(i) => i.kind === "tool_call" && i.name === "read_files",
				),
			).toBe(true);
			expect(
				tx?.items.some(
					(i) => i.kind === "tool_call" && i.name === "spawn_agents",
				),
			).toBe(true);
		});
	});
});
