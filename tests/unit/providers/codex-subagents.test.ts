import { describe, expect, test } from "bun:test";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { CodexProvider } from "../../../src/providers/codex";
import { writeJsonlFile } from "../../fixtures/helpers/jsonl-generator";
import { withSandboxEnvironment } from "../../fixtures/helpers/mock-env";

async function withCodexSandbox(
	run: (
		codexDir: string,
		provider: CodexProvider,
		paths: DefaultPlatformPathService,
	) => Promise<void>,
): Promise<void> {
	await withSandboxEnvironment("darwin", async (sandbox) => {
		const codexDir = path.join(sandbox.homeDir, ".codex");
		const prev = process.env.CODEX_HOME;
		process.env.CODEX_HOME = codexDir;
		const paths = new DefaultPlatformPathService(
			new MockOsEnvProvider({
				platform: "darwin",
				home: sandbox.homeDir,
				env: { CODEX_HOME: codexDir },
			}),
		);
		try {
			await run(codexDir, new CodexProvider(), paths);
		} finally {
			if (prev === undefined) delete process.env.CODEX_HOME;
			else process.env.CODEX_HOME = prev;
		}
	});
}

describe("Codex subagent parsing", () => {
	test("parses thread_spawn subagents with role, nickname, parentSessionId, and replayed parent meta", async () => {
		await withCodexSandbox(async (codexDir, provider, paths) => {
			const parentId = "019f790c-be16-7822-a82f-4a595b0cfe5c";
			const subId = "019f7924-118f-7911-b2ba-983804f056dc";
			const sessionsDir = path.join(codexDir, "sessions", "2026", "11", "27");

			const parentFile = path.join(
				sessionsDir,
				`rollout-2026-11-27T10-00-00-${parentId}.jsonl`,
			);
			writeJsonlFile(parentFile, [
				{
					timestamp: "2026-11-27T10:00:00.000Z",
					type: "session_meta",
					payload: {
						id: parentId,
						session_id: parentId,
						source: "vscode",
						thread_source: "user",
						cwd: "/workspace/app",
						timestamp: "2026-11-27T10:00:00.000Z",
					},
				},
				{
					timestamp: "2026-11-27T10:00:01.000Z",
					type: "response_item",
					payload: {
						type: "message",
						role: "user",
						content: [{ type: "input_text", text: "Audit onboarding" }],
					},
				},
				{
					timestamp: "2026-11-27T10:00:02.000Z",
					type: "response_item",
					payload: {
						type: "function_call",
						name: "spawn_agent",
						call_id: "call_spawn_1",
						arguments: JSON.stringify({
							agent_type: "explorer",
							message: "Audit vefr onboarding experience",
						}),
					},
				},
				{
					timestamp: "2026-11-27T10:00:03.000Z",
					type: "response_item",
					payload: {
						type: "function_call_output",
						call_id: "call_spawn_1",
						output: JSON.stringify({ agent_id: subId, nickname: "Aquinas" }),
					},
				},
				{
					timestamp: "2026-11-27T10:00:04.000Z",
					type: "response_item",
					payload: {
						type: "function_call",
						name: "send_input",
						call_id: "call_send_1",
						arguments: JSON.stringify({ id: subId, message: "Focus on auth" }),
					},
				},
				{
					timestamp: "2026-11-27T10:00:05.000Z",
					type: "response_item",
					payload: {
						type: "function_call",
						name: "wait_agent",
						call_id: "call_wait_1",
						arguments: JSON.stringify({ ids: [subId] }),
					},
				},
				{
					timestamp: "2026-11-27T10:00:06.000Z",
					type: "response_item",
					payload: {
						type: "function_call",
						name: "close_agent",
						call_id: "call_close_1",
						arguments: JSON.stringify({ id: subId }),
					},
				},
				{
					timestamp: "2026-11-27T10:00:07.000Z",
					type: "token_usage_record",
					payload: {
						response_id: "resp_parent_1",
						turn_id: "turn_parent_1",
						usage: { input_tokens: 100, output_tokens: 40 },
					},
				},
			]);

			const subFile = path.join(
				sessionsDir,
				`rollout-2026-11-27T10-00-02-${subId}.jsonl`,
			);
			writeJsonlFile(subFile, [
				{
					timestamp: "2026-11-27T10:00:02.000Z",
					type: "session_meta",
					payload: {
						id: subId,
						session_id: parentId,
						thread_source: "subagent",
						source: {
							subagent: {
								thread_spawn: {
									parent_thread_id: parentId,
									depth: 1,
									agent_path: "/root/audit_onboarding",
									agent_nickname: "Aquinas",
									agent_role: "explorer",
								},
							},
						},
						cwd: "/workspace/app",
						timestamp: "2026-11-27T10:00:02.000Z",
					},
				},
				// Replayed parent session_meta
				{
					timestamp: "2026-11-27T10:00:02.000Z",
					type: "session_meta",
					payload: {
						id: parentId,
						session_id: parentId,
						source: "vscode",
						thread_source: "user",
						cwd: "/workspace/app",
						timestamp: "2026-11-27T10:00:00.000Z",
					},
				},
				{
					timestamp: "2026-11-27T10:00:03.000Z",
					type: "response_item",
					payload: {
						type: "message",
						role: "user",
						content: [
							{ type: "input_text", text: "Audit vefr onboarding experience" },
						],
					},
				},
				{
					timestamp: "2026-11-27T10:00:04.000Z",
					type: "token_usage_record",
					payload: {
						thread_id: subId,
						session_id: parentId,
						response_id: "resp_sub_1",
						turn_id: "turn_sub_1",
						usage: { input_tokens: 55, output_tokens: 20 },
					},
				},
			]);

			const discovered = await provider.discoverSessions(paths);
			expect(discovered.map((d) => d.sessionId).sort()).toEqual(
				[parentId, subId].sort(),
			);

			const usage = await provider.readUsage(paths);
			const parentRecords = usage.records.filter(
				(r) => r.sessionId === parentId,
			);
			const subRecords = usage.records.filter((r) => r.sessionId === subId);
			expect(parentRecords).toHaveLength(1);
			expect(parentRecords[0]?.isSubagent).toBeUndefined();
			expect(parentRecords[0]?.parentSessionId).toBeUndefined();

			expect(subRecords).toHaveLength(1);
			expect(subRecords[0]?.isSubagent).toBe(true);
			expect(subRecords[0]?.isReview).toBeUndefined();
			expect(subRecords[0]?.parentSessionId).toBe(parentId);
			expect(subRecords[0]?.subagentRole).toBe("explorer");
			expect(subRecords[0]?.subagentType).toBe("thread_spawn");
			expect(usage.messages.get(parentId)).toBe(1);
			expect(usage.messages.get(subId)).toBeUndefined();

			// Bulk readTranscripts excludes subagent rollouts
			const bulk = await provider.readTranscripts(paths);
			expect(bulk.sessions.map((s) => s.sessionId)).toEqual([parentId]);
			const parentTranscript = bulk.sessions[0];
			expect(
				parentTranscript?.items
					.filter((item) => item.kind === "tool_call")
					.map((item) => item.name),
			).toEqual(["spawn_agent", "send_input", "wait_agent", "close_agent"]);

			// Targeted readTranscript loads the subagent cleanly
			const subTranscript = await provider.readTranscript(paths, subId);
			expect(subTranscript?.sessionId).toBe(subId);
			expect(subTranscript?.isSubagent).toBe(true);
			expect(subTranscript?.isReview).toBeUndefined();
			expect(subTranscript?.parentSessionId).toBe(parentId);
			expect(subTranscript?.subagentRole).toBe("explorer");
			expect(subTranscript?.subagentType).toBe("thread_spawn");
			expect(subTranscript?.title).toBe("Audit vefr onboarding experience");
		});
	});

	test("parses guardian, memory_consolidation, and review subagents with fallback titles", async () => {
		await withCodexSandbox(async (codexDir, provider, paths) => {
			const parentId = "01a21ca7-bf5d-76d2-ad2a-1e0b0b976044";
			const guardianId = "01a21ca8-3189-7120-956e-427d2e474c94";
			const memoryId = "01a21ca9-0000-7120-956e-427d2e474c95";
			const sessionsDir = path.join(codexDir, "sessions", "2026", "11", "27");

			writeJsonlFile(
				path.join(
					sessionsDir,
					`rollout-2026-11-27T18-58-34-${guardianId}.jsonl`,
				),
				[
					{
						timestamp: "2026-11-27T18:58:34.000Z",
						type: "session_meta",
						payload: {
							id: guardianId,
							session_id: guardianId,
							parent_thread_id: parentId,
							thread_source: "guardian_review",
							source: { subagent: { other: "guardian" } },
							cwd: "/workspace/vocalsynth",
							timestamp: "2026-11-27T18:58:34.000Z",
						},
					},
					{
						timestamp: "2026-11-27T18:58:35.000Z",
						type: "response_item",
						payload: {
							type: "message",
							role: "user",
							content: [
								{
									type: "input_text",
									text: "The following is the Codex agent history whose request action you are assessing.",
								},
							],
						},
					},
					{
						timestamp: "2026-11-27T18:58:36.000Z",
						type: "response_item",
						payload: {
							type: "message",
							role: "assistant",
							content: [{ type: "output_text", text: '{"outcome":"allow"}' }],
						},
					},
					{
						timestamp: "2026-11-27T18:58:36.000Z",
						type: "token_usage_record",
						payload: {
							thread_id: guardianId,
							session_id: parentId,
							response_id: "resp_guard_1",
							usage: { input_tokens: 120, output_tokens: 30 },
						},
					},
				],
			);

			writeJsonlFile(
				path.join(sessionsDir, `rollout-2026-11-27T19-00-00-${memoryId}.jsonl`),
				[
					{
						timestamp: "2026-11-27T19:00:00.000Z",
						type: "session_meta",
						payload: {
							id: memoryId,
							session_id: memoryId,
							parent_thread_id: parentId,
							source: { subagent: { other: "memory_consolidation" } },
							cwd: "/workspace/vocalsynth",
							timestamp: "2026-11-27T19:00:00.000Z",
						},
					},
					{
						timestamp: "2026-11-27T19:00:01.000Z",
						type: "event_msg",
						payload: {
							type: "token_count",
							info: {
								last_token_usage: { input_tokens: 80, output_tokens: 15 },
							},
						},
					},
				],
			);

			const usage = await provider.readUsage(paths);
			const guardUsage = usage.records.find((r) => r.sessionId === guardianId);
			expect(guardUsage?.isSubagent).toBe(true);
			expect(guardUsage?.isReview).toBe(true);
			expect(guardUsage?.parentSessionId).toBe(parentId);
			expect(guardUsage?.subagentType).toBe("guardian");

			const memUsage = usage.records.find((r) => r.sessionId === memoryId);
			expect(memUsage?.isSubagent).toBe(true);
			expect(memUsage?.isReview).toBeUndefined();
			expect(memUsage?.parentSessionId).toBe(parentId);
			expect(memUsage?.subagentType).toBe("memory_consolidation");

			const guardTranscript = await provider.readTranscript(paths, guardianId);
			expect(guardTranscript?.isSubagent).toBe(true);
			expect(guardTranscript?.isReview).toBe(true);
			expect(guardTranscript?.parentSessionId).toBe(parentId);
			expect(guardTranscript?.subagentType).toBe("guardian");
			expect(guardTranscript?.title).toBe("Guardian review");

			const memTranscript = await provider.readTranscript(paths, memoryId);
			expect(memTranscript?.isSubagent).toBe(true);
			expect(memTranscript?.isReview).toBeUndefined();
			expect(memTranscript?.subagentType).toBe("memory_consolidation");
			expect(memTranscript?.title).toBe("Memory consolidation");
		});
	});

	test("keeps forked user chats separate from subagents and merges subagent continuation segments", async () => {
		await withCodexSandbox(async (codexDir, provider, paths) => {
			const rootId = "root-session-1";
			const forkId = "fork-session-1";
			const subId = "sub-session-1";
			const sessionsDir = path.join(codexDir, "sessions", "2026", "11", "28");

			writeJsonlFile(
				path.join(sessionsDir, `rollout-2026-11-28T01-00-00-${forkId}.jsonl`),
				[
					{
						timestamp: "2026-11-28T01:00:00.000Z",
						type: "session_meta",
						payload: {
							id: forkId,
							session_id: forkId,
							forked_from_id: rootId,
							source: "vscode",
							thread_source: "user",
							cwd: "/workspace/app",
							timestamp: "2026-11-28T01:00:00.000Z",
						},
					},
					{
						timestamp: "2026-11-28T01:00:01.000Z",
						type: "response_item",
						payload: {
							type: "message",
							role: "user",
							content: [{ type: "input_text", text: "Continue from fork" }],
						},
					},
					{
						timestamp: "2026-11-28T01:00:02.000Z",
						type: "token_usage_record",
						payload: {
							response_id: "resp_fork",
							usage: { input_tokens: 40, output_tokens: 10 },
						},
					},
				],
			);

			writeJsonlFile(
				path.join(sessionsDir, `rollout-2026-11-28T01-10-00-${subId}.jsonl`),
				[
					{
						timestamp: "2026-11-28T01:10:00.000Z",
						type: "session_meta",
						payload: {
							id: subId,
							session_id: subId,
							thread_source: "subagent",
							source: {
								subagent: {
									thread_spawn: {
										parent_thread_id: forkId,
										depth: 1,
										agent_nickname: "Curie",
									},
								},
							},
							cwd: "/workspace/app",
							timestamp: "2026-11-28T01:10:00.000Z",
						},
					},
					{
						timestamp: "2026-11-28T01:10:01.000Z",
						type: "response_item",
						payload: {
							type: "message",
							id: "sub-msg-1",
							role: "user",
							content: [{ type: "input_text", text: "Implement API" }],
						},
					},
					{
						timestamp: "2026-11-28T01:10:02.000Z",
						type: "token_usage_record",
						payload: {
							response_id: "resp_sub_seg1",
							usage: { input_tokens: 20, output_tokens: 5 },
						},
					},
				],
			);

			writeJsonlFile(
				path.join(
					sessionsDir,
					`rollout-2026-11-28T01-20-00-${subId}_seg2.jsonl`,
				),
				[
					{
						timestamp: "2026-11-28T01:20:00.000Z",
						type: "session_meta",
						payload: {
							id: subId,
							session_id: subId,
							thread_source: "subagent",
							source: {
								subagent: {
									thread_spawn: {
										parent_thread_id: forkId,
										depth: 1,
										agent_nickname: "Curie",
									},
								},
							},
							cwd: "/workspace/app",
							timestamp: "2026-11-28T01:20:00.000Z",
						},
					},
					{
						timestamp: "2026-11-28T01:20:01.000Z",
						type: "response_item",
						payload: {
							type: "message",
							id: "sub-msg-2",
							role: "assistant",
							content: [{ type: "output_text", text: "API implemented" }],
						},
					},
					{
						timestamp: "2026-11-28T01:20:02.000Z",
						type: "token_usage_record",
						payload: {
							response_id: "resp_sub_seg2",
							usage: { input_tokens: 30, output_tokens: 8 },
						},
					},
				],
			);

			const usage = await provider.readUsage(paths);
			const forkUsage = usage.records.filter((r) => r.sessionId === forkId);
			expect(forkUsage).toHaveLength(1);
			expect(forkUsage[0]?.isSubagent).toBeUndefined();
			expect(forkUsage[0]?.parentSessionId).toBeUndefined();

			const subUsage = usage.records.filter((r) => r.sessionId === subId);
			expect(subUsage).toHaveLength(2);
			expect(subUsage.every((r) => r.isSubagent === true)).toBe(true);
			expect(subUsage.every((r) => r.parentSessionId === forkId)).toBe(true);
			expect(subUsage.every((r) => r.subagentRole === "Curie")).toBe(true);
			expect(subUsage.every((r) => r.subagentType === "thread_spawn")).toBe(
				true,
			);

			const bulk = await provider.readTranscripts(paths);
			expect(bulk.sessions.map((s) => s.sessionId)).toEqual([forkId]);

			const subTranscript = await provider.readTranscript(paths, subId);
			expect(subTranscript?.isSubagent).toBe(true);
			expect(subTranscript?.parentSessionId).toBe(forkId);
			expect(subTranscript?.subagentRole).toBe("Curie");
			expect(subTranscript?.items.map((item) => item.text)).toEqual([
				"Implement API",
				"API implemented",
			]);
		});
	});
});
