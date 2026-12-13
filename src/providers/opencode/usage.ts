import type { PlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import type { SqliteDatabase as Database } from "../../platform/sqlite-driver";
import type { SourceResult, UsageRecord } from "../../types";
import {
	blankSourceResult,
	hasTokenUsage,
	modelName,
	normalizedCwd,
	numberOrZero,
	objectOrEmpty,
	textOrNull,
	timestampMs,
	uniqueBy,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	getOpenCodeDbPaths,
	type OpenCodeSubagentMeta,
	parseOpenCodeSubagentMeta,
	tableColumns,
} from "./discovery";

interface SqliteRow {
	id: string;
	data: string;
	session_id: string;
	time_created: number;
	directory?: string | null;
	model?: string | null;
	title?: string | null;
	parent_id?: string | null;
	fork_session_id?: string | null;
	agent?: string | null;
}

function optionalSessionSelect(cols: Set<string>, alias = "s"): string {
	return [
		cols.has("directory") ? `${alias}.directory` : "NULL AS directory",
		cols.has("model") ? `${alias}.model` : "NULL AS model",
		cols.has("title") ? `${alias}.title` : "NULL AS title",
		cols.has("parent_id") ? `${alias}.parent_id` : "NULL AS parent_id",
		cols.has("fork_session_id")
			? `${alias}.fork_session_id`
			: "NULL AS fork_session_id",
		cols.has("agent") ? `${alias}.agent` : "NULL AS agent",
	].join(", ");
}

function applySubagentFields(
	record: UsageRecord,
	meta: OpenCodeSubagentMeta,
): void {
	if (!meta.isSubagent) return;
	record.isSubagent = true;
	if (meta.parentSessionId) record.parentSessionId = meta.parentSessionId;
	if (meta.subagentRole) record.subagentRole = meta.subagentRole;
	if (meta.subagentType) record.subagentType = meta.subagentType;
}

function timestampFromData(
	value: Record<string, unknown>,
	fallback: number,
): number {
	const time = objectOrEmpty(value.time);
	return timestampMs(time.completed) ?? timestampMs(time.created) ?? fallback;
}

function parseModelObject(value: unknown): Record<string, unknown> | null {
	if (typeof value === "object" && value !== null) {
		return value as Record<string, unknown>;
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
			try {
				const parsed: unknown = JSON.parse(trimmed);
				if (typeof parsed === "object" && parsed !== null) {
					return parsed as Record<string, unknown>;
				}
			} catch {}
		}
	}
	return null;
}

function pricingModelOf(
	data: Record<string, unknown>,
	fallbackModel?: string | null,
): string | null {
	const modelObj =
		parseModelObject(data.model) ?? parseModelObject(fallbackModel);
	if (modelObj) {
		const provider =
			textOrNull(modelObj.providerID) ??
			textOrNull(modelObj.provider) ??
			textOrNull(data.providerID) ??
			textOrNull(data.provider);
		const id =
			textOrNull(modelObj.id) ??
			textOrNull(modelObj.modelID) ??
			textOrNull(modelObj.model) ??
			textOrNull(data.modelID);
		if (id) return provider ? `${provider}/${id}` : id;
	}
	const provider =
		textOrNull(data.providerID) ?? textOrNull(data.provider) ?? null;
	const id =
		textOrNull(data.modelID) ??
		textOrNull(data.model) ??
		textOrNull(fallbackModel);
	if (!id) return null;
	return provider ? `${provider}/${id}` : id;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
	try {
		return objectOrEmpty(JSON.parse(raw));
	} catch {
		return null;
	}
}

function addV2Rows(
	db: Database,
	sessionIds: Set<string>,
	records: UsageRecord[],
	messages: Map<string, number>,
	targetSessionId?: string,
): void {
	const v2Cols = tableColumns(db, "session_v2");
	const baseQuery =
		`SELECT sm.id, sm.data, sm.session_id, sm.time_created, ${optionalSessionSelect(v2Cols)} ` +
		"FROM session_message AS sm " +
		"JOIN session_v2 AS s ON s.id = sm.session_id " +
		"WHERE sm.type = 'assistant'";
	const rows = targetSessionId
		? db
				.query<SqliteRow, [string]>(`${baseQuery} AND sm.session_id = ?`)
				.all(targetSessionId)
		: db.query<SqliteRow, []>(baseQuery).all();
	for (const row of rows) {
		const data = parseJsonObject(row.data);
		if (!data) continue;
		const tokens = objectOrEmpty(data.tokens);
		const cache = objectOrEmpty(tokens.cache);
		if (Object.keys(tokens).length === 0) continue;
		sessionIds.add(row.session_id);
		const meta = parseOpenCodeSubagentMeta(
			{
				id: row.session_id,
				parent_id: row.parent_id,
				fork_session_id: row.fork_session_id,
				agent: row.agent,
				title: row.title,
			},
			data.agent,
		);
		const record = usageRecord(
			{
				harness: "opencode",
				sessionId: row.session_id,
				messageId: row.id,
				cwd: normalizedCwd(row.directory),
				model: modelName(data.model, modelName(row.model)),
				pricingModel: pricingModelOf(data, row.model),
				timestamp: timestampFromData(data, row.time_created),
			},
			{
				input: tokens.input,
				output: numberOrZero(tokens.output) + numberOrZero(tokens.reasoning),
				cacheRead: cache.read,
				cacheWrite: cache.write,
				reasoning: tokens.reasoning,
				cost: data.cost,
			},
		);
		applySubagentFields(record, meta);
		records.push(record);
	}

	const parentFilter = v2Cols.has("parent_id")
		? " AND (s.parent_id IS NULL OR trim(s.parent_id) = '')"
		: "";
	const userBaseQuery =
		"SELECT sm.session_id, count(*) AS count " +
		"FROM session_message AS sm " +
		"JOIN session_v2 AS s ON s.id = sm.session_id " +
		`WHERE sm.type = 'user'${parentFilter}`;
	const userRows = targetSessionId
		? db
				.query<{ session_id: string; count: number }, [string]>(
					`${userBaseQuery} AND sm.session_id = ? GROUP BY sm.session_id`,
				)
				.all(targetSessionId)
		: db
				.query<{ session_id: string; count: number }, []>(
					`${userBaseQuery} GROUP BY sm.session_id`,
				)
				.all();
	for (const row of userRows) {
		messages.set(row.session_id, row.count);
	}
}

function addLegacyRows(
	db: Database,
	sessionIds: Set<string>,
	records: UsageRecord[],
	messages: Map<string, number>,
	targetSessionId?: string,
): void {
	const legacyCols = tableColumns(db, "session");
	const baseQuery =
		`SELECT m.id, m.data, m.session_id, m.time_created, ${optionalSessionSelect(legacyCols)} ` +
		"FROM message AS m " +
		"JOIN session AS s ON s.id = m.session_id";
	const rows = targetSessionId
		? db
				.query<SqliteRow, [string]>(`${baseQuery} WHERE m.session_id = ?`)
				.all(targetSessionId)
		: db.query<SqliteRow, []>(baseQuery).all();
	const fallbackAgentBySession = new Map<string, string>();
	for (const row of rows) {
		if (sessionIds.has(row.session_id)) continue;
		const data = parseJsonObject(row.data);
		if (!data) continue;
		const dataAgent = textOrNull(data.agent);
		if (dataAgent && !fallbackAgentBySession.has(row.session_id)) {
			fallbackAgentBySession.set(row.session_id, dataAgent);
		}
		const meta = parseOpenCodeSubagentMeta(
			{
				id: row.session_id,
				parent_id: row.parent_id,
				fork_session_id: row.fork_session_id,
				agent: row.agent,
				title: row.title,
			},
			dataAgent ?? fallbackAgentBySession.get(row.session_id),
		);
		if (!meta.isSubagent && data.role === "user") {
			messages.set(row.session_id, (messages.get(row.session_id) ?? 0) + 1);
		}
		if (data.role !== "assistant") continue;
		const tokens = objectOrEmpty(data.tokens);
		const cache = objectOrEmpty(tokens.cache);
		if (Object.keys(tokens).length === 0) continue;
		const record = usageRecord(
			{
				harness: "opencode",
				sessionId: row.session_id,
				messageId: row.id,
				cwd: normalizedCwd(row.directory),
				model: modelName(
					data.model ?? {
						providerID: data.providerID,
						id: data.modelID,
					},
				),
				pricingModel: pricingModelOf(data),
				timestamp: timestampFromData(data, row.time_created),
			},
			{
				input: tokens.input,
				output: numberOrZero(tokens.output) + numberOrZero(tokens.reasoning),
				cacheRead: cache.read,
				cacheWrite: cache.write,
				reasoning: tokens.reasoning,
				cost: data.cost,
			},
		);
		applySubagentFields(record, meta);
		records.push(record);
	}
}

export function readOpenCodeUsageSync(
	paths: PlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const dbPaths = item ? [item.filePath] : getOpenCodeDbPaths(paths);
	const available = dbPaths.length > 0;
	const result = blankSourceResult("opencode", available);
	if (!result.available) return result;

	const records: UsageRecord[] = [];
	const messages = new Map<string, number>();

	for (const dbPath of dbPaths) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const tables = tablesIn(handle.db);
				const sessionIds = new Set<string>();
				if (tables.has("session_v2") && tables.has("session_message")) {
					addV2Rows(handle.db, sessionIds, records, messages, item?.sessionId);
				}
				if (tables.has("session") && tables.has("message")) {
					addLegacyRows(
						handle.db,
						sessionIds,
						records,
						messages,
						item?.sessionId,
					);
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			result.warnings.push(
				`OpenCode: failed to read ${dbPath} (${String(error)})`,
			);
		}
	}

	result.records = uniqueBy(
		records,
		(record) => `${record.sessionId}:${record.messageId}`,
	).filter(hasTokenUsage);
	result.messages = messages;
	return result;
}
