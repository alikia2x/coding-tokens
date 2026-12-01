import { describe, expect, test } from "bun:test";
import path from "node:path";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { OpenCodeProvider } from "../../../src/providers/opencode";
import { parseOpenCodeSubagentRoleFromTitle } from "../../../src/providers/opencode/discovery";
import { withSandboxEnvironment } from "../../fixtures/helpers/mock-env";
import {
	closeDatabase,
	createDatabase,
} from "../../fixtures/helpers/sqlite-fixtures";

describe("OpenCode Subagents", () => {
	test("parses role from (@<role> subagent) title suffix", () => {
		expect(
			parseOpenCodeSubagentRoleFromTitle(
				"探索 apps/web 目录结构 (@explore subagent)",
			),
		).toBe("explore");
		expect(
			parseOpenCodeSubagentRoleFromTitle(
				"Add zustand with persistence (@Sisyphus-Junior subagent)",
			),
		).toBe("Sisyphus-Junior");
		expect(
			parseOpenCodeSubagentRoleFromTitle(
				"Fix crash in chat hook (@general subagent)",
			),
		).toBe("general");
		expect(
			parseOpenCodeSubagentRoleFromTitle("梳理评估模型 (fork #1)"),
		).toBeNull();
		expect(parseOpenCodeSubagentRoleFromTitle("Regular session")).toBeNull();
	});

	test("V2 schema: detects subagents, distinguishes pure forks, excludes subagent messages, and matches usage/transcript metadata", async () => {
		await withSandboxEnvironment("linux", async (sandbox) => {
			const dbPath = path.join(
				sandbox.homeDir,
				".local",
				"share",
				"opencode",
				"opencode.db",
			);
			const db = createDatabase(dbPath);
			db.run(`
				CREATE TABLE session_v2 (
					id TEXT PRIMARY KEY,
					project_id TEXT NOT NULL,
					parent_id TEXT,
					fork_session_id TEXT,
					directory TEXT NOT NULL,
					title TEXT,
					agent TEXT,
					model TEXT,
					time_created INTEGER NOT NULL
				);
				CREATE TABLE session_message (
					id TEXT PRIMARY KEY,
					session_id TEXT NOT NULL,
					type TEXT NOT NULL,
					seq INTEGER NOT NULL,
					time_created INTEGER NOT NULL,
					data TEXT NOT NULL
				);
				CREATE TABLE session_part (
					message_id TEXT NOT NULL,
					session_id TEXT NOT NULL,
					ordinal INTEGER NOT NULL,
					type TEXT NOT NULL,
					time_created INTEGER NOT NULL,
					data TEXT NOT NULL
				);
			`);

			// 1. Top-level parent session
			db.run(
				`INSERT INTO session_v2 VALUES ('ses-parent', 'proj-1', NULL, NULL, '/workspace/app', 'Main session', 'build', 'anthropic/claude-sonnet-4', 1000);`,
			);
			db.run(
				`INSERT INTO session_message VALUES
				('m-p-u1', 'ses-parent', 'user', 1, 1001, '{"text":"Inspect repo"}'),
				('m-p-u2', 'ses-parent', 'user', 2, 1002, '{"text":"Summarize findings"}'),
				('m-p-a1', 'ses-parent', 'assistant', 3, 1003, '{"finish":"stop","tokens":{"input":500,"output":100}}');`,
			);

			// 2. Subagent with agent column set
			db.run(
				`INSERT INTO session_v2 VALUES ('ses-sub-agent', 'proj-1', 'ses-parent', NULL, '/workspace/app', '探索 apps/web 目录结构 (@explore subagent)', 'explore', 'opencode/minimax-m2.5', 2000);`,
			);
			db.run(
				`INSERT INTO session_message VALUES
				('m-sa-u1', 'ses-sub-agent', 'user', 1, 2001, '{"text":"List apps/web files"}'),
				('m-sa-a1', 'ses-sub-agent', 'assistant', 2, 2002, '{"finish":"stop","tokens":{"input":300,"output":80,"reasoning":20}}');`,
			);
			db.run(
				`INSERT INTO session_part VALUES ('m-sa-a1', 'ses-sub-agent', 0, 'tool', 2003, ?);`,
				[
					JSON.stringify({
						type: "tool",
						id: "call-glob",
						name: "glob",
						state: {
							status: "completed",
							input: { pattern: "apps/web/**" },
							output: "apps/web/src/index.ts",
						},
					}),
				],
			);

			// 3. Subagent with NULL agent column, role parsed from title suffix
			db.run(
				`INSERT INTO session_v2 VALUES ('ses-sub-title', 'proj-1', 'ses-parent', NULL, '/workspace/app', 'Add zustand with persistence (@Sisyphus-Junior subagent)', NULL, 'opencode/glm-4.7', 3000);`,
			);
			db.run(
				`INSERT INTO session_message VALUES
				('m-st-u1', 'ses-sub-title', 'user', 1, 3001, '{"text":"Add store"}'),
				('m-st-a1', 'ses-sub-title', 'assistant', 2, 3002, '{"finish":"stop","tokens":{"input":200,"output":50}}');`,
			);

			// 4. Pure fork (fork_session_id set, parent_id NULL) -> NOT a subagent
			db.run(
				`INSERT INTO session_v2 VALUES ('ses-fork', 'proj-1', NULL, 'ses-parent', '/workspace/app', 'Main session (fork #1)', 'build', 'anthropic/claude-sonnet-4', 4000);`,
			);
			db.run(
				`INSERT INTO session_message VALUES
				('m-fk-u1', 'ses-fork', 'user', 1, 4001, '{"text":"Try alternative approach"}'),
				('m-fk-a1', 'ses-fork', 'assistant', 2, 4002, '{"finish":"stop","tokens":{"input":400,"output":90}}');`,
			);

			closeDatabase(db);

			sandbox.provider.set("OPENCODE_DB", dbPath);
			const paths = new DefaultPlatformPathService(sandbox.provider);
			const provider = new OpenCodeProvider();

			const discovered = await provider.discoverSessions(paths);
			expect(discovered.map((d) => d.sessionId).sort()).toEqual([
				"ses-fork",
				"ses-parent",
				"ses-sub-agent",
				"ses-sub-title",
			]);

			const usage = await provider.readUsage(paths);
			expect(usage.available).toBe(true);
			expect(usage.warnings).toEqual([]);
			expect(usage.records).toHaveLength(4);

			// Top-level messages include parent and pure fork, exclude subagents
			expect(usage.messages.get("ses-parent")).toBe(2);
			expect(usage.messages.get("ses-fork")).toBe(1);
			expect(usage.messages.has("ses-sub-agent")).toBe(false);
			expect(usage.messages.has("ses-sub-title")).toBe(false);

			const parentRec = usage.records.find((r) => r.sessionId === "ses-parent");
			expect(parentRec?.isSubagent).toBeUndefined();
			expect(parentRec?.parentSessionId).toBeUndefined();
			expect(parentRec?.subagentRole).toBeUndefined();
			expect(parentRec?.subagentType).toBeUndefined();

			const forkRec = usage.records.find((r) => r.sessionId === "ses-fork");
			expect(forkRec?.isSubagent).toBeUndefined();
			expect(forkRec?.parentSessionId).toBeUndefined();
			expect(forkRec?.subagentRole).toBeUndefined();
			expect(forkRec?.subagentType).toBeUndefined();

			const subAgentRec = usage.records.find(
				(r) => r.sessionId === "ses-sub-agent",
			);
			expect(subAgentRec?.isSubagent).toBe(true);
			expect(subAgentRec?.parentSessionId).toBe("ses-parent");
			expect(subAgentRec?.subagentRole).toBe("explore");
			expect(subAgentRec?.subagentType).toBe("subagent");

			const subTitleRec = usage.records.find(
				(r) => r.sessionId === "ses-sub-title",
			);
			expect(subTitleRec?.isSubagent).toBe(true);
			expect(subTitleRec?.parentSessionId).toBe("ses-parent");
			expect(subTitleRec?.subagentRole).toBe("Sisyphus-Junior");
			expect(subTitleRec?.subagentType).toBe("subagent");

			// Targeted single-session usage read for a subagent
			const subItem = discovered.find((d) => d.sessionId === "ses-sub-agent");
			expect(subItem).toBeDefined();
			const singleUsage = await provider.readUsage(paths, subItem);
			expect(singleUsage.records).toHaveLength(1);
			expect(singleUsage.records[0]?.isSubagent).toBe(true);
			expect(singleUsage.records[0]?.parentSessionId).toBe("ses-parent");
			expect(singleUsage.records[0]?.subagentRole).toBe("explore");
			expect(singleUsage.messages.size).toBe(0);

			// Transcripts batch read matches UsageRecord subagent metadata
			const transcripts = await provider.readTranscripts(paths);
			expect(transcripts.sessions).toHaveLength(4);
			const tParent = transcripts.sessions.find(
				(s) => s.sessionId === "ses-parent",
			);
			const tFork = transcripts.sessions.find(
				(s) => s.sessionId === "ses-fork",
			);
			const tSubAgent = transcripts.sessions.find(
				(s) => s.sessionId === "ses-sub-agent",
			);
			const tSubTitle = transcripts.sessions.find(
				(s) => s.sessionId === "ses-sub-title",
			);

			expect(tParent?.isSubagent).toBeUndefined();
			expect(tFork?.isSubagent).toBeUndefined();
			expect(tSubAgent?.isSubagent).toBe(true);
			expect(tSubAgent?.parentSessionId).toBe("ses-parent");
			expect(tSubAgent?.subagentRole).toBe("explore");
			expect(tSubAgent?.subagentType).toBe("subagent");
			expect(tSubTitle?.isSubagent).toBe(true);
			expect(tSubTitle?.parentSessionId).toBe("ses-parent");
			expect(tSubTitle?.subagentRole).toBe("Sisyphus-Junior");
			expect(tSubTitle?.subagentType).toBe("subagent");

			// Single-session targeted transcript read for subagent
			const singleSubTranscript = await provider.readTranscript(
				paths,
				"ses-sub-agent",
			);
			expect(singleSubTranscript).not.toBeNull();
			expect(singleSubTranscript?.isSubagent).toBe(true);
			expect(singleSubTranscript?.parentSessionId).toBe("ses-parent");
			expect(singleSubTranscript?.subagentRole).toBe("explore");
			expect(singleSubTranscript?.subagentType).toBe("subagent");
			expect(singleSubTranscript?.items.some((i) => i.role === "user")).toBe(
				true,
			);
			expect(
				singleSubTranscript?.items.some(
					(i) => i.kind === "tool_call" && i.name === "glob",
				),
			).toBe(true);
		});
	});

	test("Legacy schema without agent column: extracts subagentRole from title suffix and message JSON fallback", async () => {
		await withSandboxEnvironment("linux", async (sandbox) => {
			const dbPath = path.join(
				sandbox.homeDir,
				".local",
				"share",
				"opencode",
				"opencode-local.db",
			);
			const db = createDatabase(dbPath);
			db.run(`
				CREATE TABLE session (
					id TEXT PRIMARY KEY,
					parent_id TEXT,
					directory TEXT NOT NULL,
					title TEXT NOT NULL,
					time_created INTEGER NOT NULL
				);
				CREATE TABLE message (
					id TEXT PRIMARY KEY,
					session_id TEXT NOT NULL,
					time_created INTEGER NOT NULL,
					data TEXT NOT NULL
				);
				CREATE TABLE part (
					id TEXT PRIMARY KEY,
					message_id TEXT NOT NULL,
					session_id TEXT NOT NULL,
					time_created INTEGER NOT NULL,
					data TEXT NOT NULL
				);
			`);

			db.run(
				`INSERT INTO session VALUES ('leg-parent', NULL, '/workspace/legacy', 'Root session', 1000);`,
			);
			db.run(
				`INSERT INTO message VALUES
				('lm-p-u1', 'leg-parent', 1001, '{"role":"user"}'),
				('lm-p-a1', 'leg-parent', 1002, '{"role":"assistant","tokens":{"input":100,"output":40}}');`,
			);
			db.run(
				`INSERT INTO part VALUES
				('lp-1', 'lm-p-u1', 'leg-parent', 1001, '{"type":"text","text":"Hello"}'),
				('lp-2', 'lm-p-a1', 'leg-parent', 1002, '{"type":"text","text":"Hi"}');`,
			);

			// Subagent 1: role from title (@general subagent)
			db.run(
				`INSERT INTO session VALUES ('leg-sub-1', 'leg-parent', '/workspace/legacy', 'Fix crash in chat hook (@general subagent)', 2000);`,
			);
			db.run(
				`INSERT INTO message VALUES
				('lm-s1-u1', 'leg-sub-1', 2001, '{"role":"user"}'),
				('lm-s1-a1', 'leg-sub-1', 2002, '{"role":"assistant","tokens":{"input":150,"output":60}}');`,
			);
			db.run(
				`INSERT INTO part VALUES
				('lp-3', 'lm-s1-u1', 'leg-sub-1', 2001, '{"type":"text","text":"Fix hook"}'),
				('lp-4', 'lm-s1-a1', 'leg-sub-1', 2002, '{"type":"text","text":"Fixed"}');`,
			);

			// Subagent 2: no (@role subagent) in title, role from message.data.agent
			db.run(
				`INSERT INTO session VALUES ('leg-sub-2', 'leg-parent', '/workspace/legacy', 'Investigate bug', 3000);`,
			);
			db.run(
				`INSERT INTO message VALUES
				('lm-s2-u1', 'leg-sub-2', 3001, '{"role":"user","agent":"oracle"}'),
				('lm-s2-a1', 'leg-sub-2', 3002, '{"role":"assistant","tokens":{"input":90,"output":30}}');`,
			);
			db.run(
				`INSERT INTO part VALUES
				('lp-5', 'lm-s2-u1', 'leg-sub-2', 3001, '{"type":"text","text":"Check architecture"}'),
				('lp-6', 'lm-s2-a1', 'leg-sub-2', 3002, '{"type":"text","text":"Looks good"}');`,
			);

			closeDatabase(db);

			sandbox.provider.set("OPENCODE_DB", dbPath);
			const paths = new DefaultPlatformPathService(sandbox.provider);
			const provider = new OpenCodeProvider();

			const usage = await provider.readUsage(paths);
			expect(usage.warnings).toEqual([]);
			expect(usage.records).toHaveLength(3);
			expect(usage.messages.get("leg-parent")).toBe(1);
			expect(usage.messages.has("leg-sub-1")).toBe(false);
			expect(usage.messages.has("leg-sub-2")).toBe(false);

			const rec1 = usage.records.find((r) => r.sessionId === "leg-sub-1");
			expect(rec1?.isSubagent).toBe(true);
			expect(rec1?.parentSessionId).toBe("leg-parent");
			expect(rec1?.subagentRole).toBe("general");
			expect(rec1?.subagentType).toBe("subagent");

			const rec2 = usage.records.find((r) => r.sessionId === "leg-sub-2");
			expect(rec2?.isSubagent).toBe(true);
			expect(rec2?.parentSessionId).toBe("leg-parent");
			expect(rec2?.subagentRole).toBe("oracle");
			expect(rec2?.subagentType).toBe("subagent");

			const tSub1 = await provider.readTranscript(paths, "leg-sub-1");
			expect(tSub1?.isSubagent).toBe(true);
			expect(tSub1?.parentSessionId).toBe("leg-parent");
			expect(tSub1?.subagentRole).toBe("general");
			expect(tSub1?.subagentType).toBe("subagent");

			const tSub2 = await provider.readTranscript(paths, "leg-sub-2");
			expect(tSub2?.isSubagent).toBe(true);
			expect(tSub2?.parentSessionId).toBe("leg-parent");
			expect(tSub2?.subagentRole).toBe("oracle");
			expect(tSub2?.subagentType).toBe("subagent");
		});
	});

	test("Minimal schemas omitting parent_id and agent do not fail with missing column errors", async () => {
		await withSandboxEnvironment("linux", async (sandbox) => {
			const dbPath = path.join(
				sandbox.homeDir,
				".local",
				"share",
				"opencode",
				"opencode.db",
			);
			const db = createDatabase(dbPath);
			db.run(`
				CREATE TABLE session_v2 (
					id TEXT PRIMARY KEY,
					time_created INTEGER NOT NULL
				);
				CREATE TABLE session_message (
					id TEXT PRIMARY KEY,
					session_id TEXT NOT NULL,
					type TEXT NOT NULL,
					time_created INTEGER NOT NULL,
					data TEXT NOT NULL
				);
				CREATE TABLE session (
					id TEXT PRIMARY KEY,
					time_created INTEGER NOT NULL
				);
				CREATE TABLE message (
					id TEXT PRIMARY KEY,
					session_id TEXT NOT NULL,
					time_created INTEGER NOT NULL,
					data TEXT NOT NULL
				);
			`);
			db.run(`INSERT INTO session_v2 VALUES ('min-v2', 1000);`);
			db.run(
				`INSERT INTO session_message VALUES
				('mv2-u', 'min-v2', 'user', 1001, '{"text":"Hi"}'),
				('mv2-a', 'min-v2', 'assistant', 1002, '{"tokens":{"input":50,"output":25}}');`,
			);
			db.run(`INSERT INTO session VALUES ('min-v1', 2000);`);
			db.run(
				`INSERT INTO message VALUES
				('mv1-u', 'min-v1', 2001, '{"role":"user"}'),
				('mv1-a', 'min-v1', 2002, '{"role":"assistant","tokens":{"input":60,"output":30}}');`,
			);
			closeDatabase(db);

			sandbox.provider.set("OPENCODE_DB", dbPath);
			const paths = new DefaultPlatformPathService(sandbox.provider);
			const provider = new OpenCodeProvider();

			const discovered = await provider.discoverSessions(paths);
			expect(discovered.map((d) => d.sessionId).sort()).toEqual([
				"min-v1",
				"min-v2",
			]);

			const usage = await provider.readUsage(paths);
			expect(usage.warnings).toEqual([]);
			expect(usage.records).toHaveLength(2);
			expect(usage.messages.get("min-v2")).toBe(1);
			expect(usage.messages.get("min-v1")).toBe(1);
			expect(usage.records.every((r) => !r.isSubagent)).toBe(true);

			const transcripts = await provider.readTranscripts(paths);
			expect(transcripts.warnings).toEqual([]);
			expect(transcripts.sessions).toHaveLength(2);
			expect(transcripts.sessions.every((s) => !s.isSubagent)).toBe(true);
		});
	});
});
