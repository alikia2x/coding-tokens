import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { calculateTokensCost } from "../../../src/pricing/modelsdev";
import { ForgeProvider } from "../../../src/providers/forge";
import { seedForgeDb } from "../../fixtures/harnesses/forge/builder";

describe("ForgeProvider", () => {
	const suiteTmp = mkdtempSync(path.join(os.tmpdir(), "ct-forge-test-"));

	afterAll(() => {
		rmSync(suiteTmp, { recursive: true, force: true });
	});

	function createPaths(forgeDir?: string) {
		return new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: path.join(suiteTmp, "home"),
				env: forgeDir ? { FORGE_DIR: forgeDir } : undefined,
			}),
		);
	}

	test("discovers .forge.db conversations and extracts embedded <current_working_directory>", async () => {
		const provider = new ForgeProvider();
		expect(provider.metadata.id).toBe("forge");
		expect(
			await provider.isAvailable(createPaths(path.join(suiteTmp, "missing"))),
		).toBe(false);

		const forgeDir = path.join(suiteTmp, "forge-data");
		seedForgeDb(forgeDir);
		const paths = createPaths(forgeDir);

		expect(await provider.isAvailable(paths)).toBe(true);
		const discovered = await provider.discoverSessions(paths);
		expect(discovered).toHaveLength(2);

		const main = discovered.find((s) => s.sessionId === "forge-conv-1");
		expect(main?.cwd).toBe("/Users/dev/forge-repo");
		expect(main?.title).toBe("Audit webhook handler");
	});

	test("subtracts cached_tokens from prompt_tokens and falls back to metrics only when item.usage is absent", async () => {
		const provider = new ForgeProvider();
		const forgeDir = path.join(suiteTmp, "forge-usage");
		const dbPath = seedForgeDb(forgeDir);
		const paths = createPaths(forgeDir);

		const usage = await provider.readUsage(paths);
		expect(usage.available).toBe(true);
		expect(usage.messages.size).toBe(2);
		expect(usage.messages.get("forge-conv-1")).toBe(1);
		expect(usage.messages.get("forge-conv-metrics-only")).toBe(1);

		const mainRecs = usage.records.filter(
			(r) => r.sessionId === "forge-conv-1",
		);
		expect(mainRecs).toHaveLength(2);
		// Turn 1: 10000 prompt - 8000 cached = 2000 uncached
		expect(mainRecs[0]?.inputTokens).toBe(2000);
		expect(mainRecs[0]?.cacheReadTokens).toBe(8000);
		expect(mainRecs[0]?.outputTokens).toBe(350);
		// Turn 2: 11000 prompt - 9500 cached = 1500 uncached
		expect(mainRecs[1]?.inputTokens).toBe(1500);
		expect(mainRecs[1]?.cacheReadTokens).toBe(9500);

		const metricsOnly = usage.records.filter(
			(r) => r.sessionId === "forge-conv-metrics-only",
		);
		expect(metricsOnly).toHaveLength(1);
		expect(metricsOnly[0]?.inputTokens).toBe(1000); // 4000 - 3000 cached
		expect(metricsOnly[0]?.cacheReadTokens).toBe(3000);
		expect(metricsOnly[0]?.outputTokens).toBe(250);

		for (const rec of usage.records) {
			const cost = calculateTokensCost(rec, {
				input: 3,
				output: 15,
				cacheRead: 0.3,
				cacheWrite: null,
				reasoning: null,
			});
			expect(Number.isFinite(cost)).toBe(true);
			expect(cost).toBeGreaterThan(0);
		}

		const fp1 = await provider.computeFingerprint(paths);
		expect(fp1.startsWith("v12:")).toBe(true);
		const future = new Date(Date.now() + 5000);
		utimesSync(dbPath, future, future);
		expect(await provider.computeFingerprint(paths)).not.toBe(fp1);
	});

	test("reads transcripts with reasoning_details, tool_calls, and tool outputs", async () => {
		const provider = new ForgeProvider();
		const forgeDir = path.join(suiteTmp, "forge-tx");
		seedForgeDb(forgeDir);
		const paths = createPaths(forgeDir);

		const tx = await provider.readTranscript(paths, "forge-conv-1");
		expect(tx).not.toBeNull();
		expect(tx?.items.some((i) => i.kind === "reasoning")).toBe(true);
		expect(
			tx?.items.some((i) => i.kind === "tool_call" && i.name === "fs_read"),
		).toBe(true);
		expect(
			tx?.items.some(
				(i) =>
					i.kind === "tool_result" &&
					(i.text ?? "").includes("verifySignature"),
			),
		).toBe(true);
	});
});
