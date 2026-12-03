import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";

export function seedZedDb(zedDataDir: string): string {
	const threadsDir = path.join(zedDataDir, "threads");
	mkdirSync(threadsDir, { recursive: true });
	const dbPath = path.join(threadsDir, "threads.db");
	const db = new Database(dbPath);

	db.run(`
		CREATE TABLE IF NOT EXISTS threads (
			id TEXT PRIMARY KEY,
			summary TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			data_type TEXT NOT NULL,
			data BLOB NOT NULL,
			parent_id TEXT
		)
	`);

	const mainThread = {
		version: "0.3.0",
		title: "Implement auth middleware",
		updated_at: "2026-04-01T10:15:00.000Z",
		imported: false,
		model: {
			provider: "anthropic",
			model: "claude-sonnet-4-5-20250929",
		},
		project_snapshot: {
			worktree_snapshots: [{ worktree_path: "/Users/dev/workspace/web-app" }],
		},
		request_token_usage: {
			"0": {
				input_tokens: 1500,
				output_tokens: 450,
				cache_read_input_tokens: 4000,
				cache_creation_input_tokens: 500,
			},
			"1": {
				input_tokens: 900,
				output_tokens: 300,
				cache_read_input_tokens: 5500,
				cache_creation_input_tokens: 0,
			},
		},
		cumulative_token_usage: {
			input_tokens: 2400,
			output_tokens: 750,
			cache_read_input_tokens: 9500,
			cache_creation_input_tokens: 500,
		},
		messages: [
			{
				User: {
					id: "u1",
					content: [{ Text: "Add JWT auth middleware to the router." }],
				},
			},
			{
				Agent: {
					content: [
						{ Thinking: { text: "Checking existing router middleware..." } },
						{
							ToolUse: {
								id: "tool-1",
								name: "read_file",
								input: { path: "src/router.ts" },
							},
						},
						{ Text: "Added auth middleware to src/router.ts." },
					],
					tool_results: {
						"tool-1": {
							tool_use_id: "tool-1",
							tool_name: "read_file",
							content: { Text: "export const router = [];" },
							is_error: false,
						},
					},
				},
			},
		],
	};

	const subagentThread = {
		version: "0.3.0",
		title: "Explore token verifier",
		updated_at: "2026-04-01T10:12:00.000Z",
		imported: false,
		parent_id: "zed-thread-main",
		subagent_context: {
			parent_thread_id: "zed-thread-main",
			depth: 1,
		},
		model: {
			provider: "anthropic",
			model: "claude-haiku-4-5-20251001",
		},
		worktree_path: "/Users/dev/workspace/web-app",
		cumulative_token_usage: {
			input_tokens: 600,
			output_tokens: 200,
			cache_read_input_tokens: 0,
			cache_creation_input_tokens: 0,
		},
		messages: [
			{
				User: {
					id: "su1",
					content: [{ Text: "Locate JWT utilities" }],
				},
			},
			{
				Agent: {
					content: [{ Text: "Found verifyJwt in src/jwt.ts." }],
					tool_results: {},
				},
			},
		],
	};

	const importedThread = {
		version: "0.3.0",
		title: "Imported Claude history",
		updated_at: "2026-04-01T08:00:00.000Z",
		imported: true,
		model: { provider: "anthropic", model: "claude-sonnet-4-5-20250929" },
		cumulative_token_usage: {
			input_tokens: 99999,
			output_tokens: 88888,
		},
		messages: [
			{ User: { id: "imp-1", content: [{ Text: "Imported prompt" }] } },
		],
	};

	const compressedMain = zstdCompressSync(
		Buffer.from(JSON.stringify(mainThread), "utf-8"),
	);
	const compressedSub = Buffer.from(JSON.stringify(subagentThread), "utf-8");
	const compressedImported = zstdCompressSync(
		Buffer.from(JSON.stringify(importedThread), "utf-8"),
	);

	const insert = db.prepare(
		"INSERT INTO threads (id, summary, updated_at, data_type, data, parent_id) VALUES (?, ?, ?, ?, ?, ?)",
	);
	insert.run(
		"zed-thread-main",
		"Implement auth middleware",
		"2026-04-01T10:15:00.000Z",
		"zstd",
		compressedMain,
		null,
	);
	insert.run(
		"zed-thread-sub",
		"Explore token verifier",
		"2026-04-01T10:12:00.000Z",
		"json",
		compressedSub,
		"zed-thread-main",
	);
	insert.run(
		"zed-thread-imported",
		"Imported Claude history",
		"2026-04-01T08:00:00.000Z",
		"zstd",
		compressedImported,
		null,
	);

	db.close();
	return dbPath;
}
