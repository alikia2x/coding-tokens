import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import type { SourceResult } from "../../types";
import {
	blankSourceResult,
	finiteCostOrNull,
	hasTokenUsage,
	modelName,
	numberOrZero,
	objectOrEmpty,
	textOrNull,
	timestampMs,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	discoverOpenClawEntries,
	findOpenClawEntry,
	hasCodexSessionsRoot,
	isOpenClawAvailable,
	type OpenClawSessionEntry,
	safeReadOpenClawJsonl,
} from "./discovery";

export function isOpenClawBookkeepingArtifact(
	entry: Record<string, unknown>,
	msg: Record<string, unknown>,
): boolean {
	const api = textOrNull(msg.api ?? entry.api);
	if (api === "openclaw-transcript") return true;
	const provider = textOrNull(msg.provider ?? entry.provider);
	const model = textOrNull(msg.model ?? entry.model);
	if (
		provider === "openclaw" &&
		(model === "delivery-mirror" || model === "gateway-injected")
	) {
		return true;
	}
	return false;
}

export function isCodexAppServerMirror(
	entry: Record<string, unknown>,
	msg: Record<string, unknown>,
	codexAvailable: boolean,
): boolean {
	if (!codexAvailable) return false;
	const key = textOrNull(msg.idempotencyKey ?? entry.idempotencyKey);
	return Boolean(key?.startsWith("codex-app-server:"));
}

function parseEntryFilesUsage(
	entry: OpenClawSessionEntry,
	codexAvailable: boolean,
	seenSignatures: Set<string>,
	result: SourceResult,
): void {
	let userMessages = 0;

	for (const filePath of entry.allFiles) {
		const { rows, error } = safeReadOpenClawJsonl(filePath);
		if (error !== null) {
			result.warnings.push(`${filePath}: ${error}`);
			continue;
		}

		let currentModel = entry.model;
		let fallbackTs = timestampMs(entry.startedAt) ?? Math.round(entry.mtimeMs);

		for (const row of rows) {
			const obj = objectOrEmpty(row);
			const type = textOrNull(obj.type);
			const rowTs = timestampMs(obj.timestamp);
			if (rowTs != null) fallbackTs = rowTs;

			if (type === "model_change") {
				currentModel = textOrNull(obj.modelId ?? obj.model) ?? currentModel;
				continue;
			}

			if (type !== "message" && !textOrNull(obj.role)) continue;
			const msg = objectOrEmpty(obj.message ?? obj);
			const role = textOrNull(msg.role);

			if (isOpenClawBookkeepingArtifact(obj, msg)) continue;

			if (role === "user") {
				if (!entry.isSubagent) {
					const hasText =
						typeof msg.content === "string"
							? msg.content.trim().length > 0
							: Array.isArray(msg.content) &&
								msg.content.some(
									(b) =>
										(textOrNull(objectOrEmpty(b).text)?.trim().length ?? 0) > 0,
								);
					if (hasText) userMessages += 1;
				}
				continue;
			}

			if (role !== "assistant") continue;
			if (isCodexAppServerMirror(obj, msg, codexAvailable)) continue;

			const usage = objectOrEmpty(msg.usage ?? obj.usage);
			if (Object.keys(usage).length === 0) continue;

			const rawModel = textOrNull(msg.model) ?? currentModel;
			if (rawModel) currentModel = rawModel;

			const cacheObj = objectOrEmpty(usage.cache);
			const input = Math.max(
				0,
				numberOrZero(usage.input ?? usage.input_tokens ?? usage.prompt_tokens),
			);
			const cacheRead = Math.max(
				0,
				numberOrZero(
					usage.cacheRead ??
						usage.cache_read ??
						usage.cache_read_input_tokens ??
						cacheObj.read,
				),
			);
			const cacheWrite = Math.max(
				0,
				numberOrZero(
					usage.cacheWrite ??
						usage.cache_write ??
						usage.cacheCreation ??
						usage.cache_creation_input_tokens ??
						cacheObj.write,
				),
			);
			const rawOutput = Math.max(
				0,
				numberOrZero(
					usage.output ?? usage.output_tokens ?? usage.completion_tokens,
				),
			);
			const reasoning = Math.max(
				0,
				numberOrZero(
					usage.reasoning ?? usage.reasoningTokens ?? usage.reasoning_tokens,
				),
			);
			const output = rawOutput >= reasoning ? rawOutput : rawOutput + reasoning;

			const entryId = textOrNull(obj.id ?? msg.id);
			const msgTsRaw = msg.timestamp ?? obj.timestamp;
			if (entryId) {
				const tsKey =
					typeof msgTsRaw === "string" || typeof msgTsRaw === "number"
						? String(msgTsRaw)
						: "";
				const sig = tsKey
					? `${entryId}|${tsKey}|${input}|${output}|${cacheRead}|${cacheWrite}`
					: `${entryId}|${input}|${output}|${cacheRead}|${cacheWrite}`;
				if (seenSignatures.has(sig)) continue;
				seenSignatures.add(sig);
			}

			const costObj = objectOrEmpty(usage.cost);
			const rawCost = finiteCostOrNull(costObj.total ?? usage.costUsd);
			const cost = rawCost != null && rawCost > 0 ? rawCost : null;
			const ts = timestampMs(msg.timestamp) ?? rowTs ?? fallbackTs;

			const rec = usageRecord(
				{
					harness: "openclaw",
					model: modelName(rawModel ?? "openclaw"),
					sessionId: entry.sessionId,
					messageId:
						entryId ?? `openclaw-${entry.sessionId}-${result.records.length}`,
					timestamp: ts,
					cwd: entry.cwd,
					...(entry.isSubagent ? { isSubagent: true } : {}),
				},
				{
					input,
					output,
					cacheRead,
					cacheWrite,
					reasoning: Math.min(reasoning, output),
					cost,
				},
			);
			if (hasTokenUsage(rec)) {
				if (entry.isSubagent) {
					rec.isSubagent = true;
					if (entry.parentSessionId)
						rec.parentSessionId = entry.parentSessionId;
					if (entry.subagentRole) rec.subagentRole = entry.subagentRole;
					if (entry.subagentType) rec.subagentType = entry.subagentType;
				}
				result.records.push(rec);
			}
		}
	}

	if (!entry.isSubagent && userMessages > 0) {
		result.messages.set(
			entry.sessionId,
			(result.messages.get(entry.sessionId) ?? 0) + userMessages,
		);
	}
}

export function readOpenClawUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const result = blankSourceResult("openclaw", isOpenClawAvailable(paths));
	const codexAvailable = hasCodexSessionsRoot(paths);
	const seenSignatures = new Set<string>();

	const entries = item
		? (() => {
				const found =
					findOpenClawEntry(paths, item.sessionId) ??
					findOpenClawEntry(paths, item.filePath);
				return found ? [found] : [];
			})()
		: discoverOpenClawEntries(paths);

	for (const entry of entries) {
		parseEntryFilesUsage(entry, codexAvailable, seenSignatures, result);
	}

	return result;
}
