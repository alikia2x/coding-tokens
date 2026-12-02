import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase, tablesIn } from "../../platform/sqlite";
import {
	addItem,
	categoryForTool,
	cleanUserMessage,
	cleanUserMessageWithQuotes,
	isInjectedUserMessage,
	isReasoningType,
	newSession,
	readJsonlFile,
	shaSegment,
	textFromContent,
	typeOf,
} from "../../transcripts/shared";
import type {
	TranscriptItem,
	TranscriptReadResult,
	TranscriptRole,
	TranscriptSession,
} from "../../types";
import {
	normalizedCwd,
	objectOrEmpty,
	textOrNull,
	timestampMs,
} from "../../util";
import {
	codexSessionFiles,
	getCodexRolloutFiles,
	getCodexRoots,
	parseCodexSubagentMeta,
} from "./discovery";

export { codexSessionFiles } from "./discovery";

function isCodexSubagentRollout(events: Record<string, unknown>[]): boolean {
	const metadata = events.find((event) => event.type === "session_meta");
	return parseCodexSubagentMeta(objectOrEmpty(metadata?.payload)).isSubagent;
}

export function formatCodexSubagentTitle(meta: {
	subagentRole?: string | null;
	subagentType?: string | null;
	isReview?: boolean;
}): string {
	if (
		meta.subagentType === "guardian" ||
		meta.subagentType === "guardian_review"
	) {
		return "Guardian review";
	}
	if (meta.isReview) return "Review subagent";
	if (meta.subagentType === "memory_consolidation") {
		return "Memory consolidation";
	}
	if (meta.subagentRole) return `Subagent: ${meta.subagentRole}`;
	if (
		meta.subagentType &&
		meta.subagentType !== "subagent" &&
		meta.subagentType !== "thread_spawn"
	) {
		return `Subagent: ${meta.subagentType}`;
	}
	return "Subagent";
}

function codexThreadTitles(codexHome: string): Map<string, string> {
	const titles = new Map<string, string>();
	let stateDatabases: string[] = [];
	try {
		stateDatabases = readdirSync(codexHome).filter((entry) =>
			/^state_.*\.sqlite$/u.test(entry),
		);
	} catch {
		// Codex may not have a local state database yet.
	}
	for (const name of stateDatabases) {
		try {
			const handle = openSafeReadonlyDatabase(path.join(codexHome, name));
			try {
				if (!tablesIn(handle.db).has("threads")) continue;
				for (const row of handle.db
					.query<{ id: string; title: string | null }, []>(
						"SELECT id, title FROM threads WHERE title IS NOT NULL",
					)
					.all()) {
					if (row.title?.trim()) titles.set(row.id, row.title);
				}
			} finally {
				handle.close();
			}
		} catch {
			// One unavailable state database should not hide titles in the others.
		}
	}

	const databasePath = path.join(codexHome, "sqlite/codex-dev.db");
	if (!existsSync(databasePath)) return titles;
	try {
		const handle = openSafeReadonlyDatabase(databasePath);
		try {
			if (!tablesIn(handle.db).has("local_thread_catalog")) return titles;
			for (const row of handle.db
				.query<{ thread_id: string; display_title: string | null }, []>(
					"SELECT thread_id, display_title FROM local_thread_catalog " +
						"WHERE display_title IS NOT NULL",
				)
				.all()) {
				if (row.display_title?.trim())
					titles.set(row.thread_id, row.display_title);
			}
			return titles;
		} finally {
			handle.close();
		}
	} catch {
		return titles;
	}
}

function codexToolName(
	payload: Record<string, unknown>,
	itemType: string,
): string {
	if (itemType === "web_search_call") return "web_search_call";
	if (itemType === "local_shell_call") return "local_shell_call";
	if (itemType === "mcp_call") {
		const server = textOrNull(payload.server_label);
		const name = textOrNull(payload.name);
		if (server && name) return `mcp__${server}__${name}`;
	}
	return (
		textOrNull(payload.name) ??
		textOrNull(payload.namespace) ??
		(itemType !== "function_call" && itemType !== "custom_tool_call"
			? itemType
			: null) ??
		"tool"
	);
}

function codexToolInput(
	payload: Record<string, unknown>,
	itemType: string,
): unknown {
	if (itemType === "web_search_call") {
		return payload.action !== undefined
			? { action: payload.action }
			: undefined;
	}
	if (itemType === "local_shell_call") {
		return payload.action ?? payload.input ?? payload.arguments;
	}
	return payload.arguments ?? payload.input ?? payload.action;
}

function codexMessagePhase(phaseValue: unknown): TranscriptItem["phase"] {
	if (phaseValue === "final_answer") return "final";
	if (phaseValue === "commentary") return "intermediate";
	return "unknown";
}

function codexBlockTexts(value: unknown): string {
	if (typeof value === "string") return value.trim();
	if (!Array.isArray(value)) return "";
	const parts: string[] = [];
	for (const entry of value) {
		const block = objectOrEmpty(entry);
		const text =
			textOrNull(block.thinking) ??
			textOrNull(block.text) ??
			textOrNull(block.reasoning);
		if (text?.trim()) parts.push(text.trim());
	}
	return parts.join("\n\n").trim();
}

function extractCodexReasoningText(
	item: Record<string, unknown>,
): string | null {
	const contentText = codexBlockTexts(item.content);
	if (contentText) return contentText;
	const summaryText = codexBlockTexts(item.summary);
	if (summaryText) return summaryText;
	return textOrNull(textOrNull(item.text)?.trim());
}

function addCodexMessage(
	session: TranscriptSession,
	role: TranscriptRole,
	payload: Record<string, unknown>,
	timestamp: number | null,
	turnId: string,
	fileIdPrefix: string,
): TranscriptItem | null {
	if (role === "assistant" && Array.isArray(payload.content)) {
		for (const [blockIdx, rawBlock] of payload.content.entries()) {
			const block = objectOrEmpty(rawBlock);
			if (!isReasoningType(typeOf(block))) continue;
			const reasoningText = (
				textOrNull(block.thinking) ??
				textOrNull(block.text) ??
				textOrNull(block.reasoning)
			)?.trim();
			if (!reasoningText) continue;
			addItem(session, {
				id:
					textOrNull(block.id) ??
					`${textOrNull(payload.id) ?? `${fileIdPrefix}:message-${session.items.length}`}-reasoning-${blockIdx}`,
				turnId,
				role: "assistant",
				kind: "reasoning",
				phase: "intermediate",
				text: reasoningText,
				timestamp,
			});
		}
	}
	const text = textFromContent(payload.content);
	if (!text) return null;
	return addItem(session, {
		id:
			textOrNull(payload.id) ??
			`${fileIdPrefix}:message-${session.items.length}`,
		turnId,
		role,
		kind: "message",
		phase: codexMessagePhase(payload.phase),
		text,
		timestamp,
	});
}

function mergeStartedAt(
	left: number | null,
	right: number | null,
): number | null {
	if (left === null) return right;
	if (right === null) return left;
	return Math.min(left, right);
}

function mergeCodexSession(
	existing: TranscriptSession,
	incoming: TranscriptSession,
): void {
	existing.startedAt = mergeStartedAt(existing.startedAt, incoming.startedAt);
	existing.cwd ??= incoming.cwd;
	existing.title ??= incoming.title;
	if (incoming.isSubagent) existing.isSubagent = true;
	if (incoming.isReview) existing.isReview = true;
	existing.parentSessionId ??= incoming.parentSessionId;
	existing.subagentRole ??= incoming.subagentRole;
	existing.subagentType ??= incoming.subagentType;
	const itemIndexes = new Map(
		existing.items.map((item, index) => [
			`${item.role}:${item.kind}:${item.id}`,
			index,
		]),
	);
	for (const { order: _order, ...item } of incoming.items) {
		const key = `${item.role}:${item.kind}:${item.id}`;
		const existingIndex = itemIndexes.get(key);
		if (existingIndex !== undefined) {
			const duplicate = existing.items[existingIndex];
			if (duplicate && item.phase === "final") duplicate.phase = "final";
			continue;
		}
		const added = addItem(existing, item);
		itemIndexes.set(key, existing.items.length - 1);
		added.order = existing.items.length - 1;
	}
}

export function readCodexTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const { codexHome, sessionsRoot, archivedRoot } = getCodexRoots(paths);
	const files = targetFiles
		? [...targetFiles].filter((filePath) => existsSync(filePath))
		: getCodexRolloutFiles(paths);
	const titles = codexThreadTitles(codexHome);
	const result: TranscriptReadResult = {
		harness: "codex",
		available: existsSync(sessionsRoot) || existsSync(archivedRoot),
		sessions: [],
		warnings: [],
	};
	const sessionsById = new Map<string, TranscriptSession>();

	for (const filePath of files) {
		try {
			const events = readJsonlFile(filePath).map(objectOrEmpty);
			if (targetFiles === undefined && isCodexSubagentRollout(events)) continue;
			let sessionId = path
				.basename(filePath)
				.replace(/\.jsonl(?:\.zst)?$/u, "");
			const fileIdPrefix = shaSegment(path.basename(filePath));
			let currentTurn = `${fileIdPrefix}:turn-0`;
			let turnCounter = 0;
			let sessionMetaSeen = false;
			const session = newSession("codex", sessionId, null, null);

			for (const event of events) {
				const payload = objectOrEmpty(event.payload);
				const type =
					event.type === "event_msg" ? textOrNull(payload.type) : event.type;
				const timestamp = timestampMs(event.timestamp);

				if (event.type === "session_meta") {
					const metaId =
						textOrNull(payload.id) ?? textOrNull(payload.session_id);
					// Subagent rollouts replay the parent's session_meta after their own.
					if (sessionMetaSeen && metaId !== null && metaId !== sessionId)
						continue;
					sessionMetaSeen = true;
					sessionId = metaId ?? sessionId;
					session.sessionId = sessionId;
					session.cwd = normalizedCwd(payload.cwd) ?? session.cwd;
					session.startedAt =
						timestampMs(payload.timestamp) ?? session.startedAt;
					session.title =
						textOrNull(payload.title) ??
						textOrNull(payload.display_title) ??
						session.title;
					const subagentMeta = parseCodexSubagentMeta(payload);
					if (subagentMeta.isSubagent) session.isSubagent = true;
					if (subagentMeta.isReview) session.isReview = true;
					if (subagentMeta.parentSessionId) {
						session.parentSessionId = subagentMeta.parentSessionId;
					}
					if (subagentMeta.subagentRole) {
						session.subagentRole = subagentMeta.subagentRole;
					}
					if (subagentMeta.subagentType) {
						session.subagentType = subagentMeta.subagentType;
					}
				}

				if (type === "task_started") {
					turnCounter += 1;
					currentTurn =
						textOrNull(payload.turn_id) ??
						textOrNull(payload.root_turn_id) ??
						`${fileIdPrefix}:turn-${turnCounter}`;
				}

				if (event.type !== "response_item") {
					if (type === "task_complete") {
						for (let index = session.items.length - 1; index >= 0; index -= 1) {
							const candidate = session.items[index];
							if (candidate?.turnId !== currentTurn) continue;
							if (
								candidate.kind === "message" &&
								candidate.role === "assistant" &&
								candidate.phase === "unknown"
							) {
								candidate.phase = "final";
								break;
							}
						}
					}
					continue;
				}

				const item = objectOrEmpty(event.payload);
				const itemType = textOrNull(item.type) ?? "";
				const role = textOrNull(item.role);
				const turnId =
					textOrNull(objectOrEmpty(event.metadata).turn_id) ?? currentTurn;

				if (itemType === "message") {
					if (role === "user") {
						const cleaned = cleanUserMessageWithQuotes(
							"codex",
							textFromContent(item.content),
						);
						if (cleaned.text) {
							addItem(session, {
								id:
									textOrNull(item.id) ??
									`${fileIdPrefix}:user-${session.items.length}`,
								turnId,
								role: "user",
								kind: "message",
								phase: "unknown",
								text: cleaned.text,
								...(cleaned.segments ? { segments: cleaned.segments } : {}),
								timestamp,
							});
						}
					} else if (role === "assistant") {
						addCodexMessage(
							session,
							"assistant",
							item,
							timestamp,
							turnId,
							fileIdPrefix,
						);
					} else if (role === "developer" || role === "system") {
						const text = textFromContent(item.content);
						if (text) {
							addItem(session, {
								id:
									textOrNull(item.id) ??
									`${fileIdPrefix}:${role}-${session.items.length}`,
								turnId,
								role,
								kind: "other",
								phase: "unknown",
								text,
								timestamp,
							});
						}
					}
					continue;
				}

				if (isReasoningType(itemType)) {
					const reasoningText = extractCodexReasoningText(item);
					if (reasoningText) {
						addItem(session, {
							id:
								textOrNull(item.id) ??
								`${fileIdPrefix}:reasoning-${session.items.length}`,
							turnId,
							role: "assistant",
							kind: "reasoning",
							phase: "intermediate",
							text: reasoningText,
							timestamp,
						});
					}
					continue;
				}

				if (itemType === "agent_message" || itemType === "compaction") {
					const text = textFromContent(item.content ?? item.text);
					if (text) {
						addItem(session, {
							id:
								textOrNull(item.id) ??
								`${fileIdPrefix}:${itemType}-${session.items.length}`,
							turnId,
							role: "other",
							kind: "other",
							phase: "unknown",
							text,
							timestamp,
						});
					}
					continue;
				}

				if (
					itemType === "function_call" ||
					itemType === "custom_tool_call" ||
					(itemType.endsWith("_call") && !isReasoningType(itemType))
				) {
					const name = codexToolName(item, itemType);
					addItem(session, {
						id:
							textOrNull(item.call_id) ??
							textOrNull(item.id) ??
							`${fileIdPrefix}:tool-${session.items.length}`,
						turnId,
						role: "tool",
						kind: "tool_call",
						phase: "intermediate",
						name,
						input: codexToolInput(item, itemType),
						toolCallId:
							textOrNull(item.call_id) ?? textOrNull(item.id) ?? undefined,
						category: categoryForTool(name),
						status: textOrNull(item.status) ?? undefined,
						timestamp,
					});
					continue;
				}

				if (
					itemType === "function_call_output" ||
					itemType === "custom_tool_call_output" ||
					itemType.endsWith("_call_output")
				) {
					const output = item.output ?? item.content ?? item.result;
					addItem(session, {
						id:
							textOrNull(item.call_id) ??
							textOrNull(item.id) ??
							`${fileIdPrefix}:tool-result-${session.items.length}`,
						turnId,
						role: "tool",
						kind: "tool_result",
						phase: "intermediate",
						name: textOrNull(item.name) ?? "tool",
						output,
						text: typeof output === "string" ? output : textFromContent(output),
						toolCallId:
							textOrNull(item.call_id) ?? textOrNull(item.id) ?? undefined,
						status: textOrNull(item.status) ?? undefined,
						timestamp,
					});
				}
			}

			const existing = sessionsById.get(session.sessionId);
			if (!existing) {
				sessionsById.set(session.sessionId, session);
			} else {
				mergeCodexSession(existing, session);
			}
		} catch (error) {
			result.warnings.push(
				`Codex: failed to read ${filePath} (${String(error)})`,
			);
		}
	}

	result.sessions = [...sessionsById.values()];
	for (const session of result.sessions) {
		const firstUser = session.items.find(
			(item) =>
				item.role === "user" && item.kind === "message" && Boolean(item.text),
		);
		const raw =
			titles.get(session.sessionId) ?? session.title ?? firstUser?.text ?? null;
		const cleaned = raw ? cleanUserMessage("codex", raw) : "";
		const title =
			cleaned ||
			firstUser?.text ||
			(raw && !isInjectedUserMessage("codex", raw) ? raw : undefined) ||
			(session.isSubagent ? formatCodexSubagentTitle(session) : undefined);
		if (title) {
			const compact = title.replaceAll(/\s+/gu, " ").trim();
			const characters = Array.from(compact);
			session.title =
				characters.length > 160
					? `${characters.slice(0, 159).join("").trimEnd()}…`
					: compact;
		} else {
			session.title = undefined;
		}
	}
	return result;
}

export function readCodexSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const files = codexSessionFiles(sessionId, paths);
	if (!files.length) return null;
	const result = readCodexTranscriptsSync(paths, new Set(files));
	return result.sessions.find((s) => s.sessionId === sessionId) ?? null;
}
