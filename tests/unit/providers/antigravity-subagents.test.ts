import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { AntigravityProvider } from "../../../src/providers/antigravity";
import { withSandboxEnvironment } from "../../fixtures/helpers/mock-env";
import {
	protoBytes,
	protoConcat,
	protoVarint,
} from "../../fixtures/helpers/protobuf-builder";

function protoString(field: number, value: string): Uint8Array {
	return protoBytes(field, Buffer.from(value, "utf8"));
}

async function withScopedEnv<T>(
	overrides: Record<string, string | undefined>,
	fn: () => Promise<T>,
): Promise<T> {
	const prev: Record<string, string | undefined> = {};
	for (const [k, v] of Object.entries(overrides)) {
		prev[k] = process.env[k];
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	try {
		return await fn();
	} finally {
		for (const [k, v] of Object.entries(prev)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	}
}

function createAgDb(dbPath: string): Database {
	const db = new Database(dbPath);
	db.run(`
		CREATE TABLE trajectory_metadata_blob (data BLOB);
		CREATE TABLE steps (
			idx INTEGER PRIMARY KEY,
			step_type INTEGER,
			status INTEGER DEFAULT 3,
			step_payload BLOB,
			metadata BLOB
		);
		CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
	`);
	return db;
}

function buildKvPair(key: string, val: string): Uint8Array {
	return protoConcat(protoString(1, key), protoString(2, val));
}

describe("Antigravity Subagent Parsing", () => {
	test("extracts parentSessionId, subagentRole, and subagentType from trajectory_metadata_blob and gen_metadata", async () => {
		await withSandboxEnvironment("darwin", async (sandbox) => {
			const agDir = path.join(sandbox.homeDir, ".gemini", "antigravity");
			const t3Dir = path.join(sandbox.rootDir, "empty_t3");
			mkdirSync(t3Dir, { recursive: true });
			await withScopedEnv(
				{ ANTIGRAVITY_HOME: agDir, T3_USER_DATA_DIR: t3Dir },
				async () => {
					const mockPaths = new DefaultPlatformPathService(
						new MockOsEnvProvider({
							platform: "darwin",
							home: sandbox.homeDir,
							env: { ANTIGRAVITY_HOME: agDir, T3_USER_DATA_DIR: t3Dir },
						}),
					);
					const convDir = path.join(agDir, "conversations");
					mkdirSync(convDir, { recursive: true });

					// Multi-hop subagent: parentCascadeId != rootCascadeId
					const subDbPath = path.join(convDir, "sub-child-1.db");
					const db = createAgDb(subDbPath);
					const trajBlob = protoConcat(
						protoString(7, "file:///workspace/sub-proj"),
						protoBytes(2, protoVarint(1, 1_780_000_000)),
						protoString(5, "parent-hop-1"),
						protoString(6, "root-cascade-0"),
						protoVarint(17, 2),
						protoBytes(
							8,
							protoConcat(
								protoString(1, "teamwork_explorer"),
								protoString(2, "Platform Path Explorer"),
							),
						),
					);
					db.run("INSERT INTO trajectory_metadata_blob (data) VALUES (?)", [
						trajBlob,
					]);

					const genData = protoBytes(
						1,
						protoConcat(
							protoString(19, "claude-sonnet-4-5"),
							protoBytes(
								4,
								protoConcat(
									protoVarint(2, 2400),
									protoVarint(3, 600),
									protoVarint(5, 1000),
									protoVarint(9, 150),
									protoString(11, "req-sub-1"),
								),
							),
							protoBytes(20, buildKvPair("cascade_id", "sub-child-1")),
							protoBytes(20, buildKvPair("parent_cascade_id", "parent-hop-1")),
							protoBytes(20, buildKvPair("root_cascade_id", "root-cascade-0")),
							protoBytes(20, buildKvPair("subagent_type", "teamwork_explorer")),
						),
					);
					db.run("INSERT INTO gen_metadata (idx, data) VALUES (0, ?)", [
						genData,
					]);
					db.close();

					const provider = new AntigravityProvider();
					const usage = await provider.readUsage(mockPaths);
					expect(usage.records).toHaveLength(1);
					const rec = usage.records[0];
					expect(rec?.isSubagent).toBe(true);
					expect(rec?.parentSessionId).toBe("parent-hop-1");
					expect(rec?.subagentRole).toBe("Platform Path Explorer");
					expect(rec?.subagentType).toBe("teamwork_explorer");
					expect(rec?.cwd).toBe("/workspace/sub-proj");
					expect(usage.messages.get("sub-child-1")).toBeUndefined();
				},
			);
		});
	});

	test("detects subagent from gen_metadata KV pairs and steps fallback without trajectory_metadata_blob", async () => {
		await withSandboxEnvironment("darwin", async (sandbox) => {
			const agDir = path.join(sandbox.homeDir, ".gemini", "antigravity");
			const t3Dir = path.join(sandbox.rootDir, "empty_t3");
			mkdirSync(t3Dir, { recursive: true });
			await withScopedEnv(
				{ ANTIGRAVITY_HOME: agDir, T3_USER_DATA_DIR: t3Dir },
				async () => {
					const mockPaths = new DefaultPlatformPathService(
						new MockOsEnvProvider({
							platform: "darwin",
							home: sandbox.homeDir,
							env: { ANTIGRAVITY_HOME: agDir, T3_USER_DATA_DIR: t3Dir },
						}),
					);
					const convDir = path.join(agDir, "conversations");
					mkdirSync(convDir, { recursive: true });

					// Case A: Only gen_metadata has parent_cascade_id + subagent_type
					const kvOnlyPath = path.join(convDir, "sub-kv-only.db");
					const dbA = createAgDb(kvOnlyPath);
					const genData = protoBytes(
						1,
						protoConcat(
							protoString(19, "gemini-2.5-pro"),
							protoBytes(
								4,
								protoConcat(
									protoVarint(2, 500),
									protoVarint(3, 120),
									protoString(11, "req-kv-1"),
								),
							),
							protoBytes(
								20,
								buildKvPair("parent_cascade_id", "root-kv-parent"),
							),
							protoBytes(20, buildKvPair("subagent_type", "worker")),
						),
					);
					dbA.run("INSERT INTO gen_metadata (idx, data) VALUES (0, ?)", [
						genData,
					]);
					dbA.close();

					// Case B: Mode B steps fallback with trajectory_metadata_blob
					const fallbackPath = path.join(convDir, "sub-steps-fallback.db");
					const dbB = createAgDb(fallbackPath);
					dbB.run("INSERT INTO trajectory_metadata_blob (data) VALUES (?)", [
						protoConcat(
							protoString(6, "root-fallback-parent"),
							protoVarint(17, 1),
							protoBytes(
								8,
								protoConcat(
									protoString(1, "research"),
									protoString(2, "Design Reviewer"),
								),
							),
						),
					]);
					const stepUsage = protoConcat(
						protoVarint(2, 900),
						protoVarint(3, 250),
						protoVarint(9, 40),
					);
					dbB.run(
						"INSERT INTO steps (idx, step_type, status, step_payload, metadata) VALUES (0, 15, 3, ?, NULL)",
						[protoBytes(5, protoBytes(9, stepUsage))],
					);
					dbB.close();

					const provider = new AntigravityProvider();
					const usage = await provider.readUsage(mockPaths);
					const kvRec = usage.records.find(
						(r) => r.sessionId === "sub-kv-only",
					);
					expect(kvRec?.isSubagent).toBe(true);
					expect(kvRec?.parentSessionId).toBe("root-kv-parent");
					expect(kvRec?.subagentType).toBe("worker");

					const fbRec = usage.records.find(
						(r) => r.sessionId === "sub-steps-fallback",
					);
					expect(fbRec?.isSubagent).toBe(true);
					expect(fbRec?.parentSessionId).toBe("root-fallback-parent");
					expect(fbRec?.subagentRole).toBe("Design Reviewer");
					expect(fbRec?.subagentType).toBe("research");
				},
			);
		});
	});

	test("reconstructs subagent transcript with step_type 101, tools, and clean title fallback over empty summary", async () => {
		await withSandboxEnvironment("darwin", async (sandbox) => {
			const agDir = path.join(sandbox.homeDir, ".gemini", "antigravity");
			const t3Dir = path.join(sandbox.rootDir, "empty_t3");
			mkdirSync(t3Dir, { recursive: true });
			await withScopedEnv(
				{ ANTIGRAVITY_HOME: agDir, T3_USER_DATA_DIR: t3Dir },
				async () => {
					const mockPaths = new DefaultPlatformPathService(
						new MockOsEnvProvider({
							platform: "darwin",
							home: sandbox.homeDir,
							env: { ANTIGRAVITY_HOME: agDir, T3_USER_DATA_DIR: t3Dir },
						}),
					);
					const convDir = path.join(agDir, "conversations");
					mkdirSync(convDir, { recursive: true });

					// conversation_summaries.db with empty string title "" (matches real AGY DBs)
					const sumDb = new Database(
						path.join(agDir, "conversation_summaries.db"),
					);
					sumDb.run(`
						CREATE TABLE conversation_summaries (
							conversation_id TEXT PRIMARY KEY,
							title TEXT,
							workspace_uris TEXT,
							last_modified_time TEXT
						);
					`);
					sumDb.run("INSERT INTO conversation_summaries VALUES (?, '', ?, ?)", [
						"sub-tx-1",
						JSON.stringify(["file:///workspace/sub-tx"]),
						"2026-11-26T12:00:00Z",
					]);
					sumDb.close();

					const db = createAgDb(path.join(convDir, "sub-tx-1.db"));
					db.run("INSERT INTO trajectory_metadata_blob (data) VALUES (?)", [
						protoConcat(
							protoString(5, "parent-tx-0"),
							protoVarint(17, 1),
							protoBytes(
								8,
								protoConcat(
									protoString(1, "worker"),
									protoString(2, "Swarm Worker (verifier)"),
								),
							),
						),
					]);

					// step 0: step_type 101 system/agent message envelope
					const step101 = protoBytes(
						114,
						protoString(
							1,
							"[Message] timestamp=2026-11-26T12:51:07Z sender=parent-tx-0 priority=MESSAGE_PRIORITY_HIGH content=Verify subagent parsing.",
						),
					);
					db.run(
						"INSERT INTO steps (idx, step_type, status, step_payload, metadata) VALUES (0, 101, 3, ?, ?)",
						[step101, protoBytes(1, protoVarint(1, 1_780_000_001))],
					);

					// step 1: step_type 15 assistant thinking + message
					const step15 = protoConcat(
						protoBytes(
							20,
							protoConcat(
								protoString(3, "Checking subagent DBs"),
								protoString(1, "I will inspect the files."),
							),
						),
						protoBytes(5, protoBytes(9, protoString(11, "req-tx-1"))),
					);
					db.run(
						"INSERT INTO steps (idx, step_type, status, step_payload, metadata) VALUES (1, 15, 3, ?, ?)",
						[step15, protoBytes(1, protoVarint(1, 1_780_000_002))],
					);

					// step 2: step_type 132 tool call + output
					const step132 = protoConcat(
						protoBytes(
							5,
							protoBytes(
								4,
								protoConcat(
									protoString(1, "call-1"),
									protoString(2, "post_message"),
									protoString(
										3,
										JSON.stringify({ text: "@coordinator [done]" }),
									),
								),
							),
						),
						protoBytes(156, protoBytes(2, protoString(1, "Posted #10"))),
					);
					db.run(
						"INSERT INTO steps (idx, step_type, status, step_payload, metadata) VALUES (2, 132, 3, ?, ?)",
						[step132, protoBytes(1, protoVarint(1, 1_780_000_003))],
					);
					db.close();

					const provider = new AntigravityProvider();
					// Bulk readTranscripts skips subagents
					const bulk = await provider.readTranscripts?.(mockPaths);
					expect(bulk?.sessions).toHaveLength(0);

					// Single readTranscript returns full subagent transcript
					const session = await provider.readTranscript(mockPaths, "sub-tx-1");
					expect(session).not.toBeNull();
					expect(session?.isSubagent).toBe(true);
					expect(session?.parentSessionId).toBe("parent-tx-0");
					expect(session?.subagentRole).toBe("Swarm Worker (verifier)");
					expect(session?.subagentType).toBe("worker");
					expect(session?.title).toBe("Subagent: Swarm Worker (verifier)");
					expect(session?.cwd).toBe("/workspace/sub-tx");

					const incomingUser = session?.items.find(
						(i) => i.role === "user" && i.kind === "message",
					);
					expect(incomingUser?.text).toBe("Verify subagent parsing.");
					expect(incomingUser?.turnId).toBe("1");

					const reasoningItem = session?.items.find(
						(i) => i.role === "assistant" && i.kind === "reasoning",
					);
					expect(reasoningItem?.text).toBe("Checking subagent DBs");

					const asstItem = session?.items.find(
						(i) => i.role === "assistant" && i.kind === "message",
					);
					expect(asstItem?.text).toBe("I will inspect the files.");
					expect(asstItem?.usageId).toBe("req-tx-1");

					const toolCall = session?.items.find((i) => i.kind === "tool_call");
					expect(toolCall?.name).toBe("post_message");
					const toolResult = session?.items.find(
						(i) => i.kind === "tool_result",
					);
					expect(toolResult?.output).toBe("Posted #10");
				},
			);
		});
	});

	test("enriches subagent parentSessionId and metadata from T3 statev2.sqlite", async () => {
		await withSandboxEnvironment("darwin", async (sandbox) => {
			const agDir = path.join(sandbox.homeDir, ".gemini", "antigravity");
			const t3Dir = path.join(sandbox.rootDir, "t3_userdata");
			mkdirSync(t3Dir, { recursive: true });
			await withScopedEnv(
				{ ANTIGRAVITY_HOME: agDir, T3_USER_DATA_DIR: t3Dir },
				async () => {
					const mockPaths = new DefaultPlatformPathService(
						new MockOsEnvProvider({
							platform: "darwin",
							home: sandbox.homeDir,
							env: { ANTIGRAVITY_HOME: agDir, T3_USER_DATA_DIR: t3Dir },
						}),
					);
					const convDir = path.join(agDir, "conversations");
					mkdirSync(convDir, { recursive: true });

					// T3 statev2.sqlite linking parent t1 -> child t2
					const t3Db = new Database(path.join(t3Dir, "statev2.sqlite"));
					t3Db.run(`
						CREATE TABLE orchestration_v2_projection_threads (
							thread_id TEXT PRIMARY KEY,
							title TEXT
						);
						CREATE TABLE orchestration_v2_projection_provider_threads (
							thread_id TEXT PRIMARY KEY,
							driver TEXT,
							payload_json TEXT
						);
						CREATE TABLE orchestration_v2_projection_subagents (
							subagent_id TEXT PRIMARY KEY,
							thread_id TEXT,
							child_thread_id TEXT,
							driver TEXT,
							provider TEXT,
							payload_json TEXT
						);
					`);
					t3Db.run(
						"INSERT INTO orchestration_v2_projection_threads VALUES ('t-parent', 'Root T3 Thread')",
					);
					t3Db.run(
						"INSERT INTO orchestration_v2_projection_provider_threads VALUES ('t-parent', 'antigravity', ?)",
						[JSON.stringify({ nativeThreadRef: { nativeId: "t3-parent-1" } })],
					);
					t3Db.run(
						"INSERT INTO orchestration_v2_projection_provider_threads VALUES ('t-child', 'antigravity', ?)",
						[JSON.stringify({ nativeThreadRef: { nativeId: "t3-child-1" } })],
					);
					t3Db.run(
						"INSERT INTO orchestration_v2_projection_subagents VALUES ('sub-row-1', 't-parent', 't-child', 'antigravity', 'antigravity', ?)",
						[
							JSON.stringify({
								title: "T3 Subagent Batch",
								subagentRole: "Batch Worker",
								subagentType: "provider_native",
							}),
						],
					);
					t3Db.close();

					const db = createAgDb(path.join(convDir, "t3-child-1.db"));
					const genData = protoBytes(
						1,
						protoConcat(
							protoString(19, "claude-opus-4-5"),
							protoBytes(
								4,
								protoConcat(
									protoVarint(2, 300),
									protoVarint(3, 80),
									protoString(11, "req-t3-sub-1"),
								),
							),
						),
					);
					db.run("INSERT INTO gen_metadata (idx, data) VALUES (0, ?)", [
						genData,
					]);
					db.close();

					const provider = new AntigravityProvider();
					const usage = await provider.readUsage(mockPaths);
					expect(usage.records).toHaveLength(1);
					expect(usage.records[0]?.isSubagent).toBe(true);
					expect(usage.records[0]?.parentSessionId).toBe("t3-parent-1");
					expect(usage.records[0]?.subagentRole).toBe("Batch Worker");
					expect(usage.records[0]?.subagentType).toBe("provider_native");

					const tx = await provider.readTranscript(mockPaths, "t3-child-1");
					expect(tx?.isSubagent).toBe(true);
					expect(tx?.parentSessionId).toBe("t3-parent-1");
					expect(tx?.subagentRole).toBe("Batch Worker");
					expect(tx?.subagentType).toBe("provider_native");
					expect(tx?.title).toBe("T3 Subagent Batch");
				},
			);
		});
	});

	test("classifies step_type 101 by sender across parent and subagent sessions", async () => {
		await withSandboxEnvironment("darwin", async (sandbox) => {
			const agDir = path.join(sandbox.homeDir, ".gemini", "antigravity");
			await withScopedEnv(
				{ ANTIGRAVITY_HOME: agDir, T3_USER_DATA_DIR: undefined },
				async () => {
					const mockPaths = new DefaultPlatformPathService(
						new MockOsEnvProvider({
							platform: "darwin",
							home: sandbox.homeDir,
							env: { ANTIGRAVITY_HOME: agDir },
						}),
					);
					const convDir = path.join(agDir, "conversations");
					mkdirSync(convDir, { recursive: true });

					const db = new Database(path.join(convDir, "parent-msg-1.db"));
					db.run(
						"CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB, metadata BLOB)",
					);
					db.run("CREATE TABLE metadata (key TEXT PRIMARY KEY, value BLOB)");
					db.run(
						"INSERT INTO steps (idx, step_type, status, step_payload, metadata) VALUES (0, 101, 3, ?, ?)",
						[
							protoBytes(
								114,
								protoString(
									1,
									"[Message] timestamp=2026-12-20T12:00:00Z sender=sub-agent-uuid-1 priority=MESSAGE_PRIORITY_HIGH content=Audit complete.",
								),
							),
							protoBytes(1, protoVarint(1, 1_780_000_001)),
						],
					);
					db.run(
						"INSERT INTO steps (idx, step_type, status, step_payload, metadata) VALUES (1, 101, 3, ?, ?)",
						[
							protoBytes(
								114,
								protoString(
									1,
									"[Message] timestamp=2026-12-20T12:00:01Z sender=system priority=MESSAGE_PRIORITY_LOW content=Server restarted.",
								),
							),
							protoBytes(1, protoVarint(1, 1_780_000_002)),
						],
					);
					db.run(
						"INSERT INTO steps (idx, step_type, status, step_payload, metadata) VALUES (2, 101, 3, ?, ?)",
						[
							protoBytes(
								114,
								protoString(
									1,
									"[Message] timestamp=2026-12-20T12:00:02Z sender=parent-msg-1/task-9 priority=MESSAGE_PRIORITY_LOW content=Task done.",
								),
							),
							protoBytes(1, protoVarint(1, 1_780_000_003)),
						],
					);
					db.run(
						"INSERT INTO steps (idx, step_type, status, step_payload, metadata) VALUES (3, 101, 3, ?, ?)",
						[
							protoBytes(
								114,
								protoString(
									1,
									"[Message] timestamp=2026-12-20T12:00:03Z sender=sub-agent-uuid-2 priority=MESSAGE_PRIORITY_HIGH content=[swarm] new board message #5",
								),
							),
							protoBytes(1, protoVarint(1, 1_780_000_004)),
						],
					);
					db.close();

					const provider = new AntigravityProvider();
					const parent = await provider.readTranscript(
						mockPaths,
						"parent-msg-1",
					);
					expect(parent?.items).toHaveLength(4);
					expect(parent?.items[0]).toMatchObject({
						role: "system",
						kind: "other",
						name: "agent_message",
						text: "Audit complete.",
						input: { sender: "sub-agent-uuid-1", message: "Audit complete." },
					});
					expect(parent?.items[1]).toMatchObject({
						role: "system",
						kind: "other",
						text: "Server restarted.",
					});
					expect(parent?.items[1]?.name).toBeUndefined();
					expect(parent?.items[2]).toMatchObject({
						role: "system",
						kind: "other",
						text: "Task done.",
					});
					expect(parent?.items[2]?.name).toBeUndefined();
					expect(parent?.items[3]).toMatchObject({
						role: "system",
						kind: "other",
						text: "[swarm] new board message #5",
					});
					expect(parent?.items[3]?.name).toBeUndefined();
				},
			);
		});
	});
});
