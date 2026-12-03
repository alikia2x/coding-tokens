import { describe, expect, test } from "bun:test";
import path from "node:path";
import { MockOsEnvProvider } from "../../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../../src/platform/paths";
import { calculateTokensCost } from "../../../../src/pricing/modelsdev";
import { GptmeProvider } from "../../../../src/providers/gptme";
import { IflowProvider } from "../../../../src/providers/iflow";
import { MuxProvider } from "../../../../src/providers/mux";

const FIXTURES_DIR = path.resolve(
	import.meta.dir,
	"../../../fixtures/harnesses",
);

describe("Batch A: gptme, iFlow, Mux providers", () => {
	describe("GptmeProvider", () => {
		const logsHome = path.join(FIXTURES_DIR, "gptme", "logs");
		const paths = new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: "/tmp/no-home",
				env: { GPTME_LOGS_HOME: logsHome },
			}),
		);
		const provider = new GptmeProvider();

		test("discovers conversation.jsonl, strips @routing suffix, and trusts only cost_source=provider", async () => {
			expect(await provider.isAvailable(paths)).toBe(true);
			expect(await provider.computeFingerprint(paths)).toMatch(
				/^v12:1:[a-f0-9]+$/,
			);

			const sessions = await provider.discoverSessions(paths);
			expect(sessions.length).toBe(1);
			expect(sessions[0]?.sessionId).toBe("gptme:2026-04-01-fix-bug");
			expect(sessions[0]?.cwd).toBe("/Users/dev/gptme-proj");

			const usage = await provider.readUsage(paths);
			expect(usage.records.length).toBe(2);
			expect(usage.records[0]?.model).toBe("openrouter/z-ai/glm-5.3-flash");
			expect(usage.records[0]?.inputTokens).toBe(320);
			expect(usage.records[0]?.outputTokens).toBe(60);
			expect(usage.records[0]?.cacheReadTokens).toBe(80);
			expect(usage.records[0]?.cacheWriteTokens).toBe(10);
			expect(usage.records[0]?.costUsd).toBe(0.004); // cost_source === "provider"

			// cost_source === "estimated" must NOT be trusted -> null
			expect(usage.records[1]?.costUsd).toBeNull();
			expect(usage.messages.get("gptme:2026-04-01-fix-bug")).toBe(1);

			const g1 = usage.records[1];
			if (!g1) throw new Error("Expected g1");
			const cost = calculateTokensCost(g1, {
				input: 1,
				output: 2,
				cacheRead: null,
				cacheWrite: null,
				reasoning: null,
			});
			expect(cost).toBeCloseTo((100 * 1 + 30 * 2) / 1_000_000, 10);
		});

		test("skips system rows and preserves tool outputs in transcript", async () => {
			const tx = await provider.readTranscript(
				paths,
				"gptme:2026-04-01-fix-bug",
			);
			expect(tx).not.toBeNull();
			expect(tx?.items.some((i) => i.role === "system")).toBe(false);
			expect(
				tx?.items.some((i) => i.kind === "tool_call" && i.name === "shell"),
			).toBe(true);
			expect(
				tx?.items.some(
					(i) => i.kind === "tool_result" && i.output === "total 8",
				),
			).toBe(true);
		});
	});

	describe("IflowProvider", () => {
		const iflowHome = path.join(FIXTURES_DIR, "iflow");
		const paths = new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: "/tmp/no-home",
				env: { IFLOW_HOME: iflowHome },
			}),
		);
		const provider = new IflowProvider();

		test("discovers session-*.jsonl without fork splitting and deduplicates streaming snapshots by message.id", async () => {
			expect(await provider.isAvailable(paths)).toBe(true);
			expect(await provider.computeFingerprint(paths)).toMatch(
				/^v12:1:[a-f0-9]+$/,
			);

			const sessions = await provider.discoverSessions(paths);
			expect(sessions.length).toBe(1);
			expect(sessions[0]?.sessionId).toBe("iflow-1");
			expect(sessions[0]?.title).toBe("Inspect Cargo.toml");

			const usage = await provider.readUsage(paths);
			// resp-if-1 had 0 tokens then 350/75; resp-if-3 had 420/25 -> 2 unique non-zero records
			expect(usage.records.length).toBe(2);
			expect(usage.records[0]?.inputTokens).toBe(350);
			expect(usage.records[0]?.outputTokens).toBe(75);
			expect(usage.records[0]?.cacheReadTokens).toBe(50);
			expect(usage.messages.get("iflow-1")).toBe(1); // isMeta and tool_result-only excluded!

			const if0 = usage.records[0];
			if (!if0) throw new Error("Expected if0");
			const cost = calculateTokensCost(if0, {
				input: 0.5,
				output: 2.0,
				cacheRead: 0.1,
				cacheWrite: null,
				reasoning: null,
			});
			expect(cost).toBeCloseTo(
				(350 * 0.5 + 75 * 2.0 + 50 * 0.1) / 1_000_000,
				10,
			);
		});

		test("coalesces streaming bursts, skips isMeta rows, and extracts nested tool_result outputs", async () => {
			const tx = await provider.readTranscript(paths, "iflow-1");
			expect(tx).not.toBeNull();
			expect(
				tx?.items.some((i) => i.text?.includes("Injected system context")),
			).toBe(false);

			const toolCalls = tx?.items.filter((i) => i.kind === "tool_call");
			expect(toolCalls?.length).toBe(2); // if-tc-1 deduped across if-a-1 & if-a-2, if-tc-2 added
			const toolResults = tx?.items.filter((i) => i.kind === "tool_result");
			expect(toolResults?.length).toBe(1);
			expect(toolResults?.[0]?.output).toContain('name="demo"');
		});
	});

	describe("MuxProvider", () => {
		const muxHome = path.join(FIXTURES_DIR, "mux");
		const paths = new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: "/tmp/no-home",
				env: { MUX_HOME: muxHome },
			}),
		);
		const provider = new MuxProvider();

		test("discovers workspaces, subagent-transcripts, and avoids double-counting session-usage.json + chat.jsonl", async () => {
			expect(await provider.isAvailable(paths)).toBe(true);
			expect(await provider.computeFingerprint(paths)).toMatch(
				/^v12:\d+:[a-f0-9]+$/,
			);

			const sessions = await provider.discoverSessions(paths);
			expect(sessions.length).toBe(3);

			const sub = sessions.find((s) => s.sessionId === "mux-sub-1");
			expect(sub?.isSubagent).toBe(true);
			expect(sub?.parentSessionId).toBe("mux-ws-1");

			const usage = await provider.readUsage(paths);

			// mux-ws-1 MUST come from session-usage.json ONLY (ignoring 9999 in chat.jsonl!)
			const ws1Recs = usage.records.filter((r) => r.sessionId === "mux-ws-1");
			expect(ws1Recs.length).toBe(1);
			expect(ws1Recs[0]?.model).toBe("claude-opus-4-6");
			expect(ws1Recs[0]?.pricingModel).toBe("anthropic/claude-opus-4-6");
			expect(ws1Recs[0]?.inputTokens).toBe(500);
			expect(ws1Recs[0]?.cacheReadTokens).toBe(1000);
			expect(ws1Recs[0]?.cacheWriteTokens).toBe(100);
			expect(ws1Recs[0]?.outputTokens).toBe(250); // output(200) + reasoning(50)
			expect(ws1Recs[0]?.reasoningTokens).toBe(50);
			expect(ws1Recs[0]?.costUsd).toBeCloseTo(
				0.0075 + 0.0015 + 0.001875 + 0.015 + 0.00375,
				10,
			);

			// mux-ws-2 falls back to chat.jsonl: input(500) - cached(150) = 350, output=80
			const ws2Recs = usage.records.filter((r) => r.sessionId === "mux-ws-2");
			expect(ws2Recs.length).toBe(1);
			expect(ws2Recs[0]?.model).toBe("gpt-4o");
			expect(ws2Recs[0]?.pricingModel).toBe("openai/gpt-4o");
			expect(ws2Recs[0]?.inputTokens).toBe(350);
			expect(ws2Recs[0]?.cacheReadTokens).toBe(150);
			expect(ws2Recs[0]?.outputTokens).toBe(80);

			// User messages counted for top-level workspaces only
			expect(usage.messages.get("mux-ws-1")).toBe(1);
			expect(usage.messages.get("mux-ws-2")).toBe(1);
			expect(usage.messages.has("mux-sub-1")).toBe(false);

			const subRec = usage.records.find((r) => r.sessionId === "mux-sub-1");
			expect(subRec?.isSubagent).toBe(true);
			expect(subRec?.parentSessionId).toBe("mux-ws-1");
			expect(subRec?.subagentRole).toBe("reviewer");
			expect(subRec?.subagentType).toBe("subagent");

			const ws0 = ws1Recs[0];
			if (!ws0 || ws0.costUsd == null) throw new Error("Expected ws0 costUsd");
			const cost = calculateTokensCost(ws0, {
				input: 15,
				output: 75,
				cacheRead: 1.5,
				cacheWrite: 18.75,
				reasoning: 75,
			});
			expect(cost).toBeCloseTo(ws0.costUsd, 8);
		});

		test("parses Mux chat.jsonl reasoning, dynamic-tool parts, and subagent transcripts", async () => {
			const tx = await provider.readTranscript(paths, "mux-ws-1");
			expect(tx).not.toBeNull();
			expect(tx?.items.some((i) => i.kind === "reasoning")).toBe(true);
			expect(
				tx?.items.some((i) => i.kind === "tool_call" && i.name === "bash"),
			).toBe(true);
			expect(
				tx?.items.some(
					(i) => i.kind === "tool_result" && i.output === "5 passed",
				),
			).toBe(true);

			const subTx = await provider.readTranscript(paths, "mux-sub-1");
			expect(subTx?.isSubagent).toBe(true);
			expect(subTx?.parentSessionId).toBe("mux-ws-1");
		});
	});
});
