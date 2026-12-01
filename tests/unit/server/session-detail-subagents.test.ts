import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { handleApi } from "../../../server/api";
import { sessionDetailPayload } from "../../../server/data/session-detail";
import { store } from "../../../server/data/store";
import { writeJsonlFile } from "../../fixtures/helpers/jsonl-generator";

describe("sessionDetailPayload subagent linking, totals, and API default level", () => {
	const tmpRoot = path.join(
		os.tmpdir(),
		`ct-session-subagents-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
	);
	const dbPath = path.join(tmpRoot, "store.db");
	const codexHome = path.join(tmpRoot, "codex");
	const dshHome = path.join(tmpRoot, "dsh");
	const savedEnv = new Map<string, string | undefined>();

	beforeAll(async () => {
		const envKeys = [
			"HOME",
			"CODEX_HOME",
			"DSH_HOME",
			"OPENCODE_DATA_DIR",
			"OPENCODE_DB",
			"COMMANDCODE_HOME",
			"ANTIGRAVITY_HOME",
			"T3_USER_DATA_DIR",
			"CLAUDE_CONFIG_DIR",
			"AIDER_HOME",
			"GOOSE_PATH_ROOT",
			"OPENHANDS_DIR",
			"OPENHANDS_CONVERSATIONS_DIR",
		] as const;
		for (const key of envKeys) savedEnv.set(key, process.env[key]);

		const emptyHome = path.join(tmpRoot, "home");
		mkdirSync(emptyHome, { recursive: true });
		mkdirSync(codexHome, { recursive: true });
		mkdirSync(dshHome, { recursive: true });

		process.env.HOME = emptyHome;
		process.env.CODEX_HOME = codexHome;
		process.env.DSH_HOME = dshHome;
		process.env.OPENCODE_DATA_DIR = path.join(tmpRoot, "opencode");
		process.env.OPENCODE_DB = path.join(tmpRoot, "opencode-missing.db");
		process.env.COMMANDCODE_HOME = path.join(tmpRoot, "commandcode");
		process.env.ANTIGRAVITY_HOME = path.join(tmpRoot, "antigravity");
		process.env.T3_USER_DATA_DIR = path.join(tmpRoot, "t3");
		process.env.CLAUDE_CONFIG_DIR = path.join(tmpRoot, "claude");
		process.env.AIDER_HOME = path.join(tmpRoot, "aider");
		process.env.GOOSE_PATH_ROOT = path.join(tmpRoot, "goose");
		process.env.OPENHANDS_DIR = path.join(tmpRoot, "openhands");
		process.env.OPENHANDS_CONVERSATIONS_DIR = path.join(
			tmpRoot,
			"openhands",
			"conversations",
		);

		// 1. Codex parent with 2 spawned subagents:
		//    - First spawn_agent has NO echoed agent_id in output (tests fallback role+type+timestamp matching)
		//    - Second spawn_agent has echoed agent_id in output (tests explicit ID linking + claiming)
		//    - Plus send_input referencing the second subagent
		const parentId = "019f1000-0000-7000-8000-000000000001";
		const child1Id = "019f1000-0000-7000-8000-000000000002";
		const child2Id = "019f1000-0000-7000-8000-000000000003";
		const codexSessionsDir = path.join(
			codexHome,
			"sessions",
			"2026",
			"12",
			"01",
		);

		writeJsonlFile(
			path.join(
				codexSessionsDir,
				`rollout-2026-12-01T10-00-00-${parentId}.jsonl`,
			),
			[
				{
					timestamp: "2026-12-01T10:00:00.000Z",
					type: "session_meta",
					payload: {
						id: parentId,
						session_id: parentId,
						source: "vscode",
						thread_source: "user",
						cwd: "/workspace/demo",
						timestamp: "2026-12-01T10:00:00.000Z",
					},
				},
				{
					timestamp: "2026-12-01T10:00:01.000Z",
					type: "response_item",
					payload: {
						type: "message",
						role: "user",
						content: [{ type: "input_text", text: "Run parallel checks" }],
					},
				},
				{
					timestamp: "2026-12-01T10:00:02.000Z",
					type: "response_item",
					payload: {
						type: "function_call",
						name: "spawn_agent",
						call_id: "call_sub_1",
						arguments: JSON.stringify({
							agent_type: "explorer",
							task_name: "explorer",
							message: "Inspect schema",
						}),
					},
				},
				{
					timestamp: "2026-12-01T10:00:03.000Z",
					type: "response_item",
					payload: {
						type: "function_call_output",
						call_id: "call_sub_1",
						output: "Spawned",
					},
				},
				{
					timestamp: "2026-12-01T10:05:00.000Z",
					type: "response_item",
					payload: {
						type: "function_call",
						name: "spawn_agent",
						call_id: "call_sub_2",
						arguments: JSON.stringify({
							agent_type: "explorer",
							task_name: "explorer",
							message: "Inspect API routes",
						}),
					},
				},
				{
					timestamp: "2026-12-01T10:05:01.000Z",
					type: "response_item",
					payload: {
						type: "function_call_output",
						call_id: "call_sub_2",
						output: JSON.stringify({ agent_id: child2Id }),
					},
				},
				{
					timestamp: "2026-12-01T10:05:10.000Z",
					type: "response_item",
					payload: {
						type: "function_call",
						name: "send_input",
						call_id: "call_send_2",
						arguments: JSON.stringify({
							id: child2Id,
							message: "Check errors",
						}),
					},
				},
				{
					timestamp: "2026-12-01T10:05:20.000Z",
					type: "token_usage_record",
					payload: {
						response_id: "resp_parent",
						turn_id: "turn_parent",
						usage: { input_tokens: 1000, output_tokens: 200 },
					},
				},
			],
		);

		writeJsonlFile(
			path.join(
				codexSessionsDir,
				`rollout-2026-12-01T10-00-02-${child1Id}.jsonl`,
			),
			[
				{
					timestamp: "2026-12-01T10:00:02.500Z",
					type: "session_meta",
					payload: {
						id: child1Id,
						session_id: parentId,
						title: "Schema Explorer",
						thread_source: "subagent",
						source: {
							subagent: {
								thread_spawn: {
									parent_thread_id: parentId,
									depth: 1,
									agent_nickname: "FirstExplorer",
									agent_role: "explorer",
								},
							},
						},
						cwd: "/workspace/demo",
						timestamp: "2026-12-01T10:00:02.500Z",
					},
				},
				{
					timestamp: "2026-12-01T10:00:03.000Z",
					type: "response_item",
					payload: {
						type: "message",
						role: "user",
						content: [{ type: "input_text", text: "Inspect schema" }],
					},
				},
				{
					timestamp: "2026-12-01T10:00:04.000Z",
					type: "token_usage_record",
					payload: {
						thread_id: child1Id,
						session_id: parentId,
						response_id: "resp_c1",
						turn_id: "turn_c1",
						usage: { input_tokens: 300, output_tokens: 50 },
					},
				},
			],
		);

		writeJsonlFile(
			path.join(
				codexSessionsDir,
				`rollout-2026-12-01T10-05-00-${child2Id}.jsonl`,
			),
			[
				{
					timestamp: "2026-12-01T10:05:00.500Z",
					type: "session_meta",
					payload: {
						id: child2Id,
						session_id: parentId,
						title: "API Explorer",
						thread_source: "subagent",
						source: {
							subagent: {
								thread_spawn: {
									parent_thread_id: parentId,
									depth: 1,
									agent_nickname: "SecondExplorer",
									agent_role: "explorer",
								},
							},
						},
						cwd: "/workspace/demo",
						timestamp: "2026-12-01T10:05:00.500Z",
					},
				},
				{
					timestamp: "2026-12-01T10:05:01.000Z",
					type: "response_item",
					payload: {
						type: "message",
						role: "user",
						content: [{ type: "input_text", text: "Inspect API routes" }],
					},
				},
				{
					timestamp: "2026-12-01T10:05:02.000Z",
					type: "token_usage_record",
					payload: {
						thread_id: child2Id,
						session_id: parentId,
						response_id: "resp_c2",
						turn_id: "turn_c2",
						usage: { input_tokens: 450, output_tokens: 80 },
					},
				},
			],
		);

		// 2. Standalone DSH session with no subagents
		const dshDir = path.join(
			dshHome,
			"sessions",
			"--workspace-demo--",
			"dsh-solo",
		);
		mkdirSync(dshDir, { recursive: true });
		writeFileSync(
			path.join(dshDir, "session.jsonl"),
			[
				JSON.stringify({
					type: "session",
					id: "dsh-solo",
					cwd: "/workspace/demo",
					title: "Solo DSH",
					createdAt: "2026-12-01T09:00:00.000Z",
				}),
				JSON.stringify({
					type: "user/message",
					seq: 1,
					time: "2026-12-01T09:00:01.000Z",
					data: { turn: 1, content: [{ type: "text", text: "Check git" }] },
				}),
				JSON.stringify({
					type: "tool/call",
					seq: 2,
					time: "2026-12-01T09:00:02.000Z",
					data: {
						turn: 1,
						callId: "call-git",
						name: "bash",
						arguments: { command: "git status" },
					},
				}),
				JSON.stringify({
					type: "tool/result",
					seq: 3,
					time: "2026-12-01T09:00:03.000Z",
					data: {
						turn: 1,
						callId: "call-git",
						message: { content: [{ type: "text", text: "clean" }] },
					},
				}),
				JSON.stringify({
					type: "assistant/message",
					id: "dsh-a1",
					time: "2026-12-01T09:00:04.000Z",
					data: {
						turn: 1,
						message: {
							source: { provider: "openai", model: "gpt-5" },
							content: [{ type: "text", text: "Working tree is clean." }],
						},
						usage: { inputTokens: 50, outputTokens: 10 },
					},
				}),
			].join("\n"),
			"utf8",
		);

		store.configure({ dbPath, skipAutoPricingRefresh: true });
		await store.start();
		await store.ensureReady();
	});

	afterAll(() => {
		store.close();
		for (const [key, val] of savedEnv.entries()) {
			if (val === undefined) delete process.env[key];
			else process.env[key] = val;
		}
		try {
			rmSync(tmpRoot, { recursive: true, force: true });
		} catch {}
	});

	test("links subagent tool calls by explicit ID and fallback role/timestamp, and computes subagentTotals + combinedTotals", async () => {
		const parentKey = "codex:019f1000-0000-7000-8000-000000000001";
		const child1Id = "019f1000-0000-7000-8000-000000000002";
		const child2Id = "019f1000-0000-7000-8000-000000000003";

		const payload = await sessionDetailPayload(parentKey, "agent_full");
		expect(payload.childSessions).toHaveLength(2);

		// Subagent and combined totals
		expect(payload.subagentTotals).toBeDefined();
		expect(payload.subagentTotals?.sessions).toBe(2);
		expect(payload.subagentTotals?.messages).toBe(0);
		expect(payload.subagentTotals?.requests).toBe(2);
		expect(payload.subagentTotals?.inputTokens).toBe(750);
		expect(payload.subagentTotals?.outputTokens).toBe(130);

		expect(payload.combinedTotals).toBeDefined();
		expect(payload.combinedTotals?.sessions).toBe(3);
		expect(payload.combinedTotals?.messages).toBe(1);
		expect(payload.combinedTotals?.requests).toBe(3);
		expect(payload.combinedTotals?.inputTokens).toBe(1750);
		expect(payload.combinedTotals?.outputTokens).toBe(330);

		const toolItems = payload.items.filter((i) => i.kind === "tool_call");
		expect(toolItems).toHaveLength(3);

		const firstSpawn = toolItems[0]?.operations?.[0];
		expect(firstSpawn?.detailKind).toBe("subagent");
		expect(firstSpawn?.subagent).toMatchObject({
			sessionId: child1Id,
			harness: "codex",
			title: "Subagent: explorer",
			role: "explorer",
			prompt: "Inspect schema",
		});

		const secondSpawn = toolItems[1]?.operations?.[0];
		expect(secondSpawn?.detailKind).toBe("subagent");
		expect(secondSpawn?.subagent).toMatchObject({
			sessionId: child2Id,
			harness: "codex",
			title: "Subagent: explorer",
			role: "explorer",
			prompt: "Inspect API routes",
		});

		const sendInput = toolItems[2]?.operations?.[0];
		expect(sendInput?.detailKind).toBe("subagent");
		expect(sendInput?.subagent).toMatchObject({
			sessionId: child2Id,
			harness: "codex",
			title: "Subagent: explorer",
			prompt: "Check errors",
		});
	});

	test("API defaults session detail level to agent_full while preserving explicit level overrides and single-file DSH loading", async () => {
		const defaultRes = await handleApi(
			new Request("http://localhost:4317/api/sessions/dsh/dsh-solo"),
			new URL("http://localhost:4317/api/sessions/dsh/dsh-solo"),
		);
		expect(defaultRes.status).toBe(200);
		const defaultData = await defaultRes.json();
		expect(defaultData.level).toBe("agent_full");
		expect(defaultData.subagentTotals).toBeUndefined();
		expect(defaultData.combinedTotals).toBeUndefined();
		const bashCall = defaultData.items.find(
			(item: { kind: string }) => item.kind === "tool_call",
		);
		expect(bashCall).toBeDefined();
		expect(bashCall.operations?.[0]).toMatchObject({
			detailKind: "command",
			command: "git status",
			outputPreview: "clean",
		});

		const chatRes = await handleApi(
			new Request("http://localhost:4317/api/sessions/dsh/dsh-solo?level=chat"),
			new URL("http://localhost:4317/api/sessions/dsh/dsh-solo?level=chat"),
		);
		expect(chatRes.status).toBe(200);
		const chatData = await chatRes.json();
		expect(chatData.level).toBe("chat");
		expect(
			chatData.items.some(
				(item: { kind: string }) => item.kind === "tool_call",
			),
		).toBe(false);
	});
});
