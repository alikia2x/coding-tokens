import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildCatalogFromBatch } from "../../../server/data/catalog";
import type { UsageRecord } from "../../../shared/types";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { CodexProvider } from "../../../src/providers/codex";
import { DshProvider } from "../../../src/providers/dsh";
import { defaultHarnessRegistry } from "../../../src/providers/registry";
import { computeFilesFingerprint } from "../../../src/providers/utils";

describe("Provider & Catalog Convergence", () => {
	test("computeFilesFingerprint tracks SQLite -wal and -shm sidecar mutations", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "ct-wal-fp-"));
		try {
			const dbPath = path.join(dir, "state.db");
			writeFileSync(dbPath, "sqlite-main-placeholder");
			const fp1 = computeFilesFingerprint([dbPath]);

			writeFileSync(`${dbPath}-wal`, "wal-frame-1");
			const fp2 = computeFilesFingerprint([dbPath]);
			expect(fp2).not.toBe(fp1);

			writeFileSync(`${dbPath}-shm`, "shm-bytes-123");
			const fp3 = computeFilesFingerprint([dbPath]);
			expect(fp3).not.toBe(fp2);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("all providers expose readTranscripts (and sync providers expose readTranscriptsSync)", () => {
		for (const provider of defaultHarnessRegistry.getAll()) {
			expect(
				typeof provider.readTranscripts === "function" ||
					typeof provider.readTranscriptsSync === "function",
			).toBe(true);
		}
	});

	test("CodexProvider & DshProvider readCatalogMetadata populate parent/role/title cleanly", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "ct-cat-meta-"));
		try {
			const codexHome = path.join(dir, ".codex");
			const rolloutDir = path.join(codexHome, "sessions", "2026", "12", "01");
			const rolloutPath = path.join(
				rolloutDir,
				"rollout-2026-12-01T10-00-00-thread-child-1.jsonl",
			);
			const env = new MockOsEnvProvider({
				platform: "darwin",
				home: dir,
				env: { CODEX_HOME: codexHome },
			});
			const paths = new DefaultPlatformPathService(env);

			const dshHome = path.join(dir, ".dsh");
			const dshSessionDir = path.join(dshHome, "sessions", "dsh-sub-1");
			const dshLogPath = path.join(dshSessionDir, "session.jsonl");
			mkdirSync(rolloutDir, { recursive: true });
			mkdirSync(dshSessionDir, { recursive: true });

			writeFileSync(rolloutPath, "{}\n");
			const stateDbPath = path.join(codexHome, "state_5.sqlite");
			const db = new Database(stateDbPath);
			try {
				db.run(
					"CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, first_user_message TEXT, cwd TEXT, created_at_ms INTEGER, thread_source TEXT, agent_nickname TEXT, agent_path TEXT)",
				);
				db.run(
					"CREATE TABLE local_thread_catalog (thread_id TEXT PRIMARY KEY, display_title TEXT)",
				);
				db.run("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
					"thread-child-1",
					rolloutPath,
					null,
					null,
					"/Users/alice/repo",
					1_700_000_000_000,
					JSON.stringify({ subagent: { thread_spawn: {} } }),
					null,
					"/reviewer",
				]);
				db.run("INSERT INTO local_thread_catalog VALUES (?, ?)", [
					"thread-child-1",
					"Desktop Title Override",
				]);
			} finally {
				db.close();
			}

			writeFileSync(
				dshLogPath,
				[
					JSON.stringify({
						type: "session/start",
						id: "dsh-sub-1",
						cwd: "/Users/alice/dsh-repo",
						createdAt: "2026-12-01T11:00:00Z",
						origin: "subagent",
						parentSessionId: "dsh-parent-1",
						subagentRole: "explorer",
					}),
					JSON.stringify({
						type: "user/message",
						data: { content: "Find endpoints" },
					}),
				].join("\n"),
			);

			const codex = new CodexProvider();
			const codexMeta = codex.readCatalogMetadata(paths);
			expect(codexMeta.entries).toHaveLength(1);
			expect(codexMeta.entries[0]).toMatchObject({
				sessionId: "thread-child-1",
				isSubagent: true,
				subagentRole: "/reviewer",
			});
			expect(codexMeta.titleOverrides?.get("thread-child-1")).toBe(
				"Desktop Title Override",
			);
			expect(codex.formatSubagentTitle({ subagentRole: "reviewer" })).toBe(
				"Subagent: reviewer",
			);

			const dsh = new DshProvider();
			const dshMeta = dsh.readCatalogMetadata(paths, {
				targetFiles: new Set([dshLogPath]),
			});
			expect(dshMeta.entries).toHaveLength(1);
			expect(dshMeta.entries[0]).toMatchObject({
				sessionId: "dsh-sub-1",
				title: "Find endpoints",
				isSubagent: true,
				parentSessionId: "dsh-parent-1",
				subagentRole: "explorer",
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("buildCatalogFromBatch merges in-memory discovery, sessions, and records without disk scans", () => {
		const record: UsageRecord = {
			harness: "codex",
			sessionId: "ses-batch-1",
			messageId: "m1",
			timestamp: 1_700_000_000_000,
			model: "gpt-5",
			cwd: "/Users/alice/app",
			inputTokens: 10,
			outputTokens: 5,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			reasoningTokens: 0,
			costUsd: 0.01,
			costEstimated: false,
		};
		const catalog = buildCatalogFromBatch({
			harness: "codex",
			records: [record],
			discovered: [
				{
					sessionId: "ses-batch-1",
					harness: "codex",
					filePath: "/tmp/nonexistent-rollout.jsonl",
					mtimeMs: 123,
					sizeBytes: 456,
					cwd: "/Users/alice/app",
					isSubagent: true,
					parentSessionId: "ses-parent-1",
					subagentRole: "verifier",
				},
			],
			titleOverrides: new Map([["ses-batch-1", "Verified parser changes"]]),
		});
		const meta = catalog.entries.get("codex:ses-batch-1");
		expect(meta).toMatchObject({
			harness: "codex",
			sessionId: "ses-batch-1",
			title: "Verified parser changes",
			cwd: "/Users/alice/app",
			isSubagent: true,
			parentSessionId: "ses-parent-1",
			subagentRole: "verifier",
		});
	});
});
