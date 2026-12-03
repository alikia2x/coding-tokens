import { existsSync, readFileSync } from "node:fs";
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
	parseJsonl,
	textOrNull,
	timestampMs,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	discoverMuxEntries,
	findMuxEntry,
	isMuxAvailable,
	type MuxSessionEntry,
	stripMuxModelPrefix,
} from "./discovery";

function readMuxChatRows(entry: MuxSessionEntry): Record<string, unknown>[] {
	const rows: Record<string, unknown>[] = [];
	const seenIds = new Set<string>();

	const files = [entry.chatArchivePath, entry.chatPath].filter(
		(fp): fp is string => Boolean(fp && existsSync(fp)),
	);

	for (const fp of files) {
		try {
			const raw = readFileSync(fp, "utf8");
			for (const line of parseJsonl(raw)) {
				const obj = objectOrEmpty(line);
				if (Object.keys(obj).length === 0) continue;
				const id = textOrNull(obj.id);
				if (id) {
					if (seenIds.has(id)) continue;
					seenIds.add(id);
				}
				rows.push(obj);
			}
		} catch {
			// ignore unreadable chat file
		}
	}
	return rows;
}

function countUserMessagesInRows(rows: Record<string, unknown>[]): number {
	let count = 0;
	for (const msg of rows) {
		if (textOrNull(msg.role) !== "user") continue;
		const parts = Array.isArray(msg.parts) ? msg.parts : [];
		const hasPartText = parts.some((p) => {
			const po = objectOrEmpty(p);
			return (
				textOrNull(po.type) === "text" &&
				(textOrNull(po.text)?.trim().length ?? 0) > 0
			);
		});
		const hasContentText = (textOrNull(msg.content)?.trim().length ?? 0) > 0;
		if (hasPartText || hasContentText) count += 1;
	}
	return count;
}

function attachMuxSubagentFields(
	rec: UsageRecord,
	entry: MuxSessionEntry,
): UsageRecord {
	if (!entry.isSubagent) return rec;
	rec.isSubagent = true;
	if (entry.parentSessionId) rec.parentSessionId = entry.parentSessionId;
	if (entry.subagentRole) rec.subagentRole = entry.subagentRole;
	if (entry.subagentType) rec.subagentType = entry.subagentType;
	return rec;
}

function parseSessionUsageJson(entry: MuxSessionEntry): UsageRecord[] {
	if (!entry.usagePath || !existsSync(entry.usagePath)) return [];

	let parsed: Record<string, unknown>;
	try {
		parsed = objectOrEmpty(JSON.parse(readFileSync(entry.usagePath, "utf8")));
	} catch {
		return [];
	}
	const byModel = objectOrEmpty(parsed.byModel);
	const modelKeys = Object.keys(byModel);
	if (modelKeys.length === 0) return [];

	const lastRequest = objectOrEmpty(parsed.lastRequest);
	const ts =
		timestampMs(lastRequest.timestamp ?? entry.startedAt) ??
		Math.round(entry.mtimeMs);

	const records: UsageRecord[] = [];
	for (const modelKey of modelKeys.sort()) {
		const bucket = objectOrEmpty(byModel[modelKey]);
		const inputObj = objectOrEmpty(bucket.input);
		const cachedObj = objectOrEmpty(bucket.cached);
		const cacheCreateObj = objectOrEmpty(bucket.cacheCreate);
		const outputObj = objectOrEmpty(bucket.output);
		const reasoningObj = objectOrEmpty(bucket.reasoning);

		const input = Math.max(0, numberOrZero(inputObj.tokens));
		const cacheRead = Math.max(0, numberOrZero(cachedObj.tokens));
		const cacheWrite = Math.max(0, numberOrZero(cacheCreateObj.tokens));
		const outputOnly = Math.max(0, numberOrZero(outputObj.tokens));
		const reasoning = Math.max(0, numberOrZero(reasoningObj.tokens));
		const totalOutput = outputOnly + reasoning;

		const totalCost =
			(finiteCostOrNull(inputObj.cost_usd) ?? 0) +
			(finiteCostOrNull(cachedObj.cost_usd) ?? 0) +
			(finiteCostOrNull(cacheCreateObj.cost_usd) ?? 0) +
			(finiteCostOrNull(outputObj.cost_usd) ?? 0) +
			(finiteCostOrNull(reasoningObj.cost_usd) ?? 0);

		const { model, pricingModel } = stripMuxModelPrefix(modelKey);
		const rec = usageRecord(
			{
				harness: "mux",
				model: modelName(model ?? modelKey),
				pricingModel: pricingModel ?? undefined,
				sessionId: entry.sessionId,
				messageId: `mux-${entry.sessionId}-${modelKey}`,
				timestamp: ts,
				cwd: entry.cwd,
				isSubagent: entry.isSubagent,
			},
			{
				input,
				output: totalOutput,
				cacheRead,
				cacheWrite,
				reasoning,
				cost: totalCost > 0 ? totalCost : null,
			},
		);
		if (hasTokenUsage(rec)) {
			records.push(attachMuxSubagentFields(rec, entry));
		}
	}

	return records;
}

function parseChatFallbackUsage(
	entry: MuxSessionEntry,
	rows: Record<string, unknown>[],
): UsageRecord[] {
	const records: UsageRecord[] = [];
	let fallbackTs = timestampMs(entry.startedAt) ?? Math.round(entry.mtimeMs);
	let currentModel = entry.model;

	for (const msg of rows) {
		const role = textOrNull(msg.role);
		if (role !== "assistant") continue;

		const meta = objectOrEmpty(msg.metadata);
		const ts =
			timestampMs(meta.timestamp ?? msg.timestamp ?? msg.createdAt) ??
			fallbackTs;
		fallbackTs = ts;

		const rawModel = textOrNull(meta.model ?? msg.model);
		const stripped = stripMuxModelPrefix(rawModel ?? currentModel ?? "mux");
		if (stripped.model) currentModel = stripped.model;

		const usage = objectOrEmpty(meta.usage ?? msg.usage);
		if (Object.keys(usage).length === 0) continue;

		const rawInput = Math.max(
			0,
			numberOrZero(
				usage.inputTokens ?? usage.input_tokens ?? usage.promptTokens,
			),
		);
		const cacheRead = Math.max(
			0,
			numberOrZero(
				usage.cachedInputTokens ??
					usage.cachedTokens ??
					usage.cacheReadInputTokens ??
					usage.cache_read_input_tokens,
			),
		);
		const cacheWrite = Math.max(
			0,
			numberOrZero(
				usage.cacheCreationInputTokens ??
					usage.cacheCreateTokens ??
					usage.cacheWriteTokens ??
					usage.cache_creation_input_tokens,
			),
		);
		const rawOutput = Math.max(
			0,
			numberOrZero(
				usage.outputTokens ?? usage.output_tokens ?? usage.completionTokens,
			),
		);
		const reasoning = Math.max(
			0,
			numberOrZero(usage.reasoningTokens ?? usage.reasoning_tokens),
		);

		const uncachedInput = Math.max(0, rawInput - cacheRead - cacheWrite);
		const totalOutput =
			rawOutput >= reasoning ? rawOutput : rawOutput + reasoning;

		const rec = usageRecord(
			{
				harness: "mux",
				model: modelName(stripped.model ?? "mux"),
				pricingModel: stripped.pricingModel ?? undefined,
				sessionId: entry.sessionId,
				messageId:
					textOrNull(msg.id) ?? `mux-${entry.sessionId}-chat-${records.length}`,
				timestamp: ts,
				cwd: entry.cwd,
				isSubagent: entry.isSubagent,
			},
			{
				input: uncachedInput,
				output: totalOutput,
				cacheRead,
				cacheWrite,
				reasoning: Math.min(reasoning, totalOutput),
				cost: null,
			},
		);
		if (hasTokenUsage(rec)) {
			records.push(attachMuxSubagentFields(rec, entry));
		}
	}

	return records;
}

export function readMuxUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const result = blankSourceResult("mux", isMuxAvailable(paths));
	const entries = item
		? (() => {
				const found =
					findMuxEntry(paths, item.sessionId) ??
					findMuxEntry(paths, item.filePath);
				return found ? [found] : [];
			})()
		: discoverMuxEntries(paths);

	for (const entry of entries) {
		try {
			const chatRows = readMuxChatRows(entry);
			const summaryRecords = parseSessionUsageJson(entry);
			const usageRecords =
				summaryRecords.length > 0
					? summaryRecords
					: parseChatFallbackUsage(entry, chatRows);

			for (const rec of usageRecords) {
				result.records.push(rec);
			}

			if (!entry.isSubagent) {
				const userMessages = countUserMessagesInRows(chatRows);
				if (userMessages > 0) {
					result.messages.set(
						entry.sessionId,
						(result.messages.get(entry.sessionId) ?? 0) + userMessages,
					);
				}
			}
		} catch (err) {
			result.warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return result;
}
