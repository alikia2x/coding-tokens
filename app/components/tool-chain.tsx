import type {
	DetailItem,
	HarnessName,
	LinkedSessionSummary,
	SessionDetailLevel,
} from "@shared/types";
import { cn } from "cn";
import { ArrowUpRight, ChevronRight, PanelRightOpen } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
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
import { formatLatency } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { useSettings } from "~/lib/settings";
import { useAppStore } from "~/lib/store";

function boundedHeightClass(
	setting: "compact" | "standard" | "tall" | undefined,
): string {
	if (setting === "compact") return "max-h-[260px]";
	if (setting === "tall") return "max-h-[520px]";
	return "max-h-[380px]";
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
	const [localRawIo, setLocalRawIo] = useState(false);
	const openInspector = useAppStore((state) => state.openInspector);
	const inspectedId = useAppStore(
		(state) => state.sessionWorkspace.inspectedTarget?.id ?? null,
	);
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
			Boolean(r.todos?.length) ||
			Boolean(r.subagent?.prompt) ||
			Boolean(r.subagentHref),
	);
	const hasDetails = Boolean(inputText || outputText || hasStructured);
	const isInspected = inspectedId === call.id;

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
			<div
				className={cn(
					"group/row -mx-1 flex items-center gap-1.5 rounded px-1.5 transition-colors hover:bg-surface/60",
					isInspected && "bg-surface/90",
				)}
			>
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
				{hasDetails ? (
					<button
						type="button"
						onClick={() =>
							openInspector({
								kind: "tool",
								id: call.id,
								harness,
								call,
								result,
								operation: operations[0],
								childSessions,
							})
						}
						aria-label={t("inspector.open")}
						title={t("inspector.open")}
						className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/60 opacity-0 transition-opacity hover:bg-hover hover:text-foreground group-hover/row:opacity-100 focus-visible:opacity-100"
					>
						<PanelRightOpen className="size-3" />
					</button>
				) : null}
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
				<ToolInlineDetail
					resolvedOps={resolvedOps}
					inputText={inputText}
					outputText={outputText}
					globalShowRawIo={showRawIo}
					localRawIo={localRawIo}
					onToggleRawIo={() => setLocalRawIo((value) => !value)}
					onInspect={(tab) =>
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
						)
					}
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
	const { settings } = useSettings();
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
	const maxHeightClass = boundedHeightClass(settings.workBlockMaxHeight);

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
					<ScrollArea
						className={maxHeightClass}
						overflow="y"
						contentClassName="pr-2"
					>
						{pairs.map((pair) => (
							<ToolRow
								key={`${pair.call.id}-${pair.call.order}`}
								pair={pair}
								harness={harness}
								showRawIo={showRawIo}
								childSessions={childSessions}
							/>
						))}
					</ScrollArea>
				</div>
			) : null}
		</div>
	);
}
