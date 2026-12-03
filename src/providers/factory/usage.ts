import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	cleanUserMessage,
	contentBlocks,
	textFromContent,
	typeOf,
} from "../../transcripts/shared";
import type { SourceResult, UsageRecord } from "../../types";
import {
	blankSourceResult,
	hasTokenUsage,
	modelName,
	numberOrZero,
	objectOrEmpty,
	readJsonlFileSync,
	textOrNull,
	usageRecord,
} from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	collectFactorySessionEntries,
	type FactorySessionEntry,
	findLastFactoryMessageModel,
	isFactoryRouterLabel,
	normalizeFactoryModelName,
	readFactoryJsonFile,
} from "./discovery";

const LEADING_SYSTEM_REMINDER_RE =
	/^<system-reminder>[\s\S]*?<\/system-reminder>\s*/;

function stripLeadingSystemReminder(text: string): string {
	let current = text;
	while (LEADING_SYSTEM_REMINDER_RE.test(current)) {
		current = current.replace(LEADING_SYSTEM_REMINDER_RE, "");
	}
	return current.trim();
}

function countFactoryUserMessages(jsonlPath: string): number {
	let count = 0;
	for (const rawRow of readJsonlFileSync(jsonlPath)) {
		const row = objectOrEmpty(rawRow);
		if (row.type !== "message") continue;
		const msg = objectOrEmpty(row.message);
		if (textOrNull(msg.role) !== "user") continue;
		const visibility = textOrNull(msg.visibility);
		if (visibility === "llm_only") continue;

		const blocks = contentBlocks(msg.content);
		const hasTools = blocks.some(
			(b) => typeOf(b) === "tool_result" || typeOf(b) === "tool_use",
		);
		const textParts: string[] = [];
		for (const block of blocks) {
			const bType = typeOf(block);
			if (bType === "text" || typeof block.text === "string") {
				const rawText = textOrNull(block.text) ?? textFromContent(block);
				if (rawText) textParts.push(rawText);
			}
		}

		const joined = stripLeadingSystemReminder(
			cleanUserMessage(
				"factory",
				textParts.length > 0
					? textParts.join("\n")
					: textFromContent(msg.content),
			),
		);
		if (joined && !(visibility === "user_only" && !hasTools)) {
			count++;
		}
	}
	return count;
}

function resolveFactorySessionModel(
	settings: Record<string, unknown>,
	entry: FactorySessionEntry,
): { model: string; pricingModel: string } {
	const rawSettingsModel = textOrNull(settings.model);
	const routerObj = objectOrEmpty(settings.effectiveFactoryRouterModel);
	const routerModel = textOrNull(routerObj.modelId);
	const jsonlInfo = entry.jsonlPath
		? findLastFactoryMessageModel(entry.jsonlPath)
		: { model: entry.lastModel, provider: null };

	let candidate: string | null = null;
	if (rawSettingsModel && !isFactoryRouterLabel(rawSettingsModel)) {
		candidate = rawSettingsModel;
	} else if (routerModel && !isFactoryRouterLabel(routerModel)) {
		candidate = routerModel;
	} else if (jsonlInfo.model && !isFactoryRouterLabel(jsonlInfo.model)) {
		candidate = jsonlInfo.model;
	} else {
		candidate = rawSettingsModel ?? entry.lastModel ?? "factory-unknown";
	}

	const normalized = normalizeFactoryModelName(candidate);
	return {
		model: modelName(normalized || candidate),
		pricingModel: modelName(normalized || candidate),
	};
}

function buildUsageFromBucket(
	bucket: Record<string, unknown>,
	meta: {
		sessionId: string;
		messageId: string;
		timestamp: number | null;
		model: string;
		pricingModel: string;
		cwd: string | null;
		isSubagent: boolean;
		parentSessionId: string | null;
	},
): UsageRecord | null {
	const inputTokens = Math.max(0, numberOrZero(bucket.inputTokens));
	const baseOutput = Math.max(0, numberOrZero(bucket.outputTokens));
	const cacheCreation = Math.max(0, numberOrZero(bucket.cacheCreationTokens));
	const cacheRead = Math.max(0, numberOrZero(bucket.cacheReadTokens));
	const thinking = Math.max(0, numberOrZero(bucket.thinkingTokens));
	const outputTokens = baseOutput + thinking;

	const rec = usageRecord(
		{
			harness: "factory",
			sessionId: meta.sessionId,
			messageId: meta.messageId,
			cwd: meta.cwd,
			model: meta.model,
			pricingModel: meta.pricingModel,
			timestamp: meta.timestamp,
			isSubagent: meta.isSubagent,
		},
		{
			input: inputTokens,
			output: outputTokens,
			cacheRead,
			cacheWrite: cacheCreation,
			reasoning: thinking,
		},
	);

	if (!hasTokenUsage(rec)) return null;
	if (meta.isSubagent && meta.parentSessionId) {
		rec.parentSessionId = meta.parentSessionId;
	}
	return rec;
}

function collectParentCoveredChildren(
	entries: FactorySessionEntry[],
): Set<string> {
	const covered = new Set<string>();
	const byId = new Map<string, FactorySessionEntry>();
	for (const entry of entries) {
		byId.set(entry.sessionId, entry);
	}
	const parentSettingsCache = new Map<string, Record<string, unknown>>();
	for (const entry of entries) {
		if (!entry.parentSessionId) continue;
		const parent = byId.get(entry.parentSessionId);
		if (!parent?.settingsPath) continue;
		let parentSettings = parentSettingsCache.get(parent.settingsPath);
		if (!parentSettings) {
			parentSettings = readFactoryJsonFile(parent.settingsPath);
			parentSettingsCache.set(parent.settingsPath, parentSettings);
		}
		const childMap = objectOrEmpty(
			parentSettings.childInclusiveTokenUsageBySessionId,
		);
		const childBucket = childMap[entry.sessionId];
		if (
			typeof childBucket === "object" &&
			childBucket !== null &&
			!Array.isArray(childBucket)
		) {
			covered.add(entry.sessionId);
		}
	}
	return covered;
}

export function readFactoryUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const entries = collectFactorySessionEntries(paths);
	const parentCoveredChildren = collectParentCoveredChildren(entries);
	const targetEntries = item
		? entries.filter(
				(e) =>
					e.sessionId === item.sessionId ||
					e.primaryPath === item.filePath ||
					e.settingsPath === item.filePath,
			)
		: entries;

	const result = blankSourceResult("factory", entries.length > 0);
	const seenChildIds = new Set<string>();
	const messages = new Map<string, number>();

	for (const entry of targetEntries) {
		if (!entry.isSubagent && entry.jsonlPath) {
			const userCount = countFactoryUserMessages(entry.jsonlPath);
			if (userCount > 0) {
				messages.set(entry.sessionId, userCount);
			}
		}
		if (!entry.settingsPath) continue;

		// Subagent usage is skipped only when parent's childInclusiveTokenUsageBySessionId covers it.
		if (entry.isSubagent && parentCoveredChildren.has(entry.sessionId)) {
			continue;
		}

		const settings = readFactoryJsonFile(entry.settingsPath);
		const { model, pricingModel } = resolveFactorySessionModel(settings, entry);
		const ts = entry.endedAt ?? entry.startedAt;

		const tokenUsage = objectOrEmpty(settings.tokenUsage);
		const mainRecord = buildUsageFromBucket(tokenUsage, {
			sessionId: entry.sessionId,
			messageId: `${entry.sessionId}:settings`,
			timestamp: ts,
			model,
			pricingModel,
			cwd: entry.cwd,
			isSubagent: entry.isSubagent,
			parentSessionId: entry.parentSessionId,
		});
		if (mainRecord) {
			result.records.push(mainRecord);
		}

		const childMap = objectOrEmpty(
			settings.childInclusiveTokenUsageBySessionId,
		);
		for (const [childId, rawBucket] of Object.entries(childMap)) {
			if (!childId || childId === entry.sessionId) continue;
			if (seenChildIds.has(childId)) continue;
			seenChildIds.add(childId);

			const childRecord = buildUsageFromBucket(objectOrEmpty(rawBucket), {
				sessionId: childId,
				messageId: `${entry.sessionId}:subagent:${childId}`,
				timestamp: ts,
				model,
				pricingModel,
				cwd: entry.cwd,
				isSubagent: true,
				parentSessionId: entry.sessionId,
			});
			if (childRecord) {
				result.records.push(childRecord);
			}
		}
	}

	result.messages = messages;
	return result;
}
