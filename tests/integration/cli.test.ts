import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { openStoreDatabase } from "../../server/data/database";
import { insertQuotaSnapshots } from "../../server/data/quota-db";
import { KNOWN_HARNESS_NAMES } from "../../shared/types";

describe("CLI Integration Suite (Feature 1)", () => {
	const suiteTmp = path.join(
		os.tmpdir(),
		`ct-cli-suite-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
	);
	const mockHome = path.join(suiteTmp, "home");
	const codexHome = path.join(suiteTmp, "codex");
	const dshHome = path.join(suiteTmp, "dsh");
	const opencodeData = path.join(suiteTmp, "opencode");
	const opencodeDb = path.join(suiteTmp, "opencode.db");
	const commandcodeHome = path.join(suiteTmp, "commandcode");
	const antigravityHome = path.join(suiteTmp, "antigravity");
	const t3UserData = path.join(suiteTmp, "t3");
	const claudeConfigDir = path.join(suiteTmp, "claude");
	const aiderHome = path.join(suiteTmp, "aider");
	const gooseRoot = path.join(suiteTmp, "goose");
	const openhandsDir = path.join(suiteTmp, "openhands");
	const xdgConfigHome = path.join(suiteTmp, "xdg-config");
	const xdgDataHome = path.join(suiteTmp, "xdg-data");
	const xdgCacheHome = path.join(suiteTmp, "xdg-cache");

	const isolatedEnv: Record<string, string> = {
		HOME: mockHome,
		CODEX_HOME: codexHome,
		DSH_HOME: dshHome,
		OPENCODE_DATA_DIR: opencodeData,
		OPENCODE_DB: opencodeDb,
		COMMANDCODE_HOME: commandcodeHome,
		ANTIGRAVITY_HOME: antigravityHome,
		T3_USER_DATA_DIR: t3UserData,
		CLAUDE_CONFIG_DIR: claudeConfigDir,
		AIDER_HOME: aiderHome,
		GOOSE_PATH_ROOT: gooseRoot,
		OPENHANDS_DIR: openhandsDir,
		OPENHANDS_CONVERSATIONS_DIR: path.join(openhandsDir, "conversations"),
		XDG_CONFIG_HOME: xdgConfigHome,
		XDG_DATA_HOME: xdgDataHome,
		XDG_CACHE_HOME: xdgCacheHome,
	};

	beforeAll(() => {
		mkdirSync(suiteTmp, { recursive: true });
		mkdirSync(mockHome, { recursive: true });
		mkdirSync(codexHome, { recursive: true });
		mkdirSync(dshHome, { recursive: true });
		mkdirSync(opencodeData, { recursive: true });
		mkdirSync(commandcodeHome, { recursive: true });
		mkdirSync(antigravityHome, { recursive: true });
		mkdirSync(t3UserData, { recursive: true });
		mkdirSync(claudeConfigDir, { recursive: true });
		mkdirSync(aiderHome, { recursive: true });
		mkdirSync(gooseRoot, { recursive: true });
		mkdirSync(openhandsDir, { recursive: true });
		mkdirSync(xdgConfigHome, { recursive: true });
		mkdirSync(xdgDataHome, { recursive: true });
		mkdirSync(xdgCacheHome, { recursive: true });

		// Seed a minimal valid Codex session so that export commands find sessions
		const codexSessionsDir = path.join(codexHome, "sessions");
		mkdirSync(codexSessionsDir, { recursive: true });
		const sampleSessionFile = path.join(
			codexSessionsDir,
			"rollout-2026-03-15T10-00-00-codex-sess-1.jsonl",
		);
		const lines = [
			JSON.stringify({
				type: "session_meta",
				timestamp: "2026-03-15T10:00:00.000Z",
				payload: {
					id: "codex-sess-1",
					timestamp: "2026-03-15T10:00:00.000Z",
					cwd: "/workspace/sample-project",
				},
			}),
			JSON.stringify({
				type: "response_item",
				timestamp: "2026-03-15T10:00:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Explain binary search." }],
				},
			}),
			JSON.stringify({
				type: "response_item",
				timestamp: "2026-03-15T10:00:02.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [
						{ type: "text", text: "Binary search divides the array in half." },
					],
				},
			}),
			JSON.stringify({
				type: "token_usage_record",
				timestamp: "2026-03-15T10:00:03.000Z",
				payload: {
					usage: {
						input_tokens: 150,
						output_tokens: 45,
						cached_input_tokens: 20,
						reasoning_output_tokens: 5,
					},
				},
			}),
		];
		writeFileSync(sampleSessionFile, lines.join("\n"), "utf8");

		const writeCodexRollout = (
			filename: string,
			rows: Record<string, unknown>[],
		) => {
			writeFileSync(
				path.join(codexSessionsDir, filename),
				rows.map((row) => JSON.stringify(row)).join("\n"),
				"utf8",
			);
		};
		writeCodexRollout("rollout-2026-03-16T11-00-00-codex-cli-parent.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-16T11:00:00.000Z",
				payload: {
					id: "codex-cli-parent",
					timestamp: "2026-03-16T11:00:00.000Z",
					cwd: "/workspace/sample-project",
				},
			},
			{
				type: "turn_context",
				timestamp: "2026-03-16T11:00:00.500Z",
				payload: { model: "gpt-5" },
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T11:00:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "CLI parent task." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T11:00:02.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "CLI parent answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-16T11:00:03.000Z",
				payload: {
					usage: { input_tokens: 180, output_tokens: 60 },
				},
			},
		]);
		writeCodexRollout("rollout-2026-03-16T11-01-00-codex-cli-child.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-16T11:01:00.000Z",
				payload: {
					id: "codex-cli-child",
					timestamp: "2026-03-16T11:01:00.000Z",
					cwd: "/workspace/sample-project",
					source: {
						subagent: {
							thread_spawn: {
								parent_thread_id: "codex-cli-parent",
								agent_role: "explorer",
							},
						},
					},
				},
			},
			{
				type: "turn_context",
				timestamp: "2026-03-16T11:01:00.500Z",
				payload: { model: "gpt-5-mini" },
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T11:01:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "CLI child task." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T11:01:02.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "CLI child answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-16T11:01:03.000Z",
				payload: {
					usage: { input_tokens: 310, output_tokens: 70 },
				},
			},
		]);
		writeCodexRollout("rollout-2026-03-16T11-02-00-codex-cli-review.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-16T11:02:00.000Z",
				payload: {
					id: "codex-cli-review",
					timestamp: "2026-03-16T11:02:00.000Z",
					cwd: "/workspace/sample-project",
					parent_thread_id: "codex-cli-parent",
					source: { subagent: "review" },
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T11:02:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "CLI review check." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-16T11:02:02.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "CLI review answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-16T11:02:03.000Z",
				payload: {
					usage: { input_tokens: 40, output_tokens: 10 },
				},
			},
		]);
		writeCodexRollout("rollout-2026-03-17T11-00-00-codex-cli-turns.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-17T11:00:00.000Z",
				payload: {
					id: "codex-cli-turns",
					timestamp: "2026-03-17T11:00:00.000Z",
					cwd: "/workspace/sample-project",
				},
			},
			{
				type: "turn_context",
				timestamp: "2026-03-17T11:00:00.500Z",
				payload: { model: "gpt-5" },
			},
			{
				type: "event_msg",
				timestamp: "2026-03-17T11:00:00.800Z",
				payload: { type: "task_started", turn_id: "turn-1" },
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T11:00:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "CLI turn 1 prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T11:00:05.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "CLI turn 1 answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-17T11:00:06.000Z",
				payload: { usage: { input_tokens: 100, output_tokens: 25 } },
			},
			{
				type: "event_msg",
				timestamp: "2026-03-17T11:04:59.000Z",
				payload: { type: "task_started", turn_id: "turn-2" },
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T11:05:00.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "CLI turn 2 prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T11:05:05.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "CLI turn 2 answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-17T11:05:06.000Z",
				payload: { usage: { input_tokens: 220, output_tokens: 55 } },
			},
			{
				type: "event_msg",
				timestamp: "2026-03-17T11:09:59.000Z",
				payload: { type: "task_started", turn_id: "turn-3" },
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T11:10:00.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "CLI turn 3 prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-17T11:10:05.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "CLI turn 3 answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-17T11:10:06.000Z",
				payload: { usage: { input_tokens: 340, output_tokens: 85 } },
			},
		]);
		writeCodexRollout(
			"rollout-2026-03-17T11-05-02-codex-cli-turns-sub2.jsonl",
			[
				{
					type: "session_meta",
					timestamp: "2026-03-17T11:05:02.000Z",
					payload: {
						id: "codex-cli-turns-sub2",
						timestamp: "2026-03-17T11:05:02.000Z",
						cwd: "/workspace/sample-project",
						source: {
							subagent: {
								thread_spawn: {
									parent_thread_id: "codex-cli-turns",
									agent_role: "explorer",
								},
							},
						},
					},
				},
				{
					type: "response_item",
					timestamp: "2026-03-17T11:05:03.000Z",
					payload: {
						type: "message",
						role: "user",
						content: [{ type: "text", text: "Subagent in turn 2." }],
					},
				},
				{
					type: "response_item",
					timestamp: "2026-03-17T11:05:04.000Z",
					payload: {
						type: "message",
						role: "assistant",
						content: [{ type: "text", text: "Subagent turn 2 answer." }],
					},
				},
			],
		);
		writeCodexRollout("rollout-2026-03-18T11-00-00-codex-cli-reason.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-03-18T11:00:00.000Z",
				payload: {
					id: "codex-cli-reason",
					timestamp: "2026-03-18T11:00:00.000Z",
					cwd: "/workspace/sample-project",
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-18T11:00:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "CLI reasoning prompt." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-18T11:00:01.500Z",
				payload: {
					type: "reasoning",
					id: "rs-cli-1",
					summary: [{ type: "summary_text", text: "CLI internal reasoning" }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-03-18T11:00:02.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "CLI reasoning answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-03-18T11:00:03.000Z",
				payload: { usage: { input_tokens: 110, output_tokens: 30 } },
			},
		]);
	});

	afterAll(() => {
		try {
			rmSync(suiteTmp, { recursive: true, force: true });
		} catch {
			// ignore cleanup error
		}
	});

	async function execCli(
		args: string[],
		customEnv: Record<string, string> = {},
	) {
		const proc = Bun.spawn(["bun", "run", "src/cli.ts", ...args], {
			cwd: process.cwd(),
			env: {
				...process.env,
				...isolatedEnv,
				...customEnv,
			},
			stdout: "pipe",
			stderr: "pipe",
		});

		const exitCode = await proc.exited;
		const stdout = await new Response(proc.stdout).text();
		const stderr = await new Response(proc.stderr).text();
		return { exitCode, stdout, stderr };
	}

	// =========================================================================
	// Tier 1: Happy-Path Operations (10 tests)
	// =========================================================================
	describe("Tier 1: Happy Path", () => {
		test("CLI-T1-01: --help and -h flags display progressive-disclosure usage and exit 0", async () => {
			const resLong = await execCli(["--help"]);
			expect(resLong.exitCode).toBe(0);
			expect(resLong.stdout).toContain(
				"Usage: coding-tokens [command] [options]",
			);
			expect(resLong.stdout).toContain("report");
			expect(resLong.stdout).toContain("sessions");
			expect(resLong.stdout).toContain("export");
			expect(resLong.stdout).toContain("doctor");

			const resShort = await execCli(["-h"]);
			expect(resShort.exitCode).toBe(0);
			expect(resShort.stdout).toContain(
				"Usage: coding-tokens [command] [options]",
			);

			const reportHelp = await execCli(["report", "--help"]);
			expect(reportHelp.exitCode).toBe(0);
			expect(reportHelp.stdout).toContain("--by <fields>");
			expect(reportHelp.stdout).toContain("--harness <names>");

			const exportHelp = await execCli(["export", "--help"]);
			expect(exportHelp.exitCode).toBe(0);
			expect(exportHelp.stdout).toContain("--out <path>");
			expect(exportHelp.stdout).toContain("--zip");
		});

		test("CLI-T1-02: --format json returns valid JSON report schema", async () => {
			const res = await execCli(["--format", "json"]);
			expect(res.exitCode).toBe(0);
			const parsed = JSON.parse(res.stdout);
			expect(parsed).toHaveProperty("groupBy");
			expect(parsed.groupBy).toEqual(["harness", "project", "model"]);
			expect(parsed).toHaveProperty("filters");
			expect(parsed.filters).toHaveProperty("harnesses");
			expect(parsed).toHaveProperty("totals");
			expect(parsed).toHaveProperty("groups");
			expect(Array.isArray(parsed.groups)).toBe(true);
		});

		test("CLI-T1-03: Default format is table with standard column headers", async () => {
			const res = await execCli([]);
			expect(res.exitCode).toBe(0);
			// Either table output or "No usage records found."
			// When records exist from codex fixture:
			expect(
				res.stdout.includes("Harness") ||
					res.stdout.includes("No usage records found."),
			).toBe(true);
		});

		test("CLI-T1-04: --harness filters to specified harnesses", async () => {
			const res = await execCli(["--format", "json", "--harness", "codex,dsh"]);
			expect(res.exitCode).toBe(0);
			const parsed = JSON.parse(res.stdout);
			expect(parsed.filters.harnesses).toEqual(["codex", "dsh"]);
			for (const group of parsed.groups) {
				expect(["codex", "dsh"]).toContain(group.values.harness);
			}
		});

		test("CLI-T1-05: --by model groups strictly by model", async () => {
			const res = await execCli(["--format", "json", "--by", "model"]);
			expect(res.exitCode).toBe(0);
			const parsed = JSON.parse(res.stdout);
			expect(parsed.groupBy).toEqual(["model"]);
			for (const group of parsed.groups) {
				expect(Object.keys(group.values)).toEqual(["model"]);
			}
		});

		test("CLI-T1-06: --project filter resolves absolute paths", async () => {
			const testProject = "/workspace/sample-project";
			const res = await execCli(["--format", "json", "--project", testProject]);
			expect(res.exitCode).toBe(0);
			const parsed = JSON.parse(res.stdout);
			expect(parsed.filters.projects).toEqual([path.resolve(testProject)]);
		});

		test("CLI-T1-07: --since and --until date range filtering", async () => {
			const res = await execCli([
				"--format",
				"json",
				"--since",
				"2026-03-01",
				"--until",
				"2026-03-15",
			]);
			expect(res.exitCode).toBe(0);
			const parsed = JSON.parse(res.stdout);
			expect(parsed.filters.since).toBe("2026-03-01");
			expect(parsed.filters.until).toBe("2026-03-15");
		});

		test("CLI-T1-08: Datetime with explicit hours, minutes and seconds", async () => {
			const res = await execCli([
				"--format",
				"json",
				"--since",
				"2026-03-01 09:30:00",
				"--until",
				"2026-03-15 18:00:00",
			]);
			expect(res.exitCode).toBe(0);
			const parsed = JSON.parse(res.stdout);
			expect(parsed.filters.since).toBe("2026-03-01 09:30:00");
			expect(parsed.filters.until).toBe("2026-03-15 18:00:00");
		});

		function findMdFiles(dir: string): string[] {
			let results: string[] = [];
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const full = path.join(dir, entry.name);
				if (entry.isDirectory()) {
					results = results.concat(findMdFiles(full));
				} else if (entry.isFile() && entry.name.endsWith(".md")) {
					results.push(full);
				}
			}
			return results;
		}

		test("CLI-T1-09: --export-dir exports markdown session files", async () => {
			const exportDir = path.join(suiteTmp, "exports-t1-09");
			mkdirSync(exportDir, { recursive: true });

			const res = await execCli([
				"--export-dir",
				exportDir,
				"--detail",
				"chat_compact",
			]);
			expect(res.exitCode).toBe(0);
			expect(res.stdout).toContain("Exported");

			const allMd = findMdFiles(exportDir);
			expect(allMd.length).toBeGreaterThan(0);
			const sessionMd = allMd.find((f) => f.includes("codex-sess-1"));
			expect(sessionMd).toBeDefined();
			if (!sessionMd) throw new Error("sessionMd not found");
			const mdContent = readFileSync(sessionMd, "utf8");
			expect(mdContent).toContain("Explain binary search.");
		});

		test("CLI-T1-10: --export-dir with --include-token-stats and --include-timestamps", async () => {
			const exportDir = path.join(suiteTmp, "exports-t1-10");
			mkdirSync(exportDir, { recursive: true });

			const res = await execCli([
				"--export-dir",
				exportDir,
				"--include-token-stats",
				"--include-timestamps",
			]);
			expect(res.exitCode).toBe(0);

			const allMd = findMdFiles(exportDir);
			const sessionMd = allMd.find((f) => f.includes("codex-sess-1"));
			expect(sessionMd).toBeDefined();
			if (!sessionMd) throw new Error("sessionMd not found");
			const mdContent = readFileSync(sessionMd, "utf8");
			expect(mdContent).toContain("Token Usage:");
			expect(mdContent).toContain("130 input");
		});
	});

	// =========================================================================
	// Tier 2: Boundary, Corruption & Error Exit Codes (7 tests)
	// =========================================================================
	describe("Tier 2: Error Handling & Boundary Conditions", () => {
		test("CLI-T2-01: Invalid format flag exits 2 with error message", async () => {
			const res = await execCli(["--format", "xml"]);
			expect(res.exitCode).toBe(2);
			expect(res.stderr).toContain("--format accepts table or json");
		});

		test("CLI-T2-02: Conflicting --date with --since or --until exits 2", async () => {
			const res = await execCli([
				"--date",
				"2026-03-01",
				"--since",
				"2026-03-01",
			]);
			expect(res.exitCode).toBe(2);
			expect(res.stderr).toContain(
				"--date cannot be combined with --since or --until",
			);
		});

		test("CLI-T2-03: Inverted time range (--since > --until) exits 2", async () => {
			const res = await execCli([
				"--since",
				"2026-03-15",
				"--until",
				"2026-03-01",
			]);
			expect(res.exitCode).toBe(2);
			expect(res.stderr).toContain("--since must be earlier than --until");
		});

		test("CLI-T2-04: Invalid calendar date exits 2", async () => {
			const res = await execCli(["--date", "2026-02-31"]);
			expect(res.exitCode).toBe(2);
			expect(res.stderr).toContain("--date must be a valid YYYY-MM-DD date");
		});

		test("CLI-T2-05: Combining --export-dir with --format exits 2", async () => {
			const res = await execCli(["--export-dir", suiteTmp, "--format", "json"]);
			expect(res.exitCode).toBe(2);
			expect(res.stderr).toContain(
				"--format cannot be combined with --export-dir",
			);
		});

		test("CLI-T2-06: --detail specified without --export-dir exits 2", async () => {
			const res = await execCli(["--detail", "chat"]);
			expect(res.exitCode).toBe(2);
			expect(res.stderr).toContain("--detail requires --export-dir");
		});

		test("CLI-T2-07: Unknown harness name exits 2 with allowed harnesses", async () => {
			const res = await execCli(["--harness", "nonexistent_harness"]);
			expect(res.exitCode).toBe(2);
			expect(res.stderr).toContain(
				"--harness accepts: codex, dsh, opencode, commandcode, antigravity",
			);
		});
	});

	// =========================================================================
	// Tier 3: Subcommands, UX Guidance, Search, Pricing & Doctor
	// =========================================================================
	describe("Tier 3: Modern CLI Subcommands & UX", () => {
		test("CLI-T3-01: --version and -v print version and exit 0", async () => {
			const res = await execCli(["--version"]);
			expect(res.exitCode).toBe(0);
			expect(res.stdout).toContain("coding-tokens");

			const resShort = await execCli(["-v"]);
			expect(resShort.exitCode).toBe(0);
			expect(resShort.stdout.trim()).toBe(res.stdout.trim());
		});

		test("CLI-T3-02: Unknown subcommand suggests closest match and exits 2", async () => {
			const res = await execCli(["sessons"]);
			expect(res.exitCode).toBe(2);
			expect(res.stderr).toContain("Unknown command: sessons");
			expect(res.stderr).toContain('Did you mean "sessions"?');
		});

		test("CLI-T3-03: Typo in --harness suggests closest harness", async () => {
			const res = await execCli(["--harness", "codx"]);
			expect(res.exitCode).toBe(2);
			expect(res.stderr).toContain('Did you mean "codex"?');
		});

		test("CLI-T3-04: Empty report result prints guidance without an empty Total table", async () => {
			const res = await execCli(["--date", "2020-01-01"]);
			expect(res.exitCode).toBe(0);
			expect(res.stdout).toContain("No usage records found.");
			expect(res.stdout).not.toContain("Total");
		});

		test("CLI-T3-05: sessions list, FTS5 search, and show work end-to-end", async () => {
			const listRes = await execCli(["sessions", "--format", "json"]);
			expect(listRes.exitCode).toBe(0);
			const listData = JSON.parse(listRes.stdout) as {
				sessions: Array<{ key: string; sessionId: string }>;
			};
			expect(listData.sessions.length).toBeGreaterThan(0);

			const searchRes = await execCli([
				"search",
				"binary search",
				"--format",
				"json",
			]);
			expect(searchRes.exitCode).toBe(0);
			const searchData = JSON.parse(searchRes.stdout) as {
				sessions: Array<{ key: string; snippet?: string }>;
			};
			expect(searchData.sessions.length).toBeGreaterThan(0);

			const showRes = await execCli([
				"show",
				"codex-sess-1",
				"--stats",
				"--format",
				"json",
			]);
			expect(showRes.exitCode).toBe(0);
			const detail = JSON.parse(showRes.stdout) as {
				summary: { sessionId: string };
				items: unknown[];
			};
			expect(detail.summary.sessionId).toBe("codex-sess-1");
			expect(detail.items.length).toBeGreaterThan(0);
		});

		test("CLI-T3-06: models, projects, harnesses --all, and doctor JSON output", async () => {
			const modelsRes = await execCli(["models", "--format", "json"]);
			expect(modelsRes.exitCode).toBe(0);
			expect(Array.isArray(JSON.parse(modelsRes.stdout).rows)).toBe(true);

			const projectsRes = await execCli(["projects", "--format", "json"]);
			expect(projectsRes.exitCode).toBe(0);
			expect(Array.isArray(JSON.parse(projectsRes.stdout).rows)).toBe(true);

			const harnessesRes = await execCli([
				"harnesses",
				"--all",
				"--format",
				"json",
			]);
			expect(harnessesRes.exitCode).toBe(0);
			const harnessesData = JSON.parse(harnessesRes.stdout) as {
				rows: unknown[];
			};
			expect(harnessesData.rows.length).toBe(KNOWN_HARNESS_NAMES.length);

			const doctorRes = await execCli(["doctor", "--format", "json"]);
			expect(doctorRes.exitCode).toBe(0);
			const doctorData = JSON.parse(doctorRes.stdout) as {
				harnesses: unknown[];
				database: { path: string };
			};
			expect(doctorData.harnesses.length).toBe(KNOWN_HARNESS_NAMES.length);
			expect(typeof doctorData.database.path).toBe("string");
		});

		test("CLI-T3-07: export subcommand creates ZIP archive with --zip and --org", async () => {
			const outDir = path.join(suiteTmp, "exports-zip-t3-07");
			mkdirSync(outDir, { recursive: true });
			const res = await execCli([
				"export",
				"--out",
				outDir,
				"--org",
				"harness",
				"--zip",
				"--format",
				"json",
			]);
			expect(res.exitCode).toBe(0);
			const payload = JSON.parse(res.stdout) as {
				zip: boolean;
				filesWritten: number;
				outputPath: string;
			};
			expect(payload.zip).toBe(true);
			expect(payload.filesWritten).toBeGreaterThan(0);
			expect(payload.outputPath.endsWith(".zip")).toBe(true);
		});

		test("CLI-T3-08: pricing set, rules, status, and remove persist in SQLite", async () => {
			const setRes = await execCli([
				"pricing",
				"set",
				"cli-test-model",
				"--input",
				"2.5",
				"--output",
				"10",
				"--note",
				"CLI test rule",
				"--format",
				"json",
			]);
			expect(setRes.exitCode).toBe(0);

			const rulesRes = await execCli(["pricing", "rules", "--format", "json"]);
			expect(rulesRes.exitCode).toBe(0);
			const rulesData = JSON.parse(rulesRes.stdout) as {
				rules: Array<{ model: string }>;
			};
			expect(rulesData.rules.some((r) => r.model === "cli-test-model")).toBe(
				true,
			);

			const statusRes = await execCli([
				"pricing",
				"status",
				"--format",
				"json",
			]);
			expect(statusRes.exitCode).toBe(0);
			expect(JSON.parse(statusRes.stdout)).toHaveProperty("status");

			const rmRes = await execCli([
				"pricing",
				"remove",
				"cli-test-model",
				"--format",
				"json",
			]);
			expect(rmRes.exitCode).toBe(0);
		});

		test("CLI-T3-09: completion zsh outputs valid completion script", async () => {
			const res = await execCli(["completion", "zsh"]);
			expect(res.exitCode).toBe(0);
			expect(res.stdout).toContain("#compdef coding-tokens");
			expect(res.stdout).toContain("compdef _coding-tokens coding-tokens");
			expect(res.stdout).toContain("--include-subagents");
			expect(res.stdout).toContain("--no-subagents");
		});

		test("CLI-T3-14: export --include-subagents and --no-subagents control separate subagent files and ZIP layout", async () => {
			const defaultDir = path.join(suiteTmp, "exports-sub-default");
			const defaultRes = await execCli([
				"export",
				"--session",
				"codex-cli-parent",
				"--out",
				defaultDir,
				"--format",
				"json",
			]);
			expect(defaultRes.exitCode).toBe(0);
			const defaultJson = JSON.parse(defaultRes.stdout) as {
				filesWritten: number;
				subagentCount: number;
			};
			expect(defaultJson.filesWritten).toBe(1);
			expect(defaultJson.subagentCount).toBe(0);
			expect(existsSync(path.join(defaultDir, "subagents"))).toBe(false);

			const conflictRes = await execCli([
				"export",
				"--session",
				"codex-cli-parent",
				"--include-subagents",
				"--no-subagents",
				"--out",
				path.join(suiteTmp, "exports-sub-conflict"),
				"--format",
				"json",
			]);
			expect(conflictRes.exitCode).toBe(2);
			expect(conflictRes.stderr).toContain(
				"--include-subagents cannot be combined with --no-subagents",
			);

			const noSubDir = path.join(suiteTmp, "exports-sub-disabled");
			const noSubRes = await execCli([
				"export",
				"--session",
				"codex-cli-parent",
				"--no-subagents",
				"--out",
				noSubDir,
				"--format",
				"json",
			]);
			expect(noSubRes.exitCode).toBe(0);
			const noSubJson = JSON.parse(noSubRes.stdout) as {
				filesWritten: number;
				subagentCount: number;
			};
			expect(noSubJson.filesWritten).toBe(1);
			expect(noSubJson.subagentCount).toBe(0);
			expect(existsSync(path.join(noSubDir, "subagents"))).toBe(false);

			const exportDirSub = path.join(suiteTmp, "exports-dir-modern-sub");
			const exportDirRes = await execCli([
				"--export-dir",
				exportDirSub,
				"--include-subagents",
			]);
			expect(exportDirRes.exitCode).toBe(0);
			expect(existsSync(path.join(exportDirSub, "subagents"))).toBe(true);

			const subDir = path.join(suiteTmp, "exports-sub-enabled");
			const subRes = await execCli([
				"export",
				"--session",
				"codex-cli-parent",
				"--include-subagents",
				"--include-token-stats",
				"--no-timestamps",
				"--out",
				subDir,
				"--format",
				"json",
			]);
			expect(subRes.exitCode).toBe(0);
			const subJson = JSON.parse(subRes.stdout) as {
				filesWritten: number;
				subagentCount: number;
			};
			expect(subJson.filesWritten).toBe(2);
			expect(subJson.subagentCount).toBe(1);
			const subFiles = readdirSync(path.join(subDir, "subagents"));
			expect(subFiles.length).toBe(1);
			const subContent = readFileSync(
				path.join(subDir, "subagents", subFiles[0] as string),
				"utf8",
			);
			expect(subContent).toContain("CLI child answer.");
			expect(subContent).toContain("310 input, 70 output");
			expect(subContent).not.toContain("CLI review");

			const zipDir = path.join(suiteTmp, "exports-sub-zip");
			const zipRes = await execCli([
				"export",
				"--session",
				"codex-cli-parent",
				"--include-subagents",
				"--org",
				"harness",
				"--zip",
				"--out",
				zipDir,
				"--format",
				"json",
			]);
			expect(zipRes.exitCode).toBe(0);
			const zipJson = JSON.parse(zipRes.stdout) as {
				outputPath: string;
				filesWritten: number;
				subagentCount: number;
			};
			expect(zipJson.filesWritten).toBe(2);
			expect(zipJson.subagentCount).toBe(1);
			const buf = readFileSync(zipJson.outputPath);
			const zipEntryNames: string[] = [];
			let offset = 0;
			while (
				offset + 30 <= buf.length &&
				buf.readUInt32LE(offset) === 0x04034b50
			) {
				const compressedSize = buf.readUInt32LE(offset + 18);
				const nameLen = buf.readUInt16LE(offset + 26);
				const extraLen = buf.readUInt16LE(offset + 28);
				const nameStart = offset + 30;
				const name = buf
					.subarray(nameStart, nameStart + nameLen)
					.toString("utf8");
				const payload = buf.subarray(
					nameStart + nameLen + extraLen,
					nameStart + nameLen + extraLen + compressedSize,
				);
				// Ensure payload inflates or reads cleanly
				if (buf.readUInt16LE(offset + 8) === 8) {
					inflateRawSync(payload);
				}
				zipEntryNames.push(name);
				offset = nameStart + nameLen + extraLen + compressedSize;
			}
			expect(zipEntryNames.some((n) => n.startsWith("codex/subagents/"))).toBe(
				true,
			);
			expect(
				zipEntryNames.some(
					(n) => n.startsWith("codex/") && !n.startsWith("codex/subagents/"),
				),
			).toBe(true);
		});

		test("CLI-T3-15: export --turns supports N-M, N-, -M, N specs, help text, and subagent scoping", async () => {
			const helpRes = await execCli(["export", "--help"]);
			expect(helpRes.exitCode).toBe(0);
			expect(helpRes.stdout).toContain("--turns <spec>");
			expect(helpRes.stdout).toContain("--scope-subagents");
			expect(helpRes.stdout).toContain("--no-scope-subagents");
			for (const forbidden of ["·", ";", "；", "|", "•"]) {
				expect(helpRes.stdout).not.toContain(forbidden);
			}

			const conflictScopeRes = await execCli([
				"export",
				"--scope-subagents",
				"--no-scope-subagents",
			]);
			expect(conflictScopeRes.exitCode).toBe(2);
			expect(conflictScopeRes.stderr).toContain(
				"--scope-subagents cannot be combined with --no-scope-subagents",
			);

			// Missing --session fails with usage error
			const noSessionRes = await execCli(["export", "--turns", "1-2"]);
			expect(noSessionRes.exitCode).toBe(2);
			expect(noSessionRes.stderr).toContain(
				"--turns requires a single --session",
			);

			// Closed range 1-2 with --include-subagents includes turn 2 subagent
			const rangeDir = path.join(suiteTmp, "exports-turns-1-2");
			const rangeRes = await execCli([
				"export",
				"--session",
				"codex-cli-turns",
				"--turns",
				"1-2",
				"--include-token-stats",
				"--include-subagents",
				"--no-timestamps",
				"--out",
				rangeDir,
				"--format",
				"json",
			]);
			expect(rangeRes.exitCode).toBe(0);
			const rangeJson = JSON.parse(rangeRes.stdout) as {
				filesWritten: number;
				subagentCount: number;
			};
			expect(rangeJson.filesWritten).toBe(2);
			expect(rangeJson.subagentCount).toBe(1);
			const rangeFiles = readdirSync(rangeDir).filter((f) => f.endsWith(".md"));
			expect(rangeFiles.length).toBe(1);
			expect(rangeFiles[0]).toContain("-turns-1-2.md");
			const rangeMd = readFileSync(
				path.join(rangeDir, rangeFiles[0] as string),
				"utf8",
			);
			expect(rangeMd).toContain("Turns: 1-2 / 3");
			expect(rangeMd).toContain(
				"Token Usage: 320 input, 80 output, 2 requests",
			);
			expect(rangeMd).toContain("CLI turn 1 answer.");
			expect(rangeMd).toContain("CLI turn 2 answer.");
			expect(rangeMd).not.toContain("CLI turn 3 answer.");

			// Open-ended 3- excludes turn 2 subagent
			const openEndDir = path.join(suiteTmp, "exports-turns-3-plus");
			const openEndRes = await execCli([
				"export",
				"--session",
				"codex-cli-turns",
				"--turns",
				"3-",
				"--include-subagents",
				"--out",
				openEndDir,
				"--format",
				"json",
			]);
			expect(openEndRes.exitCode).toBe(0);
			const openEndJson = JSON.parse(openEndRes.stdout) as {
				filesWritten: number;
				subagentCount: number;
			};
			expect(openEndJson.filesWritten).toBe(1);
			expect(openEndJson.subagentCount).toBe(0);
			const openEndFiles = readdirSync(openEndDir).filter((f) =>
				f.endsWith(".md"),
			);
			expect(openEndFiles[0]).toContain("-turns-3-3.md");

			// Leading-dash -1 excludes turn 2 subagent
			const openStartDir = path.join(suiteTmp, "exports-turns-dash-1");
			const openStartRes = await execCli([
				"export",
				"--session",
				"codex-cli-turns",
				"--turns",
				"-1",
				"--include-subagents",
				"--out",
				openStartDir,
				"--format",
				"json",
			]);
			expect(openStartRes.exitCode).toBe(0);
			const openStartFiles = readdirSync(openStartDir).filter((f) =>
				f.endsWith(".md"),
			);
			expect(openStartFiles[0]).toContain("-turns-1-1.md");

			// Single turn number 2
			const singleDir = path.join(suiteTmp, "exports-turns-single-2");
			const singleRes = await execCli([
				"export",
				"--session",
				"codex-cli-turns",
				"--turns",
				"2",
				"--out",
				singleDir,
				"--format",
				"json",
			]);
			expect(singleRes.exitCode).toBe(0);
			const singleFiles = readdirSync(singleDir).filter((f) =>
				f.endsWith(".md"),
			);
			expect(singleFiles[0]).toContain("-turns-2-2.md");

			// Explicit --scope-subagents keeps turn-scoping active (excludes turn 2 subagent on 3-)
			const explicitScopedDir = path.join(suiteTmp, "exports-turns-3-scoped");
			const explicitScopedRes = await execCli([
				"export",
				"--session",
				"codex-cli-turns",
				"--turns",
				"3-",
				"--include-subagents",
				"--scope-subagents",
				"--out",
				explicitScopedDir,
				"--format",
				"json",
			]);
			expect(explicitScopedRes.exitCode).toBe(0);
			const explicitScopedJson = JSON.parse(explicitScopedRes.stdout) as {
				filesWritten: number;
				subagentCount: number;
			};
			expect(explicitScopedJson.filesWritten).toBe(1);
			expect(explicitScopedJson.subagentCount).toBe(0);

			// --no-scope-subagents includes turn 2 subagent even when parent is sliced to 3-
			const unscopedDir = path.join(suiteTmp, "exports-turns-3-unscoped");
			const unscopedRes = await execCli([
				"export",
				"--session",
				"codex-cli-turns",
				"--turns",
				"3-",
				"--include-subagents",
				"--no-scope-subagents",
				"--out",
				unscopedDir,
				"--format",
				"json",
			]);
			expect(unscopedRes.exitCode).toBe(0);
			const unscopedJson = JSON.parse(unscopedRes.stdout) as {
				filesWritten: number;
				subagentCount: number;
			};
			expect(unscopedJson.filesWritten).toBe(2);
			expect(unscopedJson.subagentCount).toBe(1);
			const unscopedParentFiles = readdirSync(unscopedDir).filter((f) =>
				f.endsWith(".md"),
			);
			expect(unscopedParentFiles[0]).toContain("-turns-3-3.md");
			const unscopedParentMd = readFileSync(
				path.join(unscopedDir, unscopedParentFiles[0] as string),
				"utf8",
			);
			expect(unscopedParentMd).toContain("Turns: 3-3 / 3");
			expect(unscopedParentMd).toContain("CLI turn 3 answer.");
			expect(unscopedParentMd).not.toContain("CLI turn 2 answer.");
			const unscopedSubDir = path.join(unscopedDir, "subagents");
			const unscopedSubFiles = readdirSync(unscopedSubDir).filter((f) =>
				f.endsWith(".md"),
			);
			expect(unscopedSubFiles.length).toBe(1);
			const unscopedSubMd = readFileSync(
				path.join(unscopedSubDir, unscopedSubFiles[0] as string),
				"utf8",
			);
			expect(unscopedSubMd).toContain("Subagent turn 2 answer.");
		});

		test("CLI-T3-16: export --include-reasoning and --no-reasoning override detail defaults", async () => {
			const helpRes = await execCli(["export", "--help"]);
			expect(helpRes.exitCode).toBe(0);
			expect(helpRes.stdout).toContain("--include-reasoning");
			expect(helpRes.stdout).toContain("--no-reasoning");
			for (const forbidden of ["·", ";", "；", "|", "•"]) {
				expect(helpRes.stdout).not.toContain(forbidden);
			}

			// Mutually exclusive flags exit 2
			const conflictRes = await execCli([
				"export",
				"--session",
				"codex-cli-reason",
				"--include-reasoning",
				"--no-reasoning",
				"--out",
				path.join(suiteTmp, "exports-reason-conflict"),
			]);
			expect(conflictRes.exitCode).toBe(2);

			const readExportedMd = (dir: string): string => {
				const walk = (root: string): string[] => {
					const found: string[] = [];
					for (const entry of readdirSync(root, { withFileTypes: true })) {
						const full = path.join(root, entry.name);
						if (entry.isDirectory()) {
							found.push(...walk(full));
						} else if (entry.name.endsWith(".md")) {
							found.push(full);
						}
					}
					return found;
				};
				const target = walk(dir).find(
					(f) =>
						f.includes("cli-reason") ||
						readFileSync(f, "utf8").includes("CLI reasoning prompt."),
				);
				if (!target) throw new Error(`Missing exported markdown in ${dir}`);
				return readFileSync(target, "utf8");
			};

			// Omitted flag preserves --detail default (chat excludes reasoning, agent includes reasoning)
			const chatDefaultDir = path.join(suiteTmp, "exports-reason-chat-default");
			const chatDefaultRes = await execCli([
				"export",
				"--session",
				"codex-cli-reason",
				"--detail",
				"chat",
				"--out",
				chatDefaultDir,
			]);
			expect(chatDefaultRes.exitCode).toBe(0);
			expect(readExportedMd(chatDefaultDir)).not.toContain("[REASONING]");

			const agentDefaultDir = path.join(
				suiteTmp,
				"exports-reason-agent-default",
			);
			const agentDefaultRes = await execCli([
				"export",
				"--session",
				"codex-cli-reason",
				"--detail",
				"agent",
				"--out",
				agentDefaultDir,
			]);
			expect(agentDefaultRes.exitCode).toBe(0);
			expect(readExportedMd(agentDefaultDir)).toContain(
				"CLI internal reasoning",
			);

			// Explicit --include-reasoning includes reasoning at chat level
			const chatOnDir = path.join(suiteTmp, "exports-reason-chat-on");
			const chatOnRes = await execCli([
				"export",
				"--session",
				"codex-cli-reason",
				"--detail",
				"chat",
				"--include-reasoning",
				"--out",
				chatOnDir,
			]);
			expect(chatOnRes.exitCode).toBe(0);
			expect(readExportedMd(chatOnDir)).toContain("CLI internal reasoning");

			// Explicit --no-reasoning excludes reasoning at agent level
			const agentOffDir = path.join(suiteTmp, "exports-reason-agent-off");
			const agentOffRes = await execCli([
				"export",
				"--session",
				"codex-cli-reason",
				"--detail",
				"agent",
				"--no-reasoning",
				"--out",
				agentOffDir,
			]);
			expect(agentOffRes.exitCode).toBe(0);
			expect(readExportedMd(agentOffDir)).not.toContain("[REASONING]");

			// Legacy --export-dir supports --include-reasoning and --no-reasoning
			const legacyOnDir = path.join(suiteTmp, "exports-reason-legacy-on");
			const legacyOnRes = await execCli([
				"--export-dir",
				legacyOnDir,
				"--detail",
				"chat",
				"--include-reasoning",
			]);
			expect(legacyOnRes.exitCode).toBe(0);
			expect(readExportedMd(legacyOnDir)).toContain("CLI internal reasoning");

			const legacyOffDir = path.join(suiteTmp, "exports-reason-legacy-off");
			const legacyOffRes = await execCli([
				"--export-dir",
				legacyOffDir,
				"--detail",
				"agent",
				"--no-reasoning",
			]);
			expect(legacyOffRes.exitCode).toBe(0);
			expect(readExportedMd(legacyOffDir)).not.toContain("[REASONING]");
		});

		test("CLI-T3-10: help query documents boolean syntax and field qualifiers", async () => {
			const res = await execCli(["help", "query"]);
			expect(res.exitCode).toBe(0);
			expect(res.stdout).toContain("harness:<id>");
			expect(res.stdout).toContain("AND");
			expect(res.stdout).toContain("OR");
		});

		test("CLI-T3-11: --format json emits structured JSON errors on invalid commands", async () => {
			const res = await execCli(["quotass", "--format", "json"]);
			expect(res.exitCode).toBe(2);
			const parsed = JSON.parse(res.stderr) as {
				error: { code: string; message: string; suggestion?: string };
			};
			expect(parsed.error.code).toBe("unknown_command");
			expect(parsed.error.suggestion).toContain("quotas");
		});

		test("CLI-T3-12: quotas config persists monthlyPriceUsd and quotas value outputs valid JSON", async () => {
			const setRes = await execCli([
				"quotas",
				"config",
				"claude",
				"--monthly-price",
				"20",
				"--format",
				"json",
			]);
			expect(setRes.exitCode).toBe(0);
			const setParsed = JSON.parse(setRes.stdout) as {
				config: { providerId: string; monthlyPriceUsd?: number | null };
			};
			expect(setParsed.config.providerId).toBe("claude");
			expect(setParsed.config.monthlyPriceUsd).toBe(20);

			const tableRes = await execCli([
				"quotas",
				"config",
				"claude",
				"--no-color",
			]);
			expect(tableRes.exitCode).toBe(0);
			expect(tableRes.stdout).toContain("$20");
			expect(tableRes.stdout).not.toContain("$20.00");

			const resetRes = await execCli([
				"quotas",
				"config",
				"claude",
				"--monthly-price",
				"reset",
				"--format",
				"json",
			]);
			expect(resetRes.exitCode).toBe(0);
			const resetParsed = JSON.parse(resetRes.stdout) as {
				config: { monthlyPriceUsd?: number | null };
			};
			expect(resetParsed.config.monthlyPriceUsd ?? null).toBeNull();

			const valRes = await execCli(["quotas", "value", "--format", "json"]);
			expect(valRes.exitCode).toBe(0);
			const valParsed = JSON.parse(valRes.stdout) as {
				periodDays: number;
				providers: unknown[];
			};
			expect(valParsed.periodDays).toBe(30);
			expect(Array.isArray(valParsed.providers)).toBe(true);
		});

		test("CLI-T3-13: show slicing and sessions offset pagination work end-to-end", async () => {
			const showRes = await execCli([
				"show",
				"codex-sess-1",
				"--only",
				"user",
				"--max-chars",
				"500",
				"--format",
				"json",
			]);
			expect(showRes.exitCode).toBe(0);
			const showParsed = JSON.parse(showRes.stdout) as {
				items: Array<{ role: string }>;
				filteredItems: number;
				omittedItems: number;
			};
			expect(showParsed.items.length).toBeGreaterThan(0);
			expect(showParsed.items.every((item) => item.role === "user")).toBe(true);
			expect(showParsed.omittedItems).toBe(0);

			const pageRes = await execCli([
				"sessions",
				"--offset",
				"0",
				"--limit",
				"1",
				"--format",
				"json",
			]);
			expect(pageRes.exitCode).toBe(0);
			const pageParsed = JSON.parse(pageRes.stdout) as {
				offset: number;
				limit: number;
				returned: number;
				sessions: unknown[];
			};
			expect(pageParsed.offset).toBe(0);
			expect(pageParsed.limit).toBe(1);
			expect(pageParsed.returned).toBeLessThanOrEqual(1);
			expect(pageParsed.sessions.length).toBe(pageParsed.returned);
		});

		test("CLI-T3-15: quotas tables format USD, multipliers, percentages, and compact counts while JSON stays exact", async () => {
			const quotaDbPath = path.join(suiteTmp, "quotas-format.db");
			const nowMs = Date.now();
			const dayMs = 86_400_000;
			const w1Start = nowMs - 14 * dayMs;
			const w1Reset = w1Start + 7 * dayMs;
			const f1Start = nowMs - 18 * 3_600_000;
			const f1Reset = f1Start + 5 * 3_600_000;
			const f2Start = nowMs - 10 * 3_600_000;
			const f2Reset = f2Start + 5 * 3_600_000;
			const f3Start = nowMs - 3 * 3_600_000;
			const f3Reset = f3Start + 5 * 3_600_000;

			const db = openStoreDatabase(quotaDbPath);
			try {
				const insertUsage = db.prepare(
					`INSERT INTO usage_records (harness, session_id, message_id, model, timestamp, input_tokens, output_tokens, cost_usd)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				);
				// Closed weekly cycle [w1Start, w1Reset]: 25% delta for $14 -> $56 weekly cap -> $240/mo -> 12x plan multiplier on $20 plan
				insertUsage.run(
					"codex",
					"sess-fmt-w1",
					"msg-w1",
					"GPT-5.4",
					w1Start + 3_600_000,
					100_000,
					20_000,
					14,
				);
				// 5h cycle 1: 26% delta for $0.45
				insertUsage.run(
					"codex",
					"sess-fmt-f1",
					"msg-f1",
					"GPT-5.4",
					f1Start + 1_800_000,
					10_000,
					2_000,
					0.45,
				);
				// 5h cycle 2: 50% delta for $4.15 -> $8.3 cap
				insertUsage.run(
					"codex",
					"sess-fmt-f2",
					"msg-f2",
					"GPT-5.4",
					f2Start + 1_800_000,
					50_000,
					10_000,
					4.15,
				);
				// 5h cycle 3: 91% delta for $4.55 -> $5 cap (strips .0)
				insertUsage.run(
					"codex",
					"sess-fmt-f3",
					"msg-f3",
					"GPT-5.4",
					f3Start + 1_800_000,
					50_000,
					10_000,
					4.55,
				);
				// Additional 30d usage outside w1 so total = 14 + 0.45 + 4.15 + 4.55 + 44.85 = $68 -> 3.4x realized, 28% util
				insertUsage.run(
					"codex",
					"sess-fmt-extra",
					"msg-extra",
					"GPT-5.4",
					nowMs - 3 * dayMs,
					200_000,
					40_000,
					44.85,
				);

				const makeCodexSnap = (
					fetchedAt: number,
					fiveHourUsed: number,
					fiveHourResetsAt: number,
					weeklyUsed: number,
					weeklyResetsAt: number,
				) => ({
					providerId: "codex" as const,
					accountKey: "default",
					displayName: "Codex",
					harnessId: "codex" as const,
					credentialStatus: "valid" as const,
					fetchStatus: "ok" as const,
					authSource: "credential_file" as const,
					planName: "plus",
					accountLabel: null,
					windows: [
						{
							id: "primary",
							label: "5-hour session",
							poolKey: "default",
							poolLabel: "Codex",
							isSubWindow: false,
							usedPercent: fiveHourUsed,
							remainingPercent: 100 - fiveHourUsed,
							windowMinutes: 300,
							resetsAt: fiveHourResetsAt,
							resetDescription: null,
							usedAmount: null,
							limitAmount: null,
							unit: null,
							isPrimary: true,
							paceExpectedPercent: null,
						},
						{
							id: "weekly",
							label: "Weekly",
							poolKey: "default",
							poolLabel: "Codex",
							isSubWindow: false,
							usedPercent: weeklyUsed,
							remainingPercent: 100 - weeklyUsed,
							windowMinutes: 10_080,
							resetsAt: weeklyResetsAt,
							resetDescription: null,
							usedAmount: null,
							limitAmount: null,
							unit: null,
							isPrimary: false,
							paceExpectedPercent: null,
						},
					],
					extraUsage: null,
					resetCreditsCount: null,
					errorCode: null,
					errorMessage: null,
					fetchedAt,
					lastValidAt: fetchedAt,
					stale: false,
				});

				const w2Reset = w1Reset + 7 * dayMs;
				insertQuotaSnapshots(db, [
					makeCodexSnap(
						w1Start + 60_000,
						0,
						w1Start + 5 * 3_600_000,
						0,
						w1Reset,
					),
					makeCodexSnap(
						w1Reset - 3_600_000,
						0,
						w1Start + 5 * 3_600_000,
						25,
						w1Reset,
					),
					makeCodexSnap(f1Start + 60_000, 0, f1Reset, 0, w2Reset),
					makeCodexSnap(f1Start + 3_600_000, 26, f1Reset, 0, w2Reset),
					makeCodexSnap(f2Start + 60_000, 0, f2Reset, 0, w2Reset),
					makeCodexSnap(f2Start + 3_600_000, 50, f2Reset, 0, w2Reset),
					makeCodexSnap(f3Start + 60_000, 0, f3Reset, 0, w2Reset),
					makeCodexSnap(f3Start + 3_600_000, 91, f3Reset, 0, w2Reset),
					{
						providerId: "factory",
						accountKey: "default",
						displayName: "Factory",
						harnessId: "factory",
						credentialStatus: "valid",
						fetchStatus: "ok",
						authSource: "credential_file",
						planName: null,
						accountLabel: null,
						windows: [
							{
								id: "tokens",
								label: "Tokens",
								poolKey: "default",
								poolLabel: "Factory",
								isSubWindow: false,
								usedPercent: null,
								remainingPercent: null,
								windowMinutes: null,
								resetsAt: null,
								resetDescription: null,
								usedAmount: 3_520_000,
								limitAmount: 48_400_000,
								unit: "tokens",
								isPrimary: true,
								paceExpectedPercent: null,
							},
							{
								id: "requests",
								label: "Requests",
								poolKey: "default",
								poolLabel: "Factory",
								isSubWindow: false,
								usedPercent: null,
								remainingPercent: null,
								windowMinutes: null,
								resetsAt: null,
								resetDescription: null,
								usedAmount: 2_240,
								limitAmount: 14_400,
								unit: "requests",
								isPrimary: false,
								paceExpectedPercent: null,
							},
						],
						extraUsage: null,
						resetCreditsCount: null,
						errorCode: null,
						errorMessage: null,
						fetchedAt: nowMs - 60_000,
						lastValidAt: nowMs - 60_000,
						stale: false,
					},
				]);
			} finally {
				db.close();
			}

			// 1. quotas status table compacts token/request counts
			const statusTableRes = await execCli([
				"quotas",
				"--db",
				quotaDbPath,
				"--provider",
				"factory",
				"--no-color",
				"--quiet",
			]);
			expect(statusTableRes.exitCode).toBe(0);
			expect(statusTableRes.stdout).toContain("3.5M/48M tokens");
			expect(statusTableRes.stdout).toContain("2.2k/14k requests");

			// 2. quotas value table formats USD tiers, multipliers, and whole percentages
			const valueTableRes = await execCli([
				"quotas",
				"value",
				"--db",
				quotaDbPath,
				"--provider",
				"codex",
				"--no-color",
				"--quiet",
			]);
			expect(valueTableRes.exitCode).toBe(0);
			expect(valueTableRes.stdout).toContain("$20");
			expect(valueTableRes.stdout).not.toContain("$20.00");
			expect(valueTableRes.stdout).toContain("12x");
			expect(valueTableRes.stdout).not.toContain("12.0x");
			expect(valueTableRes.stdout).toContain("3.4x");
			expect(valueTableRes.stdout).toContain("28%");
			expect(valueTableRes.stdout).toContain("$56");
			expect(valueTableRes.stdout).not.toContain("$56.00");
			expect(valueTableRes.stdout).not.toMatch(/\.\d+%/);
			for (const forbidden of ["·", ";", "；", "|", "•"]) {
				expect(valueTableRes.stdout).not.toContain(forbidden);
			}

			// 3. quotas value --cycles table formats USD tiers and whole percentages
			const cyclesTableRes = await execCli([
				"quotas",
				"value",
				"--cycles",
				"--db",
				quotaDbPath,
				"--provider",
				"codex",
				"--no-color",
				"--quiet",
			]);
			expect(cyclesTableRes.exitCode).toBe(0);
			expect(cyclesTableRes.stdout).toContain("$0.45");
			expect(cyclesTableRes.stdout).toContain("$5");
			expect(cyclesTableRes.stdout).toContain("$8.3");
			expect(cyclesTableRes.stdout).toContain("$56");
			expect(cyclesTableRes.stdout).toContain("26%");
			expect(cyclesTableRes.stdout).toContain("91%");
			expect(cyclesTableRes.stdout).not.toContain("26.0%");
			expect(cyclesTableRes.stdout).not.toContain("91.0%");
			expect(cyclesTableRes.stdout).not.toContain("$5.00");
			expect(cyclesTableRes.stdout).not.toContain("$8.30");
			expect(cyclesTableRes.stdout).not.toContain("$56.00");
			for (const forbidden of ["·", ";", "；", "|", "•"]) {
				expect(cyclesTableRes.stdout).not.toContain(forbidden);
			}

			// 4. --format json stays exact/unrounded
			const valueJsonRes = await execCli([
				"quotas",
				"value",
				"--db",
				quotaDbPath,
				"--provider",
				"codex",
				"--format",
				"json",
				"--quiet",
			]);
			expect(valueJsonRes.exitCode).toBe(0);
			const valueJson = JSON.parse(valueJsonRes.stdout) as {
				providers: Array<{
					monthlyPriceUsd: number | null;
					planMultiplier: number | null;
					realizedMultiplier: number | null;
					utilizationRatio: number | null;
				}>;
			};
			expect(valueJson.providers[0]?.monthlyPriceUsd).toBe(20);
			expect(valueJson.providers[0]?.realizedMultiplier).toBeCloseTo(3.4, 6);
			expect(valueJson.providers[0]?.utilizationRatio).toBeCloseTo(68 / 240, 6);

			const cyclesJsonRes = await execCli([
				"quotas",
				"value",
				"--cycles",
				"--db",
				quotaDbPath,
				"--provider",
				"codex",
				"--format",
				"json",
				"--quiet",
			]);
			expect(cyclesJsonRes.exitCode).toBe(0);
			const cyclesJson = JSON.parse(cyclesJsonRes.stdout) as {
				cycles: Array<{
					usageUsd: number;
					impliedCapacityUsd: number;
					deltaPercent: number;
					endPercent: number;
				}>;
			};
			expect(cyclesJson.cycles.some((c) => c.usageUsd === 0.45)).toBe(true);
			expect(cyclesJson.cycles.some((c) => c.usageUsd === 4.15)).toBe(true);
		});
	});
});
