import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	contentBlocks,
	idString,
	isReasoningType,
	newSession,
	readJsonlFile,
	textFromContent,
	typeOf,
} from "../../transcripts/shared";
import type {
	TranscriptItem,
	TranscriptReadResult,
	TranscriptSession,
} from "../../types";
import { objectOrEmpty, textOrNull, timestampMs } from "../../util";
import {
	collectDshLogs,
	type DshDelegationInfo,
	type DshSessionMeta,
	extractDshDelegations,
	extractDshSessionMeta,
	getDshRoots,
	readDshSessionHeader,
} from "./discovery";

function dshEventId(
	event: Record<string, unknown>,
	data: Record<string, unknown>,
	type: string,
): string {
	return (
		textOrNull(event.id) ??
		`${String(data.turn ?? "?")}:${String(data.step ?? "?")}:${type}:${String(event.seq ?? "?")}`
	);
}

function dshToolIsError(
	message: Record<string, unknown>,
	eventError: unknown,
): boolean {
	if (message.isError === true) return true;
	if (eventError !== undefined && eventError !== null) return true;
	return contentBlocks(message.content).some(
		(block) =>
			(typeOf(block) === "tool-result" || typeOf(block) === "tool_result") &&
			block.isError === true,
	);
}

function unwrapDshToolOutput(
	message: Record<string, unknown>,
	eventError: unknown,
): unknown {
	const blocks = contentBlocks(message.content);
	if (blocks.length === 1 && typeOf(blocks[0]) === "tool-result") {
		return blocks[0]?.content ?? message.content;
	}
	if (message.content !== undefined) return message.content;
	const errObj = objectOrEmpty(eventError);
	return (
		textOrNull(errObj.reason) ??
		textOrNull(errObj.name) ??
		(typeof eventError === "string" ? eventError : message)
	);
}

function markCompletedTurnFinal(
	session: TranscriptSession,
	turnId: string,
): void {
	let lastToolOrder = -1;
	for (const item of session.items) {
		if (item.turnId === turnId && item.kind === "tool_call")
			lastToolOrder = Math.max(lastToolOrder, item.order);
	}
	let final: TranscriptItem | undefined;
	for (const item of session.items) {
		if (
			item.turnId === turnId &&
			item.role === "assistant" &&
			item.kind === "message" &&
			item.order > lastToolOrder
		) {
			final = item;
		}
	}
	if (!final) return;
	for (const item of session.items) {
		if (
			item.turnId === turnId &&
			item.role === "assistant" &&
			item.kind === "message"
		) {
			item.phase = item === final ? "final" : "intermediate";
		}
	}
}

export function readDshTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const existing = getDshRoots(paths);
	const result: TranscriptReadResult = {
		harness: "dsh",
		available: existing.length > 0,
		sessions: [],
		warnings: [],
	};
	const seen = new Set<string>();
	const allLogs = collectDshLogs(paths);
	const logs = allLogs.filter(
		(log) => !targetFiles || targetFiles.has(log.filePath),
	);

	const parsedTargetLogs: Array<{
		filePath: string;
		events: Record<string, unknown>[];
		meta: DshSessionMeta;
	}> = [];
	const metaBySession = new Map<string, DshSessionMeta>();
	const delegationsByChild = new Map<string, DshDelegationInfo>();

	for (const { filePath } of logs) {
		try {
			const events = readJsonlFile(filePath).map(objectOrEmpty);
			const fallbackId = path.basename(path.dirname(filePath));
			const meta = extractDshSessionMeta(events, fallbackId);
			parsedTargetLogs.push({ filePath, events, meta });
			metaBySession.set(meta.sessionId, meta);
			for (const delegation of extractDshDelegations(events, meta.sessionId)) {
				if (!delegationsByChild.has(delegation.childSessionId)) {
					delegationsByChild.set(delegation.childSessionId, delegation);
				}
			}
		} catch (error) {
			result.warnings.push(
				`DSH: failed to read ${filePath} (${String(error)})`,
			);
		}
	}

	if (
		targetFiles &&
		parsedTargetLogs.some(
			({ meta }) => meta.isSubagent && (!meta.cwd || !meta.title),
		)
	) {
		for (const { filePath } of allLogs) {
			if (targetFiles.has(filePath)) continue;
			try {
				const events = readJsonlFile(filePath).map(objectOrEmpty);
				const fallbackId = path.basename(path.dirname(filePath));
				const meta = extractDshSessionMeta(events, fallbackId);
				metaBySession.set(meta.sessionId, meta);
				for (const delegation of extractDshDelegations(
					events,
					meta.sessionId,
				)) {
					if (!delegationsByChild.has(delegation.childSessionId)) {
						delegationsByChild.set(delegation.childSessionId, delegation);
					}
				}
			} catch {
				// ignore unreadable sibling logs when resolving parent metadata
			}
		}
	}

	for (const { events, meta } of parsedTargetLogs) {
		const sessionId = meta.sessionId;
		if (seen.has(sessionId)) continue;
		seen.add(sessionId);

		const delegation = delegationsByChild.get(sessionId);
		const parentSessionId =
			meta.parentSessionId ?? delegation?.parentSessionId ?? null;
		const isSubagent = meta.isSubagent || delegation !== undefined;
		const isReview = meta.isReview;
		const subagentRole = meta.subagentRole ?? delegation?.subagentRole ?? null;
		const subagentType =
			meta.subagentType ??
			delegation?.subagentType ??
			(isSubagent ? "subagent" : null);

		const parentMeta = parentSessionId
			? metaBySession.get(parentSessionId)
			: undefined;
		const cwd = meta.cwd ?? parentMeta?.cwd ?? null;
		const title =
			meta.title ??
			delegation?.description ??
			parentMeta?.title ??
			(subagentRole ? `Subagent (${subagentRole})` : undefined);

		const session = newSession("dsh", sessionId, cwd, meta.createdAt, title, {
			...(isSubagent ? { isSubagent: true } : {}),
			...(isReview ? { isReview: true } : {}),
			...(parentSessionId ? { parentSessionId } : {}),
			...(subagentRole ? { subagentRole } : {}),
			...(subagentType ? { subagentType } : {}),
		});
		let fallbackTurn = 0;
		for (const event of events) {
			const type = textOrNull(event.type) ?? "";
			const data = objectOrEmpty(event.data);
			const time = timestampMs(event.time);
			if (type === "session/title") {
				session.title = textOrNull(data.title) ?? session.title;
				continue;
			}
			if (type === "user/message") {
				fallbackTurn += 1;
				const text = textFromContent(data.content);
				if (!text) continue;
				const cleaned = cleanUserMessage("dsh", text);
				if (!cleaned) continue;
				addItem(session, {
					id: textOrNull(data.id) ?? `user-${session.items.length}`,
					turnId: idString(data.turn) ?? String(fallbackTurn),
					role: "user",
					kind: "message",
					phase: "unknown",
					text: cleaned,
					timestamp: time,
				});
				continue;
			}
			if (type === "assistant/message") {
				const message = objectOrEmpty(data.message);
				const turnId = idString(data.turn) ?? String(fallbackTurn);
				const blocks = contentBlocks(message.content);
				const msgId =
					textOrNull(message.id) ?? `assistant-${session.items.length}`;
				let emittedReasoning = false;
				for (const [blockIdx, block] of blocks.entries()) {
					if (!isReasoningType(typeOf(block))) continue;
					const reasoningText = (
						textOrNull(block.text) ??
						textOrNull(block.thinking) ??
						textOrNull(block.reasoning)
					)?.trim();
					if (!reasoningText) continue;
					emittedReasoning = true;
					addItem(session, {
						id: `${msgId}-reasoning-${blockIdx}`,
						turnId,
						role: "assistant",
						kind: "reasoning",
						phase: "intermediate",
						text: reasoningText,
						timestamp: time,
					});
				}
				if (!emittedReasoning) {
					const reasoningText = (
						textOrNull(message.reasoningContent) ??
						textOrNull(message.reasoning_content)
					)?.trim();
					if (reasoningText) {
						addItem(session, {
							id: `${msgId}-reasoning`,
							turnId,
							role: "assistant",
							kind: "reasoning",
							phase: "intermediate",
							text: reasoningText,
							timestamp: time,
						});
					}
				}
				const hasToolCall = blocks.some(
					(block) => typeOf(block) === "tool-call",
				);
				const text = textFromContent(message.content);
				if (text)
					addItem(session, {
						id: msgId,
						usageId: dshEventId(event, data, type),
						turnId,
						role: "assistant",
						kind: "message",
						phase: hasToolCall ? "intermediate" : "unknown",
						text,
						timestamp: time,
					});
				continue;
			}
			if (type === "system/message" || type === "developer/message") {
				const role = type.startsWith("developer") ? "developer" : "system";
				const message = objectOrEmpty(data.message);
				const text = textFromContent(
					data.content ?? message.content ?? data.message,
				);
				if (text)
					addItem(session, {
						id: textOrNull(data.id) ?? `${role}-${session.items.length}`,
						turnId: idString(data.turn) ?? String(fallbackTurn),
						role,
						kind: "other",
						phase: "unknown",
						text,
						timestamp: time,
					});
				continue;
			}
			if (type === "tool/call") {
				const name = textOrNull(data.name) ?? "tool";
				addToolCall(
					session,
					name,
					data.arguments,
					idString(data.callId),
					idString(data.turn) ?? String(fallbackTurn),
					time,
				);
				continue;
			}
			if (type === "tool/result") {
				const message = objectOrEmpty(data.message);
				const output = unwrapDshToolOutput(message, data.error);
				const text = textFromContent(output);
				addItem(session, {
					id: `tool-result-${session.items.length}`,
					turnId: idString(data.turn) ?? String(fallbackTurn),
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					text,
					output: text || output,
					toolCallId: idString(data.callId) ?? undefined,
					status: dshToolIsError(message, data.error) ? "error" : "completed",
					timestamp: time,
				});
				continue;
			}
			if (type === "turn/end") {
				const reason = objectOrEmpty(data.reason);
				if (reason.kind === "completed")
					markCompletedTurnFinal(
						session,
						idString(data.turn) ?? String(fallbackTurn),
					);
				continue;
			}
			if (
				type === "todo/write" ||
				type === "workspace/changes" ||
				type === "deliverables/presented"
			) {
				addItem(session, {
					id: `${type}-${session.items.length}`,
					turnId: idString(data.turn) ?? String(fallbackTurn),
					role: "other",
					kind: "other",
					phase: "unknown",
					text: JSON.stringify(data, null, 2),
					timestamp: time,
				});
			}
		}
		result.sessions.push(session);
	}
	return result;
}

export function readDshSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const logs = collectDshLogs(paths);
	let targetLog = logs.find(
		(l) => path.basename(path.dirname(l.filePath)) === sessionId,
	);
	if (!targetLog) {
		targetLog = logs.find(
			(l) => readDshSessionHeader(l.filePath)?.id === sessionId,
		);
	}
	if (!targetLog) return null;
	const result = readDshTranscriptsSync(paths, new Set([targetLog.filePath]));
	return result.sessions.find((s) => s.sessionId === sessionId) ?? null;
}
