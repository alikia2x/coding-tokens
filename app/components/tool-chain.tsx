import type {
	DetailItem,
	HarnessName,
	LinkedSessionSummary,
	SessionDetailLevel,
	ToolDiffInfo,
	ToolOperation,
	ToolSubagentRef,
	ToolVerb,
} from "@shared/types";
import { cn } from "cn";
import {
	ArrowUpRight,
	Bot,
	ChevronRight,
	Code2,
	FilePenLine,
	FileSearch,
	FileText,
	Folder,
	Globe,
	ListChecks,
	ListTodo,
	MessageCircleQuestion,
	Plug,
	Search,
	Sparkles,
	Terminal,
	Wrench,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { ScrollArea } from "~/components/ui/scroll-area";
import { formatLatency, formatNumber } from "~/lib/format";
import { type TranslationKey, useT } from "~/lib/i18n";

const VERB_LABEL_KEYS: Partial<Record<ToolVerb, TranslationKey>> = {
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

function IconForVerb({ verb }: { verb: ToolVerb }) {
	const cls = "size-3.5 shrink-0 text-muted-foreground/80";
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

interface ToolPair {
	call: DetailItem;
	result?: DetailItem;
	operations: ToolOperation[];
}

type DetailKind = NonNullable<ToolOperation["detailKind"]>;

interface ResolvedOperation {
	op: ToolOperation;
	detailKind: DetailKind;
	filePath?: string;
	lineRange?: string;
	diff?: ToolDiffInfo;
	contentPreview?: string;
	command?: string;
	cwd?: string;
	exitCode?: number;
	outputPreview?: string;
	query?: string;
	scope?: string;
	matchSummary?: string;
	subagent?: ToolSubagentRef;
	subagentHref?: string;
}

function fallbackOperation(call: DetailItem): ToolOperation {
	const rawName = call.name ?? "tool";
	let verb: ToolVerb = "other";
	if (call.category === "command") verb = "command";
	else if (call.category === "read") verb = "read";
	else if (call.category === "write") verb = "edit";
	return { verb, rawName, target: "" };
}

function pairChainItems(items: DetailItem[]): ToolPair[] {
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

function summarizeOperations(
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

function parseInputObject(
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

function resolveSubagentHref(
	subagent: ToolSubagentRef | undefined,
	op: ToolOperation,
	harness?: HarnessName,
	childSessions?: LinkedSessionSummary[],
): string | undefined {
	if (subagent?.sessionId) {
		const targetHarness = subagent.harness ?? harness;
		if (targetHarness) {
			return `/sessions/${targetHarness}/${encodeURIComponent(subagent.sessionId)}`;
		}
		return `/sessions/${encodeURIComponent(subagent.sessionId)}`;
	}
	if (op.verb !== "subagent" || !childSessions?.length) return undefined;
	const target = op.target.trim();
	if (!target) return undefined;
	const byId = childSessions.find((child) => child.sessionId === target);
	if (byId) {
		return `/sessions/${byId.harness}/${encodeURIComponent(byId.sessionId)}`;
	}
	const titleMatches = childSessions.filter(
		(child) => child.title === target || child.subagentRole === target,
	);
	if (titleMatches.length === 1 && titleMatches[0]) {
		const match = titleMatches[0];
		return `/sessions/${match.harness}/${encodeURIComponent(match.sessionId)}`;
	}
	return undefined;
}

function resolveOperation(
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

	const subagentHref = resolveSubagentHref(
		subagent,
		op,
		harness,
		childSessions,
	);
	const outputPreview = op.outputPreview ?? outputText ?? undefined;

	return {
		op,
		detailKind,
		filePath,
		lineRange: rawLineRange,
		diff,
		contentPreview,
		command,
		cwd,
		exitCode,
		outputPreview,
		query,
		scope,
		matchSummary: op.matchSummary,
		subagent,
		subagentHref,
	};
}

function ToolRowLine({
	resolved,
	durationMs,
}: {
	resolved: ResolvedOperation;
	durationMs?: number | null;
}) {
	const t = useT();
	const { op, detailKind, lineRange, diff, exitCode, subagent } = resolved;
	const labelKey = VERB_LABEL_KEYS[op.verb];
	const actionLabel = labelKey ? t(labelKey) : op.rawName;
	const isFile = FILE_VERBS.has(op.verb);
	const hasDuration = Boolean(durationMs && durationMs > 0);
	const displayTarget =
		detailKind === "subagent"
			? (subagent?.title ?? subagent?.role ?? op.target)
			: op.target;

	return (
		<div className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-[12px]">
			<IconForVerb verb={op.verb} />
			<span className="shrink-0 text-muted-foreground">{actionLabel}</span>
			{displayTarget ? (
				<span
					className={
						isFile
							? "min-w-0 truncate text-foreground/90 underline decoration-border/70 underline-offset-2"
							: "min-w-0 truncate font-mono text-[11px] text-foreground/85"
					}
					title={op.fullTarget ?? displayTarget}
				>
					{displayTarget}
				</span>
			) : null}
			{detailKind === "file_read" && lineRange ? (
				<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
					{lineRange}
				</span>
			) : op.meta && detailKind !== "file_read" ? (
				<span className="shrink-0 truncate font-mono text-[11px] text-muted-foreground/75">
					{op.meta}
				</span>
			) : null}
			{(detailKind === "file_edit" || detailKind === "file_write") && diff ? (
				<span className="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular">
					{diff.added > 0 ? (
						<span className="text-success">+{diff.added}</span>
					) : null}
					{diff.removed > 0 ? (
						<span className="text-destructive">-{diff.removed}</span>
					) : null}
				</span>
			) : null}
			<span className="ml-auto flex shrink-0 items-center gap-1.5">
				{hasDuration ? (
					<span className="font-mono text-[10px] text-muted-foreground/75 tabular">
						{formatLatency(durationMs)}
					</span>
				) : null}
				{op.errorBadge ? (
					<span className="rounded bg-destructive/15 px-1.5 py-0.5 font-mono text-[10px] text-destructive">
						{op.errorBadge}
					</span>
				) : detailKind === "command" && exitCode !== undefined ? (
					<span
						className={cn(
							"rounded px-1.5 py-0.5 font-mono text-[10px] tabular",
							exitCode === 0
								? "bg-muted text-muted-foreground"
								: "bg-destructive/15 text-destructive",
						)}
					>
						{t("tool.exitCode", { code: exitCode })}
					</span>
				) : null}
			</span>
		</div>
	);
}

function ToolPayloadDrawer({
	inputText,
	outputText,
}: {
	inputText: string | null;
	outputText: string | null;
}) {
	const t = useT();
	return (
		<div className="space-y-1.5">
			{inputText ? (
				<div>
					<div className="mb-0.5 text-[10px] font-medium text-muted-foreground/80">
						{t("tool.input")}
					</div>
					<ScrollArea className="max-h-56 rounded-md border border-border/40 bg-background/70">
						<pre className="m-0 whitespace-pre-wrap p-2 pb-2.5 pr-3.5 font-mono text-[10px] leading-4 text-foreground/85">
							{inputText}
						</pre>
					</ScrollArea>
				</div>
			) : null}
			{outputText ? (
				<div>
					<div className="mb-0.5 text-[10px] font-medium text-muted-foreground/80">
						{t("tool.output")}
					</div>
					<ScrollArea className="max-h-64 rounded-md border border-border/40 bg-background/70">
						<pre className="m-0 whitespace-pre-wrap p-2 pb-2.5 pr-3.5 font-mono text-[10px] leading-4 text-muted-foreground">
							{outputText}
						</pre>
					</ScrollArea>
				</div>
			) : null}
		</div>
	);
}

function CodePreviewBlock({
	text,
	muted = false,
}: {
	text: string;
	muted?: boolean;
}) {
	return (
		<ScrollArea className="max-h-64 rounded border border-border/50 bg-background/80">
			<pre
				className={cn(
					"m-0 whitespace-pre-wrap p-2.5 font-mono text-[10.5px] leading-4",
					muted ? "text-muted-foreground" : "text-foreground/90",
				)}
			>
				{text}
			</pre>
		</ScrollArea>
	);
}

function StructuredOpBody({ resolved }: { resolved: ResolvedOperation }) {
	const t = useT();
	const {
		detailKind,
		filePath,
		lineRange,
		diff,
		contentPreview,
		command,
		cwd,
		exitCode,
		outputPreview,
		query,
		scope,
		matchSummary,
		subagent,
		subagentHref,
	} = resolved;

	if (detailKind === "file_read") {
		return (
			<div className="space-y-1.5">
				{filePath || lineRange ? (
					<div className="flex flex-wrap items-center gap-2 text-[11px]">
						{filePath ? (
							<span className="break-all font-mono text-foreground/85">
								{filePath}
							</span>
						) : null}
						{lineRange ? (
							<span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
								{lineRange}
							</span>
						) : null}
					</div>
				) : null}
				{contentPreview ? <CodePreviewBlock text={contentPreview} /> : null}
			</div>
		);
	}

	if (detailKind === "file_edit" || detailKind === "file_write") {
		return (
			<div className="space-y-2">
				<div className="flex flex-wrap items-center gap-2 text-[11px]">
					{filePath ? (
						<span className="break-all font-mono text-foreground/85">
							{filePath}
						</span>
					) : null}
					{diff ? (
						<span className="flex items-center gap-1.5 font-mono text-[10px] tabular">
							{diff.added > 0 ? (
								<span className="rounded bg-success/10 px-1.5 py-0.5 text-success">
									+{diff.added}
								</span>
							) : null}
							{diff.removed > 0 ? (
								<span className="rounded bg-destructive/10 px-1.5 py-0.5 text-destructive">
									-{diff.removed}
								</span>
							) : null}
						</span>
					) : null}
				</div>
				{diff?.targetPreview ? (
					<ScrollArea className="max-h-48 rounded border border-destructive/30 border-l-2 border-l-destructive/70 bg-destructive-surface/35">
						<pre className="m-0 whitespace-pre-wrap p-2 font-mono text-[10.5px] leading-4 text-foreground/85">
							{diff.targetPreview}
						</pre>
					</ScrollArea>
				) : null}
				{diff?.replacementPreview ? (
					<ScrollArea className="max-h-48 rounded border border-success/30 border-l-2 border-l-success/70 bg-success/10">
						<pre className="m-0 whitespace-pre-wrap p-2 font-mono text-[10.5px] leading-4 text-foreground/90">
							{diff.replacementPreview}
						</pre>
					</ScrollArea>
				) : null}
				{!diff?.targetPreview && !diff?.replacementPreview && contentPreview ? (
					<CodePreviewBlock text={contentPreview} />
				) : null}
				{!diff?.targetPreview &&
				!diff?.replacementPreview &&
				!contentPreview &&
				outputPreview ? (
					<CodePreviewBlock text={outputPreview} muted />
				) : null}
			</div>
		);
	}

	if (detailKind === "command") {
		return (
			<div className="space-y-1.5">
				{command ? (
					<div className="rounded border border-border/50 bg-surface/60 px-2.5 py-1.5 font-mono text-[11px] text-foreground">
						<span className="mr-1.5 select-none text-muted-foreground">$</span>
						<span className="break-all">{command}</span>
					</div>
				) : null}
				{cwd || exitCode !== undefined ? (
					<div className="flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
						{cwd ? (
							<span className="font-mono">
								{t("tool.cwd")} {cwd}
							</span>
						) : null}
						{exitCode !== undefined ? (
							<span
								className={cn(
									"rounded px-1.5 py-0.5 font-mono tabular",
									exitCode === 0
										? "bg-muted text-muted-foreground"
										: "bg-destructive/15 text-destructive",
								)}
							>
								{t("tool.exitCode", { code: exitCode })}
							</span>
						) : null}
					</div>
				) : null}
				{outputPreview ? <CodePreviewBlock text={outputPreview} muted /> : null}
			</div>
		);
	}

	if (detailKind === "search") {
		return (
			<div className="space-y-1.5">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
					{query ? (
						<div className="flex items-baseline gap-1.5">
							<span className="text-[10px] text-muted-foreground">
								{t("tool.query")}
							</span>
							<span className="font-mono text-foreground">{query}</span>
						</div>
					) : null}
					{scope ? (
						<div className="flex items-baseline gap-1.5">
							<span className="text-[10px] text-muted-foreground">
								{t("tool.scope")}
							</span>
							<span className="font-mono text-muted-foreground">{scope}</span>
						</div>
					) : null}
					{matchSummary ? (
						<div className="flex items-baseline gap-1.5">
							<span className="text-[10px] text-muted-foreground">
								{t("tool.matches")}
							</span>
							<span className="font-mono text-foreground/85">
								{matchSummary}
							</span>
						</div>
					) : null}
				</div>
				{outputPreview ? <CodePreviewBlock text={outputPreview} muted /> : null}
			</div>
		);
	}

	if (detailKind === "subagent") {
		return (
			<div className="space-y-2">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-1.5 text-[11px]">
						{subagent?.role ? (
							<span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-secondary-foreground">
								{subagent.role}
							</span>
						) : null}
						{subagent?.type ? (
							<span className="rounded border border-border/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
								{subagent.type}
							</span>
						) : null}
						{subagent?.title ? (
							<span className="font-medium text-foreground">
								{subagent.title}
							</span>
						) : null}
					</div>
					{subagentHref ? (
						<Link
							to={subagentHref}
							className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-secondary/70 px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-secondary"
						>
							<span>{t("session.openSubagent")}</span>
							<ArrowUpRight className="size-3" />
						</Link>
					) : null}
				</div>
				{subagent?.prompt ? (
					<div>
						<div className="mb-0.5 text-[10px] font-medium text-muted-foreground">
							{t("session.subagentPrompt")}
						</div>
						<CodePreviewBlock text={subagent.prompt} />
					</div>
				) : null}
				{outputPreview ? <CodePreviewBlock text={outputPreview} muted /> : null}
			</div>
		);
	}

	if (contentPreview || outputPreview) {
		return (
			<CodePreviewBlock text={contentPreview ?? outputPreview ?? ""} muted />
		);
	}

	return (
		<div className="text-[11px] text-muted-foreground">
			{t("tool.noPreview")}
		</div>
	);
}

function ToolDetailBody({
	resolvedOps,
	inputText,
	outputText,
	globalShowRawIo,
}: {
	resolvedOps: ResolvedOperation[];
	inputText: string | null;
	outputText: string | null;
	globalShowRawIo: boolean;
}) {
	const t = useT();
	const [localRawIo, setLocalRawIo] = useState(false);
	const showRaw = globalShowRawIo || localRawIo;
	const hasRaw = Boolean(inputText || outputText);

	const opCounts = new Map<string, number>();

	return (
		<div className="mt-1 mb-2 ml-5 rounded-md border border-border/60 bg-card/60 p-2.5">
			<div className="space-y-2.5">
				{resolvedOps.map((resolved) => {
					const base = `${resolved.op.rawName}-${resolved.op.target}-${resolved.detailKind}`;
					const seen = (opCounts.get(base) ?? 0) + 1;
					opCounts.set(base, seen);
					return (
						<StructuredOpBody key={`${base}-${seen}`} resolved={resolved} />
					);
				})}
			</div>
			{hasRaw ? (
				<div className="mt-2 border-t border-border/50 pt-2">
					<div className="flex items-center justify-end">
						<button
							type="button"
							aria-pressed={showRaw}
							onClick={() => setLocalRawIo((value) => !value)}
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
					</div>
					{showRaw ? (
						<div className="mt-1.5">
							<ToolPayloadDrawer
								inputText={inputText}
								outputText={outputText}
							/>
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}

function ToolRow({
	pair,
	harness,
	showRawIo,
	childSessions,
}: {
	pair: ToolPair;
	harness?: HarnessName;
	showRawIo: boolean;
	childSessions?: LinkedSessionSummary[];
}) {
	const t = useT();
	const [rowOpen, setRowOpen] = useState(false);
	const { call, result, operations } = pair;
	const inputText = call.kind === "tool_call" ? call.inputText : null;
	const outputText = result?.outputText ?? call.outputText ?? null;

	const resolvedOps = useMemo(() => {
		const inputObj = parseInputObject(inputText);
		return operations.map((op) =>
			resolveOperation(op, inputObj, outputText, harness, childSessions),
		);
	}, [operations, inputText, outputText, harness, childSessions]);

	const primarySubagentHref = resolvedOps.find(
		(r) => r.subagentHref,
	)?.subagentHref;
	const hasStructured = resolvedOps.some(
		(r) =>
			Boolean(r.contentPreview) ||
			Boolean(r.diff) ||
			Boolean(r.command) ||
			Boolean(r.outputPreview) ||
			Boolean(r.query) ||
			Boolean(r.subagent?.prompt) ||
			Boolean(r.subagentHref),
	);
	const hasDetails = Boolean(inputText || outputText || hasStructured);

	const counts = new Map<string, number>();
	const operationLines = resolvedOps.map((resolved, index) => {
		const base = `${resolved.op.rawName}-${resolved.op.target}-${call.order}`;
		const seen = (counts.get(base) ?? 0) + 1;
		counts.set(base, seen);
		return (
			<ToolRowLine
				key={`${base}-${seen}`}
				resolved={resolved}
				durationMs={index === 0 ? call.durationMs : undefined}
			/>
		);
	});

	if (!hasDetails && !primarySubagentHref) {
		return <div className="-mx-1 px-1 py-0.5">{operationLines}</div>;
	}

	return (
		<div className="py-0.5">
			<div className="-mx-1 flex items-center gap-1.5 rounded px-1 transition-colors hover:bg-surface/50">
				{hasDetails ? (
					<button
						type="button"
						aria-expanded={rowOpen}
						onClick={() => setRowOpen((value) => !value)}
						className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
					>
						<div className="min-w-0 flex-1">{operationLines}</div>
						<ChevronRight
							className={cn(
								"size-3 shrink-0 text-muted-foreground/40 transition-transform",
								rowOpen && "rotate-90 text-muted-foreground/80",
							)}
						/>
					</button>
				) : (
					<div className="min-w-0 flex-1">{operationLines}</div>
				)}
				{primarySubagentHref ? (
					<Link
						to={primarySubagentHref}
						className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border/70 bg-secondary/70 px-1.5 py-0.5 text-[10px] font-medium text-foreground transition-colors hover:bg-secondary"
						title={t("session.openSubagent")}
					>
						<span>{t("session.openSubagent")}</span>
						<ArrowUpRight className="size-2.5" />
					</Link>
				) : null}
			</div>
			{rowOpen ? (
				<ToolDetailBody
					resolvedOps={resolvedOps}
					inputText={inputText}
					outputText={outputText}
					globalShowRawIo={showRawIo}
				/>
			) : null}
		</div>
	);
}

export function ToolChain({
	items,
	harness,
	showRawIo = false,
	childSessions,
}: {
	items: DetailItem[];
	harness?: HarnessName;
	showRawIo?: boolean;
	childSessions?: LinkedSessionSummary[];
	level?: SessionDetailLevel;
}) {
	const t = useT();
	const [isOpen, setIsOpen] = useState(false);
	const pairs = useMemo(() => pairChainItems(items), [items]);
	const allOps = useMemo(
		() => pairs.flatMap((pair) => pair.operations),
		[pairs],
	);
	const summaryLabel = summarizeOperations(allOps, pairs.length, t);
	const hasErrors = allOps.some((op) => Boolean(op.errorBadge));
	const totalDurationMs = pairs.reduce(
		(sum, pair) => sum + (pair.call.durationMs ?? 0),
		0,
	);

	return (
		<div className="py-1.5">
			<button
				type="button"
				aria-expanded={isOpen}
				onClick={() => setIsOpen((value) => !value)}
				className="flex w-full cursor-pointer select-none items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[12px] text-muted-foreground outline-none transition-colors hover:bg-surface/60 hover:text-foreground focus-visible:outline-none"
			>
				<ChevronRight
					className={cn(
						"size-3.5 shrink-0 text-muted-foreground/70 transition-transform",
						isOpen && "rotate-90",
					)}
				/>
				<span className="truncate font-medium">{summaryLabel}</span>
				<span className="ml-auto flex shrink-0 items-center gap-2 text-[10px] tabular text-muted-foreground/75">
					<span>{allOps.length}</span>
					{totalDurationMs > 0 ? (
						<span>{formatLatency(totalDurationMs)}</span>
					) : null}
					{hasErrors ? <span className="text-destructive">!</span> : null}
				</span>
			</button>
			{isOpen ? (
				<div className="mt-1 ml-3 border-l border-border/50 pl-3">
					{pairs.map((pair) => (
						<ToolRow
							key={`${pair.call.id}-${pair.call.order}`}
							pair={pair}
							harness={harness}
							showRawIo={showRawIo}
							childSessions={childSessions}
						/>
					))}
				</div>
			) : null}
		</div>
	);
}
