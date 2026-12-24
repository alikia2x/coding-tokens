import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { handleApi } from "../../server/api";
import { renderBatchSessionEntries } from "../../server/data/session-export";
import { DataStore, store } from "../../server/data/store";
import { startServer } from "../../server/start";

describe("Server REST API Integration Suite", () => {
	const suiteTmp = path.join(
		os.tmpdir(),
		`ct-api-suite-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
	);
	const dbPath = path.join(suiteTmp, "api-store.db");
	const codexHome = path.join(suiteTmp, "codex");
	const dshHome = path.join(suiteTmp, "dsh");
	const exportTargetDir = path.join(suiteTmp, "api-exports");

	let originalEnv: Record<string, string | undefined>;
	let serverInstance: ReturnType<typeof startServer> | null = null;
	let baseUrl = "";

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
			"XDG_CONFIG_HOME",
			"XDG_DATA_HOME",
			"XDG_CACHE_HOME",
		] as const;
		originalEnv = {};
		for (const key of envKeys) {
			originalEnv[key] = process.env[key];
		}

		const mockHome = path.join(suiteTmp, "home");
		mkdirSync(suiteTmp, { recursive: true });
		mkdirSync(mockHome, { recursive: true });
		mkdirSync(codexHome, { recursive: true });
		mkdirSync(dshHome, { recursive: true });
		mkdirSync(exportTargetDir, { recursive: true });

		process.env.HOME = mockHome;
		process.env.CODEX_HOME = codexHome;
		process.env.DSH_HOME = dshHome;
		process.env.OPENCODE_DATA_DIR = path.join(suiteTmp, "opencode");
		process.env.OPENCODE_DB = path.join(suiteTmp, "opencode.db");
		process.env.COMMANDCODE_HOME = path.join(suiteTmp, "commandcode");
		process.env.ANTIGRAVITY_HOME = path.join(suiteTmp, "antigravity");
		process.env.T3_USER_DATA_DIR = path.join(suiteTmp, "t3");
		process.env.CLAUDE_CONFIG_DIR = path.join(suiteTmp, "claude");
		process.env.AIDER_HOME = path.join(suiteTmp, "aider");
		process.env.GOOSE_PATH_ROOT = path.join(suiteTmp, "goose");
		process.env.OPENHANDS_DIR = path.join(suiteTmp, "openhands");
		process.env.OPENHANDS_CONVERSATIONS_DIR = path.join(
			suiteTmp,
			"openhands",
			"conversations",
		);
		process.env.XDG_CONFIG_HOME = path.join(suiteTmp, "xdg-config");
		process.env.XDG_DATA_HOME = path.join(suiteTmp, "xdg-data");
		process.env.XDG_CACHE_HOME = path.join(suiteTmp, "xdg-cache");

		for (const key of envKeys) {
			if (key !== "OPENCODE_DB") {
				const dir = process.env[key];
				if (dir) mkdirSync(dir, { recursive: true });
			}
		}

		// Seed a valid Codex session so that sessions and exports succeed
		const codexSessionsDir = path.join(codexHome, "sessions");
		mkdirSync(codexSessionsDir, { recursive: true });
		const sampleSessionFile = path.join(
			codexSessionsDir,
			"rollout-2026-03-15T10-00-00-codex-sess-1.jsonl",
		);
		const lines = [
			JSON.stringify({
				type: "session_meta",
				timestamp: "2026-03-15T10:00:00.000Z",
				payload: {
					id: "codex-sess-1",
					timestamp: "2026-03-15T10:00:00.000Z",
					cwd: "/workspace/sample-project",
				},
			}),
			JSON.stringify({
				type: "response_item",
				timestamp: "2026-03-15T10:00:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Implement REST API tests." }],
				},
			}),
			JSON.stringify({
				type: "response_item",
				timestamp: "2026-03-15T10:00:02.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [
						{ type: "text", text: "Writing integration test suite now." },
					],
				},
			}),
			JSON.stringify({
				type: "token_usage_record",
				timestamp: "2026-03-15T10:00:03.000Z",
				payload: {
					usage: {
						input_tokens: 350,
						output_tokens: 120,
						cached_input_tokens: 50,
						reasoning_output_tokens: 15,
					},
				},
			}),
		];
		writeFileSync(sampleSessionFile, lines.join("\n"), "utf8");

		// Seed a parent session with nested subagents and a sibling review session
		const writeCodexRollout = (
			filename: string,
			rows: Record<string, unknown>[],
		) => {
			writeFileSync(
				path.join(codexSessionsDir, filename),
				rows.map((row) => JSON.stringify(row)).join("\n"),
				"utf8",
			);
		};
		writeCodexRollout("rollout-2026-03-16T10-00-00-codex-parent-sub.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-16T10:00:00.000Z",
				payload: {
					id: "codex-parent-sub",
					timestamp: "2026-03-16T10:00:00.000Z",
					cwd: "/workspace/sample-project",
				},
			},
			{
				type: "turn_context",
				timestamp: "2026-03-16T10:00:00.500Z",
				payload: { model: "gpt-5" },
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T10:00:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Parent orchestrator prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T10:00:02.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Parent orchestrator reply." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-16T10:00:03.000Z",
				payload: {
					usage: { input_tokens: 200, output_tokens: 80 },
				},
			},
		]);
		writeCodexRollout("rollout-2026-03-16T10-01-00-codex-child-sub.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-16T10:01:00.000Z",
				payload: {
					id: "codex-child-sub",
					timestamp: "2026-03-16T10:01:00.000Z",
					cwd: "/workspace/sample-project",
					source: {
						subagent: {
							thread_spawn: {
								parent_thread_id: "codex-parent-sub",
								agent_role: "explorer",
							},
						},
					},
				},
			},
			{
				type: "turn_context",
				timestamp: "2026-03-16T10:01:00.500Z",
				payload: { model: "gpt-5-mini" },
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T10:01:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Child subagent prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T10:01:02.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Child subagent reply." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-16T10:01:03.000Z",
				payload: {
					usage: { input_tokens: 410, output_tokens: 95 },
				},
			},
		]);
		writeCodexRollout(
			"rollout-2026-03-16T10-02-00-codex-grandchild-sub.jsonl",
			[
				{
					type: "session_meta",
					timestamp: "2026-03-16T10:02:00.000Z",
					payload: {
						id: "codex-grandchild-sub",
						timestamp: "2026-03-16T10:02:00.000Z",
						cwd: "/workspace/sample-project",
						source: {
							subagent: {
								thread_spawn: {
									parent_thread_id: "codex-child-sub",
									agent_role: "worker",
								},
							},
						},
					},
				},
				{
					type: "turn_context",
					timestamp: "2026-03-16T10:02:00.500Z",
					payload: { model: "gpt-5-mini" },
				},
				{
					type: "response_item",
					timestamp: "2026-03-16T10:02:01.000Z",
					payload: {
						type: "message",
						role: "user",
						content: [{ type: "text", text: "Grandchild subagent prompt." }],
					},
				},
				{
					type: "response_item",
					timestamp: "2026-03-16T10:02:02.000Z",
					payload: {
						type: "message",
						role: "assistant",
						content: [{ type: "text", text: "Grandchild subagent reply." }],
					},
				},
				{
					type: "token_usage_record",
					timestamp: "2026-03-16T10:02:03.000Z",
					payload: {
						usage: { input_tokens: 120, output_tokens: 45 },
					},
				},
			],
		);
		// Multi-turn parent session with 3 turns and 2 time-separated child subagents
		writeCodexRollout("rollout-2026-03-17T10-00-00-codex-turn-parent.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-17T10:00:00.000Z",
				payload: {
					id: "codex-turn-parent",
					timestamp: "2026-03-17T10:00:00.000Z",
					cwd: "/workspace/sample-project",
				},
			},
			{
				type: "turn_context",
				timestamp: "2026-03-17T10:00:00.500Z",
				payload: { model: "gpt-5" },
			},
			{
				type: "event_msg",
				timestamp: "2026-03-17T10:00:00.800Z",
				payload: { type: "task_started", turn_id: "turn-1" },
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T10:00:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Turn one prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T10:00:10.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Turn one answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-17T10:00:11.000Z",
				payload: {
					usage: { input_tokens: 100, output_tokens: 20 },
				},
			},
			{
				type: "event_msg",
				timestamp: "2026-03-17T10:04:59.000Z",
				payload: { type: "task_started", turn_id: "turn-2" },
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T10:05:00.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Turn two prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T10:05:10.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Turn two answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-17T10:05:11.000Z",
				payload: {
					usage: { input_tokens: 200, output_tokens: 40 },
				},
			},
			{
				type: "event_msg",
				timestamp: "2026-03-17T10:09:59.000Z",
				payload: { type: "task_started", turn_id: "turn-3" },
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T10:10:00.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Turn three prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T10:10:10.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Turn three answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-17T10:10:11.000Z",
				payload: {
					usage: { input_tokens: 300, output_tokens: 60 },
				},
			},
		]);
		writeCodexRollout(
			"rollout-2026-03-17T10-00-02-codex-turn-sub-early.jsonl",
			[
				{
					type: "session_meta",
					timestamp: "2026-03-17T10:00:02.000Z",
					payload: {
						id: "codex-turn-sub-early",
						timestamp: "2026-03-17T10:00:02.000Z",
						cwd: "/workspace/sample-project",
						source: {
							subagent: {
								thread_spawn: {
									parent_thread_id: "codex-turn-parent",
									agent_role: "explorer",
								},
							},
						},
					},
				},
				{
					type: "response_item",
					timestamp: "2026-03-17T10:00:03.000Z",
					payload: {
						type: "message",
						role: "user",
						content: [{ type: "text", text: "Early subagent task." }],
					},
				},
				{
					type: "response_item",
					timestamp: "2026-03-17T10:00:04.000Z",
					payload: {
						type: "message",
						role: "assistant",
						content: [{ type: "text", text: "Early subagent result." }],
					},
				},
			],
		);
		writeCodexRollout("rollout-2026-03-17T10-10-02-codex-turn-sub-late.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-17T10:10:02.000Z",
				payload: {
					id: "codex-turn-sub-late",
					timestamp: "2026-03-17T10:10:02.000Z",
					cwd: "/workspace/sample-project",
					source: {
						subagent: {
							thread_spawn: {
								parent_thread_id: "codex-turn-parent",
								agent_role: "worker",
							},
						},
					},
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T10:10:03.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Late subagent task." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T10:10:04.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Late subagent result." }],
				},
			},
		]);
		writeCodexRollout("rollout-2026-03-16T10-03-00-codex-review-sub.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-16T10:03:00.000Z",
				payload: {
					id: "codex-review-sub",
					timestamp: "2026-03-16T10:03:00.000Z",
					cwd: "/workspace/sample-project",
					parent_thread_id: "codex-parent-sub",
					source: { subagent: "review" },
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T10:03:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Guardian review prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T10:03:02.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Guardian review reply." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-16T10:03:03.000Z",
				payload: {
					usage: { input_tokens: 50, output_tokens: 10 },
				},
			},
		]);
		writeCodexRollout("rollout-2026-03-18T10-00-00-codex-reason-parent.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-18T10:00:00.000Z",
				payload: {
					id: "codex-reason-parent",
					timestamp: "2026-03-18T10:00:00.000Z",
					cwd: "/workspace/sample-project",
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-18T10:00:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Reasoning parent prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-18T10:00:01.500Z",
				payload: {
					type: "reasoning",
					id: "rs-parent-1",
					summary: [{ type: "summary_text", text: "Parent internal thought" }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-18T10:00:02.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Reasoning parent reply." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-18T10:00:03.000Z",
				payload: {
					usage: { input_tokens: 120, output_tokens: 40 },
				},
			},
		]);
		writeCodexRollout("rollout-2026-03-18T10-01-00-codex-reason-child.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-18T10:01:00.000Z",
				payload: {
					id: "codex-reason-child",
					timestamp: "2026-03-18T10:01:00.000Z",
					cwd: "/workspace/sample-project",
					source: {
						subagent: {
							thread_spawn: {
								parent_thread_id: "codex-reason-parent",
								agent_role: "explorer",
							},
						},
					},
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-18T10:01:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Reasoning child prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-18T10:01:01.500Z",
				payload: {
					type: "reasoning",
					id: "rs-child-1",
					summary: [{ type: "summary_text", text: "Child internal thought" }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-18T10:01:02.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Reasoning child reply." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-18T10:01:03.000Z",
				payload: {
					usage: { input_tokens: 90, output_tokens: 25 },
				},
			},
		]);

		// Configure store and refresh data
		store.configure({ dbPath, skipAutoPricingRefresh: true });
		await store.start();
		await store.ensureReady();

		// Start ephemeral server for real socket testing
		serverInstance = startServer({
			port: 0,
			hostname: "127.0.0.1",
			dbPath,
		});
		baseUrl = `http://127.0.0.1:${serverInstance.port}`;
	});

	afterAll(() => {
		if (serverInstance?.server) {
			serverInstance.server.stop();
		}
		store.configure({ skipAutoPricingRefresh: false });
		store.close();
		for (const [key, val] of Object.entries(originalEnv)) {
			if (val === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = val;
			}
		}
		try {
			rmSync(suiteTmp, { recursive: true, force: true });
		} catch {
			// ignore cleanup errors
		}
	});

	async function dispatchApi(
		pathAndQuery: string,
		options: {
			method?: string;
			body?: unknown;
			headers?: Record<string, string>;
		} = {},
	) {
		const url = new URL(`http://localhost:4317${pathAndQuery}`);
		const reqInit: RequestInit = {
			method: options.method ?? "GET",
			headers: {
				"Content-Type": "application/json",
				...(options.headers ?? {}),
			},
		};
		if (options.body !== undefined) {
			reqInit.body = JSON.stringify(options.body);
		}
		const request = new Request(url.toString(), reqInit);
		return await handleApi(request, url);
	}

	// =========================================================================
	// Tier 1: Happy-Path Endpoints (14 tests)
	// =========================================================================
	describe("Tier 1: Happy-Path REST API Endpoints", () => {
		test("API-T1-01: GET /api/overview returns totals, sparkline, and top rankings", async () => {
			const res = await dispatchApi("/api/overview");
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("totals");
			expect(data.totals).toHaveProperty("sessions");
			expect(data.totals).toHaveProperty("inputTokens");
			expect(data.totals).toHaveProperty("outputTokens");
			expect(data.totals).toHaveProperty("costUsd");
			expect(data).toHaveProperty("buckets");
			expect(data).toHaveProperty("harnesses");
			expect(data).toHaveProperty("models");
			expect(data).toHaveProperty("projects");
			expect(data).toHaveProperty("recentSessions");
		});

		test("API-T1-02: GET /api/sessions returns session summaries and warnings", async () => {
			const res = await dispatchApi("/api/sessions");
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("sessions");
			expect(Array.isArray(data.sessions)).toBe(true);
			expect(data).toHaveProperty("indexedAt");
			expect(data).toHaveProperty("warnings");
		});

		test("API-T1-03: GET /api/harnesses returns harness report entries", async () => {
			const res = await dispatchApi("/api/harnesses");
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("rows");
			expect(Array.isArray(data.rows)).toBe(true);
			expect(data).toHaveProperty("totals");
			for (const h of data.rows) {
				expect(h).toHaveProperty("harness");
				expect(h).toHaveProperty("label");
				expect(h).toHaveProperty("available");
			}
		});

		test("API-T1-04: GET /api/models returns model report entries", async () => {
			const res = await dispatchApi("/api/models");
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("rows");
			expect(Array.isArray(data.rows)).toBe(true);
			expect(data).toHaveProperty("totals");
		});

		test("API-T1-05: GET /api/projects returns project report entries", async () => {
			const res = await dispatchApi("/api/projects");
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("rows");
			expect(Array.isArray(data.rows)).toBe(true);
			expect(data).toHaveProperty("totals");
		});

		test("API-T1-06: GET /api/settings conforms to AppSettings schema", async () => {
			const res = await dispatchApi("/api/settings");
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("theme");
			expect(data).toHaveProperty("locale");
			expect(data).toHaveProperty("defaultDetailLevel");
		});

		test("API-T1-07: PUT /api/settings updates settings and persists changes", async () => {
			const putRes = await dispatchApi("/api/settings", {
				method: "PUT",
				body: {
					locale: "ja",
					theme: "dark",
					batchExportDetailLevel: "chat_tools",
					batchExportOrganization: "custom",
					batchExportPathTemplate: "{harness}/{date}/{title}.md",
					batchExportIncludeTimestamps: false,
					batchExportIncludeTokenStats: false,
					batchExportAsZip: true,
				},
			});
			expect(putRes.status).toBe(200);
			const updated = await putRes.json();
			expect(updated.locale).toBe("ja");
			expect(updated.theme).toBe("dark");
			expect(updated.batchExportDetailLevel).toBe("chat_tools");
			expect(updated.batchExportOrganization).toBe("custom");
			expect(updated.batchExportPathTemplate).toBe(
				"{harness}/{date}/{title}.md",
			);
			expect(updated.batchExportIncludeTimestamps).toBe(false);
			expect(updated.batchExportIncludeTokenStats).toBe(false);
			expect(updated.batchExportAsZip).toBe(true);

			const getRes = await dispatchApi("/api/settings");
			const fetched = await getRes.json();
			expect(fetched.locale).toBe("ja");
			expect(fetched.theme).toBe("dark");
			expect(fetched.batchExportDetailLevel).toBe("chat_tools");
			expect(fetched.batchExportOrganization).toBe("custom");
			expect(fetched.batchExportPathTemplate).toBe(
				"{harness}/{date}/{title}.md",
			);
			expect(fetched.batchExportIncludeTimestamps).toBe(false);
			expect(fetched.batchExportIncludeTokenStats).toBe(false);
			expect(fetched.batchExportAsZip).toBe(true);
			expect(fetched.batchExportIncludeSubagents).toBe(false);
			expect(fetched.batchExportIncludeReasoning).toBe(false);
			expect(fetched.singleExportIncludeSubagents).toBe(false);
			expect(fetched.singleExportIncludeReasoning).toBe(false);
			expect(fetched.singleExportScopeSubagentsToRange).toBe(true);

			const subPutRes = await dispatchApi("/api/settings", {
				method: "PUT",
				body: {
					batchExportIncludeSubagents: true,
					batchExportIncludeReasoning: true,
					singleExportIncludeSubagents: true,
					singleExportIncludeReasoning: true,
					singleExportScopeSubagentsToRange: false,
				},
			});
			expect(subPutRes.status).toBe(200);
			const subUpdated = await subPutRes.json();
			expect(subUpdated.batchExportIncludeSubagents).toBe(true);
			expect(subUpdated.batchExportIncludeReasoning).toBe(true);
			expect(subUpdated.singleExportIncludeSubagents).toBe(true);
			expect(subUpdated.singleExportIncludeReasoning).toBe(true);
			expect(subUpdated.singleExportScopeSubagentsToRange).toBe(false);

			for (const invalidBody of [
				{ singleExportScopeSubagentsToRange: "false" },
				{ singleExportIncludeReasoning: "true" },
				{ batchExportIncludeReasoning: 1 },
			]) {
				const badRes = await dispatchApi("/api/settings", {
					method: "PUT",
					body: invalidBody,
				});
				expect(badRes.status).toBe(400);
				const badErr = (await badRes.json()) as { error: string };
				for (const forbidden of ["·", ";", "；", "|", "•"]) {
					expect(badErr.error).not.toContain(forbidden);
				}
			}
		});

		test("API-T1-07b: PUT /api/settings validates and persists autoUpdateMode", async () => {
			const defaultRes = await dispatchApi("/api/settings");
			const defaults = await defaultRes.json();
			expect(defaults.autoUpdateMode).toBe("auto");

			const putRes = await dispatchApi("/api/settings", {
				method: "PUT",
				body: { autoUpdateMode: "notify" },
			});
			expect(putRes.status).toBe(200);
			const updated = await putRes.json();
			expect(updated.autoUpdateMode).toBe("notify");

			const badRes = await dispatchApi("/api/settings", {
				method: "PUT",
				body: { autoUpdateMode: "invalid" },
			});
			expect(badRes.status).toBe(400);

			await dispatchApi("/api/settings", {
				method: "PUT",
				body: { autoUpdateMode: "auto" },
			});
		});

		test("API-T1-07d: PUT /api/settings validates and persists alwaysHideDockIcon", async () => {
			const defaultRes = await dispatchApi("/api/settings");
			const defaults = await defaultRes.json();
			expect(defaults.alwaysHideDockIcon).toBe(false);
			expect("hideDockIcon" in defaults).toBe(false);

			const putRes = await dispatchApi("/api/settings", {
				method: "PUT",
				body: { alwaysHideDockIcon: true },
			});
			expect(putRes.status).toBe(200);
			const updated = await putRes.json();
			expect(updated.alwaysHideDockIcon).toBe(true);

			const badRes = await dispatchApi("/api/settings", {
				method: "PUT",
				body: { alwaysHideDockIcon: "no" },
			});
			expect(badRes.status).toBe(400);

			const getRes = await dispatchApi("/api/settings");
			const persisted = await getRes.json();
			expect(persisted.alwaysHideDockIcon).toBe(true);

			await dispatchApi("/api/settings", {
				method: "PUT",
				body: { alwaysHideDockIcon: false },
			});
		});

		test("API-T1-07e: PUT /api/settings validates and persists launchAtLogin", async () => {
			const defaultRes = await dispatchApi("/api/settings");
			const defaults = await defaultRes.json();
			expect(defaults.launchAtLogin).toBe(false);

			const putRes = await dispatchApi("/api/settings", {
				method: "PUT",
				body: { launchAtLogin: true },
			});
			expect(putRes.status).toBe(200);
			const updated = await putRes.json();
			expect(updated.launchAtLogin).toBe(true);

			const badRes = await dispatchApi("/api/settings", {
				method: "PUT",
				body: { launchAtLogin: "yes" },
			});
			expect(badRes.status).toBe(400);

			const getRes = await dispatchApi("/api/settings");
			const persisted = await getRes.json();
			expect(persisted.launchAtLogin).toBe(true);

			await dispatchApi("/api/settings", {
				method: "PUT",
				body: { launchAtLogin: false },
			});
		});

		test("API-T1-07c: GET /api/update and update endpoints handle non-desktop fallback", async () => {
			const res = await dispatchApi("/api/update");
			expect(res.status).toBe(200);
			const state = await res.json();
			expect(state.supported).toBe(false);
			expect(state.stage).toBe("disabled");

			const checkRes = await dispatchApi("/api/update/check", {
				method: "POST",
			});
			expect(checkRes.status).toBe(200);

			const applyRes = await dispatchApi("/api/update/apply", {
				method: "POST",
			});
			expect(applyRes.status).toBe(400);
		});

		test("API-T1-08: GET /api/status returns indexing status payload", async () => {
			const res = await dispatchApi("/api/status");
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("ready");
			expect(data.ready).toBe(true);
			expect(data).toHaveProperty("indexing");
			expect(data).toHaveProperty("phase");
			expect(data).toHaveProperty("progress");
			expect(data.progress).toHaveProperty("completed");
			expect(data.progress).toHaveProperty("total");
		});

		test("API-T1-09: POST /api/refresh triggers refresh and responds 202 Accepted", async () => {
			const res = await dispatchApi("/api/refresh", { method: "POST" });
			expect(res.status).toBe(202);
			const data = await res.json();
			expect(data).toHaveProperty("started");
			expect(data.started).toBe(true);
			expect(data).toHaveProperty("status");
		});

		test("API-T1-10: GET /api/search returns multi-entity search results", async () => {
			const res = await dispatchApi("/api/search?q=REST");
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("query");
			expect(data.query).toBe("REST");
			expect(data).toHaveProperty("models");
			expect(data).toHaveProperty("harnesses");
			expect(data).toHaveProperty("projects");
			expect(data).toHaveProperty("sessions");
		});

		test("API-T1-11: GET /api/explore returns multi-dimensional series data", async () => {
			const res = await dispatchApi(
				"/api/explore?mode=time&metric=cost&bucket=day&dimension=model",
			);
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("mode");
			expect(data).toHaveProperty("metric");
			expect(data).toHaveProperty("series");
		});

		test("API-T1-12: GET /api/heatmap returns 53-week activity heatmap", async () => {
			const res = await dispatchApi("/api/heatmap?weeks=53");
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("from");
			expect(data).toHaveProperty("until");
			expect(data).toHaveProperty("days");
			expect(Array.isArray(data.days)).toBe(true);
			expect(data).toHaveProperty("totals");
			expect(data).toHaveProperty("maxTokens");
		});

		test("API-T1-13: GET /api/sessions/:harness/:sessionId returns detail transcript", async () => {
			const res = await dispatchApi(
				"/api/sessions/codex/codex-sess-1?level=chat",
			);
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("summary");
			expect(data).toHaveProperty("level");
			expect(data.level).toBe("chat");
			expect(data).toHaveProperty("items");
			expect(data).toHaveProperty("turns");
			expect(data).toHaveProperty("totalItems");
		});

		test("API-T1-14: POST /api/sessions/:harness/:sessionId/export writes markdown", async () => {
			const res = await dispatchApi("/api/sessions/codex/codex-sess-1/export", {
				method: "POST",
				body: {
					level: "chat",
					directory: exportTargetDir,
				},
			});
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("path");
			expect(data).toHaveProperty("filename");
			expect(data).toHaveProperty("bytes");
			expect(data.bytes).toBeGreaterThan(0);
			const defaultContent = readFileSync(data.path, "utf8");
			expect(defaultContent).not.toContain("generated by harness-token-usage");
			expect(defaultContent).not.toContain("Token Usage:");

			const withStatsRes = await dispatchApi(
				"/api/sessions/codex/codex-sess-1/export",
				{
					method: "POST",
					body: {
						level: "chat",
						includeTimestamps: false,
						includeTokenStats: true,
						directory: exportTargetDir,
					},
				},
			);
			expect(withStatsRes.status).toBe(200);
			const withStatsData = await withStatsRes.json();
			const withStatsContent = readFileSync(withStatsData.path, "utf8");
			expect(withStatsContent).toContain("Token Usage:");
		});

		test("API-T1-15: POST /api/sessions/export batch exports matching sessions and _index.md", async () => {
			const batchDir = path.join(suiteTmp, "batch-exports");
			const folderRes = await dispatchApi("/api/sessions/export", {
				method: "POST",
				body: {
					keys: ["codex:codex-sess-1"],
					level: "chat",
					includeTimestamps: true,
					includeTokenStats: true,
					directory: batchDir,
				},
			});
			expect(folderRes.status).toBe(200);
			const folderData = await folderRes.json();
			expect(folderData.filesWritten).toBe(1);
			expect(folderData.skippedCount).toBe(0);
			expect(existsSync(folderData.outputPath)).toBe(true);

			const res = await dispatchApi("/api/sessions/export", {
				method: "POST",
				body: {
					keys: ["codex:codex-sess-1"],
					level: "chat",
					includeTimestamps: true,
					includeTokenStats: true,
					directory: batchDir,
					asZip: true,
				},
			});
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data.directory).toBe(batchDir);
			expect(data.filesWritten).toBe(1);
			expect(data.skippedCount).toBe(0);
			expect(data.filename.endsWith(".zip")).toBe(true);
			expect(existsSync(data.zipPath)).toBe(true);
			const zipBytes = readFileSync(data.zipPath);
			expect(zipBytes[0]).toBe(0x50); // 'P'
			expect(zipBytes[1]).toBe(0x4b); // 'K'
		});

		test("API-T1-16: Single-session export handles 0 vs nested subagents across disk and browser ZIP downloads", async () => {
			const readZip = (bytes: Uint8Array): Map<string, string> => {
				const buf = Buffer.from(bytes);
				const out = new Map<string, string>();
				let offset = 0;
				while (
					offset + 30 <= buf.length &&
					buf.readUInt32LE(offset) === 0x04034b50
				) {
					const method = buf.readUInt16LE(offset + 8);
					const compressedSize = buf.readUInt32LE(offset + 18);
					const nameLen = buf.readUInt16LE(offset + 26);
					const extraLen = buf.readUInt16LE(offset + 28);
					const nameStart = offset + 30;
					const dataStart = nameStart + nameLen + extraLen;
					const name = buf
						.subarray(nameStart, nameStart + nameLen)
						.toString("utf8");
					const payload = buf.subarray(dataStart, dataStart + compressedSize);
					out.set(
						name,
						method === 8
							? inflateRawSync(payload).toString("utf8")
							: payload.toString("utf8"),
					);
					offset = dataStart + compressedSize;
				}
				return out;
			};

			// 0 subagents: includeSubagents=true still downloads plain .md
			const zeroDownloadRes = await dispatchApi(
				"/api/sessions/codex/codex-sess-1/export",
				{
					method: "POST",
					body: {
						level: "chat",
						includeSubagents: true,
						download: true,
					},
				},
			);
			expect(zeroDownloadRes.status).toBe(200);
			expect(zeroDownloadRes.headers.get("Content-Type")).toContain(
				"text/markdown",
			);
			expect(zeroDownloadRes.headers.get("Content-Disposition")).toContain(
				'.md"',
			);

			// Default includeSubagents (false) on parent exports only parent
			const defaultDiskDir = path.join(suiteTmp, "single-default-disk");
			const defaultDiskRes = await dispatchApi(
				"/api/sessions/codex/codex-parent-sub/export",
				{
					method: "POST",
					body: {
						level: "chat",
						directory: defaultDiskDir,
					},
				},
			);
			expect(defaultDiskRes.status).toBe(200);
			const defaultDisk = await defaultDiskRes.json();
			expect(defaultDisk.filesWritten).toBe(1);
			expect(defaultDisk.subagentCount).toBe(0);
			expect(existsSync(path.join(defaultDiskDir, "subagents"))).toBe(false);

			// includeSubagents=true on disk exports parent + nested subagents inside <parent-slug>/, excluding review
			const subDiskDir = path.join(suiteTmp, "single-subagents-disk");
			const subDiskRes = await dispatchApi(
				"/api/sessions/codex/codex-parent-sub/export",
				{
					method: "POST",
					body: {
						level: "chat",
						includeTimestamps: false,
						includeTokenStats: true,
						includeSubagents: true,
						directory: subDiskDir,
					},
				},
			);
			expect(subDiskRes.status).toBe(200);
			const subDisk = await subDiskRes.json();
			expect(subDisk.filesWritten).toBe(3);
			expect(subDisk.subagentCount).toBe(2);
			expect(existsSync(path.join(subDiskDir, "subagents"))).toBe(false);
			const bundleDir = path.dirname(subDisk.path);
			expect(path.dirname(bundleDir)).toBe(subDiskDir);
			expect(path.basename(bundleDir)).toBe(path.basename(subDisk.path, ".md"));
			const parentContent = readFileSync(subDisk.path, "utf8");
			expect(parentContent).toContain("Parent orchestrator reply.");
			expect(parentContent).not.toContain("Child subagent reply.");
			expect(parentContent).not.toContain("Grandchild subagent reply.");

			const subDir = path.join(bundleDir, "subagents");
			expect(existsSync(subDir)).toBe(true);
			const subFiles = readdirSync(subDir);
			expect(subFiles.length).toBe(2);
			const combinedSubText = subFiles
				.map((file) => readFileSync(path.join(subDir, file), "utf8"))
				.join("\n---\n");
			expect(combinedSubText).toContain("Child subagent reply.");
			expect(combinedSubText).toContain("Grandchild subagent reply.");
			expect(combinedSubText).toContain("410 input, 95 output");
			expect(combinedSubText).toContain("120 input, 45 output");
			expect(combinedSubText).not.toContain("Guardian review reply.");

			// Exporting again to the same directory deduplicates the bundle folder cleanly
			const subDiskRes2 = await dispatchApi(
				"/api/sessions/codex/codex-parent-sub/export",
				{
					method: "POST",
					body: {
						level: "chat",
						includeSubagents: true,
						directory: subDiskDir,
					},
				},
			);
			expect(subDiskRes2.status).toBe(200);
			const subDisk2 = await subDiskRes2.json();
			expect(path.dirname(subDisk2.path)).toBe(`${bundleDir}-2`);
			expect(existsSync(path.join(`${bundleDir}-2`, "subagents"))).toBe(true);

			// includeSubagents=true + download=true returns ZIP containing parent .md and subagents/*.md
			const zipDownloadRes = await dispatchApi(
				"/api/sessions/codex/codex-parent-sub/export",
				{
					method: "POST",
					body: {
						level: "chat",
						includeTimestamps: false,
						includeTokenStats: true,
						includeSubagents: true,
						download: true,
					},
				},
			);
			expect(zipDownloadRes.status).toBe(200);
			expect(zipDownloadRes.headers.get("Content-Type")).toContain(
				"application/zip",
			);
			expect(zipDownloadRes.headers.get("Content-Disposition")).toContain(
				'.zip"',
			);
			const zipEntries = readZip(
				new Uint8Array(await zipDownloadRes.arrayBuffer()),
			);
			expect(zipEntries.size).toBe(3);
			const entryNames = [...zipEntries.keys()];
			expect(entryNames.filter((n) => n.startsWith("subagents/")).length).toBe(
				2,
			);
			expect(entryNames.filter((n) => !n.includes("/")).length).toBe(1);
			expect([...zipEntries.values()].join("\n")).not.toContain(
				"Guardian review",
			);
		});

		test("API-T1-17: Batch export expands, deduplicates, and groups subagents under parent directory", async () => {
			const batchSubDir = path.join(suiteTmp, "batch-subagents-grouped");
			const res = await dispatchApi("/api/sessions/export", {
				method: "POST",
				body: {
					keys: ["codex:codex-child-sub", "codex:codex-parent-sub"],
					level: "chat",
					includeTimestamps: false,
					includeTokenStats: true,
					includeSubagents: true,
					organization: "harness",
					directory: batchSubDir,
				},
			});
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data.filesWritten).toBe(3);
			expect(data.skippedCount).toBe(0);

			const harnessFiles = readdirSync(path.join(data.outputPath, "codex"));
			expect(harnessFiles.filter((f) => f.endsWith(".md")).length).toBe(1);
			const groupedSubDir = path.join(data.outputPath, "codex", "subagents");
			expect(existsSync(groupedSubDir)).toBe(true);
			const subFiles = readdirSync(groupedSubDir);
			expect(subFiles.length).toBe(2);
			const subContents = subFiles
				.map((f) => readFileSync(path.join(groupedSubDir, f), "utf8"))
				.join("\n");
			expect(subContents).toContain("Child subagent reply.");
			expect(subContents).toContain("Grandchild subagent reply.");
			expect(subContents).not.toContain("Guardian review");
		});

		test("API-T1-18: Single-session turn-range export filters turns, tokens, filenames, and scopes subagents by timestamp overlap", async () => {
			const turnDir = path.join(suiteTmp, "single-turn-range-disk");
			const res = await dispatchApi(
				"/api/sessions/codex/codex-turn-parent/export",
				{
					method: "POST",
					body: {
						level: "chat",
						includeTimestamps: false,
						includeTokenStats: true,
						includeSubagents: true,
						turnStart: 1,
						turnEnd: 2,
						directory: turnDir,
					},
				},
			);
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data.filename).toContain("-turns-1-2.md");
			expect(data.filesWritten).toBe(2);
			expect(data.subagentCount).toBe(1);

			const content = readFileSync(data.path, "utf8");
			expect(content).toContain("Turns: 1-2 / 3");
			expect(content).toContain(
				"Token Usage: 300 input, 60 output, 2 requests",
			);
			expect(content).toContain("Turn one answer.");
			expect(content).toContain("Turn two answer.");
			expect(content).not.toContain("Turn three answer.");

			const subDir = path.join(path.dirname(data.path), "subagents");
			const subFiles = readdirSync(subDir);
			expect(subFiles.length).toBe(1);
			const subContent = readFileSync(
				path.join(subDir, subFiles[0] as string),
				"utf8",
			);
			expect(subContent).toContain("Early subagent result.");
			expect(subContent).not.toContain("Late subagent result.");

			// Download with single turn range and no overlapping subagents returns .md with -turns-2-2
			const downloadRes = await dispatchApi(
				"/api/sessions/codex/codex-turn-parent/export",
				{
					method: "POST",
					body: {
						level: "chat",
						includeSubagents: true,
						turnStart: 2,
						turnEnd: 2,
						download: true,
					},
				},
			);
			expect(downloadRes.status).toBe(200);
			expect(downloadRes.headers.get("Content-Type")).toContain(
				"text/markdown",
			);
			expect(downloadRes.headers.get("Content-Disposition")).toContain(
				"-turns-2-2.md",
			);
			const downloadedMd = await downloadRes.text();
			expect(downloadedMd).toContain("Turns: 2-2 / 3");
			expect(downloadedMd).toContain("Turn two answer.");
			expect(downloadedMd).not.toContain("Turn one answer.");
			expect(downloadedMd).not.toContain("Turn three answer.");

			// Explicit scopeSubagentsToRange=true mirrors default turn-scoping behavior
			const scopedDiskDir = path.join(
				suiteTmp,
				"single-turn-range-scoped-true",
			);
			const scopedRes = await dispatchApi(
				"/api/sessions/codex/codex-turn-parent/export",
				{
					method: "POST",
					body: {
						level: "chat",
						includeTimestamps: false,
						includeSubagents: true,
						scopeSubagentsToRange: true,
						turnStart: 1,
						turnEnd: 2,
						directory: scopedDiskDir,
					},
				},
			);
			expect(scopedRes.status).toBe(200);
			const scopedData = await scopedRes.json();
			expect(scopedData.filesWritten).toBe(2);
			expect(scopedData.subagentCount).toBe(1);

			// scopeSubagentsToRange=false keeps all descendant subagents while parent stays sliced to turns 1-2
			const unscopedDiskDir = path.join(suiteTmp, "single-turn-range-unscoped");
			const unscopedRes = await dispatchApi(
				"/api/sessions/codex/codex-turn-parent/export",
				{
					method: "POST",
					body: {
						level: "chat",
						includeTimestamps: false,
						includeSubagents: true,
						scopeSubagentsToRange: false,
						turnStart: 1,
						turnEnd: 2,
						directory: unscopedDiskDir,
					},
				},
			);
			expect(unscopedRes.status).toBe(200);
			const unscopedData = await unscopedRes.json();
			expect(unscopedData.filename).toContain("-turns-1-2.md");
			expect(unscopedData.filesWritten).toBe(3);
			expect(unscopedData.subagentCount).toBe(2);

			const unscopedParentContent = readFileSync(unscopedData.path, "utf8");
			expect(unscopedParentContent).toContain("Turns: 1-2 / 3");
			expect(unscopedParentContent).toContain("Turn one answer.");
			expect(unscopedParentContent).toContain("Turn two answer.");
			expect(unscopedParentContent).not.toContain("Turn three answer.");

			const unscopedSubDir = path.join(
				path.dirname(unscopedData.path),
				"subagents",
			);
			const unscopedSubFiles = readdirSync(unscopedSubDir);
			expect(unscopedSubFiles.length).toBe(2);
			const allUnscopedSubText = unscopedSubFiles
				.map((f) => readFileSync(path.join(unscopedSubDir, f), "utf8"))
				.join("\n");
			expect(allUnscopedSubText).toContain("Early subagent result.");
			expect(allUnscopedSubText).toContain("Late subagent result.");

			// Download with single turn range + scopeSubagentsToRange=false bundles subagents as ZIP
			const unscopedDownloadRes = await dispatchApi(
				"/api/sessions/codex/codex-turn-parent/export",
				{
					method: "POST",
					body: {
						level: "chat",
						includeSubagents: true,
						scopeSubagentsToRange: false,
						turnStart: 2,
						turnEnd: 2,
						download: true,
					},
				},
			);
			expect(unscopedDownloadRes.status).toBe(200);
			expect(unscopedDownloadRes.headers.get("Content-Type")).toContain(
				"application/zip",
			);
			expect(unscopedDownloadRes.headers.get("Content-Disposition")).toContain(
				"-turns-2-2.zip",
			);
		});

		test("API-T1-19: Single and batch exports apply standalone includeReasoning across parent, subagents, and worker", async () => {
			// Single export default at chat omits reasoning
			const singleChatDefault = await dispatchApi(
				"/api/sessions/codex/codex-reason-parent/export",
				{
					method: "POST",
					body: { level: "chat", download: true },
				},
			);
			expect(singleChatDefault.status).toBe(200);
			expect(await singleChatDefault.text()).not.toContain("[REASONING]");

			// Single export with includeReasoning=true includes reasoning in parent AND child subagent at chat level
			const singleDir = path.join(suiteTmp, "reason-single-chat-on");
			const singleOnRes = await dispatchApi(
				"/api/sessions/codex/codex-reason-parent/export",
				{
					method: "POST",
					body: {
						level: "chat",
						includeReasoning: true,
						includeSubagents: true,
						directory: singleDir,
					},
				},
			);
			expect(singleOnRes.status).toBe(200);
			const singleOnData = (await singleOnRes.json()) as {
				path: string;
				subagentCount: number;
			};
			expect(singleOnData.subagentCount).toBe(1);
			const parentOnMd = readFileSync(singleOnData.path, "utf8");
			expect(parentOnMd).toContain("Parent internal thought");
			const subDir = path.join(path.dirname(singleOnData.path), "subagents");
			const subFiles = readdirSync(subDir).filter((f) => f.endsWith(".md"));
			expect(subFiles.length).toBe(1);
			const childOnMd = readFileSync(
				path.join(subDir, subFiles[0] as string),
				"utf8",
			);
			expect(childOnMd).toContain("Child internal thought");

			// Single export with includeReasoning=false removes reasoning at agent level for parent AND child
			const singleOffDir = path.join(suiteTmp, "reason-single-agent-off");
			const singleOffRes = await dispatchApi(
				"/api/sessions/codex/codex-reason-parent/export",
				{
					method: "POST",
					body: {
						level: "agent",
						includeReasoning: false,
						includeSubagents: true,
						directory: singleOffDir,
					},
				},
			);
			expect(singleOffRes.status).toBe(200);
			const singleOffData = (await singleOffRes.json()) as {
				path: string;
				subagentCount: number;
			};
			expect(singleOffData.subagentCount).toBe(1);
			expect(readFileSync(singleOffData.path, "utf8")).not.toContain(
				"[REASONING]",
			);
			const subOffDir = path.join(
				path.dirname(singleOffData.path),
				"subagents",
			);
			const subOffFiles = readdirSync(subOffDir).filter((f) =>
				f.endsWith(".md"),
			);
			expect(
				readFileSync(path.join(subOffDir, subOffFiles[0] as string), "utf8"),
			).not.toContain("[REASONING]");

			// Batch export (isolated worker path): chat + includeReasoning=true includes reasoning
			const batchOnDir = path.join(suiteTmp, "reason-batch-chat-on");
			const batchOnRes = await dispatchApi("/api/sessions/export", {
				method: "POST",
				body: {
					keys: ["codex:codex-reason-parent"],
					level: "chat",
					includeReasoning: true,
					directory: batchOnDir,
				},
			});
			expect(batchOnRes.status).toBe(200);
			const batchOnData = (await batchOnRes.json()) as {
				directory: string;
				filesWritten: number;
			};
			expect(batchOnData.filesWritten).toBe(1);
			const batchOnFile = readdirSync(batchOnData.directory).find((f) =>
				f.endsWith(".md"),
			);
			expect(
				readFileSync(
					path.join(batchOnData.directory, batchOnFile as string),
					"utf8",
				),
			).toContain("Parent internal thought");

			// Batch export (isolated worker path): agent + includeReasoning=false omits reasoning
			const batchOffDir = path.join(suiteTmp, "reason-batch-agent-off");
			const batchOffRes = await dispatchApi("/api/sessions/export", {
				method: "POST",
				body: {
					keys: ["codex:codex-reason-parent"],
					level: "agent",
					includeReasoning: false,
					directory: batchOffDir,
				},
			});
			expect(batchOffRes.status).toBe(200);
			const batchOffData = (await batchOffRes.json()) as {
				directory: string;
				filesWritten: number;
			};
			expect(batchOffData.filesWritten).toBe(1);
			const batchOffFile = readdirSync(batchOffData.directory).find((f) =>
				f.endsWith(".md"),
			);
			expect(
				readFileSync(
					path.join(batchOffData.directory, batchOffFile as string),
					"utf8",
				),
			).not.toContain("[REASONING]");
		});
	});

	// =========================================================================
	// Tier 2: Boundary, Corruption & Error Handling (6 tests)
	// =========================================================================
	describe("Tier 2: Boundary & Error Handling", () => {
		test("API-T2-00b: POST /api/sessions/:harness/:sessionId/export validates turnStart and turnEnd", async () => {
			const invalidPayloads: Record<string, unknown>[] = [
				{ turnStart: 0 },
				{ turnEnd: -1 },
				{ turnStart: 1.5 },
				{ turnStart: "2" },
				{ turnStart: null },
				{ turnStart: 3, turnEnd: 2 },
				{ scopeSubagentsToRange: "false" },
				{ scopeSubagentsToRange: 1 },
				{ scopeSubagentsToRange: null },
				{ includeReasoning: "true" },
				{ includeReasoning: 1 },
				{ includeReasoning: null },
			];
			for (const body of invalidPayloads) {
				const res = await dispatchApi(
					"/api/sessions/codex/codex-sess-1/export",
					{
						method: "POST",
						body: { level: "chat", ...body },
					},
				);
				expect(res.status).toBe(400);
				const data = (await res.json()) as { error: string };
				expect(typeof data.error).toBe("string");
				for (const forbidden of ["·", ";", "；", "|", "•"]) {
					expect(data.error).not.toContain(forbidden);
				}
			}
		});
		test("API-T2-00: POST /api/sessions/export with empty keys or invalid includeReasoning returns 400", async () => {
			const res = await dispatchApi("/api/sessions/export", {
				method: "POST",
				body: { keys: [], level: "chat" },
			});
			expect(res.status).toBe(400);
			const data = await res.json();
			expect(data.error).toContain("At least one session key is required");

			for (const invalidReasoning of ["true", 1, null]) {
				const badRes = await dispatchApi("/api/sessions/export", {
					method: "POST",
					body: {
						keys: ["codex:codex-sess-1"],
						level: "chat",
						includeReasoning: invalidReasoning,
					},
				});
				expect(badRes.status).toBe(400);
				const badData = (await badRes.json()) as { error: string };
				for (const forbidden of ["·", ";", "；", "|", "•"]) {
					expect(badData.error).not.toContain(forbidden);
				}
			}
		});
		test("API-T2-01: Non-existent route returns 404 with error payload", async () => {
			const res = await dispatchApi("/api/unknown_resource");
			expect(res.status).toBe(404);
			const data = await res.json();
			expect(data).toEqual({ error: "Not found" });
		});

		test("API-T2-02: Inverted date range (from >= until) returns 400", async () => {
			const res = await dispatchApi("/api/overview?from=2000000&until=1000000");
			expect(res.status).toBe(400);
			const data = await res.json();
			expect(data.error).toContain("from must be earlier than until");
		});

		test("API-T2-03: Unknown harness query param returns 400", async () => {
			const res = await dispatchApi(
				"/api/overview?harness=invalid_harness_xyz",
			);
			expect(res.status).toBe(400);
			const data = await res.json();
			expect(data.error).toContain("Unknown harness: invalid_harness_xyz");
		});

		test("API-T2-04: Invalid detail level returns 400", async () => {
			const res = await dispatchApi(
				"/api/sessions/codex/codex-sess-1?level=bogus_level",
			);
			expect(res.status).toBe(400);
			const data = await res.json();
			expect(data.error).toContain("Unknown detail level: bogus_level");
		});

		test("API-T2-05: Non-numeric parameter returns 400", async () => {
			const res = await dispatchApi("/api/overview?from=not_a_number");
			expect(res.status).toBe(400);
			const data = await res.json();
			expect(data.error).toContain("from must be a number");
		});

		test("API-T2-06: URL-encoded session ID is safely decoded without 500", async () => {
			const encodedId = encodeURIComponent("/workspace/sub/sess-1");
			const res = await dispatchApi(`/api/sessions/codex/${encodedId}`);
			// Session does not exist in transcript sources; decodes safely and returns 404 rather than 500
			expect(res.status).toBe(404);
			const data = await res.json();
			expect(data.error).toBe("Session not found");
		});

		test("API-FILE-01: GET /api/files/preview reads absolute, relative+cwd, #L10-L20, binary, large, missing, and invalid paths", async () => {
			const previewDir = path.join(suiteTmp, "preview-files");
			mkdirSync(path.join(previewDir, "src"), { recursive: true });
			const absFile = path.join(previewDir, "src", "hello world.ts");
			writeFileSync(
				absFile,
				"export const a = 1;\nexport const b = 2;\nexport const c = 3;\n",
				"utf8",
			);

			// 1. Valid absolute file
			const absRes = await dispatchApi(
				`/api/files/preview?path=${encodeURIComponent(absFile)}`,
			);
			expect(absRes.status).toBe(200);
			const absData = await absRes.json();
			expect(absData.resolvedPath).toBe(absFile);
			expect(absData.content).toContain("export const b = 2;");
			expect(absData.lineCount).toBe(3);
			expect(absData.truncated).toBe(false);
			expect(absData.binary).toBe(false);

			// 2. Relative path + cwd
			const relRes = await dispatchApi(
				`/api/files/preview?path=${encodeURIComponent("src/hello world.ts")}&cwd=${encodeURIComponent(previewDir)}`,
			);
			expect(relRes.status).toBe(200);
			const relData = await relRes.json();
			expect(relData.resolvedPath).toBe(absFile);
			expect(relData.lineCount).toBe(3);

			// 3. file:// URI + URI encoding + #L10-L20 fragment stripping
			const fileUri = `file://${encodeURI(absFile)}#L10-L20`;
			const uriRes = await dispatchApi(
				`/api/files/preview?path=${encodeURIComponent(fileUri)}`,
			);
			expect(uriRes.status).toBe(200);
			const uriData = await uriRes.json();
			expect(uriData.resolvedPath).toBe(absFile);
			expect(uriData.content).toContain("export const a = 1;");

			// 4. Binary file detection
			const binFile = path.join(previewDir, "sample.bin");
			writeFileSync(binFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
			const binRes = await dispatchApi(
				`/api/files/preview?path=${encodeURIComponent(binFile)}`,
			);
			expect(binRes.status).toBe(200);
			const binData = await binRes.json();
			expect(binData.binary).toBe(true);
			expect(binData.content).toBe("");
			expect(binData.sizeBytes).toBe(6);

			// 5. Truncated large file (> 256 KB)
			const largeFile = path.join(previewDir, "large.txt");
			writeFileSync(largeFile, "x".repeat(300_000), "utf8");
			const largeRes = await dispatchApi(
				`/api/files/preview?path=${encodeURIComponent(largeFile)}`,
			);
			expect(largeRes.status).toBe(200);
			const largeData = await largeRes.json();
			expect(largeData.truncated).toBe(true);
			expect(largeData.sizeBytes).toBe(300_000);
			expect(largeData.content.length).toBe(262_144);

			// 6. Missing file returns 404
			const missingRes = await dispatchApi(
				`/api/files/preview?path=${encodeURIComponent(path.join(previewDir, "nope.ts"))}`,
			);
			expect(missingRes.status).toBe(404);

			// 7. Directory returns 400
			const dirRes = await dispatchApi(
				`/api/files/preview?path=${encodeURIComponent(previewDir)}`,
			);
			expect(dirRes.status).toBe(400);

			// 8. NUL byte / invalid / relative without cwd returns 400
			const nulRes = await dispatchApi(
				`/api/files/preview?path=${encodeURIComponent("/tmp/bad\0path.ts")}`,
			);
			expect(nulRes.status).toBe(400);

			const relNoCwdRes = await dispatchApi(
				`/api/files/preview?path=${encodeURIComponent("src/foo.ts")}`,
			);
			expect(relNoCwdRes.status).toBe(400);

			const remoteHostFileUriRes = await dispatchApi(
				`/api/files/preview?path=${encodeURIComponent("file://remote-host/share/file.ts")}&cwd=${encodeURIComponent(previewDir)}`,
			);
			expect(remoteHostFileUriRes.status).toBe(400);
		});
	});

	// =========================================================================
	// Real Ephemeral HTTP Server Socket Verification
	// =========================================================================
	describe("Real Socket HTTP Requests via startServer", () => {
		test("HTTP GET /api/overview over live TCP socket", async () => {
			const res = await fetch(`${baseUrl}/api/overview`);
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data).toHaveProperty("totals");
		});

		test("HTTP GET /api/status over live TCP socket", async () => {
			const res = await fetch(`${baseUrl}/api/status`);
			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data.ready).toBe(true);
		});

		test("DataStore recovers unchanged harnesses missing from partial session_catalog", async () => {
			const partialDbPath = path.join(suiteTmp, "partial-catalog.db");
			const sourceDb = new Database(dbPath, { readonly: true });
			try {
				sourceDb.exec(`VACUUM INTO '${partialDbPath.replace(/'/g, "''")}'`);
			} finally {
				sourceDb.close();
			}
			const rawDb = new Database(partialDbPath);
			try {
				rawDb.exec("DELETE FROM session_catalog WHERE harness = 'codex'");
				rawDb.exec(`
					INSERT OR REPLACE INTO usage_records (
						harness, session_id, message_id, turn_id, is_subagent, cwd, model,
						timestamp, input_tokens, output_tokens, cache_read_tokens,
						cache_write_tokens, reasoning_tokens, cost_usd, cost_estimated
					) VALUES (
						'dsh', 'dsh-existing', 'm-dsh-1', NULL, 0, '/workspace/sample-project',
						'claude-3-5-sonnet', 1773568800000, 100, 50, 0, 0, 0, 0.01, 0
					);
					INSERT OR REPLACE INTO session_catalog (
						harness, session_id, title, cwd, started_at, is_subagent,
						is_review, has_transcript, source_kind, source_path
					) VALUES (
						'dsh', 'dsh-existing', 'Existing DSH Session', '/workspace/sample-project',
						1773568800000, 0, 0, 0, NULL, NULL
					);
				`);
			} finally {
				rawDb.close();
			}

			const partialStore = new DataStore();
			try {
				partialStore.configure({
					dbPath: partialDbPath,
					skipAutoPricingRefresh: true,
				});
				await partialStore.start();

				const summaries = partialStore.sessionSummaries({
					from: null,
					until: null,
				});
				const harnesses = new Set(summaries.map((item) => item.harness));
				expect(harnesses.has("codex")).toBe(true);
				expect(partialStore.catalogEntries().has("codex:codex-sess-1")).toBe(
					true,
				);

				const persistedDb = new Database(partialDbPath, { readonly: true });
				try {
					const codexRows = persistedDb
						.query(
							"SELECT COUNT(*) as cnt FROM session_catalog WHERE harness = 'codex'",
						)
						.get() as { cnt: number };
					expect(codexRows.cnt).toBeGreaterThan(0);
				} finally {
					persistedDb.close();
				}
			} finally {
				partialStore.close();
			}
		});

		test("Batch export aborts immediately when signal cancels isolated worker", async () => {
			const controller = new AbortController();
			const promise = renderBatchSessionEntries({
				keys: ["codex:codex-sess-1"],
				detail: "chat",
				signal: controller.signal,
			});
			controller.abort();
			await expect(promise).rejects.toThrow();
		});

		test("Pricing API: GET/PUT settings, live custom rule repricing, lossless delete, and invalid URL rejection", async () => {
			// 1. Inspect initial pricing payload
			const initialRes = await dispatchApi("/api/pricing");
			expect(initialRes.status).toBe(200);
			const initialPricing = await initialRes.json();
			expect(initialPricing).toHaveProperty("status");
			expect(initialPricing).toHaveProperty("settings");
			expect(initialPricing.settings.endpoint).toBe(
				"https://models.dev/api.json",
			);

			// 2. Reject invalid URL
			const invalidRes = await dispatchApi("/api/pricing/settings", {
				method: "PUT",
				body: { endpoint: "ftp://invalid.example/prices.json" },
			});
			expect(invalidRes.status).toBe(400);

			// 3. Valid settings update (offline mode)
			const settingsRes = await dispatchApi("/api/pricing/settings", {
				method: "PUT",
				body: { autoFetch: false, cacheTtlHours: 12 },
			});
			expect(settingsRes.status).toBe(200);
			const updatedSettings = await settingsRes.json();
			expect(updatedSettings.settings.autoFetch).toBe(false);
			expect(updatedSettings.settings.cacheTtlHours).toBe(12);

			// 4. Inspect model report before custom rule
			const modelsBeforeRes = await dispatchApi("/api/models");
			expect(modelsBeforeRes.status).toBe(200);
			const modelsBefore = await modelsBeforeRes.json();
			expect(modelsBefore.rows.length).toBeGreaterThan(0);
			const targetModel = modelsBefore.rows[0].model as string;
			expect(modelsBefore.rows[0]).toHaveProperty("pricing");
			const originalCost = modelsBefore.rows[0].totals.costUsd as number;

			// 5. Upsert custom rule with overrideRecorded: true
			const ruleRes = await dispatchApi("/api/pricing/rules", {
				method: "PUT",
				body: {
					rule: {
						model: targetModel,
						mode: "rates",
						rates: {
							input: 1000,
							output: 2000,
							cacheRead: 500,
							cacheWrite: 1000,
							reasoning: 2000,
						},
						overrideRecorded: true,
					},
				},
			});
			expect(ruleRes.status).toBe(200);
			const rulePayload = await ruleRes.json();
			expect(rulePayload.status.summary.customModels).toBeGreaterThanOrEqual(1);

			// 6. Verify /api/models reflects custom rates immediately
			const modelsAfterRes = await dispatchApi("/api/models");
			const modelsAfter = await modelsAfterRes.json();
			const updatedRow = modelsAfter.rows.find(
				(r: { model: string }) => r.model === targetModel,
			);
			expect(updatedRow).toBeDefined();
			expect(updatedRow.pricing.source).toBe("custom");
			expect(updatedRow.totals.costUsd).not.toBe(originalCost);
			expect(updatedRow.totals.costUsd).toBeGreaterThan(0);

			// 7. Delete custom rule and confirm original cost is losslessly restored
			const delRes = await dispatchApi(
				`/api/pricing/rules/${encodeURIComponent(targetModel)}`,
				{ method: "DELETE" },
			);
			expect(delRes.status).toBe(200);
			const modelsRestoredRes = await dispatchApi("/api/models");
			const modelsRestored = await modelsRestoredRes.json();
			const restoredRow = modelsRestored.rows.find(
				(r: { model: string }) => r.model === targetModel,
			);
			expect(restoredRow.totals.costUsd).toBeCloseTo(originalCost, 6);

			// 8. Catalog search endpoint works cleanly
			const catalogRes = await dispatchApi("/api/pricing/catalog?q=&limit=10");
			expect(catalogRes.status).toBe(200);
			const catalogBody = await catalogRes.json();
			expect(Array.isArray(catalogBody.items)).toBe(true);
		});

		test("Settings API accepts sessionContentWidth and exploreBucket: auto, and Explore API auto-selects bucket by range", async () => {
			// Default settings contract check via fresh DataStore defaults or PUT round-trip
			const validPut = await dispatchApi("/api/settings", {
				method: "PUT",
				body: {
					sessionContentWidth: "wide",
					exploreBucket: "auto",
				},
			});
			expect(validPut.status).toBe(200);
			const updated = await validPut.json();
			expect(updated.sessionContentWidth).toBe("wide");
			expect(updated.exploreBucket).toBe("auto");

			const invalidWidth = await dispatchApi("/api/settings", {
				method: "PUT",
				body: { sessionContentWidth: "ultra-wide" },
			});
			expect(invalidWidth.status).toBe(400);

			const baseTs = Date.UTC(2026, 2, 15, 0, 0, 0);
			// <= 48h range -> hour (both omitted bucket and bucket=auto)
			const hourEnd = baseTs + 12 * 3600 * 1000;
			const omittedHourRes = await dispatchApi(
				`/api/explore?mode=time&metric=cost&from=${baseTs}&until=${hourEnd}`,
			);
			expect(omittedHourRes.status).toBe(200);
			expect((await omittedHourRes.json()).bucket).toBe("hour");

			const autoHourRes = await dispatchApi(
				`/api/explore?mode=time&metric=cost&bucket=auto&from=${baseTs}&until=${hourEnd}`,
			);
			expect(autoHourRes.status).toBe(200);
			expect((await autoHourRes.json()).bucket).toBe("hour");

			// 14d range (< 89d) -> day
			const dayEnd = baseTs + 14 * 86_400_000;
			const autoDayRes = await dispatchApi(
				`/api/explore?mode=time&metric=cost&bucket=auto&from=${baseTs}&until=${dayEnd}`,
			);
			expect(autoDayRes.status).toBe(200);
			expect((await autoDayRes.json()).bucket).toBe("day");

			// 180d range (>= 89d) -> month
			const monthEnd = baseTs + 180 * 86_400_000;
			const omittedMonthRes = await dispatchApi(
				`/api/explore?mode=time&metric=cost&from=${baseTs}&until=${monthEnd}`,
			);
			expect(omittedMonthRes.status).toBe(200);
			expect((await omittedMonthRes.json()).bucket).toBe("month");
		});

		test("Cache-first cold hydrate and isolated index-worker sync cleanly", async () => {
			const workerDbPath = path.join(suiteTmp, "worker-hydrate.db");
			copyFileSync(dbPath, workerDbPath);

			const coldStore = new DataStore();
			try {
				coldStore.configure({ dbPath: workerDbPath, useIndexWorker: true });
				await coldStore.start();

				expect(coldStore.isReady).toBe(true);
				expect(coldStore.allRecords().length).toBeGreaterThan(0);
				expect(
					coldStore.sessionSummaries({ from: null, until: null }).length,
				).toBeGreaterThan(0);
			} finally {
				coldStore.close();
			}
		});
	});
});
