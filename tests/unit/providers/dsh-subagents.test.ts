import { describe, expect, test } from "bun:test";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { DshProvider } from "../../../src/providers/dsh";
import {
	writeJsonlFile,
	writeZstdJsonlFile,
} from "../../fixtures/helpers/jsonl-generator";
import { withSandboxEnvironment } from "../../fixtures/helpers/mock-env";

function createDshPaths(dshDir: string) {
	const env = new MockOsEnvProvider({
		platform: "linux",
		homeDir: path.dirname(dshDir),
		env: { DSH_HOME: dshDir },
	});
	return new DefaultPlatformPathService(env);
}

describe("DSH Subagent Parsing", () => {
	test("extracts subagent metadata from session and session/start events", async () => {
		await withSandboxEnvironment("linux", async (sandbox) => {
			const dshDir = path.join(sandbox.homeDir, ".dsh");
			const paths = createDshPaths(dshDir);
			const provider = new DshProvider();

			const parentDir = path.join(
				dshDir,
				"sessions",
				"--workspace-proj--",
				"parent-1",
			);
			const childDir = path.join(
				dshDir,
				"sessions",
				"--workspace-proj--",
				"child-1",
			);

			writeJsonlFile(path.join(parentDir, "session.v2.jsonl"), [
				{
					type: "session",
					id: "parent-1",
					cwd: "/workspace/proj",
					title: "Refactor auth",
					createdAt: "2026-04-01T10:00:00.000Z",
				},
				{
					type: "user/message",
					seq: 1,
					time: "2026-04-01T10:00:01.000Z",
					data: { turn: 1, content: [{ type: "text", text: "Check auth" }] },
				},
				{
					type: "assistant/message",
					id: "p-msg-1",
					time: "2026-04-01T10:00:02.000Z",
					data: {
						turn: 1,
						message: { source: { provider: "openai", model: "gpt-5" } },
						usage: { inputTokens: 100, outputTokens: 20 },
					},
				},
			]);

			writeJsonlFile(path.join(childDir, "session.jsonl"), [
				{
					type: "session/start",
					id: "child-1",
					origin: "subagent",
					parent_session_id: "parent-1",
					subagent_role: "explorer",
					subagent_type: "thread_spawn",
					delegationDepth: 1,
					createdAt: "2026-04-01T10:00:03.000Z",
				},
				{
					type: "user/message",
					seq: 1,
					time: "2026-04-01T10:00:04.000Z",
					data: {
						turn: 1,
						content: [{ type: "text", text: "Search auth files" }],
					},
				},
				{
					type: "assistant/message",
					id: "c-msg-1",
					time: "2026-04-01T10:00:05.000Z",
					data: {
						turn: 1,
						message: {
							source: { provider: "openai", model: "gpt-5-mini" },
							content: [{ type: "text", text: "Found auth.ts" }],
						},
						usage: { inputTokens: 80, outputTokens: 15 },
					},
				},
			]);

			const discovered = await provider.discoverSessions(paths);
			const childDiscovered = discovered.find((d) => d.sessionId === "child-1");
			expect(childDiscovered?.cwd).toBe("/workspace/proj");

			const usage = await provider.readUsage(paths);
			expect(usage.messages.get("parent-1")).toBe(1);
			expect(usage.messages.get("child-1")).toBeUndefined();

			const childRecord = usage.records.find((r) => r.sessionId === "child-1");
			expect(childRecord).toBeDefined();
			expect(childRecord?.isSubagent).toBe(true);
			expect(childRecord?.parentSessionId).toBe("parent-1");
			expect(childRecord?.subagentRole).toBe("explorer");
			expect(childRecord?.subagentType).toBe("thread_spawn");
			expect(childRecord?.cwd).toBe("/workspace/proj");

			const bulk = await provider.readTranscripts?.(paths);
			expect(bulk?.sessions.length).toBe(2);
			const childTx = bulk?.sessions.find((s) => s.sessionId === "child-1");
			expect(childTx).toBeDefined();
			expect(childTx?.isSubagent).toBe(true);
			expect(childTx?.parentSessionId).toBe("parent-1");
			expect(childTx?.subagentRole).toBe("explorer");
			expect(childTx?.subagentType).toBe("thread_spawn");
			expect(childTx?.cwd).toBe("/workspace/proj");
			expect(childTx?.title).toBe("Refactor auth");

			const singleTx = await provider.readTranscript(paths, "child-1");
			expect(singleTx?.cwd).toBe("/workspace/proj");
			expect(singleTx?.title).toBe("Refactor auth");
			expect(singleTx?.parentSessionId).toBe("parent-1");
		});
	});

	test("links delegate_task tool calls to child sessions and supports .jsonl.zst", async () => {
		await withSandboxEnvironment("linux", async (sandbox) => {
			const dshDir = path.join(sandbox.homeDir, ".dsh");
			const paths = createDshPaths(dshDir);
			const provider = new DshProvider();

			const parentDir = path.join(
				dshDir,
				"sessions",
				"--workspace-app--",
				"parent-2",
			);
			const childDir = path.join(
				dshDir,
				"sessions",
				"--workspace-app--",
				"child-2",
			);

			writeJsonlFile(path.join(parentDir, "session.jsonl"), [
				{
					type: "session",
					id: "parent-2",
					cwd: "/workspace/app",
					title: "Build dashboard",
					createdAt: "2026-04-02T10:00:00.000Z",
				},
				{
					type: "tool/call",
					seq: 1,
					time: "2026-04-02T10:00:01.000Z",
					data: {
						turn: 1,
						callId: "call-del-1",
						name: "delegate_task",
						arguments: {
							role: "reviewer",
							subagent_type: "delegate_task",
							description: "Audit API endpoints",
						},
					},
				},
				{
					type: "tool/result",
					seq: 2,
					time: "2026-04-02T10:00:02.000Z",
					data: {
						turn: 1,
						callId: "call-del-1",
						result: { sessionId: "child-2" },
					},
				},
			]);

			// Old v1 uncompressed vs newer v3 .jsonl.zst
			writeJsonlFile(path.join(childDir, "session.v1.jsonl"), [
				{
					type: "session",
					id: "child-2",
					createdAt: "2026-04-02T10:00:01.000Z",
				},
			]);
			writeZstdJsonlFile(path.join(childDir, "session.v3.jsonl.zst"), [
				{
					type: "session",
					id: "child-2",
					origin: "subagent",
					createdAt: "2026-04-02T10:00:01.000Z",
				},
				{
					type: "assistant/message",
					id: "c2-msg-1",
					time: "2026-04-02T10:00:03.000Z",
					data: {
						turn: 1,
						message: {
							source: { provider: "deepseek", model: "deepseek-chat" },
							content: [{ type: "text", text: "API audit complete" }],
						},
						usage: { inputTokens: 200, outputTokens: 40 },
					},
				},
			]);

			const usage = await provider.readUsage(paths);
			const childRecord = usage.records.find((r) => r.sessionId === "child-2");
			expect(childRecord).toBeDefined();
			expect(childRecord?.isSubagent).toBe(true);
			expect(childRecord?.parentSessionId).toBe("parent-2");
			expect(childRecord?.subagentRole).toBe("reviewer");
			expect(childRecord?.subagentType).toBe("delegate_task");
			expect(childRecord?.cwd).toBe("/workspace/app");

			const bulk = await provider.readTranscripts?.(paths);
			const childTx = bulk?.sessions.find((s) => s.sessionId === "child-2");
			expect(childTx?.title).toBe("Audit API endpoints");
			expect(childTx?.cwd).toBe("/workspace/app");
			expect(childTx?.parentSessionId).toBe("parent-2");
			expect(childTx?.subagentRole).toBe("reviewer");
			expect(childTx?.subagentType).toBe("delegate_task");
		});
	});
});
