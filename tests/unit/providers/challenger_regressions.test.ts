import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MockOsEnvProvider } from "../../../src/platform/env";
import { DefaultPlatformPathService } from "../../../src/platform/paths";
import { FactoryProvider } from "../../../src/providers/factory";
import { MuxProvider } from "../../../src/providers/mux";
import { OpenClawProvider } from "../../../src/providers/openclaw";
import {
	normalizeToolOperations,
	verbForTool,
} from "../../../src/tools/normalize";

function makeTempSandbox(prefix: string): {
	homeDir: string;
	paths: DefaultPlatformPathService;
	cleanup: () => void;
} {
	const homeDir = mkdtempSync(path.join(os.tmpdir(), prefix));
	const paths = new DefaultPlatformPathService(
		new MockOsEnvProvider({
			platform: "darwin",
			home: homeDir,
		}),
	);
	return {
		homeDir,
		paths,
		cleanup: () => rmSync(homeDir, { recursive: true, force: true }),
	};
}

describe("R2 harness and normalization challenger regressions", () => {
	test("OpenClawProvider skips corrupt .jsonl.zst files without crashing discovery, usage, or transcripts", async () => {
		const sandbox = makeTempSandbox("ct-reg-openclaw-");
		try {
			const sessionsDir = path.join(
				sandbox.homeDir,
				".openclaw",
				"agents",
				"main",
				"sessions",
			);
			mkdirSync(sessionsDir, { recursive: true });
			writeFileSync(
				path.join(sessionsDir, "valid-session.jsonl"),
				[
					JSON.stringify({
						type: "session",
						id: "s-valid",
						timestamp: "2026-01-01T00:00:00Z",
					}),
					JSON.stringify({
						type: "message",
						id: "u1",
						message: { role: "user", content: "Hello" },
					}),
					JSON.stringify({
						type: "message",
						id: "a1",
						message: {
							role: "assistant",
							model: "claude-sonnet-4",
							content: "Hi there",
							usage: { input: 100, output: 50 },
						},
					}),
				].join("\n"),
			);
			writeFileSync(
				path.join(sessionsDir, "corrupt-archive.jsonl.zst"),
				Buffer.from("not-valid-zstd-frame"),
			);

			const provider = new OpenClawProvider();
			const discovered = await provider.discoverSessions(sandbox.paths);
			expect(discovered.map((item) => item.sessionId)).toContain("s-valid");

			const usage = await provider.readUsage(sandbox.paths);
			expect(usage.records).toHaveLength(1);
			expect(usage.records[0]?.sessionId).toBe("s-valid");
			expect(usage.records[0]?.inputTokens).toBe(100);

			const transcripts = await provider.readTranscripts(sandbox.paths);
			expect(transcripts.sessions.map((s) => s.sessionId)).toContain("s-valid");
		} finally {
			sandbox.cleanup();
		}
	});

	test("MuxProvider falls back to chat.jsonl usage and message counts when session-usage.json is corrupt JSON", async () => {
		const sandbox = makeTempSandbox("ct-reg-mux-");
		try {
			const sessionDir = path.join(
				sandbox.homeDir,
				".mux",
				"sessions",
				"mux-corrupt-usage",
			);
			mkdirSync(sessionDir, { recursive: true });
			writeFileSync(
				path.join(sessionDir, "session-usage.json"),
				'{"byModel":{',
			);
			writeFileSync(
				path.join(sessionDir, "chat.jsonl"),
				[
					JSON.stringify({
						id: "u1",
						role: "user",
						parts: [{ type: "text", text: "Fix build" }],
					}),
					JSON.stringify({
						id: "a1",
						role: "assistant",
						model: "anthropic:claude-3-5-sonnet",
						metadata: {
							usage: {
								inputTokens: 120,
								cachedInputTokens: 40,
								outputTokens: 30,
							},
						},
					}),
				].join("\n"),
			);

			const provider = new MuxProvider();
			const usage = await provider.readUsage(sandbox.paths);
			expect(usage.records).toHaveLength(1);
			expect(usage.records[0]?.sessionId).toBe("mux-corrupt-usage");
			expect(usage.records[0]?.inputTokens).toBe(80);
			expect(usage.records[0]?.cacheReadTokens).toBe(40);
			expect(usage.records[0]?.outputTokens).toBe(30);
			expect(usage.messages.get("mux-corrupt-usage")).toBe(1);
		} finally {
			sandbox.cleanup();
		}
	});

	test("FactoryProvider retains child session .settings.json usage when parent .settings.json lacks childInclusiveTokenUsageBySessionId", async () => {
		const sandbox = makeTempSandbox("ct-reg-factory-");
		try {
			const projectDir = path.join(
				sandbox.homeDir,
				".factory",
				"sessions",
				"project-a",
			);
			mkdirSync(projectDir, { recursive: true });
			writeFileSync(
				path.join(projectDir, "parent-1.jsonl"),
				`${JSON.stringify({
					type: "session_start",
					id: "parent-1",
					timestamp: "2026-01-01T00:00:00Z",
				})}\n`,
			);
			writeFileSync(
				path.join(projectDir, "parent-1.settings.json"),
				JSON.stringify({
					model: "claude-sonnet-4",
					tokenUsage: { inputTokens: 100, outputTokens: 20 },
				}),
			);
			writeFileSync(
				path.join(projectDir, "child-1.jsonl"),
				`${JSON.stringify({
					type: "session_start",
					id: "child-1",
					callingSessionId: "parent-1",
					timestamp: "2026-01-01T00:01:00Z",
				})}\n`,
			);
			writeFileSync(
				path.join(projectDir, "child-1.settings.json"),
				JSON.stringify({
					model: "claude-sonnet-4",
					tokenUsage: { inputTokens: 40, outputTokens: 10 },
				}),
			);

			const provider = new FactoryProvider();
			const usage = await provider.readUsage(sandbox.paths);
			const bySession = new Map(
				usage.records.map((rec) => [rec.sessionId, rec]),
			);
			expect(bySession.get("parent-1")?.inputTokens).toBe(100);
			expect(bySession.get("child-1")?.inputTokens).toBe(40);
			expect(bySession.get("child-1")?.parentSessionId).toBe("parent-1");
		} finally {
			sandbox.cleanup();
		}
	});

	test("Kimi SearchWeb tool normalizes to webSearch rather than local search", () => {
		expect(verbForTool("SearchWeb")).toBe("webSearch");
		const ops = normalizeToolOperations({
			name: "SearchWeb",
			input: { query: "bun sqlite readonly" },
		});
		expect(ops[0]?.verb).toBe("webSearch");
	});
});
