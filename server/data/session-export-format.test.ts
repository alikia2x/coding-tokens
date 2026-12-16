import { describe, expect, test } from "bun:test";
import type { SessionMeta } from "./catalog";
import {
	collectDescendantSubagentKeys,
	computeExportRelativePath,
	groupSubagentRelativePath,
	planBatchExportKeys,
} from "./session-export-format";

function makeMeta(
	sessionId: string,
	overrides: Partial<SessionMeta> = {},
): SessionMeta {
	return {
		key: `codex:${sessionId}`,
		harness: "codex",
		sessionId,
		title: `Session ${sessionId}`,
		cwd: "/workspace/alpha",
		startedAt: 1_770_000_000_000,
		isSubagent: false,
		isReview: false,
		hasTranscript: true,
		parentSessionId: null,
		source: null,
		...overrides,
	};
}

describe("session-export-format subagent planning and path grouping", () => {
	test("collectDescendantSubagentKeys traverses nested isSubagent descendants, excludes isReview, and guards cycles", () => {
		const catalog = new Map<string, SessionMeta>([
			["codex:root", makeMeta("root", { startedAt: 1000 })],
			[
				"codex:child-1",
				makeMeta("child-1", {
					isSubagent: true,
					parentSessionId: "root",
					startedAt: 2000,
				}),
			],
			[
				"codex:grandchild-1",
				makeMeta("grandchild-1", {
					isSubagent: true,
					parentSessionId: "child-1",
					startedAt: 3000,
				}),
			],
			[
				"codex:review-1",
				makeMeta("review-1", {
					isSubagent: true,
					isReview: true,
					parentSessionId: "root",
					startedAt: 2500,
				}),
			],
			[
				"codex:under-review",
				makeMeta("under-review", {
					isSubagent: true,
					parentSessionId: "review-1",
					startedAt: 2600,
				}),
			],
			[
				"codex:self-loop",
				makeMeta("self-loop", {
					isSubagent: true,
					parentSessionId: "self-loop",
					startedAt: 4000,
				}),
			],
			[
				"codex:cycle-a",
				makeMeta("cycle-a", {
					isSubagent: true,
					parentSessionId: "root",
					startedAt: 5000,
				}),
			],
			[
				"codex:cycle-b",
				makeMeta("cycle-b", {
					isSubagent: true,
					parentSessionId: "cycle-a",
					startedAt: 6000,
				}),
			],
		]);

		// Introduce cycle cycle-b -> cycle-a and root <- cycle-a
		catalog.set(
			"codex:cycle-a",
			makeMeta("cycle-a", {
				isSubagent: true,
				parentSessionId: "cycle-b",
				startedAt: 5000,
			}),
		);
		// Attach cycle-a under child-1 so root reaches cycle-a -> cycle-b -> cycle-a
		catalog.set(
			"codex:child-2",
			makeMeta("child-2", {
				isSubagent: true,
				parentSessionId: "root",
				startedAt: 500,
			}),
		);
		catalog.set(
			"codex:cycle-a",
			makeMeta("cycle-a", {
				isSubagent: true,
				parentSessionId: "child-2",
				startedAt: 5000,
			}),
		);
		catalog.set(
			"codex:cycle-back",
			makeMeta("cycle-back", {
				isSubagent: true,
				parentSessionId: "cycle-b",
				startedAt: 7000,
			}),
		);
		// Point root's child-2 back to cycle-back to test deeper cycle back-edge
		catalog.set(
			"codex:child-2-loop",
			makeMeta("child-2-loop", {
				isSubagent: true,
				parentSessionId: "cycle-back",
				startedAt: 8000,
			}),
		);

		const descendants = collectDescendantSubagentKeys("codex:root", catalog);
		expect(descendants).toEqual([
			"codex:child-2",
			"codex:child-1",
			"codex:cycle-a",
			"codex:grandchild-1",
			"codex:cycle-b",
			"codex:cycle-back",
			"codex:child-2-loop",
		]);
		expect(descendants).not.toContain("codex:review-1");
		expect(descendants).not.toContain("codex:under-review");

		// Direct self-cycle terminates immediately with no duplicates
		expect(collectDescendantSubagentKeys("codex:self-loop", catalog)).toEqual(
			[],
		);

		// Two-node mutual cycle terminates cleanly
		const mutual = new Map<string, SessionMeta>([
			[
				"codex:a",
				makeMeta("a", { isSubagent: true, parentSessionId: "b", startedAt: 1 }),
			],
			[
				"codex:b",
				makeMeta("b", { isSubagent: true, parentSessionId: "a", startedAt: 2 }),
			],
		]);
		expect(collectDescendantSubagentKeys("codex:a", mutual)).toEqual([
			"codex:b",
		]);
	});

	test("planBatchExportKeys expands, deduplicates child-before-parent selections, and breaks cycle ties deterministically", () => {
		const catalog = new Map<string, SessionMeta>([
			["codex:root", makeMeta("root", { startedAt: 1000 })],
			[
				"codex:child",
				makeMeta("child", {
					isSubagent: true,
					parentSessionId: "root",
					startedAt: 2000,
				}),
			],
			[
				"codex:grandchild",
				makeMeta("grandchild", {
					isSubagent: true,
					parentSessionId: "child",
					startedAt: 3000,
				}),
			],
			[
				"codex:review",
				makeMeta("review", {
					isSubagent: true,
					isReview: true,
					parentSessionId: "root",
					startedAt: 2500,
				}),
			],
			[
				"codex:cyc-1",
				makeMeta("cyc-1", {
					isSubagent: true,
					parentSessionId: "cyc-3",
					startedAt: 100,
				}),
			],
			[
				"codex:cyc-2",
				makeMeta("cyc-2", {
					isSubagent: true,
					parentSessionId: "cyc-1",
					startedAt: 200,
				}),
			],
			[
				"codex:cyc-3",
				makeMeta("cyc-3", {
					isSubagent: true,
					parentSessionId: "cyc-2",
					startedAt: 300,
				}),
			],
		]);

		// Default (includeSubagents = false) keeps only requested keys without expansion
		expect(
			planBatchExportKeys(
				["codex:root", "codex:root", "codex:review"],
				catalog,
				false,
			),
		).toEqual([
			{ key: "codex:root", parentRootKey: null },
			{ key: "codex:review", parentRootKey: null },
		]);

		// Selecting [child, root] promotes root and emits child & grandchild once under root
		expect(
			planBatchExportKeys(["codex:child", "codex:root"], catalog, true),
		).toEqual([
			{ key: "codex:root", parentRootKey: null },
			{ key: "codex:child", parentRootKey: "codex:root" },
			{ key: "codex:grandchild", parentRootKey: "codex:root" },
		]);

		// Cycle selected in batch keeps the first selected node as root and deduplicates the rest
		expect(
			planBatchExportKeys(
				["codex:cyc-2", "codex:cyc-3", "codex:cyc-1"],
				catalog,
				true,
			),
		).toEqual([
			{ key: "codex:cyc-2", parentRootKey: null },
			{ key: "codex:cyc-3", parentRootKey: "codex:cyc-2" },
			{ key: "codex:cyc-1", parentRootKey: "codex:cyc-2" },
		]);
	});

	test("groupSubagentRelativePath keeps subagents under subagents/ next to parent across organizations", () => {
		const parentMeta = makeMeta("parent-12345678", {
			harness: "codex",
			title: "Parent Task",
			cwd: "/workspace/alpha",
			startedAt: Date.UTC(2026, 2, 15, 10, 0, 0),
		});
		const subMeta = makeMeta("sub-87654321", {
			harness: "codex",
			title: "Explorer",
			cwd: "/workspace/other",
			startedAt: Date.UTC(2026, 2, 16, 10, 0, 0),
			isSubagent: true,
			parentSessionId: parentMeta.sessionId,
		});

		const flatParent = computeExportRelativePath(parentMeta, [], {
			organization: "flat",
		});
		const flatChild = computeExportRelativePath(subMeta, [], {
			organization: "flat",
		});
		expect(groupSubagentRelativePath(".", flatChild)).toBe(
			"subagents/Explorer-87654321.md",
		);
		expect(flatParent).toBe("Parent-Task-12345678.md");

		const dateParent = computeExportRelativePath(parentMeta, [], {
			organization: "date",
		});
		const dateChild = computeExportRelativePath(subMeta, [], {
			organization: "date",
		});
		expect(
			groupSubagentRelativePath(dateParent.replace(/\/[^/]+$/u, ""), dateChild),
		).toMatch(/^\d{4}\/\d{2}\/\d{2}\/subagents\/Explorer-87654321\.md$/u);

		const projectParent = computeExportRelativePath(parentMeta, [], {
			organization: "project",
		});
		expect(
			groupSubagentRelativePath(
				projectParent.replace(/\/[^/]+$/u, ""),
				dateChild,
			),
		).toBe("alpha/subagents/Explorer-87654321.md");

		const customParent = computeExportRelativePath(parentMeta, [], {
			organization: "custom",
			pathTemplate: "{harness}/{project}/{title}-{id}.md",
		});
		expect(
			groupSubagentRelativePath(
				customParent.replace(/\/[^/]+$/u, ""),
				dateChild,
			),
		).toBe("codex/alpha/subagents/Explorer-87654321.md");
	});
});
