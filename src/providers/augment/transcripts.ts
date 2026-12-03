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
	type AugmentSessionFileMeta,
	getAugmentSessionFiles,
	parseAugmentSessionFile,
} from "./discovery";

function parseAugmentTranscript(
	meta: AugmentSessionFileMeta,
): TranscriptSession | null {
	const data = meta.data;
	const transcript = newSession(
		"augment",
		meta.sessionId,
		meta.cwd,
		meta.startedAt,
		meta.title ?? undefined,
	);

	const chatHistory = Array.isArray(data.chatHistory) ? data.chatHistory : [];
	const toolNameByCallId = new Map<string, string>();
	let turnSeq = 0;

	for (let idx = 0; idx < chatHistory.length; idx++) {
		const turn = objectOrEmpty(chatHistory[idx]);
		const exchange = objectOrEmpty(turn.exchange);

		const startTs =
			timestampMs(turn.startedAt) ??
			timestampMs(turn.finishedAt) ??
			meta.startedAt;
		const endTs = timestampMs(turn.finishedAt) ?? startTs;

		const requestNodes = Array.isArray(exchange.request_nodes)
			? exchange.request_nodes
			: [];
		const reqParts: string[] = [];
		const reqDirect = textOrNull(exchange.request_message);
		if (reqDirect) reqParts.push(reqDirect);

		for (let nIdx = 0; nIdx < requestNodes.length; nIdx++) {
			const node = objectOrEmpty(requestNodes[nIdx]);
			const trNode = objectOrEmpty(node.tool_result_node);
			if (Object.keys(trNode).length > 0) {
				const callId = textOrNull(
					trNode.tool_use_id ?? trNode.call_id ?? trNode.id,
				);
				const name =
					textOrNull(trNode.tool_name ?? trNode.name) ??
					(callId ? toolNameByCallId.get(callId) : undefined) ??
					"tool";
				const content = textFromContent(
					trNode.content ?? trNode.text ?? trNode.output,
				);
				addItem(transcript, {
					id: `${meta.sessionId}-req-tr-${idx}-${nIdx}`,
					turnId: `turn-${turnSeq || 1}`,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					name,
					text: content,
					output: trNode.content ?? trNode.output ?? content,
					toolCallId: callId ?? undefined,
					status: trNode.is_error === true ? "error" : undefined,
					timestamp: startTs,
				});
				continue;
			}
			const textNode = objectOrEmpty(node.text_node);
			const t =
				textOrNull(textNode.content) ??
				textOrNull(node.text) ??
				textOrNull(node.content);
			if (t && reqParts.length === 0) reqParts.push(t);
		}

		const userText = cleanUserMessage("augment", reqParts.join("\n"));
		if (userText) {
			turnSeq++;
			addItem(transcript, {
				id: `${meta.sessionId}-u-${idx}`,
				turnId: `turn-${turnSeq}`,
				role: "user",
				kind: "message",
				phase: "unknown",
				text: userText,
				timestamp: startTs,
			});
		}

		const turnId = `turn-${turnSeq || 1}`;
		const responseNodes = Array.isArray(exchange.response_nodes)
			? exchange.response_nodes
			: [];
		let addedAssistantText = false;

		for (let nIdx = 0; nIdx < responseNodes.length; nIdx++) {
			const node = objectOrEmpty(responseNodes[nIdx]);
			const thinkingObj = objectOrEmpty(node.thinking ?? node.thinking_node);
			const thought =
				textOrNull(
					thinkingObj.summary ?? thinkingObj.text ?? thinkingObj.content,
				) ??
				(node.type === "thinking" || node.type === 8
					? textOrNull(node.content ?? node.text)
					: null);
			if (thought) {
				addItem(transcript, {
					id: `${meta.sessionId}-r-${idx}-${nIdx}`,
					turnId,
					role: "assistant",
					kind: "reasoning",
					phase: "intermediate",
					text: thought,
					timestamp: endTs,
				});
			}

			const toolUseObj = objectOrEmpty(node.tool_use ?? node.tool_use_node);
			if (Object.keys(toolUseObj).length > 0) {
				const callId = textOrNull(toolUseObj.tool_use_id ?? toolUseObj.id);
				const name =
					textOrNull(toolUseObj.tool_name ?? toolUseObj.name) ?? "tool";
				if (callId) toolNameByCallId.set(callId, name);
				let args: unknown =
					toolUseObj.input ?? toolUseObj.input_json ?? toolUseObj.arguments;
				if (typeof args === "string") {
					try {
						args = JSON.parse(args);
					} catch {
						// keep raw string
					}
				}
				addToolCall(transcript, name, args, callId, turnId, endTs);
			}

			const trNode = objectOrEmpty(node.tool_result ?? node.tool_result_node);
			if (Object.keys(trNode).length > 0) {
				const callId = textOrNull(trNode.tool_use_id ?? trNode.id);
				const name =
					textOrNull(trNode.tool_name ?? trNode.name) ??
					(callId ? toolNameByCallId.get(callId) : undefined) ??
					"tool";
				const content = textFromContent(
					trNode.content ?? trNode.output ?? trNode.text,
				);
				addItem(transcript, {
					id: `${meta.sessionId}-res-tr-${idx}-${nIdx}`,
					turnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					name,
					text: content,
					output: trNode.content ?? trNode.output ?? content,
					toolCallId: callId ?? undefined,
					status: trNode.is_error === true ? "error" : undefined,
					timestamp: endTs,
				});
			}

			const nodeText =
				textOrNull(node.content) ??
				textOrNull(node.text) ??
				textOrNull(objectOrEmpty(node.text_node).content);
			if (nodeText) {
				addedAssistantText = true;
				addItem(transcript, {
					id: `${meta.sessionId}-a-${idx}-${nIdx}`,
					turnId,
					role: "assistant",
					kind: "message",
					phase: turn.completed === true ? "unknown" : "intermediate",
					text: nodeText,
					timestamp: endTs,
				});
			}
		}

		if (!addedAssistantText) {
			const fallbackText = textOrNull(exchange.response_text);
			if (fallbackText) {
				addItem(transcript, {
					id: `${meta.sessionId}-af-${idx}`,
					turnId,
					role: "assistant",
					kind: "message",
					phase: turn.completed === true ? "unknown" : "intermediate",
					text: fallbackText,
					timestamp: endTs,
				});
			}
		}
	}

	inferUnknownFinalMessages([transcript]);
	return transcript.items.length > 0 ? transcript : null;
}

export function readAugmentSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	for (const filePath of getAugmentSessionFiles(paths)) {
		const meta = parseAugmentSessionFile(filePath);
		if (meta && meta.sessionId === sessionId) {
			return parseAugmentTranscript(meta);
		}
	}
	return null;
}

export function readAugmentTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const files = getAugmentSessionFiles(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];
	const seenIds = new Set<string>();

	for (const filePath of files) {
		if (targetFiles && !targetFiles.has(filePath)) continue;
		const meta = parseAugmentSessionFile(filePath);
		if (!meta) {
			warnings.push(`Augment: failed to parse ${filePath}`);
			continue;
		}
		if (seenIds.has(meta.sessionId)) continue;
		seenIds.add(meta.sessionId);

		const parsed = parseAugmentTranscript(meta);
		if (parsed) sessions.push(parsed);
	}

	return {
		harness: "augment",
		available: files.length > 0,
		sessions,
		warnings,
	};
}
