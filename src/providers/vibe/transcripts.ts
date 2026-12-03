import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	inferFinalMessages,
	newSession,
	textFromContent,
} from "../../transcripts/shared";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import { objectOrEmpty, parseJsonl, textOrNull, timestampMs } from "../../util";
import {
	discoverVibeSessionEntries,
	findVibeSessionEntry,
	formatVibeSubagentTitle,
	isVibeAvailable,
	type VibeDiscoveredSession,
} from "./discovery";

export interface VibeUnifiedHistoryEntry {
	id: string;
	kind: string;
	role: string | null;
	text: string | null;
	toolName: string | null;
	toolCallId: string | null;
	input: unknown;
	output: unknown;
	status: string | null;
	timestamp: number | null;
}

function readJsonSafe(filePath: string): unknown {
	try {
		return JSON.parse(readFileSync(filePath, "utf8"));
	} catch {
		return null;
	}
}

export function listSortedJournalFiles(sessionDir: string): string[] {
	const journalDir = path.join(sessionDir, "journal");
	if (!existsSync(journalDir)) return [];
	let names: string[] = [];
	try {
		names = readdirSync(journalDir).filter((n) => n.endsWith(".jsonl"));
	} catch {
		return [];
	}
	names.sort((a, b) => {
		const numA = Number.parseInt(a.replace(/\D+/g, ""), 10);
		const numB = Number.parseInt(b.replace(/\D+/g, ""), 10);
		if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
			return numA - numB;
		}
		return a.localeCompare(b);
	});
	return names.map((n) => path.join(journalDir, n));
}

function normalizeUnifiedEntry(
	raw: unknown,
	fallbackId: string,
): VibeUnifiedHistoryEntry | null {
	const obj = objectOrEmpty(raw);
	if (Object.keys(obj).length === 0) return null;

	const id = textOrNull(obj.id ?? obj.entry_id ?? obj.entryId) ?? fallbackId;
	const detail = objectOrEmpty(obj.detail);
	const state = objectOrEmpty(obj.state);
	const kind =
		textOrNull(obj.kind ?? obj.type ?? detail.kind) ??
		(obj.role ? "message" : "unknown");
	const role = textOrNull(obj.role ?? detail.role);
	const timestamp = timestampMs(
		obj.timestamp ?? obj.created_at ?? detail.timestamp,
	);

	if (kind === "reasoning" || detail.kind === "reasoning") {
		const text =
			textOrNull(obj.text ?? obj.content ?? detail.text ?? detail.content) ??
			textFromContent(obj.content ?? detail.content);
		return {
			id,
			kind: "reasoning",
			role: "assistant",
			text,
			toolName: null,
			toolCallId: null,
			input: null,
			output: null,
			status: null,
			timestamp,
		};
	}

	if (
		kind === "effect" ||
		kind === "tool_call" ||
		detail.toolName ||
		detail.tool_name
	) {
		const toolName = textOrNull(
			detail.toolName ??
				detail.tool_name ??
				obj.toolName ??
				obj.tool_name ??
				obj.name,
		);
		const toolCallId =
			textOrNull(
				detail.toolCallId ??
					detail.tool_call_id ??
					obj.toolCallId ??
					obj.tool_call_id ??
					obj.call_id,
			) ?? id;
		const input =
			detail.input ?? detail.arguments ?? obj.input ?? obj.arguments ?? {};
		const output =
			state.outputText ??
			state.output ??
			state.error ??
			detail.output ??
			obj.output ??
			null;
		const rawStatus = textOrNull(state.status ?? obj.status);
		const status =
			rawStatus ??
			(state.error != null ? "error" : output != null ? "completed" : null);
		return {
			id,
			kind: "effect",
			role: "assistant",
			text: typeof output === "string" ? output : null,
			toolName,
			toolCallId,
			input,
			output,
			status,
			timestamp,
		};
	}

	const text =
		textOrNull(obj.text ?? detail.text) ??
		(typeof obj.content === "string"
			? obj.content
			: textFromContent(obj.content ?? detail.content)) ??
		null;

	return {
		id,
		kind,
		role,
		text,
		toolName: null,
		toolCallId: null,
		input: null,
		output: null,
		status: null,
		timestamp,
	};
}

function loadChunkEntries(sessionDir: string): unknown[] {
	const currentPath = path.join(sessionDir, "CURRENT");
	if (!existsSync(currentPath)) return [];
	let generation = "";
	try {
		generation = readFileSync(currentPath, "utf8").trim();
	} catch {
		return [];
	}
	if (!generation) return [];

	const manifestPath = path.join(
		sessionDir,
		"generations",
		generation,
		"manifest.json",
	);
	if (!existsSync(manifestPath)) return [];
	const manifest = objectOrEmpty(readJsonSafe(manifestPath));
	const chunkRefs = Array.isArray(manifest.chunks)
		? manifest.chunks
		: Array.isArray(manifest.history_chunks)
			? manifest.history_chunks
			: Array.isArray(manifest.historyChunks)
				? manifest.historyChunks
				: [];

	const rawEntries: unknown[] = [];
	for (const ref of chunkRefs) {
		const refObj = objectOrEmpty(ref);
		const hash =
			typeof ref === "string"
				? ref
				: textOrNull(refObj.sha256 ?? refObj.hash ?? refObj.id ?? refObj.path);
		if (!hash) continue;
		const cleanHash = hash.replace(/^chunks\//, "").replace(/\.json$/, "");
		const candidates = [
			path.join(sessionDir, "chunks", `${cleanHash}.json`),
			path.join(sessionDir, "chunks", cleanHash),
			path.join(sessionDir, hash),
		];
		for (const candidate of candidates) {
			if (!existsSync(candidate)) continue;
			const parsed = readJsonSafe(candidate);
			if (Array.isArray(parsed)) {
				rawEntries.push(...parsed);
			} else {
				const obj = objectOrEmpty(parsed);
				if (Array.isArray(obj.entries)) {
					rawEntries.push(...obj.entries);
				} else if (Array.isArray(obj.items)) {
					rawEntries.push(...obj.items);
				}
			}
			break;
		}
	}
	return rawEntries;
}

export function replayVibeUnifiedHistory(
	sessionDir: string,
): VibeUnifiedHistoryEntry[] {
	const entries: VibeUnifiedHistoryEntry[] = [];
	const indexById = new Map<string, number>();

	const upsert = (raw: unknown, fallbackId: string) => {
		const normalized = normalizeUnifiedEntry(raw, fallbackId);
		if (!normalized) return;
		const existingIdx = indexById.get(normalized.id);
		if (existingIdx != null) {
			entries[existingIdx] = normalized;
		} else {
			indexById.set(normalized.id, entries.length);
			entries.push(normalized);
		}
	};

	const removeById = (id: string) => {
		const idx = indexById.get(id);
		if (idx == null) return;
		entries.splice(idx, 1);
		indexById.clear();
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i];
			if (entry) indexById.set(entry.id, i);
		}
	};

	const initial = loadChunkEntries(sessionDir);
	for (let i = 0; i < initial.length; i++) {
		upsert(initial[i], `chunk-${i}`);
	}

	const journalFiles = listSortedJournalFiles(sessionDir);
	let seqFallback = 0;
	for (const jf of journalFiles) {
		let content = "";
		try {
			content = readFileSync(jf, "utf8");
		} catch {
			continue;
		}
		for (const rawLine of parseJsonl(content)) {
			seqFallback += 1;
			const event = objectOrEmpty(rawLine);
			const eventType = textOrNull(
				event.type ?? event.event_type ?? event.kind,
			);
			const payload = objectOrEmpty(event.payload ?? event.data ?? event);

			if (eventType === "append_entry") {
				upsert(payload.entry ?? payload, `append-${seqFallback}`);
			} else if (eventType === "replace_entry") {
				upsert(payload.entry ?? payload, `replace-${seqFallback}`);
			} else if (eventType === "remove_entry") {
				const targetId = textOrNull(
					payload.entryId ?? payload.entry_id ?? payload.id,
				);
				if (targetId) removeById(targetId);
			} else if (eventType === "set_history_entries") {
				const list = Array.isArray(payload.entries) ? payload.entries : [];
				entries.length = 0;
				indexById.clear();
				for (let i = 0; i < list.length; i++) {
					upsert(list[i], `set-${i}`);
				}
			} else if (eventType === "projection_advanced") {
				const list = Array.isArray(payload.entries) ? payload.entries : null;
				if (list && entries.length === 0) {
					for (let i = 0; i < list.length; i++) {
						upsert(list[i], `proj-${i}`);
					}
				}
			} else if (eventType === "session_relocated") {
				const list = Array.isArray(payload.entries) ? payload.entries : null;
				if (list) {
					entries.length = 0;
					indexById.clear();
					for (let i = 0; i < list.length; i++) {
						upsert(list[i], `reloc-${i}`);
					}
				}
			}
		}
	}

	return entries;
}

function parseLegacyMessages(entry: VibeDiscoveredSession): unknown[] {
	if (
		entry.kind === "vibe2" &&
		entry.messagesPath &&
		existsSync(entry.messagesPath)
	) {
		try {
			return parseJsonl(readFileSync(entry.messagesPath, "utf8"));
		} catch {
			return [];
		}
	}
	if (entry.kind === "vibe1" && existsSync(entry.filePath)) {
		const root = objectOrEmpty(readJsonSafe(entry.filePath));
		return Array.isArray(root.messages) ? root.messages : [];
	}
	return [];
}

function addLegacyMessagesToSession(
	session: TranscriptSession,
	messages: unknown[],
	fallbackTs: number | null,
): void {
	let turnIndex = 0;
	let currentTurnId = "turn-0";
	let seq = 0;

	for (const raw of messages) {
		const msg = objectOrEmpty(raw);
		const role = textOrNull(msg.role);
		if (!role || role === "system") continue;

		const ts = timestampMs(msg.timestamp ?? msg.created_at) ?? fallbackTs;

		if (role === "user") {
			const cleaned = cleanUserMessage(
				"vibe",
				textFromContent(msg.content) ?? "",
			);
			if (!cleaned) continue;
			if (!session.title) {
				session.title = cleaned.slice(0, 80);
			}
			turnIndex += 1;
			currentTurnId = `turn-${turnIndex}`;
			addItem(session, {
				id: `user-${++seq}`,
				turnId: currentTurnId,
				role: "user",
				kind: "message",
				phase: "final",
				text: cleaned,
				timestamp: ts,
			});
			continue;
		}

		if (role === "assistant") {
			if (turnIndex === 0) {
				turnIndex = 1;
				currentTurnId = "turn-1";
			}
			const reasoning = textOrNull(
				msg.reasoning_content ?? msg.reasoning ?? msg.thinking,
			);
			if (reasoning) {
				addItem(session, {
					id: `reasoning-${++seq}`,
					turnId: currentTurnId,
					role: "assistant",
					kind: "reasoning",
					phase: "intermediate",
					text: reasoning,
					timestamp: ts,
				});
			}

			const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
			for (const rawTc of toolCalls) {
				const tc = objectOrEmpty(rawTc);
				const fn = objectOrEmpty(tc.function);
				const name = textOrNull(fn.name ?? tc.name) ?? "tool";
				const callId = textOrNull(tc.id ?? tc.call_id) ?? `call-${++seq}`;
				const rawArgs = fn.arguments ?? tc.arguments ?? tc.input ?? {};
				let parsedArgs: unknown = rawArgs;
				if (typeof rawArgs === "string") {
					try {
						parsedArgs = JSON.parse(rawArgs);
					} catch {
						parsedArgs = { raw: rawArgs };
					}
				}
				addToolCall(session, name, parsedArgs, callId, currentTurnId, ts);
			}

			const text = textFromContent(msg.content);
			if (text) {
				addItem(session, {
					id: `assistant-${++seq}`,
					turnId: currentTurnId,
					role: "assistant",
					kind: "message",
					phase: toolCalls.length > 0 ? "intermediate" : "final",
					text,
					timestamp: ts,
				});
			}
			continue;
		}

		if (role === "tool" || role === "tool_result") {
			if (turnIndex === 0) {
				turnIndex = 1;
				currentTurnId = "turn-1";
			}
			const output =
				typeof msg.content === "string"
					? msg.content
					: (textFromContent(msg.content) ?? "");
			const toolCallId = textOrNull(msg.tool_call_id ?? msg.toolCallId);
			addItem(session, {
				id: `tool-res-${++seq}`,
				turnId: currentTurnId,
				role: "tool",
				kind: "tool_result",
				phase: "intermediate",
				output,
				toolCallId: toolCallId ?? undefined,
				status: msg.error ? "error" : "completed",
				timestamp: ts,
			});
		}
	}
}

export function buildVibeTranscript(
	entry: VibeDiscoveredSession,
): TranscriptSession | null {
	const startedAtMs = timestampMs(entry.startedAt);
	const rawTitle = entry.isSubagent
		? formatVibeSubagentTitle({
				title: entry.title,
				subagentRole: entry.subagentRole,
				subagentType: entry.subagentType,
				sessionId: entry.sessionId,
			})
		: entry.title;

	const session = newSession(
		"vibe",
		entry.sessionId,
		entry.cwd,
		startedAtMs,
		rawTitle ?? undefined,
		{
			isSubagent: entry.isSubagent,
			parentSessionId: entry.parentSessionId,
			subagentRole: entry.subagentRole,
			subagentType: entry.subagentType,
		},
	);

	if (entry.kind === "unified") {
		const history = replayVibeUnifiedHistory(entry.sessionDir);
		let turnIndex = 0;
		let currentTurnId = "turn-0";
		let seq = 0;

		for (const item of history) {
			const ts = item.timestamp ?? startedAtMs;
			if (item.kind === "reasoning" && item.text) {
				if (turnIndex === 0) {
					turnIndex = 1;
					currentTurnId = "turn-1";
				}
				addItem(session, {
					id: item.id || `reasoning-${++seq}`,
					turnId: currentTurnId,
					role: "assistant",
					kind: "reasoning",
					phase: "intermediate",
					text: item.text,
					timestamp: ts,
				});
				continue;
			}

			if (item.kind === "effect" && item.toolName) {
				if (turnIndex === 0) {
					turnIndex = 1;
					currentTurnId = "turn-1";
				}
				const callId = item.toolCallId ?? item.id ?? `call-${++seq}`;
				const status = item.status === "error" ? "error" : "completed";
				addToolCall(
					session,
					item.toolName,
					item.input ?? {},
					callId,
					currentTurnId,
					ts,
					status,
				);
				if (item.output != null) {
					const outStr =
						typeof item.output === "string"
							? item.output
							: JSON.stringify(item.output);
					addItem(session, {
						id: `${callId}-result`,
						turnId: currentTurnId,
						role: "tool",
						kind: "tool_result",
						phase: "intermediate",
						output: outStr,
						toolCallId: callId,
						status,
						timestamp: ts,
					});
				}
				continue;
			}

			if (item.role === "user") {
				const cleaned = cleanUserMessage("vibe", item.text ?? "");
				if (!cleaned) continue;
				if (!session.title) {
					session.title = cleaned.slice(0, 80);
				}
				turnIndex += 1;
				currentTurnId = `turn-${turnIndex}`;
				addItem(session, {
					id: item.id || `user-${++seq}`,
					turnId: currentTurnId,
					role: "user",
					kind: "message",
					phase: "final",
					text: cleaned,
					timestamp: ts,
				});
				continue;
			}

			if (item.role === "assistant" && item.text) {
				if (turnIndex === 0) {
					turnIndex = 1;
					currentTurnId = "turn-1";
				}
				addItem(session, {
					id: item.id || `assistant-${++seq}`,
					turnId: currentTurnId,
					role: "assistant",
					kind: "message",
					phase: "final",
					text: item.text,
					timestamp: ts,
				});
			}
		}
	} else {
		const messages = parseLegacyMessages(entry);
		addLegacyMessagesToSession(session, messages, startedAtMs);
	}

	if (session.items.length === 0 && !session.title) {
		return null;
	}
	inferFinalMessages(session);
	return session;
}

export function readVibeSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const entry = findVibeSessionEntry(paths, sessionId);
	if (!entry) return null;
	return buildVibeTranscript(entry);
}

export function readVibeTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const entries = discoverVibeSessionEntries(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const entry of entries) {
		if (
			targetFiles &&
			!targetFiles.has(entry.filePath) &&
			!targetFiles.has(entry.sessionDir)
		) {
			continue;
		}
		try {
			const built = buildVibeTranscript(entry);
			if (built) sessions.push(built);
		} catch (err) {
			warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return {
		harness: "vibe",
		available: isVibeAvailable(paths),
		sessions,
		warnings,
	};
}
