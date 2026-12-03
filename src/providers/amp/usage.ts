import { statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import type { SourceResult, UsageRecord } from "../../types";
import {
	blankSourceResult,
	finiteCostOrNull,
	hasTokenUsage,
	modelName,
	numberOrZero,
	objectOrEmpty,
	textOrNull,
	timestampMs,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	extractAmpCwd,
	getAmpThreadFiles,
	parseAmpSubagentMeta,
	parseAmpThreadFile,
} from "./discovery";

interface AmpRawRecord {
	messageId: string | null;
	toMessageId: string | null;
	model: string;
	timestamp: number | null;
	hasExplicitTimestamp: boolean;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	reasoningTokens: number;
	cost: number | null;
}

function messageIdKey(value: unknown): string | null {
	if (typeof value === "number" && Number.isFinite(value)) {
		return String(value);
	}
	return textOrNull(value);
}

function tokensMatch(a: AmpRawRecord, b: AmpRawRecord): boolean {
	return (
		a.model === b.model &&
		a.inputTokens === b.inputTokens &&
		a.outputTokens === b.outputTokens &&
		a.cacheReadTokens === b.cacheReadTokens &&
		a.cacheWriteTokens === b.cacheWriteTokens
	);
}

function parseAmpThreadUsage(
	filePath: string,
	thread: Record<string, unknown>,
	messagesMap: Map<string, number>,
): UsageRecord[] {
	const sessionId = textOrNull(thread.id) ?? path.basename(filePath, ".json");
	const cwd = extractAmpCwd(thread);
	const sub = parseAmpSubagentMeta(thread, sessionId);
	const createdTs = timestampMs(thread.created);

	const messageRecords: AmpRawRecord[] = [];
	const messages = Array.isArray(thread.messages) ? thread.messages : [];
	for (const rawMsg of messages) {
		const msg = objectOrEmpty(rawMsg);
		const role = textOrNull(msg.role);
		if (role === "user" && !sub.isSubagent) {
			const content = msg.content;
			const isToolResultOnly =
				Array.isArray(content) &&
				content.length > 0 &&
				content.every(
					(b) => textOrNull(objectOrEmpty(b).type) === "tool_result",
				);
			if (!isToolResultOnly) {
				messagesMap.set(sessionId, (messagesMap.get(sessionId) ?? 0) + 1);
			}
		}
		if (role !== "assistant") continue;

		const usage = objectOrEmpty(msg.usage);
		if (Object.keys(usage).length === 0) continue;

		const rawModel = textOrNull(usage.model);
		if (!rawModel) continue;

		const inputTokens = Math.max(0, numberOrZero(usage.inputTokens));
		const reasoningTokens = Math.max(0, numberOrZero(usage.reasoningTokens));
		const baseOutput = Math.max(0, numberOrZero(usage.outputTokens));
		const outputTokens = Math.max(baseOutput, reasoningTokens);
		const cacheReadTokens = Math.max(
			0,
			numberOrZero(usage.cacheReadInputTokens),
		);
		const cacheWriteTokens = Math.max(
			0,
			numberOrZero(usage.cacheCreationInputTokens),
		);
		const cost = finiteCostOrNull(usage.credits ?? usage.cost);
		const explicitTs =
			timestampMs(usage.timestamp) ?? timestampMs(msg.timestamp);

		const rec: AmpRawRecord = {
			messageId: messageIdKey(msg.messageId ?? msg.id),
			toMessageId: null,
			model: modelName(rawModel),
			timestamp: explicitTs ?? createdTs,
			hasExplicitTimestamp: explicitTs !== null,
			inputTokens,
			outputTokens,
			cacheReadTokens,
			cacheWriteTokens,
			reasoningTokens,
			cost,
		};

		if (
			hasTokenUsage({
				inputTokens: rec.inputTokens,
				outputTokens: rec.outputTokens,
				cacheReadTokens: rec.cacheReadTokens,
				cacheWriteTokens: rec.cacheWriteTokens,
				reasoningTokens: rec.reasoningTokens,
			}) ||
			(rec.cost !== null && rec.cost > 0)
		) {
			messageRecords.push(rec);
		}
	}

	const ledgerRecords: AmpRawRecord[] = [];
	const ledger = objectOrEmpty(thread.usageLedger);
	const events = Array.isArray(ledger.events) ? ledger.events : [];
	for (const rawEvent of events) {
		const ev = objectOrEmpty(rawEvent);
		const rawModel = textOrNull(ev.model);
		if (!rawModel) continue;
		const tokens = objectOrEmpty(ev.tokens);
		const inputTokens = Math.max(
			0,
			numberOrZero(tokens.input ?? tokens.inputTokens),
		);
		const reasoningTokens = Math.max(0, numberOrZero(tokens.reasoningTokens));
		const baseOutput = Math.max(
			0,
			numberOrZero(tokens.output ?? tokens.outputTokens),
		);
		const outputTokens = Math.max(baseOutput, reasoningTokens);
		const cacheReadTokens = Math.max(
			0,
			numberOrZero(tokens.cacheReadInputTokens),
		);
		const cacheWriteTokens = Math.max(
			0,
			numberOrZero(tokens.cacheCreationInputTokens),
		);
		const cost = finiteCostOrNull(ev.credits ?? ev.cost);
		const explicitTs = timestampMs(ev.timestamp);

		const rec: AmpRawRecord = {
			messageId: null,
			toMessageId: messageIdKey(ev.toMessageId),
			model: modelName(rawModel),
			timestamp: explicitTs ?? createdTs,
			hasExplicitTimestamp: explicitTs !== null,
			inputTokens,
			outputTokens,
			cacheReadTokens,
			cacheWriteTokens,
			reasoningTokens,
			cost,
		};

		if (
			hasTokenUsage({
				inputTokens: rec.inputTokens,
				outputTokens: rec.outputTokens,
				cacheReadTokens: rec.cacheReadTokens,
				cacheWriteTokens: rec.cacheWriteTokens,
				reasoningTokens: rec.reasoningTokens,
			}) ||
			(rec.cost !== null && rec.cost > 0)
		) {
			ledgerRecords.push(rec);
		}
	}

	// Reconcile per-message usage with usageLedger.events without double-counting.
	const reconciled: AmpRawRecord[] = [];
	if (ledgerRecords.length === 0) {
		reconciled.push(...messageRecords);
	} else {
		const consumedLedger = new Array<boolean>(ledgerRecords.length).fill(false);

		for (const msgRec of messageRecords) {
			let matchIdx = -1;
			if (msgRec.messageId !== null) {
				matchIdx = ledgerRecords.findIndex(
					(ev, idx) =>
						!consumedLedger[idx] && ev.toMessageId === msgRec.messageId,
				);
			}
			if (matchIdx === -1) {
				matchIdx = ledgerRecords.findIndex(
					(ev, idx) => !consumedLedger[idx] && tokensMatch(msgRec, ev),
				);
			}

			if (matchIdx !== -1) {
				const ledgerRec = ledgerRecords[matchIdx];
				if (!ledgerRec) {
					reconciled.push(msgRec);
					continue;
				}
				consumedLedger[matchIdx] = true;
				const msgComplete = hasTokenUsage({
					inputTokens: msgRec.inputTokens,
					outputTokens: msgRec.outputTokens,
					cacheReadTokens: msgRec.cacheReadTokens,
					cacheWriteTokens: msgRec.cacheWriteTokens,
					reasoningTokens: msgRec.reasoningTokens,
				});
				reconciled.push({
					messageId: msgRec.messageId,
					toMessageId: ledgerRec.toMessageId,
					model: msgRec.model || ledgerRec.model,
					timestamp: msgRec.hasExplicitTimestamp
						? msgRec.timestamp
						: ledgerRec.timestamp,
					hasExplicitTimestamp:
						msgRec.hasExplicitTimestamp || ledgerRec.hasExplicitTimestamp,
					inputTokens: msgComplete ? msgRec.inputTokens : ledgerRec.inputTokens,
					outputTokens: msgComplete
						? msgRec.outputTokens
						: ledgerRec.outputTokens,
					cacheReadTokens: msgComplete
						? msgRec.cacheReadTokens
						: ledgerRec.cacheReadTokens,
					cacheWriteTokens: msgComplete
						? msgRec.cacheWriteTokens
						: ledgerRec.cacheWriteTokens,
					reasoningTokens: Math.max(
						msgRec.reasoningTokens,
						ledgerRec.reasoningTokens,
					),
					cost: msgRec.cost ?? ledgerRec.cost,
				});
			} else {
				reconciled.push(msgRec);
			}
		}

		for (let idx = 0; idx < ledgerRecords.length; idx++) {
			const leftover = ledgerRecords[idx];
			if (!consumedLedger[idx] && leftover) {
				reconciled.push(leftover);
			}
		}
	}

	return reconciled.map((rec, idx) => {
		const record = usageRecord(
			{
				harness: "amp",
				sessionId,
				messageId: rec.messageId ?? rec.toMessageId ?? `${sessionId}:u${idx}`,
				cwd,
				model: rec.model,
				timestamp: rec.timestamp,
				isSubagent: sub.isSubagent,
			},
			{
				input: rec.inputTokens,
				output: rec.outputTokens,
				cacheRead: rec.cacheReadTokens,
				cacheWrite: rec.cacheWriteTokens,
				reasoning: rec.reasoningTokens,
				cost: rec.cost,
			},
		);
		if (sub.isSubagent && sub.parentSessionId) {
			record.parentSessionId = sub.parentSessionId;
		}
		return record;
	});
}

export function readAmpUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const candidates = item ? [item.filePath] : getAmpThreadFiles(paths);
	const filesBySession = new Map<
		string,
		{ filePath: string; mtimeMs: number; thread: Record<string, unknown> }
	>();

	for (const filePath of candidates) {
		let mtimeMs = 0;
		try {
			mtimeMs = statSync(filePath).mtimeMs;
		} catch {
			mtimeMs = 0;
		}
		const thread = parseAmpThreadFile(filePath);
		if (!thread) continue;
		const sid = textOrNull(thread.id) ?? path.basename(filePath, ".json");
		const existing = filesBySession.get(sid);
		if (!existing || mtimeMs > existing.mtimeMs) {
			filesBySession.set(sid, { filePath, mtimeMs, thread });
		}
	}

	const available = filesBySession.size > 0;
	const result = blankSourceResult("amp", available);
	if (!available) return result;

	const messages = new Map<string, number>();
	for (const { filePath, thread } of filesBySession.values()) {
		result.records.push(...parseAmpThreadUsage(filePath, thread, messages));
	}
	result.messages = messages;
	return result;
}
