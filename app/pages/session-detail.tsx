import type {
	DetailItem,
	LinkedSessionSummary,
	TurnSummary,
} from "@shared/types";
import {
	ArrowUpRight,
	ChevronLeft,
	FolderOpen,
	GitBranch,
	PanelLeftClose,
	PanelLeftOpen,
	PanelRightClose,
	PanelRightOpen,
	Search,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import { TopBarSlot } from "~/components/app-shell";
import { EmptyState } from "~/components/empty-state";
import { HarnessBadge, HarnessDot } from "~/components/harness-badge";
import { PageContainer } from "~/components/page-container";
import { SessionFindBar } from "~/components/session-find-bar";
import { SessionRoleBadge } from "~/components/session-role-badge";
import { SessionTurn } from "~/components/session-turn";
import { SessionUsagePopover } from "~/components/session-usage-panel";
import { DisplayPreferencesPopover } from "~/components/sessions/display-preferences";
import { InspectorSidebar } from "~/components/sessions/inspector-sidebar";
import {
	SessionExportPopover,
	type SingleExportOptions,
} from "~/components/sessions/session-export-popover";
import { SessionRail } from "~/components/sessions/session-rail";
import { pairChainItems } from "~/components/tool-renderers";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Skeleton } from "~/components/ui/skeleton";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { api } from "~/lib/api";
import {
	formatCost,
	formatNumber,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { useProgressiveLimit, useResolvedRange } from "~/lib/hooks";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import {
	useLiveSessionStream,
	useResolveSession,
	useSessionDetail,
} from "~/lib/queries";
import { useSettings } from "~/lib/settings";
import {
	type InspectedTarget,
	type SessionDetailFilters,
	useAppStore,
} from "~/lib/store";
import { sessionsPath } from "~/lib/time-range";
import { useSessionFind } from "~/lib/use-session-find";

function ExportResultDialog({
	exportedPath,
	exportError,
	onClose,
}: {
	exportedPath: string | null;
	exportError: string | null;
	onClose: () => void;
}) {
	const t = useT();
	const open = Boolean(exportedPath || exportError);
	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) onClose();
			}}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>
						{exportError
							? t("common.exportFailed")
							: t("common.exportMarkdown")}
					</DialogTitle>
				</DialogHeader>
				{exportError ? (
					<p className="text-[12px] text-destructive">{exportError}</p>
				) : (
					<div>
						<p className="text-[11px] text-muted-foreground">
							{t("common.savedTo")}
						</p>
						<p className="mt-1 break-all font-mono text-[11px]">
							{exportedPath}
						</p>
						<div className="mt-4 flex items-center justify-end gap-2">
							{exportedPath &&
							(exportedPath.includes("/") || exportedPath.includes("\\")) ? (
								<Button
									variant="outline"
									size="sm"
									onClick={() =>
										void api.revealPath(exportedPath).catch(() => {})
									}
								>
									<FolderOpen />
									{t("common.revealInFolder")}
								</Button>
							) : null}
							<Button size="sm" onClick={onClose}>
								{t("common.done")}
							</Button>
						</div>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}

function SubagentsPopover({
	childSessions,
}: {
	childSessions: LinkedSessionSummary[];
}) {
	const t = useT();
	const [open, setOpen] = useState(false);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<Tooltip>
				<TooltipTrigger asChild>
					<PopoverTrigger asChild>
						<Button
							variant={open ? "subtle" : "ghost"}
							size="sm"
							aria-label={t("session.subagents")}
							aria-expanded={open}
							className="h-7 gap-1.5 rounded-full px-2 text-muted-foreground hover:text-foreground"
						>
							<GitBranch className="size-3.5" />
							<span className="rounded-full bg-surface px-1.5 py-0.5 text-[10px] font-medium text-foreground tabular">
								{childSessions.length}
							</span>
						</Button>
					</PopoverTrigger>
				</TooltipTrigger>
				<TooltipContent side="bottom">{t("session.subagents")}</TooltipContent>
			</Tooltip>
			<PopoverContent
				align="end"
				sideOffset={8}
				className="w-96 rounded-xl p-2"
			>
				<div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
					<span>{t("session.subagents")}</span>
					<span className="tabular">
						{t("count.subagents", {
							count: childSessions.length,
							formatted: formatNumber(childSessions.length),
						})}
					</span>
				</div>
				<ScrollArea className="max-h-80" overflow="y">
					<div className="space-y-0.5">
						{childSessions.map((child) => {
							const childTokens = totalTokens(child.totals);
							return (
								<Link
									key={child.key}
									to={`/sessions/${child.harness}/${encodeURIComponent(child.sessionId)}`}
									onClick={() => setOpen(false)}
									className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-[12px] transition-colors hover:bg-hover/70"
								>
									<div className="min-w-0 flex-1">
										<div
											className="truncate font-medium text-foreground"
											title={child.title}
										>
											{localizeLabel(t, child.title)}
										</div>
										<div className="mt-1 flex items-center gap-1.5">
											<SessionRoleBadge
												isReview={child.isReview}
												isSubagent={child.isSubagent}
												subagentRole={child.subagentRole}
												subagentType={child.subagentType}
											/>
										</div>
									</div>
									<div className="flex shrink-0 flex-col items-end gap-0.5 text-[10px] text-muted-foreground tabular">
										<span className="font-medium text-foreground/85">
											{formatCost(child.totals.costUsd)}
										</span>
										<span>{formatTokens(childTokens)}</span>
									</div>
								</Link>
							);
						})}
					</div>
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}

function collectFinalAssistantIds(items: DetailItem[]): Set<string> {
	const byTurn = new Map<string, DetailItem[]>();
	for (const item of items) {
		if (item.kind !== "message" || item.role !== "assistant") continue;
		const list = byTurn.get(item.turnId) ?? [];
		list.push(item);
		byTurn.set(item.turnId, list);
	}
	const keep = new Set<string>();
	for (const assistants of byTurn.values()) {
		const explicitFinals = assistants.filter((a) => a.phase === "final");
		if (explicitFinals.length > 0) {
			for (const item of explicitFinals) keep.add(item.id);
			continue;
		}
		const lastUnknown = [...assistants]
			.reverse()
			.find((a) => a.phase === "unknown");
		const fallback = lastUnknown ?? assistants.at(-1);
		if (fallback) keep.add(fallback.id);
	}
	return keep;
}

function isSystemItem(item: DetailItem): boolean {
	return item.role === "system" || item.role === "developer";
}

function isOtherItem(item: DetailItem): boolean {
	return (
		!isSystemItem(item) && (item.kind === "other" || item.role === "other")
	);
}

function filterItems(
	items: DetailItem[],
	filters: SessionDetailFilters,
	finalAssistantIds: Set<string>,
): DetailItem[] {
	return items.filter((item) => {
		if (isSystemItem(item)) return filters.showSystem;
		if (item.kind === "tool_call" || item.kind === "tool_result") {
			return filters.showTools;
		}
		if (item.kind === "reasoning") return filters.showReasoning;
		if (isOtherItem(item)) return filters.showOther;
		if (
			item.kind === "message" &&
			item.role === "assistant" &&
			!filters.showIntermediate
		) {
			return finalAssistantIds.has(item.id);
		}
		return true;
	});
}

export function SessionIdRedirect() {
	const { sessionId = "" } = useParams();
	const [searchParams] = useSearchParams();
	const range = useResolvedRange();
	const t = useT();
	const resolved = useResolveSession(sessionId, Boolean(sessionId));

	if (resolved.isLoading) {
		return (
			<PageContainer className="py-6">
				<Skeleton className="h-6 w-64" />
				<Skeleton className="mt-3 h-4 w-40" />
			</PageContainer>
		);
	}

	if (resolved.data?.exact) {
		const target = resolved.data.exact;
		const qs = searchParams.toString();
		return (
			<Navigate
				to={`/sessions/${target.harness}/${encodeURIComponent(target.sessionId)}${qs ? `?${qs}` : ""}`}
				replace
			/>
		);
	}

	const matches = resolved.data?.matches ?? [];
	if (matches.length > 0) {
		return (
			<PageContainer className="py-6">
				<Link
					to={sessionsPath(range)}
					className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
				>
					<ChevronLeft className="size-3.5" />
					{t("common.sessions")}
				</Link>
				<h1 className="mt-4 text-[16px] font-medium">{sessionId}</h1>
				<div className="mt-4 space-y-1">
					{matches.map((match) => (
						<Link
							key={match.key}
							to={`/sessions/${match.harness}/${encodeURIComponent(match.sessionId)}`}
							className="flex items-center justify-between gap-4 rounded-xl bg-surface/55 px-4 py-3 transition-colors hover:bg-hover/75"
						>
							<div className="min-w-0 flex-1">
								<div className="truncate text-[13px] font-medium">
									{localizeLabel(t, match.title)}
								</div>
								<div className="mt-1 flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
									<span className="truncate">{match.sessionId}</span>
								</div>
							</div>
							<HarnessBadge harness={match.harness} />
						</Link>
					))}
				</div>
			</PageContainer>
		);
	}

	return (
		<PageContainer className="py-6">
			<Link
				to={sessionsPath(range)}
				className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
			>
				<ChevronLeft className="size-3.5" />
				{t("common.sessions")}
			</Link>
			<EmptyState
				title={t("empty.results")}
				description={sessionId}
				className="mt-6"
			/>
		</PageContainer>
	);
}

export function SessionDetailPage() {
	const { harness = "", sessionId = "" } = useParams();
	const [searchParams, setSearchParams] = useSearchParams();
	const range = useResolvedRange();
	const { settings } = useSettings();
	const t = useT();
	const backToSessionsPath = sessionsPath(range);

	const detail = useSessionDetail(harness, sessionId);
	const liveStream = useLiveSessionStream(
		harness,
		sessionId,
		Boolean(settings.liveTrackingEnabled ?? true) && Boolean(detail.data),
	);

	const filters = useAppStore((state) => state.sessionDetail.filters);
	const resetSessionFilters = useAppStore((state) => state.resetSessionFilters);
	const leftSidebarOpen = useAppStore(
		(state) => state.sessionWorkspace.leftSidebarOpen,
	);
	const inspectorOpen = useAppStore(
		(state) => state.sessionWorkspace.inspectorOpen,
	);
	const inspectorTab = useAppStore(
		(state) => state.sessionWorkspace.inspectorTab,
	);
	const inspectedTarget = useAppStore(
		(state) => state.sessionWorkspace.inspectedTarget,
	);
	const toggleLeftSidebar = useAppStore((state) => state.toggleLeftSidebar);
	const toggleInspector = useAppStore((state) => state.toggleInspector);
	const openInspector = useAppStore((state) => state.openInspector);

	const [exporting, setExporting] = useState(false);
	const [exportedPath, setExportedPath] = useState<string | null>(null);
	const [exportError, setExportError] = useState<string | null>(null);

	const conversationRef = useRef<HTMLDivElement>(null);

	const { filteredItems, counts, itemsByTurn, displayTurns } = useMemo(() => {
		const map = new Map<string, DetailItem[]>();
		const data = detail.data;
		if (!data) {
			return {
				filteredItems: [] as DetailItem[],
				counts: { tools: 0, reasoning: 0, interim: 0, system: 0, other: 0 },
				itemsByTurn: map,
				displayTurns: [] as TurnSummary[],
			};
		}

		const finalAssistantIds = collectFinalAssistantIds(data.items);
		let tools = 0;
		let reasoning = 0;
		let interim = 0;
		let system = 0;
		let other = 0;

		for (const item of data.items) {
			if (isSystemItem(item)) system += 1;
			else if (item.kind === "tool_call") tools += 1;
			else if (item.kind === "tool_result" && !item.toolCallId) tools += 1;
			else if (item.kind === "reasoning") reasoning += 1;
			else if (isOtherItem(item)) other += 1;
			else if (
				item.kind === "message" &&
				item.role === "assistant" &&
				!finalAssistantIds.has(item.id)
			) {
				interim += 1;
			}
		}

		const visible = filterItems(data.items, filters, finalAssistantIds);
		for (const item of visible) {
			const list = map.get(item.turnId) ?? [];
			list.push(item);
			map.set(item.turnId, list);
		}

		const ordered = data.turns.filter((turn) => map.has(turn.id));
		if (map.has("untracked")) {
			ordered.push({
				id: "untracked",
				index: -1,
				startedAt: null,
				endedAt: null,
				requests: 0,
				totals: data.summary.totals,
				models: [],
			});
		}

		return {
			filteredItems: visible,
			counts: { tools, reasoning, interim, system, other },
			itemsByTurn: map,
			displayTurns: ordered,
		};
	}, [detail.data, filters]);

	const contentVersion = detail.data
		? `${filteredItems.length}:${filters.showTools}:${filters.showReasoning}:${filters.showIntermediate}:${filters.showSystem}:${filters.showOther}:${detail.data.summary.lastActivityAt ?? 0}`
		: "";

	const find = useSessionFind({
		containerRef: conversationRef,
		contentVersion,
		searchParams,
		setSearchParams,
	});

	const detailKey = `${harness}:${sessionId}`;
	const storedTurnLimit = useAppStore(
		(state) => state.sessionDetail.turnLimits[detailKey] ?? 15,
	);
	const setSessionTurnLimit = useAppStore((state) => state.setSessionTurnLimit);
	const turnWindow = useProgressiveLimit(
		displayTurns.length,
		15,
		25,
		find.open || searchParams.has("find"),
		undefined,
		{
			limit: storedTurnLimit,
			onLimitChange: (next) => setSessionTurnLimit(detailKey, next),
		},
	);

	const data = detail.data;
	const summary = data?.summary;
	const childSessions = data?.childSessions ?? [];
	const isLive = Boolean(liveStream.isLive || summary?.isLive);

	const visibleTurns = useMemo(
		() => displayTurns.slice(0, turnWindow.limit),
		[displayTurns, turnWindow.limit],
	);

	const inspectableSteps = useMemo<InspectedTarget[]>(() => {
		if (!summary) return [];
		const list: InspectedTarget[] = [];
		for (const turn of displayTurns) {
			const turnItems = itemsByTurn.get(turn.id) ?? [];
			let pendingTools: DetailItem[] = [];
			const flushTools = () => {
				if (!pendingTools.length) return;
				for (const pair of pairChainItems(pendingTools)) {
					list.push({
						kind: "tool",
						id: pair.call.id,
						harness: summary.harness,
						call: pair.call,
						result: pair.result,
						operation: pair.operations[0],
						childSessions,
					});
				}
				pendingTools = [];
			};
			for (const item of turnItems) {
				if (item.kind === "tool_call" || item.kind === "tool_result") {
					pendingTools.push(item);
					continue;
				}
				flushTools();
				if (
					(item.kind === "reasoning" ||
						isSystemItem(item) ||
						isOtherItem(item)) &&
					item.text
				) {
					list.push({
						kind: "item",
						id: item.id,
						harness: summary.harness,
						item,
					});
				}
			}
			flushTools();
		}
		return list;
	}, [summary, displayTurns, itemsByTurn, childSessions]);

	const currentStepIndex = inspectedTarget
		? inspectableSteps.findIndex((step) => step.id === inspectedTarget.id)
		: -1;
	const canStepPrev = currentStepIndex > 0;
	const canStepNext =
		currentStepIndex >= 0 && currentStepIndex < inspectableSteps.length - 1;
	const stepPositionLabel =
		currentStepIndex >= 0
			? `${currentStepIndex + 1} / ${inspectableSteps.length}`
			: null;

	const handleStepInspect = (delta: -1 | 1) => {
		if (currentStepIndex < 0) return;
		const next = inspectableSteps[currentStepIndex + delta];
		if (!next) return;
		openInspector(next, inspectorTab);
	};

	async function exportMarkdown(options: SingleExportOptions): Promise<void> {
		setExporting(true);
		setExportError(null);
		try {
			const picked = await api.chooseExportDirectory().catch(() => ({
				supported: false,
				path: null,
				cancelled: false,
			}));
			if (picked.supported) {
				if (picked.cancelled || !picked.path) return;
				const result = await api.exportSession(
					harness,
					sessionId,
					options.level,
					picked.path,
					{
						includeTimestamps: options.includeTimestamps,
						includeTokenStats: options.includeTokenStats,
					},
				);
				setExportedPath(result.path);
				void api.revealPath(result.path).catch(() => {});
			} else {
				const filename = await api.downloadSessionMarkdown(
					harness,
					sessionId,
					options.level,
					{
						includeTimestamps: options.includeTimestamps,
						includeTokenStats: options.includeTokenStats,
					},
				);
				setExportedPath(filename);
			}
		} catch (error) {
			setExportError(error instanceof Error ? error.message : String(error));
		} finally {
			setExporting(false);
		}
	}

	const headerLeft = (
		<div className="flex min-w-0 flex-1 items-center gap-1.5">
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant="ghost"
						size="icon-xs"
						onClick={toggleLeftSidebar}
						aria-label={
							leftSidebarOpen
								? t("workspace.collapseSessionList")
								: t("workspace.expandSessionList")
						}
						className="shrink-0 text-muted-foreground hover:text-foreground"
					>
						{leftSidebarOpen ? (
							<PanelLeftClose className="size-3.5" />
						) : (
							<PanelLeftOpen className="size-3.5" />
						)}
					</Button>
				</TooltipTrigger>
				<TooltipContent side="bottom">
					{leftSidebarOpen
						? t("workspace.collapseSessionList")
						: t("workspace.expandSessionList")}
				</TooltipContent>
			</Tooltip>

			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant="ghost"
						size="icon-xs"
						asChild
						className="shrink-0 text-muted-foreground hover:text-foreground"
					>
						<Link to={backToSessionsPath} aria-label={t("nav.backToSessions")}>
							<ChevronLeft className="size-3.5" />
						</Link>
					</Button>
				</TooltipTrigger>
				<TooltipContent side="bottom">{t("nav.backToSessions")}</TooltipContent>
			</Tooltip>

			{summary ? (
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<HarnessDot harness={summary.harness} />
					<span className="hidden max-w-[140px] shrink-0 truncate text-[12px] text-muted-foreground md:inline">
						{localizeLabel(t, summary.projectName)}
					</span>
					<span className="hidden text-muted-foreground/40 md:inline">/</span>
					<h1
						className="min-w-0 truncate text-[13px] font-medium text-foreground"
						title={summary.title}
					>
						{localizeLabel(t, summary.title)}
					</h1>
					{isLive ? (
						<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success-surface px-2 py-0.5 text-[10px] font-medium text-success">
							<span className="size-1.5 animate-pulse rounded-full bg-success" />
							<span>{t("session.live")}</span>
						</span>
					) : null}
					<SessionRoleBadge
						isReview={summary.isReview}
						isSubagent={summary.isSubagent}
						subagentRole={summary.subagentRole}
						subagentType={summary.subagentType}
					/>
					{data?.parentSession ? (
						<Link
							to={`/sessions/${data.parentSession.harness}/${encodeURIComponent(data.parentSession.sessionId)}`}
							className="inline-flex max-w-44 shrink-0 items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-[10.5px] text-foreground/90 transition-colors hover:bg-hover"
							title={data.parentSession.title}
						>
							<ArrowUpRight className="size-3 shrink-0 text-muted-foreground" />
							<span className="hidden shrink-0 text-muted-foreground sm:inline">
								{t("session.parentShort")}
							</span>
							<span className="truncate font-medium">
								{localizeLabel(t, data.parentSession.title)}
							</span>
						</Link>
					) : null}
				</div>
			) : null}
		</div>
	);

	const headerRight = (
		<div className="flex shrink-0 items-center gap-1">
			{data && summary ? (
				<SessionUsagePopover
					summary={summary}
					stats={data.stats}
					turns={data.turns}
					subagentTotals={data.subagentTotals}
					combinedTotals={data.combinedTotals}
					subagentCount={childSessions.length}
				/>
			) : null}
			{childSessions.length > 0 ? (
				<SubagentsPopover childSessions={childSessions} />
			) : null}
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant={find.open ? "subtle" : "ghost"}
						size="icon-sm"
						onClick={find.toggle}
						aria-pressed={find.open}
						aria-label={t("common.find")}
						className="text-muted-foreground hover:text-foreground"
					>
						<Search className="size-4" />
					</Button>
				</TooltipTrigger>
				<TooltipContent side="bottom">{t("common.find")}</TooltipContent>
			</Tooltip>
			{data && data.items.length > 0 ? (
				<DisplayPreferencesPopover counts={counts} />
			) : null}
			<SessionExportPopover
				defaultDetailLevel={settings.defaultDetailLevel}
				exporting={exporting}
				iconOnly
				onExport={exportMarkdown}
			/>
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant={inspectorOpen ? "subtle" : "ghost"}
						size="icon-sm"
						onClick={toggleInspector}
						aria-pressed={inspectorOpen}
						aria-label={t("workspace.toggleInspector")}
						className="text-muted-foreground hover:text-foreground"
					>
						{inspectorOpen ? (
							<PanelRightClose className="size-4" />
						) : (
							<PanelRightOpen className="size-4" />
						)}
					</Button>
				</TooltipTrigger>
				<TooltipContent side="bottom">
					{t("workspace.toggleInspector")}
				</TooltipContent>
			</Tooltip>
		</div>
	);

	return (
		<TooltipProvider delayDuration={250}>
			<div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
				<TopBarSlot
					left={headerLeft}
					right={headerRight}
					hideDefaultLeft
					hideDefaultRight
					fallbackClassName="border-b border-border-subtle bg-background"
				/>

				<div className="flex min-h-0 flex-1 overflow-hidden">
					<SessionRail
						activeHarness={harness}
						activeSessionId={sessionId}
						activeChildSessions={childSessions}
					/>

					<div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
						<ScrollArea className="min-h-0 flex-1" overflow="y">
							<div className="mx-auto w-full max-w-[780px] px-4 pb-24 pt-5 sm:px-8">
								{detail.isLoading && !data ? (
									<div className="space-y-4">
										<Skeleton className="ml-auto h-12 w-72 rounded-2xl" />
										<Skeleton className="h-5 w-44 rounded-lg" />
										<Skeleton className="h-32 w-full rounded-xl" />
									</div>
								) : detail.isError ? (
									<EmptyState
										title={t("error.sessionLoad")}
										description={detail.error.message}
										action={
											<Button variant="outline" size="sm" asChild>
												<Link to={backToSessionsPath}>
													{t("nav.backToSessions")}
												</Link>
											</Button>
										}
									/>
								) : data && summary ? (
									<>
										{data.warnings.map((warning, index) => (
											<div
												// biome-ignore lint/suspicious/noArrayIndexKey: warning strings may repeat across sources
												key={`${index}:${warning}`}
												className="mb-3 rounded-xl bg-warning-surface px-3.5 py-2.5 text-[11.5px] text-warning"
											>
												{warning}
											</div>
										))}

										{data.items.length === 0 ? (
											<EmptyState
												className="mt-4"
												title={t("session.emptySession")}
											/>
										) : filteredItems.length === 0 ? (
											<EmptyState
												className="mt-4"
												title={t("session.emptyFiltered")}
												description={t("session.emptyFilteredHint")}
												action={
													<Button
														variant="outline"
														size="sm"
														onClick={() => resetSessionFilters()}
													>
														{t("common.reset")}
													</Button>
												}
											/>
										) : (
											<div ref={conversationRef}>
												{visibleTurns.map((turn) => (
													<SessionTurn
														key={turn.id}
														turn={turn}
														items={itemsByTurn.get(turn.id) ?? []}
														harness={summary.harness}
														sessionCwd={summary.cwd}
														showRawIo={filters.showRawIo}
														childSessions={childSessions}
													/>
												))}
												{turnWindow.hasMore ? (
													<div ref={turnWindow.sentinelRef} className="h-px" />
												) : null}
											</div>
										)}
									</>
								) : null}
							</div>
						</ScrollArea>
					</div>

					<InspectorSidebar
						sessionCwd={summary?.cwd}
						canStepPrev={canStepPrev}
						canStepNext={canStepNext}
						stepPositionLabel={stepPositionLabel}
						onStep={handleStepInspect}
					/>
				</div>

				<SessionFindBar
					open={find.open}
					draftQuery={find.draftQuery}
					committedQuery={find.committedQuery}
					matchIndex={find.matchIndex}
					matchCount={find.matchCount}
					inputRef={find.inputRef}
					onDraftChange={find.setDraftQuery}
					onSubmit={find.submit}
					onStep={find.step}
					onClear={find.clear}
				/>

				<ExportResultDialog
					exportedPath={exportedPath}
					exportError={exportError}
					onClose={() => {
						setExportedPath(null);
						setExportError(null);
					}}
				/>
			</div>
		</TooltipProvider>
	);
}
