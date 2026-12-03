import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

export function seedHermesFixtures(hermesHome: string): {
	primaryDbPath: string;
	profileDbPath: string;
} {
	mkdirSync(hermesHome, { recursive: true });
	const primaryDbPath = path.join(hermesHome, "state.db");
	const db = new Database(primaryDbPath);

	db.run(`
		CREATE TABLE sessions (
			id TEXT PRIMARY KEY,
			source TEXT NOT NULL,
			model TEXT,
			title TEXT,
			started_at REAL NOT NULL,
			ended_at REAL,
			input_tokens INTEGER DEFAULT 0,
			output_tokens INTEGER DEFAULT 0,
			cache_read_tokens INTEGER DEFAULT 0,
			cache_write_tokens INTEGER DEFAULT 0,
			reasoning_tokens INTEGER DEFAULT 0,
			estimated_cost_usd REAL,
			parent_session_id TEXT,
			cwd TEXT
		)
	`);

	db.run(`
		CREATE TABLE session_model_usage (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			session_id TEXT NOT NULL,
			model TEXT NOT NULL,
			input_tokens INTEGER DEFAULT 0,
			output_tokens INTEGER DEFAULT 0,
			cache_read_tokens INTEGER DEFAULT 0,
			cache_write_tokens INTEGER DEFAULT 0,
			reasoning_tokens INTEGER DEFAULT 0,
			estimated_cost_usd REAL
		)
	`);

	db.run(`
		CREATE TABLE messages (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			session_id TEXT NOT NULL,
			role TEXT NOT NULL,
			content TEXT,
			tool_call_id TEXT,
			tool_name TEXT,
			tool_calls TEXT,
			reasoning TEXT,
			timestamp REAL NOT NULL
		)
	`);

	const insSess = db.prepare(
		"INSERT INTO sessions (id, source, model, title, started_at, ended_at, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, estimated_cost_usd, parent_session_id, cwd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
	);
	// Session 1: has detailed session_model_usage rows (must NOT also double-count sessions row!)
	insSess.run(
		"hermes-main-1",
		"cli",
		"claude-sonnet-4-5-20250929",
		"Fix build script",
		1775040000,
		1775040300,
		9999,
		9999,
		0,
		0,
		0,
		9.99,
		null,
		"/Users/dev/hermes-proj",
	);
	// Session 2: cron subagent without session_model_usage (falls back to sessions totals)
	insSess.run(
		"cron_nightly_build",
		"cron",
		"claude-haiku-4-5-20251001",
		"Nightly cron verification",
		1775041000,
		1775041120,
		1200,
		400,
		3000,
		0,
		50,
		0.0045,
		"hermes-main-1",
		"/Users/dev/hermes-proj",
	);

	const insModel = db.prepare(
		"INSERT INTO session_model_usage (session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, estimated_cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
	);
	insModel.run(
		"hermes-main-1",
		"claude-sonnet-4-5-20250929",
		2500,
		700,
		6000,
		400,
		120,
		0.025,
	);

	const insMsg = db.prepare(
		"INSERT INTO messages (session_id, role, content, tool_call_id, tool_name, tool_calls, reasoning, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
	);
	insMsg.run(
		"hermes-main-1",
		"user",
		"Fix the Makefile build target.",
		null,
		null,
		null,
		null,
		1775040010,
	);
	insMsg.run(
		"hermes-main-1",
		"assistant",
		null,
		null,
		null,
		JSON.stringify([
			{
				id: "tc-1",
				type: "function",
				function: { name: "terminal", arguments: '{"command":"make"}' },
			},
		]),
		"Inspecting Makefile rules.",
		1775040020,
	);
	insMsg.run(
		"hermes-main-1",
		"tool",
		"Build succeeded.",
		"tc-1",
		"terminal",
		null,
		null,
		1775040030,
	);
	insMsg.run(
		"hermes-main-1",
		"assistant",
		"Fixed Makefile target and verified build.",
		null,
		null,
		null,
		null,
		1775040040,
	);

	db.close();

	// Profile database under profiles/work/state.db
	const profileDir = path.join(hermesHome, "profiles", "work");
	mkdirSync(profileDir, { recursive: true });
	const profileDbPath = path.join(profileDir, "state.db");
	const pDb = new Database(profileDbPath);
	pDb.run(`
		CREATE TABLE sessions (
			id TEXT PRIMARY KEY,
			source TEXT NOT NULL,
			model TEXT,
			title TEXT,
			started_at REAL NOT NULL,
			ended_at REAL,
			input_tokens INTEGER DEFAULT 0,
			output_tokens INTEGER DEFAULT 0,
			cache_read_tokens INTEGER DEFAULT 0,
			cache_write_tokens INTEGER DEFAULT 0,
			reasoning_tokens INTEGER DEFAULT 0,
			estimated_cost_usd REAL,
			parent_session_id TEXT,
			cwd TEXT
		)
	`);
	pDb.run(`
		CREATE TABLE messages (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			session_id TEXT NOT NULL,
			role TEXT NOT NULL,
			content TEXT,
			timestamp REAL NOT NULL
		)
	`);
	pDb
		.prepare(
			"INSERT INTO sessions (id, source, model, title, started_at, ended_at, input_tokens, output_tokens, cwd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
		)
		.run(
			"hermes-profile-1",
			"cli",
			"gpt-4o",
			"Work profile check",
			1775050000,
			1775050100,
			800,
			250,
			"/Users/dev/work",
		);
	pDb
		.prepare(
			"INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)",
		)
		.run("hermes-profile-1", "user", "Check status", 1775050010);
	pDb
		.prepare(
			"INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)",
		)
		.run("hermes-profile-1", "assistant", "All green.", 1775050020);
	pDb.close();

	return { primaryDbPath, profileDbPath };
}
