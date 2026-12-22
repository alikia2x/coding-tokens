import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { matchesTextQuery, parseSearchQuery } from "@shared/search";
import { extractSnippet } from "../../../server/data/search";
import {
	filterSessionByTurnRange,
	renderSessionMarkdown,
} from "../../../src/exporter";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import {
	extractHarnessSearchTexts,
	extractSearchText,
	filterTranscriptSessions,
	selectItemsForDetail,
	type TranscriptItem,
	type TranscriptSession,
} from "../../../src/transcripts";

describe("Services: Transcript Services, Snippets & Search (Feature 9)", () => {
	const sampleItems: TranscriptItem[] = [
		{
			id: "item-1",
			order: 1,
			turnId: "turn-1",
			role: "user",
			kind: "message",
			phase: "unknown",
			text: "Please refactor the database storage module to use WAL mode.",
			timestamp: 1700000001000,
		},
		{
			id: "item-2",
			order: 2,
			turnId: "turn-1",
			role: "assistant",
			kind: "message",
			phase: "intermediate",
			text: "I will inspect the existing database schema first.",
			timestamp: 1700000002000,
		},
		{
			id: "item-3",
			order: 3,
			turnId: "turn-1",
			role: "tool",
			kind: "tool_call",
			phase: "unknown",
			name: "read_file",
			input: { path: "server/data/database.ts" },
			timestamp: 1700000003000,
		},
		{
			id: "item-4",
			order: 4,
			turnId: "turn-1",
			role: "tool",
			kind: "tool_result",
			phase: "unknown",
			name: "read_file",
			output: "export function openStoreDatabase() { ... }",
			timestamp: 1700000004000,
		},
		{
			id: "item-5",
			order: 5,
			turnId: "turn-1",
			role: "assistant",
			kind: "message",
			phase: "final",
			text: "The database module has been updated to use SQLite WAL mode and atomic transactions.",
			timestamp: 1700000005000,
		},
	];

	const sampleSession: TranscriptSession = {
		harness: "codex",
		sessionId: "session-transcript-1",
		title: "Refactor Database Module",
		cwd: "/Users/dev/coding-tokens",
		startedAt: 1700000001000,
		items: sampleItems,
		usageRecords: [
			{
				harness: "codex",
				sessionId: "session-transcript-1",
				messageId: "item-5",
				cwd: "/Users/dev/coding-tokens",
				model: "GPT-4o",
				timestamp: 1700000005000,
				inputTokens: 1500,
				outputTokens: 600,
				cacheReadTokens: 300,
				cacheWriteTokens: 100,
				reasoningTokens: 0,
				costUsd: 0.015,
				costEstimated: false,
			},
		],
	};

	// =========================================================================
	// Tier 1: Happy Path Tests
	// =========================================================================

	test("F9-T1-01: Search snippet extraction with centered context around term", () => {
		const body =
			"This is an introductory paragraph describing the architecture. We then proceed to refactor the database storage subsystem to use WAL mode. Finally we run comprehensive verification tests.";
		const snippet = extractSnippet(body, ["refactor"], 60);

		expect(snippet).toBeDefined();
		expect(snippet).toContain("refactor");
		// Check leading and trailing ellipsis when centered inside text
		expect(snippet?.startsWith("…")).toBe(true);
		expect(snippet?.endsWith("…")).toBe(true);
	});

	test("F9-T1-02: extractHarnessSearchTexts aggregates searchable text map from harness sources", () => {
		const isolatedHome = mkdtempSync(
			path.join(os.tmpdir(), "ct-search-texts-"),
		);
		try {
			const codexSessionsDir = path.join(
				isolatedHome,
				".codex",
				"sessions",
				"2026",
				"03",
				"01",
			);
			mkdirSync(codexSessionsDir, { recursive: true });
			writeFileSync(
				path.join(
					codexSessionsDir,
					"rollout-2026-03-01T10-00-00-codex-search-1.jsonl",
				),
				[
					JSON.stringify({
						type: "session_meta",
						timestamp: "2026-03-01T10:00:00.000Z",
						payload: {
							id: "codex-search-1",
							timestamp: "2026-03-01T10:00:00.000Z",
							cwd: "/workspace/search-test",
						},
					}),
					JSON.stringify({
						type: "response_item",
						timestamp: "2026-03-01T10:00:01.000Z",
						payload: {
							type: "message",
							role: "user",
							content: [
								{
									type: "input_text",
									text: "Verify hermetic search indexing.",
								},
							],
						},
					}),
					JSON.stringify({
						type: "response_item",
						timestamp: "2026-03-01T10:00:02.000Z",
						payload: {
							type: "message",
							role: "assistant",
							content: [
								{
									type: "output_text",
									text: "Search indexing uses isolated fixture data.",
								},
							],
						},
					}),
				].join("\n"),
				"utf8",
			);

			const mockPaths = new DefaultPlatformPathService(
				new MockOsEnvProvider({ platform: "darwin", home: isolatedHome }),
			);
			const searchMap = extractHarnessSearchTexts("codex", mockPaths);
			expect(searchMap).toBeInstanceOf(Map);
			expect(searchMap.get("codex-search-1")).toContain(
				"Verify hermetic search indexing.",
			);
			expect(searchMap.get("codex-search-1")).toContain(
				"Search indexing uses isolated fixture data.",
			);

			const emptyHome = mkdtempSync(path.join(os.tmpdir(), "ct-search-empty-"));
			try {
				const emptyPaths = new DefaultPlatformPathService(
					new MockOsEnvProvider({ platform: "darwin", home: emptyHome }),
				);
				expect(extractHarnessSearchTexts("codex", emptyPaths).size).toBe(0);
			} finally {
				rmSync(emptyHome, { recursive: true, force: true });
			}
		} finally {
			rmSync(isolatedHome, { recursive: true, force: true });
		}
	});

	test("F9-T1-03: filterTranscriptSessions filters by harness, cwd and date ranges", () => {
		const filteredHarness = filterTranscriptSessions([sampleSession], {
			harnesses: new Set(["codex"]),
		});
		expect(filteredHarness.length).toBe(1);

		const excludedHarness = filterTranscriptSessions([sampleSession], {
			harnesses: new Set(["dsh"]),
		});
		expect(excludedHarness.length).toBe(0);

		const filteredProject = filterTranscriptSessions([sampleSession], {
			harnesses: new Set(["codex"]),
			projects: new Set(["/Users/dev/coding-tokens"]),
		});
		expect(filteredProject.length).toBe(1);
	});

	test("F9-T1-04: renderSessionMarkdown renders markdown with headers and token stats", () => {
		const markdown = renderSessionMarkdown(sampleSession, {
			detail: "chat",
			includeTimestamps: true,
			includeTokenStats: true,
		});

		expect(markdown).toBeDefined();
		expect(typeof markdown).toBe("string");
		expect(markdown).not.toContain("generated by harness-token-usage");
		expect(markdown).toContain("# Refactor Database Module");
		expect(markdown).toContain("Token Usage:");
		expect(markdown).toContain("Please refactor the database storage module");
		expect(markdown).toContain("The database module has been updated");

		const defaultMarkdown = renderSessionMarkdown(sampleSession, {
			detail: "chat",
		});
		expect(defaultMarkdown).not.toContain("Token Usage:");
	});

	// =========================================================================
	// Tier 2: Boundary, Detail Hierarchy & Edge Cases
	// =========================================================================

	test("F9-T2-01: Detail level hierarchy filtering verification", () => {
		// user_only: includes only user messages
		const mdUserOnly = renderSessionMarkdown(sampleSession, {
			detail: "user_only",
		});
		expect(mdUserOnly).toContain("Please refactor the database storage module");
		expect(mdUserOnly).not.toContain(
			"I will inspect the existing database schema first",
		);
		expect(mdUserOnly).not.toContain("read_file");

		// chat_compact: includes user and final assistant message (omits commentary and tools)
		const mdCompact = renderSessionMarkdown(sampleSession, {
			detail: "chat_compact",
		});
		expect(mdCompact).toContain("Please refactor the database storage module");
		expect(mdCompact).toContain("The database module has been updated");
		expect(mdCompact).not.toContain(
			"I will inspect the existing database schema first",
		);
		expect(mdCompact).not.toContain("read_file");

		// chat: includes user and all assistant messages (omits tools)
		const mdChat = renderSessionMarkdown(sampleSession, {
			detail: "chat",
		});
		expect(mdChat).toContain("Please refactor the database storage module");
		expect(mdChat).toContain(
			"I will inspect the existing database schema first",
		);
		expect(mdChat).toContain("The database module has been updated");
		expect(mdChat).not.toContain("read_file");

		// chat_tools: includes user, assistant messages and inline tool calls without results
		const mdTools = renderSessionMarkdown(sampleSession, {
			detail: "chat_tools",
		});
		expect(mdTools).toContain("Please refactor the database storage module");
		expect(mdTools).toContain("[TOOL read_file]");
		expect(mdTools).not.toContain("[TOOL RESULT");
		expect(mdTools).not.toContain("Schema validated.");
		expect(mdTools).not.toContain("[TOOLS]");

		// agent: includes tool calls and results inline
		const mdAgent = renderSessionMarkdown(sampleSession, {
			detail: "agent",
		});
		expect(mdAgent).toContain("read_file");
	});

	test("F9-T2-05: chat_compact fallback, agent_full system/other, paired result names, and token attribution", () => {
		const mixedSession: TranscriptSession = {
			harness: "continue",
			sessionId: "sess-mixed-1",
			cwd: "/workspace/app",
			startedAt: 1700000000000,
			title: "Continue Mixed Phases",
			usageRecords: [
				{
					harness: "continue",
					sessionId: "sess-mixed-1",
					messageId: "tok-99",
					turnId: "999",
					isSubagent: false,
					cwd: "/workspace/app",
					model: "gpt-4o",
					timestamp: null,
					inputTokens: 400,
					outputTokens: 80,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					reasoningTokens: 0,
					costUsd: 0.01,
					costEstimated: false,
				},
			],
			items: [
				{
					id: "sys-1",
					order: 0,
					turnId: "1",
					role: "system",
					kind: "other",
					phase: "unknown",
					text: "You are a helpful coding assistant.",
					timestamp: null,
				},
				{
					id: "usr-1",
					order: 1,
					turnId: "1",
					role: "user",
					kind: "message",
					phase: "unknown",
					text: "Explain this function",
					timestamp: null,
				},
				{
					id: "asst-1",
					order: 2,
					turnId: "1",
					role: "assistant",
					kind: "message",
					phase: "intermediate",
					text: "Let me inspect the file first.",
					timestamp: null,
				},
				{
					id: "reason-1",
					order: 2.5,
					turnId: "1",
					role: "assistant",
					kind: "reasoning",
					phase: "intermediate",
					text: "Checking file structure\nComparing symbols",
					timestamp: null,
				},
				{
					id: "call-1",
					order: 3,
					turnId: "1",
					role: "tool",
					kind: "tool_call",
					phase: "intermediate",
					name: "exec",
					input: { command: "ls" },
					toolCallId: "c1",
					category: "command",
					timestamp: null,
				},
				{
					id: "res-1",
					order: 4,
					turnId: "1",
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					name: "tool",
					output: { output: "file.ts", metadata: { exit_code: 0 } },
					toolCallId: "c1",
					status: "completed",
					timestamp: null,
				},
				{
					id: "asst-2",
					order: 5,
					turnId: "1",
					role: "assistant",
					kind: "message",
					phase: "unknown",
					text: "The function parses CLI flags.",
					timestamp: null,
				},
			],
		};

		// chat_compact falls back to the closing unknown message instead of dropping all replies
		const compact = renderSessionMarkdown(mixedSession, {
			detail: "chat_compact",
			includeTokenStats: true,
		});
		expect(compact).toContain("[USER]: Explain this function");
		expect(compact).toContain(
			"[ASSISTANT] (gpt-4o: 400 input, 80 output, 1 request): The function parses CLI flags.",
		);
		expect(compact).not.toContain("Let me inspect the file first.");
		expect(compact).not.toContain("[REASONING]");

		// agent pairs result tool name, renders reasoning cleanly, and unwraps output
		const agentMd = renderSessionMarkdown(mixedSession, { detail: "agent" });
		expect(agentMd).toContain(
			"[REASONING]:\n> Checking file structure\n> Comparing symbols",
		);
		expect(agentMd).toContain("[TOOL RESULT exec] completed");
		expect(agentMd).toContain("file.ts");
		expect(agentMd).not.toContain("[SYSTEM]");

		// agent_full includes system/developer/other events and reasoning
		const fullMd = renderSessionMarkdown(mixedSession, {
			detail: "agent_full",
		});
		expect(fullMd).toContain("[SYSTEM]: You are a helpful coding assistant.");
		expect(fullMd).toContain("[REASONING]:\n> Checking file structure");
		expect(fullMd).toContain("[TOOL RESULT exec] completed");
	});

	test("F9-T2-02: Full-text search negative keyword filtering and phrase matching", () => {
		const text = "Refactoring the storage layer for performance and security";

		// Positive term match
		const q1 = parseSearchQuery("storage performance");
		expect(matchesTextQuery(q1, [text])).toBe(true);

		// Negative keyword filtering: excludes when negative term present
		const q2 = parseSearchQuery("storage -deprecated");
		expect(matchesTextQuery(q2, [text])).toBe(true);

		const q3 = parseSearchQuery("storage -security");
		expect(matchesTextQuery(q3, [text])).toBe(false);

		// Quoted phrase matching
		const q4 = parseSearchQuery('"storage layer"');
		expect(matchesTextQuery(q4, [text])).toBe(true);

		const q5 = parseSearchQuery('"database layer"');
		expect(matchesTextQuery(q5, [text])).toBe(false);
	});

	test("F9-T2-03: extractSnippet boundary cases", () => {
		// Empty body or empty terms
		expect(extractSnippet("", ["test"])).toBeNull();
		expect(extractSnippet("some text", [])).toBeNull();
		expect(extractSnippet(undefined, ["test"])).toBeNull();

		// Term not found
		expect(extractSnippet("hello world", ["nonexistent"])).toBeNull();

		// Term at very start of text (no leading ellipsis)
		const startSnippet = extractSnippet(
			"Keyword at the very beginning of line",
			["Keyword"],
			30,
		);
		expect(startSnippet?.startsWith("…")).toBe(false);
		expect(startSnippet?.startsWith("Keyword")).toBe(true);

		// Term at very end of text (no trailing ellipsis)
		const endSnippet = extractSnippet(
			"Text ending with target",
			["target"],
			30,
		);
		expect(endSnippet?.endsWith("…")).toBe(false);
		expect(endSnippet?.endsWith("target")).toBe(true);
	});

	test("F9-T2-04: renderSessionMarkdown returns null when session has no matching items", () => {
		const emptySession: TranscriptSession = {
			harness: "codex",
			sessionId: "empty-session",
			cwd: null,
			startedAt: null,
			items: [],
		};

		const result = renderSessionMarkdown(emptySession, {
			detail: "chat",
		});
		expect(result).toBeNull();
	});
	test("extractSearchText extracts text across user and assistant messages", () => {
		const text = extractSearchText(sampleSession);
		expect(text).toContain("Please refactor the database storage module");
		expect(text).toContain("SQLite WAL mode and atomic transactions.");
	});

	test("renderSessionMarkdown formats structured quotes uniformly across harnesses", () => {
		const quotedSession: TranscriptSession = {
			harness: "opencode",
			sessionId: "sess-quotes-1",
			cwd: "/repo",
			startedAt: 1_780_000_000_000,
			title: "Quote Export Check",
			items: [
				{
					id: "u1",
					order: 0,
					turnId: "1",
					role: "user",
					kind: "message",
					phase: "unknown",
					text: "fallback text",
					segments: [
						{
							type: "quote",
							quote: {
								kind: "file",
								filePath: "src/index.ts",
								startLine: 12,
								endLine: 14,
								text: "const x = 1;\nconst y = 2;",
								comment: "Simplify this block",
							},
						},
						{
							type: "quote",
							quote: {
								kind: "quote",
								text: "Earlier assistant summary",
								comment: "Is this accurate?",
							},
						},
						{
							type: "quote",
							quote: {
								kind: "side_question",
								label: "Side question: Scope",
								text: "Check edge cases",
							},
						},
						{ type: "text", text: "Please update both." },
					],
					timestamp: 1_780_000_000_000,
				},
			],
		};

		const md = renderSessionMarkdown(quotedSession, {
			detail: "chat",
			includeTimestamps: false,
		});
		expect(md).toBe(
			[
				"# Quote Export Check",
				"",
				"[USER]:",
				"> **File** `src/index.ts#L12-14`",
				">",
				"> ```typescript",
				"> const x = 1;",
				"> const y = 2;",
				"> ```",
				"",
				"Simplify this block",
				"",
				"> Earlier assistant summary",
				"",
				"Is this accurate?",
				"",
				"> **Side question: Scope**",
				">",
				"> Check edge cases",
				"",
				"Please update both.",
				"",
			].join("\n"),
		);
	});

	test("renderSessionMarkdown retains per-message token stats for subagent sessions while excluding foreign subagent records", () => {
		const subagentSession: TranscriptSession = {
			harness: "codex",
			sessionId: "subagent-sess-1",
			cwd: "/Users/dev/coding-tokens",
			startedAt: 1700000010000,
			title: "Explorer Subagent",
			isSubagent: true,
			parentSessionId: "parent-sess-1",
			items: [
				{
					id: "sub-u1",
					order: 0,
					turnId: "turn-1",
					role: "user",
					kind: "message",
					phase: "unknown",
					text: "Inspect exporter token attribution.",
					timestamp: 1700000010000,
				},
				{
					id: "sub-a1",
					order: 1,
					turnId: "turn-1",
					role: "assistant",
					kind: "message",
					phase: "final",
					text: "Found the subagent record filter.",
					timestamp: 1700000012000,
				},
			],
			usageRecords: [
				{
					harness: "codex",
					sessionId: "subagent-sess-1",
					messageId: "sub-a1",
					turnId: "turn-1",
					isSubagent: true,
					parentSessionId: "parent-sess-1",
					cwd: "/Users/dev/coding-tokens",
					model: "GPT-4o",
					timestamp: 1700000012000,
					inputTokens: 800,
					outputTokens: 200,
					cacheReadTokens: 100,
					cacheWriteTokens: 0,
					reasoningTokens: 0,
					costUsd: 0.004,
					costEstimated: false,
				},
				{
					harness: "codex",
					sessionId: "grandchild-sess-2",
					messageId: "gc-a1",
					turnId: "turn-1",
					isSubagent: true,
					parentSessionId: "subagent-sess-1",
					cwd: "/Users/dev/coding-tokens",
					model: "GPT-4o",
					timestamp: 1700000012500,
					inputTokens: 9999,
					outputTokens: 9999,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					reasoningTokens: 0,
					costUsd: 0.5,
					costEstimated: false,
				},
			],
		};

		const subMd = renderSessionMarkdown(subagentSession, {
			detail: "chat",
			includeTimestamps: false,
			includeTokenStats: true,
		});
		expect(subMd).toContain("Token Usage:");
		expect(subMd).toContain(
			"[ASSISTANT] (GPT-4o: 800 input, 200 output, 100 cache read, 1 request):",
		);
		expect(subMd).not.toContain("9,999 input");

		const parentWithInlineSidechain: TranscriptSession = {
			...sampleSession,
			isSubagent: false,
			usageRecords: [
				...(sampleSession.usageRecords ?? []),
				{
					harness: "codex",
					sessionId: sampleSession.sessionId,
					messageId: "item-2",
					turnId: "turn-1",
					isSubagent: true,
					cwd: "/Users/dev/coding-tokens",
					model: "GPT-4o",
					timestamp: 1700000002000,
					inputTokens: 777,
					outputTokens: 88,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					reasoningTokens: 0,
					costUsd: 0.002,
					costEstimated: false,
				},
			],
		};
		const parentMd = renderSessionMarkdown(parentWithInlineSidechain, {
			detail: "chat",
			includeTimestamps: false,
			includeTokenStats: true,
		});
		expect(parentMd).not.toContain("777 input");
		expect(parentMd).toContain("1,500 input, 600 output");
	});

	test("filterSessionByTurnRange orders turns by earliest item.order, handles usage-only turns, and filters tokens/markdown", () => {
		const multiTurnSession: TranscriptSession = {
			harness: "codex",
			sessionId: "sess-turns-1",
			cwd: "/workspace/demo",
			startedAt: 1700000000000,
			title: "Turn Range Test",
			// Intentionally out-of-order array to verify earliest item.order turn ordering
			items: [
				{
					id: "m2-a",
					order: 3,
					turnId: "turn-b",
					role: "assistant",
					kind: "message",
					phase: "final",
					text: "Second reply",
					timestamp: 1700000022000,
				},
				{
					id: "m1-u",
					order: 0,
					turnId: "turn-a",
					role: "user",
					kind: "message",
					phase: "unknown",
					text: "First prompt",
					timestamp: 1700000010000,
				},
				{
					id: "m2-u",
					order: 2,
					turnId: "turn-b",
					role: "user",
					kind: "message",
					phase: "unknown",
					text: "Second prompt",
					timestamp: 1700000020000,
				},
				{
					id: "m1-a",
					order: 1,
					turnId: "turn-a",
					role: "assistant",
					kind: "message",
					phase: "final",
					text: "First reply",
					timestamp: 1700000012000,
				},
				{
					id: "m3-u",
					order: 4,
					turnId: "turn-c",
					role: "user",
					kind: "message",
					phase: "unknown",
					text: "Third prompt",
					timestamp: 1700000030000,
				},
				{
					id: "m3-a",
					order: 5,
					turnId: "turn-c",
					role: "assistant",
					kind: "message",
					phase: "final",
					text: "Third reply",
					timestamp: 1700000032000,
				},
			],
			usageRecords: [
				{
					harness: "codex",
					sessionId: "sess-turns-1",
					messageId: "m1-a",
					turnId: "turn-a",
					isSubagent: false,
					cwd: "/workspace/demo",
					model: "gpt-5",
					timestamp: 1700000012000,
					inputTokens: 100,
					outputTokens: 20,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					reasoningTokens: 0,
					costUsd: 0.001,
					costEstimated: false,
				},
				{
					harness: "codex",
					sessionId: "sess-turns-1",
					messageId: "m2-a",
					isSubagent: false,
					cwd: "/workspace/demo",
					model: "gpt-5",
					// No turnId on record: attributed to turn-b via timestamp
					timestamp: 1700000022000,
					inputTokens: 250,
					outputTokens: 50,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					reasoningTokens: 0,
					costUsd: 0.002,
					costEstimated: false,
				},
				{
					harness: "codex",
					sessionId: "sess-turns-1",
					messageId: "m3-a",
					turnId: "turn-c",
					isSubagent: false,
					cwd: "/workspace/demo",
					model: "gpt-5",
					timestamp: 1700000032000,
					inputTokens: 400,
					outputTokens: 80,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					reasoningTokens: 0,
					costUsd: 0.003,
					costEstimated: false,
				},
				{
					harness: "codex",
					sessionId: "sess-turns-1",
					messageId: "usage-only-rec",
					turnId: "turn-usage-only",
					isSubagent: false,
					cwd: "/workspace/demo",
					model: "gpt-5",
					timestamp: null,
					inputTokens: 900,
					outputTokens: 100,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					reasoningTokens: 0,
					costUsd: 0.005,
					costEstimated: false,
				},
			],
		};

		const ranged = filterSessionByTurnRange(multiTurnSession, {
			start: 2,
			end: 2,
		});
		expect(ranged.totalTurns).toBe(4);
		expect(ranged.start).toBe(2);
		expect(ranged.end).toBe(2);
		expect(ranged.session.items.map((i) => i.id)).toEqual(["m2-u", "m2-a"]);
		expect(ranged.session.usageRecords?.map((r) => r.messageId)).toEqual([
			"m2-a",
		]);
		expect(ranged.minTimestamp).toBe(1700000020000);
		expect(ranged.maxTimestamp).toBe(1700000022000);

		const usageOnly = filterSessionByTurnRange(multiTurnSession, {
			start: 4,
			end: 4,
		});
		expect(usageOnly.totalTurns).toBe(4);
		expect(usageOnly.session.items).toEqual([]);
		expect(usageOnly.session.usageRecords?.map((r) => r.messageId)).toEqual([
			"usage-only-rec",
		]);

		const openEnded = filterSessionByTurnRange(multiTurnSession, {
			start: 2,
			end: 99,
		});
		expect(openEnded.start).toBe(2);
		expect(openEnded.end).toBe(4);

		const outOfRange = filterSessionByTurnRange(multiTurnSession, {
			start: 10,
			end: 12,
		});
		expect(outOfRange.session.items).toEqual([]);
		expect(outOfRange.session.usageRecords).toEqual([]);

		const md = renderSessionMarkdown(multiTurnSession, {
			detail: "chat",
			includeTimestamps: false,
			includeTokenStats: true,
			turnStart: 2,
			turnEnd: 3,
		});
		expect(md).toContain("Turns: 2-3 / 4");
		expect(md).toContain("Token Usage: 650 input, 130 output, 2 requests");
		expect(md).toContain("Second prompt");
		expect(md).toContain("Third reply");
		expect(md).not.toContain("First prompt");
		expect(md).not.toContain("900 input");

		const fullMd = renderSessionMarkdown(multiTurnSession, {
			detail: "chat",
			includeTimestamps: false,
		});
		expect(fullMd).not.toContain("Turns:");

		expect(
			renderSessionMarkdown(multiTurnSession, {
				detail: "chat",
				turnStart: 4,
				turnEnd: 4,
			}),
		).toBeNull();
	});

	test("selectItemsForDetail and renderSessionMarkdown handle standalone includeReasoning across all detail levels", () => {
		const sessionWithReasoning: TranscriptSession = {
			harness: "codex",
			sessionId: "sess-reasoning-toggle",
			cwd: "/workspace/demo",
			startedAt: 1700000000000,
			title: "Reasoning Toggle",
			items: [
				{
					id: "sys-0",
					order: 0,
					turnId: "t1",
					role: "system",
					kind: "other",
					phase: "unknown",
					text: "System note",
					timestamp: null,
				},
				{
					id: "u-1",
					order: 1,
					turnId: "t1",
					role: "user",
					kind: "message",
					phase: "unknown",
					text: "Solve this problem",
					timestamp: null,
				},
				{
					id: "r-empty",
					order: 2,
					turnId: "t1",
					role: "assistant",
					kind: "reasoning",
					phase: "intermediate",
					text: "   ",
					timestamp: null,
				},
				{
					id: "r-1",
					order: 3,
					turnId: "t1",
					role: "assistant",
					kind: "reasoning",
					phase: "intermediate",
					text: "First internal thought",
					timestamp: null,
				},
				{
					id: "a-mid",
					order: 4,
					turnId: "t1",
					role: "assistant",
					kind: "message",
					phase: "intermediate",
					text: "Checking details",
					timestamp: null,
				},
				{
					id: "tc-1",
					order: 5,
					turnId: "t1",
					role: "tool",
					kind: "tool_call",
					phase: "intermediate",
					name: "exec",
					input: { command: "echo hi" },
					toolCallId: "c1",
					category: "command",
					timestamp: null,
				},
				{
					id: "tr-1",
					order: 6,
					turnId: "t1",
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					name: "exec",
					output: "hi",
					toolCallId: "c1",
					timestamp: null,
				},
				{
					id: "a-final",
					order: 7,
					turnId: "t1",
					role: "assistant",
					kind: "message",
					phase: "final",
					text: "Final answer",
					timestamp: null,
				},
			],
		};

		const allLevels = [
			"user_only",
			"chat_compact",
			"chat",
			"chat_tools",
			"agent",
			"agent_full",
		] as const;

		// undefined preserves existing detail-level defaults
		for (const level of allLevels) {
			const ids = selectItemsForDetail(sessionWithReasoning, level).map(
				(item) => item.id,
			);
			const expectReasoning = level === "agent" || level === "agent_full";
			expect(ids.includes("r-1")).toBe(expectReasoning);
			expect(ids.includes("r-empty")).toBe(false);
		}

		// includeReasoning: true includes non-empty reasoning across EVERY detail level in order
		for (const level of allLevels) {
			const selected = selectItemsForDetail(sessionWithReasoning, level, {
				includeReasoning: true,
			});
			expect(selected.some((item) => item.id === "r-1")).toBe(true);
			expect(selected.some((item) => item.id === "r-empty")).toBe(false);
			const orders = selected.map((item) => item.order);
			expect(orders).toEqual([...orders].sort((a, b) => a - b));
		}

		// includeReasoning: false excludes reasoning across EVERY detail level
		for (const level of allLevels) {
			const selected = selectItemsForDetail(sessionWithReasoning, level, {
				includeReasoning: false,
			});
			expect(selected.some((item) => item.kind === "reasoning")).toBe(false);
		}

		// Markdown rendering respects includeReasoning override
		const chatWithReasoning = renderSessionMarkdown(sessionWithReasoning, {
			detail: "chat",
			includeReasoning: true,
		});
		expect(chatWithReasoning).toContain(
			"[REASONING]:\n> First internal thought",
		);
		expect(chatWithReasoning).not.toContain("[TOOL exec]");

		const userOnlyWithReasoning = renderSessionMarkdown(sessionWithReasoning, {
			detail: "user_only",
			includeReasoning: true,
		});
		expect(userOnlyWithReasoning).toContain("[USER]: Solve this problem");
		expect(userOnlyWithReasoning).toContain(
			"[REASONING]:\n> First internal thought",
		);
		expect(userOnlyWithReasoning).not.toContain("Final answer");

		const agentWithoutReasoning = renderSessionMarkdown(sessionWithReasoning, {
			detail: "agent",
			includeReasoning: false,
		});
		expect(agentWithoutReasoning).not.toContain("[REASONING]");
		expect(agentWithoutReasoning).toContain("[TOOL exec]");

		const fullWithoutReasoning = renderSessionMarkdown(sessionWithReasoning, {
			detail: "agent_full",
			includeReasoning: false,
		});
		expect(fullWithoutReasoning).not.toContain("[REASONING]");
		expect(fullWithoutReasoning).toContain("[SYSTEM]: System note");
	});

	test("selectItemsForDetail and renderSessionMarkdown handle inter-agent messages across harnesses and detail levels", () => {
		const longReport = `## Final Report\n\n${"Finding line with full detail.\n".repeat(80)}End of report.`;
		expect(longReport.length).toBeGreaterThan(2_000);

		const antigravitySub: TranscriptSession = {
			harness: "antigravity",
			sessionId: "sub-ag-1",
			cwd: "/workspace/demo",
			startedAt: 1_760_000_000_000,
			isSubagent: true,
			parentSessionId: "parent-ag-0",
			title: "Subagent: Auditor",
			items: [
				{
					id: "u-1",
					order: 0,
					turnId: "1",
					role: "user",
					kind: "message",
					phase: "unknown",
					text: "Audit the exporter",
					timestamp: 1_760_000_001_000,
				},
				{
					id: "a-mid",
					order: 1,
					turnId: "1",
					role: "assistant",
					kind: "message",
					phase: "intermediate",
					text: "Sending report back to parent.",
					timestamp: 1_760_000_002_000,
				},
				{
					id: "tc-send",
					order: 2,
					turnId: "1",
					role: "tool",
					kind: "tool_call",
					phase: "intermediate",
					name: "send_message",
					input: {
						Recipient: "parent-ag-0",
						Message: longReport,
					},
					toolCallId: "tc-send",
					category: "other",
					status: "completed",
					timestamp: 1_760_000_003_000,
				},
				{
					id: "tr-send",
					order: 3,
					turnId: "1",
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					name: "send_message",
					output: "Message sent",
					text: "Message sent",
					toolCallId: "tc-send",
					status: "completed",
					timestamp: 1_760_000_003_500,
				},
				{
					id: "a-final",
					order: 4,
					turnId: "1",
					role: "assistant",
					kind: "message",
					phase: "final",
					text: "Done.",
					timestamp: 1_760_000_004_000,
				},
			],
		};

		// Default (includeAgentMessages unset/false): omitted in user_only, chat_compact, chat
		for (const level of ["user_only", "chat_compact", "chat"] as const) {
			const selected = selectItemsForDetail(antigravitySub, level);
			expect(selected.some((item) => item.id === "tc-send")).toBe(false);
		}

		// With includeAgentMessages: true: included in chat_compact and chat, still omitted in user_only
		expect(
			selectItemsForDetail(antigravitySub, "user_only", {
				includeAgentMessages: true,
			}).some((item) => item.id === "tc-send"),
		).toBe(false);
		for (const level of ["chat_compact", "chat"] as const) {
			const md = renderSessionMarkdown(antigravitySub, {
				detail: level,
				includeTimestamps: false,
				includeAgentMessages: true,
			});
			expect(md).toContain("[TOOL send_message] -> `parent-ag-0`");
			expect(md).toContain(longReport);
			expect(md).not.toContain("output shortened");
			expect(md).not.toContain("[TOOL RESULT");
		}

		// Always exported in full Markdown at chat_tools, agent, agent_full even when includeAgentMessages is false
		for (const level of ["chat_tools", "agent", "agent_full"] as const) {
			const md = renderSessionMarkdown(antigravitySub, {
				detail: level,
				includeTimestamps: false,
				includeAgentMessages: false,
			});
			const expectedHeader =
				level === "chat_tools"
					? "[TOOL send_message] -> `parent-ag-0`"
					: "[TOOL send_message] -> `parent-ag-0` completed";
			expect(md).toContain(expectedHeader);
			expect(md).toContain(longReport);
			expect(md).not.toContain("output shortened");
		}

		// Claude SendMessage & Codex send_input share the same readable export format
		const crossHarness: TranscriptSession = {
			harness: "claude",
			sessionId: "sess-cross-1",
			cwd: "/workspace/demo",
			startedAt: 1_760_000_000_000,
			items: [
				{
					id: "tc-claude",
					order: 0,
					turnId: "1",
					role: "tool",
					kind: "tool_call",
					phase: "intermediate",
					name: "SendMessage",
					input: { to: "worker-b", message: "Check the **diff** carefully." },
					toolCallId: "tc-claude",
					category: "other",
					timestamp: 1_760_000_001_000,
				},
				{
					id: "tc-codex",
					order: 1,
					turnId: "1",
					role: "tool",
					kind: "tool_call",
					phase: "intermediate",
					name: "send_input",
					input: { id: "codex-child-9", message: "Run the unit tests next." },
					toolCallId: "tc-codex",
					category: "other",
					timestamp: 1_760_000_002_000,
				},
			],
		};

		const crossMd = renderSessionMarkdown(crossHarness, {
			detail: "chat",
			includeTimestamps: false,
			includeAgentMessages: true,
		});
		expect(crossMd).toContain(
			"[TOOL SendMessage] -> `worker-b`\n\nCheck the **diff** carefully.",
		);
		expect(crossMd).toContain(
			"[TOOL send_input] -> `codex-child-9`\n\nRun the unit tests next.",
		);
	});

	test("selectItemsForDetail and renderSessionMarkdown export dispatch prompts and incoming agent messages", () => {
		const longBrief = `## Task Brief\n\n${"Inspect module details carefully.\n".repeat(30)}Return concise summary.`;
		expect(longBrief.length).toBeGreaterThan(400);

		const parentSession: TranscriptSession = {
			harness: "antigravity",
			sessionId: "parent-dispatch-1",
			cwd: "/workspace/demo",
			startedAt: 1_760_000_000_000,
			items: [
				{
					id: "u-1",
					order: 0,
					turnId: "1",
					role: "user",
					kind: "message",
					phase: "unknown",
					text: "Delegate the audit.",
					timestamp: 1_760_000_001_000,
				},
				{
					id: "tc-invoke",
					order: 1,
					turnId: "1",
					role: "tool",
					kind: "tool_call",
					phase: "intermediate",
					name: "invoke_subagent",
					input: {
						Role: "Auditor",
						TypeName: "research",
						Prompt: longBrief,
					},
					toolCallId: "tc-invoke",
					category: "other",
					status: "completed",
					timestamp: 1_760_000_002_000,
				},
				{
					id: "tc-task",
					order: 2,
					turnId: "1",
					role: "tool",
					kind: "tool_call",
					phase: "intermediate",
					name: "task",
					input: {
						subagent_type: "explore",
						prompt: "Find all export tests.",
					},
					toolCallId: "tc-task",
					category: "other",
					timestamp: 1_760_000_002_500,
				},
				{
					id: "tc-swarm-status",
					order: 3,
					turnId: "1",
					role: "tool",
					kind: "tool_call",
					phase: "intermediate",
					name: "swarm",
					input: { action: "status" },
					toolCallId: "tc-swarm-status",
					category: "other",
					timestamp: 1_760_000_002_800,
				},
				{
					id: "ag-incoming-1",
					order: 4,
					turnId: "1",
					role: "system",
					kind: "other",
					phase: "unknown",
					name: "agent_message",
					input: { sender: "sub-auditor-1", message: "Audit passed." },
					text: "Audit passed.",
					timestamp: 1_760_000_003_000,
				},
				{
					id: "a-final",
					order: 5,
					turnId: "1",
					role: "assistant",
					kind: "message",
					phase: "final",
					text: "All done.",
					timestamp: 1_760_000_004_000,
				},
			],
		};

		// Off by default in chat / chat_compact
		for (const level of ["user_only", "chat_compact", "chat"] as const) {
			const selected = selectItemsForDetail(parentSession, level);
			expect(selected.some((i) => i.id === "tc-invoke")).toBe(false);
			expect(selected.some((i) => i.id === "ag-incoming-1")).toBe(false);
		}

		// Enabled in chat_compact and chat with includeAgentMessages: true
		for (const level of ["chat_compact", "chat"] as const) {
			const md = renderSessionMarkdown(parentSession, {
				detail: level,
				includeTimestamps: false,
				includeAgentMessages: true,
			});
			expect(md).toContain("[TOOL invoke_subagent] -> `Auditor`");
			expect(md).toContain(longBrief);
			expect(md).toContain(
				"[TOOL task] -> `explore`\n\nFind all export tests.",
			);
			expect(md).toContain(
				"[AGENT MESSAGE <- `sub-auditor-1`]\n\nAudit passed.",
			);
			expect(md).not.toContain("[TOOL swarm]");
		}

		// Always exported in full at chat_tools, agent, agent_full
		for (const level of ["chat_tools", "agent", "agent_full"] as const) {
			const md = renderSessionMarkdown(parentSession, {
				detail: level,
				includeTimestamps: false,
				includeAgentMessages: false,
			});
			expect(md).toContain(longBrief);
			expect(md).toContain(
				"[AGENT MESSAGE <- `sub-auditor-1`]\n\nAudit passed.",
			);
		}
	});
});
