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
import { handleApi } from "../../server/api";
import { renderSingleSessionExport } from "../../server/data/session-export";
import { store } from "../../server/data/store";

type StreamEvent =
	| {
			type: "progress";
			completed: number;
			total: number;
			currentTitle?: string;
	  }
	| {
			type: "done";
			result: {
				path: string;
				filename: string;
				bytes: number;
				filesWritten?: number;
				subagentCount?: number;
			};
			fileBase64?: string;
			filename?: string;
			contentType?: string;
	  }
	| {
			type: "error";
			error: string;
	  };

function parseNdjson(text: string): StreamEvent[] {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => JSON.parse(line) as StreamEvent);
}

function readZip(bytes: Uint8Array): Map<string, string> {
	const buf = Buffer.from(bytes);
	const out = new Map<string, string>();
	let offset = 0;
	while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
		const method = buf.readUInt16LE(offset + 8);
		const compressedSize = buf.readUInt32LE(offset + 18);
		const nameLen = buf.readUInt16LE(offset + 26);
		const extraLen = buf.readUInt16LE(offset + 28);
		const nameStart = offset + 30;
		const dataStart = nameStart + nameLen + extraLen;
		const name = buf.subarray(nameStart, nameStart + nameLen).toString("utf8");
		const payload = buf.subarray(dataStart, dataStart + compressedSize);
		out.set(
			name,
			method === 8
				? inflateRawSync(payload).toString("utf8")
				: payload.toString("utf8"),
		);
		offset = dataStart + compressedSize;
	}
	return out;
}

describe("Single-session worker export & NDJSON streaming", () => {
	const suiteTmp = path.join(
		os.tmpdir(),
		`ct-single-export-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
	);
	const dbPath = path.join(suiteTmp, "store.db");
	const codexHome = path.join(suiteTmp, "codex");

	let originalEnv: Record<string, string | undefined>;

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
			"XDG_CONFIG_HOME",
			"XDG_DATA_HOME",
			"XDG_CACHE_HOME",
		] as const;
		originalEnv = {};
		for (const key of envKeys) {
			originalEnv[key] = process.env[key];
		}

		const mockHome = path.join(suiteTmp, "home");
		mkdirSync(suiteTmp, { recursive: true });
		mkdirSync(mockHome, { recursive: true });
		mkdirSync(codexHome, { recursive: true });

		process.env.HOME = mockHome;
		process.env.CODEX_HOME = codexHome;
		process.env.DSH_HOME = path.join(suiteTmp, "dsh");
		process.env.OPENCODE_DATA_DIR = path.join(suiteTmp, "opencode");
		process.env.OPENCODE_DB = path.join(suiteTmp, "opencode.db");
		process.env.COMMANDCODE_HOME = path.join(suiteTmp, "commandcode");
		process.env.ANTIGRAVITY_HOME = path.join(suiteTmp, "antigravity");
		process.env.T3_USER_DATA_DIR = path.join(suiteTmp, "t3");
		process.env.CLAUDE_CONFIG_DIR = path.join(suiteTmp, "claude");
		process.env.AIDER_HOME = path.join(suiteTmp, "aider");
		process.env.GOOSE_PATH_ROOT = path.join(suiteTmp, "goose");
		process.env.OPENHANDS_DIR = path.join(suiteTmp, "openhands");
		process.env.OPENHANDS_CONVERSATIONS_DIR = path.join(
			suiteTmp,
			"openhands",
			"conversations",
		);
		process.env.XDG_CONFIG_HOME = path.join(suiteTmp, "xdg-config");
		process.env.XDG_DATA_HOME = path.join(suiteTmp, "xdg-data");
		process.env.XDG_CACHE_HOME = path.join(suiteTmp, "xdg-cache");

		for (const key of envKeys) {
			if (key !== "OPENCODE_DB") {
				const dir = process.env[key];
				if (dir) mkdirSync(dir, { recursive: true });
			}
		}

		const codexSessionsDir = path.join(codexHome, "sessions");
		mkdirSync(codexSessionsDir, { recursive: true });
		const writeRollout = (
			filename: string,
			rows: Record<string, unknown>[],
		) => {
			writeFileSync(
				path.join(codexSessionsDir, filename),
				rows.map((row) => JSON.stringify(row)).join("\n"),
				"utf8",
			);
		};

		writeRollout("rollout-2026-04-01T10-00-00-stream-parent.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-04-01T10:00:00.000Z",
				payload: {
					id: "stream-parent",
					timestamp: "2026-04-01T10:00:00.000Z",
					cwd: "/workspace/stream-test",
				},
			},
			{
				type: "turn_context",
				timestamp: "2026-04-01T10:00:00.500Z",
				payload: { model: "gpt-5" },
			},
			{
				type: "event_msg",
				timestamp: "2026-04-01T10:00:00.800Z",
				payload: { type: "task_started", turn_id: "turn-1" },
			},
			{
				type: "response_item",
				timestamp: "2026-04-01T10:00:01.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "First turn request." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-04-01T10:00:05.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "First turn answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-04-01T10:00:06.000Z",
				payload: { usage: { input_tokens: 100, output_tokens: 20 } },
			},
			{
				type: "event_msg",
				timestamp: "2026-04-01T10:04:59.000Z",
				payload: { type: "task_started", turn_id: "turn-2" },
			},
			{
				type: "response_item",
				timestamp: "2026-04-01T10:05:00.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Second turn request." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-04-01T10:05:05.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Second turn answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-04-01T10:05:06.000Z",
				payload: { usage: { input_tokens: 150, output_tokens: 30 } },
			},
			{
				type: "event_msg",
				timestamp: "2026-04-01T10:14:59.000Z",
				payload: { type: "task_started", turn_id: "turn-3" },
			},
			{
				type: "response_item",
				timestamp: "2026-04-01T10:15:00.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Third turn request." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-04-01T10:15:05.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Third turn answer." }],
				},
			},
			{
				type: "token_usage_record",
				timestamp: "2026-04-01T10:15:06.000Z",
				payload: { usage: { input_tokens: 200, output_tokens: 40 } },
			},
		]);

		writeRollout("rollout-2026-04-01T10-00-02-stream-sub-early.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-04-01T10:00:02.000Z",
				payload: {
					id: "stream-sub-early",
					timestamp: "2026-04-01T10:00:02.000Z",
					cwd: "/workspace/stream-test",
					source: {
						subagent: {
							thread_spawn: {
								parent_thread_id: "stream-parent",
								agent_role: "explorer",
							},
						},
					},
				},
			},
			{
				type: "response_item",
				timestamp: "2026-04-01T10:00:03.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Inspect early code." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-04-01T10:00:04.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Early subagent findings." }],
				},
			},
		]);

		writeRollout("rollout-2026-04-01T10-15-02-stream-sub-late.jsonl", [
			{
				type: "session_meta",
				timestamp: "2026-04-01T10:15:02.000Z",
				payload: {
					id: "stream-sub-late",
					timestamp: "2026-04-01T10:15:02.000Z",
					cwd: "/workspace/stream-test",
					source: {
						subagent: {
							thread_spawn: {
								parent_thread_id: "stream-parent",
								agent_role: "worker",
							},
						},
					},
				},
			},
			{
				type: "response_item",
				timestamp: "2026-04-01T10:15:03.000Z",
				payload: {
					type: "message",
					role: "user",
					content: [{ type: "text", text: "Run late verification." }],
				},
			},
			{
				type: "response_item",
				timestamp: "2026-04-01T10:15:04.000Z",
				payload: {
					type: "message",
					role: "assistant",
					content: [{ type: "text", text: "Late subagent findings." }],
				},
			},
		]);

		store.configure({ dbPath, skipAutoPricingRefresh: true });
		await store.start();
		await store.ensureReady();
	});

	afterAll(() => {
		store.configure({ skipAutoPricingRefresh: false });
		store.close();
		for (const [key, val] of Object.entries(originalEnv)) {
			if (val === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = val;
			}
		}
		try {
			rmSync(suiteTmp, { recursive: true, force: true });
		} catch {}
	});

	async function postExport(
		sessionId: string,
		body: Record<string, unknown>,
		signal?: AbortSignal,
	) {
		const url = new URL(
			`http://localhost:4317/api/sessions/codex/${encodeURIComponent(sessionId)}/export`,
		);
		const req = new Request(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
			signal,
		});
		return handleApi(req, url);
	}

	test("streams NDJSON progress and writes turn-scoped parent + subagent files asynchronously", async () => {
		const outDir = path.join(suiteTmp, "stream-disk-scoped");
		const res = await postExport("stream-parent", {
			level: "chat",
			includeTimestamps: false,
			includeTokenStats: true,
			includeSubagents: true,
			scopeSubagentsToRange: true,
			turnStart: 1,
			turnEnd: 2,
			directory: outDir,
			stream: true,
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toContain("application/x-ndjson");

		const events = parseNdjson(await res.text());
		const progressEvents = events.filter((e) => e.type === "progress");
		const doneEvent = events.find((e) => e.type === "done");

		expect(progressEvents.length).toBeGreaterThanOrEqual(3);
		expect(progressEvents[0]).toMatchObject({ completed: 0, total: 3 });
		expect(progressEvents.at(-1)).toMatchObject({ completed: 3, total: 3 });
		expect(doneEvent?.type).toBe("done");
		if (doneEvent?.type !== "done") throw new Error("Expected done event");

		expect(doneEvent.result.filename).toContain("-turns-1-2.md");
		expect(doneEvent.result.filesWritten).toBe(2);
		expect(doneEvent.result.subagentCount).toBe(1);
		expect(existsSync(doneEvent.result.path)).toBe(true);

		const parentMd = readFileSync(doneEvent.result.path, "utf8");
		expect(parentMd).toContain("Turns: 1-2 / 3");
		expect(parentMd).toContain("First turn answer.");
		expect(parentMd).toContain("Second turn answer.");
		expect(parentMd).not.toContain("Third turn answer.");

		const subDir = path.join(path.dirname(doneEvent.result.path), "subagents");
		const subFiles = readdirSync(subDir);
		expect(subFiles.length).toBe(1);
		const subMd = readFileSync(
			path.join(subDir, subFiles[0] as string),
			"utf8",
		);
		expect(subMd).toContain("Early subagent findings.");
		expect(subMd).not.toContain("Late subagent findings.");
	});

	test("streams browser download as Markdown when no subagents and as ZIP when subagents are included", async () => {
		const mdRes = await postExport("stream-parent", {
			level: "chat",
			includeSubagents: false,
			download: true,
			stream: true,
		});
		expect(mdRes.status).toBe(200);
		const mdEvents = parseNdjson(await mdRes.text());
		const mdDone = mdEvents.find((e) => e.type === "done");
		expect(mdDone?.type).toBe("done");
		if (mdDone?.type !== "done")
			throw new Error("Expected markdown done event");
		expect(mdDone.contentType).toContain("text/markdown");
		expect(mdDone.filename?.endsWith(".md")).toBe(true);
		expect(mdDone.fileBase64).toBeTruthy();
		const decodedMd = Buffer.from(mdDone.fileBase64 ?? "", "base64").toString(
			"utf8",
		);
		expect(decodedMd).toContain("First turn answer.");
		expect(decodedMd).toContain("Third turn answer.");

		const zipRes = await postExport("stream-parent", {
			level: "chat",
			includeSubagents: true,
			scopeSubagentsToRange: false,
			turnStart: 1,
			turnEnd: 2,
			download: true,
			stream: true,
		});
		expect(zipRes.status).toBe(200);
		const zipEvents = parseNdjson(await zipRes.text());
		const zipDone = zipEvents.find((e) => e.type === "done");
		expect(zipDone?.type).toBe("done");
		if (zipDone?.type !== "done") throw new Error("Expected zip done event");
		expect(zipDone.contentType).toBe("application/zip");
		expect(zipDone.filename).toContain("-turns-1-2.zip");
		expect(zipDone.result.filesWritten).toBe(3);
		expect(zipDone.result.subagentCount).toBe(2);

		const entries = readZip(Buffer.from(zipDone.fileBase64 ?? "", "base64"));
		expect(entries.size).toBe(3);
		const combined = [...entries.values()].join("\n");
		expect(combined).toContain("First turn answer.");
		expect(combined).not.toContain("Third turn answer.");
		expect(combined).toContain("Early subagent findings.");
		expect(combined).toContain("Late subagent findings.");
	});

	test("emits structured NDJSON error event for missing session or empty turn range", async () => {
		const missingRes = await postExport("does-not-exist", {
			level: "chat",
			stream: true,
		});
		expect(missingRes.status).toBe(200);
		const missingEvents = parseNdjson(await missingRes.text());
		const missingErr = missingEvents.find((e) => e.type === "error");
		expect(missingErr).toEqual({ type: "error", error: "Session not found" });

		const outOfRangeRes = await postExport("stream-parent", {
			level: "chat",
			turnStart: 99,
			turnEnd: 100,
			stream: true,
		});
		expect(outOfRangeRes.status).toBe(200);
		const rangeEvents = parseNdjson(await outOfRangeRes.text());
		const rangeErr = rangeEvents.find((e) => e.type === "error");
		expect(rangeErr).toEqual({
			type: "error",
			error: "No messages in the selected turn range at this detail level",
		});
	});

	test("aborts isolated single-session worker cleanly via AbortSignal without writing files or emitting error events", async () => {
		const controller = new AbortController();
		const promise = renderSingleSessionExport("codex:stream-parent", "chat", {
			includeSubagents: true,
			signal: controller.signal,
		});
		controller.abort();
		await expect(promise).rejects.toMatchObject({ name: "AbortError" });

		const abortDir = path.join(suiteTmp, "stream-aborted-out");
		const httpController = new AbortController();
		httpController.abort();
		const abortedRes = await postExport(
			"stream-parent",
			{
				level: "chat",
				includeSubagents: true,
				directory: abortDir,
				stream: true,
			},
			httpController.signal,
		);
		expect(abortedRes.status).toBe(200);
		const events = parseNdjson(await abortedRes.text());
		expect(events.some((e) => e.type === "error")).toBe(false);
		expect(events.some((e) => e.type === "done")).toBe(false);
		expect(existsSync(abortDir)).toBe(false);
	});
});
