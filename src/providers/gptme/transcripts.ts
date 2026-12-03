import { readFileSync } from "node:fs";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	inferFinalMessages,
	newSession,
} from "../../transcripts/shared";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import { objectOrEmpty, parseJsonl, textOrNull, timestampMs } from "../../util";
import {
	discoverGptmeEntries,
	findGptmeEntry,
	type GptmeSessionEntry,
	isGptmeAvailable,
} from "./discovery";

function buildGptmeTranscript(
	entry: GptmeSessionEntry,
): TranscriptSession | null {
	const raw = readFileSync(entry.filePath, "utf8");
	const startedAtMs = timestampMs(entry.startedAt);
	const session = newSession(
		"gptme",
		entry.sessionId,
		entry.cwd,
		startedAtMs,
		entry.title ?? undefined,
	);

	let turnIndex = 0;
	let currentTurnId = "turn-0";
	let seq = 0;

	for (const line of parseJsonl(raw)) {
		const row = objectOrEmpty(line);
		const role = textOrNull(row.role);
		if (!role || role === "system") continue;

		const ts = timestampMs(row.timestamp) ?? startedAtMs;

		if (role === "user") {
			const cleaned = cleanUserMessage("gptme", textOrNull(row.content) ?? "");
			if (!cleaned) continue;
			if (!session.title) session.title = cleaned.slice(0, 80);
			turnIndex += 1;
			currentTurnId = `turn-${turnIndex}`;
			addItem(session, {
				id: `user-${++seq}`,
				turnId: currentTurnId,
				role: "user",
				kind: "message",
				phase: "final",
				text: cleaned,
				timestamp: ts,
			});
			continue;
		}

		if (role === "assistant") {
			if (turnIndex === 0) {
				turnIndex = 1;
				currentTurnId = "turn-1";
			}

			const toolCalls = Array.isArray(row.tool_calls) ? row.tool_calls : [];
			for (const rawTc of toolCalls) {
				const tc = objectOrEmpty(rawTc);
				const fn = objectOrEmpty(tc.function);
				const name = textOrNull(fn.name ?? tc.name) ?? "tool";
				const callId = textOrNull(tc.id) ?? `call-${++seq}`;
				const args = fn.arguments ?? tc.arguments ?? tc.input ?? {};
				addToolCall(session, name, args, callId, currentTurnId, ts);
			}

			const content = textOrNull(row.content);
			if (content?.trim()) {
				addItem(session, {
					id: `assistant-${++seq}`,
					turnId: currentTurnId,
					role: "assistant",
					kind: "message",
					phase: toolCalls.length > 0 ? "intermediate" : "final",
					text: content,
					timestamp: ts,
				});
			}
			continue;
		}

		if (role === "tool") {
			if (turnIndex === 0) {
				turnIndex = 1;
				currentTurnId = "turn-1";
			}
			const content = textOrNull(row.content);
			if (!content?.trim()) continue;
			const toolCallId = textOrNull(row.tool_call_id ?? row.call_id);
			addItem(session, {
				id: `tool-res-${++seq}`,
				turnId: currentTurnId,
				role: "tool",
				kind: "tool_result",
				phase: "intermediate",
				output: content,
				toolCallId: toolCallId ?? undefined,
				status: "completed",
				timestamp: ts,
			});
		}
	}

	if (session.items.length === 0 && !session.title) return null;
	inferFinalMessages(session);
	return session;
}

export function readGptmeSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const entry = findGptmeEntry(paths, sessionId);
	if (!entry) return null;
	return buildGptmeTranscript(entry);
}

export function readGptmeTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const entries = discoverGptmeEntries(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const entry of entries) {
		if (targetFiles && !targetFiles.has(entry.filePath)) continue;
		try {
			const built = buildGptmeTranscript(entry);
			if (built) sessions.push(built);
		} catch (err) {
			warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return {
		harness: "gptme",
		available: isGptmeAvailable(paths),
		sessions,
		warnings,
	};
}
