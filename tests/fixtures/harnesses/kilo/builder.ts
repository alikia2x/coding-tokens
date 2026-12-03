import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function seedKiloFixtures(homeDir: string): {
	dbPath: string;
	legacyRoot: string;
} {
	const kiloDataDir = path.join(homeDir, ".local", "share", "kilo");
	mkdirSync(kiloDataDir, { recursive: true });
	const dbPath = path.join(kiloDataDir, "kilo.db");

	const db = new Database(dbPath);
	db.run(`
		CREATE TABLE session (
			id TEXT PRIMARY KEY,
			directory TEXT,
			title TEXT,
			time_created INTEGER,
			time_updated INTEGER,
			parent_id TEXT,
			agent TEXT
		)
	`);
	db.run(`
		CREATE TABLE message (
			id TEXT PRIMARY KEY,
			session_id TEXT NOT NULL,
			time_created INTEGER,
			data TEXT NOT NULL
		)
	`);
	db.run(`
		CREATE TABLE part (
			id TEXT PRIMARY KEY,
			session_id TEXT NOT NULL,
			message_id TEXT NOT NULL,
			time_created INTEGER,
			data TEXT NOT NULL
		)
	`);

	db.prepare(
		"INSERT INTO session (id, directory, title, time_created, time_updated, parent_id, agent) VALUES (?, ?, ?, ?, ?, ?, ?)",
	).run(
		"kilo-sql-main",
		"/Users/dev/kilo-repo",
		"Optimize query planner",
		1775060000000,
		1775060300000,
		null,
		"code",
	);
	db.prepare(
		"INSERT INTO session (id, directory, title, time_created, time_updated, parent_id, agent) VALUES (?, ?, ?, ?, ?, ?, ?)",
	).run(
		"kilo-sql-sub",
		"/Users/dev/kilo-repo",
		"Trace index usage (@explorer subagent)",
		1775060100000,
		1775060200000,
		"kilo-sql-main",
		"explorer",
	);

	const insMsg = db.prepare(
		"INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)",
	);
	insMsg.run(
		"km-1",
		"kilo-sql-main",
		1775060005000,
		JSON.stringify({
			role: "user",
			time: { created: 1775060005000 },
		}),
	);
	// Zero-usage legacy/legacy migration stub — MUST be skipped
	insMsg.run(
		"km-stub",
		"kilo-sql-main",
		1775060010000,
		JSON.stringify({
			role: "assistant",
			providerID: "legacy",
			modelID: "legacy",
			cost: 0,
			tokens: {
				input: 0,
				output: 0,
				reasoning: 0,
				cache: { read: 0, write: 0 },
			},
		}),
	);
	// Real assistant usage without data.time (falls back to DB time_created)
	insMsg.run(
		"km-2",
		"kilo-sql-main",
		1775060020000,
		JSON.stringify({
			role: "assistant",
			providerID: "anthropic",
			modelID: "claude-sonnet-4-5-20250929",
			agent: "code",
			cost: 0.032,
			tokens: {
				input: 1800,
				output: 450,
				reasoning: 150,
				cache: { read: 5000, write: 300 },
			},
		}),
	);
	// Non-zero legacy/legacy record — MUST be kept
	insMsg.run(
		"km-sub-1",
		"kilo-sql-sub",
		1775060120000,
		JSON.stringify({
			role: "assistant",
			providerID: "legacy",
			modelID: "legacy",
			cost: 0.005,
			tokens: {
				input: 400,
				output: 100,
				reasoning: 0,
				cache: { read: 0, write: 0 },
			},
		}),
	);

	const insPart = db.prepare(
		"INSERT INTO part (id, session_id, message_id, time_created, data) VALUES (?, ?, ?, ?, ?)",
	);
	insPart.run(
		"kp-1",
		"kilo-sql-main",
		"km-1",
		1775060005000,
		JSON.stringify({ type: "text", text: "Optimize the SQL query planner." }),
	);
	insPart.run(
		"kp-2",
		"kilo-sql-main",
		"km-2",
		1775060015000,
		JSON.stringify({ type: "reasoning", text: "Checking table scan costs." }),
	);
	insPart.run(
		"kp-3",
		"kilo-sql-main",
		"km-2",
		1775060017000,
		JSON.stringify({
			type: "tool",
			tool: "read_file",
			callID: "tc-kilo-1",
			state: {
				status: "completed",
				input: { path: "src/planner.ts" },
				output: "export function plan() {}",
				time: { start: 1775060017000, end: 1775060018000 },
			},
		}),
	);
	insPart.run(
		"kp-4",
		"kilo-sql-main",
		"km-2",
		1775060020000,
		JSON.stringify({ type: "text", text: "Added covering index hint." }),
	);

	db.close();

	// Legacy VS Code extension layout under globalStorage/kilocode.kilo-code
	const legacyRoot = path.join(
		homeDir,
		"Library",
		"Application Support",
		"Code",
		"User",
		"globalStorage",
		"kilocode.kilo-code",
	);
	const taskDir = path.join(legacyRoot, "tasks", "kilo-legacy-task-1");
	const stateDir = path.join(legacyRoot, "state");
	mkdirSync(taskDir, { recursive: true });
	mkdirSync(stateDir, { recursive: true });

	// Also create ~/.kilo neighbor to assert Roo never scans it either
	mkdirSync(path.join(homeDir, ".kilo", "tasks", "neighbor-kilo"), {
		recursive: true,
	});
	writeFileSync(
		path.join(homeDir, ".kilo", "tasks", "neighbor-kilo", "ui_messages.json"),
		JSON.stringify([
			{
				ts: 1775061000000,
				type: "say",
				say: "api_req_started",
				text: JSON.stringify({
					tokensIn: 500,
					tokensOut: 100,
					cost: 0.01,
				}),
			},
		]),
	);

	writeFileSync(
		path.join(stateDir, "taskHistory.json"),
		JSON.stringify([
			{
				id: "kilo-legacy-task-1",
				ts: 1775059000000,
				task: "Legacy Kilo extension fix",
				tokensIn: 10000,
				tokensOut: 600,
				cacheReads: 7000,
				cacheWrites: 1000,
				totalCost: 0.018,
				cwdOnTaskInitialization: "/Users/dev/legacy-kilo",
				modelId: "claude-sonnet-4-5-20250929",
				mode: "architect",
			},
		]),
	);
	writeFileSync(
		path.join(taskDir, "ui_messages.json"),
		JSON.stringify([
			{
				ts: 1775059001000,
				type: "say",
				say: "user_feedback",
				text: "Fix legacy Kilo task",
			},
			{
				ts: 1775059005000,
				type: "say",
				say: "api_req_started",
				text: JSON.stringify({
					tokensIn: 10000,
					tokensOut: 600,
					cacheReads: 7000,
					cacheWrites: 1000,
					cost: 0.018,
				}),
			},
			{
				ts: 1775059006000,
				type: "say",
				say: "text",
				text: "Updated legacy Kilo workflow.",
			},
		]),
	);
	writeFileSync(
		path.join(taskDir, "api_conversation_history.json"),
		JSON.stringify([
			{
				role: "user",
				content: [{ type: "text", text: "Fix legacy Kilo task" }],
			},
			{
				role: "assistant",
				model: "claude-sonnet-4-5-20250929",
				content: [{ type: "text", text: "Updated legacy Kilo workflow." }],
			},
		]),
	);

	return { dbPath, legacyRoot };
}
