import { readFileSync } from "node:fs";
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
	collectJunieSessions,
	JUNIE_SKIP_EVENT_KINDS,
	type JunieSessionFileMeta,
	junieEventKind,
} from "./discovery";

function parseJunieFileUsage(
	meta: JunieSessionFileMeta,
	messages: Map<string, number>,
): UsageRecord[] {
	const records: UsageRecord[] = [];
	const seen = new Set<string>();
	const seenPromptLines = new Set<string>();

	let rawContent: string;
	try {
		rawContent = readFileSync(meta.eventsPath, "utf-8");
	} catch {
		return records;
	}

	for (const line of rawContent.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		if (
			!trimmed.includes("LlmResponseMetadataEvent") &&
			!trimmed.includes("UserPromptEvent")
		) {
			continue;
		}

		let row: Record<string, unknown>;
		try {
			row = objectOrEmpty(JSON.parse(trimmed));
		} catch {
			continue;
		}

		const kind = junieEventKind(row);
		if (kind && JUNIE_SKIP_EVENT_KINDS.has(kind)) continue;
		if (kind === "UserPromptEvent") {
			if (!seenPromptLines.has(trimmed)) {
				seenPromptLines.add(trimmed);
				messages.set(meta.sessionId, (messages.get(meta.sessionId) ?? 0) + 1);
			}
			continue;
		}
		if (kind !== "LlmResponseMetadataEvent") continue;

		const agentEvent =
			textOrNull(row.kind) === "LlmResponseMetadataEvent"
				? row
				: objectOrEmpty(objectOrEmpty(row.event).agentEvent);

		const explicitTs = timestampMs(row.timestampMs ?? row.timestamp);
		const eventTs = explicitTs ?? meta.startedAt;
		const modelUsageList = Array.isArray(agentEvent.modelUsage)
			? agentEvent.modelUsage
			: [agentEvent];

		for (let usageIndex = 0; usageIndex < modelUsageList.length; usageIndex++) {
			const usage = objectOrEmpty(modelUsageList[usageIndex]);
			const rawModel = textOrNull(usage.model);
			if (!rawModel) continue;

			const inputTokens = Math.max(
				0,
				numberOrZero(usage.inputTokens ?? usage.input ?? usage.input_tokens),
			);
			const baseOutput = Math.max(
				0,
				numberOrZero(usage.outputTokens ?? usage.output ?? usage.output_tokens),
			);
			const cacheReadTokens = Math.max(
				0,
				numberOrZero(
					usage.cacheInputTokens ??
						usage.cacheReadInputTokens ??
						usage.cacheRead ??
						usage.cache_read_input_tokens,
				),
			);
			const cacheWriteTokens = Math.max(
				0,
				numberOrZero(
					usage.cacheCreateTokens ??
						usage.cacheCreationInputTokens ??
						usage.cacheWrite ??
						usage.cache_creation_input_tokens,
				),
			);
			const reasoningTokens = Math.max(
				0,
				numberOrZero(
					usage.reasoningTokens ??
						usage.reasoningOutputTokens ??
						usage.thinkingTokens ??
						usage.reasoning_tokens,
				),
			);
			const outputTokens = baseOutput + reasoningTokens;
			const cost = finiteCostOrNull(usage.cost);

			const dedupKey = [
				meta.sessionId,
				eventTs ?? "none",
				rawModel,
				inputTokens,
				outputTokens,
				cacheReadTokens,
				cacheWriteTokens,
				reasoningTokens,
				cost ?? "null",
				usageIndex,
			].join(":");
			if (seen.has(dedupKey)) continue;
			seen.add(dedupKey);

			const durationMs = numberOrZero(usage.time);
			const anchoredTs =
				explicitTs !== null && durationMs > 0
					? Math.max(0, explicitTs - durationMs)
					: eventTs;

			const rec = usageRecord(
				{
					harness: "junie",
					sessionId: meta.sessionId,
					messageId: dedupKey,
					cwd: meta.cwd,
					model: modelName(rawModel),
					timestamp: anchoredTs,
				},
				{
					input: inputTokens,
					output: outputTokens,
					cacheRead: cacheReadTokens,
					cacheWrite: cacheWriteTokens,
					reasoning: reasoningTokens,
					cost,
				},
			);

			if (!hasTokenUsage(rec) && (cost === null || cost <= 0)) {
				continue;
			}
			records.push(rec);
		}
	}

	return records;
}

export function readJunieUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const sessions = collectJunieSessions(paths);
	const targets = item
		? sessions.filter(
				(s) => s.sessionId === item.sessionId || s.eventsPath === item.filePath,
			)
		: sessions;

	const result = blankSourceResult("junie", sessions.length > 0);
	const messages = new Map<string, number>();

	for (const meta of targets) {
		result.records.push(...parseJunieFileUsage(meta, messages));
	}

	result.messages = messages;
	return result;
}
