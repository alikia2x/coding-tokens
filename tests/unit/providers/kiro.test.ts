import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { calculateTokensCost } from "../../../src/pricing/modelsdev";
import { KiroProvider } from "../../../src/providers/kiro";
import { seedKiroFixtures } from "../../fixtures/harnesses/kiro/builder";

describe("KiroProvider", () => {
	const suiteTmp = mkdtempSync(path.join(os.tmpdir(), "ct-kiro-test-"));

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

	test("discovers CLI file, IDE sess_*, and SQLite conversations_v2 sessions", async () => {
		const provider = new KiroProvider();
		expect(provider.metadata.id).toBe("kiro");
		expect(
			await provider.isAvailable(createPaths(path.join(suiteTmp, "missing"))),
		).toBe(false);

		const homeDir = path.join(suiteTmp, "kiro-disc");
		seedKiroFixtures(homeDir);
		const paths = createPaths(homeDir);

		expect(await provider.isAvailable(paths)).toBe(true);
		const discovered = await provider.discoverSessions(paths);
		const ids = discovered.map((s) => s.sessionId);
		expect(ids).toContain("kiro-cli-1");
		expect(ids).toContain("sess_abc123");
		expect(ids).toContain("kiro-sql-1");
		expect(ids).toContain("kiro-auto-zero");
	});

	test("preserves recorded tokens and credits without fabricating zeroed Auto-agent token counts", async () => {
		const provider = new KiroProvider();
		const homeDir = path.join(suiteTmp, "kiro-usage");
		const { sqliteDbPath } = seedKiroFixtures(homeDir);
		const paths = createPaths(homeDir);

		const usage = await provider.readUsage(paths);
		expect(usage.available).toBe(true);
		expect(usage.messages.get("kiro-cli-1")).toBe(1);
		expect(usage.messages.get("sess_abc123")).toBe(1);
		expect(usage.messages.get("kiro-sql-1")).toBe(1);

		const cliRecs = usage.records.filter((r) => r.sessionId === "kiro-cli-1");
		expect(cliRecs).toHaveLength(1); // zeroed Auto turn skipped, NOT fabricated!
		expect(cliRecs[0]?.inputTokens).toBe(1400);
		expect(cliRecs[0]?.outputTokens).toBe(350);
		expect(cliRecs[0]?.cacheReadTokens).toBe(2000);
		expect(cliRecs[0]?.cacheWriteTokens).toBe(250);
		expect(cliRecs[0]?.costUsd).toBeCloseTo(0.02, 6); // 0.5 credit * $0.04

		const ideRec = usage.records.find((r) => r.sessionId === "sess_abc123");
		expect(ideRec?.inputTokens).toBe(900);
		expect(ideRec?.outputTokens).toBe(210);

		const sqlRec = usage.records.find((r) => r.sessionId === "kiro-sql-1");
		expect(sqlRec?.inputTokens).toBe(650);
		expect(sqlRec?.outputTokens).toBe(140);

		// CRITICAL: Zeroed SQLite Auto-agent session produces ZERO fabricated records!
		expect(usage.records.some((r) => r.sessionId === "kiro-auto-zero")).toBe(
			false,
		);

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
		utimesSync(sqliteDbPath, future, future);
		expect(await provider.computeFingerprint(paths)).not.toBe(fp1);
	});

	test("reads transcripts across CLI, IDE, and SQLite sessions", async () => {
		const provider = new KiroProvider();
		const homeDir = path.join(suiteTmp, "kiro-tx");
		seedKiroFixtures(homeDir);
		const paths = createPaths(homeDir);

		const cliTx = await provider.readTranscript(paths, "kiro-cli-1");
		expect(cliTx).not.toBeNull();
		expect(
			cliTx?.items.some(
				(i) => i.kind === "tool_call" && i.name === "execute_bash",
			),
		).toBe(true);

		const ideTx = await provider.readTranscript(paths, "sess_abc123");
		expect(ideTx).not.toBeNull();

		const sqlTx = await provider.readTranscript(paths, "kiro-sql-1");
		expect(sqlTx).not.toBeNull();
		expect(sqlTx?.items.some((i) => i.role === "user")).toBe(true);
		expect(
			sqlTx?.items.some((i) => i.role === "assistant" && i.kind === "message"),
		).toBe(true);
	});

	test("reads Kiro SQLite conversations_v2 when created_at and updated_at columns are omitted", async () => {
		const provider = new KiroProvider();
		const homeDir = path.join(suiteTmp, "kiro-minimal-sql");
		const dbDir = path.join(
			homeDir,
			"Library",
			"Application Support",
			"kiro-cli",
		);
		mkdirSync(dbDir, { recursive: true });
		const db = new Database(path.join(dbDir, "data.sqlite3"));
		db.run(`
			CREATE TABLE conversations_v2 (
				key TEXT NOT NULL,
				conversation_id TEXT NOT NULL,
				value TEXT NOT NULL
			)
		`);
		db.prepare(
			"INSERT INTO conversations_v2 (key, conversation_id, value) VALUES (?, ?, ?)",
		).run(
			"/Users/dev/min-kiro",
			"kiro-min-1",
			JSON.stringify({
				conversation_id: "kiro-min-1",
				model_id: "claude-sonnet-4-5-20250929",
				history: [
					{
						user: { content: { Prompt: { prompt: "Ping" } } },
						assistant: { Response: { content: "Pong" } },
						request_metadata: {
							input_token_count: 100,
							output_token_count: 25,
						},
					},
				],
			}),
		);
		db.close();

		const paths = createPaths(homeDir);
		const discovered = await provider.discoverSessions(paths);
		expect(discovered).toHaveLength(1);
		expect(discovered[0]?.sessionId).toBe("kiro-min-1");
		expect(discovered[0]?.cwd).toBe("/Users/dev/min-kiro");

		const usage = await provider.readUsage(paths);
		expect(usage.records).toHaveLength(1);
		expect(usage.messages.get("kiro-min-1")).toBe(1);
	});
});
