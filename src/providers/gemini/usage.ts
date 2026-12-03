import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import type { SourceResult, UsageRecord } from "../../types";
import {
	blankSourceResult,
	hasTokenUsage,
	modelName,
	normalizedCwd,
	numberOrZero,
	objectOrEmpty,
	parseJsonl,
	textOrNull,
	timestampMs,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	getGeminiSessionFiles,
	isGeminiAvailable,
	resolveGeminiProjectRoot,
} from "./discovery";

interface NormalizedGeminiTokens {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	reasoningTokens: number;
}

function readRawTokenNumber(
	tokens: Record<string, unknown>,
	keys: readonly string[],
): number | null {
	for (const key of keys) {
		if (tokens[key] !== undefined && tokens[key] !== null) {
			return numberOrZero(tokens[key]);
		}
	}
	return null;
}

function normalizeGeminiChatTokens(
	tokensObj: Record<string, unknown>,
): NormalizedGeminiTokens {
	const rawInput =
		readRawTokenNumber(tokensObj, [
			"input",
			"prompt",
			"input_tokens",
			"prompt_tokens",
			"promptTokenCount",
		]) ?? 0;
	const output =
		readRawTokenNumber(tokensObj, [
			"output",
			"candidates",
			"output_tokens",
			"completion_tokens",
			"candidatesTokenCount",
		]) ?? 0;
	const cached =
		readRawTokenNumber(tokensObj, [
			"cached",
			"cached_tokens",
			"cachedContentTokenCount",
		]) ?? 0;
	const thoughts =
		readRawTokenNumber(tokensObj, [
			"thoughts",
			"reasoning",
			"thoughts_tokens",
			"reasoning_tokens",
		]) ?? 0;
	const tool = readRawTokenNumber(tokensObj, ["tool", "tool_tokens"]) ?? 0;
	const total = readRawTokenNumber(tokensObj, [
		"total",
		"totalTokenCount",
		"total_tokens",
	]);

	let uncachedInput = rawInput;
	if (total !== null && cached > 0) {
		const inclusiveTotal = rawInput + output + thoughts + tool;
		const exclusiveTotal = inclusiveTotal + cached;
		if (total === inclusiveTotal && total !== exclusiveTotal) {
			uncachedInput = Math.max(0, rawInput - Math.min(cached, rawInput));
		}
	}

	return {
		inputTokens: uncachedInput + tool,
		outputTokens: output + thoughts,
		cacheReadTokens: cached,
		reasoningTokens: thoughts,
	};
}

function normalizeGeminiHeadlessStatsTokens(
	value: Record<string, unknown>,
): NormalizedGeminiTokens | null {
	const hasTokensWrapper = value.tokens !== undefined && value.tokens !== null;
	const tokens = hasTokensWrapper ? objectOrEmpty(value.tokens) : value;

	const promptInput = readRawTokenNumber(tokens, [
		"prompt",
		"input_tokens",
		"prompt_tokens",
		"promptTokenCount",
	]);
	const netInput = readRawTokenNumber(tokens, ["input"]);
	const wrapperInput = hasTokensWrapper ? netInput : null;
	const rawInput = promptInput ?? wrapperInput ?? netInput ?? 0;

	const output =
		readRawTokenNumber(tokens, [
			"candidates",
			"output",
			"output_tokens",
			"candidates_tokens",
			"candidatesTokenCount",
		]) ?? 0;
	const cached =
		readRawTokenNumber(tokens, [
			"cached",
			"cached_tokens",
			"cachedContentTokenCount",
		]) ?? 0;
	const thoughts =
		readRawTokenNumber(tokens, [
			"thoughts",
			"thoughts_tokens",
			"reasoning",
			"reasoning_tokens",
		]) ?? 0;
	const tool = readRawTokenNumber(tokens, ["tool", "tool_tokens"]) ?? 0;

	if (
		rawInput === 0 &&
		output === 0 &&
		cached === 0 &&
		thoughts === 0 &&
		tool === 0
	) {
		return null;
	}

	const inputIncludesCache =
		promptInput !== null || wrapperInput !== null || netInput === null;
	const uncachedInput = inputIncludesCache
		? Math.max(0, rawInput - Math.min(cached, rawInput))
		: rawInput;

	return {
		inputTokens: uncachedInput + tool,
		outputTokens: output + thoughts,
		cacheReadTokens: cached,
		reasoningTokens: thoughts,
	};
}

function buildRecord(
	sessionId: string,
	messageId: string,
	cwd: string | null,
	model: string,
	timestamp: number | null,
	tokens: NormalizedGeminiTokens,
): UsageRecord {
	return usageRecord(
		{
			harness: "gemini",
			sessionId,
			messageId,
			cwd,
			model,
			timestamp,
		},
		{
			input: tokens.inputTokens,
			output: tokens.outputTokens,
			cacheRead: tokens.cacheReadTokens,
			cacheWrite: 0,
			reasoning: tokens.reasoningTokens,
		},
	);
}

function parseGeminiJsonUsage(
	filePath: string,
	fallbackTs: number | null,
	records: UsageRecord[],
	messages: Map<string, number>,
): void {
	const stem = path.basename(filePath, path.extname(filePath));
	const root = objectOrEmpty(JSON.parse(readFileSync(filePath, "utf8")));
	const sessionId =
		textOrNull(root.sessionId) ?? textOrNull(root.session_id) ?? stem;
	const cwd =
		normalizedCwd(root.cwd ?? root.projectPath) ??
		resolveGeminiProjectRoot(filePath);

	if (Array.isArray(root.messages)) {
		for (let i = 0; i < root.messages.length; i++) {
			const msg = objectOrEmpty(root.messages[i]);
			const msgType = textOrNull(msg.type);
			if (msgType === "user") {
				messages.set(sessionId, (messages.get(sessionId) ?? 0) + 1);
				continue;
			}
			const tokensObj =
				msg.tokens &&
				typeof msg.tokens === "object" &&
				!Array.isArray(msg.tokens)
					? objectOrEmpty(msg.tokens)
					: null;
			if (!tokensObj) continue;
			const model = textOrNull(msg.model) ?? textOrNull(root.model);
			if (!model) continue;

			const normalized = normalizeGeminiChatTokens(tokensObj);
			const ts = timestampMs(msg.timestamp) ?? fallbackTs;
			const messageId = textOrNull(msg.id) ?? `${sessionId}:${i}`;
			records.push(
				buildRecord(
					sessionId,
					messageId,
					cwd,
					modelName(model, model),
					ts,
					normalized,
				),
			);
		}
		return;
	}

	// Single headless JSON object (tokens or stats)
	const ts =
		timestampMs(root.timestamp) ?? timestampMs(root.created_at) ?? fallbackTs;
	const topModel = textOrNull(root.model);
	if (root.tokens && topModel) {
		const normalized = normalizeGeminiChatTokens(objectOrEmpty(root.tokens));
		records.push(
			buildRecord(
				sessionId,
				textOrNull(root.id) ?? `${sessionId}:0`,
				cwd,
				modelName(topModel, topModel),
				ts,
				normalized,
			),
		);
		return;
	}

	const stats = objectOrEmpty(root.stats ?? objectOrEmpty(root.result).stats);
	const models = objectOrEmpty(stats.models);
	if (Object.keys(models).length > 0) {
		for (const [modelKey, modelData] of Object.entries(models)) {
			const normalized = normalizeGeminiHeadlessStatsTokens(
				objectOrEmpty(modelData),
			);
			if (!normalized) continue;
			records.push(
				buildRecord(
					sessionId,
					`${sessionId}:stats:${modelKey}`,
					cwd,
					modelName(modelKey, modelKey),
					ts,
					normalized,
				),
			);
		}
	} else if (Object.keys(stats).length > 0) {
		const normalized = normalizeGeminiHeadlessStatsTokens(stats);
		if (normalized) {
			const model = topModel ?? "unknown";
			records.push(
				buildRecord(
					sessionId,
					`${sessionId}:stats`,
					cwd,
					modelName(model, model),
					ts,
					normalized,
				),
			);
		}
	}
}

function parseGeminiJsonlUsage(
	filePath: string,
	fallbackTs: number | null,
	records: UsageRecord[],
	messages: Map<string, number>,
): void {
	const stem = path.basename(filePath, ".jsonl");
	const rows = parseJsonl(readFileSync(filePath, "utf8")).map(objectOrEmpty);

	let sessionId = stem;
	let cwd: string | null = resolveGeminiProjectRoot(filePath);
	let currentModel: string | null = null;
	const perMessageRecords: UsageRecord[] = [];
	const byIdIndex = new Map<string, number>();
	const statsRecords: UsageRecord[] = [];
	const seenUserIds = new Set<string>();

	for (let i = 0; i < rows.length; i++) {
		const row = rows[i];
		if (!row) continue;
		const rowType = textOrNull(row.type) ?? "";
		const sid = textOrNull(row.session_id) ?? textOrNull(row.sessionId);
		if (sid) sessionId = sid;
		if (!cwd && (row.cwd || row.projectPath)) {
			cwd = normalizedCwd(row.cwd ?? row.projectPath);
		}

		if (rowType === "init") {
			const initModel = textOrNull(row.model);
			if (initModel) currentModel = initModel;
			continue;
		}

		if (rowType === "user" || (rowType === "message" && row.role === "user")) {
			const uid = textOrNull(row.id) ?? `user:${i}`;
			if (!seenUserIds.has(uid)) {
				seenUserIds.add(uid);
				messages.set(sessionId, (messages.get(sessionId) ?? 0) + 1);
			}
			continue;
		}

		const ts =
			timestampMs(row.timestamp) ?? timestampMs(row.created_at) ?? fallbackTs;

		if (rowType === "gemini" || row.tokens !== undefined) {
			const rowModel = textOrNull(row.model);
			if (rowModel) currentModel = rowModel;
			const tokensObj =
				row.tokens &&
				typeof row.tokens === "object" &&
				!Array.isArray(row.tokens)
					? objectOrEmpty(row.tokens)
					: null;
			const resolvedModel = rowModel ?? currentModel;
			if (!tokensObj || !resolvedModel) continue;

			const normalized = normalizeGeminiChatTokens(tokensObj);
			const rawId = textOrNull(row.id);
			const messageId = rawId ?? `${sessionId}:${i}`;
			const rec = buildRecord(
				sessionId,
				messageId,
				cwd,
				modelName(resolvedModel, resolvedModel),
				ts,
				normalized,
			);

			if (rawId) {
				const existingIdx = byIdIndex.get(rawId);
				if (existingIdx !== undefined) {
					perMessageRecords[existingIdx] = rec;
				} else {
					byIdIndex.set(rawId, perMessageRecords.length);
					perMessageRecords.push(rec);
				}
			} else {
				perMessageRecords.push(rec);
			}
			continue;
		}

		const stats = objectOrEmpty(row.stats ?? objectOrEmpty(row.result).stats);
		if (Object.keys(stats).length > 0) {
			const models = objectOrEmpty(stats.models);
			if (Object.keys(models).length > 0) {
				for (const [modelKey, modelData] of Object.entries(models)) {
					const normalized = normalizeGeminiHeadlessStatsTokens(
						objectOrEmpty(modelData),
					);
					if (!normalized) continue;
					statsRecords.push(
						buildRecord(
							sessionId,
							`${sessionId}:stats:${i}:${modelKey}`,
							cwd,
							modelName(modelKey, modelKey),
							ts,
							normalized,
						),
					);
				}
			} else {
				const normalized = normalizeGeminiHeadlessStatsTokens(stats);
				if (normalized) {
					const resolvedModel =
						textOrNull(row.model) ?? currentModel ?? "unknown";
					statsRecords.push(
						buildRecord(
							sessionId,
							`${sessionId}:stats:${i}`,
							cwd,
							modelName(resolvedModel, resolvedModel),
							ts,
							normalized,
						),
					);
				}
			}
		}
	}

	// Never double-count aggregate stats when per-message records exist in the same file.
	if (perMessageRecords.length > 0) {
		records.push(...perMessageRecords);
	} else {
		records.push(...statsRecords);
	}
}

export function readGeminiUsageSync(
	paths: PlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const available = isGeminiAvailable(paths);
	const result = blankSourceResult("gemini", available);
	if (!available) return result;

	const files = item ? [item.filePath] : getGeminiSessionFiles(paths);
	const records: UsageRecord[] = [];
	const messages = new Map<string, number>();

	for (const filePath of files) {
		try {
			const stat = statSync(filePath);
			const fallbackTs = Math.round(stat.mtimeMs);
			if (filePath.endsWith(".jsonl")) {
				parseGeminiJsonlUsage(filePath, fallbackTs, records, messages);
			} else {
				parseGeminiJsonUsage(filePath, fallbackTs, records, messages);
			}
		} catch (error) {
			result.warnings.push(
				`Gemini CLI: failed to read ${filePath} (${String(error)})`,
			);
		}
	}

	result.records = records.filter(hasTokenUsage);
	result.messages = messages;
	return result;
}
