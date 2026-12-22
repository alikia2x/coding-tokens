import type {
	DetailItem,
	HarnessName,
	LinkedSessionSummary,
	ToolDiffInfo,
	ToolOperation,
	ToolSubagentRef,
	ToolTodoItem,
	ToolVerb,
} from "@shared/types";
import { cn } from "cn";
import {
	ArrowUpRight,
	Bot,
	Code2,
	FilePenLine,
	FileSearch,
	FileText,
	Folder,
	Globe,
	ListChecks,
	ListTodo,
	MessageCircleQuestion,
	PanelRightOpen,
	Plug,
	Search,
	Send,
	Sparkles,
	Terminal,
	Wrench,
} from "lucide-react";
import { CodeViewer } from "~/components/code/code-viewer";
import { DiffViewer } from "~/components/code/diff-viewer";
import { SearchMatchesViewer } from "~/components/code/search-matches-viewer";
import { TerminalViewer } from "~/components/code/terminal-viewer";
import { TodoChecklist } from "~/components/code/todo-checklist";
import { ChatMarkdown } from "~/components/markdown/chat-markdown";
import { useInspectorPushHistory } from "~/components/sessions/inspector-context";
import {
	formatCost,
	formatLatency,
	formatNumber,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { type TranslationKey, useT } from "~/lib/i18n";
import { type InspectedTarget, useAppStore } from "~/lib/store";

export const VERB_LABEL_KEYS: Partial<Record<ToolVerb, TranslationKey>> = {
	read: "tool.action.read",
	search: "tool.action.search",
	find: "tool.action.find",
	list: "tool.action.list",
	edit: "tool.action.edit",
	write: "tool.action.write",
	command: "tool.action.command",
	webSearch: "tool.action.webSearch",
	fetchUrl: "tool.action.fetchUrl",
	openPage: "tool.action.openPage",
	skill: "tool.action.skill",
	subagent: "tool.action.subagent",
	mcp: "tool.action.mcp",
	todo: "tool.action.todo",
	question: "tool.action.question",
	plan: "tool.action.plan",
};

const FILE_VERBS = new Set<ToolVerb>(["read", "edit", "write", "list"]);

export function IconForVerb({ verb }: { verb: ToolVerb }) {
	const cls = "size-3.5 shrink-0 text-muted-foreground/65";
	switch (verb) {
		case "read":
			return <FileText className={cls} />;
		case "search":
			return <Search className={cls} />;
		case "find":
			return <FileSearch className={cls} />;
		case "list":
			return <Folder className={cls} />;
		case "edit":
		case "write":
			return <FilePenLine className={cls} />;
		case "command":
			return <Terminal className={cls} />;
		case "webSearch":
		case "fetchUrl":
		case "openPage":
			return <Globe className={cls} />;
		case "skill":
			return <Sparkles className={cls} />;
		case "subagent":
			return <Bot className={cls} />;
		case "mcp":
			return <Plug className={cls} />;
		case "todo":
			return <ListTodo className={cls} />;
		case "question":
			return <MessageCircleQuestion className={cls} />;
		case "plan":
			return <ListChecks className={cls} />;
		default:
			return <Wrench className={cls} />;
	}
}

export interface ToolPair {
	call: DetailItem;
	result?: DetailItem;
	operations: ToolOperation[];
}

export type DetailKind = NonNullable<ToolOperation["detailKind"]>;

export interface ResolvedOperation {
	op: ToolOperation;
	detailKind: DetailKind;
	filePath?: string;
	lineRange?: string;
	startLine?: number;
	language?: string;
	diff?: ToolDiffInfo;
	contentPreview?: string;
	command?: string;
	cwd?: string;
	exitCode?: number;
	outputPreview?: string;
	query?: string;
	scope?: string;
	matchSummary?: string;
	todos?: ToolTodoItem[];
	subagent?: ToolSubagentRef;
	subagentHref?: string;
	matchedChild?: LinkedSessionSummary;
}

function normalizeForDisplayCompare(value: string): string {
	return value
		.replace(/\\/gu, "/")
		.replace(/\/+$/u, "")
		.replace(/^\/Users\/[^/]+(?=\/|$)/u, "~")
		.replace(/^\/home\/[^/]+(?=\/|$)/u, "~");
}

export function formatDisplayPath(
	rawPath: string,
	sessionCwd?: string | null,
): string {
	if (!rawPath) return rawPath;
	const normalized = normalizeForDisplayCompare(rawPath);
	if (sessionCwd) {
		const normalizedCwd = normalizeForDisplayCompare(sessionCwd);
		if (normalizedCwd && normalized === normalizedCwd) {
			return ".";
		}
		if (normalizedCwd && normalized.startsWith(`${normalizedCwd}/`)) {
			return normalized.slice(normalizedCwd.length + 1);
		}
	}
	return normalized;
}

export function formatCompactSubagentTitle(
	title: string,
	role?: string | null,
): string {
	if (!title) return title;
	const stripped = title.replace(/^(?:Subagent|Review)\s*:\s*/iu, "").trim();
	if (role && stripped.toLowerCase() === role.toLowerCase()) {
		return role;
	}
	return stripped || title;
}

export function formatCalmTarget(rawTarget: string): string {
	if (!rawTarget) return rawTarget;
	const collapsed = rawTarget.replace(/\s+/gu, " ").trim();
	if (collapsed.startsWith("{") && collapsed.endsWith("}")) {
		try {
			const parsed = JSON.parse(collapsed) as Record<string, unknown>;
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				const preferred = [
					"focus",
					"action",
					"name",
					"text",
					"command",
					"query",
					"path",
				]
					.map((k) => parsed[k])
					.find(
						(v): v is string => typeof v === "string" && v.trim().length > 0,
					);
				if (preferred) {
					return preferred.replace(/\s+/gu, " ").trim();
				}
			}
		} catch {}
	}
	return collapsed.replace(/^`([^`]+)`$/u, "$1");
}

export function splitPathSegments(path: string): {
	dir: string;
	base: string;
} {
	const normalized = path.replace(/\\/gu, "/");
	const idx = normalized.lastIndexOf("/");
	if (idx < 0) return { dir: "", base: normalized };
	return {
		dir: normalized.slice(0, idx + 1),
		base: normalized.slice(idx + 1),
	};
}

export function TwoTonePath({
	path,
	className,
	dirClassName,
	baseClassName,
}: {
	path: string;
	className?: string;
	dirClassName?: string;
	baseClassName?: string;
}) {
	const { dir, base } = splitPathSegments(path);
	return (
		<span
			className={cn(
				"inline-flex min-w-0 select-text items-baseline",
				className,
			)}
		>
			{dir ? (
				<span
					className={cn(
						"min-w-0 truncate font-mono text-[11px] text-muted-foreground/75",
						dirClassName,
					)}
				>
					{dir}
				</span>
			) : null}
			<span
				className={cn(
					"shrink-0 font-mono text-[11.5px] font-medium text-foreground",
					baseClassName,
				)}
			>
				{base}
			</span>
		</span>
	);
}

export function fallbackOperation(call: DetailItem): ToolOperation {
	const rawName = call.name ?? "tool";
	let verb: ToolVerb = "other";
	if (call.category === "command") verb = "command";
	else if (call.category === "read") verb = "read";
	else if (call.category === "write") verb = "edit";
	return { verb, rawName, target: "" };
}

export function pairChainItems(items: DetailItem[]): ToolPair[] {
	const pairs: ToolPair[] = [];
	for (const item of items) {
		if (item.kind === "tool_call") {
			pairs.push({
				call: item,
				operations: item.operations?.length
					? item.operations
					: [fallbackOperation(item)],
			});
			continue;
		}
		if (item.kind !== "tool_result") continue;
		const target = [...pairs]
			.reverse()
			.find(
				(pair) =>
					!pair.result &&
					(!item.toolCallId || pair.call.toolCallId === item.toolCallId),
			);
		if (target) {
			target.result = item;
		} else {
			pairs.push({
				call: item,
				result: item,
				operations: item.operations?.length
					? item.operations
					: [fallbackOperation(item)],
			});
		}
	}
	return pairs;
}

export function summarizeOperations(
	ops: ToolOperation[],
	pairCount: number,
	t: (key: TranslationKey, options?: Record<string, unknown>) => string,
): string {
	const hasRead = ops.some((op) => op.verb === "read" || op.verb === "list");
	const hasSearch = ops.some(
		(op) =>
			op.verb === "search" ||
			op.verb === "find" ||
			op.verb === "webSearch" ||
			op.verb === "openPage" ||
			op.verb === "fetchUrl",
	);
	const hasEdit = ops.some((op) => op.verb === "edit" || op.verb === "write");
	const hasCommand = ops.some((op) => op.verb === "command");

	const parts: string[] = [];
	if (hasRead) parts.push(t("tool.summary.read"));
	if (hasSearch) parts.push(t("tool.summary.searched"));
	if (hasEdit) parts.push(t("tool.summary.edited"));
	if (hasCommand) parts.push(t("tool.summary.commands"));
	if (!parts.length && ops.length > 0) parts.push(t("tool.summary.other"));

	const rawSummary = parts.join(", ");
	if (!rawSummary) {
		return t("count.calls", {
			count: pairCount,
			formatted: formatNumber(pairCount),
		});
	}
	return rawSummary.charAt(0).toUpperCase() + rawSummary.slice(1);
}

function inferDetailKind(verb: ToolVerb): DetailKind {
	switch (verb) {
		case "read":
		case "list":
			return "file_read";
		case "write":
			return "file_write";
		case "edit":
			return "file_edit";
		case "command":
			return "command";
		case "search":
		case "find":
			return "search";
		case "subagent":
			return "subagent";
		case "webSearch":
		case "fetchUrl":
		case "openPage":
			return "web";
		case "todo":
		case "plan":
			return "todo";
		case "mcp":
			return "mcp";
		default:
			return "other";
	}
}

export function parseInputObject(
	inputText: string | null,
): Record<string, unknown> | null {
	if (!inputText) return null;
	const trimmed = inputText.trim();
	if (!trimmed.startsWith("{")) return null;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {}
	return null;
}

function firstText(
	obj: Record<string, unknown> | null,
	keys: readonly string[],
): string | undefined {
	if (!obj) return undefined;
	for (const key of keys) {
		const value = obj[key];
		if (typeof value === "string" && value.trim()) return value;
	}
	return undefined;
}

function countLines(value: string): number {
	if (!value) return 0;
	return value.split(/\r?\n/u).length;
}

function fallbackDiffFromInput(
	verb: ToolVerb,
	obj: Record<string, unknown> | null,
): { diff?: ToolDiffInfo; contentPreview?: string } {
	if (!obj) return {};
	if (verb === "write") {
		const content = firstText(obj, ["CodeContent", "content", "text"]);
		if (!content) return {};
		return {
			diff: { added: countLines(content), removed: 0 },
			contentPreview: content,
		};
	}
	const target = firstText(obj, ["TargetContent", "old_string", "oldText"]);
	const replacement = firstText(obj, [
		"ReplacementContent",
		"new_string",
		"newText",
	]);
	if (target || replacement) {
		return {
			diff: {
				added: replacement ? countLines(replacement) : 0,
				removed: target ? countLines(target) : 0,
				targetPreview: target,
				replacementPreview: replacement,
			},
		};
	}
	return {};
}

function fallbackTodosFromInput(
	obj: Record<string, unknown> | null,
): ToolTodoItem[] | undefined {
	if (!obj) return undefined;
	const rawList = obj.todos ?? obj.plan;
	if (!Array.isArray(rawList)) return undefined;
	const items: ToolTodoItem[] = [];
	for (const entry of rawList) {
		if (!entry || typeof entry !== "object") continue;
		const record = entry as Record<string, unknown>;
		const content =
			typeof record.content === "string"
				? record.content
				: typeof record.step === "string"
					? record.step
					: "";
		if (!content) continue;
		const statusRaw =
			typeof record.status === "string" ? record.status : "pending";
		const status: ToolTodoItem["status"] =
			statusRaw === "completed" ||
			statusRaw === "in_progress" ||
			statusRaw === "cancelled"
				? statusRaw
				: "pending";
		items.push({
			id: typeof record.id === "string" ? record.id : undefined,
			content,
			status,
			priority:
				typeof record.priority === "string" ? record.priority : undefined,
		});
	}
	return items.length > 0 ? items : undefined;
}

function resolveMatchedChild(
	subagent: ToolSubagentRef | undefined,
	op: ToolOperation,
	childSessions?: LinkedSessionSummary[],
): LinkedSessionSummary | undefined {
	if (!childSessions?.length) return undefined;
	if (subagent?.sessionId) {
		const exact = childSessions.find(
			(child) => child.sessionId === subagent.sessionId,
		);
		if (exact) return exact;
	}
	if (op.verb !== "subagent") return undefined;
	const target = op.target.trim();
	if (!target) return undefined;
	const byId = childSessions.find((child) => child.sessionId === target);
	if (byId) return byId;
	const titleMatches = childSessions.filter(
		(child) => child.title === target || child.subagentRole === target,
	);
	if (titleMatches.length === 1) return titleMatches[0];
	return undefined;
}

function resolveSubagentHref(
	subagent: ToolSubagentRef | undefined,
	matchedChild: LinkedSessionSummary | undefined,
	harness?: HarnessName,
): string | undefined {
	if (matchedChild) {
		return `/sessions/${matchedChild.harness}/${encodeURIComponent(matchedChild.sessionId)}`;
	}
	if (subagent?.sessionId) {
		const targetHarness = subagent.harness ?? harness;
		if (targetHarness) {
			return `/sessions/${targetHarness}/${encodeURIComponent(subagent.sessionId)}`;
		}
		return `/sessions/${encodeURIComponent(subagent.sessionId)}`;
	}
	return undefined;
}

export function resolveOperation(
	op: ToolOperation,
	inputObj: Record<string, unknown> | null,
	outputText: string | null,
	harness?: HarnessName,
	childSessions?: LinkedSessionSummary[],
): ResolvedOperation {
	const detailKind = op.detailKind ?? inferDetailKind(op.verb);
	const filePath = op.filePath ?? op.fullTarget ?? (op.target || undefined);
	const rawLineRange =
		op.lineRange ?? (op.meta?.startsWith("#L") ? op.meta.slice(1) : undefined);

	let diff = op.diff;
	let contentPreview = op.contentPreview;
	if (!diff && (detailKind === "file_edit" || detailKind === "file_write")) {
		const fallback = fallbackDiffFromInput(op.verb, inputObj);
		diff = fallback.diff;
		contentPreview = contentPreview ?? fallback.contentPreview;
	}
	if (!contentPreview && detailKind === "file_read" && outputText) {
		contentPreview = outputText;
	}

	const command =
		op.command ??
		(detailKind === "command" ? (op.fullTarget ?? op.target) : undefined);
	const cwd =
		op.cwd ??
		(detailKind === "command"
			? firstText(inputObj, ["Cwd", "cwd", "workdir", "working_directory"])
			: undefined);
	let exitCode = op.exitCode;
	if (exitCode === undefined && detailKind === "command" && op.errorBadge) {
		const match = op.errorBadge.match(/exit\s+(\d+)/iu);
		if (match?.[1]) exitCode = Number(match[1]);
	}

	const query =
		op.query ?? (detailKind === "search" ? op.target || undefined : undefined);
	const scope =
		op.scope ??
		(detailKind === "search" ? (op.meta ?? op.fullTarget) : undefined);

	let subagent = op.subagent;
	if (detailKind === "subagent" && !subagent) {
		const role = firstText(inputObj, ["Role", "role", "subagent_type"]);
		const type = firstText(inputObj, ["TypeName", "agent_type"]);
		const prompt = firstText(inputObj, ["Prompt", "prompt", "message"]);
		if (role || type || prompt) {
			subagent = { role, type, prompt };
		}
	}

	const matchedChild = resolveMatchedChild(subagent, op, childSessions);
	const subagentHref = resolveSubagentHref(subagent, matchedChild, harness);
	const outputPreview = op.outputPreview ?? outputText ?? undefined;
	const todos =
		op.todos ??
		(detailKind === "todo" ? fallbackTodosFromInput(inputObj) : undefined);

	return {
		op,
		detailKind,
		filePath,
		lineRange: rawLineRange,
		startLine: op.startLine,
		language: op.language,
		diff,
		contentPreview,
		command,
		cwd,
		exitCode,
		outputPreview,
		query,
		scope,
		matchSummary: op.matchSummary,
		todos,
		subagent,
		subagentHref,
		matchedChild,
	};
}

export function buildSubagentInspectedTarget(
	resolved: ResolvedOperation,
	harness?: HarnessName,
	cwd?: string | null,
): Extract<InspectedTarget, { kind: "subagent" }> | null {
	if (resolved.matchedChild) {
		const child = resolved.matchedChild;
		return {
			kind: "subagent",
			id: `subagent:${child.sessionId}`,
			harness: child.harness ?? harness,
			childSession: child,
			cwd,
		};
	}
	if (resolved.subagent?.sessionId) {
		const resolvedHarness = resolved.subagent.harness ?? harness ?? "codex";
		const childSession: LinkedSessionSummary = {
			key: `${resolvedHarness}:${resolved.subagent.sessionId}`,
			harness: resolvedHarness,
			sessionId: resolved.subagent.sessionId,
			title:
				resolved.subagent.title ??
				resolved.subagent.role ??
				resolved.subagent.sessionId,
			isSubagent: true,
			isReview: false,
			subagentRole: resolved.subagent.role ?? null,
			subagentType: resolved.subagent.type ?? null,
			startedAt: null,
			lastActivityAt: null,
			totals: {
				sessions: 1,
				messages: 0,
				requests: 0,
				inputTokens: 0,
				outputTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				reasoningTokens: 0,
				costUsd: 0,
				estimatedRequests: 0,
				unpricedRequests: 0,
			},
			hasTranscript: true,
		};
		return {
			kind: "subagent",
			id: `subagent:${childSession.sessionId}`,
			harness: resolvedHarness,
			childSession,
			cwd,
		};
	}
	return null;
}

export function ToolRowLine({
	resolved,
	durationMs,
	sessionCwd,
}: {
	resolved: ResolvedOperation;
	durationMs?: number | null;
	sessionCwd?: string | null;
}) {
	const t = useT();
	const {
		op,
		detailKind,
		filePath,
		lineRange,
		diff,
		exitCode,
		subagent,
		matchedChild,
	} = resolved;
	const labelKey = VERB_LABEL_KEYS[op.verb];
	const isAgentMessage =
		detailKind === "subagent" && Boolean(subagent?.isMessage);
	const actionLabel = isAgentMessage
		? t("tool.action.agentMessage")
		: labelKey
			? t(labelKey)
			: op.rawName;
	const isFile = FILE_VERBS.has(op.verb);
	const hasDuration = Boolean(durationMs && durationMs >= 1000);
	const subagentRole =
		detailKind === "subagent" && !isAgentMessage
			? (matchedChild?.subagentRole ??
				matchedChild?.subagentType ??
				subagent?.role ??
				subagent?.type)
			: undefined;
	const rawTarget =
		detailKind === "subagent"
			? isAgentMessage
				? (matchedChild?.title ??
					subagent?.title ??
					subagent?.recipient ??
					op.target)
				: (matchedChild?.title ??
					subagent?.title ??
					subagent?.role ??
					op.target)
			: isFile && filePath
				? filePath
				: op.target;
	const displayTarget =
		detailKind === "subagent"
			? formatCompactSubagentTitle(rawTarget, subagentRole)
			: isFile
				? formatDisplayPath(rawTarget, sessionCwd)
				: formatCalmTarget(rawTarget);
	const showTargetText =
		Boolean(displayTarget) &&
		!(
			detailKind === "subagent" &&
			subagentRole &&
			displayTarget.toLowerCase() === subagentRole.toLowerCase()
		);
	const displayMeta =
		op.meta && detailKind !== "file_read"
			? formatDisplayPath(op.meta, sessionCwd)
			: op.meta;

	return (
		<div className="flex min-w-0 flex-1 items-center gap-2 py-0.5 text-[12px]">
			{isAgentMessage ? (
				<Send className="size-3.5 shrink-0 text-muted-foreground/65" />
			) : (
				<IconForVerb verb={op.verb} />
			)}
			<span className="shrink-0 select-none text-muted-foreground">
				{actionLabel}
			</span>
			{subagentRole ? (
				<span className="shrink-0 select-text font-mono text-[10.5px] text-muted-foreground">
					{subagentRole}
				</span>
			) : null}
			{showTargetText ? (
				isFile ? (
					<span
						className="min-w-0 flex-1 truncate"
						title={op.fullTarget ?? filePath ?? rawTarget}
					>
						<TwoTonePath path={displayTarget} className="max-w-full" />
					</span>
				) : (
					<span
						className="min-w-0 select-text truncate font-mono text-[11px] text-foreground/85"
						title={op.fullTarget ?? filePath ?? rawTarget}
					>
						{displayTarget}
					</span>
				)
			) : null}
			{detailKind === "file_read" && lineRange ? (
				<span className="shrink-0 select-text font-mono text-[10.5px] text-muted-foreground tabular">
					{lineRange}
				</span>
			) : displayMeta && detailKind !== "file_read" ? (
				<span className="shrink-0 select-text truncate font-mono text-[11px] text-muted-foreground/75">
					{displayMeta}
				</span>
			) : null}
			{(detailKind === "file_edit" || detailKind === "file_write") && diff ? (
				<span className="flex shrink-0 select-none items-center gap-1 font-mono text-[10px] tabular">
					{diff.added > 0 ? (
						<span className="text-success">+{diff.added}</span>
					) : null}
					{diff.removed > 0 ? (
						<span className="text-destructive">-{diff.removed}</span>
					) : null}
				</span>
			) : null}
			<span className="ml-auto flex shrink-0 items-center gap-2">
				{matchedChild ? (
					<span className="hidden select-none items-center gap-1.5 text-[10px] text-muted-foreground tabular sm:inline-flex">
						<span>{formatTokens(totalTokens(matchedChild.totals))}</span>
						{matchedChild.totals.costUsd > 0 ? (
							<span>{formatCost(matchedChild.totals.costUsd)}</span>
						) : null}
					</span>
				) : null}
				{hasDuration ? (
					<span className="select-none font-mono text-[10px] text-muted-foreground/75 tabular">
						{formatLatency(durationMs)}
					</span>
				) : null}
				{op.errorBadge ? (
					<span className="select-text rounded-md bg-destructive-surface px-1.5 py-0.5 font-mono text-[10px] text-destructive">
						{op.errorBadge}
					</span>
				) : detailKind === "command" && exitCode !== undefined ? (
					<span
						className={cn(
							"select-none font-mono text-[10.5px] tabular",
							exitCode === 0
								? "text-muted-foreground"
								: "select-text rounded-md bg-destructive-surface px-1.5 py-0.5 text-[10px] text-destructive",
						)}
					>
						{t("tool.exitCode", { code: exitCode })}
					</span>
				) : null}
			</span>
		</div>
	);
}

export function ToolPayloadDrawer({
	inputText,
	outputText,
	maxHeightClass = "max-h-56",
	variant = "contained",
}: {
	inputText: string | null;
	outputText: string | null;
	maxHeightClass?: string | null;
	variant?: "contained" | "flush";
}) {
	const t = useT();
	return (
		<div className="space-y-3">
			{inputText ? (
				<div>
					<div className="mb-1 text-[10px] font-medium text-muted-foreground/80">
						{t("tool.input")}
					</div>
					<CodeViewer
						code={inputText}
						language="json"
						showLineNumbers={false}
						stripPrefixes={false}
						maxHeightClass={maxHeightClass}
						variant={variant}
					/>
				</div>
			) : null}
			{outputText ? (
				<div>
					<div className="mb-1 text-[10px] font-medium text-muted-foreground/80">
						{t("tool.output")}
					</div>
					<CodeViewer
						code={outputText}
						language="plain"
						showLineNumbers={false}
						stripPrefixes={false}
						maxHeightClass={maxHeightClass}
						variant={variant}
					/>
				</div>
			) : null}
		</div>
	);
}

export function StructuredOpBody({
	resolved,
	harness,
	sessionCwd,
	allowSplitDiff = false,
	maxHeightClass = "max-h-64",
	variant = "contained",
	hideViewerHeader = false,
	diffMode,
	onDiffModeChange,
}: {
	resolved: ResolvedOperation;
	harness?: HarnessName;
	sessionCwd?: string | null;
	allowSplitDiff?: boolean;
	maxHeightClass?: string | null;
	variant?: "contained" | "flush";
	hideViewerHeader?: boolean;
	diffMode?: "unified" | "split";
	onDiffModeChange?: (mode: "unified" | "split") => void;
}) {
	const t = useT();
	const openInspector = useAppStore((state) => state.openInspector);
	const pushHistory = useInspectorPushHistory();
	const {
		op,
		detailKind,
		filePath,
		lineRange,
		startLine,
		language,
		diff,
		contentPreview,
		command,
		cwd,
		exitCode,
		outputPreview,
		query,
		scope,
		matchSummary,
		todos,
		subagent,
		subagentHref,
		matchedChild,
	} = resolved;

	if (detailKind === "file_read") {
		if (!contentPreview && !filePath) {
			return (
				<div className="text-[11px] text-muted-foreground">
					{t("tool.noPreview")}
				</div>
			);
		}
		return contentPreview ? (
			<CodeViewer
				code={contentPreview}
				filePath={filePath}
				language={language}
				startLine={startLine}
				lineRange={lineRange}
				showHeader
				hideHeader={hideViewerHeader}
				variant={variant}
				maxHeightClass={maxHeightClass}
			/>
		) : (
			<div className="flex flex-wrap items-center gap-2 text-[11px]">
				{filePath ? (
					<span className="select-text break-all font-mono text-foreground/85">
						{filePath}
					</span>
				) : null}
				{lineRange ? (
					<span className="select-text font-mono text-[10.5px] text-muted-foreground tabular">
						{lineRange}
					</span>
				) : null}
			</div>
		);
	}

	if (detailKind === "file_edit" || detailKind === "file_write") {
		const hasRichDiff = Boolean(
			diff &&
				(diff.unifiedDiff || diff.targetPreview || diff.replacementPreview),
		);
		if (hasRichDiff && diff) {
			return (
				<DiffViewer
					diff={diff}
					filePath={filePath}
					language={language}
					allowSplit={allowSplitDiff}
					mode={diffMode}
					onModeChange={onDiffModeChange}
					hideHeader={hideViewerHeader}
					variant={variant}
					maxHeightClass={maxHeightClass}
				/>
			);
		}
		if (contentPreview) {
			return (
				<CodeViewer
					code={contentPreview}
					filePath={filePath}
					language={language}
					showHeader
					hideHeader={hideViewerHeader}
					variant={variant}
					maxHeightClass={maxHeightClass}
				/>
			);
		}
		if (outputPreview) {
			return (
				<CodeViewer
					code={outputPreview}
					filePath={filePath}
					language="plain"
					showLineNumbers={false}
					stripPrefixes={false}
					variant={variant}
					maxHeightClass={maxHeightClass}
				/>
			);
		}
		return (
			<div className="text-[11px] text-muted-foreground">
				{t("tool.noPreview")}
			</div>
		);
	}

	if (detailKind === "command") {
		return (
			<TerminalViewer
				command={command}
				cwd={cwd}
				exitCode={exitCode}
				commandKind={op.commandKind}
				output={outputPreview}
				variant={variant}
				maxHeightClass={maxHeightClass}
			/>
		);
	}

	if (detailKind === "search") {
		return (
			<SearchMatchesViewer
				matches={op.matches}
				outputPreview={outputPreview}
				query={query}
				scope={scope}
				matchSummary={matchSummary}
				variant={variant}
				maxHeightClass={maxHeightClass}
			/>
		);
	}

	if (detailKind === "todo" && todos && todos.length > 0) {
		return <TodoChecklist items={todos} variant={variant} />;
	}

	if (detailKind === "subagent") {
		const displayRole = matchedChild?.subagentRole ?? subagent?.role;
		const displayType = matchedChild?.subagentType ?? subagent?.type;
		const displayTitle = matchedChild?.title ?? subagent?.title;
		return (
			<div className="space-y-2.5">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-1.5 text-[11px]">
						{displayRole ? (
							<span className="select-text font-mono text-[10.5px] text-muted-foreground">
								{displayRole}
							</span>
						) : null}
						{displayType ? (
							<span className="select-text font-mono text-[10.5px] text-muted-foreground">
								{displayType}
							</span>
						) : null}
						{displayTitle ? (
							<span className="select-text font-medium text-foreground">
								{displayTitle}
							</span>
						) : null}
						{matchedChild ? (
							<span className="flex items-center gap-2 text-[10.5px] text-muted-foreground tabular">
								<span>{formatTokens(totalTokens(matchedChild.totals))}</span>
								{matchedChild.totals.costUsd > 0 ? (
									<span>{formatCost(matchedChild.totals.costUsd)}</span>
								) : null}
							</span>
						) : null}
					</div>
					{subagentHref ? (
						<button
							type="button"
							onClick={() => {
								const subagentTarget = buildSubagentInspectedTarget(
									resolved,
									harness,
									sessionCwd ?? cwd,
								);
								if (subagentTarget) {
									openInspector(subagentTarget, "structured", {
										pushHistory,
									});
								}
							}}
							className="inline-flex items-center gap-1 rounded-lg bg-surface px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-hover"
						>
							<span>{t("session.openSubagent")}</span>
							<ArrowUpRight className="size-3" />
						</button>
					) : null}
				</div>
				{subagent?.message ? (
					<div>
						<div className="mb-1 text-[10px] font-medium text-muted-foreground">
							{subagent.isMessage
								? t("session.agentMessage")
								: t("session.subagentPrompt")}
						</div>
						<div
							className={cn(
								"overflow-auto rounded-lg bg-surface/65 px-3 py-2.5",
								variant === "contained" && "border border-border-subtle/70",
								maxHeightClass,
							)}
						>
							<ChatMarkdown
								content={subagent.message}
								sessionCwd={sessionCwd}
								harness={harness}
								className="text-[12.5px] leading-6"
							/>
						</div>
					</div>
				) : subagent?.prompt ? (
					<div>
						<div className="mb-1 text-[10px] font-medium text-muted-foreground">
							{t("session.subagentPrompt")}
						</div>
						<CodeViewer
							code={subagent.prompt}
							language="markdown"
							showLineNumbers={false}
							stripPrefixes={false}
							variant={variant}
							maxHeightClass={maxHeightClass}
						/>
					</div>
				) : null}
				{outputPreview ? (
					<CodeViewer
						code={outputPreview}
						language="markdown"
						showLineNumbers={false}
						stripPrefixes={false}
						variant={variant}
						maxHeightClass={maxHeightClass}
					/>
				) : null}
			</div>
		);
	}

	if (contentPreview || outputPreview) {
		return (
			<CodeViewer
				code={contentPreview ?? outputPreview ?? ""}
				language={language ?? "plain"}
				showLineNumbers={false}
				stripPrefixes={false}
				variant={variant}
				maxHeightClass={maxHeightClass}
			/>
		);
	}

	return (
		<div className="text-[11px] text-muted-foreground">
			{t("tool.noPreview")}
		</div>
	);
}

export function ToolInlineDetail({
	resolvedOps,
	harness,
	sessionCwd,
	inputText,
	outputText,
	globalShowRawIo,
	localRawIo,
	onToggleRawIo,
	onInspect,
}: {
	resolvedOps: ResolvedOperation[];
	harness?: HarnessName;
	sessionCwd?: string | null;
	inputText: string | null;
	outputText: string | null;
	globalShowRawIo: boolean;
	localRawIo: boolean;
	onToggleRawIo: () => void;
	onInspect?: (tab?: "structured" | "raw") => void;
}) {
	const t = useT();
	const showRaw = globalShowRawIo || localRawIo;
	const hasRaw = Boolean(inputText || outputText);
	const opCounts = new Map<string, number>();

	return (
		<div className="mt-1 mb-2 ml-5 border-l border-border/60 pl-3">
			<div className="space-y-2">
				{resolvedOps.map((resolved) => {
					const base = `${resolved.op.rawName}-${resolved.op.target}-${resolved.detailKind}`;
					const seen = (opCounts.get(base) ?? 0) + 1;
					opCounts.set(base, seen);
					return (
						<StructuredOpBody
							key={`${base}-${seen}`}
							resolved={resolved}
							harness={harness}
							sessionCwd={sessionCwd}
						/>
					);
				})}
			</div>
			{hasRaw || onInspect ? (
				<div className="mt-2 flex items-center justify-end gap-1.5">
					{onInspect ? (
						<button
							type="button"
							onClick={() => onInspect("structured")}
							className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
						>
							<PanelRightOpen className="size-3" />
							<span>{t("inspector.open")}</span>
						</button>
					) : null}
					{hasRaw ? (
						<button
							type="button"
							aria-pressed={showRaw}
							onClick={onToggleRawIo}
							className={cn(
								"inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors",
								showRaw
									? "bg-secondary font-medium text-foreground"
									: "text-muted-foreground hover:bg-hover hover:text-foreground",
							)}
						>
							<Code2 className="size-3" />
							<span>{t("tool.rawIo")}</span>
						</button>
					) : null}
				</div>
			) : null}
			{showRaw && hasRaw ? (
				<div className="mt-1.5">
					<ToolPayloadDrawer inputText={inputText} outputText={outputText} />
				</div>
			) : null}
		</div>
	);
}
