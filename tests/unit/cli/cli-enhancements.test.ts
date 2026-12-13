import { describe, expect, test } from "bun:test";
import type {
	DetailItem,
	SessionDetailPayload,
	UsageTotals,
} from "../../../shared/types";
import {
	CliUsageError,
	parseTurnRange,
	wantsJsonOutput,
} from "../../../src/cli/args";
import { filterShowItems } from "../../../src/cli/commands/sessions";

function makeTotals(overrides: Partial<UsageTotals> = {}): UsageTotals {
	return {
		sessions: 1,
		messages: 1,
		requests: 1,
		inputTokens: 0,
		outputTokens: 0,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		reasoningTokens: 0,
		costUsd: 0,
		estimatedRequests: 0,
		unpricedRequests: 0,
		...overrides,
	};
}

function makeItem(
	id: string,
	turnId: string,
	overrides: Partial<DetailItem> = {},
): DetailItem {
	return {
		id,
		order: Number(id.replace(/\D/gu, "")) || 0,
		turnId,
		role: "assistant",
		kind: "message",
		phase: "final",
		text: `message ${id}`,
		name: null,
		inputText: null,
		outputText: null,
		toolCallId: null,
		category: null,
		status: null,
		timestamp: 1_700_000_000_000,
		truncated: false,
		...overrides,
	};
}

function makePayload(items: DetailItem[]): SessionDetailPayload {
	return {
		summary: {
			key: "codex:s1",
			harness: "codex",
			sessionId: "s1",
			title: "Test Session",
			projectName: "demo",
			cwd: "/workspace/demo",
			models: ["gpt-5"],
			startedAt: 1_700_000_000_000,
			lastActivityAt: 1_700_000_010_000,
			durationMs: 10_000,
			isSubagent: false,
			isReview: false,
			hasTranscript: true,
			totals: makeTotals({
				inputTokens: 10,
				outputTokens: 20,
				costUsd: 0.01,
			}),
		},
		stats: {
			turns: 3,
			toolCalls: 1,
			commandCalls: 1,
			readCalls: 0,
			writeCalls: 0,
			otherCalls: 0,
			models: [],
		},
		level: "agent",
		items,
		turns: [
			{
				id: "t1",
				index: 0,
				startedAt: null,
				endedAt: null,
				requests: 1,
				totals: makeTotals(),
				models: [],
			},
			{
				id: "t2",
				index: 1,
				startedAt: null,
				endedAt: null,
				requests: 1,
				totals: makeTotals(),
				models: [],
			},
			{
				id: "t3",
				index: 2,
				startedAt: null,
				endedAt: null,
				requests: 1,
				totals: makeTotals(),
				models: [],
			},
		],
		totalItems: items.length,
		truncated: false,
		warnings: [],
	};
}

describe("CLI argument helpers", () => {
	test("parseTurnRange parses single and open/closed turn intervals", () => {
		expect(parseTurnRange("3")).toEqual({ start: 3, end: 3 });
		expect(parseTurnRange("2..5")).toEqual({ start: 2, end: 5 });
		expect(parseTurnRange("3..")).toEqual({ start: 3, end: null });
		expect(parseTurnRange("..4")).toEqual({ start: null, end: 4 });
	});

	test("parseTurnRange rejects zero, empty, reversed, or malformed specs", () => {
		for (const bad of ["0", "0..2", "..", "5..2", "abc"]) {
			expect(() => parseTurnRange(bad)).toThrow(CliUsageError);
		}
	});

	test("wantsJsonOutput detects -f / --format json flags and stops at --", () => {
		expect(wantsJsonOutput(["--format", "json"])).toBe(true);
		expect(wantsJsonOutput(["--format=json"])).toBe(true);
		expect(wantsJsonOutput(["-f", "json"])).toBe(true);
		expect(wantsJsonOutput(["-f=json"])).toBe(true);
		expect(wantsJsonOutput(["--format", "table"])).toBe(false);
		expect(wantsJsonOutput(["search", "foo", "--", "-f", "json"])).toBe(false);
	});
});

describe("filterShowItems", () => {
	const items: DetailItem[] = [
		makeItem("1", "t1", { role: "user", kind: "message", text: "Check bug" }),
		makeItem("2", "t1", {
			role: "assistant",
			kind: "reasoning",
			text: "Inspecting logs first",
		}),
		makeItem("3", "t2", {
			role: "assistant",
			kind: "tool_call",
			name: "bash",
			text: null,
			inputText: "bun test",
		}),
		makeItem("4", "t2", {
			role: "tool",
			kind: "tool_result",
			name: "bash",
			status: "error",
			text: null,
			outputText: "Timeout error while running suite",
		}),
		makeItem("5", "t3", {
			role: "assistant",
			kind: "message",
			text: "Fixed the timeout configuration and re-ran tests.",
		}),
	];
	const payload = makePayload(items);

	test("slices turns via --turns and --tail", () => {
		const ranged = filterShowItems(payload, { turns: { start: 2, end: 2 } });
		expect(ranged.items.map((item) => item.id)).toEqual(["3", "4"]);

		const tailed = filterShowItems(payload, { tail: 1 });
		expect(tailed.items.map((item) => item.id)).toEqual(["5"]);
	});

	test("filters by --only categories including errors and tools", () => {
		const errorsOnly = filterShowItems(payload, { only: ["errors"] });
		expect(errorsOnly.items.map((item) => item.id)).toEqual(["4"]);

		const userAndTools = filterShowItems(payload, {
			only: ["user", "tools"],
		});
		expect(userAndTools.items.map((item) => item.id)).toEqual(["1", "3", "4"]);
	});

	test("applies --match with --context neighbor expansion", () => {
		const matched = filterShowItems(payload, {
			match: "timeout",
			context: 1,
		});
		expect(matched.items.map((item) => item.id)).toEqual(["3", "4", "5"]);
	});

	test("enforces --max-chars budget and truncates oversized single item", () => {
		const budgeted = filterShowItems(payload, { maxChars: 35 });
		expect(budgeted.items.map((item) => item.id)).toEqual(["1", "2"]);
		expect(budgeted.omittedByBudget).toBe(3);

		const fifthItem = items[4];
		if (!fifthItem) throw new Error("expected fifth item");
		const tight = filterShowItems(makePayload([fifthItem]), { maxChars: 20 });
		expect(tight.items).toHaveLength(1);
		expect(tight.items[0]?.truncated).toBe(true);
		expect(tight.items[0]?.text?.length).toBeLessThanOrEqual(20);
	});
});
