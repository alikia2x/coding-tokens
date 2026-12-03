import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase } from "../../platform/sqlite";
import type { SourceResult, UsageRecord } from "../../types";
import {
	blankSourceResult,
	hasTokenUsage,
	modelName,
	numberOrZero,
	objectOrEmpty,
	textOrNull,
	uniqueBy,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	decodeZedThreadRow,
	getZedDbPaths,
	queryZedThreadRows,
	type ZedDecodedThread,
} from "./discovery";

function extractZedTokenEntry(raw: unknown): {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
} {
	const obj = objectOrEmpty(raw);
	return {
		input: numberOrZero(obj.input_tokens),
		output: numberOrZero(obj.output_tokens),
		cacheRead: numberOrZero(obj.cache_read_input_tokens),
		cacheWrite: numberOrZero(obj.cache_creation_input_tokens),
	};
}

function hasAnyTokens(t: {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}): boolean {
	return t.input > 0 || t.output > 0 || t.cacheRead > 0 || t.cacheWrite > 0;
}

function countZedUserMessages(doc: Record<string, unknown>): number {
	if (!Array.isArray(doc.messages)) return 0;
	let count = 0;
	for (const item of doc.messages) {
		const obj = objectOrEmpty(item);
		if (obj.User !== undefined) {
			count += 1;
		}
	}
	return count;
}

function resolveZedModel(doc: Record<string, unknown>): {
	model: string;
	pricingModel: string | null;
} {
	const modelObj = objectOrEmpty(doc.model);
	const rawProvider = textOrNull(modelObj.provider)?.trim() ?? null;
	const rawModel = textOrNull(modelObj.model)?.trim() ?? null;
	const model = modelName(rawModel, "Unknown model");
	if (!rawModel) return { model, pricingModel: null };
	if (
		rawProvider &&
		rawProvider.toLowerCase() !== "zed.dev" &&
		rawProvider.toLowerCase() !== "openai-subscribed" &&
		!rawModel.includes("/")
	) {
		return { model, pricingModel: `${rawProvider}/${rawModel}` };
	}
	return { model, pricingModel: rawModel };
}

function applyZedSubagentMeta(
	rec: UsageRecord,
	decoded: ZedDecodedThread,
): UsageRecord {
	if (!decoded.isSubagent) return rec;
	rec.isSubagent = true;
	if (decoded.parentSessionId) {
		rec.parentSessionId = decoded.parentSessionId;
	}
	if (decoded.subagentRole) {
		rec.subagentRole = decoded.subagentRole;
	}
	rec.subagentType = "subagent";
	return rec;
}

export function readZedUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const dbPaths = item ? [item.filePath] : getZedDbPaths(paths);
	const result = blankSourceResult("zed", dbPaths.length > 0);
	if (!result.available) return result;

	const records: UsageRecord[] = [];
	const messages = new Map<string, number>();

	for (const dbPath of dbPaths) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const rows = queryZedThreadRows(handle.db, item?.sessionId);
				for (const row of rows) {
					const decoded = decodeZedThreadRow(row);
					if (!decoded) continue;

					const { model, pricingModel } = resolveZedModel(decoded.doc);
					const timestamp = decoded.updatedAt ?? decoded.startedAt;
					const userCount = countZedUserMessages(decoded.doc);
					if (!decoded.isSubagent && userCount > 0) {
						messages.set(row.id, userCount);
					}

					const reqUsage = decoded.doc.request_token_usage;
					const reqEntries: Array<[string, unknown]> = Array.isArray(reqUsage)
						? reqUsage.map((v, i) => [String(i + 1), v])
						: typeof reqUsage === "object" && reqUsage !== null
							? Object.entries(reqUsage as Record<string, unknown>)
							: [];

					let emittedPerRequest = false;
					let reqIdx = 0;
					for (const [reqKey, val] of reqEntries) {
						const tokens = extractZedTokenEntry(val);
						if (!hasAnyTokens(tokens)) continue;
						reqIdx += 1;
						const rec = usageRecord(
							{
								harness: "zed",
								sessionId: row.id,
								messageId: `${row.id}:req:${reqKey}`,
								turnId: String(reqIdx),
								cwd: decoded.cwd,
								model,
								pricingModel,
								timestamp,
							},
							{
								input: tokens.input,
								output: tokens.output,
								cacheRead: tokens.cacheRead,
								cacheWrite: tokens.cacheWrite,
							},
						);
						if (hasTokenUsage(rec)) {
							records.push(applyZedSubagentMeta(rec, decoded));
							emittedPerRequest = true;
						}
					}

					if (!emittedPerRequest && decoded.doc.cumulative_token_usage) {
						const tokens = extractZedTokenEntry(
							decoded.doc.cumulative_token_usage,
						);
						if (hasAnyTokens(tokens)) {
							const rec = usageRecord(
								{
									harness: "zed",
									sessionId: row.id,
									messageId: `${row.id}:cumulative`,
									turnId: "1",
									cwd: decoded.cwd,
									model,
									pricingModel,
									timestamp,
								},
								{
									input: tokens.input,
									output: tokens.output,
									cacheRead: tokens.cacheRead,
									cacheWrite: tokens.cacheWrite,
								},
							);
							if (hasTokenUsage(rec)) {
								records.push(applyZedSubagentMeta(rec, decoded));
							}
						}
					}
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			result.warnings.push(`Zed: failed to read ${dbPath} (${String(error)})`);
		}
	}

	result.records = uniqueBy(
		records,
		(r) => `${r.sessionId}:${r.messageId}`,
	).filter(hasTokenUsage);
	result.messages = messages;
	return result;
}
