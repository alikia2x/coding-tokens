import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import type { SourceResult, UsageRecord } from "../../types";
import {
	blankSourceResult,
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
	type AugmentSessionFileMeta,
	getAugmentSessionFiles,
	parseAugmentSessionFile,
} from "./discovery";

function parseAugmentFileUsage(
	meta: AugmentSessionFileMeta,
	messages: Map<string, number>,
): UsageRecord[] {
	const records: UsageRecord[] = [];
	const data = meta.data;
	const agentState = objectOrEmpty(data.agentState);
	const defaultModel = textOrNull(agentState.modelId) ?? "unknown";
	const chatHistory = Array.isArray(data.chatHistory) ? data.chatHistory : [];

	for (let idx = 0; idx < chatHistory.length; idx++) {
		const turn = objectOrEmpty(chatHistory[idx]);
		const exchange = objectOrEmpty(turn.exchange);
		const hasUserPrompt =
			textOrNull(exchange.request_message) !== null ||
			(Array.isArray(exchange.request_nodes) &&
				exchange.request_nodes.some((n) => {
					const node = objectOrEmpty(n);
					return (
						textOrNull(objectOrEmpty(node.text_node).content) !== null ||
						textOrNull(node.text ?? node.content) !== null
					);
				}));
		if (hasUserPrompt && turn.completed === true) {
			messages.set(meta.sessionId, (messages.get(meta.sessionId) ?? 0) + 1);
		}
		// Completeness gate: skip aborted or in-progress turns.
		if (turn.completed !== true) continue;

		const nodes = Array.isArray(exchange.response_nodes)
			? exchange.response_nodes
			: [];

		// Take the last non-empty token_usage in response_nodes so streamed updates never double-count.
		let lastUsage: Record<string, unknown> | null = null;
		for (const rawNode of nodes) {
			const node = objectOrEmpty(rawNode);
			const usage = objectOrEmpty(node.token_usage);
			if (Object.keys(usage).length === 0) continue;
			const hasAny =
				numberOrZero(usage.input_tokens) > 0 ||
				numberOrZero(usage.output_tokens) > 0 ||
				numberOrZero(usage.cache_read_input_tokens) > 0 ||
				numberOrZero(usage.cache_creation_input_tokens) > 0 ||
				numberOrZero(usage.reasoning_tokens) > 0;
			if (hasAny) {
				lastUsage = usage;
			}
		}
		if (!lastUsage) continue;

		// Augment reports input_tokens already uncached; never subtract cache_read_input_tokens.
		const inputTokens = Math.max(0, numberOrZero(lastUsage.input_tokens));
		const baseOutput = Math.max(0, numberOrZero(lastUsage.output_tokens));
		const reasoningTokens = Math.max(
			0,
			numberOrZero(lastUsage.reasoning_tokens),
		);
		const outputTokens = Math.max(baseOutput, reasoningTokens);
		const cacheReadTokens = Math.max(
			0,
			numberOrZero(lastUsage.cache_read_input_tokens),
		);
		const cacheWriteTokens = Math.max(
			0,
			numberOrZero(lastUsage.cache_creation_input_tokens),
		);

		const rawModel = textOrNull(exchange.model_id) ?? defaultModel;
		const ts =
			timestampMs(turn.finishedAt) ??
			timestampMs(turn.startedAt) ??
			meta.startedAt;

		const msgId =
			textOrNull(exchange.request_id) ??
			`${meta.sessionId}:turn-${String(turn.sequenceId ?? idx)}`;

		// Intentionally ignore subAgentCostUsd so list pricing estimates from model.
		const rec = usageRecord(
			{
				harness: "augment",
				sessionId: meta.sessionId,
				messageId: msgId,
				cwd: meta.cwd,
				model: modelName(rawModel),
				timestamp: ts,
			},
			{
				input: inputTokens,
				output: outputTokens,
				cacheRead: cacheReadTokens,
				cacheWrite: cacheWriteTokens,
				reasoning: reasoningTokens,
				cost: null,
			},
		);

		if (hasTokenUsage(rec)) {
			records.push(rec);
		}
	}

	return records;
}

export function readAugmentUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const allFiles = getAugmentSessionFiles(paths);
	const candidates = item ? [item.filePath] : allFiles;
	const result = blankSourceResult("augment", allFiles.length > 0);
	const seenIds = new Set<string>();
	const messages = new Map<string, number>();

	for (const filePath of candidates) {
		const meta = parseAugmentSessionFile(filePath);
		if (!meta || seenIds.has(meta.sessionId)) continue;
		seenIds.add(meta.sessionId);
		result.records.push(...parseAugmentFileUsage(meta, messages));
	}

	result.messages = messages;
	return result;
}
