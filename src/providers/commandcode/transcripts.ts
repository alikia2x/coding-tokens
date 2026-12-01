import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	addItem,
	addToolCall,
	cleanUserMessage,
	contentBlocks,
	inferFinalMessages,
	isReasoningType,
	newSession,
	readJsonlFile,
	textFromContent,
	typeOf,
} from "../../transcripts/shared";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import {
	normalizedCwd,
	objectOrEmpty,
	parseJsonl,
	textOrNull,
	timestampMs,
} from "../../util";
import {
	getCommandCodeProjectsRoot,
	getCommandCodeSessionFiles,
} from "./discovery";

export function readCommandCodeTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const projectsRoot = getCommandCodeProjectsRoot(paths);
	const result: TranscriptReadResult = {
		harness: "commandcode",
		available: existsSync(projectsRoot),
		sessions: [],
		warnings: [],
	};
	const files = getCommandCodeSessionFiles(paths).filter(
		(filePath) => !targetFiles || targetFiles.has(filePath),
	);
	for (const filePath of files) {
		try {
			const rows = readJsonlFile(filePath).map(objectOrEmpty);
			const header = rows.find((row) => row.type === "session");
			if (!header) continue;
			const sessionId =
				textOrNull(header.id) ?? path.basename(filePath, ".jsonl");
			let metadata: Record<string, unknown> = {};
			try {
				metadata = objectOrEmpty(
					JSON.parse(
						readFileSync(filePath.replace(/\.jsonl$/u, ".meta.json"), "utf8"),
					),
				);
			} catch {
				// Older Command Code sessions may not have a metadata sidecar.
			}
			const sessionInfo = rows.find((row) => row.type === "session_info");
			const parentSessionId =
				textOrNull(header.parentSessionId) ??
				textOrNull(header.parent_session_id) ??
				textOrNull(metadata.parentSessionId) ??
				textOrNull(metadata.parent_session_id);
			const isSubagent =
				header.isSubagent === true ||
				header.origin === "subagent" ||
				metadata.isSubagent === true ||
				metadata.origin === "subagent" ||
				Boolean(parentSessionId);
			const subagentRole = isSubagent
				? (textOrNull(header.subagentRole) ??
					textOrNull(header.subagent_role) ??
					textOrNull(metadata.subagentRole) ??
					textOrNull(metadata.subagent_role))
				: null;
			const subagentType = isSubagent
				? (textOrNull(header.subagentType) ??
					textOrNull(header.subagent_type) ??
					textOrNull(metadata.subagentType) ??
					textOrNull(metadata.subagent_type) ??
					"subagent")
				: null;
			const session = newSession(
				"commandcode",
				sessionId,
				normalizedCwd(header.cwd) ??
					`Unknown directory (${path.basename(path.dirname(filePath))})`,
				timestampMs(header.timestamp),
				textOrNull(metadata.title) ??
					textOrNull(objectOrEmpty(sessionInfo).name) ??
					textOrNull(header.title) ??
					undefined,
				isSubagent
					? {
							isSubagent: true,
							...(parentSessionId ? { parentSessionId } : {}),
							...(subagentRole ? { subagentRole } : {}),
							...(subagentType ? { subagentType } : {}),
						}
					: undefined,
			);
			let turn = 0;
			for (const [index, row] of rows.entries()) {
				if (row.type !== "message") continue;
				const message = objectOrEmpty(row.message);
				const role = textOrNull(message.role);
				const blocks = contentBlocks(message.content);
				const hasToolResult = blocks.some(
					(block) => typeOf(block) === "tool_result",
				);
				const text = textFromContent(message.content);
				if (role === "user" && text && !hasToolResult) turn += 1;
				const turnId = String(turn);
				const timestamp = timestampMs(row.timestamp);
				if (role === "user") {
					for (const block of blocks) {
						if (typeOf(block) !== "tool_result") continue;
						const output = block.content ?? block;
						addItem(session, {
							id: `tool-result-${textOrNull(block.tool_use_id) ?? index}`,
							turnId,
							role: "tool",
							kind: "tool_result",
							phase: "intermediate",
							text: textFromContent(output),
							output,
							toolCallId: textOrNull(block.tool_use_id) ?? undefined,
							status: block.is_error === true ? "error" : "completed",
							timestamp,
						});
					}
					const userText = cleanUserMessage("commandcode", text);
					if (userText && !hasToolResult)
						addItem(session, {
							id: textOrNull(row.id) ?? `user-${index}`,
							turnId,
							role: "user",
							kind: "message",
							phase: "unknown",
							text: userText,
							timestamp,
						});
					continue;
				}
				if (role === "assistant") {
					const msgId = textOrNull(row.id) ?? `assistant-${index}`;
					for (const [blockIdx, block] of blocks.entries()) {
						if (!isReasoningType(typeOf(block))) continue;
						const reasoningText = (
							textOrNull(block.thinking) ??
							textOrNull(block.text) ??
							textOrNull(block.reasoning)
						)?.trim();
						if (!reasoningText) continue;
						addItem(session, {
							id: `${msgId}-thinking-${blockIdx}`,
							turnId,
							role: "assistant",
							kind: "reasoning",
							phase: "intermediate",
							text: reasoningText,
							timestamp,
						});
					}
					const toolBlocks = blocks.filter(
						(block) => typeOf(block) === "tool_use",
					);
					const assistantText = textFromContent(blocks);
					if (assistantText)
						addItem(session, {
							id: msgId,
							usageId: textOrNull(row.id) ?? undefined,
							turnId,
							role: "assistant",
							kind: "message",
							phase: toolBlocks.length > 0 ? "intermediate" : "unknown",
							text: assistantText,
							timestamp,
						});
					for (const block of toolBlocks) {
						const name = textOrNull(block.name) ?? "tool";
						addToolCall(
							session,
							name,
							block.input,
							textOrNull(block.id),
							turnId,
							timestamp,
						);
					}
				}
			}
			inferFinalMessages(session);
			result.sessions.push(session);
		} catch (error) {
			result.warnings.push(
				`Command Code: failed to read ${filePath} (${String(error)})`,
			);
		}
	}
	return result;
}

export function readCommandCodeSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const files = getCommandCodeSessionFiles(paths);
	let target = files.find((f) => path.basename(f, ".jsonl") === sessionId);
	if (!target) {
		target = files.find((f) => {
			try {
				const rows = parseJsonl(readFileSync(f, "utf8"));
				const header = rows
					.map(objectOrEmpty)
					.find((row) => row.type === "session");
				return header ? textOrNull(header.id) === sessionId : false;
			} catch {
				return false;
			}
		});
	}
	if (!target) return null;
	const result = readCommandCodeTranscriptsSync(paths, new Set([target]));
	return result.sessions.find((s) => s.sessionId === sessionId) ?? null;
}
