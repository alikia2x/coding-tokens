import type { TranscriptItem } from "../types";
import { parseInput, strField, type ToolCallLike } from "./pairing";

export interface AgentMessageInfo {
	toolName: string;
	recipient?: string;
	body: string;
	summary?: string;
}

const AGENT_MESSAGE_TOOL_NAMES = new Set([
	"send_message",
	"sendmessage",
	"post_message",
	"postmessage",
	"send_input",
	"sendinput",
	"agent_report",
	"agentreport",
	"followup_task",
	"followuptask",
	"message_agent",
	"messageagent",
	"reply_to_agent",
	"replytoagent",
	"report_to_parent",
	"reporttoparent",
	"send_agent_message",
	"sendagentmessage",
	"broadcast_message",
	"broadcastmessage",
	"send_to_agent",
	"sendtoagent",
	"notify_parent",
	"notifyparent",
	"agent_message",
	"agentmessage",
	"subagent_message",
	"subagentmessage",
]);

const FERNET_CIPHERTEXT_RE = /^gAAAAA[A-Za-z0-9_-]{20,}$/u;

const RECIPIENT_KEYS = [
	"Recipient",
	"recipient",
	"to",
	"target",
	"agent_id",
	"agentId",
	"conversationId",
	"conversation_id",
	"thread_id",
	"threadId",
	"id",
	"channel",
	"name",
] as const;

const BODY_KEYS = [
	"Message",
	"message",
	"text",
	"content",
	"report",
	"body",
	"Prompt",
	"prompt",
	"input",
	"instruction",
	"brief",
] as const;

const SUMMARY_KEYS = ["summary", "toolSummary", "title", "subject"] as const;

export function isAgentMessageToolName(
	rawName: string | null | undefined,
): boolean {
	if (!rawName) return false;
	const normalized = rawName
		.trim()
		.toLowerCase()
		.replaceAll(/[\s-]+/gu, "_");
	return AGENT_MESSAGE_TOOL_NAMES.has(normalized);
}

function extractItemsArrayBody(items: unknown): string | null {
	if (!Array.isArray(items)) return null;
	const parts: string[] = [];
	for (const entry of items) {
		if (typeof entry === "string" && entry.trim()) {
			parts.push(entry.trim());
		} else if (
			entry &&
			typeof entry === "object" &&
			!Array.isArray(entry) &&
			typeof (entry as Record<string, unknown>).text === "string"
		) {
			const text = ((entry as Record<string, unknown>).text as string).trim();
			if (text) parts.push(text);
		}
	}
	return parts.length > 0 ? parts.join("\n") : null;
}

export function extractAgentMessage(
	call: ToolCallLike,
): AgentMessageInfo | null {
	if (!isAgentMessageToolName(call.name)) return null;
	const { obj, rawText } = parseInput(call.input);
	const recipient = strField(obj, rawText, RECIPIENT_KEYS) ?? undefined;

	let body = strField(obj, rawText, BODY_KEYS);
	if (!body) {
		body = extractItemsArrayBody(obj?.items);
	}
	if (!body && rawText && !rawText.trimStart().startsWith("{")) {
		body = rawText.trim();
	}
	if (!body || FERNET_CIPHERTEXT_RE.test(body)) {
		return null;
	}

	const rawSummary = strField(obj, rawText, SUMMARY_KEYS);
	const summary = rawSummary && rawSummary !== body ? rawSummary : undefined;

	return {
		toolName: (call.name as string).trim(),
		...(recipient ? { recipient } : {}),
		body,
		...(summary ? { summary } : {}),
	};
}

export function isAgentMessageItem(
	item: Pick<TranscriptItem, "kind" | "name" | "input">,
): boolean {
	return item.kind === "tool_call" && extractAgentMessage(item) !== null;
}
