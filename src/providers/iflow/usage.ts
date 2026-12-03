import { readFileSync } from "node:fs";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { textFromContent } from "../../transcripts/shared";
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
	discoverIflowEntries,
	findIflowEntry,
	type IflowSessionEntry,
	isIflowAvailable,
	isIflowToolResultOnlyContent,
} from "./discovery";

function parseIflowEntryUsage(
	entry: IflowSessionEntry,
	result: SourceResult,
): void {
	const raw = readFileSync(entry.filePath, "utf8");
	const recordsByKey = new Map<string, UsageRecord>();
	let fallbackTs = timestampMs(entry.startedAt) ?? Math.round(entry.mtimeMs);
	let currentModel = entry.model;
	let userMessages = 0;
	let ordinal = 0;

	for (const line of parseJsonl(raw)) {
		ordinal += 1;
		const row = objectOrEmpty(line);
		const type = textOrNull(row.type);
		const ts = timestampMs(row.timestamp) ?? fallbackTs;
		fallbackTs = ts;

		const msg = objectOrEmpty(row.message);
		if (type === "user") {
			if (
				row.isMeta !== true &&
				row.isCompactSummary !== true &&
				!isIflowToolResultOnlyContent(msg.content)
			) {
				const text = textFromContent(msg.content);
				if (text?.trim()) userMessages += 1;
			}
			continue;
		}

		if (type !== "assistant") continue;

		const rawModel = textOrNull(msg.model);
		if (rawModel) currentModel = rawModel;

		const usage = objectOrEmpty(msg.usage);
		if (Object.keys(usage).length === 0) continue;

		const cacheRead = Math.max(
			0,
			numberOrZero(
				usage.cache_read_input_tokens ??
					usage.cached_tokens ??
					usage.cache_read,
			),
		);
		const cacheWrite = Math.max(
			0,
			numberOrZero(
				usage.cache_creation_input_tokens ??
					usage.cache_creation_tokens ??
					usage.cache_write,
			),
		);
		const hasInputTokensField = usage.input_tokens != null;
		const input = hasInputTokensField
			? Math.max(0, numberOrZero(usage.input_tokens))
			: Math.max(0, numberOrZero(usage.prompt_tokens) - cacheRead - cacheWrite);
		const rawOutput = Math.max(
			0,
			numberOrZero(usage.output_tokens ?? usage.completion_tokens),
		);
		const reasoning = Math.max(
			0,
			numberOrZero(usage.reasoning_tokens ?? usage.thinking_tokens),
		);
		const totalOutput =
			rawOutput >= reasoning ? rawOutput : rawOutput + reasoning;
		const cost = finiteCostOrNull(usage.cost_usd ?? row.costUSD);

		const messageId = textOrNull(msg.id);
		const dedupKey = messageId ? `msg:${messageId}` : `row:${ordinal}`;

		const rec = usageRecord(
			{
				harness: "iflow",
				model: modelName(currentModel ?? "iflow"),
				sessionId: entry.sessionId,
				messageId: messageId ?? `iflow-${entry.sessionId}-${ordinal}`,
				timestamp: ts,
				cwd: entry.cwd,
			},
			{
				input,
				output: totalOutput,
				cacheRead,
				cacheWrite,
				reasoning: Math.min(reasoning, totalOutput),
				cost: cost != null && cost > 0 ? cost : null,
			},
		);
		if (hasTokenUsage(rec)) {
			recordsByKey.set(dedupKey, rec);
		}
	}

	for (const rec of recordsByKey.values()) {
		result.records.push(rec);
	}
	if (userMessages > 0) {
		result.messages.set(
			entry.sessionId,
			(result.messages.get(entry.sessionId) ?? 0) + userMessages,
		);
	}
}

export function readIflowUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const result = blankSourceResult("iflow", isIflowAvailable(paths));
	const entries = item
		? (() => {
				const found =
					findIflowEntry(paths, item.sessionId) ??
					findIflowEntry(paths, item.filePath);
				return found ? [found] : [];
			})()
		: discoverIflowEntries(paths);

	for (const entry of entries) {
		try {
			parseIflowEntryUsage(entry, result);
		} catch (err) {
			result.warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}
	return result;
}
