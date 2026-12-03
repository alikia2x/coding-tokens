import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function seedJunieFixtures(junieHome: string): { eventsPath: string } {
	const sessionDir = path.join(
		junieHome,
		"sessions",
		"session-260406-120000-001",
	);
	mkdirSync(sessionDir, { recursive: true });

	writeFileSync(
		path.join(sessionDir, "summary.json"),
		JSON.stringify({
			projectDir: "/Users/dev/junie-kotlin-app",
			taskName: "Add Kotlin coroutine retry",
		}),
	);

	const usageLine = JSON.stringify({
		kind: "SessionA2uxEvent",
		timestampMs: 1775130010000,
		event: {
			agentEvent: {
				kind: "LlmResponseMetadataEvent",
				agent: { name: "Junie" },
				modelUsage: [
					{
						model: "claude-sonnet-4-5-20250929",
						provider: "anthropic",
						inputTokens: 1600,
						outputTokens: 320,
						cacheInputTokens: 4200,
						cacheCreateTokens: 300,
						reasoningTokens: 80,
						cost: 0.021,
						time: 2500,
					},
				],
			},
		},
	});

	const eventsPath = path.join(sessionDir, "events.jsonl");
	writeFileSync(
		eventsPath,
		[
			JSON.stringify({
				kind: "SessionTitleSetEvent",
				name: "Add Kotlin coroutine retry",
				timestampMs: 1775130001000,
			}),
			// Legitimate prompt mentioning skipped snapshot name must NOT be dropped
			JSON.stringify({
				kind: "UserPromptEvent",
				presentablePrompt:
					"Fix handling of AgentStateUpdatedEvent in retry helper.",
				timestampMs: 1775130002000,
			}),
			// State-only snapshots MUST be skipped
			JSON.stringify({
				kind: "AgentStateUpdatedEvent",
				timestampMs: 1775130003000,
				state: { largeSnapshot: true },
			}),
			JSON.stringify({
				kind: "SessionA2uxEvent",
				timestampMs: 1775130004000,
				event: {
					agentEvent: {
						kind: "AgentPatchCreatedEvent",
						patch: "diff --git ...",
					},
				},
			}),
			usageLine,
			// Byte-replayed identical line — MUST NOT double-count!
			usageLine,
			JSON.stringify({
				kind: "SessionA2uxEvent",
				timestampMs: 1775130012000,
				event: {
					agentEvent: {
						kind: "ResultBlockUpdatedEvent",
						stepId: "step-1",
						result: "Added exponential backoff retry helper.",
					},
				},
			}),
		].join("\n"),
	);

	return { eventsPath };
}
