import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { calculateTokensCost } from "../../../src/pricing/modelsdev";
import { AmpProvider } from "../../../src/providers/amp";
import { seedAmpFixtures } from "../../fixtures/harnesses/amp/builder";

describe("AmpProvider", () => {
	const suiteTmp = mkdtempSync(path.join(os.tmpdir(), "ct-amp-test-"));

	afterAll(() => {
		rmSync(suiteTmp, { recursive: true, force: true });
	});

	function createPaths(ampDataDir?: string) {
		return new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: path.join(suiteTmp, "home"),
				env: ampDataDir ? { AMP_DATA_DIR: ampDataDir } : undefined,
			}),
		);
	}

	test("discovers T-*.json threads and extracts workspace tree CWD", async () => {
		const provider = new AmpProvider();
		expect(provider.metadata.id).toBe("amp");
		expect(
			await provider.isAvailable(createPaths(path.join(suiteTmp, "missing"))),
		).toBe(false);

		const dataDir = path.join(suiteTmp, "amp-disc");
		seedAmpFixtures(dataDir);
		const paths = createPaths(dataDir);

		expect(await provider.isAvailable(paths)).toBe(true);
		const discovered = await provider.discoverSessions(paths);
		expect(discovered).toHaveLength(1);
		expect(discovered[0]?.sessionId).toBe("T-amp-101");
		expect(discovered[0]?.cwd).toBe("/Users/dev/amp-service");
		expect(discovered[0]?.title).toBe("Add Amp rate limiter");
	});

	test("reconciles per-message usage with usageLedger.events without double-counting and preserves unmatched auxiliary ledger events", async () => {
		const provider = new AmpProvider();
		const dataDir = path.join(suiteTmp, "amp-usage");
		const { threadPath } = seedAmpFixtures(dataDir);
		const paths = createPaths(dataDir);

		const usage = await provider.readUsage(paths);
		expect(usage.available).toBe(true);
		expect(usage.messages.size).toBe(1);
		expect(usage.messages.get("T-amp-101")).toBe(1);
		expect(usage.records).toHaveLength(2);

		const sonnet = usage.records.find(
			(r) => r.model === "claude-sonnet-4-5-20250929",
		);
		expect(sonnet).toBeDefined();
		expect(sonnet?.inputTokens).toBe(1500);
		expect(sonnet?.outputTokens).toBe(320);
		expect(sonnet?.cacheReadTokens).toBe(4000);
		expect(sonnet?.cacheWriteTokens).toBe(600);
		expect(sonnet?.costUsd).toBeCloseTo(0.019, 6);

		const aux = usage.records.find((r) => r.model === "gpt-5");
		expect(aux).toBeDefined();
		expect(aux?.inputTokens).toBe(800);
		expect(aux?.outputTokens).toBe(200);
		expect(aux?.costUsd).toBeCloseTo(0.011, 6);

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
		utimesSync(threadPath, future, future);
		expect(await provider.computeFingerprint(paths)).not.toBe(fp1);
	});

	test("parses thinking, tool_use, and Amp toolUseID run.result transcripts", async () => {
		const provider = new AmpProvider();
		const dataDir = path.join(suiteTmp, "amp-tx");
		seedAmpFixtures(dataDir);
		const paths = createPaths(dataDir);

		const tx = await provider.readTranscript(paths, "T-amp-101");
		expect(tx).not.toBeNull();
		expect(tx?.items.some((i) => i.kind === "reasoning")).toBe(true);
		expect(
			tx?.items.some((i) => i.kind === "tool_call" && i.name === "Bash"),
		).toBe(true);
		expect(
			tx?.items.some((i) => i.kind === "tool_result" && i.text === "5 passed"),
		).toBe(true);
	});
});
