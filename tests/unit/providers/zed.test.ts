import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { calculateTokensCost } from "../../../src/pricing/modelsdev";
import { ZedProvider } from "../../../src/providers/zed";
import { seedZedDb } from "../../fixtures/harnesses/zed/builder";

describe("ZedProvider", () => {
	const suiteTmp = mkdtempSync(path.join(os.tmpdir(), "ct-zed-test-"));

	afterAll(() => {
		rmSync(suiteTmp, { recursive: true, force: true });
	});

	function createPaths(homeDir: string, zedDataDir?: string) {
		return new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: homeDir,
				env: zedDataDir ? { ZED_DATA_DIR: zedDataDir } : undefined,
			}),
		);
	}

	test("reports unavailable when database is absent and discovers zstd + json threads skipping imported:true", async () => {
		const provider = new ZedProvider();
		expect(provider.metadata.id).toBe("zed");

		const emptyPaths = createPaths(path.join(suiteTmp, "empty-home"));
		expect(await provider.isAvailable(emptyPaths)).toBe(false);

		const dataDir = path.join(suiteTmp, "zed-data");
		seedZedDb(dataDir);
		const paths = createPaths(path.join(suiteTmp, "home"), dataDir);
		expect(await provider.isAvailable(paths)).toBe(true);

		const discovered = await provider.discoverSessions(paths);
		const ids = discovered.map((s) => s.sessionId);
		expect(ids).toContain("zed-thread-main");
		expect(ids).toContain("zed-thread-sub");
		expect(ids).not.toContain("zed-thread-imported");

		const main = discovered.find((s) => s.sessionId === "zed-thread-main");
		expect(main?.cwd).toBe("/Users/dev/workspace/web-app");
		expect(main?.title).toBe("Implement auth middleware");

		const sub = discovered.find((s) => s.sessionId === "zed-thread-sub");
		expect(sub?.isSubagent).toBe(true);
		expect(sub?.parentSessionId).toBe("zed-thread-main");
	});

	test("prefers request_token_usage over cumulative fallback without double-counting and yields finite costs", async () => {
		const provider = new ZedProvider();
		const dataDir = path.join(suiteTmp, "zed-usage");
		const dbPath = seedZedDb(dataDir);
		const paths = createPaths(path.join(suiteTmp, "home-usage"), dataDir);

		const usage = await provider.readUsage(paths);
		expect(usage.available).toBe(true);
		expect(usage.messages.size).toBe(1);
		expect(new Set(usage.records.map((r) => r.sessionId)).size).toBe(2);

		const mainRecords = usage.records.filter(
			(r) => r.sessionId === "zed-thread-main",
		);
		expect(mainRecords).toHaveLength(2);
		const mainInputSum = mainRecords.reduce((acc, r) => acc + r.inputTokens, 0);
		const mainOutputSum = mainRecords.reduce(
			(acc, r) => acc + r.outputTokens,
			0,
		);
		expect(mainInputSum).toBe(2400);
		expect(mainOutputSum).toBe(750);

		const subRecords = usage.records.filter(
			(r) => r.sessionId === "zed-thread-sub",
		);
		expect(subRecords).toHaveLength(1);
		expect(subRecords[0]?.inputTokens).toBe(600);
		expect(subRecords[0]?.outputTokens).toBe(200);
		expect(subRecords[0]?.isSubagent).toBe(true);

		expect(
			usage.records.some((r) => r.sessionId === "zed-thread-imported"),
		).toBe(false);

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

		const discovered = await provider.discoverSessions(paths);
		const mainItem = discovered.find((d) => d.sessionId === "zed-thread-main");
		const single = await provider.readUsage(paths, mainItem);
		expect(single.records).toHaveLength(2);

		const fp1 = await provider.computeFingerprint(paths);
		expect(fp1.startsWith("v12:")).toBe(true);
		const future = new Date(Date.now() + 5000);
		utimesSync(dbPath, future, future);
		const fp2 = await provider.computeFingerprint(paths);
		expect(fp2).not.toBe(fp1);
	});

	test("reads transcripts with thinking, tool uses, and tool results", async () => {
		const provider = new ZedProvider();
		const dataDir = path.join(suiteTmp, "zed-tx");
		seedZedDb(dataDir);
		const paths = createPaths(path.join(suiteTmp, "home-tx"), dataDir);

		const tx = await provider.readTranscript(paths, "zed-thread-main");
		expect(tx).not.toBeNull();
		expect(tx?.sessionId).toBe("zed-thread-main");
		expect(tx?.items.some((i) => i.role === "user")).toBe(true);
		expect(tx?.items.some((i) => i.kind === "reasoning")).toBe(true);
		expect(
			tx?.items.some((i) => i.kind === "tool_call" && i.name === "read_file"),
		).toBe(true);
		expect(tx?.items.some((i) => i.kind === "tool_result")).toBe(true);
		expect(
			tx?.items.some((i) => i.role === "assistant" && i.kind === "message"),
		).toBe(true);
		expect(
			await provider.readTranscript(paths, "zed-thread-imported"),
		).toBeNull();
	});
});
