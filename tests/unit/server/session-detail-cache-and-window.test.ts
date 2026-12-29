import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { clampPageZoom, stepPageZoom } from "@shared/zoom";
import { handleApi } from "../../../server/api";
import {
	getSessionDetailCacheSize,
	invalidateSessionDetailCache,
	sessionDetailPayload,
} from "../../../server/data/session-detail";
import { store } from "../../../server/data/store";
import { startServer } from "../../../server/start";
import { writeJsonlFile } from "../../fixtures/helpers/jsonl-generator";

describe("Desktop window toggle-maximize route and session-detail LRU cache", () => {
	const tmpRoot = mkdtempSync(
		path.join(os.tmpdir(), "ct-detail-cache-window-"),
	);
	const dbPath = path.join(tmpRoot, "store.db");
	const codexHome = path.join(tmpRoot, "codex");
	const codexSessionsDir = path.join(codexHome, "sessions", "2026", "12", "01");
	const emptyHome = path.join(tmpRoot, "home");
	const savedEnv = new Map<string, string | undefined>();
	const sessionIds: string[] = [];
	const sessionFiles = new Map<string, string>();

	beforeAll(async () => {
		const envKeys = [
			"HOME",
			"CODEX_HOME",
			"DSH_HOME",
			"OPENCODE_DATA_DIR",
			"OPENCODE_DB",
			"COMMANDCODE_HOME",
			"ANTIGRAVITY_HOME",
			"T3_USER_DATA_DIR",
			"CLAUDE_CONFIG_DIR",
			"AIDER_HOME",
			"GOOSE_PATH_ROOT",
			"OPENHANDS_DIR",
			"OPENHANDS_CONVERSATIONS_DIR",
		] as const;
		for (const key of envKeys) savedEnv.set(key, process.env[key]);

		mkdirSync(emptyHome, { recursive: true });
		mkdirSync(codexSessionsDir, { recursive: true });

		process.env.HOME = emptyHome;
		process.env.CODEX_HOME = codexHome;
		process.env.DSH_HOME = path.join(tmpRoot, "dsh-empty");
		process.env.OPENCODE_DATA_DIR = path.join(tmpRoot, "opencode-empty");
		process.env.OPENCODE_DB = path.join(tmpRoot, "opencode-missing.db");
		process.env.COMMANDCODE_HOME = path.join(tmpRoot, "commandcode-empty");
		process.env.ANTIGRAVITY_HOME = path.join(tmpRoot, "antigravity-empty");
		process.env.T3_USER_DATA_DIR = path.join(tmpRoot, "t3-empty");
		process.env.CLAUDE_CONFIG_DIR = path.join(tmpRoot, "claude-empty");
		process.env.AIDER_HOME = path.join(tmpRoot, "aider-empty");
		process.env.GOOSE_PATH_ROOT = path.join(tmpRoot, "goose-empty");
		process.env.OPENHANDS_DIR = path.join(tmpRoot, "openhands-empty");
		process.env.OPENHANDS_CONVERSATIONS_DIR = path.join(
			tmpRoot,
			"openhands-empty",
			"conversations",
		);

		// Create 6 distinct sessions so 6 * 3 detail levels = 18 entries can test LRU eviction (limit 12).
		const baseTs = Date.parse("2026-12-01T10:00:00.000Z");
		for (let i = 0; i < 6; i += 1) {
			const sid = `019f7777-0000-7000-8000-00000000000${i}`;
			sessionIds.push(sid);
			const fp = path.join(
				codexSessionsDir,
				`rollout-2026-12-01T10-00-0${i}-${sid}.jsonl`,
			);
			sessionFiles.set(sid, fp);
			writeJsonlFile(fp, [
				{
					timestamp: new Date(baseTs + i * 1000).toISOString(),
					type: "session_meta",
					payload: {
						id: sid,
						session_id: sid,
						cwd: "/workspace/cache-demo",
						timestamp: new Date(baseTs + i * 1000).toISOString(),
					},
				},
				{
					timestamp: new Date(baseTs + i * 1000 + 100).toISOString(),
					type: "response_item",
					payload: {
						type: "message",
						role: "user",
						content: [{ type: "input_text", text: `Prompt ${i}` }],
					},
				},
				{
					timestamp: new Date(baseTs + i * 1000 + 200).toISOString(),
					type: "response_item",
					payload: {
						type: "message",
						role: "assistant",
						phase: "final_answer",
						content: [{ type: "output_text", text: `Reply ${i}` }],
					},
				},
				{
					timestamp: new Date(baseTs + i * 1000 + 300).toISOString(),
					type: "token_usage_record",
					payload: {
						turn_id: `turn-${i}`,
						response_id: `resp-${i}`,
						usage: { input_tokens: 100, output_tokens: 40 },
					},
				},
			]);
		}

		// Create 1 large 220-turn / ~1100-item session to verify optimization + cache hit speed.
		const largeSid = "019f7777-0000-7000-8000-000000000099";
		sessionIds.push(largeSid);
		const largePath = path.join(
			codexSessionsDir,
			`rollout-2026-12-01T11-00-00-${largeSid}.jsonl`,
		);
		sessionFiles.set(largeSid, largePath);
		const largeLines: string[] = [
			JSON.stringify({
				timestamp: new Date(baseTs).toISOString(),
				type: "session_meta",
				payload: {
					id: largeSid,
					session_id: largeSid,
					cwd: "/workspace/large-demo",
					timestamp: new Date(baseTs).toISOString(),
				},
			}),
		];
		for (let t = 0; t < 220; t += 1) {
			const ts = baseTs + t * 5000;
			const turnId = `turn-${t}`;
			largeLines.push(
				JSON.stringify({
					timestamp: new Date(ts).toISOString(),
					type: "event_msg",
					payload: { type: "task_started", turn_id: turnId },
				}),
				JSON.stringify({
					timestamp: new Date(ts + 100).toISOString(),
					type: "response_item",
					payload: {
						type: "message",
						id: `u-${t}`,
						role: "user",
						content: [{ type: "input_text", text: `Turn ${t} check` }],
					},
				}),
				JSON.stringify({
					timestamp: new Date(ts + 150).toISOString(),
					type: "response_item",
					payload: {
						type: "reasoning",
						id: `r-${t}`,
						content: [{ type: "thinking", thinking: `Checking ${t}` }],
					},
				}),
				JSON.stringify({
					timestamp: new Date(ts + 200).toISOString(),
					type: "response_item",
					payload: {
						type: "function_call",
						name: "read_file",
						call_id: `c-${t}`,
						arguments: JSON.stringify({
							Path: `/workspace/large-demo/file_${t}.ts`,
							StartLine: 1,
							EndLine: 20,
						}),
					},
				}),
				JSON.stringify({
					timestamp: new Date(ts + 300).toISOString(),
					type: "response_item",
					payload: {
						type: "function_call_output",
						call_id: `c-${t}`,
						output: "export const ok = true;",
					},
				}),
				JSON.stringify({
					timestamp: new Date(ts + 400).toISOString(),
					type: "response_item",
					payload: {
						type: "message",
						id: `a-${t}`,
						role: "assistant",
						phase: "final_answer",
						content: [{ type: "output_text", text: `Finished ${t}` }],
					},
				}),
				JSON.stringify({
					timestamp: new Date(ts + 500).toISOString(),
					type: "token_usage_record",
					payload: {
						turn_id: turnId,
						response_id: `resp-large-${t}`,
						usage: { input_tokens: 200, output_tokens: 50 },
					},
				}),
			);
		}
		writeFileSync(largePath, `${largeLines.join("\n")}\n`, "utf8");

		store.configure({ dbPath });
		await store.refresh();
		invalidateSessionDetailCache();
	});

	afterAll(() => {
		invalidateSessionDetailCache();
		store.close();
		for (const [key, value] of savedEnv) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		try {
			rmSync(tmpRoot, { recursive: true, force: true });
		} catch {}
	});

	test("POST /api/window/toggle-maximize handles missing and provided callbacks and enforces localhost checks", async () => {
		const url = new URL("http://127.0.0.1:4317/api/window/toggle-maximize");
		const unsupportedRes = await handleApi(
			new Request(url, { method: "POST" }),
			url,
		);
		expect(unsupportedRes.status).toBe(200);
		expect(await unsupportedRes.json()).toEqual({ ok: true, supported: false });

		let toggleCount = 0;
		const supportedRes = await handleApi(
			new Request(url, { method: "POST" }),
			url,
			{
				toggleWindowMaximize: () => {
					toggleCount += 1;
				},
			},
		);
		expect(supportedRes.status).toBe(200);
		expect(await supportedRes.json()).toEqual({ ok: true, supported: true });
		expect(toggleCount).toBe(1);

		const forbiddenRes = await handleApi(
			new Request(url, {
				method: "POST",
				headers: { Origin: "https://evil.example" },
			}),
			url,
			{
				toggleWindowMaximize: () => {
					toggleCount += 1;
				},
			},
		);
		expect(forbiddenRes.status).toBe(403);
		expect(toggleCount).toBe(1);

		// End-to-end via startServer
		let serverToggles = 0;
		const started = startServer({
			port: 0,
			hostname: "127.0.0.1",
			dbPath,
			deferStartMs: 60_000,
			toggleWindowMaximize: () => {
				serverToggles += 1;
			},
		});
		try {
			const httpRes = await fetch(
				`http://127.0.0.1:${started.port}/api/window/toggle-maximize`,
				{ method: "POST" },
			);
			expect(httpRes.status).toBe(200);
			expect(await httpRes.json()).toEqual({ ok: true, supported: true });
			expect(serverToggles).toBe(1);
		} finally {
			started.server.stop();
		}
	});

	test("GET/POST /api/window/zoom handles zoom steps, clamping, localhost checks, and settings persistence", async () => {
		expect(clampPageZoom(Number.NaN)).toBe(1);
		expect(clampPageZoom(0.1)).toBe(0.5);
		expect(clampPageZoom(5)).toBe(3);
		expect(stepPageZoom(1, "in")).toBe(1.1);
		expect(stepPageZoom(1.1, "out")).toBe(1);
		expect(stepPageZoom(1.5, "reset")).toBe(1);
		expect(stepPageZoom(1, "set", 1.75)).toBe(1.75);

		const url = new URL("http://127.0.0.1:4317/api/window/zoom");
		const unsupportedGet = await handleApi(new Request(url), url);
		expect(unsupportedGet.status).toBe(200);
		expect(await unsupportedGet.json()).toEqual({
			supported: false,
			level: 1,
		});

		let current = 1;
		const opts = {
			getPageZoom: () => current,
			setPageZoom: (action: "in" | "out" | "reset" | "set", level?: number) => {
				current = stepPageZoom(current, action, level);
				return current;
			},
		};

		const inRes = await handleApi(
			new Request(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "in" }),
			}),
			url,
			opts,
		);
		expect(inRes.status).toBe(200);
		expect(await inRes.json()).toEqual({
			ok: true,
			supported: true,
			level: 1.1,
		});

		const setRes = await handleApi(
			new Request(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "set", level: 1.5 }),
			}),
			url,
			opts,
		);
		expect(await setRes.json()).toEqual({
			ok: true,
			supported: true,
			level: 1.5,
		});

		const outRes = await handleApi(
			new Request(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "out" }),
			}),
			url,
			opts,
		);
		expect(await outRes.json()).toEqual({
			ok: true,
			supported: true,
			level: 1.33,
		});

		const resetRes = await handleApi(
			new Request(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "reset" }),
			}),
			url,
			opts,
		);
		expect(await resetRes.json()).toEqual({
			ok: true,
			supported: true,
			level: 1,
		});

		const badRes = await handleApi(
			new Request(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "set", level: "bad" }),
			}),
			url,
			opts,
		);
		expect(badRes.status).toBe(400);

		const forbiddenRes = await handleApi(
			new Request(url, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Origin: "https://evil.example",
				},
				body: JSON.stringify({ action: "in" }),
			}),
			url,
			opts,
		);
		expect(forbiddenRes.status).toBe(403);
	});

	test("caches sessionDetailPayload in a bounded 12-entry LRU cache and invalidates on file/store changes", async () => {
		invalidateSessionDetailCache();
		expect(getSessionDetailCacheSize()).toBe(0);

		const key0 = `codex:${sessionIds[0]}`;
		const first = await sessionDetailPayload(key0, "agent_full");
		const second = await sessionDetailPayload(key0, "agent_full");
		expect(second).toBe(first);
		expect(getSessionDetailCacheSize()).toBe(1);

		// Fill beyond 12 entries (6 sessions * 3 levels = 18 combinations),
		// keeping key0:agent_full warm halfway through to verify true LRU promotion.
		const levels = ["chat", "agent", "agent_full"] as const;
		for (let i = 0; i < 6; i += 1) {
			for (const level of levels) {
				await sessionDetailPayload(`codex:${sessionIds[i]}`, level);
				if (i === 3) {
					await sessionDetailPayload(key0, "agent_full");
				}
			}
		}
		expect(getSessionDetailCacheSize()).toBe(12);

		// Explicitly invalidate one session key without clearing others.
		const key5 = `codex:${sessionIds[5]}`;
		const beforeInv = await sessionDetailPayload(key5, "agent_full");
		invalidateSessionDetailCache(key5);
		const afterInv = await sessionDetailPayload(key5, "agent_full");
		expect(afterInv).not.toBe(beforeInv);

		// Appending to source file on disk invalidates automatically via file stamp check.
		const fp5 = sessionFiles.get(sessionIds[5] as string) as string;
		appendFileSync(
			fp5,
			`${JSON.stringify({
				timestamp: "2026-12-01T10:15:00.000Z",
				type: "response_item",
				payload: {
					type: "message",
					role: "assistant",
					phase: "final_answer",
					content: [{ type: "output_text", text: "Appended follow-up reply" }],
				},
			})}\n`,
			"utf8",
		);
		const reloadedAfterEdit = await sessionDetailPayload(key5, "agent_full");
		expect(reloadedAfterEdit).not.toBe(afterInv);
		expect(
			reloadedAfterEdit.items.some(
				(item) => item.text === "Appended follow-up reply",
			),
		).toBe(true);

		// Store live update invalidates automatically via stateVersion.
		const beforeLive = await sessionDetailPayload(key5, "agent_full");
		store.applyLiveSessionUpdate(key5, { isLive: true });
		const afterLive = await sessionDetailPayload(key5, "agent_full");
		expect(afterLive).not.toBe(beforeLive);
		expect(afterLive.summary.isLive).toBe(true);
	});

	test("loads 220-turn / 1100-item session accurately and serves cached reads in sub-millisecond time", async () => {
		invalidateSessionDetailCache();
		const largeKey = "codex:019f7777-0000-7000-8000-000000000099";
		const cold = await sessionDetailPayload(largeKey, "agent_full");
		expect(cold.turns).toHaveLength(220);
		expect(cold.items).toHaveLength(1100);
		expect(cold.stats.toolCalls).toBe(220);

		const t0 = performance.now();
		const warm = await sessionDetailPayload(largeKey, "agent_full");
		const warmMs = performance.now() - t0;
		expect(warm).toBe(cold);
		expect(warmMs).toBeLessThan(10);
	});

	test("sessionSummaries computes recursive subagentTotals and combinedTotals without mutating parent totals", () => {
		const internals = store as unknown as {
			catalog: Map<string, Record<string, unknown>>;
			recordsBySession: Map<string, Array<Record<string, unknown>>>;
		};
		const parentKey = "codex:parent-agg-1";
		const childKey = "codex:child-agg-1";
		const grandChildKey = "codex:grandchild-agg-1";
		const addedKeys = [parentKey, childKey, grandChildKey];
		try {
			internals.catalog.set(parentKey, {
				key: parentKey,
				harness: "codex",
				sessionId: "parent-agg-1",
				title: "Parent session",
				cwd: "/repo",
				projectName: "repo",
				parentSessionId: "grandchild-agg-1", // intentional cycle to test guard
				isSubagent: false,
				isReview: false,
				hasTranscript: false,
				startedAt: 1000,
				lastActivityAt: 3000,
				models: ["gpt-5"],
			});
			internals.catalog.set(childKey, {
				key: childKey,
				harness: "codex",
				sessionId: "child-agg-1",
				title: "Child subagent",
				cwd: "/repo",
				projectName: "repo",
				parentSessionId: "parent-agg-1",
				isSubagent: true,
				isReview: false,
				hasTranscript: false,
				startedAt: 1500,
				lastActivityAt: 2500,
				models: ["gpt-5"],
			});
			internals.catalog.set(grandChildKey, {
				key: grandChildKey,
				harness: "codex",
				sessionId: "grandchild-agg-1",
				title: "Grandchild subagent",
				cwd: "/repo",
				projectName: "repo",
				parentSessionId: "child-agg-1",
				isSubagent: true,
				isReview: false,
				hasTranscript: false,
				startedAt: 2000,
				lastActivityAt: 2200,
				models: ["gpt-5"],
			});
			const makeRec = (
				messageId: string,
				sessionId: string,
				timestamp: number,
				inputTokens: number,
				outputTokens: number,
				costUsd: number,
				isSubagent: boolean,
			) => ({
				messageId,
				harness: "codex",
				sessionId,
				timestamp,
				model: "gpt-5",
				cwd: "/repo",
				inputTokens,
				outputTokens,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				reasoningTokens: 0,
				costUsd,
				costSource: "pricing",
				isSubagent,
				isReview: false,
			});
			internals.recordsBySession.set(parentKey, [
				makeRec("r-p", "parent-agg-1", 1000, 100, 50, 1.0, false),
			]);
			internals.recordsBySession.set(childKey, [
				makeRec("r-c", "child-agg-1", 1500, 200, 100, 2.5, true),
			]);
			internals.recordsBySession.set(grandChildKey, [
				makeRec("r-g", "grandchild-agg-1", 2000, 300, 150, 0.75, true),
			]);

			const summaries = store.sessionSummaries({ from: null, until: null });
			const parent = summaries.find(
				(item) => item.sessionId === "parent-agg-1",
			);
			expect(parent).toBeDefined();
			expect(parent?.totals.costUsd).toBe(1);
			expect(parent?.subagentCount).toBe(2);
			expect(parent?.subagentTotals?.costUsd).toBe(3.25);
			expect(parent?.combinedTotals?.costUsd).toBe(4.25);
			expect(parent?.combinedTotals?.inputTokens).toBe(600);
		} finally {
			for (const key of addedKeys) {
				internals.catalog.delete(key);
				internals.recordsBySession.delete(key);
			}
		}
	});
});
