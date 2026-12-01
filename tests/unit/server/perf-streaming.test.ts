import { Database } from "bun:sqlite";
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
import type {
	LiveSessionDeltaEvent,
	StatusPayload,
	SyncBatchEvent,
} from "@shared/types";
import { handleApi } from "../../../server/api";
import { openStoreDatabase } from "../../../server/data/database";
import {
	type JsonlFileCursor,
	readJsonlDelta,
} from "../../../server/data/live-watcher";
import { DataStore, store } from "../../../server/data/store";
import { runStreamingSync } from "../../../server/data/sync-coordinator";
import { startServer } from "../../../server/start";

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ct-perf-streaming-"));

const ENV_KEYS = [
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

const savedEnv = new Map<string, string | undefined>();
let codexSessionsDir = "";

beforeAll(() => {
	for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);
	const emptyHome = path.join(tmpRoot, "home");
	const codexHome = path.join(tmpRoot, "codex");
	codexSessionsDir = path.join(codexHome, "sessions", "2026", "12", "01");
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
});

afterAll(() => {
	store.close();
	for (const [key, value] of savedEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	try {
		rmSync(tmpRoot, { recursive: true, force: true });
	} catch {}
});

function writeCodexSession(sessionId: string, promptText: string): string {
	const filePath = path.join(
		codexSessionsDir,
		`rollout-2026-12-01T10-00-00-${sessionId}.jsonl`,
	);
	const lines = [
		JSON.stringify({
			type: "session_meta",
			timestamp: "2026-12-01T10:00:00.000Z",
			payload: {
				id: sessionId,
				session_id: sessionId,
				cwd: "/workspace/perf-demo",
				timestamp: "2026-12-01T10:00:00.000Z",
			},
		}),
		JSON.stringify({
			type: "turn_context",
			timestamp: "2026-12-01T10:00:01.000Z",
			payload: {
				turn_id: "turn-1",
				cwd: "/workspace/perf-demo",
				model: "gpt-5",
			},
		}),
		JSON.stringify({
			type: "response_item",
			timestamp: "2026-12-01T10:00:02.000Z",
			payload: {
				type: "message",
				role: "user",
				content: [{ type: "input_text", text: promptText }],
			},
		}),
		JSON.stringify({
			type: "response_item",
			timestamp: "2026-12-01T10:00:03.000Z",
			payload: {
				type: "message",
				role: "assistant",
				phase: "final_answer",
				content: [{ type: "output_text", text: `Done: ${promptText}` }],
			},
		}),
		JSON.stringify({
			type: "token_usage_record",
			timestamp: "2026-12-01T10:00:04.000Z",
			payload: {
				turn_id: "turn-1",
				response_id: `resp-${sessionId}-1`,
				usage: {
					input_tokens: 120,
					output_tokens: 40,
					cached_input_tokens: 20,
					reasoning_output_tokens: 5,
				},
			},
		}),
	];
	writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
	return filePath;
}

async function readSseEvents<T = unknown>(
	response: Response,
	predicate: (events: Array<{ event: string; data: T }>) => boolean,
	timeoutMs = 5000,
): Promise<Array<{ event: string; data: T }>> {
	const reader = response.body?.getReader();
	if (!reader) return [];
	const decoder = new TextDecoder();
	const events: Array<{ event: string; data: T }> = [];
	let buffer = "";
	const deadline = Date.now() + timeoutMs;

	while (Date.now() < deadline) {
		const remaining = Math.max(20, deadline - Date.now());
		const readResult = await Promise.race([
			reader.read(),
			new Promise<{ done: true; value: undefined }>((resolve) =>
				setTimeout(() => resolve({ done: true, value: undefined }), remaining),
			),
		]);
		if (readResult.value) {
			buffer += decoder.decode(readResult.value, { stream: true });
			const frames = buffer.split("\n\n");
			buffer = frames.pop() ?? "";
			for (const frame of frames) {
				let eventName = "message";
				const dataLines: string[] = [];
				for (const rawLine of frame.split("\n")) {
					if (rawLine.startsWith(":")) continue;
					if (rawLine.startsWith("event:")) {
						eventName = rawLine.slice("event:".length).trim();
					} else if (rawLine.startsWith("data:")) {
						dataLines.push(rawLine.slice("data:".length).trim());
					}
				}
				if (dataLines.length > 0) {
					try {
						events.push({
							event: eventName,
							data: JSON.parse(dataLines.join("\n")) as T,
						});
					} catch {}
				}
			}
			if (predicate(events)) break;
		}
		if (readResult.done) break;
	}
	try {
		await reader.cancel();
	} catch {}
	return events;
}

describe("Parallel parsing, streaming sync, and live session tailing", () => {
	test("readJsonlDelta reads only newly appended bytes and resets on truncation", () => {
		const filePath = path.join(tmpRoot, "delta-tail.jsonl");
		writeFileSync(filePath, `${JSON.stringify({ seq: 1 })}\n`, "utf8");
		const cursor: JsonlFileCursor = {
			filePath,
			byteOffset: 0,
			partialLine: "",
			mtimeMs: 0,
			size: 0,
			lineCount: 0,
		};

		const first = readJsonlDelta(cursor);
		expect(first.reset).toBe(false);
		expect(first.lines).toEqual([{ seq: 1 }]);

		// Partial write (no trailing newline yet) must buffer safely.
		appendFileSync(filePath, '{"seq":', "utf8");
		const partial = readJsonlDelta(cursor);
		expect(partial.lines).toEqual([]);

		// Completing the line yields only seq 2.
		appendFileSync(filePath, "2}\n", "utf8");
		const second = readJsonlDelta(cursor);
		expect(second.reset).toBe(false);
		expect(second.lines).toEqual([{ seq: 2 }]);

		// Truncation/rotation triggers reset.
		writeFileSync(filePath, `${JSON.stringify({ seq: 9 })}\n`, "utf8");
		const truncated = readJsonlDelta(cursor);
		expect(truncated.reset).toBe(true);
		expect(truncated.lines).toEqual([{ seq: 9 }]);
	});

	test("runStreamingSync streams incremental batches with parallel workers and supports cancellation", async () => {
		for (let i = 0; i < 45; i += 1) {
			writeCodexSession(`perf-batch-${i}`, `Task ${i}`);
		}
		const dbPath = path.join(tmpRoot, "parallel-sync.sqlite");
		const db = openStoreDatabase(dbPath);
		try {
			const codexBatches: number[] = [];
			const result = await runStreamingSync({
				db,
				catalog: null,
				rules: {},
				useWorkers: true,
				concurrency: 3,
				targetHarnesses: new Set(["codex"]),
				onBatch: (batch) => {
					if (batch.harness === "codex") {
						codexBatches.push(batch.sessionIds.length);
					}
				},
			});
			expect(result.cancelled).toBe(false);
			expect(result.updatedHarnesses).toContain("codex");
			// 45 sessions split across chunkSize=30 should produce >= 2 streaming batches.
			expect(codexBatches.length).toBeGreaterThanOrEqual(2);
			expect(codexBatches.reduce((a, b) => a + b, 0)).toBe(45);

			// Pre-aborted signal returns cancelled: true cleanly without throwing.
			const controller = new AbortController();
			controller.abort();
			const cancelledResult = await runStreamingSync({
				db,
				catalog: null,
				rules: {},
				useWorkers: true,
				concurrency: 2,
				force: true,
				signal: controller.signal,
			});
			expect(cancelledResult.cancelled).toBe(true);
		} finally {
			db.close();
		}
	});

	test("DataStore.ensureHydrated is non-blocking and /api/events + /api/refresh/cancel + settings work", async () => {
		const dbPath = path.join(tmpRoot, "api-streaming.sqlite");
		const localStore = new DataStore();
		localStore.configure({ dbPath, useIndexWorker: true });
		try {
			// ensureHydrated resolves immediately with ready=true even on an empty DB.
			await localStore.ensureHydrated();
			expect(localStore.isReady).toBe(true);
			const initialStatus = localStore.status();
			expect(initialStatus.ready).toBe(true);
			expect(initialStatus.syncState).toBeDefined();
		} finally {
			localStore.close();
		}

		store.configure({ dbPath, useIndexWorker: true });
		const srv = startServer({
			port: 0,
			hostname: "127.0.0.1",
			dbPath,
			useIndexWorker: true,
		});
		const baseUrl = `http://127.0.0.1:${srv.port}`;

		try {
			// Update new perf & UI settings keys via PUT /api/settings
			const putRes = await fetch(`${baseUrl}/api/settings`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					liveTrackingEnabled: true,
					syncConcurrency: 4,
					defaultSessionSidebarOpen: false,
					inspectorDefaultMode: "inline",
					workBlockMaxHeight: "tall",
					defaultShowRawIo: false,
				}),
			});
			expect(putRes.status).toBe(200);
			const updatedSettings = (await putRes.json()) as Record<string, unknown>;
			expect(updatedSettings.syncConcurrency).toBe(4);
			expect(updatedSettings.inspectorDefaultMode).toBe("inline");
			expect(updatedSettings.workBlockMaxHeight).toBe("tall");

			// Invalid syncConcurrency rejected with 400
			const badRes = await fetch(`${baseUrl}/api/settings`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ syncConcurrency: 99 }),
			});
			expect(badRes.status).toBe(400);

			// SSE /api/events emits initial sync:status and sync:batch/sync:done on force refresh
			const eventsAbort = new AbortController();
			const eventsRes = await fetch(`${baseUrl}/api/events`, {
				signal: eventsAbort.signal,
			});
			expect(eventsRes.status).toBe(200);
			expect(eventsRes.headers.get("content-type")).toContain(
				"text/event-stream",
			);

			const refreshRes = await fetch(`${baseUrl}/api/refresh`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ force: true }),
			});
			expect(refreshRes.status).toBe(202);

			const received = await readSseEvents<StatusPayload | SyncBatchEvent>(
				eventsRes,
				(evs) => evs.some((e) => e.event === "sync:done"),
				10_000,
			);
			eventsAbort.abort();
			expect(received.some((e) => e.event === "sync:status")).toBe(true);
			expect(received.some((e) => e.event === "sync:done")).toBe(true);

			// POST /api/refresh/cancel returns clean 200 payload
			const cancelRes = await handleApi(
				new Request("http://127.0.0.1:4317/api/refresh/cancel", {
					method: "POST",
				}),
				new URL("http://127.0.0.1:4317/api/refresh/cancel"),
			);
			expect(cancelRes.status).toBe(200);
			const cancelBody = (await cancelRes.json()) as {
				cancelled: boolean;
				status: StatusPayload;
			};
			expect(typeof cancelBody.cancelled).toBe("boolean");
			expect(cancelBody.status).toBeDefined();
		} finally {
			srv.server.stop();
			store.close();
		}
	});

	test("GET /api/sessions/:harness/:sessionId/stream emits incremental session:delta on live file append", async () => {
		const sessionId = "live-codex-tail-1";
		const filePath = writeCodexSession(sessionId, "Initial prompt");
		const dbPath = path.join(tmpRoot, "live-stream.sqlite");
		store.configure({ dbPath, useIndexWorker: false });
		await store.start();
		const srv = startServer({
			port: 0,
			hostname: "127.0.0.1",
			dbPath,
			useIndexWorker: false,
		});
		const baseUrl = `http://127.0.0.1:${srv.port}`;

		try {
			const abort = new AbortController();
			const streamRes = await fetch(
				`${baseUrl}/api/sessions/codex/${sessionId}/stream?level=agent_full`,
				{ signal: abort.signal },
			);
			expect(streamRes.status).toBe(200);
			expect(streamRes.headers.get("content-type")).toContain(
				"text/event-stream",
			);

			// Append a new assistant reply and token_usage_record after short delay
			setTimeout(() => {
				appendFileSync(
					filePath,
					`${[
						JSON.stringify({
							type: "response_item",
							timestamp: "2026-12-01T10:00:10.000Z",
							payload: {
								type: "message",
								role: "assistant",
								phase: "final_answer",
								content: [{ type: "output_text", text: "Live delta reply!" }],
							},
						}),
						JSON.stringify({
							type: "token_usage_record",
							timestamp: "2026-12-01T10:00:11.000Z",
							payload: {
								turn_id: "turn-1",
								response_id: `resp-${sessionId}-2`,
								usage: {
									input_tokens: 50,
									output_tokens: 25,
									cached_input_tokens: 0,
									reasoning_output_tokens: 0,
								},
							},
						}),
					].join("\n")}\n`,
					"utf8",
				);
			}, 150);

			const events = await readSseEvents<LiveSessionDeltaEvent>(
				streamRes,
				(evs) => evs.some((e) => e.event === "session:delta"),
				6000,
			);
			abort.abort();

			const deltaEvent = events.find((e) => e.event === "session:delta");
			expect(deltaEvent).toBeDefined();
			expect(deltaEvent?.data.isLive).toBe(true);
			// Initial uncached input = 120 - 20 = 100; delta input = 50 => total 150.
			expect(deltaEvent?.data.summary.totals.inputTokens).toBe(150);
			expect(deltaEvent?.data.summary.totals.outputTokens).toBe(65);
			expect(
				deltaEvent?.data.items.some((item) =>
					item.text?.includes("Live delta reply!"),
				),
			).toBe(true);
		} finally {
			srv.server.stop();
			store.close();
		}
	});

	test("GET /api/sessions/antigravity/:sessionId/stream tails new WAL steps and gen_metadata rows incrementally", async () => {
		const varint = (value: number): number[] => {
			const out: number[] = [];
			let v = value >>> 0;
			while (v >= 0x80) {
				out.push((v & 0x7f) | 0x80);
				v >>>= 7;
			}
			out.push(v);
			return out;
		};
		const bytesField = (field: number, payload: Uint8Array): Uint8Array => {
			const header = new Uint8Array([
				...varint((field << 3) | 2),
				...varint(payload.length),
			]);
			const out = new Uint8Array(header.length + payload.length);
			out.set(header, 0);
			out.set(payload, header.length);
			return out;
		};
		const intField = (field: number, value: number): Uint8Array =>
			new Uint8Array([...varint((field << 3) | 0), ...varint(value)]);
		const textField = (field: number, text: string): Uint8Array =>
			bytesField(field, new TextEncoder().encode(text));
		const concatBytes = (...chunks: Uint8Array[]): Uint8Array => {
			const total = chunks.reduce((sum, c) => sum + c.length, 0);
			const out = new Uint8Array(total);
			let offset = 0;
			for (const chunk of chunks) {
				out.set(chunk, offset);
				offset += chunk.length;
			}
			return out;
		};

		const sessionId = "ag-live-wal-1";
		const agConvDir = path.join(
			process.env.ANTIGRAVITY_HOME as string,
			"conversations",
		);
		mkdirSync(agConvDir, { recursive: true });
		const agDbPath = path.join(agConvDir, `${sessionId}.db`);

		const agDb = new Database(agDbPath, { create: true });
		agDb.exec(`
			PRAGMA journal_mode = WAL;
			CREATE TABLE trajectory_metadata_blob (data BLOB);
			CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
			CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
		`);
		const trajBlob = bytesField(7, textField(1, ""));
		agDb
			.prepare("INSERT INTO trajectory_metadata_blob (data) VALUES (?)")
			.run(concatBytes(textField(7, "file:///workspace/ag-live"), trajBlob));

		const userPayload = bytesField(19, textField(2, "Start AG live session"));
		agDb
			.prepare(
				"INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)",
			)
			.run(0, 14, 3, null, userPayload);

		const gen0 = bytesField(
			1,
			concatBytes(
				textField(19, "gemini-2.5-pro"),
				bytesField(
					4,
					concatBytes(
						intField(2, 100),
						intField(3, 40),
						textField(11, "req-ag-0"),
					),
				),
			),
		);
		agDb
			.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)")
			.run(0, gen0);

		const storeDbPath = path.join(tmpRoot, "ag-live-store.sqlite");
		store.configure({ dbPath: storeDbPath, useIndexWorker: false });
		await store.start();
		const srv = startServer({
			port: 0,
			hostname: "127.0.0.1",
			dbPath: storeDbPath,
			useIndexWorker: false,
		});
		const baseUrl = `http://127.0.0.1:${srv.port}`;

		try {
			const abort = new AbortController();
			const streamRes = await fetch(
				`${baseUrl}/api/sessions/antigravity/${sessionId}/stream?level=agent_full`,
				{ signal: abort.signal },
			);
			expect(streamRes.status).toBe(200);

			// Write a new step + gen_metadata into WAL without closing/checkpointing agDb
			setTimeout(() => {
				const assistantPayload = bytesField(
					20,
					textField(1, "Antigravity WAL live reply!"),
				);
				agDb
					.prepare(
						"INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)",
					)
					.run(1, 15, 3, null, assistantPayload);
				const gen1 = bytesField(
					1,
					concatBytes(
						textField(19, "gemini-2.5-pro"),
						bytesField(
							4,
							concatBytes(
								intField(2, 80),
								intField(3, 30),
								textField(11, "req-ag-1"),
							),
						),
					),
				);
				agDb
					.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)")
					.run(1, gen1);
			}, 150);

			const events = await readSseEvents<LiveSessionDeltaEvent>(
				streamRes,
				(evs) => evs.some((e) => e.event === "session:delta"),
				6000,
			);
			abort.abort();

			const deltaEvent = events.find((e) => e.event === "session:delta");
			expect(deltaEvent).toBeDefined();
			expect(deltaEvent?.data.isLive).toBe(true);
			expect(deltaEvent?.data.summary.totals.inputTokens).toBe(180);
			expect(deltaEvent?.data.summary.totals.outputTokens).toBe(70);
			expect(
				deltaEvent?.data.items.some((item) =>
					item.text?.includes("Antigravity WAL live reply!"),
				),
			).toBe(true);
		} finally {
			srv.server.stop();
			store.close();
			agDb.close();
		}
	});
});
