import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function seedAugmentFixtures(augmentHome: string): {
	sessionPath: string;
} {
	const sessionsDir = path.join(augmentHome, "sessions");
	mkdirSync(sessionsDir, { recursive: true });

	const sessionPath = path.join(sessionsDir, "aug-sess-1.json");
	writeFileSync(
		sessionPath,
		JSON.stringify({
			sessionId: "aug-sess-1",
			created: "2026-04-07T08:00:00.000Z",
			modified: "2026-04-07T08:05:00.000Z",
			cwd: "/Users/dev/augment-repo",
			agentState: {
				modelId: "claude-sonnet-4-5-20250929",
			},
			chatHistory: [
				{
					sequenceId: 1,
					completed: true,
					startedAt: "2026-04-07T08:00:05.000Z",
					finishedAt: "2026-04-07T08:00:25.000Z",
					exchange: {
						model_id: "claude-sonnet-4-5-20250929",
						request_id: "req-1",
						request_message: "Refactor database index builder",
						response_nodes: [
							// Streamed intermediate usage — superseded by last non-empty token_usage
							{
								type: 0,
								content: "Inspecting schema...",
								token_usage: {
									input_tokens: 500,
									output_tokens: 40,
									cache_read_input_tokens: 1000,
									cache_creation_input_tokens: 0,
								},
							},
							{
								type: 5,
								tool_use: {
									id: "at-1",
									tool_name: "view",
									input: { path: "src/index.ts" },
								},
							},
							// Final authoritative token_usage where input_tokens (1200) is ALREADY uncached (< cache_read 6000)
							{
								type: 0,
								content: "Refactored index builder cleanly.",
								subAgentCostUsd: 9.99,
								token_usage: {
									input_tokens: 1200,
									output_tokens: 380,
									cache_read_input_tokens: 6000,
									cache_creation_input_tokens: 400,
								},
							},
						],
					},
				},
				{
					sequenceId: 2,
					// Incomplete / aborted turn — MUST be gated out even with partial token_usage!
					completed: false,
					startedAt: "2026-04-07T08:01:00.000Z",
					exchange: {
						model_id: "claude-sonnet-4-5-20250929",
						request_id: "req-2",
						request_message: "Aborted follow-up",
						response_nodes: [
							{
								type: 0,
								content: "Partial...",
								token_usage: {
									input_tokens: 9999,
									output_tokens: 8888,
									cache_read_input_tokens: 0,
									cache_creation_input_tokens: 0,
								},
							},
						],
					},
				},
			],
		}),
	);

	return { sessionPath };
}
