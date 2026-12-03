import { existsSync, readFileSync } from "node:fs";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	inferFinalMessages,
	newSession,
} from "../../transcripts/shared";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import { objectOrEmpty, parseJsonl, textOrNull, timestampMs } from "../../util";
import {
	discoverMuxEntries,
	findMuxEntry,
	formatMuxSubagentTitle,
	isMuxAvailable,
	type MuxSessionEntry,
} from "./discovery";

function readMuxTranscriptRows(
	entry: MuxSessionEntry,
): Record<string, unknown>[] {
	const rows: Record<string, unknown>[] = [];
	const seenIds = new Set<string>();
	const files = [entry.chatArchivePath, entry.chatPath].filter(
		(fp): fp is string => Boolean(fp && existsSync(fp)),
	);
	for (const fp of files) {
		try {
			const raw = readFileSync(fp, "utf8");
			for (const line of parseJsonl(raw)) {
				const obj = objectOrEmpty(line);
				if (Object.keys(obj).length === 0) continue;
				const id = textOrNull(obj.id);
				if (id) {
					if (seenIds.has(id)) continue;
					seenIds.add(id);
				}
				rows.push(obj);
			}
		} catch {
			// ignore
		}
	}
	return rows;
}

function buildMuxTranscript(entry: MuxSessionEntry): TranscriptSession | null {
	const rows = readMuxTranscriptRows(entry);
	const startedAtMs = timestampMs(entry.startedAt);
	const title = entry.isSubagent
		? formatMuxSubagentTitle({
				title: entry.title,
				subagentRole: entry.subagentRole,
				subagentType: entry.subagentType,
				sessionId: entry.sessionId,
			})
		: entry.title;

	const session = newSession(
		"mux",
		entry.sessionId,
		entry.cwd,
		startedAtMs,
		title ?? undefined,
		{
			isSubagent: entry.isSubagent,
			parentSessionId: entry.parentSessionId,
			subagentRole: entry.subagentRole,
			subagentType: entry.subagentType,
		},
	);

	let turnIndex = 0;
	let currentTurnId = "turn-0";
	let seq = 0;

	for (const msg of rows) {
		const role = textOrNull(msg.role);
		if (role !== "user" && role !== "assistant") continue;

		const meta = objectOrEmpty(msg.metadata);
		const ts =
			timestampMs(meta.timestamp ?? msg.timestamp ?? msg.createdAt) ??
			startedAtMs;

		const parts = Array.isArray(msg.parts) ? msg.parts : [];

		if (role === "user") {
			const textFromParts = parts
				.map((p) => {
					const po = objectOrEmpty(p);
					return textOrNull(po.type) === "text"
						? (textOrNull(po.text) ?? "")
						: "";
				})
				.join("\n")
				.trim();
			const rawText = textFromParts || textOrNull(msg.content) || "";
			const cleaned = cleanUserMessage("mux", rawText);
			if (!cleaned) continue;
			if (!session.title) session.title = cleaned.slice(0, 80);
			turnIndex += 1;
			currentTurnId = `turn-${turnIndex}`;
			addItem(session, {
				id: textOrNull(msg.id) ?? `user-${++seq}`,
				turnId: currentTurnId,
				role: "user",
				kind: "message",
				phase: "final",
				text: cleaned,
				timestamp: ts,
			});
			continue;
		}

		// assistant
		if (turnIndex === 0) {
			turnIndex = 1;
			currentTurnId = "turn-1";
		}

		let hasToolCalls = false;
		const textParts: string[] = [];

		for (const rawPart of parts) {
			const part = objectOrEmpty(rawPart);
			const pType = textOrNull(part.type);
			if (pType === "reasoning") {
				const text = textOrNull(part.text);
				if (text?.trim()) {
					addItem(session, {
						id: `reasoning-${++seq}`,
						turnId: currentTurnId,
						role: "assistant",
						kind: "reasoning",
						phase: "intermediate",
						text,
						timestamp: ts,
					});
				}
			} else if (pType === "dynamic-tool") {
				hasToolCalls = true;
				const toolName = textOrNull(part.toolName ?? part.name) ?? "tool";
				const callId =
					textOrNull(part.toolCallId ?? part.callId) ?? `call-${++seq}`;
				const state = textOrNull(part.state);
				const status =
					state === "output-error" || state === "error" ? "error" : "completed";
				addToolCall(
					session,
					toolName,
					part.input ?? {},
					callId,
					currentTurnId,
					ts,
					status,
				);
				const output = part.output ?? part.errorText;
				if (output != null) {
					const outStr =
						typeof output === "string" ? output : JSON.stringify(output);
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
			} else if (pType === "text") {
				const text = textOrNull(part.text);
				if (text) textParts.push(text);
			}
		}

		const joinedText =
			textParts.join("\n").trim() || textOrNull(msg.content)?.trim() || "";
		if (joinedText) {
			addItem(session, {
				id: textOrNull(msg.id) ?? `assistant-${++seq}`,
				turnId: currentTurnId,
				role: "assistant",
				kind: "message",
				phase: hasToolCalls ? "intermediate" : "final",
				text: joinedText,
				timestamp: ts,
			});
		}
	}

	if (session.items.length === 0 && !session.title) return null;
	inferFinalMessages(session);
	return session;
}

export function readMuxSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const entry = findMuxEntry(paths, sessionId);
	if (!entry) return null;
	return buildMuxTranscript(entry);
}

export function readMuxTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const entries = discoverMuxEntries(paths);
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const entry of entries) {
		if (
			targetFiles &&
			!targetFiles.has(entry.filePath) &&
			!targetFiles.has(entry.sessionDir) &&
			!(entry.usagePath && targetFiles.has(entry.usagePath))
		) {
			continue;
		}
		try {
			const built = buildMuxTranscript(entry);
			if (built) sessions.push(built);
		} catch (err) {
			warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return {
		harness: "mux",
		available: isMuxAvailable(paths),
		sessions,
		warnings,
	};
}
