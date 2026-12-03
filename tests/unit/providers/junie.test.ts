import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { calculateTokensCost } from "../../../src/pricing/modelsdev";
import { JunieProvider } from "../../../src/providers/junie";
import { seedJunieFixtures } from "../../fixtures/harnesses/junie/builder";

describe("JunieProvider", () => {
	const suiteTmp = mkdtempSync(path.join(os.tmpdir(), "ct-junie-test-"));

	afterAll(() => {
		rmSync(suiteTmp, { recursive: true, force: true });
	});

	function createPaths(junieHome?: string) {
		return new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: path.join(suiteTmp, "home"),
				env: junieHome ? { JUNIE_HOME: junieHome } : undefined,
			}),
		);
	}

	test("discovers sessions/*/events.jsonl and summary.json metadata", async () => {
		const provider = new JunieProvider();
		expect(provider.metadata.id).toBe("junie");
		expect(
			await provider.isAvailable(createPaths(path.join(suiteTmp, "missing"))),
		).toBe(false);

		const junieHome = path.join(suiteTmp, "junie-disc");
		seedJunieFixtures(junieHome);
		const paths = createPaths(junieHome);

		expect(await provider.isAvailable(paths)).toBe(true);
		const discovered = await provider.discoverSessions(paths);
		expect(discovered).toHaveLength(1);
		expect(discovered[0]?.sessionId).toBe("session-260406-120000-001");
		expect(discovered[0]?.cwd).toBe("/Users/dev/junie-kotlin-app");
		expect(discovered[0]?.title).toBe("Add Kotlin coroutine retry");
	});

	test("deduplicates replayed LlmResponseMetadataEvent rows, skips snapshots, and back-anchors latency", async () => {
		const provider = new JunieProvider();
		const junieHome = path.join(suiteTmp, "junie-usage");
		const { eventsPath } = seedJunieFixtures(junieHome);
		const paths = createPaths(junieHome);

		const usage = await provider.readUsage(paths);
		expect(usage.available).toBe(true);
		expect(usage.messages.get("session-260406-120000-001")).toBe(1);
		expect(usage.records).toHaveLength(1); // replayed duplicate collapsed!

		const rec = usage.records[0];
		expect(rec).toBeDefined();
		if (!rec) return;
		expect(rec.inputTokens).toBe(1600);
		expect(rec.outputTokens).toBe(400); // 320 + 80 reasoning
		expect(rec.reasoningTokens).toBe(80);
		expect(rec.cacheReadTokens).toBe(4200);
		expect(rec.cacheWriteTokens).toBe(300);
		expect(rec.costUsd).toBeCloseTo(0.021, 6);
		expect(rec.timestamp).toBe(1775130010000 - 2500);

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
		utimesSync(eventsPath, future, future);
		expect(await provider.computeFingerprint(paths)).not.toBe(fp1);
	});

	test("parses UserPromptEvent even when prompt mentions skipped snapshot kind and reads ResultBlockUpdatedEvent", async () => {
		const provider = new JunieProvider();
		const junieHome = path.join(suiteTmp, "junie-tx");
		seedJunieFixtures(junieHome);
		const paths = createPaths(junieHome);

		const tx = await provider.readTranscript(
			paths,
			"session-260406-120000-001",
		);
		expect(tx).not.toBeNull();
		const users = tx?.items.filter((i) => i.role === "user") ?? [];
		expect(users).toHaveLength(1);
		expect(users[0]?.text).toContain("AgentStateUpdatedEvent");
		const assistants =
			tx?.items.filter((i) => i.role === "assistant" && i.kind === "message") ??
			[];
		expect(assistants).toHaveLength(1);
		expect(assistants[0]?.text).toBe("Added exponential backoff retry helper.");
	});
});
