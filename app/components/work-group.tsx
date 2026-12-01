import type {
	DetailItem,
	HarnessName,
	LinkedSessionSummary,
} from "@shared/types";
import { cn } from "cn";
import {
	ArrowUpRight,
	Brain,
	ChevronRight,
	PanelRightOpen,
} from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { Link } from "react-router";
import remarkGfm from "remark-gfm";
import { CodeViewer } from "~/components/code/code-viewer";
import {
	pairChainItems,
	parseInputObject,
	resolveOperation,
	summarizeOperations,
	ToolInlineDetail,
	type ToolPair,
	ToolRowLine,
} from "~/components/tool-renderers";
import { ScrollArea } from "~/components/ui/scroll-area";
import { formatLatency, formatNumber } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { useSettings } from "~/lib/settings";
import { useAppStore } from "~/lib/store";

type TimelineEntry =
	| { kind: "reasoning"; item: DetailItem }
	| { kind: "tool"; pair: ToolPair };

const REMARK_PLUGINS = [remarkGfm];

const reasoningMarkdownComponents: Components = {
	pre: ({ node: _node, children }) => <>{children}</>,
	code: ({ node: _node, className, children, ...props }) => {
		const match = /language-([^\s]+)/u.exec(className ?? "");
		const text = String(children ?? "").replace(/\n$/u, "");
		if (match || text.includes("\n")) {
			return (
				<CodeViewer
					code={text}
					language={match?.[1] ?? "plain"}
					showLineNumbers={false}
					stripPrefixes={false}
					maxHeightClass="max-h-60"
				/>
			);
		}
		return (
			<code className={className} {...props}>
				{children}
			</code>
		);
	},
	table: ({ node: _node, className, ...props }) => (
		<ScrollArea
			className="chat-markdown-table"
			overflow="x"
			contentClassName="pb-2.5"
		>
			<table className={className} {...props} />
		</ScrollArea>
	),
};

function boundedHeightClass(
	setting: "compact" | "standard" | "tall" | undefined,
): string {
	if (setting === "compact") return "max-h-[260px]";
	if (setting === "tall") return "max-h-[520px]";
	return "max-h-[380px]";
}

function buildTimeline(items: DetailItem[]): {
	entries: TimelineEntry[];
	reasoningCount: number;
	toolPairs: ToolPair[];
	totalDurationMs: number;
} {
	const entries: TimelineEntry[] = [];
	let pendingTools: DetailItem[] = [];
	const toolPairs: ToolPair[] = [];
	let reasoningCount = 0;
	let totalDurationMs = 0;

	const flushTools = () => {
		if (!pendingTools.length) return;
		const pairs = pairChainItems(pendingTools);
		for (const pair of pairs) {
			toolPairs.push(pair);
			entries.push({ kind: "tool", pair });
			if (pair.call.durationMs && pair.call.durationMs > 0) {
				totalDurationMs += pair.call.durationMs;
			}
		}
		pendingTools = [];
	};

	for (const item of items) {
		if (item.kind === "reasoning") {
			flushTools();
			reasoningCount += 1;
			if (item.durationMs && item.durationMs > 0) {
				totalDurationMs += item.durationMs;
			}
			entries.push({ kind: "reasoning", item });
		} else if (item.kind === "tool_call" || item.kind === "tool_result") {
			pendingTools.push(item);
		}
	}
	flushTools();

	return { entries, reasoningCount, toolPairs, totalDurationMs };
}

const ReasoningTimelineStep = memo(function ReasoningTimelineStep({
	item,
	harness,
}: {
	item: DetailItem;
	harness?: HarnessName;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const openInspector = useAppStore((state) => state.openInspector);
	const isInspected = useAppStore(
		(state) => state.sessionWorkspace.inspectedTarget?.id === item.id,
	);
	const label =
		item.durationMs && item.durationMs > 0
			? t("session.thoughtFor", { duration: formatLatency(item.durationMs) })
			: t("session.thought");

	return (
		<div data-item-id={item.id}>
			<div
				className={cn(
					"group/row flex items-center gap-1.5 rounded-lg px-2 py-0.5 transition-colors hover:bg-hover/65",
					isInspected && "bg-active-surface text-foreground",
				)}
			>
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((value) => !value)}
					className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left text-[12px] text-muted-foreground outline-none hover:text-foreground"
				>
					<Brain className="size-3.5 shrink-0 text-muted-foreground/65" />
					<span
						className={cn(
							"truncate font-medium",
							isInspected && "text-foreground",
						)}
					>
						{label}
					</span>
					{item.durationMs && item.durationMs >= 1000 ? (
						<span className="ml-auto font-mono text-[10px] text-muted-foreground/75 tabular">
							{formatLatency(item.durationMs)}
						</span>
					) : null}
					<ChevronRight
						className={cn(
							"size-3 shrink-0 text-muted-foreground/45 transition-transform duration-150",
							open && "rotate-90 text-muted-foreground/85",
						)}
					/>
				</button>
				{item.text ? (
					<button
						type="button"
						onClick={() =>
							openInspector({
								kind: "item",
								id: item.id,
								harness,
								item,
							})
						}
						aria-label={t("inspector.open")}
						title={t("inspector.open")}
						className={cn(
							"inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/60 opacity-0 transition-opacity hover:bg-hover hover:text-foreground group-hover/row:opacity-100 focus-visible:opacity-100",
							isInspected && "opacity-100 text-foreground",
						)}
					>
						<PanelRightOpen className="size-3" />
					</button>
				) : null}
			</div>
			{open && item.text ? (
				<div className="mt-1 mb-2 ml-3.5 border-l-2 border-border/50 pl-3">
					<div className="chat-markdown text-[12.5px] leading-6 text-muted-foreground">
						<ReactMarkdown
							remarkPlugins={REMARK_PLUGINS}
							components={reasoningMarkdownComponents}
						>
							{item.text}
						</ReactMarkdown>
					</div>
				</div>
			) : null}
		</div>
	);
});

const WorkToolStep = memo(function WorkToolStep({
	pair,
	harness,
	sessionCwd,
	showRawIo,
	childSessions,
}: {
	pair: ToolPair;
	harness?: HarnessName;
	sessionCwd?: string | null;
	showRawIo: boolean;
	childSessions?: LinkedSessionSummary[];
}) {
	const t = useT();
	const { settings } = useSettings();
	const [inlineOpen, setInlineOpen] = useState(false);
	const [localRawIo, setLocalRawIo] = useState(false);
	const openInspector = useAppStore((state) => state.openInspector);
	const { call, result, operations } = pair;
	const isInspected = useAppStore(
		(state) => state.sessionWorkspace.inspectedTarget?.id === call.id,
	);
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
			Boolean(r.todos?.length) ||
			Boolean(r.subagent?.prompt) ||
			Boolean(r.subagentHref),
	);
	const hasDetails = Boolean(inputText || outputText || hasStructured);

	const triggerInspect = useCallback(
		(tab: "structured" | "raw" = "structured") => {
			openInspector(
				{
					kind: "tool",
					id: call.id,
					harness,
					call,
					result,
					operation: operations[0],
					childSessions,
				},
				tab,
			);
		},
		[openInspector, call, harness, result, operations, childSessions],
	);

	const handleRowClick = useCallback(() => {
		if (settings.inspectorDefaultMode === "side") {
			triggerInspect(showRawIo ? "raw" : "structured");
		} else {
			setInlineOpen((value) => !value);
		}
	}, [settings.inspectorDefaultMode, triggerInspect, showRawIo]);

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
				sessionCwd={sessionCwd}
			/>
		);
	});

	if (!hasDetails && !primarySubagentHref) {
		return <div className="px-2 py-0.5">{operationLines}</div>;
	}

	return (
		<div data-item-id={call.id}>
			<div
				className={cn(
					"group/row flex items-center gap-1 rounded-lg px-2 py-0.5 transition-colors hover:bg-hover/65",
					isInspected && "bg-active-surface font-medium",
				)}
			>
				{hasDetails ? (
					<button
						type="button"
						aria-expanded={inlineOpen}
						onClick={handleRowClick}
						className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
					>
						<div className="min-w-0 flex-1">{operationLines}</div>
					</button>
				) : (
					<div className="min-w-0 flex-1">{operationLines}</div>
				)}
				{hasDetails && settings.inspectorDefaultMode === "inline" ? (
					<button
						type="button"
						aria-expanded={inlineOpen}
						aria-label={t("common.more")}
						onClick={() => setInlineOpen((value) => !value)}
						className="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/50 transition-colors hover:bg-hover hover:text-foreground"
					>
						<ChevronRight
							className={cn(
								"size-3 transition-transform duration-150",
								inlineOpen && "rotate-90 text-foreground",
							)}
						/>
					</button>
				) : null}
				{primarySubagentHref ? (
					<Link
						to={primarySubagentHref}
						className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-surface px-1.5 py-0.5 text-[10px] font-medium text-foreground transition-colors hover:bg-hover"
						title={t("session.openSubagent")}
					>
						<span>{t("session.openSubagent")}</span>
						<ArrowUpRight className="size-2.5" />
					</Link>
				) : null}
			</div>
			{inlineOpen ? (
				<ToolInlineDetail
					resolvedOps={resolvedOps}
					inputText={inputText}
					outputText={outputText}
					globalShowRawIo={showRawIo}
					localRawIo={localRawIo}
					onToggleRawIo={() => setLocalRawIo((value) => !value)}
					onInspect={(tab) => triggerInspect(tab)}
				/>
			) : null}
		</div>
	);
});

export const TurnWorkGroup = memo(function TurnWorkGroup({
	items,
	harness,
	sessionCwd,
	showRawIo = false,
	childSessions,
}: {
	items: DetailItem[];
	harness?: HarnessName;
	sessionCwd?: string | null;
	showRawIo?: boolean;
	childSessions?: LinkedSessionSummary[];
}) {
	const t = useT();
	const { settings } = useSettings();
	const [isOpen, setIsOpen] = useState(false);

	const { entries, reasoningCount, toolPairs, totalDurationMs } = useMemo(
		() => buildTimeline(items),
		[items],
	);

	// Pure single reasoning block preserves direct expand behavior
	const singleReasoning =
		entries.length === 1 && entries[0]?.kind === "reasoning"
			? entries[0].item
			: null;

	const allOps = useMemo(
		() => toolPairs.flatMap((pair) => pair.operations),
		[toolPairs],
	);
	const hasErrors = allOps.some((op) => Boolean(op.errorBadge));
	const stepCount = entries.length;
	const maxHeightClass = boundedHeightClass(settings.workBlockMaxHeight);

	if (singleReasoning) {
		return <ReasoningTimelineStep item={singleReasoning} harness={harness} />;
	}

	let summaryLabel: string;
	if (totalDurationMs > 0 && reasoningCount > 0 && toolPairs.length > 0) {
		summaryLabel = t("session.workedFor", {
			duration: formatLatency(totalDurationMs),
		});
	} else if (toolPairs.length > 0) {
		summaryLabel = summarizeOperations(allOps, toolPairs.length, t);
	} else {
		summaryLabel = t("session.thought");
	}

	return (
		<div className="py-1">
			<button
				type="button"
				aria-expanded={isOpen}
				onClick={() => setIsOpen((value) => !value)}
				className="flex w-full cursor-pointer select-none items-center gap-2 rounded-lg px-2 py-1 text-left text-[12px] text-muted-foreground outline-none transition-colors hover:bg-hover/60 hover:text-foreground focus-visible:outline-none"
			>
				<ChevronRight
					className={cn(
						"size-3.5 shrink-0 text-muted-foreground/75 transition-transform duration-150",
						isOpen && "rotate-90",
					)}
				/>
				<span className="truncate font-medium">{summaryLabel}</span>
				<span className="ml-auto flex shrink-0 items-center gap-2 text-[11px] tabular text-muted-foreground/85">
					<span>
						{t("count.steps", {
							count: stepCount,
							formatted: formatNumber(stepCount),
						})}
					</span>
					{totalDurationMs > 0 ? (
						<span>{formatLatency(totalDurationMs)}</span>
					) : null}
					{hasErrors ? (
						<span className="size-1.5 rounded-full bg-destructive" />
					) : null}
				</span>
			</button>
			{isOpen ? (
				<div
					className="mt-1 ml-2.5 border-l-2 border-border/60 pl-3 animate-in fade-in-0 slide-in-from-top-1 duration-150"
					data-work-group-scroll
				>
					<ScrollArea
						className={maxHeightClass}
						overflow="y"
						contentClassName="px-1.5 py-0.5 space-y-0.5"
					>
						{entries.map((entry) =>
							entry.kind === "reasoning" ? (
								<ReasoningTimelineStep
									key={`${entry.item.id}-${entry.item.order}`}
									item={entry.item}
									harness={harness}
								/>
							) : (
								<WorkToolStep
									key={`${entry.pair.call.id}-${entry.pair.call.order}`}
									pair={entry.pair}
									harness={harness}
									sessionCwd={sessionCwd}
									showRawIo={showRawIo}
									childSessions={childSessions}
								/>
							),
						)}
					</ScrollArea>
				</div>
			) : null}
		</div>
	);
});
