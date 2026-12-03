import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function seedKiroFixtures(homeDir: string): {
	cliJsonPath: string;
	ideMessagesPath: string;
	sqliteDbPath: string;
} {
	const kiroHome = path.join(homeDir, ".kiro");
	const cliDir = path.join(kiroHome, "sessions", "cli");
	mkdirSync(cliDir, { recursive: true });

	const cliJsonPath = path.join(cliDir, "kiro-cli-1.json");
	const cliJsonlPath = path.join(cliDir, "kiro-cli-1.jsonl");
	writeFileSync(
		cliJsonPath,
		JSON.stringify({
			session_id: "kiro-cli-1",
			cwd: "/Users/dev/kiro-cli-proj",
			title: "Fix Kiro CLI build",
			created_at: "2026-04-05T09:00:00.000Z",
			updated_at: "2026-04-05T09:01:00.000Z",
			session_state: {
				rts_model_state: {
					model_info: {
						model_id: "claude-sonnet-4-5-20250929",
					},
				},
				conversation_metadata: {
					user_turn_metadatas: [
						{
							input_token_count: 1400,
							output_token_count: 350,
							cache_read_input_token_count: 2000,
							cache_write_input_token_count: 250,
							end_timestamp: "2026-04-05T09:00:20.000Z",
							metering_usage: [{ value: 0.5, unit: "credit" }],
						},
						// Auto-agent zeroed turn — MUST NOT fabricate fake tokens!
						{
							model_id: "auto",
							input_token_count: 0,
							output_token_count: 0,
							cache_read_input_token_count: 0,
							cache_write_input_token_count: 0,
							user_prompt_length: 4000,
							assistant_response_length: 8000,
							end_timestamp: "2026-04-05T09:00:40.000Z",
						},
					],
				},
			},
		}),
	);
	writeFileSync(
		cliJsonlPath,
		[
			JSON.stringify({
				kind: "Prompt",
				data: {
					prompt: "Run Kiro build check",
					timestamp: "2026-04-05T09:00:05.000Z",
				},
			}),
			JSON.stringify({
				kind: "AssistantMessage",
				data: {
					content: "Running build script.",
					tool_uses: [
						{
							id: "kt-1",
							name: "execute_bash",
							args: { command: "cargo check" },
						},
					],
					timestamp: "2026-04-05T09:00:10.000Z",
				},
			}),
			JSON.stringify({
				kind: "ToolResults",
				data: {
					results: [
						{
							tool_use_id: "kt-1",
							name: "execute_bash",
							content: "Finished dev check",
						},
					],
					timestamp: "2026-04-05T09:00:15.000Z",
				},
			}),
		].join("\n"),
	);

	// IDE sess_* layout
	const ideSessDir = path.join(
		kiroHome,
		"sessions",
		"workspace-a",
		"sess_abc123",
	);
	mkdirSync(ideSessDir, { recursive: true });
	const ideMessagesPath = path.join(ideSessDir, "messages.jsonl");
	writeFileSync(
		path.join(ideSessDir, "session.json"),
		JSON.stringify({
			sessionId: "sess_abc123",
			workspaceDirectory: "/Users/dev/kiro-ide-proj",
			title: "IDE Kiro refactor",
			modelId: "claude-sonnet-4-5-20250929",
			dateCreated: "2026-04-05T10:00:00.000Z",
		}),
	);
	writeFileSync(
		ideMessagesPath,
		[
			JSON.stringify({
				type: "user",
				content: "Refactor config loader",
				timestamp: "2026-04-05T10:00:01.000Z",
			}),
			JSON.stringify({
				type: "assistant",
				content: "Refactored config loader.",
				inputTokens: 900,
				outputTokens: 210,
				timestamp: "2026-04-05T10:00:15.000Z",
			}),
		].join("\n"),
	);

	// CLI SQLite data.sqlite3 (macOS Application Support/kiro-cli)
	const sqliteDir = path.join(
		homeDir,
		"Library",
		"Application Support",
		"kiro-cli",
	);
	mkdirSync(sqliteDir, { recursive: true });
	const sqliteDbPath = path.join(sqliteDir, "data.sqlite3");
	const db = new Database(sqliteDbPath);
	db.run(`
		CREATE TABLE conversations_v2 (
			key TEXT NOT NULL,
			conversation_id TEXT NOT NULL,
			value TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			PRIMARY KEY (key, conversation_id)
		)
	`);

	db.prepare(
		"INSERT INTO conversations_v2 (key, conversation_id, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
	).run(
		"/Users/dev/kiro-sqlite-proj",
		"kiro-sql-1",
		JSON.stringify({
			conversation_id: "kiro-sql-1",
			model_id: "claude-sonnet-4-5-20250929",
			title: "SQLite session inspect",
			history: [
				{
					user: {
						content: { Prompt: { prompt: "Summarize main.rs" } },
						timestamp: "2026-04-05T11:00:00.000Z",
					},
					assistant: {
						Response: { content: "main.rs initializes the server." },
					},
					request_metadata: {
						model_id: "claude-sonnet-4-5-20250929",
						input_token_count: 650,
						output_token_count: 140,
						end_timestamp: "2026-04-05T11:00:05.000Z",
					},
				},
			],
		}),
		1775120000,
		1775120010,
	);

	db.prepare(
		"INSERT INTO conversations_v2 (key, conversation_id, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
	).run(
		"/Users/dev/kiro-auto-proj",
		"kiro-auto-zero",
		JSON.stringify({
			conversation_id: "kiro-auto-zero",
			model_id: "auto",
			title: "Zeroed Auto-agent run",
			history: [
				{
					user: {
						content: {
							Prompt: { prompt: "Auto prompt without token metering" },
						},
					},
					assistant: {
						Response: {
							content:
								"Very long response that must never fabricate fake tokens.",
						},
					},
					request_metadata: {
						model_id: "auto",
						input_token_count: 0,
						output_token_count: 0,
						user_prompt_length: 1200,
						assistant_response_length: 4800,
					},
				},
			],
		}),
		1775121000,
		1775121010,
	);

	db.close();
	return { cliJsonPath, ideMessagesPath, sqliteDbPath };
}
