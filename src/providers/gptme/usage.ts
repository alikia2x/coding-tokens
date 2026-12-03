import { readFileSync } from "node:fs";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import type { SourceResult } from "../../types";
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
	discoverGptmeEntries,
	findGptmeEntry,
	type GptmeSessionEntry,
	isGptmeAvailable,
	stripGptmeModelRouting,
} from "./discovery";

function parseGptmeEntryUsage(
	entry: GptmeSessionEntry,
	result: SourceResult,
): void {
	const raw = readFileSync(entry.filePath, "utf8");
	let currentModel = entry.model;
	let fallbackTs = timestampMs(entry.startedAt) ?? Math.round(entry.mtimeMs);
	let userMessages = 0;

	for (const line of parseJsonl(raw)) {
		const row = objectOrEmpty(line);
		const role = textOrNull(row.role);
		if (!role || role === "system") continue;

		const ts = timestampMs(row.timestamp) ?? fallbackTs;
		fallbackTs = ts;

		if (role === "user") {
			const content = textOrNull(row.content);
			if (content?.trim()) userMessages += 1;
			continue;
		}

		if (role !== "assistant") continue;

		const meta = objectOrEmpty(row.metadata);
		const model = stripGptmeModelRouting(textOrNull(meta.model));
		if (model) currentModel = model;

		const usage = objectOrEmpty(meta.usage);
		if (Object.keys(usage).length === 0) continue;

		const input = Math.max(
			0,
			numberOrZero(usage.input_tokens ?? usage.inputTokens),
		);
		const rawOutput = Math.max(
			0,
			numberOrZero(usage.output_tokens ?? usage.outputTokens),
		);
		const cacheRead = Math.max(
			0,
			numberOrZero(usage.cache_read_tokens ?? usage.cache_read_input_tokens),
		);
		const cacheWrite = Math.max(
			0,
			numberOrZero(
				usage.cache_creation_tokens ?? usage.cache_creation_input_tokens,
			),
		);
		const reasoning = Math.max(
			0,
			numberOrZero(usage.reasoning_tokens ?? usage.reasoningTokens),
		);
		const totalOutput =
			rawOutput >= reasoning ? rawOutput : rawOutput + reasoning;

		// Only trust metadata.cost when metadata.cost_source === "provider"
		const costSource = textOrNull(meta.cost_source);
		const rawCost =
			costSource === "provider" ? finiteCostOrNull(meta.cost) : null;
		const cost = rawCost != null && rawCost >= 0 ? rawCost : null;

		const rec = usageRecord(
			{
				harness: "gptme",
				model: modelName(currentModel ?? "gptme"),
				sessionId: entry.sessionId,
				messageId: `gptme-${entry.sessionId}-${result.records.length}`,
				timestamp: ts,
				cwd: entry.cwd,
			},
			{
				input,
				output: totalOutput,
				cacheRead,
				cacheWrite,
				reasoning: Math.min(reasoning, totalOutput),
				cost,
			},
		);
		if (hasTokenUsage(rec)) {
			result.records.push(rec);
		}
	}

	if (userMessages > 0) {
		result.messages.set(
			entry.sessionId,
			(result.messages.get(entry.sessionId) ?? 0) + userMessages,
		);
	}
}

export function readGptmeUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const result = blankSourceResult("gptme", isGptmeAvailable(paths));
	const entries = item
		? (() => {
				const found =
					findGptmeEntry(paths, item.sessionId) ??
					findGptmeEntry(paths, item.filePath);
				return found ? [found] : [];
			})()
		: discoverGptmeEntries(paths);

	for (const entry of entries) {
		try {
			parseGptmeEntryUsage(entry, result);
		} catch (err) {
			result.warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}
	return result;
}
