import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import type { SqliteDatabase as Database } from "../../platform/sqlite-driver";
import type { SourceResult, UsageRecord } from "../../types";
import {
	blankSourceResult,
	finiteCostOrNull,
	hasTokenUsage,
	modelName,
	normalizedCwd,
	numberOrZero,
	textOrNull,
	timestampMs,
	uniqueBy,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	getHermesDbPaths,
	type HermesSessionRow,
	hermesTableColumns,
	parseHermesLineage,
	queryHermesSessions,
} from "./discovery";

interface HermesModelUsageRow {
	session_id: string;
	model: string;
	billing_provider: string | null;
	task: string | null;
	input_tokens: number;
	output_tokens: number;
	cache_read_tokens: number;
	cache_write_tokens: number;
	reasoning_tokens: number;
	estimated_cost_usd: number | null;
	actual_cost_usd: number | null;
	cost_status: string | null;
	cost_source: string | null;
	first_seen: number | string | null;
	last_seen: number | string | null;
}

function resolveHermesCost(fields: {
	actualCost: number | null;
	estimatedCost: number | null;
	costStatus: string | null;
	costSource: string | null;
}): number | null {
	const actual = finiteCostOrNull(fields.actualCost);
	const estimated = finiteCostOrNull(fields.estimatedCost);
	const hasSource = Boolean(
		fields.costSource && fields.costSource.trim() !== "none",
	);
	if (
		actual !== null &&
		(actual > 0 || (fields.costStatus === "actual" && hasSource))
	) {
		return actual;
	}
	if (fields.costStatus === "included" && hasSource) {
		return 0;
	}
	if (estimated !== null && estimated > 0) {
		return estimated;
	}
	return null;
}

function queryHermesModelUsage(
	db: Database,
	targetSessionId?: string,
): Map<string, HermesModelUsageRow[]> {
	const map = new Map<string, HermesModelUsageRow[]>();
	const tables = tablesIn(db);
	if (!tables.has("session_model_usage")) return map;
	const cols = hermesTableColumns(db, "session_model_usage");
	if (!cols.has("session_id") || !cols.has("model")) return map;

	const selectCols = [
		"session_id",
		"model",
		cols.has("billing_provider")
			? "billing_provider"
			: "NULL AS billing_provider",
		cols.has("task") ? "task" : "NULL AS task",
		cols.has("input_tokens")
			? "COALESCE(input_tokens, 0) AS input_tokens"
			: "0 AS input_tokens",
		cols.has("output_tokens")
			? "COALESCE(output_tokens, 0) AS output_tokens"
			: "0 AS output_tokens",
		cols.has("cache_read_tokens")
			? "COALESCE(cache_read_tokens, 0) AS cache_read_tokens"
			: "0 AS cache_read_tokens",
		cols.has("cache_write_tokens")
			? "COALESCE(cache_write_tokens, 0) AS cache_write_tokens"
			: "0 AS cache_write_tokens",
		cols.has("reasoning_tokens")
			? "COALESCE(reasoning_tokens, 0) AS reasoning_tokens"
			: "0 AS reasoning_tokens",
		cols.has("estimated_cost_usd")
			? "estimated_cost_usd"
			: "NULL AS estimated_cost_usd",
		cols.has("actual_cost_usd") ? "actual_cost_usd" : "NULL AS actual_cost_usd",
		cols.has("cost_status") ? "cost_status" : "NULL AS cost_status",
		cols.has("cost_source") ? "cost_source" : "NULL AS cost_source",
		cols.has("first_seen") ? "first_seen" : "NULL AS first_seen",
		cols.has("last_seen") ? "last_seen" : "NULL AS last_seen",
	].join(", ");

	const rows = targetSessionId
		? db
				.query<HermesModelUsageRow, [string]>(
					`SELECT ${selectCols} FROM session_model_usage WHERE session_id = ?`,
				)
				.all(targetSessionId)
		: db
				.query<HermesModelUsageRow, []>(
					`SELECT ${selectCols} FROM session_model_usage`,
				)
				.all();

	for (const row of rows) {
		const list = map.get(row.session_id) ?? [];
		list.push(row);
		map.set(row.session_id, list);
	}
	return map;
}

function countUserMessagesBySession(
	db: Database,
	targetSessionId?: string,
): Map<string, number> {
	const map = new Map<string, number>();
	const tables = tablesIn(db);
	if (!tables.has("messages")) return map;
	const cols = hermesTableColumns(db, "messages");
	if (!cols.has("session_id") || !cols.has("role")) return map;

	const activeFilter = cols.has("active") ? " AND COALESCE(active, 1) = 1" : "";
	const query = targetSessionId
		? `SELECT session_id, count(*) AS cnt FROM messages WHERE session_id = ? AND role = 'user'${activeFilter} GROUP BY session_id`
		: `SELECT session_id, count(*) AS cnt FROM messages WHERE role = 'user'${activeFilter} GROUP BY session_id`;

	const rows = targetSessionId
		? db
				.query<{ session_id: string; cnt: number }, [string]>(query)
				.all(targetSessionId)
		: db.query<{ session_id: string; cnt: number }, []>(query).all();

	for (const row of rows) {
		map.set(row.session_id, row.cnt);
	}
	return map;
}

function applyHermesLineageToRecord(
	rec: UsageRecord,
	sessionRow: HermesSessionRow,
): UsageRecord {
	const lineage = parseHermesLineage(sessionRow);
	if (lineage.isSubagent) {
		rec.isSubagent = true;
		if (lineage.parentSessionId) rec.parentSessionId = lineage.parentSessionId;
	}
	if (lineage.subagentRole) rec.subagentRole = lineage.subagentRole;
	if (lineage.subagentType) rec.subagentType = lineage.subagentType;
	return rec;
}

export function readHermesUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const dbPaths = item ? [item.filePath] : getHermesDbPaths(paths);
	const result = blankSourceResult("hermes", dbPaths.length > 0);
	if (!result.available) return result;

	const records: UsageRecord[] = [];
	const messages = new Map<string, number>();

	for (const dbPath of dbPaths) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const sessionRows = queryHermesSessions(handle.db, item?.sessionId);
				const modelUsageMap = queryHermesModelUsage(handle.db, item?.sessionId);
				const userMessageCounts = countUserMessagesBySession(
					handle.db,
					item?.sessionId,
				);

				for (const sess of sessionRows) {
					const lineage = parseHermesLineage(sess);
					if (!lineage.isSubagent) {
						const count =
							userMessageCounts.get(sess.id) ?? Math.max(sess.message_count, 0);
						if (count > 0) messages.set(sess.id, count);
					}

					const sessTs =
						timestampMs(sess.ended_at) ?? timestampMs(sess.started_at);
					const modelRows = modelUsageMap.get(sess.id);

					if (modelRows && modelRows.length > 0) {
						for (let idx = 0; idx < modelRows.length; idx++) {
							const row = modelRows[idx];
							if (!row) continue;
							const model = modelName(row.model);
							const provider = textOrNull(row.billing_provider)?.trim() || null;
							const pricingModel =
								provider && !model.includes("/")
									? `${provider}/${model}`
									: model;
							const rawOut = numberOrZero(row.output_tokens);
							const reasoning = numberOrZero(row.reasoning_tokens);
							const output = Math.max(rawOut, reasoning);
							const cost = resolveHermesCost({
								actualCost: row.actual_cost_usd,
								estimatedCost: row.estimated_cost_usd,
								costStatus: row.cost_status,
								costSource: row.cost_source,
							});
							const ts =
								timestampMs(row.last_seen) ??
								timestampMs(row.first_seen) ??
								sessTs;

							const rec = usageRecord(
								{
									harness: "hermes",
									sessionId: sess.id,
									messageId: `${sess.id}:smu:${idx}`,
									turnId: String(idx + 1),
									cwd: normalizedCwd(sess.cwd),
									model,
									pricingModel,
									timestamp: ts,
								},
								{
									input: numberOrZero(row.input_tokens),
									output,
									cacheRead: numberOrZero(row.cache_read_tokens),
									cacheWrite: numberOrZero(row.cache_write_tokens),
									reasoning: Math.min(reasoning, output),
									cost,
								},
							);
							if (
								hasTokenUsage(rec) ||
								(rec.costUsd !== null && rec.costUsd > 0)
							) {
								records.push(applyHermesLineageToRecord(rec, sess));
							}
						}
						continue;
					}

					// Fallback to sessions table totals when session_model_usage has no rows.
					const model = modelName(sess.model);
					const provider = textOrNull(sess.billing_provider)?.trim() || null;
					const pricingModel =
						provider && !model.includes("/") ? `${provider}/${model}` : model;
					const rawOut = numberOrZero(sess.output_tokens);
					const reasoning = numberOrZero(sess.reasoning_tokens);
					const output = Math.max(rawOut, reasoning);
					const cost = resolveHermesCost({
						actualCost: sess.actual_cost_usd,
						estimatedCost: sess.estimated_cost_usd,
						costStatus: sess.cost_status,
						costSource: sess.cost_source,
					});

					const rec = usageRecord(
						{
							harness: "hermes",
							sessionId: sess.id,
							messageId: `${sess.id}:session`,
							turnId: "1",
							cwd: normalizedCwd(sess.cwd),
							model,
							pricingModel,
							timestamp: sessTs,
						},
						{
							input: numberOrZero(sess.input_tokens),
							output,
							cacheRead: numberOrZero(sess.cache_read_tokens),
							cacheWrite: numberOrZero(sess.cache_write_tokens),
							reasoning: Math.min(reasoning, output),
							cost,
						},
					);
					if (hasTokenUsage(rec) || (rec.costUsd !== null && rec.costUsd > 0)) {
						records.push(applyHermesLineageToRecord(rec, sess));
					}
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			result.warnings.push(
				`Hermes: failed to read ${dbPath} (${String(error)})`,
			);
		}
	}

	result.records = uniqueBy(records, (r) => `${r.sessionId}:${r.messageId}`);
	result.messages = messages;
	return result;
}
