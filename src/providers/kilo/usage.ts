import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase } from "../../platform/sqlite";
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
import {
	KILO_LEGACY_CONFIG,
	readClineFamilyUsageSync,
} from "../shared/cline-family";
import type { SessionDiscoveryItem } from "../types";
import {
	detectKiloTables,
	getKiloDbPaths,
	hasKiloLegacyData,
	isKiloSqlitePath,
	parseKiloSubagentMeta,
	tableColumns,
} from "./discovery";

function extractMessageModelAndProvider(data: Record<string, unknown>): {
	model: string;
	provider: string;
} {
	const nested = objectOrEmpty(data.model);
	const rawModel =
		textOrNull(data.modelID) ??
		textOrNull(nested.modelID) ??
		textOrNull(nested.id) ??
		(typeof data.model === "string" ? textOrNull(data.model) : null) ??
		"unknown";
	const rawProvider =
		textOrNull(data.providerID) ?? textOrNull(nested.providerID) ?? "";
	return {
		model: rawModel,
		provider: rawProvider,
	};
}

function isZeroUsageLegacyMigrationStub(
	provider: string,
	model: string,
	cost: number | null,
	input: number,
	output: number,
	reasoning: number,
	cacheRead: number,
	cacheWrite: number,
): boolean {
	return (
		provider.toLowerCase() === "legacy" &&
		model.toLowerCase() === "legacy" &&
		(cost === null || cost === 0) &&
		input === 0 &&
		output === 0 &&
		reasoning === 0 &&
		cacheRead === 0 &&
		cacheWrite === 0
	);
}

function readKiloSqliteDbUsage(
	dbPath: string,
	messages: Map<string, number>,
	targetSessionId?: string,
): UsageRecord[] {
	const records: UsageRecord[] = [];

	try {
		const handle = openSafeReadonlyDatabase(dbPath);
		try {
			const schema = detectKiloTables(handle.db);
			if (!schema) return records;

			const sessionMap = new Map<
				string,
				{
					cwd: string | null;
					createdTs: number | null;
					parentSessionId: string | null;
					isSubagent: boolean;
					subagentRole: string | null;
					subagentType: string | null;
				}
			>();

			const sessionQuery = targetSessionId
				? `SELECT * FROM ${schema.sessionTable} WHERE id = ?`
				: `SELECT * FROM ${schema.sessionTable}`;
			const sessionRows = (
				targetSessionId
					? handle.db.query(sessionQuery).all(targetSessionId)
					: handle.db.query(sessionQuery).all()
			) as Array<Record<string, unknown>>;

			for (const row of sessionRows) {
				const sid = textOrNull(row.id);
				if (!sid) continue;
				const title = textOrNull(row.title);
				const sub = parseKiloSubagentMeta(row, title);
				sessionMap.set(sid, {
					cwd: normalizedCwd(row.directory ?? row.cwd),
					createdTs: timestampMs(row.time_created),
					parentSessionId: sub.parentSessionId,
					isSubagent: sub.isSubagent,
					subagentRole: sub.subagentRole,
					subagentType: sub.subagentType,
				});
			}

			const msgCols = tableColumns(handle.db, schema.messageTable);
			const orderExpr = msgCols.has("time_created")
				? "ORDER BY time_created ASC, id ASC"
				: "ORDER BY id ASC";
			const msgQuery = targetSessionId
				? `SELECT * FROM ${schema.messageTable} WHERE session_id = ? ${orderExpr}`
				: `SELECT * FROM ${schema.messageTable} ${orderExpr}`;
			const msgRows = (
				targetSessionId
					? handle.db.query(msgQuery).all(targetSessionId)
					: handle.db.query(msgQuery).all()
			) as Array<Record<string, unknown>>;

			for (const row of msgRows) {
				const sid = textOrNull(row.session_id);
				if (!sid) continue;
				const msgId = textOrNull(row.id);
				const sessMeta = sessionMap.get(sid);

				let parsedData: Record<string, unknown> = {};
				if (typeof row.data === "string") {
					try {
						parsedData = objectOrEmpty(JSON.parse(row.data));
					} catch {
						continue;
					}
				} else {
					parsedData = objectOrEmpty(row.data);
				}

				const role = textOrNull(parsedData.role) ?? textOrNull(row.role);
				if (role === "user" && !sessMeta?.isSubagent) {
					messages.set(sid, (messages.get(sid) ?? 0) + 1);
				}
				if (role !== "assistant" && !parsedData.tokens && !parsedData.cost) {
					continue;
				}

				const timeObj = objectOrEmpty(parsedData.time);
				const ts =
					timestampMs(timeObj.completed) ??
					timestampMs(timeObj.created) ??
					timestampMs(row.time_created) ??
					sessMeta?.createdTs ??
					null;

				const { model: rawModel, provider } =
					extractMessageModelAndProvider(parsedData);
				const tokens = objectOrEmpty(parsedData.tokens);
				const cache = objectOrEmpty(tokens.cache);

				const input = Math.max(0, numberOrZero(tokens.input));
				const outputBase = Math.max(0, numberOrZero(tokens.output));
				const reasoning = Math.max(0, numberOrZero(tokens.reasoning));
				const cacheRead = Math.max(
					0,
					numberOrZero(cache.read ?? tokens.cache_read),
				);
				const cacheWrite = Math.max(
					0,
					numberOrZero(cache.write ?? tokens.cache_write),
				);
				const cost = finiteCostOrNull(parsedData.cost);

				if (
					isZeroUsageLegacyMigrationStub(
						provider,
						rawModel,
						cost,
						input,
						outputBase,
						reasoning,
						cacheRead,
						cacheWrite,
					)
				) {
					continue;
				}

				const totalOutput = outputBase + reasoning;
				const rec = usageRecord(
					{
						harness: "kilo",
						sessionId: sid,
						messageId: msgId ?? `${sid}:m${records.length}`,
						cwd: sessMeta?.cwd ?? null,
						model: modelName(rawModel),
						pricingModel:
							provider && !rawModel.includes("/")
								? `${provider}/${rawModel}`
								: modelName(rawModel),
						timestamp: ts,
						isSubagent: sessMeta?.isSubagent ?? false,
					},
					{
						input,
						output: totalOutput,
						cacheRead,
						cacheWrite,
						reasoning,
						cost,
					},
				);

				if (!hasTokenUsage(rec) && (cost === null || cost <= 0)) {
					continue;
				}

				if (sessMeta?.isSubagent) {
					if (sessMeta.parentSessionId) {
						rec.parentSessionId = sessMeta.parentSessionId;
					}
					if (sessMeta.subagentRole) rec.subagentRole = sessMeta.subagentRole;
					if (sessMeta.subagentType) rec.subagentType = sessMeta.subagentType;
				}

				records.push(rec);
			}
		} finally {
			handle.close();
		}
	} catch {
		// skip malformed sqlite
	}

	return records;
}

export function readKiloUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	if (item) {
		if (isKiloSqlitePath(item.filePath)) {
			const result = blankSourceResult("kilo", true);
			const messages = new Map<string, number>();
			result.records = readKiloSqliteDbUsage(
				item.filePath,
				messages,
				item.sessionId,
			);
			result.messages = messages;
			return result;
		}
		return readClineFamilyUsageSync(KILO_LEGACY_CONFIG, paths, item);
	}

	const dbPaths = getKiloDbPaths(paths);
	const hasLegacy = hasKiloLegacyData(paths);
	const available = dbPaths.length > 0 || hasLegacy;
	const result = blankSourceResult("kilo", available);
	if (!available) return result;

	const sqliteSessionIds = new Set<string>();
	const messages = new Map<string, number>();

	for (const dbPath of dbPaths) {
		const recs = readKiloSqliteDbUsage(dbPath, messages);
		for (const rec of recs) {
			sqliteSessionIds.add(rec.sessionId);
			result.records.push(rec);
		}
	}

	const legacyResult = readClineFamilyUsageSync(KILO_LEGACY_CONFIG, paths);
	result.warnings.push(...legacyResult.warnings);
	for (const rec of legacyResult.records) {
		if (sqliteSessionIds.has(rec.sessionId)) continue;
		result.records.push(rec);
	}
	for (const [sid, count] of legacyResult.messages.entries()) {
		if (!messages.has(sid)) {
			messages.set(sid, count);
		}
	}

	result.messages = messages;
	return result;
}
