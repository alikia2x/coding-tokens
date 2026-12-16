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
	});
});
