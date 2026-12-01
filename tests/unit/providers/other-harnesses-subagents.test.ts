import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { ClaudeProvider } from "../../../src/providers/claude";
import { ClineProvider } from "../../../src/providers/cline";
import { CommandCodeProvider } from "../../../src/providers/commandcode";
import { CursorProvider } from "../../../src/providers/cursor";
import { GooseProvider } from "../../../src/providers/goose";
import { OpenHandsProvider } from "../../../src/providers/openhands";
import { RooProvider } from "../../../src/providers/roo";

function makePaths(
	homeDir: string,
	env: Record<string, string> = {},
): DefaultPlatformPathService {
	return new DefaultPlatformPathService(
		new MockOsEnvProvider({ platform: "darwin", home: homeDir, env }),
	);
}

describe("Other Harnesses Subagent Parsing", () => {
	let tmpRoot: string;

	beforeAll(() => {
		tmpRoot = path.join(
			os.tmpdir(),
			`coding-tokens-other-subagents-${Date.now()}-${Math.random().toString(36).slice(2)}`,
		);
		mkdirSync(tmpRoot, { recursive: true });
	});

	afterAll(() => {
		rmSync(tmpRoot, { recursive: true, force: true });
	});

	describe("Claude Code subagents", () => {
		test("isolates subagent sessionId from parent row.sessionId and populates parentSessionId, role, type, and cwd", async () => {
			const home = path.join(tmpRoot, "claude-home");
			const projectDir = path.join(
				home,
				".claude",
				"projects",
				"-Users-dev-repo",
			);
			const parentId = "parent-uuid-1234";
			const subDir = path.join(projectDir, parentId, "subagents");
			mkdirSync(subDir, { recursive: true });

			// Parent session
			writeFileSync(
				path.join(projectDir, `${parentId}.jsonl`),
				`${[
					JSON.stringify({
						type: "user",
						sessionId: parentId,
						uuid: "u-parent-1",
						cwd: "/Users/dev/repo",
						timestamp: "2026-11-20T10:00:00.000Z",
						message: { role: "user", content: "Inspect the codebase" },
					}),
					JSON.stringify({
						type: "assistant",
						sessionId: parentId,
						uuid: "a-parent-1",
						cwd: "/Users/dev/repo",
						timestamp: "2026-11-20T10:00:02.000Z",
						message: {
							id: "msg-parent-1",
							role: "assistant",
							model: "claude-sonnet-4-5",
							content: [{ type: "text", text: "Spawning explorer." }],
							usage: { input_tokens: 100, output_tokens: 20 },
						},
					}),
				].join("\n")}\n`,
			);

			// Real-world Claude subagent JSONL: row.sessionId is parentId!
			const subagentId = "agent-abc123";
			writeFileSync(
				path.join(subDir, `${subagentId}.jsonl`),
				`${[
					JSON.stringify({
						type: "user",
						isSidechain: true,
						agentId: "abc123",
						sessionId: parentId,
						slug: "repo-explorer",
						uuid: "u-sub-1",
						timestamp: "2026-11-20T10:00:03.000Z",
						message: { role: "user", content: "Find auth handlers" },
					}),
					JSON.stringify({
						type: "assistant",
						isSidechain: true,
						agentId: "abc123",
						sessionId: parentId,
						slug: "repo-explorer",
						uuid: "a-sub-1",
						timestamp: "2026-11-20T10:00:05.000Z",
						message: {
							id: "msg-sub-1",
							role: "assistant",
							model: "claude-haiku-4-5",
							content: [{ type: "text", text: "Found auth.ts" }],
							usage: { input_tokens: 250, output_tokens: 45 },
						},
					}),
				].join("\n")}\n`,
			);
			writeFileSync(
				path.join(subDir, `${subagentId}.meta.json`),
				JSON.stringify({ agentType: "Explore" }),
			);

			const provider = new ClaudeProvider();
			const paths = makePaths(home);

			const discovered = await provider.discoverSessions(paths);
			const subDisc = discovered.find((d) => d.sessionId === subagentId);
			expect(subDisc).toBeDefined();
			expect(subDisc?.cwd).toBe("/Users/dev/repo");

			const usage = await provider.readUsage(paths);
			const parentRec = usage.records.find((r) => r.sessionId === parentId);
			const subRec = usage.records.find((r) => r.sessionId === subagentId);
			expect(parentRec).toBeDefined();
			expect(parentRec?.isSubagent).toBe(false);
			expect(parentRec?.parentSessionId).toBeUndefined();

			expect(subRec).toBeDefined();
			expect(subRec?.isSubagent).toBe(true);
			expect(subRec?.parentSessionId).toBe(parentId);
			expect(subRec?.subagentRole).toBe("repo-explorer");
			expect(subRec?.subagentType).toBe("Explore");
			expect(subRec?.cwd).toBe("/Users/dev/repo");

			const transcript = await provider.readTranscript(paths, subagentId);
			expect(transcript).not.toBeNull();
			expect(transcript?.sessionId).toBe(subagentId);
			expect(transcript?.isSubagent).toBe(true);
			expect(transcript?.parentSessionId).toBe(parentId);
			expect(transcript?.subagentRole).toBe("repo-explorer");
			expect(transcript?.subagentType).toBe("Explore");
			expect(transcript?.cwd).toBe("/Users/dev/repo");
		});

		test("readTranscript for missing parent does not fall back to a subagent file", async () => {
			const home = path.join(tmpRoot, "claude-missing-parent");
			const parentId = "missing-parent-999";
			const subDir = path.join(
				home,
				".claude",
				"projects",
				"-Users-dev-repo",
				parentId,
				"subagents",
			);
			mkdirSync(subDir, { recursive: true });
			writeFileSync(
				path.join(subDir, "agent-onlychild.jsonl"),
				`${JSON.stringify({
					type: "user",
					isSidechain: true,
					agentId: "onlychild",
					sessionId: parentId,
					message: { role: "user", content: "Child task" },
				})}\n`,
			);

			const provider = new ClaudeProvider();
			const paths = makePaths(home);
			expect(await provider.readTranscript(paths, parentId)).toBeNull();
			const child = await provider.readTranscript(paths, "agent-onlychild");
			expect(child?.isSubagent).toBe(true);
			expect(child?.parentSessionId).toBe(parentId);
		});
	});

	describe("Command Code subagents", () => {
		test("extracts subagent metadata from header or .meta.json while keeping inline agent tool calls as main sessions", async () => {
			const home = path.join(tmpRoot, "cc-home");
			const projDir = path.join(home, ".commandcode", "projects", "proj-a");
			mkdirSync(projDir, { recursive: true });

			writeFileSync(
				path.join(projDir, "cc-main.jsonl"),
				`${[
					JSON.stringify({
						type: "session",
						id: "cc-main",
						cwd: "/Users/dev/proj-a",
						timestamp: "2026-11-20T11:00:00.000Z",
					}),
					JSON.stringify({
						type: "message",
						id: "m1",
						timestamp: "2026-11-20T11:00:01.000Z",
						model: "claude-sonnet-4-5",
						message: {
							role: "assistant",
							content: [
								{
									type: "tool_use",
									id: "t1",
									name: "agent",
									input: { subagent_type: "explore", description: "Search" },
								},
							],
						},
						usage: { inputTokens: 120, outputTokens: 30 },
					}),
				].join("\n")}\n`,
			);

			writeFileSync(
				path.join(projDir, "cc-child.jsonl"),
				`${[
					JSON.stringify({
						type: "session",
						id: "cc-child",
						cwd: "/Users/dev/proj-a",
						timestamp: "2026-11-20T11:01:00.000Z",
						parentSessionId: "cc-main",
						subagentRole: "explorer",
						subagentType: "explore",
					}),
					JSON.stringify({
						type: "message",
						id: "m2",
						timestamp: "2026-11-20T11:01:02.000Z",
						model: "claude-haiku-4-5",
						message: { role: "assistant", content: "Done searching" },
						usage: { inputTokens: 80, outputTokens: 20 },
					}),
				].join("\n")}\n`,
			);

			const provider = new CommandCodeProvider();
			const paths = makePaths(home);
			const usage = await provider.readUsage(paths);

			const mainRec = usage.records.find((r) => r.sessionId === "cc-main");
			expect(mainRec?.isSubagent).toBeUndefined();

			const childRec = usage.records.find((r) => r.sessionId === "cc-child");
			expect(childRec?.isSubagent).toBe(true);
			expect(childRec?.parentSessionId).toBe("cc-main");
			expect(childRec?.subagentRole).toBe("explorer");
			expect(childRec?.subagentType).toBe("explore");

			const transcripts = await provider.readTranscripts(paths);
			const childTranscript = transcripts.sessions.find(
				(s) => s.sessionId === "cc-child",
			);
			expect(childTranscript?.isSubagent).toBe(true);
			expect(childTranscript?.parentSessionId).toBe("cc-main");
			expect(childTranscript?.subagentRole).toBe("explorer");
			expect(childTranscript?.subagentType).toBe("explore");
		});
	});

	describe("Cursor subagents", () => {
		test("does not mark normal unifiedMode=agent composers as subagents, and parses bubble/composer subagent metadata", async () => {
			const home = path.join(tmpRoot, "cursor-home");
			const globalStorage = path.join(
				home,
				"Library",
				"Application Support",
				"Cursor",
				"User",
				"globalStorage",
			);
			mkdirSync(globalStorage, { recursive: true });
			const dbPath = path.join(globalStorage, "state.vscdb");
			const db = new Database(dbPath);
			db.run(
				"CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
			);

			// 1. Normal Cursor Agent-mode composer with no bubbles (fallback path)
			db.run("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)", [
				"composerData:comp-normal",
				JSON.stringify({
					composerId: "comp-normal",
					unifiedMode: "agent",
					text: "Refactor button component",
					createdAt: 1732000000000,
				}),
			]);

			// 2. Composer with a subagent bubble
			db.run("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)", [
				"composerData:comp-mixed",
				JSON.stringify({
					composerId: "comp-mixed",
					unifiedMode: "agent",
					createdAt: 1732000100000,
					bubbles: [
						{ id: "u1", type: "user", text: "Check tests" },
						{
							id: "a1",
							type: "ai",
							text: "Main reply",
							tokenUsage: { inputTokens: 100, outputTokens: 25 },
						},
						{
							id: "a2",
							type: "ai",
							text: "Subagent reply",
							isSubagent: true,
							subagentRole: "test-runner",
							tokenUsage: { inputTokens: 60, outputTokens: 15 },
						},
					],
				}),
			]);

			// 3. Dedicated child composer
			db.run("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)", [
				"composerData:comp-child",
				JSON.stringify({
					composerId: "comp-child",
					parentComposerId: "comp-normal",
					isSubagent: true,
					subagentRole: "reviewer",
					subagentType: "subagent",
					text: "Review diff",
					createdAt: 1732000200000,
				}),
			]);
			db.close();

			const provider = new CursorProvider();
			const paths = makePaths(home);
			const usage = await provider.readUsage(paths);

			const normalRec = usage.records.find(
				(r) => r.sessionId === "comp-normal",
			);
			expect(normalRec?.isSubagent).toBe(false);

			const mainBubble = usage.records.find((r) => r.messageId === "a1");
			const subBubble = usage.records.find((r) => r.messageId === "a2");
			expect(mainBubble?.isSubagent).toBe(false);
			expect(subBubble?.isSubagent).toBe(true);
			expect(subBubble?.subagentRole).toBe("test-runner");

			const childRec = usage.records.find((r) => r.sessionId === "comp-child");
			expect(childRec?.isSubagent).toBe(true);
			expect(childRec?.parentSessionId).toBe("comp-normal");
			expect(childRec?.subagentRole).toBe("reviewer");
			expect(childRec?.subagentType).toBe("subagent");

			const childTranscript = await provider.readTranscript(
				paths,
				"comp-child",
			);
			expect(childTranscript?.isSubagent).toBe(true);
			expect(childTranscript?.parentSessionId).toBe("comp-normal");
			expect(childTranscript?.subagentRole).toBe("reviewer");
		});
	});

	describe("Cline and Roo Code subagents", () => {
		test("extracts parentTaskId and mode/role for Roo and Cline child tasks", async () => {
			const home = path.join(tmpRoot, "cline-roo-home");
			const rooRoot = path.join(
				home,
				"Library",
				"Application Support",
				"Code",
				"User",
				"globalStorage",
				"rooveterinaryinc.roo-cline",
				"data",
			);
			const rooTaskDir = path.join(rooRoot, "tasks", "roo-child-1");
			mkdirSync(rooTaskDir, { recursive: true });
			writeFileSync(
				path.join(rooRoot, "taskHistory.json"),
				JSON.stringify([
					{
						id: "roo-child-1",
						parentTaskId: "roo-parent-1",
						mode: "architect",
						task: "Design API",
						ts: 1732000000000,
						tokensIn: 300,
						tokensOut: 100,
					},
				]),
			);

			const clineRoot = path.join(home, ".cline");
			const clineTaskDir = path.join(clineRoot, "tasks", "cline-child-1");
			mkdirSync(clineTaskDir, { recursive: true });
			writeFileSync(
				path.join(clineTaskDir, "task_metadata.json"),
				JSON.stringify({
					cwd: "/Users/dev/cline-proj",
					parentTaskId: "cline-parent-1",
					subagentRole: "researcher",
					subagentType: "new_task",
				}),
			);
			writeFileSync(
				path.join(clineTaskDir, "ui_messages.json"),
				JSON.stringify([
					{ ts: 1732000001000, say: "text", text: "Research topic" },
					{
						ts: 1732000002000,
						say: "api_req_started",
						text: JSON.stringify({ tokensIn: 200, tokensOut: 50 }),
					},
				]),
			);

			const paths = makePaths(home);
			const roo = new RooProvider();
			const rooUsage = await roo.readUsage(paths);
			expect(rooUsage.records[0]?.isSubagent).toBe(true);
			expect(rooUsage.records[0]?.parentSessionId).toBe("roo-parent-1");
			expect(rooUsage.records[0]?.subagentRole).toBe("architect");
			expect(rooUsage.records[0]?.subagentType).toBe("task");

			const rooTranscript = await roo.readTranscript(paths, "roo-child-1");
			expect(rooTranscript?.isSubagent).toBe(true);
			expect(rooTranscript?.parentSessionId).toBe("roo-parent-1");
			expect(rooTranscript?.subagentRole).toBe("architect");

			const cline = new ClineProvider();
			const clineUsage = await cline.readUsage(paths);
			expect(clineUsage.records[0]?.isSubagent).toBe(true);
			expect(clineUsage.records[0]?.parentSessionId).toBe("cline-parent-1");
			expect(clineUsage.records[0]?.subagentRole).toBe("researcher");
			expect(clineUsage.records[0]?.subagentType).toBe("new_task");

			const clineTranscript = await cline.readTranscript(
				paths,
				"cline-child-1",
			);
			expect(clineTranscript?.isSubagent).toBe(true);
			expect(clineTranscript?.parentSessionId).toBe("cline-parent-1");
			expect(clineTranscript?.subagentRole).toBe("researcher");
			expect(clineTranscript?.subagentType).toBe("new_task");
		});
	});

	describe("Goose and OpenHands subagents", () => {
		test("extracts Goose SQLite subagent metadata and OpenHands parent_conversation_id", async () => {
			const home = path.join(tmpRoot, "goose-oh-home");
			const gooseDir = path.join(home, ".local", "share", "goose", "sessions");
			mkdirSync(gooseDir, { recursive: true });
			const gooseDb = new Database(path.join(gooseDir, "sessions.db"));
			gooseDb.run(
				"CREATE TABLE sessions (id TEXT PRIMARY KEY, description TEXT, working_dir TEXT, created_at INTEGER, parent_session_id TEXT, session_type TEXT, subagent_role TEXT)",
			);
			gooseDb.run(
				"CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, accumulated_input_tokens INTEGER, accumulated_output_tokens INTEGER, model_config_json TEXT, created_at INTEGER)",
			);
			gooseDb.run("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)", [
				"goose-sub-1",
				"Subagent task",
				"/Users/dev/goose",
				1732000000000,
				"goose-parent-1",
				"subagent",
				"analyzer",
			]);
			gooseDb.run("INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
				1,
				"goose-sub-1",
				"assistant",
				"Analysis complete",
				150,
				40,
				JSON.stringify({ model: "claude-sonnet-4-5" }),
				1732000001000,
			]);
			gooseDb.close();

			const ohDir = path.join(home, ".openhands", "conversations", "oh-sub-1");
			mkdirSync(ohDir, { recursive: true });
			writeFileSync(
				path.join(ohDir, "base_state.json"),
				JSON.stringify({
					conversation_id: "oh-sub-1",
					parent_conversation_id: "oh-parent-1",
					is_subagent: true,
					agent_name: "BrowsingAgent",
					subagent_type: "delegate",
					workspace_path: "/Users/dev/oh",
					created_at: "2026-11-20T12:00:00.000Z",
					metrics: { prompt_tokens: 400, completion_tokens: 90 },
				}),
			);

			const paths = makePaths(home);

			const goose = new GooseProvider();
			const gooseUsage = await goose.readUsage(paths);
			expect(gooseUsage.records[0]?.isSubagent).toBe(true);
			expect(gooseUsage.records[0]?.parentSessionId).toBe("goose-parent-1");
			expect(gooseUsage.records[0]?.subagentRole).toBe("analyzer");
			expect(gooseUsage.records[0]?.subagentType).toBe("subagent");

			const gooseTranscript = await goose.readTranscript(paths, "goose-sub-1");
			expect(gooseTranscript?.isSubagent).toBe(true);
			expect(gooseTranscript?.parentSessionId).toBe("goose-parent-1");
			expect(gooseTranscript?.subagentRole).toBe("analyzer");

			const oh = new OpenHandsProvider();
			const ohUsage = await oh.readUsage(paths);
			expect(ohUsage.records[0]?.isSubagent).toBe(true);
			expect(ohUsage.records[0]?.parentSessionId).toBe("oh-parent-1");
			expect(ohUsage.records[0]?.subagentRole).toBe("BrowsingAgent");
			expect(ohUsage.records[0]?.subagentType).toBe("delegate");

			const ohTranscript = await oh.readTranscript(paths, "oh-sub-1");
			expect(ohTranscript?.isSubagent).toBe(true);
			expect(ohTranscript?.parentSessionId).toBe("oh-parent-1");
			expect(ohTranscript?.subagentRole).toBe("BrowsingAgent");
			expect(ohTranscript?.subagentType).toBe("delegate");
		});
	});
});
