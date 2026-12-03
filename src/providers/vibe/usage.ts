import { existsSync, readFileSync } from "node:fs";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import type { SourceResult, UsageRecord } from "../../types";
import {
	blankSourceResult,
	hasTokenUsage,
	modelName,
	numberOrZero,
	objectOrEmpty,
	parseJsonl,
	textOrNull,
	timestampMs,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	discoverVibeSessionEntries,
	findVibeSessionEntry,
	isVibeAvailable,
	type VibeDiscoveredSession,
} from "./discovery";
import {
	listSortedJournalFiles,
	replayVibeUnifiedHistory,
} from "./transcripts";

interface TokenEnvelope {
	input: number;
	output: number;
	cached: number;
	cacheWrite: number;
	reasoning: number;
	timestamp: number | null;
	model: string | null;
}

function readEnvelopeSnapshot(
	projectionStatePath: string | null,
): TokenEnvelope | null {
	if (!projectionStatePath || !existsSync(projectionStatePath)) return null;
	try {
		const root = objectOrEmpty(
			JSON.parse(readFileSync(projectionStatePath, "utf8")),
		);
		const snapshot = objectOrEmpty(root.snapshot);
		const session = objectOrEmpty(snapshot.session);
		const tu = objectOrEmpty(session.tokenUsage ?? session.token_usage);
		if (Object.keys(tu).length === 0) return null;
		return {
			input: numberOrZero(tu.inputTokens ?? tu.input_tokens),
			output: numberOrZero(tu.outputTokens ?? tu.output_tokens),
			cached: numberOrZero(tu.cachedInputTokens ?? tu.cached_input_tokens),
			cacheWrite: numberOrZero(tu.cacheWriteTokens ?? tu.cache_write_tokens),
			reasoning: numberOrZero(tu.reasoningTokens ?? tu.reasoning_tokens),
			timestamp: timestampMs(root.updatedAt ?? root.updated_at),
			model: textOrNull(session.model),
		};
	} catch {
		return null;
	}
}

function attachVibeSubagentFields(
	rec: UsageRecord,
	entry: VibeDiscoveredSession,
): UsageRecord {
	if (!entry.isSubagent) return rec;
	rec.isSubagent = true;
	if (entry.parentSessionId) rec.parentSessionId = entry.parentSessionId;
	if (entry.subagentRole) rec.subagentRole = entry.subagentRole;
	if (entry.subagentType) rec.subagentType = entry.subagentType;
	return rec;
}

function parseUnifiedSessionUsage(entry: VibeDiscoveredSession): {
	records: UsageRecord[];
	userMessages: number;
} {
	const records: UsageRecord[] = [];
	let envelope = readEnvelopeSnapshot(entry.projectionStatePath);
	const seenJournalEvents = new Set<string>();

	let journalRawInput = 0;
	let journalRawOutput = 0;
	let journalCached = 0;
	let journalCacheWrite = 0;
	let lastTs: number | null = timestampMs(entry.startedAt);
	let dominantModel = entry.model ?? "mistral-vibe";

	const journalFiles = listSortedJournalFiles(entry.sessionDir);
	for (const jf of journalFiles) {
		let raw = "";
		try {
			raw = readFileSync(jf, "utf8");
		} catch {
			continue;
		}
		for (const line of parseJsonl(raw)) {
			const evt = objectOrEmpty(line);
			const evtType = textOrNull(evt.type ?? evt.event_type ?? evt.kind);
			const seqKey =
				evt.seq != null
					? `seq:${String(evt.seq)}:${evtType ?? ""}`
					: evt.id != null
						? `id:${String(evt.id)}:${evtType ?? ""}`
						: null;
			if (seqKey) {
				if (seenJournalEvents.has(seqKey)) continue;
				seenJournalEvents.add(seqKey);
			}

			const payload = objectOrEmpty(evt.payload ?? evt.data ?? evt);
			const evtTs = timestampMs(evt.timestamp ?? payload.timestamp) ?? lastTs;
			if (evtTs != null) lastTs = evtTs;

			if (evtType === "projection_delta") {
				const deltaKind = textOrNull(payload.kind);
				if (deltaKind === "set_envelope" || deltaKind === "set_token_usage") {
					const state = objectOrEmpty(payload.state);
					const session = objectOrEmpty(state.session);
					const tu = objectOrEmpty(
						session.tokenUsage ??
							session.token_usage ??
							payload.tokenUsage ??
							payload.token_usage,
					);
					if (Object.keys(tu).length > 0) {
						envelope = {
							input: numberOrZero(tu.inputTokens ?? tu.input_tokens),
							output: numberOrZero(tu.outputTokens ?? tu.output_tokens),
							cached: numberOrZero(
								tu.cachedInputTokens ?? tu.cached_input_tokens,
							),
							cacheWrite: numberOrZero(
								tu.cacheWriteTokens ?? tu.cache_write_tokens,
							),
							reasoning: numberOrZero(
								tu.reasoningTokens ?? tu.reasoning_tokens,
							),
							timestamp: evtTs ?? envelope?.timestamp ?? null,
							model: textOrNull(session.model) ?? envelope?.model ?? null,
						};
					}
				}
				continue;
			}

			if (evtType === "action_result") {
				const resultOuter = objectOrEmpty(payload.result);
				if (textOrNull(resultOuter.type) !== "completion_succeeded") continue;
				const inner = objectOrEmpty(resultOuter.result);
				const usage = objectOrEmpty(inner.usage ?? resultOuter.usage);
				if (Object.keys(usage).length === 0) continue;

				const rawInput = numberOrZero(
					usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens,
				);
				const rawOutput = numberOrZero(
					usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens,
				);
				const cached = numberOrZero(
					usage.cached_input_tokens ??
						usage.cachedInputTokens ??
						usage.cache_read_input_tokens ??
						usage.cached_tokens,
				);
				const cacheWrite = numberOrZero(
					usage.cache_write_tokens ??
						usage.cacheWriteTokens ??
						usage.cache_creation_input_tokens,
				);
				const reasoning = numberOrZero(
					usage.reasoning_tokens ?? usage.reasoningTokens,
				);

				const model = modelName(
					inner.model ?? resultOuter.model ?? entry.model ?? "mistral-vibe",
				);
				dominantModel = model;
				const ts =
					timestampMs(
						inner.timestamp ?? resultOuter.timestamp ?? evt.timestamp,
					) ??
					lastTs ??
					Math.round(entry.mtimeMs);

				journalRawInput += rawInput;
				journalRawOutput += rawOutput;
				journalCached += cached;
				journalCacheWrite += cacheWrite;

				const uncachedInput = Math.max(0, rawInput - cached - cacheWrite);
				const totalOutput =
					rawOutput >= reasoning ? rawOutput : rawOutput + reasoning;

				const rec = usageRecord(
					{
						harness: "vibe",
						model,
						sessionId: entry.sessionId,
						messageId:
							textOrNull(evt.id) ?? `vibe-${entry.sessionId}-${records.length}`,
						timestamp: ts,
						cwd: entry.cwd,
						...(entry.isSubagent ? { isSubagent: true } : {}),
					},
					{
						input: uncachedInput,
						output: totalOutput,
						cacheRead: cached,
						cacheWrite,
						reasoning,
					},
				);
				if (hasTokenUsage(rec)) {
					records.push(attachVibeSubagentFields(rec, entry));
				}
			}
		}
	}

	// Reconcile against envelope to recover rotated generations without double-counting
	if (envelope) {
		const resRawInput = Math.max(0, envelope.input - journalRawInput);
		const resRawOutput = Math.max(0, envelope.output - journalRawOutput);
		const resCached = Math.max(0, envelope.cached - journalCached);
		const resCacheWrite = Math.max(0, envelope.cacheWrite - journalCacheWrite);
		const resReasoning =
			journalRawInput === 0 && journalRawOutput === 0 ? envelope.reasoning : 0;

		const resUncachedInput = Math.max(
			0,
			resRawInput - resCached - resCacheWrite,
		);
		const resTotalOutput =
			resRawOutput >= resReasoning ? resRawOutput : resRawOutput + resReasoning;

		const rec = usageRecord(
			{
				harness: "vibe",
				model: modelName(envelope.model ?? dominantModel),
				sessionId: entry.sessionId,
				messageId: `vibe-${entry.sessionId}-envelope`,
				timestamp:
					envelope.timestamp ??
					lastTs ??
					Math.round(entry.mtimeMs) ??
					Date.now(),
				cwd: entry.cwd,
				...(entry.isSubagent ? { isSubagent: true } : {}),
			},
			{
				input: resUncachedInput,
				output: resTotalOutput,
				cacheRead: resCached,
				cacheWrite: resCacheWrite,
				reasoning: resReasoning,
			},
		);
		if (hasTokenUsage(rec)) {
			records.push(attachVibeSubagentFields(rec, entry));
		}
	}

	let userMessages = 0;
	if (!entry.isSubagent) {
		const history = replayVibeUnifiedHistory(entry.sessionDir);
		for (const item of history) {
			if (item.role === "user" && item.text && item.text.trim().length > 0) {
				userMessages += 1;
			}
		}
	}

	return { records, userMessages };
}

function parseLegacySessionUsage(entry: VibeDiscoveredSession): {
	records: UsageRecord[];
	userMessages: number;
} {
	const records: UsageRecord[] = [];
	let meta: Record<string, unknown> = {};
	let messages: unknown[] = [];

	if (entry.kind === "vibe2") {
		if (entry.metaPath && existsSync(entry.metaPath)) {
			try {
				meta = objectOrEmpty(JSON.parse(readFileSync(entry.metaPath, "utf8")));
			} catch {
				meta = {};
			}
		}
		if (entry.messagesPath && existsSync(entry.messagesPath)) {
			try {
				messages = parseJsonl(readFileSync(entry.messagesPath, "utf8"));
			} catch {
				messages = [];
			}
		}
	} else if (entry.kind === "vibe1" && existsSync(entry.filePath)) {
		try {
			const root = objectOrEmpty(
				JSON.parse(readFileSync(entry.filePath, "utf8")),
			);
			meta = objectOrEmpty(root.metadata);
			messages = Array.isArray(root.messages) ? root.messages : [];
		} catch {
			meta = {};
			messages = [];
		}
	}

	const stats = objectOrEmpty(meta.stats);
	const promptTokens = numberOrZero(
		stats.session_prompt_tokens ?? stats.prompt_tokens ?? stats.input_tokens,
	);
	const completionTokens = numberOrZero(
		stats.session_completion_tokens ??
			stats.completion_tokens ??
			stats.output_tokens,
	);
	const cachedTokens = numberOrZero(
		stats.session_cached_tokens ??
			stats.cached_tokens ??
			stats.cached_input_tokens,
	);
	const reasoningStats = numberOrZero(
		stats.session_reasoning_tokens ?? stats.reasoning_tokens,
	);

	const fallbackTs =
		timestampMs(meta.end_time ?? meta.start_time ?? entry.startedAt) ??
		Math.round(entry.mtimeMs);
	const fallbackModel = modelName(entry.model ?? "mistral-vibe");

	if (promptTokens > 0 || completionTokens > 0 || cachedTokens > 0) {
		const uncachedInput = Math.max(0, promptTokens - cachedTokens);
		const totalOutput =
			completionTokens >= reasoningStats
				? completionTokens
				: completionTokens + reasoningStats;
		const rec = usageRecord(
			{
				harness: "vibe",
				model: fallbackModel,
				sessionId: entry.sessionId,
				messageId: `vibe-${entry.sessionId}-stats`,
				timestamp: fallbackTs,
				cwd: entry.cwd,
				...(entry.isSubagent ? { isSubagent: true } : {}),
			},
			{
				input: uncachedInput,
				output: totalOutput,
				cacheRead: cachedTokens,
				reasoning: reasoningStats,
			},
		);
		if (hasTokenUsage(rec)) {
			records.push(attachVibeSubagentFields(rec, entry));
		}
	} else {
		// Per-message usage fallback when stats are absent
		for (const raw of messages) {
			const msg = objectOrEmpty(raw);
			const usage = objectOrEmpty(msg.usage);
			if (Object.keys(usage).length === 0) continue;
			const rawIn = numberOrZero(usage.input_tokens ?? usage.prompt_tokens);
			const rawOut = numberOrZero(
				usage.output_tokens ?? usage.completion_tokens,
			);
			const cached = numberOrZero(
				usage.cached_input_tokens ??
					usage.cache_read_input_tokens ??
					usage.cached_tokens,
			);
			const cacheWrite = numberOrZero(
				usage.cache_write_tokens ?? usage.cache_creation_input_tokens,
			);
			const reasoning = numberOrZero(usage.reasoning_tokens);
			const uncached = Math.max(0, rawIn - cached - cacheWrite);
			const totalOutput = rawOut >= reasoning ? rawOut : rawOut + reasoning;
			const ts = timestampMs(msg.timestamp ?? msg.created_at) ?? fallbackTs;
			const rec = usageRecord(
				{
					harness: "vibe",
					model: modelName(msg.model ?? fallbackModel),
					sessionId: entry.sessionId,
					messageId: `vibe-${entry.sessionId}-${records.length}`,
					timestamp: ts,
					cwd: entry.cwd,
					...(entry.isSubagent ? { isSubagent: true } : {}),
				},
				{
					input: uncached,
					output: totalOutput,
					cacheRead: cached,
					cacheWrite,
					reasoning,
				},
			);
			if (hasTokenUsage(rec)) {
				records.push(rec);
			}
		}
	}

	let userMessages = 0;
	if (!entry.isSubagent) {
		for (const raw of messages) {
			const msg = objectOrEmpty(raw);
			if (textOrNull(msg.role) !== "user") continue;
			const content = typeof msg.content === "string" ? msg.content.trim() : "";
			if (content.length > 0 || Array.isArray(msg.content)) {
				userMessages += 1;
			}
		}
	}

	return { records, userMessages };
}

export function readVibeUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const available = isVibeAvailable(paths);
	const result = blankSourceResult("vibe", available);
	const entries = item
		? (() => {
				const found =
					findVibeSessionEntry(paths, item.sessionId) ??
					findVibeSessionEntry(paths, item.filePath);
				return found ? [found] : [];
			})()
		: discoverVibeSessionEntries(paths);

	for (const entry of entries) {
		try {
			const parsed =
				entry.kind === "unified"
					? parseUnifiedSessionUsage(entry)
					: parseLegacySessionUsage(entry);
			for (const rec of parsed.records) {
				result.records.push(rec);
			}
			if (!entry.isSubagent && parsed.userMessages > 0) {
				result.messages.set(
					entry.sessionId,
					(result.messages.get(entry.sessionId) ?? 0) + parsed.userMessages,
				);
			}
		} catch (err) {
			result.warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return result;
}
