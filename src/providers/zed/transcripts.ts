import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase } from "../../platform/sqlite";
import {
	addItem,
	addToolCall,
	inferFinalMessages,
	newSession,
} from "../../transcripts/shared";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import { objectOrEmpty, textOrNull } from "../../util";
import {
	decodeZedThreadRow,
	getZedDbPaths,
	queryZedThreadRows,
	type ZedDecodedThread,
} from "./discovery";

function walkZedValues(
	value: unknown,
	visit: (obj: Record<string, unknown>) => void,
): void {
	if (Array.isArray(value)) {
		for (const item of value) walkZedValues(item, visit);
		return;
	}
	if (typeof value === "object" && value !== null) {
		const obj = value as Record<string, unknown>;
		visit(obj);
		for (const child of Object.values(obj)) {
			walkZedValues(child, visit);
		}
	}
}

function extractZedText(value: unknown): string {
	if (typeof value === "string") return value.trim();
	const parts: string[] = [];
	walkZedValues(value, (obj) => {
		if (typeof obj.Text === "string" && obj.Text.trim()) {
			parts.push(obj.Text.trim());
			return;
		}
		if (typeof obj.Text === "object" && obj.Text !== null) {
			const nested = textOrNull((obj.Text as Record<string, unknown>).text);
			if (nested?.trim()) parts.push(nested.trim());
		}
	});
	return parts.join("\n").trim();
}

function extractZedThinking(value: unknown): string {
	const parts: string[] = [];
	walkZedValues(value, (obj) => {
		const thinking = objectOrEmpty(obj.Thinking);
		const text = textOrNull(thinking.text);
		if (text?.trim()) parts.push(text.trim());
	});
	return parts.join("\n\n").trim();
}

function extractZedToolUses(
	value: unknown,
): Array<{ id: string | null; name: string; input: unknown }> {
	const calls: Array<{ id: string | null; name: string; input: unknown }> = [];
	walkZedValues(value, (obj) => {
		const toolUse = obj.ToolUse;
		if (typeof toolUse !== "object" || toolUse === null) return;
		const tu = toolUse as Record<string, unknown>;
		const name = textOrNull(tu.name)?.trim();
		if (!name) return;
		const id = textOrNull(tu.id);
		const input = tu.input !== undefined ? tu.input : tu.raw_input;
		calls.push({ id, name, input });
	});
	return calls;
}

function extractZedToolResultOutput(entry: unknown): unknown {
	if (typeof entry !== "object" || entry === null) return entry;
	const obj = entry as Record<string, unknown>;
	if (typeof obj.output === "string" && obj.output.length > 0) {
		return obj.output;
	}
	if (obj.content !== undefined) {
		const txt = extractZedText(obj.content);
		if (txt) return txt;
		return obj.content;
	}
	return entry;
}

function buildZedTranscriptSession(
	decoded: ZedDecodedThread,
): TranscriptSession {
	const { row, doc, cwd, startedAt, updatedAt, title } = decoded;
	const session = newSession(
		"zed",
		row.id,
		cwd,
		startedAt,
		title ?? undefined,
		decoded.isSubagent
			? {
					isSubagent: true,
					parentSessionId: decoded.parentSessionId,
					subagentRole: decoded.subagentRole,
					subagentType: "subagent",
				}
			: undefined,
	);

	const rawMessages = Array.isArray(doc.messages) ? doc.messages : [];
	let turn = 0;

	for (let idx = 0; idx < rawMessages.length; idx++) {
		const entry = objectOrEmpty(rawMessages[idx]);
		if (entry.User !== undefined) {
			turn += 1;
			const userObj = objectOrEmpty(entry.User);
			const content =
				userObj.content !== undefined ? userObj.content : entry.User;
			const text = extractZedText(content);
			if (text) {
				if (!session.title) {
					session.title = text.slice(0, 100);
				}
				addItem(session, {
					id: textOrNull(userObj.id) ?? `${row.id}:user-${idx}`,
					turnId: String(turn),
					role: "user",
					kind: "message",
					phase: "unknown",
					text,
					timestamp: updatedAt ?? startedAt,
				});
			}
			continue;
		}

		if (entry.Agent !== undefined) {
			const turnId = String(Math.max(1, turn));
			const agentObj = objectOrEmpty(entry.Agent);
			const content =
				agentObj.content !== undefined ? agentObj.content : entry.Agent;
			const thinking = extractZedThinking(content);
			if (thinking) {
				addItem(session, {
					id: `${row.id}:reasoning-${idx}`,
					turnId,
					role: "assistant",
					kind: "reasoning",
					phase: "intermediate",
					text: thinking,
					timestamp: updatedAt ?? startedAt,
				});
			}

			const text = extractZedText(content);
			if (text) {
				addItem(session, {
					id: `${row.id}:agent-${idx}`,
					turnId,
					role: "assistant",
					kind: "message",
					phase: "unknown",
					text,
					timestamp: updatedAt ?? startedAt,
				});
			}

			const toolUses = extractZedToolUses(content);
			const toolResultsMap = objectOrEmpty(agentObj.tool_results);
			for (let tIdx = 0; tIdx < toolUses.length; tIdx++) {
				const tu = toolUses[tIdx];
				if (!tu) continue;
				const callId = tu.id ?? `${row.id}:tool-${idx}-${tIdx}`;
				addToolCall(
					session,
					tu.name,
					tu.input,
					callId,
					turnId,
					updatedAt ?? startedAt,
				);
				if (tu.id && toolResultsMap[tu.id] !== undefined) {
					const out = extractZedToolResultOutput(toolResultsMap[tu.id]);
					addItem(session, {
						id: `${row.id}:tool-res-${idx}-${tIdx}`,
						turnId,
						role: "tool",
						kind: "tool_result",
						phase: "intermediate",
						name: tu.name,
						output: out,
						text: typeof out === "string" ? out : undefined,
						toolCallId: callId,
						timestamp: updatedAt ?? startedAt,
					});
				}
			}
		}
	}

	inferFinalMessages(session);
	return session;
}

export function readZedSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	for (const dbPath of getZedDbPaths(paths)) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const rows = queryZedThreadRows(handle.db, sessionId);
				for (const row of rows) {
					const decoded = decodeZedThreadRow(row);
					if (!decoded) continue;
					return buildZedTranscriptSession(decoded);
				}
			} finally {
				handle.close();
			}
		} catch {
			// Continue to next candidate DB path.
		}
	}
	return null;
}

export function readZedTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const dbPaths =
		targetFiles && targetFiles.size > 0
			? [...targetFiles]
			: getZedDbPaths(paths);
	const result: TranscriptReadResult = {
		harness: "zed",
		available: dbPaths.length > 0,
		sessions: [],
		warnings: [],
	};
	if (!result.available) return result;

	const seen = new Set<string>();
	for (const dbPath of dbPaths) {
		try {
			const handle = openSafeReadonlyDatabase(dbPath);
			try {
				const rows = queryZedThreadRows(handle.db);
				for (const row of rows) {
					if (seen.has(row.id)) continue;
					const decoded = decodeZedThreadRow(row);
					if (!decoded) continue;
					seen.add(row.id);
					result.sessions.push(buildZedTranscriptSession(decoded));
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			result.warnings.push(`Zed: failed to read ${dbPath} (${String(error)})`);
		}
	}
	return result;
}
