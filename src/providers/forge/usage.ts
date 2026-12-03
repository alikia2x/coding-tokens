import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import type { SourceResult, UsageRecord } from "../../types";
import {
	blankSourceResult,
	finiteCostOrNull,
	hasTokenUsage,
	modelName,
	normalizedCwd,
	numberOrZero,
	objectOrEmpty,
	textOrNull,
	timestampMs,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	extractForgeCwdFromContext,
	getForgeDbPaths,
	parseForgeJson,
} from "./discovery";

function extractForgeTokenNumber(value: unknown): number {
	if (typeof value === "number") {
		return Number.isFinite(value) && value > 0 ? value : 0;
	}
	const obj = objectOrEmpty(value);
	return Math.max(0, numberOrZero(obj.actual ?? obj.estimated ?? obj.total));
}

function readForgeDbUsage(
	dbPath: string,
	messagesMap: Map<string, number>,
	targetSessionId?: string,
): UsageRecord[] {
	const records: UsageRecord[] = [];

	try {
		const handle = openSafeReadonlyDatabase(dbPath);
		try {
			const tables = tablesIn(handle.db);
			if (!tables.has("conversations")) return records;

			const query = targetSessionId
				? "SELECT * FROM conversations WHERE conversation_id = ?"
				: "SELECT * FROM conversations";
			const rows = (
				targetSessionId
					? handle.db.query(query).all(targetSessionId)
					: handle.db.query(query).all()
			) as Array<Record<string, unknown>>;

			for (const row of rows) {
				const sid = textOrNull(row.conversation_id) ?? textOrNull(row.id);
				if (!sid) continue;

				const contextObj = parseForgeJson(row.context);
				const cwd =
					normalizedCwd(row.cwd) ?? extractForgeCwdFromContext(contextObj);
				const convUpdatedTs =
					timestampMs(row.updated_at) ?? timestampMs(row.created_at);
				const fallbackModel = textOrNull(contextObj.model) ?? "unknown";
				let lastKnownModel = fallbackModel;

				const messages = Array.isArray(contextObj.messages)
					? contextObj.messages
					: [];
				let messageUsageCount = 0;
				let msgSeq = 0;

				for (const rawItem of messages) {
					const item = objectOrEmpty(rawItem);
					const msg = objectOrEmpty(item.message);
					const textMsg = objectOrEmpty(msg.text);
					const role = textOrNull(textMsg.role) ?? textOrNull(item.role);
					if (role === "user") {
						messagesMap.set(sid, (messagesMap.get(sid) ?? 0) + 1);
					}

					const rawModel =
						textOrNull(textMsg.model) ??
						textOrNull(objectOrEmpty(item.usage).model) ??
						lastKnownModel;
					if (rawModel && rawModel !== "unknown") {
						lastKnownModel = rawModel;
					}

					const usageObj = objectOrEmpty(item.usage);
					if (Object.keys(usageObj).length === 0) continue;

					// Forge prompt_tokens.actual includes cached_tokens.actual; subtract to keep uncached.
					const promptTotal = extractForgeTokenNumber(
						usageObj.prompt_tokens ?? usageObj.input_tokens,
					);
					const cachedRead = extractForgeTokenNumber(
						usageObj.cached_tokens ?? usageObj.cache_read_input_tokens,
					);
					const cacheWrite = extractForgeTokenNumber(
						usageObj.cache_write_tokens ?? usageObj.cache_creation_input_tokens,
					);
					const outputTokens = extractForgeTokenNumber(
						usageObj.completion_tokens ?? usageObj.output_tokens,
					);
					const reasoningTokens = extractForgeTokenNumber(
						usageObj.reasoning_tokens,
					);
					const uncachedInput = Math.max(
						0,
						promptTotal - cachedRead - cacheWrite,
					);
					const cost = finiteCostOrNull(usageObj.cost);

					const ts =
						timestampMs(textMsg.timestamp) ??
						timestampMs(item.timestamp) ??
						convUpdatedTs;

					msgSeq++;
					const rec = usageRecord(
						{
							harness: "forge",
							sessionId: sid,
							messageId: `${sid}:m${msgSeq}`,
							cwd,
							model: modelName(rawModel),
							timestamp: ts,
						},
						{
							input: uncachedInput,
							output: Math.max(outputTokens, reasoningTokens),
							cacheRead: cachedRead,
							cacheWrite,
							reasoning: reasoningTokens,
							cost,
						},
					);
					if (!hasTokenUsage(rec) && (cost === null || cost <= 0)) continue;
					records.push(rec);
					messageUsageCount++;
				}

				if (messageUsageCount === 0 && row.metrics) {
					const metrics = parseForgeJson(row.metrics);
					const totalPrompt = Math.max(
						0,
						numberOrZero(metrics.input_tokens ?? metrics.prompt_tokens),
					);
					const cachedRead = Math.max(
						0,
						numberOrZero(
							metrics.cached_input_tokens ??
								metrics.cached_tokens ??
								metrics.cache_read_input_tokens,
						),
					);
					const cacheWrite = Math.max(
						0,
						numberOrZero(
							metrics.cache_write_tokens ?? metrics.cache_creation_input_tokens,
						),
					);
					const outputTokens = Math.max(
						0,
						numberOrZero(metrics.output_tokens ?? metrics.completion_tokens),
					);
					const reasoningTokens = Math.max(
						0,
						numberOrZero(metrics.reasoning_tokens),
					);
					const uncachedInput = Math.max(
						0,
						totalPrompt - cachedRead - cacheWrite,
					);
					const cost = finiteCostOrNull(metrics.cost ?? metrics.total_cost);
					const metricModel =
						textOrNull(metrics.model) ??
						textOrNull(metrics.model_id) ??
						lastKnownModel;
					const rec = usageRecord(
						{
							harness: "forge",
							sessionId: sid,
							messageId: `${sid}:metrics`,
							cwd,
							model: modelName(metricModel),
							timestamp: convUpdatedTs,
						},
						{
							input: uncachedInput,
							output: Math.max(outputTokens, reasoningTokens),
							cacheRead: cachedRead,
							cacheWrite,
							reasoning: reasoningTokens,
							cost,
						},
					);
					if (hasTokenUsage(rec) || (cost !== null && cost > 0)) {
						records.push(rec);
					}
				}
			}
		} finally {
			handle.close();
		}
	} catch {
		// skip malformed db
	}

	return records;
}

export function readForgeUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const dbPaths = item ? [item.filePath] : getForgeDbPaths(paths);
	const available = dbPaths.length > 0;
	const result = blankSourceResult("forge", available);
	if (!available) return result;

	const messages = new Map<string, number>();
	for (const dbPath of dbPaths) {
		result.records.push(...readForgeDbUsage(dbPath, messages, item?.sessionId));
	}
	result.messages = messages;
	return result;
}
