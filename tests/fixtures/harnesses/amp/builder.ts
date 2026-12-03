import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function seedAmpFixtures(ampDataDir: string): { threadPath: string } {
	const threadsDir = path.join(ampDataDir, "threads");
	mkdirSync(threadsDir, { recursive: true });

	const threadPath = path.join(threadsDir, "T-amp-101.json");
	writeFileSync(
		threadPath,
		JSON.stringify({
			id: "T-amp-101",
			created: 1775070000000,
			title: "Add Amp rate limiter",
			env: {
				initial: {
					trees: [
						{
							displayName: "amp-service",
							uri: "file:///Users/dev/amp-service",
						},
					],
				},
			},
			messages: [
				{
					role: "user",
					messageId: 1,
					content: [{ type: "text", text: "Implement token bucket limiter." }],
				},
				{
					role: "assistant",
					messageId: 2,
					usage: {
						model: "claude-sonnet-4-5-20250929",
						inputTokens: 1500,
						outputTokens: 320,
						cacheReadInputTokens: 4000,
						cacheCreationInputTokens: 600,
						credits: 0.019,
						timestamp: "2026-04-04T08:00:10.000Z",
					},
					content: [
						{ type: "thinking", thinking: "Designing leaky bucket..." },
						{
							type: "tool_use",
							id: "tu-amp-1",
							name: "Bash",
							input: { command: "bun test" },
						},
						{ type: "text", text: "Implemented token bucket rate limiter." },
					],
				},
				{
					role: "user",
					messageId: 3,
					content: [
						{
							type: "tool_result",
							toolUseID: "tu-amp-1",
							run: {
								status: "done",
								result: "5 passed",
							},
						},
					],
				},
			],
			usageLedger: {
				events: [
					// Matches messageId 2 — MUST NOT double-count!
					{
						timestamp: "2026-04-04T08:00:10.000Z",
						model: "claude-sonnet-4-5-20250929",
						credits: 0.019,
						toMessageId: 2,
						tokens: {
							input: 1500,
							output: 320,
							cacheReadInputTokens: 4000,
							cacheCreationInputTokens: 600,
						},
					},
					// Separate auxiliary oracle ledger event without message entry — MUST be kept!
					{
						timestamp: "2026-04-04T08:00:25.000Z",
						model: "gpt-5",
						credits: 0.011,
						toMessageId: 99,
						tokens: {
							input: 800,
							output: 200,
							cacheReadInputTokens: 1000,
							cacheCreationInputTokens: 0,
						},
					},
				],
			},
		}),
	);

	return { threadPath };
}
