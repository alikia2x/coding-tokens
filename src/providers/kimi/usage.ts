import { existsSync, readFileSync, statSync } from "node:fs";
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
	getKimiRoots,
	getKimiSessionFiles,
	type KimiPathInfo,
	normalizeKimiModel,
	parseKimiPathInfo,
	readKimiConfigModel,
	readKimiCwdIndex,
} from "./discovery";

function extractKimiTokenFields(usageObj: Record<string, unknown>): {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
} | null {
	const input = numberOrZero(
		usageObj.input_other ?? usageObj.inputOther ?? usageObj.input_tokens,
	);
	const output = numberOrZero(usageObj.output ?? usageObj.output_tokens);
	const cacheRead = numberOrZero(
		usageObj.input_cache_read ?? usageObj.inputCacheRead,
	);
	const cacheWrite = numberOrZero(
		usageObj.input_cache_creation ?? usageObj.inputCacheCreation,
	);
	if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) {
		return null;
	}
	return { input, output, cacheRead, cacheWrite };
}

function kimiTimestampMs(
	row: Record<string, unknown>,
	fallbackTs: number,
): { ts: number; fromWire: boolean } {
	if (typeof row.timestamp === "number" && Number.isFinite(row.timestamp)) {
		if (row.timestamp > 0) {
			return { ts: Math.round(row.timestamp * 1000), fromWire: true };
		}
		return { ts: fallbackTs, fromWire: false };
	}
	if (typeof row.time === "number" && Number.isFinite(row.time)) {
		if (row.time > 0) return { ts: Math.round(row.time), fromWire: true };
		return { ts: fallbackTs, fromWire: false };
	}
	const parsed = timestampMs(row.timestamp ?? row.time ?? row.created_at);
	if (parsed !== null && parsed > 0) return { ts: parsed, fromWire: true };
	return { ts: fallbackTs, fromWire: false };
}

function attachSubagentFields(
	rec: UsageRecord,
	info: KimiPathInfo,
): UsageRecord {
	if (!info.isSubagent) return rec;
	rec.isSubagent = true;
	if (info.parentSessionId) rec.parentSessionId = info.parentSessionId;
	if (info.subagentRole) rec.subagentRole = info.subagentRole;
	if (info.subagentType) rec.subagentType = info.subagentType;
	return rec;
}

function parseKimiFileUsage(
	info: KimiPathInfo,
	cwdIndex: Map<string, string>,
	defaultConfigModel: string,
	records: UsageRecord[],
	messages: Map<string, number>,
): void {
	const stat = statSync(info.filePath);
	const fallbackTs = Math.round(stat.mtimeMs);
	const rows = parseJsonl(readFileSync(info.filePath, "utf8")).map(
		objectOrEmpty,
	);

	const rawParentSid = info.parentSessionId ?? info.sessionId;
	let sessionCwd: string | null =
		cwdIndex.get(`slug:${info.groupOrSlug}`) ??
		cwdIndex.get(`sid:${rawParentSid}`) ??
		cwdIndex.get(info.groupOrSlug) ??
		null;
	let currentModel = defaultConfigModel;

	// Track Kimi CLI StatusUpdate deduplication by message_id
	const statusRecords: Array<{
		rec: UsageRecord;
		fromWire: boolean;
		total: number;
	}> = [];
	const statusById = new Map<string, number>();

	// Track Kimi Code usage.record vs step.end fallback
	const turnUsageRecords: UsageRecord[] = [];
	const stepEndFallbackRecords: UsageRecord[] = [];
	const seenStepIds = new Set<string>();
	let currentTurnStep = 0;

	for (let i = 0; i < rows.length; i++) {
		const row = rows[i];
		if (!row) continue;

		if (
			info.layout === "kimi-code" &&
			row.agentId &&
			info.agentId &&
			row.agentId !== info.agentId
		) {
			continue;
		}

		const lineType = textOrNull(row.type) ?? "";
		if (lineType === "metadata") continue;

		if (lineType === "config.update") {
			if (row.cwd) sessionCwd = normalizedCwd(row.cwd) ?? sessionCwd;
			const alias = normalizeKimiModel(textOrNull(row.modelAlias));
			if (alias) currentModel = alias;
			continue;
		}

		if (lineType === "turn.prompt" || lineType === "turn.steer") {
			if (!info.isSubagent) {
				messages.set(info.sessionId, (messages.get(info.sessionId) ?? 0) + 1);
			}
			continue;
		}

		if (lineType === "llm.request") {
			const reqModel = normalizeKimiModel(textOrNull(row.model));
			if (reqModel) currentModel = reqModel;
			continue;
		}

		if (lineType === "usage.record") {
			if (textOrNull(row.usageScope) !== "turn") continue;
			const tokens = extractKimiTokenFields(objectOrEmpty(row.usage));
			if (!tokens) continue;
			const model = normalizeKimiModel(textOrNull(row.model)) ?? currentModel;
			const { ts } = kimiTimestampMs(row, fallbackTs);
			const rec = attachSubagentFields(
				usageRecord(
					{
						harness: "kimi",
						sessionId: info.sessionId,
						messageId: `${info.sessionId}:turn:${i}`,
						cwd: sessionCwd,
						model: modelName(model, model),
						timestamp: ts,
					},
					tokens,
				),
				info,
			);
			turnUsageRecords.push(rec);
			continue;
		}

		if (lineType === "context.append_loop_event") {
			const event = objectOrEmpty(row.event);
			const eventType = textOrNull(event.type);
			if (eventType === "step.begin") {
				currentTurnStep += 1;
			} else if (eventType === "step.end") {
				const msgId = textOrNull(event.messageId);
				if (msgId) {
					if (seenStepIds.has(msgId)) continue;
					seenStepIds.add(msgId);
				}
				const tokens = extractKimiTokenFields(objectOrEmpty(event.usage));
				if (!tokens) continue;
				const model =
					normalizeKimiModel(textOrNull(event.model)) ?? currentModel;
				const { ts } = kimiTimestampMs(row, fallbackTs);
				const rec = attachSubagentFields(
					usageRecord(
						{
							harness: "kimi",
							sessionId: info.sessionId,
							messageId:
								msgId ?? `${info.sessionId}:step:${currentTurnStep}:${i}`,
							cwd: sessionCwd,
							model: modelName(model, model),
							timestamp: ts,
						},
						tokens,
					),
					info,
				);
				stepEndFallbackRecords.push(rec);
			}
			continue;
		}

		// Legacy Kimi CLI wire.jsonl nested message format
		const nestedMsg = objectOrEmpty(row.message);
		const msgType = textOrNull(nestedMsg.type) ?? "";
		const payload = objectOrEmpty(nestedMsg.payload);

		if (msgType === "TurnBegin") {
			if (!info.isSubagent) {
				messages.set(info.sessionId, (messages.get(info.sessionId) ?? 0) + 1);
			}
			continue;
		}

		if (msgType === "StepBegin") {
			currentTurnStep += 1;
			continue;
		}

		if (msgType === "StatusUpdate") {
			const tokens = extractKimiTokenFields(objectOrEmpty(payload.token_usage));
			if (!tokens) continue;
			const { ts, fromWire } = kimiTimestampMs(row, fallbackTs);
			const rawId = textOrNull(payload.message_id);
			const model =
				normalizeKimiModel(textOrNull(payload.model)) ?? currentModel;
			const total =
				tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
			const rec = attachSubagentFields(
				usageRecord(
					{
						harness: "kimi",
						sessionId: info.sessionId,
						messageId: rawId ?? `${info.sessionId}:status:${i}`,
						cwd: sessionCwd,
						model: modelName(model, model),
						timestamp: ts,
					},
					tokens,
				),
				info,
			);

			if (rawId) {
				const existingIdx = statusById.get(rawId);
				if (existingIdx !== undefined) {
					const existing = statusRecords[existingIdx];
					if (existing) {
						const shouldReplace =
							total !== existing.total
								? total > existing.total
								: existing.fromWire !== fromWire
									? fromWire
									: ts >= (existing.rec.timestamp ?? 0);
						if (shouldReplace) {
							statusRecords[existingIdx] = { rec, fromWire, total };
						}
					}
					continue;
				}
				statusById.set(rawId, statusRecords.length);
			}
			statusRecords.push({ rec, fromWire, total });
			continue;
		}

		// context.jsonl fallback lines
		if (info.hasContextFallback) {
			const role = textOrNull(row.role);
			if (role === "user" && !info.isSubagent) {
				messages.set(info.sessionId, (messages.get(info.sessionId) ?? 0) + 1);
			} else if (role === "assistant" && row.usage) {
				const tokens = extractKimiTokenFields(objectOrEmpty(row.usage));
				if (!tokens) continue;
				const model = normalizeKimiModel(textOrNull(row.model)) ?? currentModel;
				const { ts } = kimiTimestampMs(row, fallbackTs);
				records.push(
					attachSubagentFields(
						usageRecord(
							{
								harness: "kimi",
								sessionId: info.sessionId,
								messageId: textOrNull(row.id) ?? `${info.sessionId}:ctx:${i}`,
								cwd: sessionCwd,
								model: modelName(model, model),
								timestamp: ts,
							},
							tokens,
						),
						info,
					),
				);
			}
		}
	}

	if (turnUsageRecords.length > 0) {
		records.push(...turnUsageRecords);
	} else if (stepEndFallbackRecords.length > 0) {
		records.push(...stepEndFallbackRecords);
	}
	for (const entry of statusRecords) {
		records.push(entry.rec);
	}

	// Fallback to sibling context.jsonl if wire.jsonl yielded zero messages and zero usage
	if (
		!info.hasContextFallback &&
		statusRecords.length === 0 &&
		turnUsageRecords.length === 0 &&
		stepEndFallbackRecords.length === 0
	) {
		const ctxPath = path.join(path.dirname(info.filePath), "context.jsonl");
		if (existsSync(ctxPath)) {
			const ctxRows = parseJsonl(readFileSync(ctxPath, "utf8")).map(
				objectOrEmpty,
			);
			for (let i = 0; i < ctxRows.length; i++) {
				const row = ctxRows[i];
				if (!row) continue;
				const role = textOrNull(row.role);
				if (
					role === "user" &&
					!info.isSubagent &&
					!messages.has(info.sessionId)
				) {
					messages.set(info.sessionId, (messages.get(info.sessionId) ?? 0) + 1);
				} else if (role === "assistant" && row.usage) {
					const tokens = extractKimiTokenFields(objectOrEmpty(row.usage));
					if (!tokens) continue;
					const model =
						normalizeKimiModel(textOrNull(row.model)) ?? currentModel;
					const { ts } = kimiTimestampMs(row, fallbackTs);
					records.push(
						attachSubagentFields(
							usageRecord(
								{
									harness: "kimi",
									sessionId: info.sessionId,
									messageId: textOrNull(row.id) ?? `${info.sessionId}:ctx:${i}`,
									cwd: sessionCwd,
									model: modelName(model, model),
									timestamp: ts,
								},
								tokens,
							),
							info,
						),
					);
				}
			}
		}
	}
}

export function readKimiUsageSync(
	paths: PlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const roots = getKimiRoots(paths);
	const files = item
		? [parseKimiPathInfo(item.filePath, roots)].filter(
				(x): x is KimiPathInfo => x !== null,
			)
		: getKimiSessionFiles(paths);
	const available = files.length > 0;
	const result = blankSourceResult("kimi", available);
	if (!available) return result;

	const cwdIndex = readKimiCwdIndex(roots);
	const modelCache = new Map<string, string>();
	const records: UsageRecord[] = [];
	const messages = new Map<string, number>();

	for (const info of files) {
		try {
			let defaultModel = modelCache.get(info.rootDir);
			if (!defaultModel) {
				defaultModel = readKimiConfigModel(info.rootDir);
				modelCache.set(info.rootDir, defaultModel);
			}
			parseKimiFileUsage(info, cwdIndex, defaultModel, records, messages);
		} catch (error) {
			result.warnings.push(
				`Kimi CLI: failed to read ${info.filePath} (${String(error)})`,
			);
		}
	}

	result.records = records.filter(hasTokenUsage);
	result.messages = messages;
	return result;
}
