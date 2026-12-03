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
	readJsonlFileSync,
	textOrNull,
	timestampMs,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	collectKiroDiscoveredSources,
	type KiroDiscoveredSource,
	kiroSourcePrimaryFile,
	parseKiroJsonSafe,
} from "./discovery";

const KIRO_CREDIT_TO_USD = 0.04;

function extractKiroCreditsCost(meta: Record<string, unknown>): number | null {
	const explicitCost = finiteCostOrNull(meta.cost ?? meta.total_cost);
	if (explicitCost !== null && explicitCost > 0) {
		return explicitCost;
	}

	let creditSum = 0;
	const entries: unknown[] = [];
	if (Array.isArray(meta.metering_usage)) {
		entries.push(...meta.metering_usage);
	}
	if (Array.isArray(meta.usage_info)) {
		entries.push(...meta.usage_info);
	} else if (meta.usage_info && typeof meta.usage_info === "object") {
		entries.push(meta.usage_info);
	}

	for (const rawEntry of entries) {
		const entry = objectOrEmpty(rawEntry);
		const unit = textOrNull(entry.unit)?.toLowerCase();
		const value = numberOrZero(entry.value ?? entry.credits);
		if ((unit === "credit" || unit === "credits") && value > 0) {
			creditSum += value;
		}
	}

	if (creditSum <= 0 && typeof meta.credits === "number" && meta.credits > 0) {
		creditSum = meta.credits;
	}

	return creditSum > 0 ? creditSum * KIRO_CREDIT_TO_USD : null;
}

function buildRecordedKiroUsageRecord(
	obj: Record<string, unknown>,
	context: {
		sessionId: string;
		messageId: string;
		defaultModel: string;
		fallbackTimestamp: number | null;
		cwd: string | null;
	},
): UsageRecord | null {
	const nestedUsage = objectOrEmpty(obj.token_usage ?? obj.usage);
	const merged =
		Object.keys(nestedUsage).length > 0 ? { ...obj, ...nestedUsage } : obj;

	const inputTokens = Math.max(
		0,
		numberOrZero(
			merged.input_token_count ??
				merged.inputTokens ??
				merged.input_tokens ??
				merged.input,
		),
	);
	const baseOutput = Math.max(
		0,
		numberOrZero(
			merged.output_token_count ??
				merged.outputTokens ??
				merged.output_tokens ??
				merged.output,
		),
	);
	const cacheReadTokens = Math.max(
		0,
		numberOrZero(
			merged.cache_read_input_token_count ??
				merged.cacheReadInputTokens ??
				merged.cache_read_tokens ??
				merged.cacheReadTokens,
		),
	);
	const cacheWriteTokens = Math.max(
		0,
		numberOrZero(
			merged.cache_write_input_token_count ??
				merged.cacheCreationInputTokens ??
				merged.cache_write_tokens ??
				merged.cacheWriteTokens,
		),
	);
	const reasoningTokens = Math.max(
		0,
		numberOrZero(
			merged.reasoning_token_count ??
				merged.reasoningTokens ??
				merged.reasoning_tokens,
		),
	);
	const outputTokens = Math.max(baseOutput, reasoningTokens);
	const cost = extractKiroCreditsCost(merged);

	const rawModel =
		textOrNull(merged.model_id) ??
		textOrNull(merged.modelId) ??
		textOrNull(merged.model) ??
		context.defaultModel;

	const ts =
		timestampMs(
			merged.end_timestamp ??
				merged.timestamp ??
				merged.start_timestamp ??
				merged.created_at,
		) ?? context.fallbackTimestamp;

	const rec = usageRecord(
		{
			harness: "kiro",
			sessionId: context.sessionId,
			messageId: context.messageId,
			cwd: context.cwd,
			model: modelName(rawModel),
			timestamp: ts,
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

	// Never fabricate synthetic token counts when Kiro records zero tokens (e.g. Auto-agent).
	if (!hasTokenUsage(rec) && (cost === null || cost <= 0)) {
		return null;
	}
	return rec;
}

function parseKiroCliFileUsage(
	src: Extract<KiroDiscoveredSource, { kind: "cli-file" }>,
	messages: Map<string, number>,
): UsageRecord[] {
	const meta = parseKiroJsonSafe(src.jsonPath);
	const sessionState = objectOrEmpty(meta.session_state);
	const rts = objectOrEmpty(sessionState.rts_model_state);
	const modelInfo = objectOrEmpty(rts.model_info);
	const defaultModel =
		textOrNull(modelInfo.model_id) ??
		textOrNull(meta.model_id) ??
		textOrNull(meta.model) ??
		"unknown";

	const convMeta = objectOrEmpty(sessionState.conversation_metadata);
	const turns = Array.isArray(convMeta.user_turn_metadatas)
		? convMeta.user_turn_metadatas
		: [];

	const records: UsageRecord[] = [];
	const cliJsonlRows = src.jsonlPath ? readJsonlFileSync(src.jsonlPath) : null;
	if (cliJsonlRows) {
		for (const rawRow of cliJsonlRows) {
			const row = objectOrEmpty(rawRow);
			const kind = textOrNull(row.kind) ?? textOrNull(row.type) ?? "";
			const data = objectOrEmpty(row.data);
			const payload = Object.keys(data).length > 0 ? data : row;
			if (
				kind === "Prompt" ||
				kind === "user" ||
				textOrNull(payload.role) === "user"
			) {
				messages.set(src.sessionId, (messages.get(src.sessionId) ?? 0) + 1);
			}
		}
	} else if (turns.length > 0) {
		messages.set(
			src.sessionId,
			(messages.get(src.sessionId) ?? 0) + turns.length,
		);
	}

	for (let idx = 0; idx < turns.length; idx++) {
		const turn = objectOrEmpty(turns[idx]);
		const rec = buildRecordedKiroUsageRecord(turn, {
			sessionId: src.sessionId,
			messageId: `${src.sessionId}:turn-${idx}`,
			defaultModel,
			fallbackTimestamp: src.startedAt,
			cwd: src.cwd,
		});
		if (rec) records.push(rec);
	}

	if (records.length === 0) {
		const topLevelRec = buildRecordedKiroUsageRecord(meta, {
			sessionId: src.sessionId,
			messageId: `${src.sessionId}:meta`,
			defaultModel,
			fallbackTimestamp: src.startedAt,
			cwd: src.cwd,
		});
		if (topLevelRec) records.push(topLevelRec);
	}

	if (records.length === 0 && cliJsonlRows) {
		for (let idx = 0; idx < cliJsonlRows.length; idx++) {
			const row = objectOrEmpty(cliJsonlRows[idx]);
			const data = objectOrEmpty(row.data);
			const usageSource =
				Object.keys(data).length > 0 ? { ...row, ...data } : row;
			const rec = buildRecordedKiroUsageRecord(usageSource, {
				sessionId: src.sessionId,
				messageId: `${src.sessionId}:line-${idx}`,
				defaultModel,
				fallbackTimestamp: src.startedAt,
				cwd: src.cwd,
			});
			if (rec) records.push(rec);
		}
	}

	return records;
}

function parseKiroIdeDirUsage(
	src: Extract<KiroDiscoveredSource, { kind: "ide-dir" }>,
	messages: Map<string, number>,
): UsageRecord[] {
	const sessionMeta = src.sessionJsonPath
		? parseKiroJsonSafe(src.sessionJsonPath)
		: {};
	const defaultModel =
		textOrNull(sessionMeta.modelId) ??
		textOrNull(sessionMeta.model_id) ??
		textOrNull(sessionMeta.model) ??
		"unknown";

	const records: UsageRecord[] = [];
	if (src.messagesPath) {
		const rows = readJsonlFileSync(src.messagesPath);
		for (let idx = 0; idx < rows.length; idx++) {
			const row = objectOrEmpty(rows[idx]);
			const role = textOrNull(row.role ?? row.type ?? row.kind);
			if (role === "user" || role === "human") {
				messages.set(src.sessionId, (messages.get(src.sessionId) ?? 0) + 1);
			}
			const rec = buildRecordedKiroUsageRecord(row, {
				sessionId: src.sessionId,
				messageId: `${src.sessionId}:m${idx}`,
				defaultModel,
				fallbackTimestamp: src.startedAt,
				cwd: src.cwd,
			});
			if (rec) records.push(rec);
		}
	}

	if (records.length === 0 && src.sessionJsonPath) {
		const topRec = buildRecordedKiroUsageRecord(sessionMeta, {
			sessionId: src.sessionId,
			messageId: `${src.sessionId}:meta`,
			defaultModel,
			fallbackTimestamp: src.startedAt,
			cwd: src.cwd,
		});
		if (topRec) records.push(topRec);
	}

	return records;
}

function parseKiroIdeWorkspaceUsage(
	src: Extract<KiroDiscoveredSource, { kind: "ide-workspace" }>,
	messages: Map<string, number>,
): UsageRecord[] {
	const data = parseKiroJsonSafe(src.filePath);
	const defaultModel =
		textOrNull(data.modelId) ??
		textOrNull(data.model_id) ??
		textOrNull(data.model) ??
		"unknown";

	const records: UsageRecord[] = [];
	const history = Array.isArray(data.history) ? data.history : [];
	for (let idx = 0; idx < history.length; idx++) {
		const entry = objectOrEmpty(history[idx]);
		const msgRole = textOrNull(objectOrEmpty(entry.message).role);
		if (msgRole === "user") {
			messages.set(src.sessionId, (messages.get(src.sessionId) ?? 0) + 1);
		}
		const rec = buildRecordedKiroUsageRecord(entry, {
			sessionId: src.sessionId,
			messageId: `${src.sessionId}:h${idx}`,
			defaultModel,
			fallbackTimestamp: src.startedAt,
			cwd: src.cwd,
		});
		if (rec) records.push(rec);
	}

	if (records.length === 0) {
		const topRec = buildRecordedKiroUsageRecord(data, {
			sessionId: src.sessionId,
			messageId: `${src.sessionId}:top`,
			defaultModel,
			fallbackTimestamp: src.startedAt,
			cwd: src.cwd,
		});
		if (topRec) records.push(topRec);
	}

	return records;
}

function parseKiroSqliteUsage(
	src: Extract<KiroDiscoveredSource, { kind: "sqlite" }>,
	messages: Map<string, number>,
): UsageRecord[] {
	let parsed: Record<string, unknown> = {};
	try {
		parsed = objectOrEmpty(JSON.parse(src.valueJson));
	} catch {
		return [];
	}

	const defaultModel =
		textOrNull(parsed.model_id) ??
		textOrNull(parsed.model) ??
		textOrNull(objectOrEmpty(parsed.model_info).model_id) ??
		"unknown";

	const records: UsageRecord[] = [];
	const history = Array.isArray(parsed.history) ? parsed.history : [];
	for (let idx = 0; idx < history.length; idx++) {
		const rawItem = history[idx];
		const entry = objectOrEmpty(rawItem);
		const userObj = Array.isArray(rawItem)
			? objectOrEmpty(rawItem[0])
			: objectOrEmpty(entry.user);
		const uContent = objectOrEmpty(userObj.content);
		if (
			Object.keys(objectOrEmpty(uContent.Prompt)).length > 0 ||
			typeof userObj.content === "string"
		) {
			messages.set(src.sessionId, (messages.get(src.sessionId) ?? 0) + 1);
		}
		const reqMeta = objectOrEmpty(
			entry.request_metadata ?? entry.user_turn_metadata ?? entry.metadata,
		);
		const candidate =
			Object.keys(reqMeta).length > 0 ? { ...entry, ...reqMeta } : entry;
		const rec = buildRecordedKiroUsageRecord(candidate, {
			sessionId: src.sessionId,
			messageId: `${src.sessionId}:sql-${idx}`,
			defaultModel,
			fallbackTimestamp: src.startedAt,
			cwd: src.cwd,
		});
		if (rec) records.push(rec);
	}

	if (records.length === 0) {
		const topRec = buildRecordedKiroUsageRecord(parsed, {
			sessionId: src.sessionId,
			messageId: `${src.sessionId}:sql-top`,
			defaultModel,
			fallbackTimestamp: src.startedAt,
			cwd: src.cwd,
		});
		if (topRec) records.push(topRec);
	}

	return records;
}

export function readKiroUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const sources = collectKiroDiscoveredSources(paths);
	const targets = item
		? sources.filter(
				(s) =>
					s.sessionId === item.sessionId ||
					kiroSourcePrimaryFile(s) === item.filePath,
			)
		: sources;

	const result = blankSourceResult("kiro", sources.length > 0);
	const messages = new Map<string, number>();

	for (const src of targets) {
		let recs: UsageRecord[];
		if (src.kind === "cli-file") {
			recs = parseKiroCliFileUsage(src, messages);
		} else if (src.kind === "ide-dir") {
			recs = parseKiroIdeDirUsage(src, messages);
		} else if (src.kind === "ide-workspace") {
			recs = parseKiroIdeWorkspaceUsage(src, messages);
		} else {
			recs = parseKiroSqliteUsage(src, messages);
		}
		result.records.push(...recs);
	}

	result.messages = messages;
	return result;
}
