import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function seedFactoryFixtures(factoryHome: string): {
	parentJsonl: string;
	parentSettings: string;
	childJsonl: string;
	childSettings: string;
} {
	const projectDir = path.join(
		factoryHome,
		"sessions",
		"-Users-dev-factory-app",
	);
	mkdirSync(projectDir, { recursive: true });

	const parentId = "fac-parent-1001";
	const childId = "fac-child-2002";

	const parentJsonl = path.join(projectDir, `${parentId}.jsonl`);
	const parentSettings = path.join(projectDir, `${parentId}.settings.json`);
	const childJsonl = path.join(projectDir, `${childId}.jsonl`);
	const childSettings = path.join(projectDir, `${childId}.settings.json`);

	writeFileSync(
		parentJsonl,
		[
			JSON.stringify({
				type: "session_start",
				id: parentId,
				title: "Build GraphQL resolver",
				cwd: "/Users/dev/factory-app",
				timestamp: "2026-04-03T11:00:00.000Z",
			}),
			JSON.stringify({
				type: "message",
				timestamp: "2026-04-03T11:00:02.000Z",
				message: {
					role: "user",
					visibility: "llm_only",
					content: [{ type: "text", text: "Internal injected prompt" }],
				},
			}),
			JSON.stringify({
				type: "message",
				timestamp: "2026-04-03T11:00:03.000Z",
				message: {
					role: "user",
					content: [
						{
							type: "text",
							text: "<system-reminder>Context note</system-reminder>\nAdd user resolver.",
						},
					],
				},
			}),
			JSON.stringify({
				type: "message",
				timestamp: "2026-04-03T11:00:10.000Z",
				message: {
					role: "assistant",
					modelId: "custom:Claude-Sonnet-4-[Anthropic]",
					content: [
						{ type: "thinking", thinking: "Inspecting schema..." },
						{
							type: "tool_use",
							id: "ft-1",
							name: "Edit",
							input: { file_path: "schema.graphql" },
						},
						{ type: "text", text: "Added the user query resolver." },
					],
				},
			}),
		].join("\n"),
	);

	writeFileSync(
		parentSettings,
		JSON.stringify({
			model: "auto",
			effectiveFactoryRouterModel: {
				modelId: "custom:Claude-Sonnet-4.5-[Anthropic]",
			},
			providerLock: "factory",
			tokenUsage: {
				inputTokens: 1800,
				outputTokens: 400,
				cacheCreationTokens: 500,
				cacheReadTokens: 6000,
				thinkingTokens: 100,
			},
			childInclusiveTokenUsageBySessionId: {
				[childId]: {
					inputTokens: 700,
					outputTokens: 200,
					cacheCreationTokens: 0,
					cacheReadTokens: 1200,
					thinkingTokens: 50,
				},
			},
		}),
	);

	writeFileSync(
		childJsonl,
		[
			JSON.stringify({
				type: "session_start",
				id: childId,
				title: "Subagent schema lookup",
				cwd: "/Users/dev/factory-app",
				callingSessionId: parentId,
				timestamp: "2026-04-03T11:00:05.000Z",
			}),
			JSON.stringify({
				type: "message",
				timestamp: "2026-04-03T11:00:06.000Z",
				message: {
					role: "user",
					content: [{ type: "text", text: "Find GraphQL types." }],
				},
			}),
			JSON.stringify({
				type: "message",
				timestamp: "2026-04-03T11:00:08.000Z",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "Found User and Post types." }],
				},
			}),
		].join("\n"),
	);

	// Duplicate child settings that MUST NOT double-count when parent covers child!
	writeFileSync(
		childSettings,
		JSON.stringify({
			model: "claude-haiku-4-5-20251001",
			tokenUsage: {
				inputTokens: 700,
				outputTokens: 200,
				cacheCreationTokens: 0,
				cacheReadTokens: 1200,
				thinkingTokens: 50,
			},
		}),
	);

	return { parentJsonl, parentSettings, childJsonl, childSettings };
}
