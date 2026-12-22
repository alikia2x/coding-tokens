import { describe, expect, test } from "bun:test";
import type { ToolVerb } from "../../shared/types";
import {
	extractErrorBadge,
	normalizeToolOperations,
	pairToolItems,
	unwrapToolOutput,
} from "./normalize";

describe("tool normalization across harnesses", () => {
	test("normalizes Codex web_search_call, exec_command, apply_patch, code-mode exec, and plan tools", () => {
		expect(
			normalizeToolOperations({
				name: "web_search_call",
				input: {
					action: { type: "search", queries: ["codex rollout schema", "v2"] },
				},
			}),
		).toEqual([
			{
				verb: "webSearch",
				rawName: "web_search_call",
				target: "codex rollout schema",
				fullTarget: "codex rollout schema",
				meta: "+1",
				errorBadge: undefined,
				detailKind: "search",
				query: "codex rollout schema",
			},
		]);

		expect(
			normalizeToolOperations({
				name: "web_search_call",
				input: {
					action: { type: "open_page", url: "https://example.com/docs" },
				},
			}),
		).toEqual([
			{
				verb: "openPage",
				rawName: "web_search_call",
				target: "https://example.com/docs",
				fullTarget: "https://example.com/docs",
				errorBadge: undefined,
				detailKind: "web",
			},
		]);

		expect(
			normalizeToolOperations(
				{
					name: "exec_command",
					input: JSON.stringify({ cmd: "bun test", workdir: "/repo" }),
				},
				{
					output: JSON.stringify({
						output: "1 fail",
						metadata: { exit_code: 2 },
					}),
					text: "1 fail",
				},
			),
		).toMatchObject([
			{
				verb: "command",
				rawName: "exec_command",
				target: "bun test",
				fullTarget: "bun test",
				errorBadge: "exit 2",
				detailKind: "command",
				command: "bun test",
				commandKind: "test",
				cwd: "/repo",
				exitCode: 2,
				outputPreview: "1 fail",
			},
		]);

		// Freeform apply_patch (custom_tool_call)
		const freeformPatch = [
			"*** Begin Patch",
			"*** Update File: /Users/alice/repo/a.ts",
			"@@",
			"-old",
			"+new",
			"*** Add File: /Users/alice/repo/b.ts",
			"+hello",
			"*** End Patch",
		].join("\n");
		expect(
			normalizeToolOperations({ name: "apply_patch", input: freeformPatch }),
		).toMatchObject([
			{
				verb: "edit",
				rawName: "apply_patch",
				target: "~/repo/a.ts",
				fullTarget: "/Users/alice/repo/a.ts",
				detailKind: "file_edit",
				filePath: "~/repo/a.ts",
				language: "typescript",
				diff: {
					added: 1,
					removed: 1,
					targetPreview: "old",
					replacementPreview: "new",
				},
			},
			{
				verb: "write",
				rawName: "apply_patch",
				target: "~/repo/b.ts",
				fullTarget: "/Users/alice/repo/b.ts",
				detailKind: "file_write",
				filePath: "~/repo/b.ts",
				language: "typescript",
				diff: { added: 1, removed: 0 },
				contentPreview: "hello",
			},
		]);

		// JSON-wrapped apply_patch (function_call / DSH)
		expect(
			normalizeToolOperations({
				name: "apply_patch",
				input: { input: freeformPatch },
			}),
		).toHaveLength(2);

		// Codex JS code-mode `exec` both raw and JSON { code }
		const codeModeOps = normalizeToolOperations({
			name: "exec",
			input: {
				code: 'for (const [k, cmd] of [["a", "git status"], ["b", "bun run check"]]) { await tools.exec_command({ cmd }); }',
			},
		});
		expect(codeModeOps.map((op) => [op.verb, op.target])).toEqual([
			["command", "git status"],
			["command", "bun run check"],
		]);

		expect(
			normalizeToolOperations({
				name: "update_plan",
				input: {
					plan: [
						{ step: "Inspect DB", status: "completed" },
						{ step: "Add tests", status: "in_progress" },
					],
				},
			}),
		).toMatchObject([
			{
				verb: "plan",
				rawName: "update_plan",
				target: "Inspect DB",
				meta: "1/2",
				detailKind: "todo",
				todos: [
					{ content: "Inspect DB", status: "completed" },
					{ content: "Add tests", status: "in_progress" },
				],
			},
		]);
	});

	test("normalizes DSH, OpenCode, CommandCode, and Antigravity tools uniformly", () => {
		// DSH web_search + bash markers + str_replace_editor view vs edit
		expect(
			normalizeToolOperations({
				name: "web_search",
				input: { queries: ["bun sqlite readonly", "wal mode"] },
			}),
		).toEqual([
			{
				verb: "webSearch",
				rawName: "web_search",
				target: "bun sqlite readonly",
				fullTarget: "bun sqlite readonly",
				meta: "+1",
				errorBadge: undefined,
				detailKind: "search",
				query: "bun sqlite readonly",
			},
		]);

		expect(
			normalizeToolOperations(
				{
					name: "bash",
					input: { command: "ls /missing", description: "Check" },
				},
				{ text: "ls: cannot access\n[exit code: 2]", status: "completed" },
			)[0]?.errorBadge,
		).toBe("exit 2");

		expect(
			normalizeToolOperations(
				{ name: "bash", input: { command: "sleep 60" } },
				{ text: "[timed out after 5000ms]", status: "completed" },
			)[0]?.errorBadge,
		).toBe("timeout");

		expect(
			normalizeToolOperations({
				name: "str_replace_editor",
				input: { command: "view", path: "/Users/alice/app.ts" },
			})[0],
		).toMatchObject({
			verb: "read",
			target: "~/app.ts",
		});

		// OpenCode apply_patch (`patchText`), read (`offset`/`limit`), bash metadata error
		expect(
			normalizeToolOperations({
				name: "apply_patch",
				input: {
					patchText: "*** Begin Patch\n*** Delete File: old.ts\n*** End Patch",
				},
			}),
		).toMatchObject([
			{
				verb: "edit",
				rawName: "apply_patch",
				target: "old.ts",
				fullTarget: "old.ts",
				meta: "delete",
				detailKind: "file_edit",
				filePath: "old.ts",
				language: "typescript",
				diff: { added: 0, removed: 0 },
			},
		]);

		expect(
			normalizeToolOperations({
				name: "read",
				input: { path: "/home/dev/src/index.ts", offset: 10, limit: 50 },
			}),
		).toMatchObject([
			{
				verb: "read",
				rawName: "read",
				target: "~/src/index.ts",
				fullTarget: "/home/dev/src/index.ts",
				meta: "#L10-60",
				detailKind: "file_read",
				filePath: "~/src/index.ts",
				lineRange: "L10-60",
				startLine: 10,
				endLine: 60,
				language: "typescript",
			},
		]);

		expect(
			normalizeToolOperations(
				{ name: "bash", input: { command: "false" } },
				{ output: { output: "", metadata: { exit: 1 } }, status: "error" },
			)[0]?.errorBadge,
		).toBe("exit 1");

		// CommandCode shell_command + args
		expect(
			normalizeToolOperations({
				name: "shell_command",
				input: { command: "git", args: ["status", "-sb"] },
			}),
		).toMatchObject({
			0: {
				verb: "command",
				target: "git status -sb",
			},
		});

		// Antigravity client_view_file, invoke_subagent, call_mcp_tool, run_command exit text
		expect(
			normalizeToolOperations({
				name: "client_view_file",
				input: {
					absolute_path: "/Users/alice/project/main.ts",
					start_line: 1,
					end_line: 40,
				},
			}),
		).toMatchObject([
			{
				verb: "read",
				rawName: "client_view_file",
				target: "~/project/main.ts",
				fullTarget: "/Users/alice/project/main.ts",
				meta: "#L1-40",
				detailKind: "file_read",
				filePath: "~/project/main.ts",
				lineRange: "L1-40",
				startLine: 1,
				endLine: 40,
				language: "typescript",
			},
		]);

		expect(
			normalizeToolOperations({
				name: "invoke_subagent",
				input: { Subagents: [{ Role: "Code Reviewer", TypeName: "research" }] },
			})[0],
		).toMatchObject({
			verb: "subagent",
			target: "Code Reviewer",
		});

		expect(
			normalizeToolOperations({
				name: "call_mcp_tool",
				input: { ServerName: "t3-code", ToolName: "preview_open" },
			})[0],
		).toMatchObject({
			verb: "mcp",
			target: "t3-code / preview_open",
		});

		expect(
			extractErrorBadge("completed", undefined, "Command exited with code 127"),
		).toBe("exit 127");
	});

	test("pairs tool calls and results across IDs, multi-chunk outputs, ID-less steps, and orphans", () => {
		const items = [
			{ id: "c1", kind: "tool_call", turnId: "t1", toolCallId: "call-1" },
			{ id: "c2", kind: "tool_call", turnId: "t1", toolCallId: null },
			{ id: "r2", kind: "tool_result", turnId: "t1", toolCallId: null },
			{ id: "r1a", kind: "tool_result", turnId: "t1", toolCallId: "call-1" },
			{ id: "r1b", kind: "tool_result", turnId: "t1", toolCallId: "call-1" },
			{ id: "c3", kind: "tool_call", turnId: "t2", toolCallId: "call-3" },
			{ id: "r3", kind: "tool_result", turnId: "t2", toolCallId: null },
			{
				id: "orphan",
				kind: "tool_result",
				turnId: "t2",
				toolCallId: "missing",
			},
		];
		const pairs = pairToolItems(items);
		expect(pairs).toHaveLength(4);
		expect(pairs[0]?.results.map((r) => r.id)).toEqual(["r1a", "r1b"]);
		expect(pairs[1]?.results.map((r) => r.id)).toEqual(["r2"]);
		expect(pairs[2]?.results.map((r) => r.id)).toEqual(["r3"]);
		expect(pairs[3]?.call.id).toBe("orphan");
	});

	test("unwraps nested tool outputs cleanly", () => {
		expect(
			unwrapToolOutput({
				output: "hello",
				metadata: { exit_code: 3 },
			}),
		).toBe("hello\n[exit code: 3]");
		expect(
			unwrapToolOutput({
				error: { type: "PermissionDenied", message: "User rejected tool" },
			}),
		).toBe("User rejected tool");
		expect(
			unwrapToolOutput(
				[{ type: "input_text", text: "from array" }],
				"from array",
			),
		).toBe("from array");
	});

	test("handles balanced JS code-mode calls without cross-call bleed or quote truncation", () => {
		const multiCall = [
			'await tools.web__run({ open: [{ ref_id: "turn0search0", lineno: 1 }] });',
			"await tools.exec_command({ cmd: \"rg -n 'a|b' src/\" });",
			'await tools.mcp__context7__query_docs({ libraryId: "/recharts/recharts", query: "Tooltip" });',
		].join("\n");

		expect(
			normalizeToolOperations({ name: "exec", input: { code: multiCall } }),
		).toMatchObject([
			{
				verb: "openPage",
				rawName: "web__run",
				target: "turn0search0",
				fullTarget: "turn0search0",
				detailKind: "web",
			},
			{
				verb: "command",
				rawName: "exec_command",
				target: "rg -n 'a|b' src/",
				fullTarget: "rg -n 'a|b' src/",
				detailKind: "command",
				command: "rg -n 'a|b' src/",
				commandKind: "search",
				query: "a|b",
				scope: "src/",
			},
			{
				verb: "mcp",
				rawName: "mcp__context7__query_docs",
				target: "context7 / query_docs",
				meta: "Tooltip",
				detailKind: "mcp",
			},
		]);

		// OpenCode `execute` code-mode tool
		expect(
			normalizeToolOperations({
				name: "execute",
				input: {
					code: 'await tools.grep({ pattern: "dataKey", path: "/repo/app" }); await tools.read({ path: "/Users/alice/app/chart.tsx", offset: 1, limit: 20 });',
				},
			}),
		).toMatchObject([
			{ verb: "search", target: "dataKey", meta: "/repo/app" },
			{ verb: "read", target: "~/app/chart.tsx", meta: "#L1-21" },
		]);
	});

	test("normalizes skill, sleep, web__run, goal, question title, present, and zero-arg tools", () => {
		expect(
			normalizeToolOperations({
				name: "skill",
				input: { id: "jujutsu-vcs" },
			})[0],
		).toMatchObject({ verb: "skill", target: "jujutsu-vcs" });

		expect(
			normalizeToolOperations({
				name: "activate_skill",
				input: { name: "design", arguments: "compact layout" },
			})[0],
		).toMatchObject({
			verb: "skill",
			target: "design",
			meta: "compact layout",
		});

		expect(
			normalizeToolOperations({
				name: "sleep",
				input: { duration_ms: 30_000 },
			})[0],
		).toMatchObject({ verb: "command", target: "sleep 30s" });

		expect(
			normalizeToolOperations({
				name: "web__run",
				input: { search_query: [{ q: "recharts duplicate category" }] },
			})[0],
		).toMatchObject({
			verb: "webSearch",
			target: "recharts duplicate category",
		});

		expect(
			normalizeToolOperations({
				name: "request_user_input_async",
				input: { questions: [{ title: "Confirm deploy" }] },
			})[0],
		).toMatchObject({ verb: "question", target: "Confirm deploy" });

		expect(
			normalizeToolOperations({
				name: "create_goal",
				input: { objective: "Finish benchmark harness" },
			})[0],
		).toMatchObject({ verb: "plan", target: "Finish benchmark harness" });

		expect(
			normalizeToolOperations({
				name: "present",
				input: {
					files: [{ path: "/Users/alice/docs/report.md" }],
				},
			})[0],
		).toMatchObject({ verb: "other", target: "~/docs/report.md" });

		expect(
			normalizeToolOperations({ name: "enter_plan_mode", input: {} })[0],
		).toMatchObject({ verb: "plan", target: "enter_plan_mode" });
	});

	test("normalizes flexible Codex tool patterns: inline apply_patch, destructuring, template loops, multi-line exec_command, multi_tool_use.parallel, and opaque spawn_agent", () => {
		// 1. Inline code-mode `tools.apply_patch("...\\n...")` unescapes newlines cleanly
		expect(
			normalizeToolOperations({
				name: "exec",
				input:
					'text(await tools.apply_patch("*** Begin Patch\\n*** Update File: /Users/alice/app/server.ts\\n@@\\n-a\\n+b\\n*** End Patch"));',
			}),
		).toMatchObject([
			{
				verb: "edit",
				rawName: "apply_patch",
				target: "~/app/server.ts",
				fullTarget: "/Users/alice/app/server.ts",
				detailKind: "file_edit",
				filePath: "~/app/server.ts",
				language: "typescript",
				diff: {
					added: 1,
					removed: 1,
					targetPreview: "a",
					replacementPreview: "b",
					unifiedDiff:
						"--- a/~/app/server.ts\n+++ b/~/app/server.ts\n@@ -1 +1 @@\n-a\n+b",
				},
			},
		]);

		// 2. Destructured tools + template literal inside for..of loop
		const cmdTemplate = "`cat $" + "{f}`";
		expect(
			normalizeToolOperations({
				name: "exec",
				input: `const { exec_command } = tools; const files = ["a.ts", "b.ts"]; for (const f of files) { await exec_command({ cmd: ${cmdTemplate} }); }`,
			}).map((op) => [op.verb, op.rawName, op.target]),
		).toEqual([
			["command", "exec_command", "cat a.ts"],
			["command", "exec_command", "cat b.ts"],
		]);

		// 3. Multi-line exec_command preserves every statement while collapsing heredocs
		expect(
			normalizeToolOperations({
				name: "exec_command",
				input: {
					cmd: [
						"sed -n '1,80p' src/a.ts",
						"cat package.json",
						"python3 - <<'PY'\nprint('ok')\nPY",
					].join("\n"),
				},
			}).map((op) => op.target),
		).toEqual([
			"sed -n '1,80p' src/a.ts",
			"cat package.json",
			"python3 - <<'PY'",
		]);

		// 4. local_shell_call / bash -lc wrapper unwrapping
		expect(
			normalizeToolOperations({
				name: "local_shell_call",
				input: { command: ["bash", "-lc", "rg -n 'TODO' src"] },
			})[0],
		).toMatchObject({ verb: "command", target: "rg -n 'TODO' src" });

		// 5. multi_tool_use.parallel recursive expansion
		expect(
			normalizeToolOperations({
				name: "multi_tool_use.parallel",
				input: {
					tool_uses: [
						{
							recipient_name: "functions.read_file",
							parameters: { file_path: "/Users/alice/app/main.ts" },
						},
						{
							recipient_name: "functions.exec_command",
							parameters: { cmd: "bun test" },
						},
					],
				},
			}).map((op) => [op.verb, op.rawName, op.target]),
		).toEqual([
			["read", "read_file", "~/app/main.ts"],
			["command", "exec_command", "bun test"],
		]);

		// 6. spawn_agent / send_message prefer task_name/target over encrypted Fernet ciphertext
		expect(
			normalizeToolOperations({
				name: "spawn_agent",
				input: {
					task_name: "design_reviewer",
					message: `gAAAAAB${"x".repeat(48)}`,
				},
			})[0],
		).toMatchObject({ verb: "subagent", target: "design_reviewer" });

		// 7. Codex exec JS whose string literals contain JS method shorthand / destructuring must not hang or misparse
		const opsFromStringHeavyJs = normalizeToolOperations({
			name: "exec",
			input: `await tools.exec_command({ cmd: "python3 - <<'PY'\\nconst overview = { async queueCounts() { return [{ waiting: 1, active: 2 }]; } }\\nconst { fake } = tools\\nPY" });`,
		});
		expect(opsFromStringHeavyJs).toHaveLength(1);
		expect(opsFromStringHeavyJs[0]).toMatchObject({
			verb: "command",
			rawName: "exec_command",
		});

		// 8. Malformed JS shorthand/delimiters inside embedded JS terminate safely
		expect(() =>
			normalizeToolOperations({
				name: "exec",
				input:
					"const bad = { async m() { return [{ a, b }]; } ]; const d = " +
					"{ a: ".repeat(40) +
					"1" +
					" }".repeat(40),
			}),
		).not.toThrow();
	});

	test("populates structured fields for file_read, file_write, file_edit, search, list, and command", () => {
		// file_read strips boilerplate header and caps contentPreview
		const readOp = normalizeToolOperations(
			{
				name: "read_file",
				input: {
					Path: "/Users/alice/repo/src/index.ts",
					StartLine: 1,
					EndLine: 107,
				},
			},
			{
				text: "Created At: 2026-12-01\nCompleted At: 2026-12-01\nShowing lines 1-107 of 200\nexport const ok = true;\n",
			},
		)[0];
		expect(readOp).toMatchObject({
			verb: "read",
			detailKind: "file_read",
			filePath: "~/repo/src/index.ts",
			lineRange: "L1-107",
			contentPreview: "export const ok = true;",
		});

		// file_write counts added lines and captures contentPreview
		const writeOp = normalizeToolOperations({
			name: "Write",
			input: {
				file_path: "/Users/alice/repo/new.ts",
				content: "const a = 1;\nconst b = 2;\n",
			},
		})[0];
		expect(writeOp).toMatchObject({
			verb: "write",
			detailKind: "file_write",
			filePath: "~/repo/new.ts",
			diff: { added: 2, removed: 0 },
			contentPreview: "const a = 1;\nconst b = 2;\n",
		});

		// file_edit computes LCS line diff for replace_file_content & MultiEdit
		const replaceOp = normalizeToolOperations({
			name: "replace_file_content",
			input: {
				TargetFile: "/Users/alice/repo/app.ts",
				TargetContent: "line1\nline2\nline3",
				ReplacementContent: "line1\nline2 updated\nline3\nline4",
			},
		})[0];
		expect(replaceOp).toMatchObject({
			verb: "edit",
			detailKind: "file_edit",
			filePath: "~/repo/app.ts",
			diff: {
				added: 2,
				removed: 1,
				targetPreview: "line1\nline2\nline3",
				replacementPreview: "line1\nline2 updated\nline3\nline4",
			},
		});

		const multiEditOp = normalizeToolOperations({
			name: "MultiEdit",
			input: {
				file_path: "/Users/alice/repo/multi.ts",
				edits: [
					{ old_string: "a\nb", new_string: "a\nb2" },
					{ old_string: "c", new_string: "d\ne" },
				],
			},
		})[0];
		expect(multiEditOp).toMatchObject({
			verb: "edit",
			detailKind: "file_edit",
			filePath: "~/repo/multi.ts",
			diff: {
				added: 3,
				removed: 2,
				targetPreview: "a\nb\n---\nc",
				replacementPreview: "a\nb2\n---\nd\ne",
			},
		});

		// search & list populate detailKind: "search", query, scope, matchSummary
		const grepOp = normalizeToolOperations(
			{
				name: "Grep",
				input: { pattern: "sessionFamily", path: "/Users/alice/repo/server" },
			},
			{ text: "server/data/store.ts:1103" },
		)[0];
		expect(grepOp).toMatchObject({
			verb: "search",
			detailKind: "search",
			query: "sessionFamily",
			scope: "~/repo/server",
			matchSummary: "server/data/store.ts:1103",
		});

		const listOp = normalizeToolOperations(
			{
				name: "list_dir",
				input: { DirectoryPath: "/Users/alice/repo/src" },
			},
			{ text: "tools/\ntranscripts/" },
		)[0];
		expect(listOp).toMatchObject({
			verb: "list",
			detailKind: "search",
			scope: "~/repo/src",
			matchSummary: "tools/\ntranscripts/",
		});

		// command strips Codex Chunk ID/Wall time wrapper and parses exitCode 0
		const codexCmdOp = normalizeToolOperations(
			{
				name: "exec_command",
				input: { cmd: "bun test", workdir: "/Users/alice/repo" },
			},
			{
				text: "Chunk ID: abc\nWall time: 0.4s\nProcess exited with code 0\nOutput:\nAll 5 tests passed\n",
			},
		)[0];
		expect(codexCmdOp).toMatchObject({
			verb: "command",
			detailKind: "command",
			command: "bun test",
			cwd: "~/repo",
			exitCode: 0,
			outputPreview: "All 5 tests passed",
			errorBadge: undefined,
		});
	});

	test("extracts subagent sessionId, role, type, title, and capped prompt across harnesses", () => {
		// AGY invoke_subagent
		const agyInvoke = normalizeToolOperations(
			{
				name: "invoke_subagent",
				input: {
					Role: "Backend Engineer",
					TypeName: "self",
					Prompt: "X".repeat(500),
				},
			},
			{
				text: JSON.stringify({
					conversationId: "96805e5a-d68e-43c6-8823-3e180c8b1bac",
				}),
			},
		)[0];
		expect(agyInvoke).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			subagent: {
				sessionId: "96805e5a-d68e-43c6-8823-3e180c8b1bac",
				role: "Backend Engineer",
				type: "self",
			},
		});
		expect(agyInvoke?.subagent?.prompt?.length).toBe(400);

		// AGY swarm
		const agySwarm = normalizeToolOperations(
			{
				name: "swarm",
				input: {
					action: "add",
					name: "api-worker",
					brief: "Build endpoints",
				},
			},
			{
				output: {
					status: "added",
					name: "api-worker",
					conversation_id: "11112222-3333-4444-5555-666677778888",
				},
			},
		)[0];
		expect(agySwarm).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			target: "api-worker",
			subagent: {
				sessionId: "11112222-3333-4444-5555-666677778888",
				role: "api-worker",
				type: "swarm:add",
				prompt: "Build endpoints",
			},
		});

		// Codex spawn_agent + send_input
		const codexSpawn = normalizeToolOperations(
			{
				name: "spawn_agent",
				input: {
					agent_type: "explorer",
					message: "Audit onboarding",
				},
			},
			{
				output: JSON.stringify({
					agent_id: "019f7924-118f-7911-b2ba-983804f056dc",
					nickname: "Aquinas",
				}),
			},
		)[0];
		expect(codexSpawn).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			subagent: {
				sessionId: "019f7924-118f-7911-b2ba-983804f056dc",
				type: "explorer",
				title: "Aquinas",
				prompt: "Audit onboarding",
			},
		});

		const codexSend = normalizeToolOperations({
			name: "send_input",
			input: {
				id: "019f7924-118f-7911-b2ba-983804f056dc",
				message: "Focus on auth",
			},
		})[0];
		expect(codexSend?.subagent).toMatchObject({
			sessionId: "019f7924-118f-7911-b2ba-983804f056dc",
			prompt: "Focus on auth",
		});

		// OpenCode task (`task_id: ses_...`)
		const openCodeTask = normalizeToolOperations(
			{
				name: "task",
				input: {
					subagent_type: "explore",
					description: "Scan web directory",
					prompt: "List files in apps/web",
				},
			},
			{ text: "task_id: ses_abc123\nDone." },
		)[0];
		expect(openCodeTask).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			subagent: {
				sessionId: "ses_abc123",
				type: "explore",
				title: "Scan web directory",
				prompt: "List files in apps/web",
			},
		});

		// DSH delegate_task
		const dshDelegate = normalizeToolOperations(
			{
				name: "delegate_task",
				input: {
					role: "reviewer",
					subagent_type: "delegate_task",
					description: "Audit API endpoints",
				},
			},
			{ output: { child_session_id: "child-2" } },
		)[0];
		expect(dshDelegate).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			subagent: {
				sessionId: "child-2",
				role: "reviewer",
				type: "delegate_task",
				title: "Audit API endpoints",
			},
		});

		// Claude Agent
		const claudeAgent = normalizeToolOperations(
			{
				name: "Agent",
				input: {
					subagent_type: "Explore",
					description: "Search handlers",
					prompt: "Find auth handlers",
				},
			},
			{ text: "agentId: abc123\nFound auth.ts" },
		)[0];
		expect(claudeAgent).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			subagent: {
				sessionId: "abc123",
				type: "Explore",
				title: "Search handlers",
				prompt: "Find auth handlers",
			},
		});
	});

	test("classifies Codex shell commands, parses search matches, strips line numbers, and handles Cline/Goose/Move diffs", () => {
		// 1. Codex shell cd + sed -n + trailing pipe + context cwd fallback
		const sedRead = normalizeToolOperations(
			{
				name: "exec_command",
				input: { cmd: "cd packages/core && sed -n '12,48p' src/main.ts" },
			},
			{
				text: "Chunk ID: c1\nWall time: 0.1s\nProcess exited with code 0\nOutput:\n   12\tconst a = 1;\n   13\tconst b = 2;\n",
			},
		)[0];
		expect(sedRead).toMatchObject({
			verb: "command",
			detailKind: "command",
			commandKind: "read",
			cwd: "packages/core",
			filePath: "src/main.ts",
			startLine: 12,
			endLine: 48,
			lineRange: "L12-48",
			language: "typescript",
			contentPreview: "const a = 1;\nconst b = 2;",
		});

		// Trailing pipe formatter stripped on read command
		const pipedRead = normalizeToolOperations({
			name: "shell_command",
			input: { command: "nl -ba server/index.ts | sed -n '1,20p'" },
		})[0];
		expect(pipedRead).toMatchObject({
			commandKind: "read",
			filePath: "server/index.ts",
			startLine: 1,
			endLine: 20,
			lineRange: "L1-20",
			language: "typescript",
		});

		// rg search extraction + structured matches
		const rgCmd = normalizeToolOperations(
			{
				name: "exec_command",
				input: { cmd: "rg -n 'TODO' src" },
			},
			{
				text: "src/a.ts:10:  // TODO: fix\nsrc/b.ts:24:  // TODO: test\n",
			},
			{ harness: "codex", cwd: "/Users/alice/workspace" },
		)[0];
		expect(rgCmd).toMatchObject({
			commandKind: "search",
			query: "TODO",
			scope: "src",
			cwd: "~/workspace",
			matches: [
				{ filePath: "src/a.ts", line: 10, text: "// TODO: fix" },
				{ filePath: "src/b.ts", line: 24, text: "// TODO: test" },
			],
		});

		expect(
			normalizeToolOperations({
				name: "exec_command",
				input: { cmd: "fd '*.tsx' app" },
			})[0],
		).toMatchObject({
			commandKind: "list",
			query: "*.tsx",
			scope: "app",
		});

		expect(
			normalizeToolOperations({
				name: "exec_command",
				input: { cmd: "git status -sb" },
			})[0]?.commandKind,
		).toBe("git");
		expect(
			normalizeToolOperations({
				name: "exec_command",
				input: { cmd: "vite build" },
			})[0]?.commandKind,
		).toBe("build");
		expect(
			normalizeToolOperations({
				name: "exec_command",
				input: { cmd: "pytest tests/" },
			})[0]?.commandKind,
		).toBe("test");

		// 2. OpenCode <file>/<content> + colon line numbers stripped cleanly
		const openCodeRead = normalizeToolOperations(
			{
				name: "read",
				input: { filePath: "/Users/alice/repo/src/app.ts" },
			},
			{
				text: "<path>/Users/alice/repo/src/app.ts</path>\n<type>file</type>\n<content>\n42: const ok = true;\n43: return ok;\n\n(End of file - total 100 lines)\n</content>",
			},
		)[0];
		expect(openCodeRead).toMatchObject({
			verb: "read",
			filePath: "~/repo/src/app.ts",
			language: "typescript",
			startLine: 42,
			endLine: 43,
			lineRange: "L42-43",
			contentPreview: "const ok = true;\nreturn ok;",
		});

		// Claude/Goose arrow line numbers stripped cleanly, non-sequential YAML preserved
		const arrowRead = normalizeToolOperations(
			{
				name: "Read",
				input: { file_path: "/Users/alice/repo/src/main.rs" },
			},
			{
				text: '  10→fn main() {\n  11→    println!("hi");\n  12→}',
			},
		)[0];
		expect(arrowRead).toMatchObject({
			language: "rust",
			startLine: 10,
			endLine: 12,
			lineRange: "L10-12",
			contentPreview: 'fn main() {\n    println!("hi");\n}',
		});

		const yamlRead = normalizeToolOperations(
			{ name: "read_file", input: { Path: "config.yml" } },
			{ text: "1: first\n5: non-sequential" },
		)[0];
		expect(yamlRead?.contentPreview).toBe("1: first\n5: non-sequential");

		// 3. OpenCode grep grouped output + todowrite structured items
		const openCodeGrep = normalizeToolOperations(
			{ name: "grep", input: { pattern: "export", path: "/Users/alice/repo" } },
			{
				text: "Found 2 matches in 1 file\n/Users/alice/repo/src/a.ts:\n  Line 3: export const a = 1;\n  Line 9: export const b = 2;\n",
			},
		)[0];
		expect(openCodeGrep?.matches).toEqual([
			{ filePath: "~/repo/src/a.ts", line: 3, text: "export const a = 1;" },
			{ filePath: "~/repo/src/a.ts", line: 9, text: "export const b = 2;" },
		]);

		const todoOp = normalizeToolOperations({
			name: "todowrite",
			input: {
				todos: [
					{ id: "1", content: "Parse logs", status: "done", priority: "high" },
					{ id: "2", content: "Verify UI", status: "pending" },
				],
			},
		})[0];
		expect(todoOp).toMatchObject({
			verb: "todo",
			meta: "1/2",
			todos: [
				{
					id: "1",
					content: "Parse logs",
					status: "completed",
					priority: "high",
				},
				{ id: "2", content: "Verify UI", status: "pending" },
			],
		});

		// 4. Codex Move to + Cline SEARCH/REPLACE + Cline batch + Goose edit
		const movePatch = normalizeToolOperations({
			name: "apply_patch",
			input:
				"*** Begin Patch\n*** Update File: src/old.ts\n*** Move to: src/new.ts\n@@\n-a\n+b\n*** End Patch",
		})[0];
		expect(movePatch?.diff?.movePath).toBe("src/new.ts");
		expect(movePatch?.diff?.unifiedDiff).toContain("+++ b/src/new.ts");

		const clineEdit = normalizeToolOperations({
			name: "replace_in_file",
			input: {
				path: "/Users/alice/repo/index.ts",
				diff: "------- SEARCH\nconst x = 1;\n=======\nconst x = 2;\n+++++++ REPLACE",
			},
		})[0];
		expect(clineEdit).toMatchObject({
			verb: "edit",
			filePath: "~/repo/index.ts",
			language: "typescript",
			diff: { added: 1, removed: 1 },
		});
		expect(clineEdit?.diff?.unifiedDiff).toContain("-const x = 1;");
		expect(clineEdit?.diff?.unifiedDiff).toContain("+const x = 2;");

		const clineBatchRead = normalizeToolOperations({
			name: "read_files",
			input: { files: [{ path: "a.ts" }, { path: "b.py" }] },
		});
		expect(
			clineBatchRead.map((op) => [op.verb, op.filePath, op.language]),
		).toEqual([
			["read", "a.ts", "typescript"],
			["read", "b.py", "python"],
		]);

		const gooseEdit = normalizeToolOperations({
			name: "edit",
			input: {
				path: "/Users/alice/repo/lib.py",
				before: "x = 1",
				after: "x = 2",
			},
		})[0];
		expect(gooseEdit).toMatchObject({
			verb: "edit",
			filePath: "~/repo/lib.py",
			language: "python",
			diff: { added: 1, removed: 1 },
		});
		expect(gooseEdit?.diff?.unifiedDiff).toContain("+x = 2");
	});

	test("normalizes tool verbs and targets across all 21 new harnesses", () => {
		const cases: Array<[string, Record<string, unknown>, ToolVerb, string]> = [
			["fs_read", { path: "src/app.ts" }, "read", "src/app.ts"],
			[
				"fs_write",
				{ path: "src/out.ts", content: "export const a = 1;" },
				"write",
				"src/out.ts",
			],
			["fs_patch", { path: "src/app.ts" }, "edit", "src/app.ts"],
			["get_file_contents", { path: "Main.kt" }, "read", "Main.kt"],
			[
				"create_new_file",
				{ path: "New.kt", content: "fun x() {}" },
				"write",
				"New.kt",
			],
			[
				"str-replace-editor",
				{ command: "view", path: "src/db.ts" },
				"read",
				"src/db.ts",
			],
			["launch-process", { command: "bun test" }, "command", "bun test"],
			["read-process", { command: "ps aux" }, "command", "ps aux"],
			[
				"codebase-retrieval",
				{ information_request: "find auth middleware" },
				"search",
				"find auth middleware",
			],
			["execute_bash", { command: "cargo test" }, "command", "cargo test"],
			["run_shell_command", { command: "npm test" }, "command", "npm test"],
			[
				"code_execution",
				{ command: "node index.js" },
				"command",
				"node index.js",
			],
			["invoke_agent", { prompt: "Inspect logs" }, "subagent", "Inspect logs"],
			["sessions_spawn", { task_name: "Worker" }, "subagent", "Worker"],
			[
				"write_todos",
				{ todos: [{ id: "1", content: "Step 1", status: "pending" }] },
				"todo",
				"Step 1",
			],
			[
				"SetTodoList",
				{ todos: [{ id: "1", content: "Ship", status: "completed" }] },
				"todo",
				"Ship",
			],
			[
				"fetch_webpage",
				{ url: "https://example.org" },
				"fetchUrl",
				"https://example.org",
			],
			[
				"SearchWeb",
				{ query: "kimi web search" },
				"webSearch",
				"kimi web search",
			],
			[
				"net_fetch",
				{ url: "https://forge.dev" },
				"fetchUrl",
				"https://forge.dev",
			],
			["skill_manage", { name: "testing" }, "skill", "testing"],
			["ask_user", { question: "Proceed?" }, "question", "Proceed?"],
			[
				"followup",
				{ question: "Any preference?" },
				"question",
				"Any preference?",
			],
			["find_path", { path: "src", pattern: "*.ts" }, "find", "*.ts"],
			["file_edit_replace_string", { path: "app.tsx" }, "edit", "app.tsx"],
		];

		for (const [name, input, expectedVerb, expectedTarget] of cases) {
			const [op] = normalizeToolOperations({ name, input });
			expect(op?.verb).toBe(expectedVerb);
			expect(op?.target).toContain(expectedTarget);
		}
	});

	test("normalizes inter-agent message tools across harnesses without truncating at 400 chars", () => {
		const longReport = `## Audit Complete\n\n${"Detailed finding line.\n".repeat(30)}Final conclusion.`;
		expect(longReport.length).toBeGreaterThan(400);

		const antigravityMsg = normalizeToolOperations({
			name: "send_message",
			input: {
				Recipient: "parent-session-123",
				Message: longReport,
			},
		})[0];
		expect(antigravityMsg).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			target: "parent-session-123",
			subagent: {
				isMessage: true,
				recipient: "parent-session-123",
				message: longReport,
			},
		});
		expect(antigravityMsg?.meta).toBeTruthy();

		const postMsg = normalizeToolOperations({
			name: "post_message",
			input: {
				text: "@coordinator All checks passed.",
			},
		})[0];
		expect(postMsg).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			subagent: {
				isMessage: true,
				message: "@coordinator All checks passed.",
			},
		});

		const claudeMsg = normalizeToolOperations({
			name: "SendMessage",
			input: {
				to: "researcher-1",
				summary: "Share schema notes",
				message: "Use `sessionId` as the canonical key.",
			},
		})[0];
		expect(claudeMsg).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			target: "researcher-1",
			meta: "Share schema notes",
			subagent: {
				isMessage: true,
				recipient: "researcher-1",
				message: "Use `sessionId` as the canonical key.",
			},
		});

		const codexInput = normalizeToolOperations({
			name: "send_input",
			input: {
				id: "019f7924-118f-7911-b2ba-983804f056dc",
				message: "Focus on auth",
			},
		})[0];
		expect(codexInput).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			target: "019f7924-118f-7911-b2ba-983804f056dc",
			meta: "Focus on auth",
			subagent: {
				isMessage: true,
				recipient: "019f7924-118f-7911-b2ba-983804f056dc",
				sessionId: "019f7924-118f-7911-b2ba-983804f056dc",
				message: "Focus on auth",
				prompt: "Focus on auth",
			},
		});

		const agentReport = normalizeToolOperations({
			name: "agent_report",
			input: {
				recipient: "parent-0",
				report: "Verified 12 tests passing.",
			},
		})[0];
		expect(agentReport).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			target: "parent-0",
			subagent: {
				isMessage: true,
				recipient: "parent-0",
				message: "Verified 12 tests passing.",
			},
		});

		const fernetMsg = normalizeToolOperations({
			name: "send_message",
			input: {
				Recipient: "agent-secret",
				Message: `gAAAAAB${"x".repeat(48)}`,
			},
		})[0];
		expect(fernetMsg?.subagent?.isMessage).toBeUndefined();
		expect(fernetMsg?.subagent?.message).toBeUndefined();
	});

	test("normalizes subagent dispatch tools with full message while preserving spawn semantics", () => {
		const longPrompt = `## Assignment\n\n${"Detailed task requirement.\n".repeat(25)}Deliver report.`;
		expect(longPrompt.length).toBeGreaterThan(400);

		const invokeOp = normalizeToolOperations({
			name: "invoke_subagent",
			input: {
				Role: "Research Analyst",
				TypeName: "research",
				Prompt: longPrompt,
			},
		})[0];
		expect(invokeOp).toMatchObject({
			verb: "subagent",
			detailKind: "subagent",
			subagent: {
				role: "Research Analyst",
				type: "research",
				message: longPrompt,
			},
		});
		expect(invokeOp?.subagent?.isMessage).toBeUndefined();
		expect(invokeOp?.subagent?.prompt?.length).toBeLessThanOrEqual(400);

		const spawnOp = normalizeToolOperations({
			name: "spawn_agent",
			input: {
				agent_type: "explorer",
				message: longPrompt,
			},
		})[0];
		expect(spawnOp?.subagent?.message).toBe(longPrompt);
		expect(spawnOp?.subagent?.isMessage).toBeUndefined();

		const taskOp = normalizeToolOperations({
			name: "task",
			input: {
				subagent_type: "explore",
				description: "Scan files",
				prompt: "List all tests under tests/unit.",
			},
		})[0];
		expect(taskOp?.subagent?.message).toBe("List all tests under tests/unit.");
		expect(taskOp?.subagent?.isMessage).toBeUndefined();

		const swarmAddOp = normalizeToolOperations({
			name: "swarm",
			input: {
				action: "add",
				name: "worker-1",
				brief: "Refactor exporter tests.",
			},
		})[0];
		expect(swarmAddOp?.subagent?.message).toBe("Refactor exporter tests.");
		expect(swarmAddOp?.subagent?.isMessage).toBeUndefined();

		const swarmStatusOp = normalizeToolOperations({
			name: "swarm",
			input: {
				action: "status",
			},
		})[0];
		expect(swarmStatusOp?.subagent?.message).toBeUndefined();
		expect(swarmStatusOp?.subagent?.isMessage).toBeUndefined();
	});
});
