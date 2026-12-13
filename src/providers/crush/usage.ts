import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase } from "../../platform/sqlite";
import type { SqliteDatabase as Database } from "../../platform/sqlite-driver";
import type { SourceResult, UsageRecord } from "../../types";
import {
	blankSourceResult,
	finiteCostOrNull,
	hasTokenUsage,
	modelName,
	numberOrZero,
	textOrNull,
	timestampMs,
	uniqueBy,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	crushTableColumns,
	getCrushLocations,
	queryCrushSessions,
} from "./discovery";

interface CrushModelHit {
	model: string | null;
	provider: string | null;
	lastTs: number | null;
}

function readLatestAssistantInfo(
	db: Database,
	sessionId: string,
): CrushModelHit {
	const cols = crushTableColumns(db, "messages");
	const hasProvider = cols.has("provider");
	const hasModel = cols.has("model");
	const selectCols = [
		hasModel ? "model" : "NULL AS model",
		hasProvider ? "provider" : "NULL AS provider",
		"created_at",
	].join(", ");

	try {
		const rows = db
			.query<
				{
					model: string | null;
					provider: string | null;
					created_at: number | null;
				},
				[string]
			>(
				`SELECT ${selectCols} FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at DESC, rowid DESC`,
			)
			.all(sessionId);
		let model: string | null = null;
		let provider: string | null = null;
		let lastTs: number | null = null;
		for (const row of rows) {
			if (lastTs === null) lastTs = timestampMs(row.created_at);
			if (!model && row.model?.trim()) {
				model = row.model.trim();
				provider = row.provider?.trim() || null;
			}
			if (model && lastTs !== null) break;
		}
		return { model, provider, lastTs };
	} catch {
		return { model: null, provider: null, lastTs: null };
	}
}

function countUserMessages(db: Database, sessionId: string): number {
	try {
		const cols = crushTableColumns(db, "messages");
		const summaryFilter = cols.has("is_summary_message")
			? " AND COALESCE(is_summary_message, 0) = 0"
			: "";
		const row = db
			.query<{ cnt: number }, [string]>(
				`SELECT count(*) AS cnt FROM messages WHERE session_id = ? AND role = 'user'${summaryFilter}`,
			)
			.get(sessionId);
		return row?.cnt ?? 0;
	} catch {
		return 0;
	}
}

export function readCrushUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const locations = item
		? [{ dbPath: item.filePath, projectCwd: item.cwd ?? null }]
		: getCrushLocations(paths);
	const result = blankSourceResult("crush", locations.length > 0);
	if (!result.available) return result;

	const records: UsageRecord[] = [];
	const messages = new Map<string, number>();

	for (const loc of locations) {
		try {
			const handle = openSafeReadonlyDatabase(loc.dbPath);
			try {
				const rows = queryCrushSessions(handle.db, item?.sessionId);
				for (const row of rows) {
					const rawParent = textOrNull(row.parent_session_id)?.trim() || null;
					const isSubagent = rawParent !== null && rawParent !== row.id;
					// Crush rolls child subagent costs into the root session's `sessions.cost`.
					// Skip child rows in usage accounting so costs are never double-counted.
					if (isSubagent) continue;

					const userCount = countUserMessages(handle.db, row.id);
					if (userCount > 0) {
						messages.set(row.id, userCount);
					}

					const promptTokens = numberOrZero(row.prompt_tokens);
					const completionTokens = numberOrZero(row.completion_tokens);
					const cost = finiteCostOrNull(row.cost);
					if (
						promptTokens === 0 &&
						completionTokens === 0 &&
						(cost === null || cost <= 0)
					) {
						continue;
					}

					const assistantInfo = readLatestAssistantInfo(handle.db, row.id);
					const model = modelName(assistantInfo.model, "session-total");
					const pricingModel =
						assistantInfo.provider &&
						assistantInfo.model &&
						!assistantInfo.model.includes("/")
							? `${assistantInfo.provider}/${assistantInfo.model}`
							: (assistantInfo.model ?? undefined);
					const timestamp =
						assistantInfo.lastTs ??
						timestampMs(row.updated_at) ??
						timestampMs(row.created_at);

					const rec = usageRecord(
						{
							harness: "crush",
							sessionId: row.id,
							messageId: `${row.id}:session-total`,
							turnId: "1",
							cwd: loc.projectCwd,
							model,
							pricingModel,
							timestamp,
						},
						{
							input: promptTokens,
							output: completionTokens,
							cost,
						},
					);
					if (hasTokenUsage(rec) || (rec.costUsd !== null && rec.costUsd > 0)) {
						records.push(rec);
					}
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			result.warnings.push(
				`Crush: failed to read ${loc.dbPath} (${String(error)})`,
			);
		}
	}

	result.records = uniqueBy(records, (r) => `${r.sessionId}:${r.messageId}`);
	result.messages = messages;
	return result;
}
