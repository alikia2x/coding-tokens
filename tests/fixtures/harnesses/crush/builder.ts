import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function seedCrushFixtures(crushDataDir: string): {
	projectsJsonPath: string;
	dbPath: string;
} {
	const projectDir = path.join(crushDataDir, "project-alpha");
	mkdirSync(projectDir, { recursive: true });

	const projectsJsonPath = path.join(crushDataDir, "projects.json");
	writeFileSync(
		projectsJsonPath,
		JSON.stringify({
			projects: [
				{
					path: "/Users/dev/workspace/crush-app",
					data_dir: projectDir,
				},
			],
		}),
	);

	const dbPath = path.join(projectDir, "crush.db");
	const db = new Database(dbPath);

	db.run(`
		CREATE TABLE sessions (
			id TEXT PRIMARY KEY,
			parent_session_id TEXT,
			title TEXT NOT NULL,
			message_count INTEGER NOT NULL DEFAULT 0,
			prompt_tokens INTEGER NOT NULL DEFAULT 0,
			completion_tokens INTEGER NOT NULL DEFAULT 0,
			cost REAL NOT NULL DEFAULT 0.0,
			updated_at INTEGER NOT NULL,
			created_at INTEGER NOT NULL,
			summary_message_id TEXT
		)
	`);

	db.run(`
		CREATE TABLE messages (
			id TEXT PRIMARY KEY,
			session_id TEXT NOT NULL,
			role TEXT NOT NULL,
			parts TEXT NOT NULL DEFAULT '[]',
			model TEXT,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			finished_at INTEGER,
			provider TEXT
		)
	`);

	const insertSession = db.prepare(
		"INSERT INTO sessions (id, parent_session_id, title, message_count, prompt_tokens, completion_tokens, cost, updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
	);
	// Root session rolls up subagent costs into sessions.cost
	insertSession.run(
		"crush-root-1",
		null,
		"Refactor database pool",
		3,
		8200,
		1400,
		0.0875,
		1775038500,
		1775038000,
	);
	// Child subagent session — its cost is already rolled up into root!
	insertSession.run(
		"crush-sub-1",
		"crush-root-1",
		"Inspect connection leak",
		2,
		2100,
		350,
		0.022,
		1775038200,
		1775038100,
	);

	const insertMsg = db.prepare(
		"INSERT INTO messages (id, session_id, role, parts, model, created_at, updated_at, finished_at, provider) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
	);
	insertMsg.run(
		"msg-1",
		"crush-root-1",
		"user",
		JSON.stringify([
			{ type: "text", data: { text: "Refactor the connection pool." } },
		]),
		null,
		1775038010,
		1775038010,
		1775038010,
		null,
	);
	insertMsg.run(
		"msg-2",
		"crush-root-1",
		"assistant",
		JSON.stringify([
			{ type: "reasoning", data: { thinking: "Checking pool configuration." } },
			{
				type: "tool_call",
				data: {
					id: "call-1",
					name: "bash",
					input: JSON.stringify({ command: "bun test" }),
				},
			},
			{
				type: "tool_result",
				data: {
					tool_call_id: "call-1",
					name: "bash",
					content: "All 12 tests passed.",
				},
			},
			{
				type: "text",
				data: { text: "Updated the pool configuration cleanly." },
			},
		]),
		"claude-sonnet-4-5-20250929",
		1775038050,
		1775038500,
		1775038500,
		"anthropic",
	);
	insertMsg.run(
		"msg-sub-1",
		"crush-sub-1",
		"user",
		JSON.stringify([{ type: "text", data: { text: "Check open handles" } }]),
		null,
		1775038110,
		1775038110,
		1775038110,
		null,
	);
	insertMsg.run(
		"msg-sub-2",
		"crush-sub-1",
		"assistant",
		JSON.stringify([{ type: "text", data: { text: "No leaks remain." } }]),
		"claude-haiku-4-5-20251001",
		1775038150,
		1775038200,
		1775038200,
		"anthropic",
	);

	db.close();
	return { projectsJsonPath, dbPath };
}
