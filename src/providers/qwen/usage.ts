import { readFileSync, statSync } from "node:fs";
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
	extractQwenFallbackSessionId,
	extractQwenPartsText,
	getQwenSessionFiles,
	isQwenAvailable,
} from "./discovery";

function normalizeQwenUsageMetadata(usage: Record<string, unknown>): {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	reasoningTokens: number;
} {
	const prompt = numberOrZero(usage.promptTokenCount);
	const candidates = numberOrZero(usage.candidatesTokenCount);
	const thoughts = numberOrZero(usage.thoughtsTokenCount);
	const cached = numberOrZero(usage.cachedContentTokenCount);

	const inputTokens = cached <= prompt ? prompt - cached : prompt;
	const hasTotal =
		usage.totalTokenCount !== undefined && usage.totalTokenCount !== null;
	const total = hasTotal ? numberOrZero(usage.totalTokenCount) : null;

	const thoughtsInCandidates =
		thoughts > 0 &&
		total !== null &&
		((total === 0 && candidates > 0) ||
			(total > 0 && total === prompt + candidates));

	const reasoningTokens = thoughtsInCandidates
		? Math.min(thoughts, candidates)
		: thoughts;
	const outputTokens = thoughtsInCandidates
		? candidates
		: candidates + thoughts;

	return {
		inputTokens,
		outputTokens,
		cacheReadTokens: cached,
		reasoningTokens,
	};
}

export function readQwenUsageSync(
	paths: PlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const available = isQwenAvailable(paths);
	const result = blankSourceResult("qwen", available);
	if (!available) return result;

	const files = item ? [item.filePath] : getQwenSessionFiles(paths);
	const records: UsageRecord[] = [];
	const messages = new Map<string, number>();

	for (const filePath of files) {
		try {
			const stat = statSync(filePath);
			const fallbackTs = Math.round(stat.mtimeMs);
			const fallbackSessionId = extractQwenFallbackSessionId(filePath);
			const rows = parseJsonl(readFileSync(filePath, "utf8")).map(
				objectOrEmpty,
			);

			let sessionCwd: string | null = null;
			let messageIndex = 0;

			for (let i = 0; i < rows.length; i++) {
				const row = rows[i];
				if (!row) continue;
				if (row.cwd) {
					sessionCwd = normalizedCwd(row.cwd) ?? sessionCwd;
				}

				const rowType = textOrNull(row.type) ?? "";
				const sessionId = textOrNull(row.sessionId) ?? fallbackSessionId;

				if (rowType === "user") {
					const msg = objectOrEmpty(row.message);
					const userText = extractQwenPartsText(
						msg.parts ?? msg.content,
						false,
					);
					if (userText.trim().length > 0) {
						messages.set(sessionId, (messages.get(sessionId) ?? 0) + 1);
					}
					continue;
				}

				if (rowType !== "assistant") continue;
				const usageObj =
					row.usageMetadata &&
					typeof row.usageMetadata === "object" &&
					!Array.isArray(row.usageMetadata)
						? objectOrEmpty(row.usageMetadata)
						: null;
				if (!usageObj) continue;

				const tokens = normalizeQwenUsageMetadata(usageObj);
				const ts = timestampMs(row.timestamp) ?? fallbackTs;
				const model = modelName(row.model, "unknown");
				const messageId =
					textOrNull(row.uuid) ?? `${sessionId}:${messageIndex}`;
				messageIndex += 1;

				records.push(
					usageRecord(
						{
							harness: "qwen",
							sessionId,
							messageId,
							turnId: textOrNull(row.parentUuid) ?? undefined,
							cwd: sessionCwd,
							model,
							timestamp: ts,
						},
						{
							input: tokens.inputTokens,
							output: tokens.outputTokens,
							cacheRead: tokens.cacheReadTokens,
							cacheWrite: 0,
							reasoning: tokens.reasoningTokens,
						},
					),
				);
			}
		} catch (error) {
			result.warnings.push(
				`Qwen Code: failed to read ${filePath} (${String(error)})`,
			);
		}
	}

	result.records = records.filter(hasTokenUsage);
	result.messages = messages;
	return result;
}
