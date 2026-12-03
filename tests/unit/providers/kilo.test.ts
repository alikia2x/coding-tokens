import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { calculateTokensCost } from "../../../src/pricing/modelsdev";
import { KiloProvider } from "../../../src/providers/kilo";
import { RooProvider } from "../../../src/providers/roo";
import { seedKiloFixtures } from "../../fixtures/harnesses/kilo/builder";

describe("KiloProvider and Roo/Kilo Separation", () => {
	const suiteTmp = mkdtempSync(path.join(os.tmpdir(), "ct-kilo-test-"));

	afterAll(() => {
		rmSync(suiteTmp, { recursive: true, force: true });
	});

	function createPaths(homeDir: string) {
		return new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: homeDir,
			}),
		);
	}

	test("reads both modern SQLite kilo.db and legacy VS Code tasks while skipping zero-usage legacy stubs", async () => {
		const provider = new KiloProvider();
		expect(provider.metadata.id).toBe("kilo");

		const emptyPaths = createPaths(path.join(suiteTmp, "empty"));
		expect(await provider.isAvailable(emptyPaths)).toBe(false);

		const homeDir = path.join(suiteTmp, "home-full");
		seedKiloFixtures(homeDir);
		const paths = createPaths(homeDir);

		expect(await provider.isAvailable(paths)).toBe(true);
		const discovered = await provider.discoverSessions(paths);
		const ids = discovered.map((s) => s.sessionId);
		expect(ids).toContain("kilo-sql-main");
		expect(ids).toContain("kilo-sql-sub");
		expect(ids).toContain("kilo-legacy-task-1");

		const sub = discovered.find((s) => s.sessionId === "kilo-sql-sub");
		expect(sub?.isSubagent).toBe(true);
		expect(sub?.parentSessionId).toBe("kilo-sql-main");
		expect(sub?.subagentType).toBe("explorer");
	});

	test("calculates legacy uncached input (tokensIn - cacheReads - cacheWrites) and skips zero-usage stubs", async () => {
		const provider = new KiloProvider();
		const homeDir = path.join(suiteTmp, "home-usage");
		const { dbPath } = seedKiloFixtures(homeDir);
		const paths = createPaths(homeDir);

		const usage = await provider.readUsage(paths);
		expect(usage.available).toBe(true);
		expect(usage.messages.get("kilo-sql-main")).toBe(1);
		expect(usage.messages.has("kilo-sql-sub")).toBe(false);

		const mainSql = usage.records.filter(
			(r) => r.sessionId === "kilo-sql-main",
		);
		expect(mainSql).toHaveLength(1); // zero-usage legacy/legacy stub skipped
		expect(mainSql[0]?.inputTokens).toBe(1800);
		expect(mainSql[0]?.outputTokens).toBe(600); // 450 + 150 reasoning
		expect(mainSql[0]?.reasoningTokens).toBe(150);
		expect(mainSql[0]?.costUsd).toBeCloseTo(0.032, 6);

		const subSql = usage.records.filter((r) => r.sessionId === "kilo-sql-sub");
		expect(subSql).toHaveLength(1); // non-zero legacy/legacy row preserved
		expect(subSql[0]?.inputTokens).toBe(400);

		const legacyRec = usage.records.find(
			(r) => r.sessionId === "kilo-legacy-task-1",
		);
		expect(legacyRec).toBeDefined();
		expect(legacyRec?.inputTokens).toBe(2000); // 10000 - 7000 - 1000
		expect(legacyRec?.cacheReadTokens).toBe(7000);
		expect(legacyRec?.cacheWriteTokens).toBe(1000);
		expect(legacyRec?.costUsd).toBeCloseTo(0.018, 6);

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
		utimesSync(dbPath, future, future);
		expect(await provider.computeFingerprint(paths)).not.toBe(fp1);
	});

	test("RooProvider NEVER discovers or double-counts legacy Kilo or .kilo tasks", async () => {
		const homeDir = path.join(suiteTmp, "home-sep");
		seedKiloFixtures(homeDir);
		const paths = createPaths(homeDir);

		const roo = new RooProvider();
		expect(await roo.isAvailable(paths)).toBe(false);
		expect(await roo.discoverSessions(paths)).toHaveLength(0);
		const rooUsage = await roo.readUsage(paths);
		expect(rooUsage.records).toHaveLength(0);
		expect(rooUsage.messages.size).toBe(0);
	});

	test("reads transcripts from both SQLite and legacy Kilo tasks", async () => {
		const provider = new KiloProvider();
		const homeDir = path.join(suiteTmp, "home-tx");
		seedKiloFixtures(homeDir);
		const paths = createPaths(homeDir);

		const sqlTx = await provider.readTranscript(paths, "kilo-sql-main");
		expect(sqlTx).not.toBeNull();
		expect(sqlTx?.items.some((i) => i.kind === "reasoning")).toBe(true);
		expect(
			sqlTx?.items.some(
				(i) => i.kind === "tool_call" && i.name === "read_file",
			),
		).toBe(true);

		const legacyTx = await provider.readTranscript(paths, "kilo-legacy-task-1");
		expect(legacyTx).not.toBeNull();
		expect(legacyTx?.cwd).toBe("/Users/dev/legacy-kilo");
	});
});
