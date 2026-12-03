import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	inferFinalMessages,
	newSession,
	textFromContent,
} from "../../transcripts/shared";
import type { HarnessName, TranscriptSession, UsageRecord } from "../../types";
import {
	finiteCostOrNull,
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

export interface PiHeaderMetadata {
	sessionId: string;
	cwd: string | null;
	startedAt: string | null;
	title: string | null;
	model: string | null;
	provider: string | null;
	parentSessionRaw: string | null;
	parentSessionId: string | null;
	isSubagent: boolean;
	subagentRole: string | null;
	subagentType: string | null;
	mtimeMs: number;
	fileSize: number;
}

export interface PiParsedUsageItem {
	record: UsageRecord;
	dedupKey: string | null;
}

export interface PiParsedUsageFile {
	metadata: PiHeaderMetadata;
	items: PiParsedUsageItem[];
	userMessages: number;
}

function stripSessionFilenamePrefix(filePath: string): string {
	const stem = path.basename(filePath, ".jsonl");
	const underscoreIdx = stem.indexOf("_");
	if (underscoreIdx > 0 && underscoreIdx < stem.length - 1) {
		return stem.slice(underscoreIdx + 1);
	}
	return stem;
}

export function resolvePiParentSessionRef(
	rawParent: string | null,
	currentFilePath: string,
	cache?: Map<string, string | null>,
): string | null {
	if (!rawParent) return null;
	const trimmed = rawParent.trim();
	if (!trimmed) return null;

	if (
		!trimmed.endsWith(".jsonl") &&
		!trimmed.includes("/") &&
		!trimmed.includes("\\")
	) {
		return trimmed;
	}

	const candidatePath = path.isAbsolute(trimmed)
		? trimmed
		: path.resolve(path.dirname(currentFilePath), trimmed);

	if (cache?.has(candidatePath)) {
		return (
			cache.get(candidatePath) ?? stripSessionFilenamePrefix(candidatePath)
		);
	}

	let resolvedId: string | null = null;
	if (existsSync(candidatePath)) {
		try {
			const head = readFileSync(candidatePath, "utf8").slice(0, 8192);
			for (const line of parseJsonl(head)) {
				const obj = objectOrEmpty(line);
				if (textOrNull(obj.type) === "session") {
					resolvedId = textOrNull(obj.id);
					break;
				}
			}
		} catch {
			resolvedId = null;
		}
	}
	cache?.set(candidatePath, resolvedId);
	return resolvedId ?? stripSessionFilenamePrefix(candidatePath);
}

function extractPiSubagentName(sessionInfoName: string | null): string | null {
	if (!sessionInfoName) return null;
	const trimmed = sessionInfoName.trim();
	if (!trimmed) return null;
	const subPrefix = /^subagent[:\s]+(.+)$/i.exec(trimmed);
	if (subPrefix?.[1]) return subPrefix[1].trim();
	return null;
}

function parseEntryModelAndProvider(
	obj: Record<string, unknown>,
	fallbackModel: string | null,
	fallbackProvider: string | null,
): { model: string | null; provider: string | null } {
	const model = textOrNull(obj.modelId ?? obj.model) ?? fallbackModel;
	const provider = textOrNull(obj.provider) ?? fallbackProvider;
	return { model, provider };
}

function buildUsageFromObject(
	usageObj: Record<string, unknown>,
	base: {
		harness: HarnessName;
		model: string;
		sessionId: string;
		messageId: string;
		timestamp: number;
		cwd: string | null;
		isSubagent?: boolean;
	},
	entryId: string | null,
	responseId: string | null,
	msgTimestamp: unknown,
): PiParsedUsageItem | null {
	if (Object.keys(usageObj).length === 0) return null;

	const cacheObj = objectOrEmpty(usageObj.cache);
	const input = Math.max(
		0,
		numberOrZero(
			usageObj.input ?? usageObj.input_tokens ?? usageObj.prompt_tokens,
		),
	);
	const cacheRead = Math.max(
		0,
		numberOrZero(
			usageObj.cacheRead ??
				usageObj.cache_read ??
				usageObj.cache_read_input_tokens ??
				cacheObj.read,
		),
	);
	const cacheWrite = Math.max(
		0,
		numberOrZero(
			usageObj.cacheWrite ??
				usageObj.cache_write ??
				usageObj.cacheCreation ??
				usageObj.cache_creation ??
				usageObj.cache_creation_input_tokens ??
				cacheObj.write,
		),
	);
	const rawOutput = Math.max(
		0,
		numberOrZero(
			usageObj.output ?? usageObj.output_tokens ?? usageObj.completion_tokens,
		),
	);
	const rawReasoning = Math.max(
		0,
		numberOrZero(
			usageObj.reasoning ??
				usageObj.reasoningTokens ??
				usageObj.reasoning_tokens ??
				usageObj.thinking,
		),
	);
	const totalTokens = Math.max(
		0,
		numberOrZero(usageObj.totalTokens ?? usageObj.total_tokens),
	);

	// Pi/OMP `output` typically includes reasoning (`totalTokens === input + cacheRead + cacheWrite + output`),
	// except when a provider reports `output` excluding `reasoning` (`totalTokens === ... + output + reasoning`).
	let totalOutput = rawOutput;
	if (rawReasoning > 0) {
		const nonOutputSum = input + cacheRead + cacheWrite;
		if (
			totalTokens > 0 &&
			totalTokens === nonOutputSum + rawOutput + rawReasoning
		) {
			totalOutput = rawOutput + rawReasoning;
		} else if (rawOutput < rawReasoning) {
			totalOutput = rawOutput + rawReasoning;
		}
	}
	const reasoning = Math.min(rawReasoning, totalOutput);

	const costObj = objectOrEmpty(usageObj.cost);
	const rawCost = finiteCostOrNull(costObj.total ?? usageObj.costUsd);
	const cost = rawCost != null && rawCost > 0 ? rawCost : null;

	const record = usageRecord(base, {
		input,
		output: totalOutput,
		cacheRead,
		cacheWrite,
		reasoning,
		cost,
	});
	if (!hasTokenUsage(record)) return null;

	let dedupKey: string | null = null;
	if (responseId) {
		dedupKey = `resp:${responseId}`;
	} else if (entryId) {
		const tsStr =
			typeof msgTimestamp === "string" || typeof msgTimestamp === "number"
				? String(msgTimestamp)
				: String(base.timestamp);
		dedupKey = `entry:${entryId}|${tsStr}|${input}|${totalOutput}|${cacheRead}|${cacheWrite}|${base.model}`;
	}

	return { record, dedupKey };
}

export function parsePiFileMetadata(
	filePath: string,
	options?: {
		forcedParentSessionId?: string | null;
		forcedIsSubagent?: boolean;
		forcedSubagentRole?: string | null;
		parentCache?: Map<string, string | null>;
	},
): PiHeaderMetadata | null {
	if (!existsSync(filePath)) return null;
	let raw = "";
	let mtimeMs = 0;
	let fileSize = 0;
	try {
		const st = statSync(filePath);
		mtimeMs = st.mtimeMs;
		fileSize = st.size;
		raw = readFileSync(filePath, "utf8");
	} catch {
		return null;
	}

	let slotTitle: string | null = null;
	let sessionId: string | null = null;
	let cwd: string | null = null;
	let startedAt: string | null = null;
	let headerTitle: string | null = null;
	let rollingTitle: string | null = null;
	let model: string | null = null;
	let provider: string | null = null;
	let parentSessionRaw: string | null = null;
	let rlmDepth = 0;
	let subagentRole: string | null = options?.forcedSubagentRole ?? null;
	let seenSessionHeader = false;
	let firstUserTitle: string | null = null;

	for (const line of parseJsonl(raw)) {
		const entry = objectOrEmpty(line);
		const type = textOrNull(entry.type);
		if (!type) continue;

		if (type === "title") {
			slotTitle = textOrNull(entry.title) ?? slotTitle;
			continue;
		}

		if (type === "session") {
			seenSessionHeader = true;
			sessionId = textOrNull(entry.id) ?? sessionId;
			cwd = normalizedCwd(entry.cwd) ?? cwd;
			startedAt = textOrNull(entry.timestamp) ?? startedAt;
			headerTitle = textOrNull(entry.title) ?? headerTitle;
			parentSessionRaw =
				textOrNull(
					entry.parentSession ?? entry.parent_session ?? entry.branchedFrom,
				) ?? parentSessionRaw;
			const depth = numberOrZero(entry.rlmDepth ?? entry.rlm_depth);
			if (depth > 0) rlmDepth = depth;
			continue;
		}

		if (type === "model_change") {
			const next = parseEntryModelAndProvider(entry, model, provider);
			model = next.model;
			provider = next.provider;
			continue;
		}

		if (type === "session_init") {
			subagentRole = textOrNull(entry.agent) ?? subagentRole;
			cwd = normalizedCwd(entry.cwd) ?? cwd;
			model = textOrNull(entry.modelId ?? entry.model) ?? model;
			parentSessionRaw =
				textOrNull(
					entry.parentSession ??
						entry.parentSessionId ??
						entry.parent_session_id,
				) ?? parentSessionRaw;
			continue;
		}

		if (type === "session_info") {
			const name = textOrNull(entry.name ?? entry.title);
			const sub = extractPiSubagentName(name);
			if (sub) {
				subagentRole = subagentRole ?? sub;
			} else if (name) {
				rollingTitle = name;
			}
			continue;
		}

		if (type === "title_change") {
			rollingTitle = textOrNull(entry.title) ?? rollingTitle;
			continue;
		}

		if (type === "message") {
			const msg = objectOrEmpty(entry.message ?? entry);
			const role = textOrNull(msg.role);
			if (role === "assistant") {
				model = model ?? textOrNull(msg.model);
				provider = provider ?? textOrNull(msg.provider);
			} else if (role === "user" && !firstUserTitle) {
				const text = textFromContent(msg.content);
				if (text?.trim()) {
					firstUserTitle = text.trim().slice(0, 80);
				}
			}
		}
	}

	if (!seenSessionHeader && !sessionId) return null;

	const resolvedSessionId = sessionId ?? stripSessionFilenamePrefix(filePath);
	const resolvedParentFromHeader = resolvePiParentSessionRef(
		parentSessionRaw,
		filePath,
		options?.parentCache,
	);
	const parentSessionId =
		options?.forcedParentSessionId ?? resolvedParentFromHeader;
	const isSubagent = Boolean(
		options?.forcedIsSubagent ||
			rlmDepth > 0 ||
			extractPiSubagentName(rollingTitle) ||
			(subagentRole && parentSessionId),
	);
	const subagentType = isSubagent ? "subagent" : null;
	const title = slotTitle ?? rollingTitle ?? headerTitle ?? firstUserTitle;

	return {
		sessionId: resolvedSessionId,
		cwd,
		startedAt,
		title,
		model,
		provider,
		parentSessionRaw,
		parentSessionId,
		isSubagent,
		subagentRole,
		subagentType,
		mtimeMs,
		fileSize,
	};
}

function attachPiSubagentFields(
	item: PiParsedUsageItem | null,
	metadata: PiHeaderMetadata,
): PiParsedUsageItem | null {
	if (!item) return null;
	if (!metadata.isSubagent) return item;
	item.record.isSubagent = true;
	if (metadata.parentSessionId) {
		item.record.parentSessionId = metadata.parentSessionId;
	}
	if (metadata.subagentRole) {
		item.record.subagentRole = metadata.subagentRole;
	}
	if (metadata.subagentType) {
		item.record.subagentType = metadata.subagentType;
	}
	return item;
}

export function parsePiUsageFile(
	filePath: string,
	harness: "pi" | "omp",
	options?: {
		forcedParentSessionId?: string | null;
		forcedIsSubagent?: boolean;
		forcedSubagentRole?: string | null;
		parentCache?: Map<string, string | null>;
	},
): PiParsedUsageFile | null {
	const metadata = parsePiFileMetadata(filePath, options);
	if (!metadata) return null;

	const raw = readFileSync(filePath, "utf8");
	const items: PiParsedUsageItem[] = [];
	let userMessages = 0;

	let currentModel = metadata.model;
	let currentProvider = metadata.provider;
	let fallbackTs =
		timestampMs(metadata.startedAt) ?? Math.round(metadata.mtimeMs);

	for (const line of parseJsonl(raw)) {
		const entry = objectOrEmpty(line);
		const type = textOrNull(entry.type);
		if (!type || type === "session" || type === "title") continue;

		const entryTs = timestampMs(entry.timestamp);
		if (entryTs != null) fallbackTs = entryTs;

		if (type === "model_change") {
			const next = parseEntryModelAndProvider(
				entry,
				currentModel,
				currentProvider,
			);
			currentModel = next.model;
			currentProvider = next.provider;
			continue;
		}

		if (type === "message") {
			const msg = objectOrEmpty(entry.message ?? entry);
			const role = textOrNull(msg.role);

			if (role === "user") {
				const text = textFromContent(msg.content);
				if (text && text.trim().length > 0) {
					userMessages += 1;
				}
				continue;
			}

			if (role === "assistant" || role === "toolResult") {
				const msgModel = textOrNull(msg.model);
				const msgProvider = textOrNull(msg.provider);
				if (role === "assistant" && msgModel) {
					currentModel = msgModel;
				}
				if (role === "assistant" && msgProvider) {
					currentProvider = msgProvider;
				}

				const usageObj = objectOrEmpty(msg.usage);
				const resolvedModel =
					msgModel ??
					currentModel ??
					(role === "toolResult" ? "tools/summaries" : `${harness}-unknown`);
				const ts = timestampMs(msg.timestamp) ?? entryTs ?? fallbackTs;
				const responseId = textOrNull(msg.responseId ?? msg.response_id);
				const entryId = textOrNull(entry.id);

				const item = attachPiSubagentFields(
					buildUsageFromObject(
						usageObj,
						{
							harness,
							model: modelName(resolvedModel),
							sessionId: metadata.sessionId,
							messageId:
								responseId ??
								entryId ??
								`${harness}-${metadata.sessionId}-${items.length}`,
							timestamp: ts,
							cwd: metadata.cwd,
							...(metadata.isSubagent ? { isSubagent: true } : {}),
						},
						entryId,
						responseId,
						msg.timestamp ?? entry.timestamp,
					),
					metadata,
				);
				if (item) items.push(item);
			}
			continue;
		}

		if (
			type === "compaction" ||
			type === "branch_summary" ||
			type === "usage"
		) {
			const usageObj = objectOrEmpty(entry.usage);
			const resolvedModel =
				textOrNull(entry.modelId ?? entry.model) ??
				currentModel ??
				(type === "usage" ? `${harness}-unknown` : "tools/summaries");
			const entryId = textOrNull(entry.id);
			const item = attachPiSubagentFields(
				buildUsageFromObject(
					usageObj,
					{
						harness,
						model: modelName(resolvedModel),
						sessionId: metadata.sessionId,
						messageId:
							entryId ?? `${harness}-${metadata.sessionId}-${items.length}`,
						timestamp: entryTs ?? fallbackTs,
						cwd: metadata.cwd,
						...(metadata.isSubagent ? { isSubagent: true } : {}),
					},
					entryId,
					null,
					entry.timestamp,
				),
				metadata,
			);
			if (item) items.push(item);
		}
	}

	return { metadata, items, userMessages };
}

export function formatPiFamilySubagentTitle(meta: {
	title?: string | null;
	subagentRole?: string | null;
	subagentType?: string | null;
	sessionId?: string | null;
}): string {
	const role = textOrNull(meta.subagentRole);
	const base =
		textOrNull(meta.title) ?? textOrNull(meta.sessionId) ?? "Subagent";
	if (role && !base.toLowerCase().includes(role.toLowerCase())) {
		return `${role} - ${base}`;
	}
	return base;
}

export function parsePiTranscriptFile(
	filePath: string,
	harness: "pi" | "omp",
	options?: {
		forcedParentSessionId?: string | null;
		forcedIsSubagent?: boolean;
		forcedSubagentRole?: string | null;
		parentCache?: Map<string, string | null>;
	},
): TranscriptSession | null {
	const metadata = parsePiFileMetadata(filePath, options);
	if (!metadata) return null;

	const raw = readFileSync(filePath, "utf8");
	const startedAtMs = timestampMs(metadata.startedAt);
	const displayTitle = metadata.isSubagent
		? formatPiFamilySubagentTitle({
				title: metadata.title,
				subagentRole: metadata.subagentRole,
				subagentType: metadata.subagentType,
				sessionId: metadata.sessionId,
			})
		: metadata.title;

	const session = newSession(
		harness,
		metadata.sessionId,
		metadata.cwd,
		startedAtMs,
		displayTitle ?? undefined,
		{
			isSubagent: metadata.isSubagent,
			parentSessionId: metadata.parentSessionId,
			subagentRole: metadata.subagentRole,
			subagentType: metadata.subagentType,
		},
	);

	let turnIndex = 0;
	let currentTurnId = "turn-0";
	let seq = 0;

	for (const line of parseJsonl(raw)) {
		const entry = objectOrEmpty(line);
		const type = textOrNull(entry.type);
		if (!type) continue;

		const entryTs = timestampMs(entry.timestamp) ?? startedAtMs;

		if (type === "message") {
			const msg = objectOrEmpty(entry.message ?? entry);
			const role = textOrNull(msg.role);
			const msgTs = timestampMs(msg.timestamp) ?? entryTs;

			if (role === "user") {
				const cleaned = cleanUserMessage(
					harness,
					textFromContent(msg.content) ?? "",
				);
				if (!cleaned) continue;
				if (!session.title) {
					session.title = cleaned.slice(0, 80);
				}
				turnIndex += 1;
				currentTurnId = `turn-${turnIndex}`;
				addItem(session, {
					id: textOrNull(entry.id) ?? `user-${++seq}`,
					turnId: currentTurnId,
					role: "user",
					kind: "message",
					phase: "final",
					text: cleaned,
					timestamp: msgTs,
				});
				continue;
			}

			if (role === "assistant") {
				if (turnIndex === 0) {
					turnIndex = 1;
					currentTurnId = "turn-1";
				}

				const content = msg.content;
				if (typeof content === "string") {
					if (content.trim()) {
						addItem(session, {
							id: textOrNull(entry.id) ?? `assistant-${++seq}`,
							turnId: currentTurnId,
							role: "assistant",
							kind: "message",
							phase: "final",
							text: content,
							timestamp: msgTs,
						});
					}
					continue;
				}

				if (Array.isArray(content)) {
					let hasToolCalls = false;
					const textParts: string[] = [];

					for (const rawBlock of content) {
						const block = objectOrEmpty(rawBlock);
						const blockType = textOrNull(block.type);
						if (blockType === "thinking") {
							const thinking = textOrNull(block.thinking ?? block.text);
							if (thinking) {
								addItem(session, {
									id: `thinking-${++seq}`,
									turnId: currentTurnId,
									role: "assistant",
									kind: "reasoning",
									phase: "intermediate",
									text: thinking,
									timestamp: msgTs,
								});
							}
						} else if (blockType === "toolCall" || blockType === "tool_use") {
							hasToolCalls = true;
							const name = textOrNull(block.name) ?? "tool";
							const callId =
								textOrNull(block.id ?? block.callId ?? block.call_id) ??
								`call-${++seq}`;
							const input = block.arguments ?? block.input ?? {};
							addToolCall(session, name, input, callId, currentTurnId, msgTs);
						} else if (blockType === "text") {
							const text = textOrNull(block.text);
							if (text) textParts.push(text);
						}
					}

					const joined = textParts.join("\n").trim();
					if (joined) {
						addItem(session, {
							id: textOrNull(entry.id) ?? `assistant-${++seq}`,
							turnId: currentTurnId,
							role: "assistant",
							kind: "message",
							phase: hasToolCalls ? "intermediate" : "final",
							text: joined,
							timestamp: msgTs,
						});
					}
				}
				continue;
			}

			if (role === "toolResult" || role === "tool") {
				if (turnIndex === 0) {
					turnIndex = 1;
					currentTurnId = "turn-1";
				}
				const toolCallId = textOrNull(
					msg.toolCallId ?? msg.tool_call_id ?? msg.callId,
				);
				const output =
					typeof msg.content === "string"
						? msg.content
						: (textFromContent(msg.content) ?? "");
				const isError = msg.isError === true || msg.is_error === true;
				addItem(session, {
					id: textOrNull(entry.id) ?? `tool-res-${++seq}`,
					turnId: currentTurnId,
					role: "tool",
					kind: "tool_result",
					phase: "intermediate",
					output,
					toolCallId: toolCallId ?? undefined,
					status: isError ? "error" : "completed",
					timestamp: msgTs,
				});
			}
		}
	}

	if (session.items.length === 0 && !session.title) return null;
	inferFinalMessages(session);
	return session;
}
