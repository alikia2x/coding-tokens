import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

export function seedForgeDb(forgeDir: string): string {
	mkdirSync(forgeDir, { recursive: true });
	const dbPath = path.join(forgeDir, ".forge.db");
	const db = new Database(dbPath);

	db.run(`
		CREATE TABLE conversations (
			conversation_id TEXT PRIMARY KEY,
			title TEXT,
			workspace_id TEXT,
			context TEXT NOT NULL,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			metrics TEXT
		)
	`);

	const contextMain = {
		model: "claude-sonnet-4-5-20250929",
		messages: [
			{
				message: {
					text: {
						role: "system",
						content:
							"System prompt\n<current_working_directory>/Users/dev/forge-repo</current_working_directory>",
					},
				},
			},
			{
				message: {
					text: {
						role: "user",
						content: "Inspect the payment webhook handler.",
						timestamp: "2026-04-02T09:00:00.000Z",
					},
				},
			},
			{
				message: {
					text: {
						role: "assistant",
						model: "claude-sonnet-4-5-20250929",
						timestamp: "2026-04-02T09:00:05.000Z",
						content: "Checking webhook signature validation.",
						reasoning_details: [{ text: "Need to inspect Stripe HMAC check." }],
						tool_calls: [
							{
								call_id: "fc-1",
								name: "fs_read",
								arguments: JSON.stringify({ path: "src/webhook.ts" }),
							},
						],
					},
				},
				// Forge prompt_tokens.actual INCLUDES cached_tokens.actual (10000 total, 8000 cached => 2000 uncached)
				usage: {
					prompt_tokens: { actual: 10000 },
					completion_tokens: { actual: 350 },
					cached_tokens: { actual: 8000 },
					cost: 0.015,
				},
			},
			{
				message: {
					tool: {
						call_id: "fc-1",
						name: "fs_read",
						output: {
							values: [{ text: "verifySignature(req)" }],
						},
					},
				},
			},
			{
				message: {
					text: {
						role: "assistant",
						model: "claude-sonnet-4-5-20250929",
						timestamp: "2026-04-02T09:00:10.000Z",
						content: "Webhook signature validation looks solid.",
					},
				},
				usage: {
					prompt_tokens: { actual: 11000 },
					completion_tokens: { actual: 180 },
					cached_tokens: { actual: 9500 },
					cost: 0.009,
				},
			},
		],
	};

	const contextFallback = {
		model: "claude-haiku-4-5-20251001",
		messages: [
			{
				message: {
					text: {
						role: "user",
						content:
							"Check status\n<current_working_directory>/Users/dev/forge-metrics</current_working_directory>",
						timestamp: "2026-04-02T10:00:00.000Z",
					},
				},
			},
			{
				message: {
					text: {
						role: "assistant",
						content: "Status checked.",
						timestamp: "2026-04-02T10:00:04.000Z",
					},
				},
			},
		],
	};

	const ins = db.prepare(
		"INSERT INTO conversations (conversation_id, title, workspace_id, context, created_at, updated_at, metrics) VALUES (?, ?, ?, ?, ?, ?, ?)",
	);
	ins.run(
		"forge-conv-1",
		"Audit webhook handler",
		"ws-1",
		JSON.stringify(contextMain),
		"2026-04-02T09:00:00.000Z",
		"2026-04-02T09:00:10.000Z",
		// Must NOT double-count when item.usage exists
		JSON.stringify({ input_tokens: 99999, output_tokens: 99999, cost: 9.99 }),
	);
	ins.run(
		"forge-conv-metrics-only",
		"Quick status check",
		"ws-2",
		JSON.stringify(contextFallback),
		"2026-04-02T10:00:00.000Z",
		"2026-04-02T10:00:04.000Z",
		JSON.stringify({
			input_tokens: 4000,
			cached_input_tokens: 3000,
			output_tokens: 250,
			cost: 0.004,
		}),
	);

	db.close();
	return dbPath;
}
