import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { QuotaProviderSnapshot, QuotaWindow } from "@shared/types";
import { importCodexBar } from "../../../server/data/codexbar";
import {
	openStoreDatabase,
	readHarnessRecords,
	readSetting,
} from "../../../server/data/database";
import {
	insertQuotaSnapshots,
	pruneQuotaSnapshots,
	readLatestQuotaSnapshots,
	readQuotaHistory,
} from "../../../server/data/quota-db";

function makeWindow(overrides: Partial<QuotaWindow> = {}): QuotaWindow {
	return {
		id: "five_hour",
		label: "Session 5h",
		usedPercent: 42,
		remainingPercent: 58,
		windowMinutes: 300,
		resetsAt: 1_750_018_000_000,
		resetDescription: "Resets in 3h",
		usedAmount: null,
		limitAmount: null,
		unit: null,
		isPrimary: true,
		paceExpectedPercent: 35,
		...overrides,
	};
}

function makeSnapshot(
	overrides: Partial<QuotaProviderSnapshot> = {},
): QuotaProviderSnapshot {
	return {
		providerId: "claude",
		accountKey: "",
		displayName: "Claude",
		harnessId: "claude",
		credentialStatus: "valid",
		fetchStatus: "ok",
		authSource: "credential_file",
		planName: "Pro",
		accountLabel: "user@example.com",
		windows: [makeWindow()],
		extraUsage: {
			enabled: true,
			usedAmount: 4.5,
			limitAmount: 50,
			remainingAmount: 45.5,
			currency: "USD",
			unit: "USD",
			label: "Extra usage",
		},
		resetCreditsCount: null,
		errorCode: null,
		errorMessage: null,
		fetchedAt: 1_750_000_000_000,
		lastValidAt: 1_750_000_000_000,
		stale: false,
		...overrides,
	};
}

describe("Server: Quota Snapshot Persistence & Migrations (v10)", () => {
	const tmpRoot = path.join(
		os.tmpdir(),
		`ct-quota-db-test-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
	);

	function makeDbPath(name: string): string {
		mkdirSync(tmpRoot, { recursive: true });
		return path.join(tmpRoot, `${name}.sqlite`);
	}

	test("CodexBar history survives pruning and resolves overlaps without changing live state", () => {
		const db = openStoreDatabase(makeDbPath("codexbar"));
		const root = path.join(tmpRoot, "source");
		const history = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(history, { recursive: true });
		mkdirSync(path.join(root, "CodexBar"));
		const accountKey = "12345678-1234-1234-1234-123456789abc";
		const key = `codex:id:hash:${accountKey}`;
		const fetchedAt = 1750000000000;
		const capturedAt = new Date(fetchedAt).toISOString();
		const group = {
			name: "weekly",
			entries: [{ capturedAt, usedPercent: 25 }],
		};
		writeFileSync(
			path.join(history, "codex.json"),
			JSON.stringify({
				accounts: { [key]: [group], other: [group] },
				unscoped: [group],
			}),
		);
		const line = {
			provider: "codex",
			accountKey: key,
			windowKind: "secondary",
			windowMinutes: 10080,
			usedPercent: 30,
			sampledAt: capturedAt,
		};
		writeFileSync(
			path.join(root, "CodexBar", "usage-history.jsonl"),
			[
				JSON.stringify(line),
				JSON.stringify({
					...line,
					sampledAt: new Date(fetchedAt - 1000).toISOString(),
				}),
				"{",
			].join("\n"),
		);
		try {
			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "codex",
					accountKey,
					fetchedAt,
					windows: [makeWindow({ id: "secondary" })],
				}),
			]);
			const before = readLatestQuotaSnapshots(db);
			expect(importCodexBar(db, root)).toEqual({
				inserted: 4,
				duplicates: 1,
				skipped: 1,
			});
			expect(importCodexBar(db, root).inserted).toBe(0);
			expect(readLatestQuotaSnapshots(db)).toEqual(before);
			const range = { from: 0, until: fetchedAt, includeImports: true };
			const series = readQuotaHistory(db, range);
			expect(series).toHaveLength(3);
			expect(
				series
					.filter((s) => s.windowId !== "secondary")
					.map((s) => s.windowLabel),
			).toEqual(["Weekly", "Weekly"]);
			expect(
				readQuotaHistory(db, { ...range, accountKey })[0]?.points.map(
					(p) => p.usedPercent,
				),
			).toEqual([30, 42]);
			expect(
				readQuotaHistory(db, { ...range, includeImports: false })[0]?.points,
			).toHaveLength(1);
			pruneQuotaSnapshots(db, fetchedAt + 1);
			expect(readLatestQuotaSnapshots(db)).toEqual([]);
			expect(
				readQuotaHistory(db, { ...range, accountKey })[0]?.points.map(
					(p) => p.usedPercent,
				),
			).toEqual([30, 25]);
		} finally {
			db.close();
		}
	});

	test("CodexBar import handles all supported providers, Antigravity/Opus series, and skips corrupt JSON files", () => {
		const db = openStoreDatabase(makeDbPath("codexbar-extended"));
		const root = path.join(tmpRoot, "source-extended");
		const history = path.join(root, "com.steipete.codexbar", "history");
		mkdirSync(history, { recursive: true });
		const t0 = 1_750_100_000_000;
		const iso = new Date(t0).toISOString();

		writeFileSync(
			path.join(history, "claude.json"),
			JSON.stringify({
				accounts: {},
				unscoped: [
					{ name: "opus", entries: [{ capturedAt: iso, usedPercent: 40 }] },
				],
			}),
		);
		writeFileSync(
			path.join(history, "antigravity.json"),
			JSON.stringify({
				accounts: {},
				unscoped: [
					{
						name: "antigravityClaudeGPTSession",
						entries: [{ capturedAt: iso, usedPercent: 18 }],
					},
					{
						name: "antigravityClaudeGPTWeekly",
						entries: [{ capturedAt: iso, usedPercent: 55 }],
					},
				],
			}),
		);
		writeFileSync(path.join(history, "cursor.json"), "{truncated");

		try {
			expect(importCodexBar(db, root)).toEqual({
				inserted: 3,
				duplicates: 0,
				skipped: 1,
			});
			expect(importCodexBar(db, root)).toEqual({
				inserted: 0,
				duplicates: 3,
				skipped: 1,
			});
			const series = readQuotaHistory(db, {
				from: 0,
				until: t0 + 1000,
				includeImports: true,
			});
			expect(
				series.map((s) => `${s.providerId}:${s.windowLabel}`).sort(),
			).toEqual([
				"antigravity:Claude/GPT 5-hour",
				"antigravity:Claude/GPT weekly",
				"claude:Weekly Opus",
			]);
		} finally {
			db.close();
		}
	});
	afterAll(() => {
		try {
			rmSync(tmpRoot, { recursive: true, force: true });
		} catch {}
	});

	test("Migrates existing v9 database to v10 without losing usage_records, session_catalog, or settings", () => {
		const dbPath = makeDbPath("upgrade-v9-to-v10");
		const v9Db = new Database(dbPath, { create: true });
		v9Db.exec(`
			CREATE TABLE usage_records (
				harness TEXT NOT NULL,
				session_id TEXT NOT NULL,
				message_id TEXT NOT NULL,
				turn_id TEXT,
				is_subagent INTEGER NOT NULL DEFAULT 0,
				is_review INTEGER NOT NULL DEFAULT 0,
				parent_session_id TEXT,
				subagent_role TEXT,
				subagent_type TEXT,
				cwd TEXT,
				model TEXT NOT NULL,
				raw_model TEXT,
				pricing_model TEXT,
				timestamp INTEGER,
				input_tokens INTEGER NOT NULL DEFAULT 0,
				output_tokens INTEGER NOT NULL DEFAULT 0,
				cache_read_tokens INTEGER NOT NULL DEFAULT 0,
				cache_write_tokens INTEGER NOT NULL DEFAULT 0,
				reasoning_tokens INTEGER NOT NULL DEFAULT 0,
				cost_usd REAL,
				raw_cost_usd REAL,
				cost_estimated INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (harness, session_id, message_id)
			);
			CREATE TABLE session_catalog (
				harness TEXT NOT NULL,
				session_id TEXT NOT NULL,
				title TEXT NOT NULL,
				cwd TEXT,
				started_at INTEGER,
				is_subagent INTEGER NOT NULL DEFAULT 0,
				is_review INTEGER NOT NULL DEFAULT 0,
				has_transcript INTEGER NOT NULL DEFAULT 0,
				parent_session_id TEXT,
				subagent_role TEXT,
				subagent_type TEXT,
				source_kind TEXT,
				source_path TEXT,
				PRIMARY KEY (harness, session_id)
			);
			CREATE TABLE settings (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL
			);
			INSERT INTO usage_records (
				harness, session_id, message_id, cwd, model, raw_model, timestamp,
				input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
				reasoning_tokens, cost_usd, raw_cost_usd, cost_estimated
			) VALUES (
				'claude', 'sess-v9', 'msg-v9', '/repo/app', 'claude-sonnet-4', 'claude-sonnet-4',
				1740000000000, 120, 45, 10, 0, 0, 0.015, 0.015, 0
			);
			INSERT INTO session_catalog (
				harness, session_id, title, cwd, started_at, has_transcript
			) VALUES (
				'claude', 'sess-v9', 'Existing v9 session', '/repo/app', 1740000000000, 1
			);
			INSERT INTO settings (key, value) VALUES ('app_settings', '{"theme":"dark"}');
			PRAGMA user_version = 9;
		`);
		v9Db.close();

		const db = openStoreDatabase(dbPath);
		try {
			const version = db
				.query<{ user_version: number }, []>("PRAGMA user_version")
				.get()?.user_version;
			expect(version).toBe(10);

			const indexes = db
				.query<{ name: string }, []>(
					"SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'quota_snapshots'",
				)
				.all()
				.map((r) => r.name);
			expect(indexes).toContain("idx_quota_snapshots_provider_time");
			expect(indexes).toContain("idx_quota_snapshots_time");

			const records = readHarnessRecords(db, "claude");
			expect(records).toHaveLength(1);
			expect(records[0]?.sessionId).toBe("sess-v9");
			expect(records[0]?.costUsd).toBe(0.015);

			const catalogRow = db
				.query<{ title: string }, [string]>(
					"SELECT title FROM session_catalog WHERE session_id = ?",
				)
				.get("sess-v9");
			expect(catalogRow?.title).toBe("Existing v9 session");

			expect(readSetting(db, "app_settings")).toBe('{"theme":"dark"}');
		} finally {
			db.close();
		}
	});

	test("insertQuotaSnapshots deduplicates identical reads within 60s and persists usage/reset/status changes", () => {
		const db = openStoreDatabase(makeDbPath("dedup-insert"));
		try {
			const t0 = 1_750_000_000_000;
			insertQuotaSnapshots(db, [makeSnapshot({ fetchedAt: t0 })]);

			// 30s later with only volatile paceExpectedPercent changing -> deduplicated
			insertQuotaSnapshots(db, [
				makeSnapshot({
					fetchedAt: t0 + 30_000,
					windows: [makeWindow({ paceExpectedPercent: 39 })],
				}),
			]);
			expect(
				db
					.query<{ count: number }, []>(
						"SELECT COUNT(*) AS count FROM quota_snapshots",
					)
					.get()?.count,
			).toBe(1);

			// 40s later with changed usedPercent -> inserted
			insertQuotaSnapshots(db, [
				makeSnapshot({
					fetchedAt: t0 + 40_000,
					windows: [makeWindow({ usedPercent: 48, remainingPercent: 52 })],
				}),
			]);
			expect(
				db
					.query<{ count: number }, []>(
						"SELECT COUNT(*) AS count FROM quota_snapshots",
					)
					.get()?.count,
			).toBe(2);

			// 50s after t0+40s with changed resetsAt -> inserted
			insertQuotaSnapshots(db, [
				makeSnapshot({
					fetchedAt: t0 + 50_000,
					windows: [
						makeWindow({
							usedPercent: 48,
							remainingPercent: 52,
							resetsAt: 1_750_036_000_000,
						}),
					],
				}),
			]);
			expect(
				db
					.query<{ count: number }, []>(
						"SELECT COUNT(*) AS count FROM quota_snapshots",
					)
					.get()?.count,
			).toBe(3);

			// >= 60s later with identical values -> inserted as historical sample
			insertQuotaSnapshots(db, [
				makeSnapshot({
					fetchedAt: t0 + 120_000,
					windows: [
						makeWindow({
							usedPercent: 48,
							remainingPercent: 52,
							resetsAt: 1_750_036_000_000,
						}),
					],
				}),
			]);
			expect(
				db
					.query<{ count: number }, []>(
						"SELECT COUNT(*) AS count FROM quota_snapshots",
					)
					.get()?.count,
			).toBe(4);

			// Different accountKey within 60s -> inserted independently
			insertQuotaSnapshots(db, [
				makeSnapshot({
					accountKey: "work@acme.com",
					accountLabel: "work@acme.com",
					fetchedAt: t0 + 125_000,
				}),
			]);
			expect(
				db
					.query<{ count: number }, []>(
						"SELECT COUNT(*) AS count FROM quota_snapshots",
					)
					.get()?.count,
			).toBe(5);
		} finally {
			db.close();
		}
	});

	test("readLatestQuotaSnapshots hydrates stale windows on transient errors and clears windows on expired/missing/discontinued", () => {
		const db = openStoreDatabase(makeDbPath("stale-hydration"));
		try {
			const t0 = 1_750_000_000_000;

			// Seed healthy snapshots for claude, codex, gemini, and zai
			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "claude",
					fetchedAt: t0,
					planName: "Max",
					windows: [
						makeWindow({ id: "five_hour", usedPercent: 60, isPrimary: true }),
						makeWindow({
							id: "seven_day",
							label: "Weekly 7d",
							usedPercent: 25,
							remainingPercent: 75,
							isPrimary: false,
						}),
					],
				}),
				makeSnapshot({
					providerId: "codex",
					displayName: "Codex",
					harnessId: "codex",
					fetchedAt: t0,
					planName: "Plus",
					windows: [makeWindow({ id: "five_hour", usedPercent: 30 })],
				}),
				makeSnapshot({
					providerId: "gemini",
					displayName: "Gemini",
					harnessId: "gemini",
					fetchedAt: t0,
					planName: "Workspace",
					windows: [makeWindow({ id: "pro_24h", usedPercent: 15 })],
				}),
			]);

			// Transient errors on claude (429 rate_limited) and codex (unavailable)
			// Discontinued on gemini, initial error on cursor (no prior ok)
			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "claude",
					fetchStatus: "rate_limited",
					errorCode: "HTTP_429",
					errorMessage: "Rate limited, retry after 60s",
					planName: null,
					windows: [],
					extraUsage: null,
					fetchedAt: t0 + 60_000,
				}),
				makeSnapshot({
					providerId: "codex",
					fetchStatus: "unavailable",
					errorCode: "HTTP_503",
					errorMessage: "Service unavailable",
					windows: [],
					fetchedAt: t0 + 60_000,
				}),
				makeSnapshot({
					providerId: "gemini",
					credentialStatus: "discontinued",
					fetchStatus: "error",
					errorCode: "DISCONTINUED",
					errorMessage: "Personal Gemini Code Assist tier discontinued",
					windows: [],
					fetchedAt: t0 + 60_000,
				}),
				makeSnapshot({
					providerId: "cursor",
					displayName: "Cursor",
					harnessId: "cursor",
					credentialStatus: "valid",
					fetchStatus: "error",
					errorCode: "NETWORK_ERROR",
					errorMessage: "Timed out",
					windows: [],
					fetchedAt: t0 + 60_000,
				}),
				makeSnapshot({
					providerId: "copilot",
					displayName: "GitHub Copilot",
					harnessId: "copilot",
					credentialStatus: "missing",
					fetchStatus: "not_configured",
					authSource: "none",
					windows: [],
					extraUsage: null,
					fetchedAt: t0 + 60_000,
				}),
			]);

			// Repeated identical rate_limited row should not duplicate in DB,
			// but must advance fetched_at in place so timestamps never freeze on restart
			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "claude",
					fetchStatus: "rate_limited",
					errorCode: "HTTP_429",
					errorMessage: "Rate limited, retry after 60s",
					windows: [],
					fetchedAt: t0 + 180_000,
				}),
			]);
			const claudeCount = db
				.query<{ count: number }, []>(
					"SELECT COUNT(*) AS count FROM quota_snapshots WHERE provider_id = 'claude'",
				)
				.get()?.count;
			expect(claudeCount).toBe(2);

			const latest = readLatestQuotaSnapshots(db);
			const byId = new Map(latest.map((s) => [s.providerId, s]));

			const claude = byId.get("claude");
			expect(claude?.stale).toBe(true);
			expect(claude?.fetchStatus).toBe("rate_limited");
			expect(claude?.fetchedAt).toBe(t0 + 180_000);
			expect(claude?.lastValidAt).toBe(t0);
			expect(claude?.planName).toBe("Max");
			expect(claude?.windows).toHaveLength(2);
			expect(claude?.windows[0]?.usedPercent).toBe(60);
			expect(claude?.extraUsage?.limitAmount).toBe(50);

			const codex = byId.get("codex");
			expect(codex?.stale).toBe(true);
			expect(codex?.fetchStatus).toBe("unavailable");
			expect(codex?.lastValidAt).toBe(t0);
			expect(codex?.windows[0]?.usedPercent).toBe(30);

			const gemini = byId.get("gemini");
			expect(gemini?.stale).toBe(false);
			expect(gemini?.credentialStatus).toBe("discontinued");
			expect(gemini?.windows).toEqual([]);
			expect(gemini?.lastValidAt).toBeNull();

			const cursor = byId.get("cursor");
			expect(cursor?.stale).toBe(false);
			expect(cursor?.windows).toEqual([]);
			expect(cursor?.lastValidAt).toBeNull();

			const copilot = byId.get("copilot");
			expect(copilot?.credentialStatus).toBe("missing");
			expect(copilot?.windows).toEqual([]);

			// Credential expiration also clears previously valid windows
			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "claude",
					credentialStatus: "expired",
					fetchStatus: "error",
					errorCode: "HTTP_401",
					errorMessage: "Token expired",
					windows: [],
					fetchedAt: t0 + 240_000,
				}),
			]);
			const afterExpired = readLatestQuotaSnapshots(db).find(
				(s) => s.providerId === "claude",
			);
			expect(afterExpired?.stale).toBe(false);
			expect(afterExpired?.credentialStatus).toBe("expired");
			expect(afterExpired?.windows).toEqual([]);
			expect(afterExpired?.lastValidAt).toBeNull();
		} finally {
			db.close();
		}
	});

	test("Antigravity history joins legacy buckets without merging different reset windows", () => {
		const db = openStoreDatabase(makeDbPath("legacy-quota-history"));
		try {
			const from = 1750000000000;
			const until = from + 120000;
			const canonical = "antigravity-quota-summary-gemini-5h";
			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "antigravity",
					fetchedAt: from,
					windows: [
						makeWindow({
							id: "gemini_5h",
							label: "Gemini (5h)",
							usedPercent: 18,
						}),
						makeWindow({ id: "gemini_weekly", usedPercent: 4 }),
					],
				}),
				makeSnapshot({
					providerId: "antigravity",
					fetchedAt: until,
					windows: [
						makeWindow({
							id: canonical,
							label: "Gemini 5-hour",
							usedPercent: 25,
						}),
					],
				}),
			]);
			const all = readQuotaHistory(db, { from, until });
			expect(all).toHaveLength(2);
			for (const windowId of ["gemini_5h", canonical]) {
				const series = readQuotaHistory(db, { from, until, windowId });
				expect(series).toHaveLength(1);
				expect(series[0]?.windowLabel).toBe("Gemini 5-hour");
				expect(
					series[0]?.points.map((p) => [p.windowId, p.usedPercent]),
				).toEqual([
					[canonical, 18],
					[canonical, 25],
				]);
			}
		} finally {
			db.close();
		}
	});

	test("readQuotaHistory filters by providerId, accountKey, windowId, from, and until", () => {
		const db = openStoreDatabase(makeDbPath("history-query"));
		try {
			const t0 = 1_750_000_000_000;
			insertQuotaSnapshots(db, [
				makeSnapshot({
					providerId: "claude",
					accountKey: "personal",
					fetchedAt: t0,
					windows: [
						makeWindow({
							id: "five_hour",
							label: "Session 5h",
							usedPercent: 10,
						}),
						makeWindow({
							id: "seven_day",
							label: "Weekly 7d",
							usedPercent: 5,
							isPrimary: false,
						}),
					],
				}),
				makeSnapshot({
					providerId: "claude",
					accountKey: "personal",
					fetchedAt: t0 + 120_000,
					windows: [
						makeWindow({
							id: "five_hour",
							label: "Session 5h",
							usedPercent: 20,
						}),
						makeWindow({
							id: "seven_day",
							label: "Weekly 7d",
							usedPercent: 8,
							isPrimary: false,
						}),
					],
				}),
				// Transient error must NOT appear as a history point
				makeSnapshot({
					providerId: "claude",
					accountKey: "personal",
					fetchStatus: "rate_limited",
					fetchedAt: t0 + 180_000,
					windows: [],
				}),
				makeSnapshot({
					providerId: "claude",
					accountKey: "work",
					fetchedAt: t0 + 120_000,
					windows: [
						makeWindow({
							id: "five_hour",
							label: "Session 5h",
							usedPercent: 75,
						}),
					],
				}),
				makeSnapshot({
					providerId: "codex",
					accountKey: "",
					fetchedAt: t0 + 120_000,
					windows: [
						makeWindow({
							id: "five_hour",
							label: "Session 5h",
							usedPercent: 44,
						}),
					],
				}),
			]);

			const personalFiveHour = readQuotaHistory(db, {
				providerId: "claude",
				accountKey: "personal",
				windowId: "five_hour",
				from: t0,
				until: t0 + 200_000,
			});
			expect(personalFiveHour).toHaveLength(1);
			expect(personalFiveHour[0]?.providerId).toBe("claude");
			expect(personalFiveHour[0]?.windowId).toBe("five_hour");
			expect(personalFiveHour[0]?.points.map((p) => p.usedPercent)).toEqual([
				10, 20,
			]);

			const timeFiltered = readQuotaHistory(db, {
				providerId: "claude",
				accountKey: "personal",
				from: t0 + 60_000,
				until: t0 + 200_000,
			});
			expect(timeFiltered).toHaveLength(2);
			expect(
				timeFiltered.find((s) => s.windowId === "seven_day")?.points,
			).toHaveLength(1);
			expect(
				timeFiltered.find((s) => s.windowId === "seven_day")?.points[0]
					?.usedPercent,
			).toBe(8);

			const allProviders = readQuotaHistory(db, {
				from: t0,
				until: t0 + 200_000,
			});
			expect(allProviders.some((s) => s.providerId === "codex")).toBe(true);
		} finally {
			db.close();
		}
	});

	test("pruneQuotaSnapshots and retentionDays remove stale history rows cleanly", () => {
		const db = openStoreDatabase(makeDbPath("prune-snapshots"));
		try {
			const dayMs = 86_400_000;
			const now = 1_750_000_000_000;
			insertQuotaSnapshots(db, [
				makeSnapshot({ fetchedAt: now - 100 * dayMs }),
				makeSnapshot({ fetchedAt: now - 50 * dayMs }),
			]);

			// Retention of 90 days during insert prunes the 100-day-old row
			insertQuotaSnapshots(db, [makeSnapshot({ fetchedAt: now })], 90);
			const remainingTimestamps = db
				.query<{ fetched_at: number }, []>(
					"SELECT fetched_at FROM quota_snapshots ORDER BY fetched_at ASC",
				)
				.all()
				.map((r) => r.fetched_at);
			expect(remainingTimestamps).toEqual([now - 50 * dayMs, now]);

			const deleted = pruneQuotaSnapshots(db, now - 10 * dayMs);
			expect(deleted).toBe(1);

			const finalTimestamps = db
				.query<{ fetched_at: number }, []>(
					"SELECT fetched_at FROM quota_snapshots",
				)
				.all()
				.map((r) => r.fetched_at);
			expect(finalTimestamps).toEqual([now]);
		} finally {
			db.close();
		}
	});
});
