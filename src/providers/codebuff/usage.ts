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
	textOrNull,
	timestampMs,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	type CodebuffSessionEntry,
	discoverCodebuffEntries,
	findCodebuffEntry,
	isCodebuffAvailable,
	parseCodebuffChatIdToIso,
	readChatMessagesArray,
} from "./discovery";

interface ExtractedUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	reasoning: number;
	credits: number;
	model: string | null;
	usedPromptTokensField: boolean;
}

function emptyUsage(): ExtractedUsage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		reasoning: 0,
		credits: 0,
		model: null,
		usedPromptTokensField: false,
	};
}

function mergeFallback(target: ExtractedUsage, source: ExtractedUsage): void {
	if (target.input <= 0 && source.input > 0) {
		target.input = source.input;
		target.usedPromptTokensField = source.usedPromptTokensField;
	}
	if (target.output <= 0 && source.output > 0) {
		target.output = source.output;
	}
	if (target.cacheRead <= 0 && source.cacheRead > 0) {
		target.cacheRead = source.cacheRead;
	}
	if (target.cacheWrite <= 0 && source.cacheWrite > 0) {
		target.cacheWrite = source.cacheWrite;
	}
	if (target.reasoning <= 0 && source.reasoning > 0) {
		target.reasoning = source.reasoning;
	}
	if (target.credits <= 0 && source.credits > 0) {
		target.credits = source.credits;
	}
	if (!target.model && source.model) {
		target.model = source.model;
	}
}

function parseUsageObject(raw: unknown): ExtractedUsage {
	const u = objectOrEmpty(raw);
	const res = emptyUsage();
	if (Object.keys(u).length === 0) return res;

	const directInput = numberOrZero(u.inputTokens ?? u.input_tokens);
	const promptInput = numberOrZero(u.promptTokens ?? u.prompt_tokens);
	if (directInput > 0) {
		res.input = directInput;
		res.usedPromptTokensField = false;
	} else if (promptInput > 0) {
		res.input = promptInput;
		res.usedPromptTokensField = true;
	}

	res.output = numberOrZero(
		u.outputTokens ??
			u.output_tokens ??
			u.completionTokens ??
			u.completion_tokens,
	);

	const promptDetails = objectOrEmpty(
		u.promptTokensDetails ?? u.prompt_tokens_details,
	);
	res.cacheRead = numberOrZero(
		u.cacheReadInputTokens ??
			u.cache_read_input_tokens ??
			u.cachedTokensCreated ??
			u.cached_tokens_created ??
			promptDetails.cachedTokens ??
			promptDetails.cached_tokens,
	);
	res.cacheWrite = numberOrZero(
		u.cacheCreationInputTokens ??
			u.cache_creation_input_tokens ??
			u.cacheCreationTokens ??
			u.cache_creation_tokens,
	);
	const outDetails = objectOrEmpty(
		u.completionTokensDetails ?? u.completion_tokens_details,
	);
	res.reasoning = numberOrZero(
		u.reasoningTokens ??
			u.reasoning_tokens ??
			outDetails.reasoningTokens ??
			outDetails.reasoning_tokens,
	);

	const credits = finiteCostOrNull(u.credits);
	if (credits != null && credits > 0) res.credits = credits;
	res.model = textOrNull(u.model);
	return res;
}

function extractRunStateUsage(
	meta: Record<string, unknown>,
): ExtractedUsage | null {
	const runState = objectOrEmpty(meta.runState);
	const sessionState = objectOrEmpty(runState.sessionState);
	const mainAgent = objectOrEmpty(sessionState.mainAgentState);
	const history = Array.isArray(mainAgent.messageHistory)
		? mainAgent.messageHistory
		: null;
	if (!history) return null;

	const acc = emptyUsage();
	let found = false;
	for (let i = history.length - 1; i >= 0; i--) {
		const entry = objectOrEmpty(history[i]);
		if (textOrNull(entry.role) !== "assistant") continue;
		const providerOptions = objectOrEmpty(entry.providerOptions);
		if (Object.keys(providerOptions).length === 0) continue;

		const entryUsage = emptyUsage();
		mergeFallback(entryUsage, parseUsageObject(providerOptions.usage));
		const cb = objectOrEmpty(providerOptions.codebuff);
		mergeFallback(entryUsage, parseUsageObject(cb.usage));
		const cbModel = textOrNull(cb.model);
		if (!entryUsage.model && cbModel) entryUsage.model = cbModel;

		if (
			entryUsage.input > 0 ||
			entryUsage.output > 0 ||
			entryUsage.cacheRead > 0 ||
			entryUsage.cacheWrite > 0 ||
			entryUsage.credits > 0 ||
			entryUsage.model != null
		) {
			found = true;
		}
		mergeFallback(acc, entryUsage);
	}
	return found ? acc : null;
}

function extractAssistantUsage(msg: Record<string, unknown>): ExtractedUsage {
	const meta = objectOrEmpty(msg.metadata);
	const combined = emptyUsage();
	combined.model = textOrNull(meta.model ?? msg.model);

	if (meta.usage) {
		mergeFallback(combined, parseUsageObject(meta.usage));
	}
	const metaCodebuff = objectOrEmpty(meta.codebuff);
	if (metaCodebuff.usage) {
		mergeFallback(combined, parseUsageObject(metaCodebuff.usage));
	}
	const rs = extractRunStateUsage(meta);
	if (rs) {
		mergeFallback(combined, rs);
	}

	const msgCredits = finiteCostOrNull(msg.credits);
	if (msgCredits != null && msgCredits > 0 && combined.credits <= 0) {
		combined.credits = msgCredits;
	}
	return combined;
}

function parseEntryUsage(
	entry: CodebuffSessionEntry,
	result: SourceResult,
): void {
	const messages = readChatMessagesArray(entry.filePath);
	const chatFallbackTs =
		timestampMs(entry.startedAt ?? parseCodebuffChatIdToIso(entry.chatId)) ??
		Math.round(entry.mtimeMs);
	let userMessages = 0;

	for (const raw of messages) {
		const msg = objectOrEmpty(raw);
		const variant = textOrNull(msg.variant);
		const role = textOrNull(msg.role);

		if (variant === "user" || role === "user") {
			const content = textOrNull(msg.content);
			if (content?.trim()) userMessages += 1;
			continue;
		}

		if (variant !== "ai" && variant !== "agent" && role !== "assistant") {
			continue;
		}

		const usage = extractAssistantUsage(msg);
		const uncachedInput = usage.usedPromptTokensField
			? Math.max(0, usage.input - usage.cacheRead)
			: usage.input;
		const totalOutput =
			usage.output >= usage.reasoning
				? usage.output
				: usage.output + usage.reasoning;
		const costUsd = usage.credits > 0 ? usage.credits * 0.01 : null;
		const ts =
			timestampMs(msg.sentAt ?? msg.timestamp ?? msg.createdAt) ??
			chatFallbackTs;

		const rec = usageRecord(
			{
				harness: "codebuff",
				model: modelName(usage.model ?? entry.model ?? "codebuff"),
				sessionId: entry.sessionId,
				messageId:
					textOrNull(msg.id) ??
					`codebuff-${entry.sessionId}-${result.records.length}`,
				timestamp: ts,
				cwd: entry.cwd,
			},
			{
				input: uncachedInput,
				output: totalOutput,
				cacheRead: usage.cacheRead,
				cacheWrite: usage.cacheWrite,
				reasoning: Math.min(usage.reasoning, totalOutput),
				cost: costUsd,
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

export function readCodebuffUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const result = blankSourceResult("codebuff", isCodebuffAvailable(paths));
	const entries = item
		? (() => {
				const found =
					findCodebuffEntry(paths, item.sessionId) ??
					findCodebuffEntry(paths, item.filePath);
				return found ? [found] : [];
			})()
		: discoverCodebuffEntries(paths);

	for (const entry of entries) {
		try {
			parseEntryUsage(entry, result);
		} catch (err) {
			result.warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}
	return result;
}
