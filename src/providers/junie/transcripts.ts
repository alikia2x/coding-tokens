import { readFileSync } from "node:fs";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	inferUnknownFinalMessages,
	newSession,
	textFromContent,
} from "../../transcripts/shared";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import { objectOrEmpty, textOrNull, timestampMs } from "../../util";
import {
	collectJunieSessions,
	JUNIE_SKIP_EVENT_KINDS,
	type JunieSessionFileMeta,
	junieEventKind,
} from "./discovery";

function parseJunieTranscript(
	meta: JunieSessionFileMeta,
): TranscriptSession | null {
	let rawContent: string;
	try {
		rawContent = readFileSync(meta.eventsPath, "utf-8");
	} catch {
		return null;
	}

	const transcript = newSession(
		"junie",
		meta.sessionId,
		meta.cwd,
		meta.startedAt,
		meta.title ?? undefined,
	);

	const seenRawLines = new Set<string>();
	const seenStepTexts = new Map<string, string>();
	let turnSeq = 0;

	const lines = rawContent.split(/\r?\n/);
	for (let idx = 0; idx < lines.length; idx++) {
		const trimmed = lines[idx]?.trim() ?? "";
		if (!trimmed || seenRawLines.has(trimmed)) continue;
		seenRawLines.add(trimmed);

		let row: Record<string, unknown>;
		try {
			row = objectOrEmpty(JSON.parse(trimmed));
		} catch {
			continue;
		}

		const kind = junieEventKind(row);
		if (!kind || JUNIE_SKIP_EVENT_KINDS.has(kind)) continue;

		const ts = timestampMs(row.timestampMs ?? row.timestamp) ?? meta.startedAt;
		const agentEvent =
			textOrNull(row.kind) === "SessionA2uxEvent"
				? objectOrEmpty(objectOrEmpty(row.event).agentEvent)
				: row;

		if (
			kind === "UserPromptEvent" ||
			kind === "UserResponseEvent" ||
			kind === "UserAsyncResponseEvent"
		) {
			const promptText = cleanUserMessage(
				"junie",
				textOrNull(row.presentablePrompt) ??
					textOrNull(row.prompt) ??
					textOrNull(row.response) ??
					textFromContent(row.message ?? row.text ?? agentEvent.prompt),
			);
			if (promptText) {
				turnSeq++;
				addItem(transcript, {
					id: `${meta.sessionId}-u-${idx}`,
					turnId: `turn-${turnSeq}`,
					role: "user",
					kind: "message",
					phase: "unknown",
					text: promptText,
					timestamp: ts,
				});
			}
			continue;
		}

		if (
			kind === "MarkdownBlockUpdatedEvent" ||
			kind === "ResultBlockUpdatedEvent"
		) {
			const turnId = `turn-${turnSeq || 1}`;
			const stepId =
				textOrNull(agentEvent.stepId) ??
				textOrNull(row.stepId) ??
				`${kind}-${turnId}`;
			const text =
				textOrNull(agentEvent.text) ??
				textOrNull(agentEvent.result) ??
				textFromContent(agentEvent.content ?? row.text ?? row.result);
			if (!text) continue;
			if (seenStepTexts.get(`${kind}:${stepId}`) === text) continue;
			seenStepTexts.set(`${kind}:${stepId}`, text);
			addItem(transcript, {
				id: `${meta.sessionId}-a-${idx}`,
				turnId,
				role: "assistant",
				kind: "message",
				phase: kind === "ResultBlockUpdatedEvent" ? "final" : "unknown",
				text,
				timestamp: ts,
			});
			continue;
		}

		if (kind === "ThinkingBlockUpdatedEvent" || kind === "ReasoningEvent") {
			const thought = textFromContent(
				agentEvent.thinking ?? agentEvent.text ?? agentEvent.content,
			);
			if (thought) {
				addItem(transcript, {
					id: `${meta.sessionId}-r-${idx}`,
					turnId: `turn-${turnSeq || 1}`,
					role: "assistant",
					kind: "reasoning",
					phase: "intermediate",
					text: thought,
					timestamp: ts,
				});
			}
			continue;
		}

		if (kind === "ToolCallEvent" || kind === "ToolUseEvent") {
			const turnId = `turn-${turnSeq || 1}`;
			const callId = textOrNull(
				agentEvent.callId ?? agentEvent.toolCallId ?? agentEvent.id,
			);
			const name = textOrNull(agentEvent.toolName ?? agentEvent.name) ?? "tool";
			addToolCall(
				transcript,
				name,
				agentEvent.input ?? agentEvent.arguments ?? agentEvent.args,
				callId,
				turnId,
				ts,
			);
			continue;
		}

		if (kind === "ToolResultEvent") {
			const turnId = `turn-${turnSeq || 1}`;
			const callId = textOrNull(
				agentEvent.callId ?? agentEvent.toolCallId ?? agentEvent.id,
			);
			const name = textOrNull(agentEvent.toolName ?? agentEvent.name) ?? "tool";
			const output = textFromContent(
				agentEvent.output ?? agentEvent.result ?? agentEvent.content,
			);
			addItem(transcript, {
				id: `${meta.sessionId}-tr-${idx}`,
				turnId,
				role: "tool",
				kind: "tool_result",
				phase: "intermediate",
				name,
				text: output,
				output: agentEvent.output ?? agentEvent.result ?? output,
				toolCallId: callId ?? undefined,
				status: agentEvent.isError === true ? "error" : undefined,
				timestamp: ts,
			});
		}
	}

	inferUnknownFinalMessages([transcript]);
	return transcript.items.length > 0 ? transcript : null;
}

export function readJunieSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	for (const meta of collectJunieSessions(paths)) {
		if (meta.sessionId === sessionId) {
			return parseJunieTranscript(meta);
		}
	}
	return null;
}

export function readJunieTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const metas = collectJunieSessions(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const meta of metas) {
		if (targetFiles && !targetFiles.has(meta.eventsPath)) continue;
		const parsed = parseJunieTranscript(meta);
		if (parsed) sessions.push(parsed);
	}

	return {
		harness: "junie",
		available: metas.length > 0,
		sessions,
		warnings,
	};
}
