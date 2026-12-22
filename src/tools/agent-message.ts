import type { TranscriptItem } from "../types";
import { parseInput, strField, type ToolCallLike } from "./pairing";

export interface AgentMessageInfo {
	toolName: string;
	kind: "message" | "dispatch";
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

const AGENT_DISPATCH_TOOL_NAMES = new Set([
	"invoke_subagent",
	"invokesubagent",
	"spawn_agent",
	"spawnagent",
	"delegate_task",
	"delegatetask",
	"invoke_agent",
	"invokeagent",
	"sessions_spawn",
	"sessionsspawn",
	"new_task",
	"newtask",
	"subagent",
	"agent",
	"task",
	"swarm",
]);

const FERNET_CIPHERTEXT_RE = /^gAAAAA[A-Za-z0-9_-]{20,}$/u;

const DIRECT_RECIPIENT_KEYS = [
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

const DISPATCH_RECIPIENT_KEYS = [
	"Role",
	"role",
	"task_name",
	"name",
	"subagent_type",
	"agent_type",
	"TypeName",
	"type",
	"Recipient",
	"recipient",
	"to",
	"target",
	"agent_id",
	"agentId",
	"id",
] as const;

const BODY_KEYS = [
	"Message",
	"message",
	"Prompt",
	"prompt",
	"brief",
	"text",
	"content",
	"report",
	"body",
	"input",
	"instruction",
	"task",
] as const;

const SUMMARY_KEYS = [
	"summary",
	"toolSummary",
	"title",
	"subject",
	"description",
] as const;

function normalizeToolName(rawName: string | null | undefined): string {
	if (!rawName) return "";
	return rawName
		.trim()
		.toLowerCase()
		.replaceAll(/[\s-]+/gu, "_");
}

export function isAgentMessageToolName(
	rawName: string | null | undefined,
): boolean {
	const normalized = normalizeToolName(rawName);
	return normalized.length > 0 && AGENT_MESSAGE_TOOL_NAMES.has(normalized);
}

export function isAgentDispatchToolName(
	rawName: string | null | undefined,
): boolean {
	const normalized = normalizeToolName(rawName);
	return normalized.length > 0 && AGENT_DISPATCH_TOOL_NAMES.has(normalized);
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

function extractBatchSubagents(
	subagents: unknown,
): { recipient?: string; body: string } | null {
	if (!Array.isArray(subagents) || subagents.length === 0) return null;
	const entries: Array<{ label?: string; body: string }> = [];
	for (const raw of subagents) {
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
		const rec = raw as Record<string, unknown>;
		const label =
			strField(rec, null, ["Role", "role", "TypeName", "type", "name"]) ??
			undefined;
		const body = strField(rec, null, [
			"Prompt",
			"prompt",
			"message",
			"Message",
			"brief",
			"task",
		]);
		if (!body || FERNET_CIPHERTEXT_RE.test(body)) continue;
		entries.push({ label, body });
	}
	if (entries.length === 0) return null;
	if (entries.length === 1) {
		const single = entries[0] as { label?: string; body: string };
		return {
			...(single.label ? { recipient: single.label } : {}),
			body: single.body,
		};
	}
	const combined = entries
		.map((entry, idx) =>
			entry.label
				? `### ${entry.label}\n\n${entry.body}`
				: `### Subagent ${idx + 1}\n\n${entry.body}`,
		)
		.join("\n\n");
	return { body: combined };
}

export function extractAgentMessage(
	call: ToolCallLike,
): AgentMessageInfo | null {
	const normalized = normalizeToolName(call.name);
	const isDirect =
		normalized.length > 0 && AGENT_MESSAGE_TOOL_NAMES.has(normalized);
	const isDispatch =
		!isDirect &&
		normalized.length > 0 &&
		AGENT_DISPATCH_TOOL_NAMES.has(normalized);
	if (!isDirect && !isDispatch) return null;

	const { obj, rawText } = parseInput(call.input);

	if (normalized === "swarm") {
		const action = strField(obj, rawText, ["action"]);
		if (action && action.toLowerCase() !== "add") {
			return null;
		}
	}

	const recipientKeys = isDirect
		? DIRECT_RECIPIENT_KEYS
		: DISPATCH_RECIPIENT_KEYS;
	let recipient = strField(obj, rawText, recipientKeys) ?? undefined;

	let body: string | null = null;
	if (isDispatch && obj?.Subagents) {
		const batch = extractBatchSubagents(obj.Subagents);
		if (batch) {
			recipient ??= batch.recipient;
			body = batch.body;
		}
	}
	if (!body) {
		body = strField(obj, rawText, BODY_KEYS);
	}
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
		kind: isDirect ? "message" : "dispatch",
		...(recipient ? { recipient } : {}),
		body,
		...(summary ? { summary } : {}),
	};
}

export function isIncomingAgentMessageItem(
	item: Pick<TranscriptItem, "kind" | "name" | "text">,
): boolean {
	return (
		item.kind === "other" &&
		item.name === "agent_message" &&
		Boolean(item.text?.trim())
	);
}

export function isAgentMessageItem(
	item: Pick<TranscriptItem, "kind" | "name" | "input" | "text">,
): boolean {
	return (
		(item.kind === "tool_call" && extractAgentMessage(item) !== null) ||
		isIncomingAgentMessageItem(item)
	);
}
