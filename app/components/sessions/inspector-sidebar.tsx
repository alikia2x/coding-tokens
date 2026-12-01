import { cn } from "cn";
import {
	Brain,
	ChevronDown,
	ChevronUp,
	Code2,
	Maximize2,
	Minimize2,
	PanelRightClose,
	Wrench,
	X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CodeViewer } from "~/components/code/code-viewer";
import { CopyButton } from "~/components/copy-button";
import {
	formatDisplayPath,
	IconForVerb,
	parseInputObject,
	resolveOperation,
	StructuredOpBody,
	ToolPayloadDrawer,
	VERB_LABEL_KEYS,
} from "~/components/tool-renderers";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { formatDateTime, formatLatency } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { useAppStore } from "~/lib/store";

const REMARK_PLUGINS = [remarkGfm];
const DEFAULT_WIDTH = 440;
const WIDE_WIDTH = 700;
const MIN_WIDTH = 360;
const MAX_WIDTH = 860;

export function InspectorSidebar({
	sessionCwd,
	canStepPrev = false,
	canStepNext = false,
	stepPositionLabel = null,
	onStep,
}: {
	sessionCwd?: string | null;
	canStepPrev?: boolean;
	canStepNext?: boolean;
	stepPositionLabel?: string | null;
	onStep?: (delta: -1 | 1) => void;
}) {
	const t = useT();
	const open = useAppStore((state) => state.sessionWorkspace.inspectorOpen);
	const tab = useAppStore((state) => state.sessionWorkspace.inspectorTab);
	const target = useAppStore((state) => state.sessionWorkspace.inspectedTarget);
	const closeInspector = useAppStore((state) => state.closeInspector);
	const setInspectorTab = useAppStore((state) => state.setInspectorTab);

	const [width, setWidth] = useState(DEFAULT_WIDTH);
	const [dragging, setDragging] = useState(false);
	const [diffMode, setDiffMode] = useState<"unified" | "split">("unified");
	const dragStartRef = useRef<{ x: number; startWidth: number } | null>(null);

	useEffect(() => {
		// Default to unified diff whenever switching inspected step to prevent horizontal clipping
		if (target?.id) setDiffMode("unified");
	}, [target?.id]);

	useEffect(() => {
		if (!dragging) return;
		const onMove = (event: PointerEvent) => {
			const drag = dragStartRef.current;
			if (!drag) return;
			const delta = drag.x - event.clientX;
			const next = Math.min(
				MAX_WIDTH,
				Math.max(MIN_WIDTH, drag.startWidth + delta),
			);
			setWidth(next);
		};
		const onUp = () => {
			setDragging(false);
			dragStartRef.current = null;
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		return () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};
	}, [dragging]);

	const toolResolution = useMemo(() => {
		if (target?.kind !== "tool") return null;
		const { call, result, harness, childSessions } = target;
		const inputText = call.kind === "tool_call" ? call.inputText : null;
		const outputText = result?.outputText ?? call.outputText ?? null;
		const inputObj = parseInputObject(inputText);
		const ops = call.operations?.length
			? call.operations
			: [
					{
						verb: "other" as const,
						rawName: call.name ?? "tool",
						target: "",
					},
				];
		const resolvedOps = ops.map((op) =>
			resolveOperation(op, inputObj, outputText, harness, childSessions),
		);
		return { inputText, outputText, resolvedOps };
	}, [target]);

	const copyValue = useMemo(() => {
		if (!target) return null;
		if (target.kind === "item") return target.item.text ?? null;
		if (!toolResolution) return null;
		if (tab === "raw") {
			const parts = [
				toolResolution.inputText,
				toolResolution.outputText,
			].filter(Boolean);
			return parts.length > 0 ? parts.join("\n\n") : null;
		}
		const first = toolResolution.resolvedOps[0];
		if (!first) return null;
		return (
			first.contentPreview ??
			first.diff?.unifiedDiff ??
			first.diff?.replacementPreview ??
			first.outputPreview ??
			first.command ??
			toolResolution.outputText ??
			toolResolution.inputText
		);
	}, [target, tab, toolResolution]);

	if (!open) return null;

	const singleResolved =
		toolResolution?.resolvedOps.length === 1
			? toolResolution.resolvedOps[0]
			: null;
	const singleDiff =
		singleResolved &&
		(singleResolved.detailKind === "file_edit" ||
			singleResolved.detailKind === "file_write") &&
		singleResolved.diff &&
		(singleResolved.diff.unifiedDiff ||
			singleResolved.diff.targetPreview ||
			singleResolved.diff.replacementPreview)
			? singleResolved.diff
			: null;
	const isWide = width >= 580;

	const { headerTitle, fullHeaderTitle } = (() => {
		if (!target) {
			const label = t("inspector.title");
			return { headerTitle: label, fullHeaderTitle: label };
		}
		if (target.kind === "tool") {
			const first = toolResolution?.resolvedOps[0];
			const firstOp = first?.op;
			if (!firstOp) {
				const fallback = target.call.name ?? t("inspector.title");
				return { headerTitle: fallback, fullHeaderTitle: fallback };
			}
			const verbKey = VERB_LABEL_KEYS[firstOp.verb];
			const action = verbKey ? t(verbKey) : firstOp.rawName;
			const rawTarget = first.filePath ?? firstOp.target;
			const compactTarget = rawTarget
				? formatDisplayPath(rawTarget, sessionCwd)
				: "";
			return {
				headerTitle: compactTarget ? `${action} ${compactTarget}` : action,
				fullHeaderTitle: rawTarget ? `${action} ${rawTarget}` : action,
			};
		}
		if (target.item.kind === "reasoning") {
			const label = t("session.thought");
			return { headerTitle: label, fullHeaderTitle: label };
		}
		if (target.item.role === "system") {
			const label = t("session.system");
			return { headerTitle: label, fullHeaderTitle: label };
		}
		if (target.item.role === "developer") {
			const label = t("session.developer");
			return { headerTitle: label, fullHeaderTitle: label };
		}
		const other = t("common.other");
		return { headerTitle: other, fullHeaderTitle: other };
	})();

	const timestamp =
		target?.kind === "tool"
			? target.call.timestamp
			: target?.kind === "item"
				? target.item.timestamp
				: null;

	const content = (
		<div className="flex h-full min-h-0 flex-col bg-background">
			<div className="flex h-11 shrink-0 items-center gap-1.5 px-3.5">
				<span className="shrink-0 text-muted-foreground">
					{target?.kind === "tool" && toolResolution?.resolvedOps[0] ? (
						<IconForVerb verb={toolResolution.resolvedOps[0].op.verb} />
					) : target?.kind === "item" && target.item.kind === "reasoning" ? (
						<Brain className="size-3.5" />
					) : (
						<Wrench className="size-3.5" />
					)}
				</span>
				<span
					className="min-w-0 flex-1 truncate text-[12.5px] font-medium"
					title={fullHeaderTitle}
				>
					{headerTitle}
				</span>
				{target?.kind === "tool" && target.call.durationMs ? (
					<span className="shrink-0 rounded-md bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular">
						{formatLatency(target.call.durationMs)}
					</span>
				) : null}

				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size="icon-xs"
							onClick={() => setWidth(isWide ? DEFAULT_WIDTH : WIDE_WIDTH)}
							aria-label={
								isWide
									? t("inspector.defaultWidth")
									: t("inspector.expandWidth")
							}
							className="hidden shrink-0 text-muted-foreground hover:text-foreground lg:inline-flex"
						>
							{isWide ? (
								<Minimize2 className="size-3.5" />
							) : (
								<Maximize2 className="size-3.5" />
							)}
						</Button>
					</TooltipTrigger>
					<TooltipContent side="bottom">
						{isWide ? t("inspector.defaultWidth") : t("inspector.expandWidth")}
					</TooltipContent>
				</Tooltip>

				{onStep ? (
					<div className="flex shrink-0 items-center gap-0.5">
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									variant="ghost"
									size="icon-xs"
									disabled={!canStepPrev}
									onClick={() => onStep(-1)}
									aria-label={t("inspector.previousStep")}
									className="text-muted-foreground hover:text-foreground"
								>
									<ChevronUp className="size-3.5" />
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">
								{t("inspector.previousStep")}
							</TooltipContent>
						</Tooltip>
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									variant="ghost"
									size="icon-xs"
									disabled={!canStepNext}
									onClick={() => onStep(1)}
									aria-label={t("inspector.nextStep")}
									className="text-muted-foreground hover:text-foreground"
								>
									<ChevronDown className="size-3.5" />
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">
								{t("inspector.nextStep")}
							</TooltipContent>
						</Tooltip>
					</div>
				) : null}

				{copyValue ? (
					<CopyButton value={copyValue} label={t("common.copy")} />
				) : null}

				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size="icon-xs"
							onClick={closeInspector}
							aria-label={t("common.close")}
							className="shrink-0 text-muted-foreground hover:text-foreground"
						>
							<PanelRightClose className="hidden size-3.5 lg:block" />
							<X className="size-3.5 lg:hidden" />
						</Button>
					</TooltipTrigger>
					<TooltipContent side="bottom">{t("common.close")}</TooltipContent>
				</Tooltip>
			</div>

			{target ? (
				<div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-3.5 pb-2">
					<div className="flex items-center gap-2">
						<div className="inline-flex items-center rounded-lg bg-surface p-0.5 text-[11px]">
							<button
								type="button"
								onClick={() => setInspectorTab("structured")}
								className={cn(
									"rounded-md px-2.5 py-0.5 transition-colors",
									tab === "structured"
										? "bg-card font-medium text-foreground shadow-2xs"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								{t("inspector.structured")}
							</button>
							<button
								type="button"
								onClick={() => setInspectorTab("raw")}
								className={cn(
									"inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 transition-colors",
									tab === "raw"
										? "bg-card font-medium text-foreground shadow-2xs"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								<Code2 className="size-3" />
								<span>{t("tool.rawIo")}</span>
							</button>
						</div>

						{tab === "structured" && singleDiff ? (
							<div className="flex items-center gap-2">
								<span className="flex items-center gap-1 font-mono text-[10.5px] tabular">
									{singleDiff.added > 0 ? (
										<span className="text-success">+{singleDiff.added}</span>
									) : null}
									{singleDiff.removed > 0 ? (
										<span className="text-destructive">
											-{singleDiff.removed}
										</span>
									) : null}
								</span>
								<div className="inline-flex items-center rounded-lg bg-surface p-0.5 text-[10.5px]">
									<button
										type="button"
										onClick={() => setDiffMode("unified")}
										className={cn(
											"rounded-md px-2 py-0.5 transition-colors",
											diffMode === "unified"
												? "bg-card font-medium text-foreground shadow-2xs"
												: "text-muted-foreground hover:text-foreground",
										)}
									>
										{t("diff.unified")}
									</button>
									<button
										type="button"
										onClick={() => setDiffMode("split")}
										className={cn(
											"rounded-md px-2 py-0.5 transition-colors",
											diffMode === "split"
												? "bg-card font-medium text-foreground shadow-2xs"
												: "text-muted-foreground hover:text-foreground",
										)}
									>
										{t("diff.split")}
									</button>
								</div>
							</div>
						) : null}
					</div>

					<div className="flex items-center gap-2 text-[10px] text-muted-foreground tabular">
						{stepPositionLabel ? <span>{stepPositionLabel}</span> : null}
						{timestamp ? <span>{formatDateTime(timestamp)}</span> : null}
					</div>
				</div>
			) : null}

			<ScrollArea
				className="min-h-0 flex-1"
				overflow="y"
				contentClassName={
					singleResolved && tab === "structured"
						? "pb-6 pt-2"
						: "px-3.5 pb-6 pt-2.5"
				}
			>
				{!target ? (
					<div className="px-3.5 py-16 text-center text-[12px] text-muted-foreground">
						{t("inspector.emptyHint")}
					</div>
				) : target.kind === "tool" && toolResolution ? (
					tab === "raw" ? (
						<ToolPayloadDrawer
							inputText={toolResolution.inputText}
							outputText={toolResolution.outputText}
							maxHeightClass={null}
							variant="flush"
						/>
					) : (
						<div className="space-y-4">
							{toolResolution.resolvedOps.map((resolved, idx) => (
								<StructuredOpBody
									// biome-ignore lint/suspicious/noArrayIndexKey: ordered operations in inspected call
									key={`${resolved.op.rawName}-${idx}`}
									resolved={resolved}
									allowSplitDiff
									hideViewerHeader={toolResolution.resolvedOps.length === 1}
									diffMode={diffMode}
									onDiffModeChange={setDiffMode}
									maxHeightClass={null}
									variant="flush"
								/>
							))}
						</div>
					)
				) : target.kind === "item" ? (
					tab === "raw" ? (
						<CodeViewer
							code={target.item.text ?? ""}
							language="plain"
							showLineNumbers={false}
							stripPrefixes={false}
							maxHeightClass={null}
							variant="flush"
						/>
					) : target.item.kind === "reasoning" && target.item.text ? (
						<div className="chat-markdown text-[13px] leading-6">
							<ReactMarkdown remarkPlugins={REMARK_PLUGINS}>
								{target.item.text}
							</ReactMarkdown>
						</div>
					) : (
						<CodeViewer
							code={target.item.text ?? ""}
							language="plain"
							showLineNumbers={false}
							stripPrefixes={false}
							maxHeightClass={null}
							variant="flush"
						/>
					)
				) : null}
			</ScrollArea>
		</div>
	);

	return (
		<>
			<aside
				aria-label={t("inspector.title")}
				style={{ width: `${width}px` }}
				className={cn(
					"relative hidden h-full shrink-0 border-l border-border-subtle lg:flex lg:flex-col animate-in fade-in-0 slide-in-from-right-2 duration-150",
					!dragging && "panel-transition",
				)}
			>
				<hr
					aria-orientation="vertical"
					onPointerDown={(event) => {
						event.preventDefault();
						dragStartRef.current = { x: event.clientX, startWidth: width };
						setDragging(true);
					}}
					className="absolute inset-y-0 -left-1 z-20 m-0 h-full w-2 cursor-col-resize border-0 transition-colors hover:bg-ring/25"
				/>
				{content}
			</aside>
			<div className="fixed inset-0 z-50 flex justify-end bg-background/60 backdrop-blur-xs lg:hidden">
				<button
					type="button"
					aria-label={t("common.close")}
					className="flex-1"
					onClick={closeInspector}
				/>
				<aside
					aria-label={t("inspector.title")}
					className="h-full w-[min(92vw,440px)] border-l border-border-subtle bg-background shadow-xl"
				>
					{content}
				</aside>
			</div>
		</>
	);
}
