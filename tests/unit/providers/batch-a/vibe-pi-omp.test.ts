import { describe, expect, test } from "bun:test";
import path from "node:path";
import { MockOsEnvProvider } from "../../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../../src/platform/paths";
import { calculateTokensCost } from "../../../../src/pricing/modelsdev";
import { OmpProvider } from "../../../../src/providers/omp";
import { PiProvider } from "../../../../src/providers/pi";
import { VibeProvider } from "../../../../src/providers/vibe";

const FIXTURES_DIR = path.resolve(
	import.meta.dir,
	"../../../fixtures/harnesses",
);

describe("Batch A: Vibe, Pi, OMP providers", () => {
	describe("VibeProvider", () => {
		const vibeHome = path.join(FIXTURES_DIR, "vibe");
		const paths = new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: "/tmp/no-home",
				env: { VIBE_HOME: vibeHome },
			}),
		);
		const provider = new VibeProvider();

		test("discovers unified, unified subagent, Vibe 2.x, and Vibe 1.x sessions", async () => {
			expect(await provider.isAvailable(paths)).toBe(true);
			expect(await provider.computeFingerprint(paths)).toMatch(
				/^v12:\d+:[a-f0-9]+$/,
			);

			const sessions = await provider.discoverSessions(paths);
			expect(sessions.length).toBe(4);

			const uni = sessions.find((s) => s.sessionId === "vibe-uni-1");
			expect(uni?.cwd).toBe("/Users/dev/vibe-proj");
			expect(uni?.isSubagent).toBe(false);

			const sub = sessions.find((s) => s.sessionId === "vibe-sub-1");
			expect(sub?.isSubagent).toBe(true);
			expect(sub?.parentSessionId).toBe("vibe-uni-1");
			expect(sub?.subagentRole).toBe("explorer");

			expect(sessions.find((s) => s.sessionId === "vibe-leg2-1")).toBeDefined();
			expect(sessions.find((s) => s.sessionId === "vibe-leg1-1")).toBeDefined();
		});

		test("reconciles unified journal + rotated envelope without double-counting and handles legacy stats", async () => {
			const usage = await provider.readUsage(paths);

			// Unified vibe-uni-1:
			// Journal: rawInput=800, cacheRead=200, cacheWrite=50 -> uncached=550, output=180, reasoning=30
			// Envelope: input=1200, cached=300, cacheWrite=50, output=250
			// Residual: resRawIn=400, resCached=100, resCacheWrite=0 -> resUncached=300, resOut=70
			// Total across vibe-uni-1: input=550+300=850, cacheRead=200+100=300, cacheWrite=50, output=180+70=250 (NO double-counting!)
			const uniRecs = usage.records.filter((r) => r.sessionId === "vibe-uni-1");
			expect(uniRecs.length).toBe(2);
			const sumIn = uniRecs.reduce((a, r) => a + r.inputTokens, 0);
			const sumOut = uniRecs.reduce((a, r) => a + r.outputTokens, 0);
			const sumCr = uniRecs.reduce((a, r) => a + r.cacheReadTokens, 0);
			const sumCw = uniRecs.reduce((a, r) => a + r.cacheWriteTokens, 0);
			expect(sumIn).toBe(850);
			expect(sumOut).toBe(250);
			expect(sumCr).toBe(300);
			expect(sumCw).toBe(50);

			// Legacy 2.x: prompt=600, cached=100 -> uncached=500, output=140
			const leg2 = usage.records.find((r) => r.sessionId === "vibe-leg2-1");
			expect(leg2?.inputTokens).toBe(500);
			expect(leg2?.cacheReadTokens).toBe(100);
			expect(leg2?.outputTokens).toBe(140);

			// Legacy 1.x: prompt=400, output=90
			const leg1 = usage.records.find((r) => r.sessionId === "vibe-leg1-1");
			expect(leg1?.inputTokens).toBe(400);
			expect(leg1?.outputTokens).toBe(90);

			expect(usage.messages.get("vibe-uni-1")).toBe(1);
			expect(usage.messages.has("vibe-sub-1")).toBe(false);

			const subRec = usage.records.find((r) => r.sessionId === "vibe-sub-1");
			expect(subRec?.isSubagent).toBe(true);
			expect(subRec?.parentSessionId).toBe("vibe-uni-1");
			expect(subRec?.subagentRole).toBe("explorer");
			expect(subRec?.subagentType).toBe("task");

			const u0 = uniRecs[0];
			if (!u0) throw new Error("Expected u0");
			const cost = calculateTokensCost(u0, {
				input: 0.4,
				output: 2.0,
				cacheRead: 0.1,
				cacheWrite: 0.5,
				reasoning: null,
			});
			expect(cost).toBeCloseTo(
				(550 * 0.4 + 180 * 2.0 + 200 * 0.1 + 50 * 0.5) / 1_000_000,
				10,
			);
		});

		test("reconstructs unified chunks+journal and legacy 2.x transcripts", async () => {
			const uniTx = await provider.readTranscript(paths, "vibe-uni-1");
			expect(uniTx).not.toBeNull();
			expect(uniTx?.items.some((i) => i.kind === "reasoning")).toBe(true);
			expect(
				uniTx?.items.some(
					(i) => i.kind === "tool_call" && i.name === "read_file",
				),
			).toBe(true);
			expect(uniTx?.items.some((i) => i.kind === "tool_result")).toBe(true);

			const leg2Tx = await provider.readTranscript(paths, "vibe-leg2-1");
			expect(
				leg2Tx?.items.some((i) => i.kind === "tool_call" && i.name === "grep"),
			).toBe(true);
		});
	});

	describe("PiProvider", () => {
		const piHome = path.join(FIXTURES_DIR, "pi");
		const paths = new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: "/tmp/no-home",
				env: { PI_CODING_AGENT_DIR: piHome },
			}),
		);
		const provider = new PiProvider();

		test("discovers v3 sessions and resolves parentSession lineage", async () => {
			expect(await provider.isAvailable(paths)).toBe(true);
			expect(await provider.computeFingerprint(paths)).toMatch(
				/^v12:2:[a-f0-9]+$/,
			);

			const sessions = await provider.discoverSessions(paths);
			expect(sessions.length).toBe(2);

			const fork = sessions.find((s) => s.sessionId === "pi-fork-1");
			expect(fork?.parentSessionId).toBe("pi-root-1");
			expect(fork?.cwd).toBe("/Users/dev/pi-proj");
		});

		test("deduplicates forked assistant copies across files via responseId", async () => {
			const usage = await provider.readUsage(paths);
			// pi-root-1 has resp-pi-1 + compaction (2 records); pi-fork-1 copies resp-pi-1 + adds resp-pi-2 (1 unique record)
			// Total unique records = 3 (resp-pi-1 counted ONCE!)
			expect(usage.records.length).toBe(3);
			const resp1Records = usage.records.filter(
				(r) => r.messageId === "resp-pi-1",
			);
			expect(resp1Records.length).toBe(1);
			expect(resp1Records[0]?.inputTokens).toBe(400);
			expect(resp1Records[0]?.outputTokens).toBe(120); // includes reasoning 40
			expect(resp1Records[0]?.reasoningTokens).toBe(40);
			expect(resp1Records[0]?.costUsd).toBe(0.015);

			const resp0 = resp1Records[0];
			if (!resp0) throw new Error("Expected resp0");
			const cost = calculateTokensCost(resp0, {
				input: 3,
				output: 15,
				cacheRead: 0.3,
				cacheWrite: 3.75,
				reasoning: 15,
			});
			// 400*3 + 80*15 + 40*15 + 200*0.3 + 50*3.75 = 1200 + 1800 + 60 + 187.5 = 3247.5 / 1M
			expect(cost).toBeCloseTo(3247.5 / 1_000_000, 10);
		});

		test("parses Pi transcript with thinking, toolCall, and toolResult", async () => {
			const tx = await provider.readTranscript(paths, "pi-root-1");
			expect(tx).not.toBeNull();
			expect(tx?.items.some((i) => i.kind === "reasoning")).toBe(true);
			expect(
				tx?.items.some((i) => i.kind === "tool_call" && i.name === "read"),
			).toBe(true);
			expect(tx?.items.some((i) => i.kind === "tool_result")).toBe(true);
		});
	});

	describe("OmpProvider", () => {
		const ompFixtureHome = path.join(FIXTURES_DIR, "omp");
		const piFixtureHome = path.join(FIXTURES_DIR, "pi");
		// Put omp under ~/.omp/agent while PI_CODING_AGENT_DIR points elsewhere -> must remain isolated!
		// Wait: fixture layout is tests/fixtures/harnesses/omp/sessions/..., so point homeDir to a temp/virtual parent?
		// PlatformPathService maps omp to `${home}/.omp/agent` — test with PI_CODING_AGENT_DIR pointing to piFixtureHome
		// and a symlink-free path or check isolation directly!
		const ompParentHome = path.join(FIXTURES_DIR);
		// Let's check: omp path is `${home}/.omp/agent`. Let's test via a tiny temp dir or copy? Even simpler: let's keep fixture under a subdir or test isolation using MockOsEnvProvider!
		test("isolates from PI_CODING_AGENT_DIR and resolves nested <session>/<AgentName>.jsonl subagents", async () => {
			const fs = await import("node:fs");
			const os = await import("node:os");
			const tmpHome = path.join(
				os.tmpdir(),
				`ct-omp-home-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
			);
			const ompAgentDir = path.join(tmpHome, ".omp", "agent");
			fs.mkdirSync(ompAgentDir, { recursive: true });
			fs.cpSync(
				path.join(ompFixtureHome, "sessions"),
				path.join(ompAgentDir, "sessions"),
				{ recursive: true },
			);

			try {
				const paths = new DefaultPlatformPathService(
					new MockOsEnvProvider({
						platform: "darwin",
						home: tmpHome,
						env: { PI_CODING_AGENT_DIR: piFixtureHome },
					}),
				);
				const omp = new OmpProvider();
				expect(await omp.isAvailable(paths)).toBe(true);
				expect(await omp.computeFingerprint(paths)).toMatch(
					/^v12:2:[a-f0-9]+$/,
				);

				const sessions = await omp.discoverSessions(paths);
				expect(sessions.length).toBe(2);
				expect(sessions.some((s) => s.sessionId === "pi-root-1")).toBe(false);

				const parent = sessions.find((s) => s.sessionId === "omp-parent-1");
				expect(parent?.title).toBe("OMP Parent Task");
				expect(parent?.isSubagent).toBe(false);

				const sub = sessions.find((s) => s.sessionId === "omp-sub-explore");
				expect(sub?.isSubagent).toBe(true);
				expect(sub?.parentSessionId).toBe("omp-parent-1");
				expect(sub?.subagentRole).toBe("explore");

				const usage = await omp.readUsage(paths);
				expect(usage.records.length).toBe(2);
				expect(usage.messages.get("omp-parent-1")).toBe(1);
				expect(usage.messages.has("omp-sub-explore")).toBe(false);
				const subRec = usage.records.find(
					(r) => r.sessionId === "omp-sub-explore",
				);
				expect(subRec?.isSubagent).toBe(true);
				expect(subRec?.parentSessionId).toBe("omp-parent-1");
				expect(subRec?.subagentRole).toBe("explore");
				expect(subRec?.subagentType).toBe("subagent");

				const subTx = await omp.readTranscript(paths, "omp-sub-explore");
				expect(subTx?.isSubagent).toBe(true);
				expect(subTx?.parentSessionId).toBe("omp-parent-1");
				expect(
					subTx?.items.some((i) => i.kind === "tool_call" && i.name === "ls"),
				).toBe(true);
			} finally {
				fs.rmSync(tmpHome, { recursive: true, force: true });
			}
			expect(ompParentHome).toBeTruthy();
		});
	});
});
