import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../../src/platform/paths";
import { calculateTokensCost } from "../../../../src/pricing/modelsdev";
import { GeminiProvider } from "../../../../src/providers/gemini";
import { KimiProvider } from "../../../../src/providers/kimi";
import { QwenProvider } from "../../../../src/providers/qwen";

const FIXTURES_DIR = path.resolve(
	import.meta.dir,
	"../../../fixtures/harnesses",
);

describe("Batch A: Gemini, Qwen, Kimi providers", () => {
	const tmpRoot = path.join(
		os.tmpdir(),
		`ct-batch-a-gqk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
	);

	afterAll(() => {
		rmSync(tmpRoot, { recursive: true, force: true });
	});

	describe("GeminiProvider", () => {
		const geminiHome = path.join(FIXTURES_DIR, "gemini");
		const paths = new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: "/tmp/no-home",
				env: { GEMINI_CLI_HOME: geminiHome },
			}),
		);
		const provider = new GeminiProvider();

		test("discovers JSON chat and headless JSONL sessions with v12 fingerprint", async () => {
			expect(await provider.isAvailable(paths)).toBe(true);
			const watch = provider.getWatchPaths(paths);
			expect(watch.some((p) => p.endsWith("tmp"))).toBe(true);

			const fp = await provider.computeFingerprint(paths);
			expect(fp).toMatch(/^v12:2:[a-f0-9]+$/);

			const sessions = await provider.discoverSessions(paths);
			expect(sessions.length).toBe(2);

			const chatSess = sessions.find((s) => s.sessionId === "gem-chat-1");
			expect(chatSess).toBeDefined();
			expect(chatSess?.cwd).toBe("/Users/dev/gemini-proj");
			expect(chatSess?.title).toContain("Inspect README.md");

			const headless = sessions.find((s) => s.sessionId === "gem-headless-1");
			expect(headless).toBeDefined();
			expect(headless?.cwd).toBe("/Users/dev/gemini-proj");
		});

		test("accounts inclusive vs exclusive cached input, folds thoughts into outputTokens, adds tool into inputTokens, and avoids stats double-counting", async () => {
			const usage = await provider.readUsage(paths);
			expect(usage.available).toBe(true);

			const chatRecs = usage.records.filter(
				(r) => r.sessionId === "gem-chat-1",
			);
			// 2 gemini messages only (top-level stats must NOT be emitted alongside messages)
			expect(chatRecs.length).toBe(2);

			// m-gem-1: total=1250 === input(1000)+output(120)+thoughts(80)+tool(50) -> cached(400) is inclusive!
			// inputTokens = (1000 - 400) + 50 = 650, outputTokens = 120 + 80 = 200, cacheRead = 400, reasoning = 80
			const r1 = chatRecs[0];
			if (!r1) throw new Error("Expected r1");
			expect(r1.inputTokens).toBe(650);
			expect(r1.outputTokens).toBe(200);
			expect(r1.cacheReadTokens).toBe(400);
			expect(r1.reasoningTokens).toBe(80);

			// m-gem-2: total=550 === input(300)+output(40)+thoughts(10)+cached(200) -> cached is exclusive!
			// inputTokens = 300, outputTokens = 40 + 10 = 50, cacheRead = 200, reasoning = 10
			const r2 = chatRecs[1];
			if (!r2) throw new Error("Expected r2");
			expect(r2.inputTokens).toBe(300);
			expect(r2.outputTokens).toBe(50);
			expect(r2.cacheReadTokens).toBe(200);
			expect(r2.reasoningTokens).toBe(10);

			// Headless session: input_tokens=500, cached=150, tool_tokens=30 -> 500 + 30 = 530 (or uncached 350 + 30 = 380 depending on inclusive check)
			const headlessRecs = usage.records.filter(
				(r) => r.sessionId === "gem-headless-1",
			);
			expect(headlessRecs.length).toBe(1);
			expect(headlessRecs[0]?.outputTokens).toBe(80); // 60 + 20
			expect(headlessRecs[0]?.reasoningTokens).toBe(20);
			expect(headlessRecs[0]?.cacheReadTokens).toBe(150);

			// Cost sanity: output (120) @ $10/M + reasoning (80) @ $10/M = 200 * 10 / 1M (reasoning NOT double-billed!)
			const cost = calculateTokensCost(r1, {
				input: 1.25,
				output: 10,
				cacheRead: 0.3125,
				cacheWrite: null,
				reasoning: 10,
			});
			expect(cost).toBeCloseTo(
				(650 * 1.25 + 120 * 10 + 80 * 10 + 400 * 0.3125) / 1_000_000,
				10,
			);
			expect(usage.messages.get("gem-chat-1")).toBe(1);
			expect(usage.messages.get("gem-headless-1")).toBe(1);
		});

		test("parses chat and headless transcripts including tool calls and reasoning", async () => {
			const chat = await provider.readTranscript(paths, "gem-chat-1");
			expect(chat).not.toBeNull();
			expect(chat?.items.some((i) => i.kind === "reasoning")).toBe(true);
			expect(
				chat?.items.some(
					(i) => i.kind === "tool_call" && i.name === "read_file",
				),
			).toBe(true);
			expect(chat?.items.some((i) => i.kind === "tool_result")).toBe(true);

			const headless = await provider.readTranscript(paths, "gem-headless-1");
			expect(headless).not.toBeNull();
			expect(
				headless?.items.some(
					(i) => i.kind === "tool_call" && i.name === "run_shell_command",
				),
			).toBe(true);
		});
	});

	describe("QwenProvider", () => {
		const qwenHome = path.join(FIXTURES_DIR, "qwen");
		const paths = new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: "/tmp/no-home",
				env: { QWEN_HOME: qwenHome },
			}),
		);
		const provider = new QwenProvider();

		test("discovers sessions, parses usageMetadata without double-counting thoughts, and computes cost", async () => {
			expect(await provider.isAvailable(paths)).toBe(true);
			expect(await provider.computeFingerprint(paths)).toMatch(
				/^v12:1:[a-f0-9]+$/,
			);

			const sessions = await provider.discoverSessions(paths);
			expect(sessions.length).toBe(1);
			expect(sessions[0]?.sessionId).toBe("qwen-sess-1");

			const usage = await provider.readUsage(paths);
			expect(usage.records.length).toBe(2);

			// Step 1: prompt=500, cached=100, candidates=40, thoughts=15, total=555 (=500+40+15) -> thoughts NOT in candidates
			// input = 500 - 100 = 400, output = 40 + 15 = 55, reasoning = 15, cacheRead = 100
			expect(usage.records[0]?.inputTokens).toBe(400);
			expect(usage.records[0]?.outputTokens).toBe(55);
			expect(usage.records[0]?.reasoningTokens).toBe(15);
			expect(usage.records[0]?.cacheReadTokens).toBe(100);

			// Step 2: prompt=600, cached=200, candidates=50, thoughts=10, total=650 (=600+50) -> thoughts ALREADY in candidates
			// input = 600 - 200 = 400, output = 50, reasoning = 10, cacheRead = 200
			expect(usage.records[1]?.inputTokens).toBe(400);
			expect(usage.records[1]?.outputTokens).toBe(50);
			expect(usage.records[1]?.reasoningTokens).toBe(10);
			expect(usage.records[1]?.cacheReadTokens).toBe(200);

			const q0 = usage.records[0];
			if (!q0) throw new Error("Expected q0");
			const cost = calculateTokensCost(q0, {
				input: 1,
				output: 4,
				cacheRead: 0.25,
				cacheWrite: null,
				reasoning: null,
			});
			expect(cost).toBeCloseTo((400 * 1 + 55 * 4 + 100 * 0.25) / 1_000_000, 10);
			expect(usage.messages.get("qwen-sess-1")).toBe(1);
		});

		test("coalesces tool-call-only assistant steps cleanly in transcript", async () => {
			const tx = await provider.readTranscript(paths, "qwen-sess-1");
			expect(tx).not.toBeNull();
			expect(
				tx?.items.some(
					(i) => i.kind === "tool_call" && i.name === "grep_search",
				),
			).toBe(true);
			expect(tx?.items.some((i) => i.kind === "tool_result")).toBe(true);
			const assistantMsgs = tx?.items.filter(
				(i) => i.role === "assistant" && i.kind === "message",
			);
			expect(assistantMsgs?.length).toBe(1);
			expect(assistantMsgs?.[0]?.text).toContain("Found foo in src/a.ts.");
		});
	});

	describe("KimiProvider", () => {
		const kimiShare = path.join(FIXTURES_DIR, "kimi", "share");
		const kimiCode = path.join(FIXTURES_DIR, "kimi", "code");
		const paths = new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: "/tmp/no-home",
				env: { KIMI_SHARE_DIR: kimiShare, KIMI_CODE_HOME: kimiCode },
			}),
		);
		const provider = new KimiProvider();

		test("discovers legacy wire, subagent wire, context fallback, and kimi-code agents", async () => {
			expect(await provider.isAvailable(paths)).toBe(true);
			expect(await provider.computeFingerprint(paths)).toMatch(
				/^v12:5:[a-f0-9]+$/,
			);

			const sessions = await provider.discoverSessions(paths);
			expect(sessions.length).toBe(5);

			const main = sessions.find((s) => s.sessionId === "kimi-sess-1");
			expect(main?.cwd).toBe("/Users/dev/kimi-app");
			expect(main?.isSubagent).toBe(false);

			const legacySub = sessions.find(
				(s) => s.sessionId === "kimi-sess-1:sub-1",
			);
			expect(legacySub?.isSubagent).toBe(true);
			expect(legacySub?.parentSessionId).toBe("kimi-sess-1");
			expect(
				provider.formatSubagentTitle?.({
					subagentRole: legacySub?.subagentRole,
					subagentType: legacySub?.subagentType,
				}),
			).toBeTruthy();

			const ctxFallback = sessions.find((s) => s.sessionId === "kimi-ctx-1");
			expect(ctxFallback).toBeDefined();

			const codeExplore = sessions.find(
				(s) => s.sessionId === "kimi-code-1:explore",
			);
			expect(codeExplore?.isSubagent).toBe(true);
			expect(codeExplore?.parentSessionId).toBe("kimi-code-1");
		});

		test("reads usage across wire and context fallback without counting subagent user messages", async () => {
			const usage = await provider.readUsage(paths);
			const mainRec = usage.records.find((r) => r.sessionId === "kimi-sess-1");
			expect(mainRec).toBeDefined();
			expect(mainRec?.inputTokens).toBe(300);
			expect(mainRec?.outputTokens).toBe(80);
			expect(mainRec?.cacheReadTokens).toBe(1200);
			expect(mainRec?.cacheWriteTokens).toBe(100);

			const ctxRec = usage.records.find((r) => r.sessionId === "kimi-ctx-1");
			expect(ctxRec?.inputTokens).toBe(90);
			expect(ctxRec?.outputTokens).toBe(30);
			expect(ctxRec?.cacheReadTokens).toBe(10);

			expect(usage.messages.get("kimi-sess-1")).toBe(1);
			expect(usage.messages.has("kimi-sess-1:sub-1")).toBe(false);
			expect(usage.messages.has("kimi-code-1:explore")).toBe(false);

			if (!mainRec) throw new Error("Expected mainRec");
			const cost = calculateTokensCost(mainRec, {
				input: 0.6,
				output: 2.5,
				cacheRead: 0.15,
				cacheWrite: 0.75,
				reasoning: null,
			});
			expect(cost).toBeCloseTo(
				(300 * 0.6 + 80 * 2.5 + 1200 * 0.15 + 100 * 0.75) / 1_000_000,
				10,
			);
		});

		test("reads transcript including ReadFile tool call and context fallback", async () => {
			// Ensure copy test can also read transcript cleanly
			const copyDir = path.join(tmpRoot, "kimi-copy");
			mkdirSync(copyDir, { recursive: true });
			cpSync(kimiShare, path.join(copyDir, "share"), { recursive: true });
			const tx = await provider.readTranscript(paths, "kimi-sess-1");
			expect(tx).not.toBeNull();
			expect(
				tx?.items.some((i) => i.kind === "tool_call" && i.name === "ReadFile"),
			).toBe(true);
			expect(tx?.items.some((i) => i.kind === "reasoning")).toBe(true);

			const ctxTx = await provider.readTranscript(paths, "kimi-ctx-1");
			expect(ctxTx?.items.some((i) => i.role === "assistant")).toBe(true);
		});
	});
});
