import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { calculateTokensCost } from "../../../src/pricing/modelsdev";
import { AugmentProvider } from "../../../src/providers/augment";
import { seedAugmentFixtures } from "../../fixtures/harnesses/augment/builder";

describe("AugmentProvider", () => {
	const suiteTmp = mkdtempSync(path.join(os.tmpdir(), "ct-augment-test-"));

	afterAll(() => {
		rmSync(suiteTmp, { recursive: true, force: true });
	});

	function createPaths(augmentHome?: string) {
		return new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: path.join(suiteTmp, "home"),
				env: augmentHome ? { AUGMENT_HOME: augmentHome } : undefined,
			}),
		);
	}

	test("discovers sessions/*.json files", async () => {
		const provider = new AugmentProvider();
		expect(provider.metadata.id).toBe("augment");
		expect(
			await provider.isAvailable(createPaths(path.join(suiteTmp, "missing"))),
		).toBe(false);

		const augHome = path.join(suiteTmp, "aug-disc");
		seedAugmentFixtures(augHome);
		const paths = createPaths(augHome);

		expect(await provider.isAvailable(paths)).toBe(true);
		const discovered = await provider.discoverSessions(paths);
		expect(discovered).toHaveLength(1);
		expect(discovered[0]?.sessionId).toBe("aug-sess-1");
		expect(discovered[0]?.cwd).toBe("/Users/dev/augment-repo");
		expect(discovered[0]?.title).toBe("Refactor database index builder");
	});

	test("enforces completed===true gate, takes last response_node usage, and keeps input_tokens uncached", async () => {
		const provider = new AugmentProvider();
		const augHome = path.join(suiteTmp, "aug-usage");
		const { sessionPath } = seedAugmentFixtures(augHome);
		const paths = createPaths(augHome);

		const usage = await provider.readUsage(paths);
		expect(usage.available).toBe(true);
		// Incomplete turn 2 MUST be excluded, and streamed node 1 superseded by last node!
		expect(usage.records).toHaveLength(1);

		const rec = usage.records[0];
		expect(rec).toBeDefined();
		if (!rec) return;
		expect(rec.inputTokens).toBe(1200); // NOT subtracted by cache_read (6000)
		expect(rec.outputTokens).toBe(380);
		expect(rec.cacheReadTokens).toBe(6000);
		expect(rec.cacheWriteTokens).toBe(400);
		expect(rec.costUsd).toBeNull(); // subAgentCostUsd intentionally ignored

		const cost = calculateTokensCost(rec, {
			input: 3,
			output: 15,
			cacheRead: 0.3,
			cacheWrite: 3.75,
			reasoning: null,
		});
		expect(Number.isFinite(cost)).toBe(true);
		expect(cost).toBeGreaterThan(0);

		const fp1 = await provider.computeFingerprint(paths);
		expect(fp1.startsWith("v12:")).toBe(true);
		const future = new Date(Date.now() + 5000);
		utimesSync(sessionPath, future, future);
		expect(await provider.computeFingerprint(paths)).not.toBe(fp1);
	});

	test("parses request_message, tool_use, and response text into transcripts", async () => {
		const provider = new AugmentProvider();
		const augHome = path.join(suiteTmp, "aug-tx");
		seedAugmentFixtures(augHome);
		const paths = createPaths(augHome);

		const tx = await provider.readTranscript(paths, "aug-sess-1");
		expect(tx).not.toBeNull();
		expect(
			tx?.items.some(
				(i) =>
					i.role === "user" && i.text === "Refactor database index builder",
			),
		).toBe(true);
		expect(
			tx?.items.some((i) => i.kind === "tool_call" && i.name === "view"),
		).toBe(true);
		expect(
			tx?.items.some(
				(i) =>
					i.role === "assistant" &&
					i.kind === "message" &&
					i.text === "Refactored index builder cleanly.",
			),
		).toBe(true);
	});
});
