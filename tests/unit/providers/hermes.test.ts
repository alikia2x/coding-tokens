import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { calculateTokensCost } from "../../../src/pricing/modelsdev";
import { HermesProvider } from "../../../src/providers/hermes";
import { seedHermesFixtures } from "../../fixtures/harnesses/hermes/builder";

describe("HermesProvider", () => {
	const suiteTmp = mkdtempSync(path.join(os.tmpdir(), "ct-hermes-test-"));

	afterAll(() => {
		rmSync(suiteTmp, { recursive: true, force: true });
	});

	function createPaths(hermesHome?: string) {
		return new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: path.join(suiteTmp, "home"),
				env: hermesHome ? { HERMES_HOME: hermesHome } : undefined,
			}),
		);
	}

	test("discovers primary and profile databases plus parent and cron subagent lineage", async () => {
		const provider = new HermesProvider();
		expect(provider.metadata.id).toBe("hermes");
		expect(
			await provider.isAvailable(createPaths(path.join(suiteTmp, "missing"))),
		).toBe(false);

		const hermesHome = path.join(suiteTmp, "hermes-home");
		seedHermesFixtures(hermesHome);
		const paths = createPaths(hermesHome);

		expect(await provider.isAvailable(paths)).toBe(true);
		const discovered = await provider.discoverSessions(paths);
		const ids = discovered.map((s) => s.sessionId);
		expect(ids).toContain("hermes-main-1");
		expect(ids).toContain("cron_nightly_build");
		expect(ids).toContain("hermes-profile-1");

		const cron = discovered.find((s) => s.sessionId === "cron_nightly_build");
		expect(cron?.isSubagent).toBe(true);
		expect(cron?.parentSessionId).toBe("hermes-main-1");
		expect(cron?.subagentType).toBe("cron");
	});

	test("prefers session_model_usage over sessions summary and falls back cleanly when missing", async () => {
		const provider = new HermesProvider();
		const hermesHome = path.join(suiteTmp, "hermes-usage");
		const { primaryDbPath } = seedHermesFixtures(hermesHome);
		const paths = createPaths(hermesHome);

		const usage = await provider.readUsage(paths);
		expect(usage.available).toBe(true);
		expect(usage.messages.size).toBe(2);
		expect(new Set(usage.records.map((r) => r.sessionId)).size).toBe(3);

		// hermes-main-1 must use session_model_usage (2500 input), NOT sessions row (9999)
		const mainRecs = usage.records.filter(
			(r) => r.sessionId === "hermes-main-1",
		);
		expect(mainRecs).toHaveLength(1);
		expect(mainRecs[0]?.inputTokens).toBe(2500);
		expect(mainRecs[0]?.cacheReadTokens).toBe(6000);
		expect(mainRecs[0]?.reasoningTokens).toBe(120);
		expect(mainRecs[0]?.costUsd).toBeCloseTo(0.025, 6);

		// cron_nightly_build falls back to sessions table totals
		const cronRec = usage.records.find(
			(r) => r.sessionId === "cron_nightly_build",
		);
		expect(cronRec).toBeDefined();
		expect(cronRec?.inputTokens).toBe(1200);
		expect(cronRec?.isSubagent).toBe(true);

		for (const rec of usage.records) {
			const cost = calculateTokensCost(rec, {
				input: 3,
				output: 15,
				cacheRead: 0.3,
				cacheWrite: 3.75,
				reasoning: null,
			});
			expect(Number.isFinite(cost)).toBe(true);
			expect(cost).toBeGreaterThan(0);
		}

		const fp1 = await provider.computeFingerprint(paths);
		expect(fp1.startsWith("v12:")).toBe(true);
		const future = new Date(Date.now() + 5000);
		utimesSync(primaryDbPath, future, future);
		expect(await provider.computeFingerprint(paths)).not.toBe(fp1);
	});

	test("reconstructs message and tool transcripts across primary and profile dbs", async () => {
		const provider = new HermesProvider();
		const hermesHome = path.join(suiteTmp, "hermes-tx");
		seedHermesFixtures(hermesHome);
		const paths = createPaths(hermesHome);

		const tx = await provider.readTranscript(paths, "hermes-main-1");
		expect(tx).not.toBeNull();
		expect(tx?.items.some((i) => i.kind === "reasoning")).toBe(true);
		expect(
			tx?.items.some((i) => i.kind === "tool_call" && i.name === "terminal"),
		).toBe(true);
		expect(tx?.items.some((i) => i.kind === "tool_result")).toBe(true);

		const profileTx = await provider.readTranscript(paths, "hermes-profile-1");
		expect(profileTx).not.toBeNull();
		expect(profileTx?.title).toBe("Work profile check");
		expect(profileTx?.cwd).toBe("/Users/dev/work");
		expect(profileTx?.items.some((i) => i.role === "user")).toBe(true);
	});
});
