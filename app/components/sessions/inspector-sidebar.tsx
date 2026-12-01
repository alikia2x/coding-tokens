import type { HarnessName, LinkedSessionSummary } from "@shared/types";
import { cn } from "cn";
import {
	ArrowLeft,
	Bot,
	Brain,
	ChevronDown,
	ChevronUp,
	Code2,
	FileCode2,
	WrapText,
	Wrench,
	X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CodeViewer } from "~/components/code/code-viewer";
import { CopyButton } from "~/components/copy-button";
import { ChatMarkdown } from "~/components/markdown/chat-markdown";
import { SessionRoleBadge } from "~/components/session-role-badge";
import { InspectorPushHistoryProvider } from "~/components/sessions/inspector-context";
import { InspectorFileView } from "~/components/sessions/inspector-file-view";
import { InspectorSubagentView } from "~/components/sessions/inspector-subagent-view";
import {
	formatCalmTarget,
	formatCompactSubagentTitle,
	formatDisplayPath,
	IconForVerb,
	parseInputObject,
	resolveOperation,
	StructuredOpBody,
	ToolPayloadDrawer,
	TwoTonePath,
	VERB_LABEL_KEYS,
} from "~/components/tool-renderers";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { formatCost, formatTokens, totalTokens } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { useFilePreview } from "~/lib/queries";
import {
	INSPECTOR_MAX_WIDTH,
	INSPECTOR_MIN_WIDTH,
	useAppStore,
} from "~/lib/store";

export function InspectorSidebar({
	sessionCwd,
	harness,
	childSessions = [],
	canStepPrev = false,
	canStepNext = false,
	onStep,
}: {
	sessionCwd?: string | null;
	harness?: HarnessName;
	childSessions?: LinkedSessionSummary[];
	canStepPrev?: boolean;
	canStepNext?: boolean;
	stepPositionLabel?: string | null;
	onStep?: (delta: -1 | 1) => void;
}) {
	const t = useT();
	const open = useAppStore((state) => state.sessionWorkspace.inspectorOpen);
	const width = useAppStore((state) => state.sessionWorkspace.inspectorWidth);
	const tab = useAppStore((state) => state.sessionWorkspace.inspectorTab);
	const codeWrap = useAppStore((state) => state.sessionWorkspace.codeWrap);
	const target = useAppStore((state) => state.sessionWorkspace.inspectedTarget);
	const inspectedHistory = useAppStore(
		(state) => state.sessionWorkspace.inspectedHistory,
	);
	const openInspector = useAppStore((state) => state.openInspector);
	const backInspector = useAppStore((state) => state.backInspector);
	const closeInspector = useAppStore((state) => state.closeInspector);
	const setInspectorTab = useAppStore((state) => state.setInspectorTab);
	const setInspectorWidth = useAppStore((state) => state.setInspectorWidth);
	const toggleCodeWrap = useAppStore((state) => state.toggleCodeWrap);

	const filePreview = useFilePreview(
		target?.kind === "file" ? target.path : null,
		target?.kind === "file" ? (target.cwd ?? sessionCwd) : null,
	);

	const [dragging, setDragging] = useState(false);
	const [diffMode, setDiffMode] = useState<"unified" | "split">("unified");
	const asideRef = useRef<HTMLElement>(null);
	const dragStartRef = useRef<{ x: number; startWidth: number } | null>(null);

	useEffect(() => {
		// Default to unified diff whenever switching inspected step to prevent horizontal clipping
		if (target?.id) setDiffMode("unified");
	}, [target?.id]);

	useEffect(() => {
		if (!dragging) return;
		const prevUserSelect = document.body.style.userSelect;
		const prevCursor = document.body.style.cursor;
		document.body.style.userSelect = "none";
		document.body.style.cursor = "col-resize";

		const onMove = (event: PointerEvent) => {
			const drag = dragStartRef.current;
			if (!drag) return;
			const delta = drag.x - event.clientX;
			const next = Math.min(
				INSPECTOR_MAX_WIDTH,
				Math.max(INSPECTOR_MIN_WIDTH, drag.startWidth + delta),
			);
			if (asideRef.current) {
				asideRef.current.style.width = `${next}px`;
			}
			setInspectorWidth(next);
		};
		const onUp = () => {
			setDragging(false);
			dragStartRef.current = null;
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
		return () => {
			document.body.style.userSelect = prevUserSelect;
			document.body.style.cursor = prevCursor;
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
		};
	}, [dragging, setInspectorWidth]);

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

	const showWrapToggle = Boolean(
		target &&
			(target.kind === "tool" ||
				target.kind === "item" ||
				target.kind === "file"),
	);

	const copyValue = useMemo(() => {
		if (!target || target.kind === "subagent") return null;
		if (target.kind === "file") {
			if (!filePreview.data || filePreview.data.binary) return null;
			return filePreview.data.content || null;
		}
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
	}, [target, tab, toolResolution, filePreview.data]);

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
	const isFlushViewer = Boolean(
		target?.kind === "file" ||
			target?.kind === "subagent" ||
			(singleResolved &&
				tab === "structured" &&
				((singleResolved.detailKind === "file_read" &&
					Boolean(singleResolved.contentPreview)) ||
					((singleResolved.detailKind === "file_edit" ||
						singleResolved.detailKind === "file_write") &&
						Boolean(
							singleDiff ||
								singleResolved.contentPreview ||
								singleResolved.outputPreview,
						)) ||
					singleResolved.detailKind === "command")),
	);

	const { actionPrefix, pathTitle, headerTitle, fullHeaderTitle } = (() => {
		if (!target) {
			const label = t("inspector.title");
			return {
				actionPrefix: "",
				pathTitle: null as string | null,
				headerTitle: label,
				fullHeaderTitle: label,
			};
		}
		if (target.kind === "subagent") {
			const roleLabel =
				target.childSession.subagentRole ||
				target.childSession.subagentType ||
				null;
			const title = formatCompactSubagentTitle(
				localizeLabel(t, target.childSession.title),
				roleLabel,
			);
			return {
				actionPrefix: "",
				pathTitle: null,
				headerTitle: title,
				fullHeaderTitle: target.childSession.title,
			};
		}
		if (target.kind === "file") {
			const compact = formatDisplayPath(target.path, target.cwd ?? sessionCwd);
			return {
				actionPrefix: "",
				pathTitle: compact,
				headerTitle: compact,
				fullHeaderTitle: target.path,
			};
		}
		if (target.kind === "tool") {
			const first = toolResolution?.resolvedOps[0];
			const firstOp = first?.op;
			if (!firstOp) {
				const fallback = target.call.name ?? t("inspector.title");
				return {
					actionPrefix: "",
					pathTitle: null,
					headerTitle: fallback,
					fullHeaderTitle: fallback,
				};
			}
			const verbKey = VERB_LABEL_KEYS[firstOp.verb];
			const action = verbKey ? t(verbKey) : firstOp.rawName;
			const rawTarget = first.filePath ?? firstOp.target;
			const isFileTarget = Boolean(
				first.filePath &&
					(first.detailKind === "file_read" ||
						first.detailKind === "file_edit" ||
						first.detailKind === "file_write" ||
						firstOp.verb === "list"),
			);
			const compactTarget = rawTarget
				? isFileTarget
					? formatDisplayPath(rawTarget, sessionCwd)
					: formatCalmTarget(rawTarget)
				: "";
			return {
				actionPrefix: action,
				pathTitle: isFileTarget && compactTarget ? compactTarget : null,
				headerTitle: compactTarget ? `${action} ${compactTarget}` : action,
				fullHeaderTitle: rawTarget ? `${action} ${rawTarget}` : action,
			};
		}
		if (target.item.kind === "reasoning") {
			const label = t("session.thought");
			return {
				actionPrefix: "",
				pathTitle: null,
				headerTitle: label,
				fullHeaderTitle: label,
			};
		}
		if (target.item.role === "system") {
			const label = t("session.system");
			return {
				actionPrefix: "",
				pathTitle: null,
				headerTitle: label,
				fullHeaderTitle: label,
			};
		}
		if (target.item.role === "developer") {
			const label = t("session.developer");
			return {
				actionPrefix: "",
				pathTitle: null,
				headerTitle: label,
				fullHeaderTitle: label,
			};
		}
		const other = t("common.other");
		return {
			actionPrefix: "",
			pathTitle: null,
			headerTitle: other,
			fullHeaderTitle: other,
		};
	})();

	const content = (
		<div className="flex h-full min-h-0 flex-col bg-background">
			<div className="flex min-h-11 shrink-0 items-center gap-1.5 border-b border-border-subtle/50 px-3.5 py-2">
				{inspectedHistory.length > 0 ? (
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								variant="ghost"
								size="icon-xs"
								onClick={backInspector}
								aria-label={t("inspector.back")}
								className="shrink-0 text-muted-foreground hover:text-foreground"
							>
								<ArrowLeft className="size-3.5" />
							</Button>
						</TooltipTrigger>
						<TooltipContent side="bottom">{t("inspector.back")}</TooltipContent>
					</Tooltip>
				) : null}
				<span className="shrink-0 text-muted-foreground/75">
					{target?.kind === "tool" && toolResolution?.resolvedOps[0] ? (
						<IconForVerb verb={toolResolution.resolvedOps[0].op.verb} />
					) : target?.kind === "item" && target.item.kind === "reasoning" ? (
						<Brain className="size-3.5" />
					) : target?.kind === "subagent" ? (
						<Bot className="size-3.5" />
					) : target?.kind === "file" ? (
						<FileCode2 className="size-3.5" />
					) : (
						<Wrench className="size-3.5" />
					)}
				</span>
				{pathTitle ? (
					<div
						className="flex min-w-0 flex-1 items-baseline gap-1.5"
						title={fullHeaderTitle}
					>
						{actionPrefix ? (
							<span className="shrink-0 text-[12px] text-muted-foreground">
								{actionPrefix}
							</span>
						) : null}
						<TwoTonePath
							path={pathTitle}
							className="min-w-0 flex-1"
							dirClassName="text-[11.5px]"
							baseClassName="text-[12.5px]"
						/>
					</div>
				) : (
					<span
						className={cn(
							"min-w-0 flex-1 truncate text-[12.5px] font-medium",
							target?.kind === "tool" || target?.kind === "subagent"
								? "select-text"
								: "select-none",
						)}
						title={fullHeaderTitle}
					>
						{headerTitle}
					</span>
				)}

				<div className="ml-auto flex shrink-0 items-center gap-1">
					{showWrapToggle ? (
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									variant={codeWrap ? "subtle" : "ghost"}
									size="icon-xs"
									onClick={toggleCodeWrap}
									aria-pressed={codeWrap}
									aria-label={t("inspector.wrapLines")}
									className={cn(
										"shrink-0",
										codeWrap
											? "text-foreground"
											: "text-muted-foreground hover:text-foreground",
									)}
								>
									<WrapText className="size-3.5" />
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">
								{t("inspector.wrapLines")}
							</TooltipContent>
						</Tooltip>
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
								className="shrink-0 text-muted-foreground hover:text-foreground lg:hidden"
							>
								<X className="size-3.5" />
							</Button>
						</TooltipTrigger>
						<TooltipContent side="bottom">{t("common.close")}</TooltipContent>
					</Tooltip>
				</div>
			</div>

			{target && (target.kind === "tool" || target.kind === "item") ? (
				<div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle px-3.5 py-1.5">
					<div className="flex min-w-0 items-center gap-2">
						<div className="inline-flex items-center rounded-lg bg-surface p-0.5 text-[11px]">
							<button
								type="button"
								onClick={() => setInspectorTab("structured")}
								className={cn(
									"rounded-md px-2.5 py-0.5 transition-colors",
									tab === "structured"
										? "bg-tab-active font-medium text-foreground ring-1 ring-border shadow-xs"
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
										? "bg-tab-active font-medium text-foreground ring-1 ring-border shadow-xs"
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
												? "bg-tab-active font-medium text-foreground ring-1 ring-border shadow-xs"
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
												? "bg-tab-active font-medium text-foreground ring-1 ring-border shadow-xs"
												: "text-muted-foreground hover:text-foreground",
										)}
									>
										{t("diff.split")}
									</button>
								</div>
							</div>
						) : null}
					</div>

					{onStep ? (
						<div className="ml-auto flex shrink-0 items-center gap-1">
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
				</div>
			) : null}

			<ScrollArea
				className="min-h-0 flex-1"
				overflow="y"
				contentClassName={isFlushViewer ? "pb-6" : "px-3.5 pb-6 pt-3"}
			>
				<InspectorPushHistoryProvider value={true}>
					{!target ? (
						<div className="space-y-6 py-4">
							<div className="px-2 py-8 text-center text-[12px] text-muted-foreground">
								{t("inspector.emptyHint")}
							</div>
							{open && childSessions.length > 0 ? (
								<div className="space-y-2 border-t border-border-subtle/50 pt-4">
									<div className="px-1 text-[11px] font-medium text-muted-foreground">
										{t("inspector.subagentsList")}
									</div>
									<div className="space-y-1">
										{childSessions.map((child) => {
											const childTokens = totalTokens(child.totals);
											const roleLabel =
												child.subagentRole || child.subagentType || null;
											const compactTitle = formatCompactSubagentTitle(
												localizeLabel(t, child.title),
												roleLabel,
											);
											return (
												<button
													key={child.key}
													type="button"
													onClick={() =>
														openInspector(
															{
																kind: "subagent",
																id: `subagent:${child.sessionId}`,
																harness: child.harness ?? harness,
																childSession: child,
																cwd: sessionCwd,
															},
															"structured",
														)
													}
													className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-hover/70"
												>
													<div className="min-w-0 flex-1">
														<div className="flex items-center gap-2">
															<Bot className="size-3.5 shrink-0 text-muted-foreground/75" />
															<span
																className="min-w-0 truncate font-medium text-foreground"
																title={child.title}
															>
																{compactTitle}
															</span>
															<SessionRoleBadge
																isReview={child.isReview}
																isSubagent={child.isSubagent}
																subagentRole={child.subagentRole}
																subagentType={child.subagentType}
																title={compactTitle}
															/>
														</div>
													</div>
													<div className="flex shrink-0 flex-col items-end gap-0.5 text-[10px] text-muted-foreground tabular">
														<span className="font-medium text-foreground/85">
															{formatCost(child.totals.costUsd)}
														</span>
														<span>{formatTokens(childTokens)}</span>
													</div>
												</button>
											);
										})}
									</div>
								</div>
							) : null}
						</div>
					) : target.kind === "subagent" ? (
						<InspectorSubagentView target={target} />
					) : target.kind === "file" ? (
						<InspectorFileView target={target} />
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
										harness={target.harness ?? harness}
										sessionCwd={sessionCwd}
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
							<ChatMarkdown
								content={target.item.text}
								sessionCwd={sessionCwd}
								childSessions={childSessions}
								harness={target.harness ?? harness}
								className="text-[13px] leading-6"
							/>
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
				</InspectorPushHistoryProvider>
			</ScrollArea>
		</div>
	);

	return (
		<>
			<aside
				ref={asideRef}
				aria-label={t("inspector.title")}
				aria-hidden={!open}
				inert={!open}
				style={{ width: open ? `${width}px` : "0px" }}
				className={cn(
					"relative hidden h-full shrink-0 overflow-hidden border-border-subtle lg:flex lg:flex-col",
					dragging
						? "transition-none"
						: "transition-[width,opacity,border-width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
					open
						? "border-l opacity-100"
						: "pointer-events-none border-l-0 opacity-0",
				)}
			>
				<div className="h-full shrink-0" style={{ width: `${width}px` }}>
					{content}
				</div>
				<hr
					aria-orientation="vertical"
					onPointerDown={(event) => {
						event.preventDefault();
						event.currentTarget.setPointerCapture?.(event.pointerId);
						dragStartRef.current = { x: event.clientX, startWidth: width };
						setDragging(true);
					}}
					onPointerMove={(event) => {
						const drag = dragStartRef.current;
						if (!drag) return;
						const delta = drag.x - event.clientX;
						const next = Math.min(
							INSPECTOR_MAX_WIDTH,
							Math.max(INSPECTOR_MIN_WIDTH, drag.startWidth + delta),
						);
						if (asideRef.current) {
							asideRef.current.style.width = `${next}px`;
						}
						setInspectorWidth(next);
					}}
					onPointerUp={(event) => {
						if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
							try {
								event.currentTarget.releasePointerCapture?.(event.pointerId);
							} catch {}
						}
						setDragging(false);
						dragStartRef.current = null;
					}}
					onPointerCancel={() => {
						setDragging(false);
						dragStartRef.current = null;
					}}
					className="absolute inset-y-0 -left-1 z-20 m-0 h-full w-2 cursor-col-resize border-0 transition-colors hover:bg-ring/25"
				/>
			</aside>
			{open ? (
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
			) : null}
		</>
	);
}
