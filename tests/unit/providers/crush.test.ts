import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { calculateTokensCost } from "../../../src/pricing/modelsdev";
import { CrushProvider } from "../../../src/providers/crush";
import { seedCrushFixtures } from "../../fixtures/harnesses/crush/builder";

describe("CrushProvider", () => {
	const suiteTmp = mkdtempSync(path.join(os.tmpdir(), "ct-crush-test-"));

	afterAll(() => {
		rmSync(suiteTmp, { recursive: true, force: true });
	});

	function createPaths(crushDataDir?: string) {
		return new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: path.join(suiteTmp, "home"),
				env: crushDataDir ? { CRUSH_DATA_DIR: crushDataDir } : undefined,
			}),
		);
	}

	test("discovers root and subagent sessions and maps CWD from projects.json", async () => {
		const provider = new CrushProvider();
		expect(provider.metadata.id).toBe("crush");
		expect(
			await provider.isAvailable(createPaths(path.join(suiteTmp, "missing"))),
		).toBe(false);

		const dataDir = path.join(suiteTmp, "crush-data");
		seedCrushFixtures(dataDir);
		const paths = createPaths(dataDir);

		expect(await provider.isAvailable(paths)).toBe(true);
		const discovered = await provider.discoverSessions(paths);
		expect(discovered).toHaveLength(2);

		const root = discovered.find((s) => s.sessionId === "crush-root-1");
		expect(root?.cwd).toBe("/Users/dev/workspace/crush-app");
		expect(root?.isSubagent).toBeFalsy();

		const sub = discovered.find((s) => s.sessionId === "crush-sub-1");
		expect(sub?.isSubagent).toBe(true);
		expect(sub?.parentSessionId).toBe("crush-root-1");
	});

	test("preserves authoritative root sessions.cost without double-counting rolled-up subagents or fabricating splits", async () => {
		const provider = new CrushProvider();
		const dataDir = path.join(suiteTmp, "crush-usage");
		const { dbPath } = seedCrushFixtures(dataDir);
		const paths = createPaths(dataDir);

		const usage = await provider.readUsage(paths);
		expect(usage.available).toBe(true);
		expect(usage.records).toHaveLength(1);
		expect(usage.records[0]?.sessionId).toBe("crush-root-1");
		expect(usage.records[0]?.costUsd).toBeCloseTo(0.0875, 6);
		expect(usage.records[0]?.inputTokens).toBe(8200);
		expect(usage.records[0]?.outputTokens).toBe(1400);

		const first = usage.records[0];
		expect(first).toBeDefined();
		if (!first) return;
		const sanityCost = calculateTokensCost(first, {
			input: 3,
			output: 15,
			cacheRead: null,
			cacheWrite: null,
			reasoning: null,
		});
		expect(Number.isFinite(sanityCost)).toBe(true);
		expect(sanityCost).toBeGreaterThan(0);

		const fp1 = await provider.computeFingerprint(paths);
		expect(fp1.startsWith("v12:")).toBe(true);
		const future = new Date(Date.now() + 5000);
		utimesSync(dbPath, future, future);
		expect(await provider.computeFingerprint(paths)).not.toBe(fp1);
	});

	test("extracts transcripts with parts and subagent parent lineage", async () => {
		const provider = new CrushProvider();
		const dataDir = path.join(suiteTmp, "crush-tx");
		seedCrushFixtures(dataDir);
		const paths = createPaths(dataDir);

		const rootTx = await provider.readTranscript(paths, "crush-root-1");
		expect(rootTx).not.toBeNull();
		expect(rootTx?.items.some((i) => i.kind === "reasoning")).toBe(true);
		expect(
			rootTx?.items.some((i) => i.kind === "tool_call" && i.name === "bash"),
		).toBe(true);
		expect(rootTx?.items.some((i) => i.kind === "tool_result")).toBe(true);

		const subTx = await provider.readTranscript(paths, "crush-sub-1");
		expect(subTx?.isSubagent).toBe(true);
		expect(subTx?.parentSessionId).toBe("crush-root-1");
	});
});
