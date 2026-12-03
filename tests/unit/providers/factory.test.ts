import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { calculateTokensCost } from "../../../src/pricing/modelsdev";
import { FactoryProvider } from "../../../src/providers/factory";
import { seedFactoryFixtures } from "../../fixtures/harnesses/factory/builder";

describe("FactoryProvider", () => {
	const suiteTmp = mkdtempSync(path.join(os.tmpdir(), "ct-factory-test-"));

	afterAll(() => {
		rmSync(suiteTmp, { recursive: true, force: true });
	});

	function createPaths(factoryHome?: string) {
		return new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: path.join(suiteTmp, "home"),
				env: factoryHome ? { FACTORY_HOME: factoryHome } : undefined,
			}),
		);
	}

	test("discovers sessions and links callingSessionId subagent parent", async () => {
		const provider = new FactoryProvider();
		expect(provider.metadata.id).toBe("factory");
		expect(
			await provider.isAvailable(createPaths(path.join(suiteTmp, "missing"))),
		).toBe(false);

		const factoryHome = path.join(suiteTmp, "factory-home");
		seedFactoryFixtures(factoryHome);
		const paths = createPaths(factoryHome);

		expect(await provider.isAvailable(paths)).toBe(true);
		const discovered = await provider.discoverSessions(paths);
		expect(discovered).toHaveLength(2);

		const child = discovered.find((s) => s.sessionId === "fac-child-2002");
		expect(child?.isSubagent).toBe(true);
		expect(child?.parentSessionId).toBe("fac-parent-1001");
	});

	test("reads parent and childInclusiveTokenUsageBySessionId once without double-counting child .settings.json", async () => {
		const provider = new FactoryProvider();
		const factoryHome = path.join(suiteTmp, "factory-usage");
		const { parentSettings } = seedFactoryFixtures(factoryHome);
		const paths = createPaths(factoryHome);

		const usage = await provider.readUsage(paths);
		expect(usage.available).toBe(true);
		expect(usage.records).toHaveLength(2);
		expect(usage.messages.get("fac-parent-1001")).toBe(1);
		expect(usage.messages.has("fac-child-2002")).toBe(false);

		const parentRec = usage.records.find(
			(r) => r.sessionId === "fac-parent-1001",
		);
		expect(parentRec).toBeDefined();
		expect(parentRec?.model).toBe("claude-sonnet-4-5");
		expect(parentRec?.inputTokens).toBe(1800);
		expect(parentRec?.outputTokens).toBe(500); // 400 + 100 thinkingTokens
		expect(parentRec?.reasoningTokens).toBe(100);
		expect(parentRec?.cacheReadTokens).toBe(6000);
		expect(parentRec?.cacheWriteTokens).toBe(500);

		const childRecs = usage.records.filter(
			(r) => r.sessionId === "fac-child-2002",
		);
		expect(childRecs).toHaveLength(1); // Not double-counted from childSettings!
		expect(childRecs[0]?.inputTokens).toBe(700);
		expect(childRecs[0]?.outputTokens).toBe(250); // 200 + 50 thinkingTokens
		expect(childRecs[0]?.isSubagent).toBe(true);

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
		utimesSync(parentSettings, future, future);
		expect(await provider.computeFingerprint(paths)).not.toBe(fp1);
	});

	test("reads transcripts skipping llm_only reminders and stripping leading system-reminder tags", async () => {
		const provider = new FactoryProvider();
		const factoryHome = path.join(suiteTmp, "factory-tx");
		seedFactoryFixtures(factoryHome);
		const paths = createPaths(factoryHome);

		const tx = await provider.readTranscript(paths, "fac-parent-1001");
		expect(tx).not.toBeNull();
		const userItems = tx?.items.filter((i) => i.role === "user") ?? [];
		expect(userItems).toHaveLength(1);
		expect(userItems[0]?.text).toBe("Add user resolver.");
		expect(tx?.items.some((i) => i.kind === "reasoning")).toBe(true);
		expect(
			tx?.items.some((i) => i.kind === "tool_call" && i.name === "Edit"),
		).toBe(true);
	});

	test("reads child .settings.json when parent lacks childInclusiveTokenUsageBySessionId entry", async () => {
		const provider = new FactoryProvider();
		const factoryHome = path.join(suiteTmp, "factory-uncovered-child");
		const projDir = path.join(factoryHome, "sessions", "-Users-dev-uncovered");
		mkdirSync(projDir, { recursive: true });

		writeFileSync(
			path.join(projDir, "parent-only.jsonl"),
			JSON.stringify({
				type: "session_start",
				id: "parent-only",
				cwd: "/Users/dev/uncovered",
				timestamp: "2026-04-03T12:00:00.000Z",
			}),
		);
		writeFileSync(
			path.join(projDir, "parent-only.settings.json"),
			JSON.stringify({
				model: "claude-sonnet-4-5-20250929",
				tokenUsage: { inputTokens: 1000, outputTokens: 200 },
			}),
		);
		writeFileSync(
			path.join(projDir, "child-independent.jsonl"),
			JSON.stringify({
				type: "session_start",
				id: "child-independent",
				cwd: "/Users/dev/uncovered",
				callingSessionId: "parent-only",
				timestamp: "2026-04-03T12:01:00.000Z",
			}),
		);
		writeFileSync(
			path.join(projDir, "child-independent.settings.json"),
			JSON.stringify({
				model: "claude-haiku-4-5-20251001",
				tokenUsage: { inputTokens: 450, outputTokens: 120 },
			}),
		);

		const usage = await provider.readUsage(createPaths(factoryHome));
		const childRec = usage.records.find(
			(r) => r.sessionId === "child-independent",
		);
		expect(childRec).toBeDefined();
		expect(childRec?.inputTokens).toBe(450);
		expect(childRec?.outputTokens).toBe(120);
		expect(childRec?.isSubagent).toBe(true);
	});
});
