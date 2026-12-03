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
import {
	objectOrEmpty,
	readJsonlFileSync,
	textOrNull,
	timestampMs,
} from "../../util";
import {
	collectKiroDiscoveredSources,
	type KiroDiscoveredSource,
	kiroSourcePrimaryFile,
	parseKiroJsonSafe,
} from "./discovery";

function parseKiroCliTranscript(
	src: Extract<KiroDiscoveredSource, { kind: "cli-file" }>,
): TranscriptSession | null {
	if (!src.jsonlPath) return null;
	const transcript = newSession(
		"kiro",
		src.sessionId,
		src.cwd,
		src.startedAt,
		src.title ?? undefined,
	);

	const rows = readJsonlFileSync(src.jsonlPath);
	const toolNameByCallId = new Map<string, string>();
	let turnSeq = 0;

	for (let idx = 0; idx < rows.length; idx++) {
		const row = objectOrEmpty(rows[idx]);
		const kind = textOrNull(row.kind) ?? textOrNull(row.type) ?? "";
		const data = objectOrEmpty(row.data);
		const payload = Object.keys(data).length > 0 ? data : row;
		const ts = timestampMs(payload.timestamp ?? row.timestamp) ?? src.startedAt;

		if (
			kind === "Prompt" ||
			kind === "user" ||
			textOrNull(payload.role) === "user"
		) {
			const prompt = cleanUserMessage(
				"kiro",
				textOrNull(payload.prompt) ??
					textFromContent(payload.content ?? payload.text),
			);
			if (prompt) {
				turnSeq++;
				addItem(transcript, {
					id: `${src.sessionId}-u-${idx}`,
					turnId: `turn-${turnSeq}`,
					role: "user",
					kind: "message",
					phase: "unknown",
					text: prompt,
					timestamp: ts,
				});
			}
			continue;
		}

		if (
			kind === "AssistantMessage" ||
			kind === "assistant" ||
			textOrNull(payload.role) === "assistant"
		) {
			const turnId = `turn-${turnSeq || 1}`;
			const text = textFromContent(
				payload.content ?? payload.response ?? payload.text,
			);
			if (text) {
				addItem(transcript, {
					id: `${src.sessionId}-a-${idx}`,
					turnId,
					role: "assistant",
					kind: "message",
					phase: "unknown",
					text,
					timestamp: ts,
				});
			}

			const toolUses = Array.isArray(payload.tool_uses)
				? payload.tool_uses
				: Array.isArray(payload.tool_calls)
					? payload.tool_calls
					: [];
			for (const rawTool of toolUses) {
				const tool = objectOrEmpty(rawTool);
				const callId = textOrNull(tool.id ?? tool.call_id);
				const name = textOrNull(tool.name) ?? "tool";
				if (callId) toolNameByCallId.set(callId, name);
				addToolCall(
					transcript,
					name,
					tool.args ?? tool.arguments ?? tool.input,
					callId,
					turnId,
					ts,
				);
			}
			continue;
		}

		if (kind === "ToolResults" || kind === "tool_result") {
			const turnId = `turn-${turnSeq || 1}`;
			const list = Array.isArray(payload.results)
				? payload.results
				: Array.isArray(payload.tool_use_results)
					? payload.tool_use_results
					: [payload];
			for (let rIdx = 0; rIdx < list.length; rIdx++) {
				const res = objectOrEmpty(list[rIdx]);
				const callId = textOrNull(res.tool_use_id ?? res.call_id ?? res.id);
				const name =
					textOrNull(res.name) ??
					(callId ? toolNameByCallId.get(callId) : undefined) ??
					"tool";
				const content = textFromContent(
					res.content ?? res.output ?? res.result,
				);
				addItem(transcript, {
					id: `${src.sessionId}-tr-${idx}-${rIdx}`,
					turnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					name,
					text: content,
					output: res.content ?? res.output ?? content,
					toolCallId: callId ?? undefined,
					status:
						res.status === "error" || res.is_error === true
							? "error"
							: undefined,
					timestamp: ts,
				});
			}
		}
	}

	inferUnknownFinalMessages([transcript]);
	return transcript.items.length > 0 ? transcript : null;
}

function parseKiroIdeDirTranscript(
	src: Extract<KiroDiscoveredSource, { kind: "ide-dir" }>,
): TranscriptSession | null {
	if (!src.messagesPath) return null;
	const transcript = newSession(
		"kiro",
		src.sessionId,
		src.cwd,
		src.startedAt,
		src.title ?? undefined,
	);

	const rows = readJsonlFileSync(src.messagesPath);
	const toolNameByCallId = new Map<string, string>();
	let turnSeq = 0;

	for (let idx = 0; idx < rows.length; idx++) {
		const row = objectOrEmpty(rows[idx]);
		const kind = textOrNull(row.kind ?? row.type ?? row.role) ?? "";
		const ts = timestampMs(row.timestamp) ?? src.startedAt;

		if (kind === "user" || kind === "human") {
			const cleaned = cleanUserMessage(
				"kiro",
				textFromContent(row.content ?? row.text ?? row.prompt),
			);
			if (cleaned) {
				turnSeq++;
				addItem(transcript, {
					id: `${src.sessionId}-u-${idx}`,
					turnId: `turn-${turnSeq}`,
					role: "user",
					kind: "message",
					phase: "unknown",
					text: cleaned,
					timestamp: ts,
				});
			}
		} else if (kind === "thinking" || kind === "reasoning") {
			const thought = textFromContent(row.content ?? row.text ?? row.thinking);
			if (thought) {
				addItem(transcript, {
					id: `${src.sessionId}-r-${idx}`,
					turnId: `turn-${turnSeq || 1}`,
					role: "assistant",
					kind: "reasoning",
					phase: "intermediate",
					text: thought,
					timestamp: ts,
				});
			}
		} else if (kind === "assistant") {
			const turnId = `turn-${turnSeq || 1}`;
			const text = textFromContent(row.content ?? row.text);
			if (text) {
				addItem(transcript, {
					id: `${src.sessionId}-a-${idx}`,
					turnId,
					role: "assistant",
					kind: "message",
					phase: "unknown",
					text,
					timestamp: ts,
				});
			}
		} else if (kind === "tool_call" || kind === "tool_use") {
			const turnId = `turn-${turnSeq || 1}`;
			const callId = textOrNull(row.toolCallId ?? row.call_id ?? row.id);
			const name = textOrNull(row.toolName ?? row.name) ?? "tool";
			if (callId) toolNameByCallId.set(callId, name);
			addToolCall(
				transcript,
				name,
				row.input ?? row.args ?? row.arguments,
				callId,
				turnId,
				ts,
			);
		} else if (kind === "tool_result") {
			const turnId = `turn-${turnSeq || 1}`;
			const callId = textOrNull(
				row.toolCallId ?? row.tool_use_id ?? row.call_id ?? row.id,
			);
			const name =
				textOrNull(row.toolName ?? row.name) ??
				(callId ? toolNameByCallId.get(callId) : undefined) ??
				"tool";
			const output = textFromContent(row.output ?? row.content ?? row.result);
			addItem(transcript, {
				id: `${src.sessionId}-tr-${idx}`,
				turnId,
				role: "tool",
				kind: "tool_result",
				phase: "intermediate",
				name,
				text: output,
				output: row.output ?? row.content ?? output,
				toolCallId: callId ?? undefined,
				status:
					row.isError === true || row.is_error === true ? "error" : undefined,
				timestamp: ts,
			});
		}
	}

	inferUnknownFinalMessages([transcript]);
	return transcript.items.length > 0 ? transcript : null;
}

function parseKiroIdeWorkspaceTranscript(
	src: Extract<KiroDiscoveredSource, { kind: "ide-workspace" }>,
): TranscriptSession | null {
	const data = parseKiroJsonSafe(src.filePath);
	const history = Array.isArray(data.history) ? data.history : [];
	const transcript = newSession(
		"kiro",
		src.sessionId,
		src.cwd,
		src.startedAt,
		src.title ?? undefined,
	);

	let turnSeq = 0;
	for (let idx = 0; idx < history.length; idx++) {
		const entry = objectOrEmpty(history[idx]);
		const msg = objectOrEmpty(entry.message);
		const role = textOrNull(msg.role);
		const text = textFromContent(msg.content);
		const ts = timestampMs(entry.timestamp) ?? src.startedAt;
		if (role === "user" && text) {
			const cleaned = cleanUserMessage("kiro", text);
			if (cleaned) {
				turnSeq++;
				addItem(transcript, {
					id: `${src.sessionId}-u-${idx}`,
					turnId: `turn-${turnSeq}`,
					role: "user",
					kind: "message",
					phase: "unknown",
					text: cleaned,
					timestamp: ts,
				});
			}
		} else if (role === "assistant" && text) {
			addItem(transcript, {
				id: `${src.sessionId}-a-${idx}`,
				turnId: `turn-${turnSeq || 1}`,
				role: "assistant",
				kind: "message",
				phase: "unknown",
				text,
				timestamp: ts,
			});
		}
	}

	inferUnknownFinalMessages([transcript]);
	return transcript.items.length > 0 ? transcript : null;
}

function parseKiroSqliteTranscript(
	src: Extract<KiroDiscoveredSource, { kind: "sqlite" }>,
): TranscriptSession | null {
	let parsed: Record<string, unknown> = {};
	try {
		parsed = objectOrEmpty(JSON.parse(src.valueJson));
	} catch {
		return null;
	}

	const transcript = newSession(
		"kiro",
		src.sessionId,
		src.cwd,
		src.startedAt,
		src.title ?? undefined,
	);

	const history = Array.isArray(parsed.history) ? parsed.history : [];
	const toolNameByCallId = new Map<string, string>();
	let turnSeq = 0;

	for (let idx = 0; idx < history.length; idx++) {
		const rawItem = history[idx];
		let userObj: Record<string, unknown> = {};
		let assistantObj: Record<string, unknown> = {};

		if (Array.isArray(rawItem)) {
			userObj = objectOrEmpty(rawItem[0]);
			assistantObj = objectOrEmpty(rawItem[1]);
		} else {
			const obj = objectOrEmpty(rawItem);
			userObj = objectOrEmpty(obj.user);
			assistantObj = objectOrEmpty(obj.assistant);
		}

		const reqMeta = objectOrEmpty(objectOrEmpty(rawItem).request_metadata);
		const ts =
			timestampMs(userObj.timestamp ?? reqMeta.start_timestamp) ??
			src.startedAt;

		const uContent = objectOrEmpty(userObj.content);
		const promptObj = objectOrEmpty(uContent.Prompt);
		const promptText = cleanUserMessage(
			"kiro",
			textOrNull(promptObj.prompt) ?? textFromContent(userObj.content),
		);
		if (promptText) {
			turnSeq++;
			addItem(transcript, {
				id: `${src.sessionId}-u-${idx}`,
				turnId: `turn-${turnSeq}`,
				role: "user",
				kind: "message",
				phase: "unknown",
				text: promptText,
				timestamp: ts,
			});
		}

		const toolUseResultsObj = objectOrEmpty(uContent.ToolUseResults);
		const toolUseResults = Array.isArray(toolUseResultsObj.tool_use_results)
			? toolUseResultsObj.tool_use_results
			: [];
		for (let rIdx = 0; rIdx < toolUseResults.length; rIdx++) {
			const res = objectOrEmpty(toolUseResults[rIdx]);
			const callId = textOrNull(res.tool_use_id);
			const toolName =
				(callId ? toolNameByCallId.get(callId) : undefined) ?? "tool";
			const text = textFromContent(res.content);
			addItem(transcript, {
				id: `${src.sessionId}-tr-${idx}-${rIdx}`,
				turnId: `turn-${turnSeq || 1}`,
				role: "tool",
				kind: "tool_result",
				phase: "intermediate",
				name: toolName,
				text,
				output: res.content ?? text,
				toolCallId: callId ?? undefined,
				status:
					res.status === "Error" || res.status === "error"
						? "error"
						: undefined,
				timestamp: ts,
			});
		}

		const turnId = `turn-${turnSeq || 1}`;
		const respObj = objectOrEmpty(assistantObj.Response);
		const respText = textOrNull(respObj.content);
		if (respText) {
			addItem(transcript, {
				id: `${src.sessionId}-a-${idx}`,
				turnId,
				role: "assistant",
				kind: "message",
				phase: "unknown",
				text: respText,
				timestamp: ts,
			});
		}

		const toolUseObj = objectOrEmpty(assistantObj.ToolUse);
		const toolUseText = textOrNull(toolUseObj.content);
		if (toolUseText) {
			addItem(transcript, {
				id: `${src.sessionId}-tu-${idx}`,
				turnId,
				role: "assistant",
				kind: "message",
				phase: "intermediate",
				text: toolUseText,
				timestamp: ts,
			});
		}
		const toolUses = Array.isArray(toolUseObj.tool_uses)
			? toolUseObj.tool_uses
			: [];
		for (const rawTu of toolUses) {
			const tu = objectOrEmpty(rawTu);
			const callId = textOrNull(tu.id);
			const name = textOrNull(tu.name) ?? "tool";
			if (callId) toolNameByCallId.set(callId, name);
			addToolCall(
				transcript,
				name,
				tu.orig_args ?? tu.args,
				callId,
				turnId,
				ts,
			);
		}
	}

	inferUnknownFinalMessages([transcript]);
	return transcript.items.length > 0 ? transcript : null;
}

function parseKiroSourceTranscript(
	src: KiroDiscoveredSource,
): TranscriptSession | null {
	switch (src.kind) {
		case "cli-file":
			return parseKiroCliTranscript(src);
		case "ide-dir":
			return parseKiroIdeDirTranscript(src);
		case "ide-workspace":
			return parseKiroIdeWorkspaceTranscript(src);
		case "sqlite":
			return parseKiroSqliteTranscript(src);
	}
}

export function readKiroSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	for (const src of collectKiroDiscoveredSources(paths)) {
		if (src.sessionId === sessionId) {
			return parseKiroSourceTranscript(src);
		}
	}
	return null;
}

export function readKiroTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const sources = collectKiroDiscoveredSources(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const src of sources) {
		const primary = kiroSourcePrimaryFile(src);
		if (targetFiles && !targetFiles.has(primary)) {
			if (
				!(
					src.kind === "cli-file" &&
					src.jsonlPath &&
					targetFiles.has(src.jsonlPath)
				) &&
				!(
					src.kind === "ide-dir" &&
					src.sessionJsonPath &&
					targetFiles.has(src.sessionJsonPath)
				)
			) {
				continue;
			}
		}
		const parsed = parseKiroSourceTranscript(src);
		if (parsed) sessions.push(parsed);
	}

	return {
		harness: "kiro",
		available: sources.length > 0,
		sessions,
		warnings,
	};
}
