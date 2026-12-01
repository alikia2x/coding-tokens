import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import type { SourceResult, UsageRecord } from "../../types";
import {
	blankSourceResult,
	hasTokenUsage,
	modelName,
	textOrNull,
	uniqueBy,
	usageRecord,
	walkFiles,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	type AntigravityStepTiming,
	existingAntigravityRoots,
	loadSummaries,
	loadT3AntigravityMeta,
	readAntigravityBlobMeta,
	readAntigravitySidecarCwd,
	readAntigravityStepTiming,
	resolveAntigravitySubagentMeta,
	type T3AntigravityMeta,
} from "./discovery";
import { decodeProto, protoSub, protoText } from "./proto";

function userTurnForStepIndex(
	userStepIndices: readonly number[],
	stepIndex: number,
): string {
	let lo = 0;
	let hi = userStepIndices.length - 1;
	let count = 0;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const idx = userStepIndices[mid];
		if (idx !== undefined && idx <= stepIndex) {
			count = mid + 1;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return String(count);
}

function normalizeAntigravityOutputTokens(
	rawOutputTokens: number,
	reasoningTokens: number,
): number {
	// Antigravity proto field 3 already equals total output (field 9 thoughts + field 10 visible).
	// Guard against any legacy record where field 3 might exclude field 9.
	return rawOutputTokens >= reasoningTokens
		? rawOutputTokens
		: rawOutputTokens + reasoningTokens;
}

function readAntigravityDbRecords(options: {
	filePath: string;
	sessionId: string;
	preferredCwd: string | null;
	t3Meta: T3AntigravityMeta;
	records: UsageRecord[];
	messages: Map<string, number>;
	warnings: string[];
}): void {
	const {
		filePath,
		sessionId,
		preferredCwd,
		t3Meta,
		records,
		messages,
		warnings,
	} = options;

	try {
		const handle = openSafeReadonlyDatabase(filePath);
		try {
			const db = handle.db;
			const tables = tablesIn(db);
			const blobMeta = readAntigravityBlobMeta(db, sessionId);
			const cwd =
				preferredCwd ?? blobMeta.cwd ?? readAntigravitySidecarCwd(filePath);
			let sessionTimestamp: number | null = blobMeta.startedAt;
			const sessionSubagent = resolveAntigravitySubagentMeta(
				sessionId,
				blobMeta,
				t3Meta,
			);
			const sessionIsSubagent = sessionSubagent.isSubagent;

			const stepTimings = new Map<number, AntigravityStepTiming>();
			const userStepIndices: number[] = [];
			let earliestStepTs: number | null = null;
			if (tables.has("steps")) {
				try {
					const stepRows = db
						.query<
							{ idx: number; step_type: number; metadata: Uint8Array | null },
							[]
						>("SELECT idx, step_type, metadata FROM steps ORDER BY idx")
						.all();
					for (const step of stepRows) {
						if (step.step_type === 14) {
							userStepIndices.push(step.idx);
						}
						if (step.metadata) {
							const timing = readAntigravityStepTiming(step.metadata);
							stepTimings.set(step.idx, timing);
							const ts = timing.createdAt;
							if (
								ts !== null &&
								(earliestStepTs === null || ts < earliestStepTs)
							) {
								earliestStepTs = ts;
							}
						}
					}
				} catch (error) {
					warnings.push(
						`Antigravity: failed reading step timestamps in ${filePath} (${String(error)})`,
					);
				}
			}
			sessionTimestamp ??= earliestStepTs;

			if (!sessionIsSubagent && userStepIndices.length > 0) {
				messages.set(sessionId, userStepIndices.length);
			}

			let hasGenMetadata = false;
			if (tables.has("gen_metadata")) {
				try {
					const genRows = db
						.query<{ idx: number; data: Uint8Array }, []>(
							"SELECT idx, data FROM gen_metadata ORDER BY idx",
						)
						.all();
					for (const row of genRows) {
						hasGenMetadata = true;
						const genFields = decodeProto(row.data);
						const f1 = protoSub(
							genFields.find((f) => f.field === 1 && f.wire === 2),
						);
						const rawModel =
							protoText(f1.find((f) => f.field === 19 && f.wire === 2)) ??
							"Unknown model";
						const f4 = protoSub(f1.find((f) => f.field === 4 && f.wire === 2));
						const inputTokens =
							f4.find((f) => f.field === 2 && f.wire === 0)?.val ?? 0;
						const rawOutputTokens =
							f4.find((f) => f.field === 3 && f.wire === 0)?.val ?? 0;
						const cacheReadTokens =
							f4.find((f) => f.field === 5 && f.wire === 0)?.val ?? 0;
						const reasoningTokens =
							f4.find((f) => f.field === 9 && f.wire === 0)?.val ?? 0;

						const metaPairs = f1.filter((f) => f.field === 20 && f.wire === 2);
						let lastStepIndex: number | undefined;
						let boundCascadeId = sessionId;
						let kvRequestId: string | null = null;
						let kvParentCascadeId: string | null = null;
						let kvRootCascadeId: string | null = null;
						let kvSubagentType: string | null = null;
						for (const pair of metaPairs) {
							const kv = protoSub(pair);
							const k = protoText(kv.find((f) => f.field === 1));
							const v = textOrNull(protoText(kv.find((f) => f.field === 2)));
							if (k === "last_step_index" && v) {
								lastStepIndex = Number(v);
							} else if (k === "cascade_id" && v) {
								boundCascadeId = v;
							} else if (k === "request_id" && v) {
								kvRequestId = v;
							} else if (k === "parent_cascade_id" && v) {
								kvParentCascadeId = v;
							} else if (k === "root_cascade_id" && v) {
								kvRootCascadeId = v;
							} else if (k === "subagent_type" && v) {
								kvSubagentType = v;
							}
						}
						const requestId =
							protoText(f4.find((f) => f.field === 11 && f.wire === 2)) ??
							kvRequestId ??
							`${sessionId}:${row.idx}`;

						const responseTiming =
							lastStepIndex !== undefined
								? (stepTimings.get(lastStepIndex + 1) ??
									stepTimings.get(lastStepIndex))
								: undefined;
						const timestamp =
							responseTiming?.completedAt ??
							responseTiming?.startedAt ??
							responseTiming?.createdAt ??
							sessionTimestamp ??
							null;
						const turnId =
							lastStepIndex !== undefined && userStepIndices.length > 0
								? userTurnForStepIndex(userStepIndices, lastStepIndex)
								: "0";
						const isSubagent =
							sessionIsSubagent || Boolean(kvParentCascadeId || kvSubagentType);
						const parentSessionId = isSubagent
							? ((kvParentCascadeId && kvParentCascadeId !== boundCascadeId
									? kvParentCascadeId
									: null) ??
								(kvRootCascadeId && kvRootCascadeId !== boundCascadeId
									? kvRootCascadeId
									: null) ??
								sessionSubagent.parentSessionId)
							: null;
						const subagentRole = isSubagent
							? sessionSubagent.subagentRole
							: null;
						const subagentType = isSubagent
							? (kvSubagentType ?? sessionSubagent.subagentType)
							: null;

						records.push(
							usageRecord(
								{
									harness: "antigravity",
									sessionId: boundCascadeId,
									messageId: requestId,
									turnId,
									cwd,
									model: modelName(rawModel),
									timestamp,
									...(isSubagent ? { isSubagent: true } : {}),
									...(parentSessionId ? { parentSessionId } : {}),
									...(subagentRole ? { subagentRole } : {}),
									...(subagentType ? { subagentType } : {}),
								},
								{
									input: inputTokens,
									output: normalizeAntigravityOutputTokens(
										rawOutputTokens,
										reasoningTokens,
									),
									cacheRead: cacheReadTokens,
									reasoning: reasoningTokens,
								},
							),
						);
					}
				} catch (error) {
					warnings.push(
						`Antigravity: failed reading gen_metadata in ${filePath} (${String(error)})`,
					);
				}
			}

			if (!hasGenMetadata && tables.has("steps")) {
				try {
					const assistantSteps = db
						.query<
							{
								idx: number;
								metadata: Uint8Array | null;
								step_payload: Uint8Array;
							},
							[]
						>(
							"SELECT idx, metadata, step_payload FROM steps WHERE step_type = 15 ORDER BY idx",
						)
						.all();
					for (const step of assistantSteps) {
						const payloadFields = decodeProto(step.step_payload);
						const f5 = protoSub(
							payloadFields.find((f) => f.field === 5 && f.wire === 2),
						);
						const f9 = protoSub(f5.find((f) => f.field === 9 && f.wire === 2));
						if (f9.length === 0) continue;
						const inputTokens =
							f9.find((f) => f.field === 2 && f.wire === 0)?.val ?? 0;
						const rawOutputTokens =
							f9.find((f) => f.field === 3 && f.wire === 0)?.val ?? 0;
						const cacheReadTokens =
							f9.find((f) => f.field === 5 && f.wire === 0)?.val ?? 0;
						const reasoningTokens =
							f9.find((f) => f.field === 9 && f.wire === 0)?.val ?? 0;
						const requestId =
							protoText(f9.find((f) => f.field === 11 && f.wire === 2)) ??
							`${sessionId}:step-${step.idx}`;

						const stepTiming = stepTimings.get(step.idx);
						const stepTs =
							stepTiming?.completedAt ??
							stepTiming?.startedAt ??
							stepTiming?.createdAt ??
							sessionTimestamp;
						const turnId =
							userStepIndices.length > 0
								? userTurnForStepIndex(userStepIndices, step.idx)
								: "0";
						records.push(
							usageRecord(
								{
									harness: "antigravity",
									sessionId,
									messageId: requestId,
									turnId,
									cwd,
									model: "Unknown model",
									timestamp: stepTs,
									...(sessionIsSubagent ? { isSubagent: true } : {}),
									...(sessionSubagent.parentSessionId
										? { parentSessionId: sessionSubagent.parentSessionId }
										: {}),
									...(sessionSubagent.subagentRole
										? { subagentRole: sessionSubagent.subagentRole }
										: {}),
									...(sessionSubagent.subagentType
										? { subagentType: sessionSubagent.subagentType }
										: {}),
								},
								{
									input: inputTokens,
									output: normalizeAntigravityOutputTokens(
										rawOutputTokens,
										reasoningTokens,
									),
									cacheRead: cacheReadTokens,
									reasoning: reasoningTokens,
								},
							),
						);
					}
				} catch (error) {
					warnings.push(
						`Antigravity: failed reading steps fallback in ${filePath} (${String(error)})`,
					);
				}
			}
		} finally {
			handle.close();
		}
	} catch (error) {
		warnings.push(`Antigravity: failed reading ${filePath} (${String(error)})`);
	}
}

export function readAntigravityUsageSync(
	paths: PlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const existingRoots = existingAntigravityRoots(paths);
	const available = existingRoots.length > 0;
	const result = blankSourceResult("antigravity", available);
	if (!result.available) return result;

	const t3Meta = loadT3AntigravityMeta(paths);
	const records: UsageRecord[] = [];
	const messages = new Map<string, number>();
	const seenFiles = new Set<string>();

	if (item) {
		seenFiles.add(item.sessionId);
		readAntigravityDbRecords({
			filePath: item.filePath,
			sessionId: item.sessionId,
			preferredCwd: item.cwd ?? null,
			t3Meta,
			records,
			messages,
			warnings: result.warnings,
		});
	} else {
		for (const root of existingRoots) {
			const summaries = loadSummaries(root);
			const convFiles = walkFiles(
				path.join(root, "conversations"),
				(_filePath, name) => name.endsWith(".db"),
			);

			for (const filePath of convFiles) {
				const sessionId = path.basename(filePath, ".db");
				if (seenFiles.has(sessionId)) continue;
				seenFiles.add(sessionId);
				readAntigravityDbRecords({
					filePath,
					sessionId,
					preferredCwd: summaries.get(sessionId)?.cwd ?? null,
					t3Meta,
					records,
					messages,
					warnings: result.warnings,
				});
			}
		}
	}

	result.records = uniqueBy(
		records,
		(record) => `${record.sessionId}:${record.messageId}`,
	).filter(hasTokenUsage);
	result.messages = messages;
	return result;
}
