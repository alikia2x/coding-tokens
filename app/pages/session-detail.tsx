import type {
	DetailItem,
	LinkedSessionSummary,
	SessionContentWidth,
	TurnSummary,
} from "@shared/types";
import { cn } from "cn";
import {
	ChevronLeft,
	FolderOpen,
	GitBranch,
	Loader2,
	PanelLeftOpen,
	PanelRightClose,
	PanelRightOpen,
	Search,
} from "lucide-react";
import {
	startTransition,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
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
	type ExportSubagentWindow,
	type ExportTurnOption,
	SessionExportPopover,
	type SingleExportOptions,
	type SingleExportProgress,
} from "~/components/sessions/session-export-popover";
import { SessionRail } from "~/components/sessions/session-rail";
import {
	formatCompactSubagentTitle,
	pairChainItems,
} from "~/components/tool-renderers";
import { TurnMinimap, type TurnMinimapEntry } from "~/components/turn-minimap";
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
import { ScrollArea, type ScrollAreaHandle } from "~/components/ui/scroll-area";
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
import { useResolvedRange } from "~/lib/hooks";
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

interface ExportDialogResult {
	path: string;
	filesWritten?: number;
	subagentCount?: number;
}

function ExportResultDialog({
	exportedResult,
	exportError,
	onClose,
}: {
	exportedResult: ExportDialogResult | null;
	exportError: string | null;
	onClose: () => void;
}) {
	const t = useT();
	const exportedPath = exportedResult?.path ?? null;
	const open = Boolean(exportedPath || exportError);
	const filesWritten = exportedResult?.filesWritten;
	const subagentCount = exportedResult?.subagentCount;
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
					<p className="select-text text-[12px] text-destructive">
						{exportError}
					</p>
				) : (
					<div>
						{filesWritten !== undefined &&
						filesWritten > 1 &&
						subagentCount !== undefined &&
						subagentCount > 0 ? (
							<p className="mb-3 text-[12px] font-medium">
								{t("sessions.exportFilesWithSubagents", {
									count: filesWritten,
									formatted: formatNumber(filesWritten),
									subagents: t("count.subagents", {
										count: subagentCount,
										formatted: formatNumber(subagentCount),
									}),
								})}
							</p>
						) : null}
						<p className="text-[11px] text-muted-foreground">
							{t("common.savedTo")}
						</p>
						<p className="mt-1 select-text break-all font-mono text-[11px]">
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
	sessionCwd,
}: {
	childSessions: LinkedSessionSummary[];
	sessionCwd?: string | null;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const openInspector = useAppStore((state) => state.openInspector);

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
							className={cn(
								"no-drag electrobun-webkit-app-region-no-drag h-7 select-none gap-1.5 rounded-lg px-2",
								!open && "text-muted-foreground hover:text-foreground",
							)}
						>
							<GitBranch className="size-3.5" />
							<span className="text-[11.5px] font-medium tabular">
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
									onClick={() => {
										openInspector(
											{
												kind: "subagent",
												id: `subagent:${child.sessionId}`,
												harness: child.harness,
												childSession: child,
												cwd: sessionCwd,
											},
											"structured",
										);
										setOpen(false);
									}}
									className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-hover/70"
								>
									<div className="min-w-0 flex-1">
										<div className="flex items-center gap-2">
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

function isIncomingAgentMessage(item: DetailItem): boolean {
	return item.kind === "other" && item.name === "agent_message";
}

function isSystemItem(item: DetailItem): boolean {
	return (
		!isIncomingAgentMessage(item) &&
		(item.role === "system" || item.role === "developer")
	);
}

function isOtherItem(item: DetailItem): boolean {
	return (
		!isSystemItem(item) &&
		!isIncomingAgentMessage(item) &&
		(item.kind === "other" || item.role === "other")
	);
}

function filterItems(
	items: DetailItem[],
	filters: SessionDetailFilters,
	finalAssistantIds: Set<string>,
): DetailItem[] {
	return items.filter((item) => {
		if (isIncomingAgentMessage(item)) return filters.showTools;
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
				<h1 className="mt-4 select-text text-[16px] font-medium">
					{sessionId}
				</h1>
				<div className="mt-4 space-y-1">
					{matches.map((match) => (
						<Link
							key={match.key}
							to={`/sessions/${match.harness}/${encodeURIComponent(match.sessionId)}`}
							className="flex items-center justify-between gap-4 rounded-xl bg-surface/55 px-4 py-3 transition-colors hover:bg-hover/75"
						>
							<div className="min-w-0 flex-1">
								<div className="select-text truncate text-[13px] font-medium">
									{localizeLabel(t, match.title)}
								</div>
								<div className="mt-1 flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
									<span className="select-text truncate">
										{match.sessionId}
									</span>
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
				descriptionClassName="select-text"
				className="mt-6"
			/>
		</PageContainer>
	);
}

function summarizeTurnPreview(
	turn: TurnSummary,
	turnItems: DetailItem[],
	fallbackLabel: string,
): { startedAt: number | null; promptText: string } {
	const userItem = turnItems.find(
		(item) => item.role === "user" && item.text?.trim(),
	);
	const fallbackItem = turnItems.find((item) => item.text?.trim());
	const rawText = userItem?.text ?? fallbackItem?.text ?? "";
	const snippet = rawText.replace(/\s+/gu, " ").trim().slice(0, 120);
	return {
		startedAt:
			turn.startedAt ?? userItem?.timestamp ?? fallbackItem?.timestamp ?? null,
		promptText: snippet || fallbackLabel,
	};
}

const EMPTY_ITEMS: DetailItem[] = [];
const EMPTY_CHILD_SESSIONS: LinkedSessionSummary[] = [];
const INITIAL_TURN_WINDOW = 8;
const TURN_WINDOW_STEP = 12;

const SESSION_CONTENT_WIDTH_CLASSES: Record<SessionContentWidth, string> = {
	narrow: "max-w-[680px]",
	standard: "max-w-[780px]",
	wide: "max-w-[980px]",
	full: "max-w-[1280px]",
};
const CONVERSATION_WIDTH_STORAGE_KEY = "coding-tokens:session-content-width-px";
const MIN_CONVERSATION_WIDTH_PX = 320;

function readStoredConversationWidth(): number | null {
	try {
		const raw = window.localStorage.getItem(CONVERSATION_WIDTH_STORAGE_KEY);
		if (!raw) return null;
		const parsed = Number(raw);
		if (!Number.isFinite(parsed) || parsed < MIN_CONVERSATION_WIDTH_PX) {
			return null;
		}
		return Math.round(parsed);
	} catch {
		return null;
	}
}

export function SessionDetailPage() {
	const { harness = "", sessionId = "" } = useParams();
	const [searchParams, setSearchParams] = useSearchParams();
	const range = useResolvedRange();
	const { settings } = useSettings();
	const t = useT();
	const backToSessionsPath = sessionsPath(range);
	const contentColumnRef = useRef<HTMLDivElement>(null);
	const [customContentWidth, setCustomContentWidth] = useState<number | null>(
		readStoredConversationWidth,
	);
	const [resizingContentSide, setResizingContentSide] = useState<
		"left" | "right" | null
	>(null);
	const contentDragRef = useRef<{
		side: "left" | "right";
		startX: number;
		startWidth: number;
	} | null>(null);

	useEffect(() => {
		if (!resizingContentSide) return;
		const prevCursor = document.body.style.cursor;
		const prevUserSelect = document.body.style.userSelect;
		document.body.style.cursor = "col-resize";
		document.body.style.userSelect = "none";
		const onMove = (event: PointerEvent) => {
			const drag = contentDragRef.current;
			if (!drag) return;
			const sign = drag.side === "right" ? 1 : -1;
			const nextWidth = Math.max(
				MIN_CONVERSATION_WIDTH_PX,
				Math.round(drag.startWidth + sign * (event.clientX - drag.startX) * 2),
			);
			setCustomContentWidth(nextWidth);
			try {
				window.localStorage.setItem(
					CONVERSATION_WIDTH_STORAGE_KEY,
					String(nextWidth),
				);
			} catch {
				// ignore storage restrictions
			}
		};
		const onEnd = () => {
			contentDragRef.current = null;
			setResizingContentSide(null);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onEnd);
		window.addEventListener("pointercancel", onEnd);
		return () => {
			document.body.style.cursor = prevCursor;
			document.body.style.userSelect = prevUserSelect;
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onEnd);
			window.removeEventListener("pointercancel", onEnd);
		};
	}, [resizingContentSide]);

	const beginContentResize = useCallback(
		(side: "left" | "right", event: React.PointerEvent<HTMLHRElement>) => {
			if (event.button !== 0) return;
			const el = contentColumnRef.current;
			const startWidth = el
				? el.getBoundingClientRect().width
				: (customContentWidth ?? 780);
			event.preventDefault();
			contentDragRef.current = {
				side,
				startX: event.clientX,
				startWidth,
			};
			setResizingContentSide(side);
		},
		[customContentWidth],
	);

	const resetContentWidth = useCallback(() => {
		setCustomContentWidth(null);
		try {
			window.localStorage.removeItem(CONVERSATION_WIDTH_STORAGE_KEY);
		} catch {
			// ignore storage restrictions
		}
	}, []);

	const detail = useSessionDetail(harness, sessionId);
	useLiveSessionStream(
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
	const resetInspectorTarget = useAppStore(
		(state) => state.resetInspectorTarget,
	);

	const [exportState, setExportState] = useState<{
		runId: number;
		sessionKey: string;
		progress: SingleExportProgress | null;
	} | null>(null);
	const exportRunIdRef = useRef(0);
	const exportAbortRef = useRef<AbortController | null>(null);
	const [exportedResult, setExportedResult] =
		useState<ExportDialogResult | null>(null);
	const [exportError, setExportError] = useState<string | null>(null);

	const conversationRef = useRef<HTMLDivElement>(null);
	const scrollAreaRef = useRef<ScrollAreaHandle>(null);
	const topSentinelRef = useRef<HTMLDivElement>(null);
	const bottomSentinelRef = useRef<HTMLDivElement>(null);
	const pendingScrollTurnRef = useRef<number | null>(null);
	const prependScrollAnchorRef = useRef<{
		turnIndex: number;
		top: number;
	} | null>(null);
	const urlTurnHandledRef = useRef<string | null>(null);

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
			if (isIncomingAgentMessage(item)) tools += 1;
			else if (isSystemItem(item)) system += 1;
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
	const activeDetailKeyRef = useRef(detailKey);
	activeDetailKeyRef.current = detailKey;
	const prevDetailKeyRef = useRef<string | null>(null);
	const [windowRange, setWindowRange] = useState<{
		key: string;
		start: number;
		end: number;
	}>({
		key: detailKey,
		start: 0,
		end: INITIAL_TURN_WINDOW,
	});
	const [activeTurnIndex, setActiveTurnIndex] = useState<number>(0);

	useEffect(() => {
		setWindowRange({
			key: detailKey,
			start: 0,
			end: INITIAL_TURN_WINDOW,
		});
		setActiveTurnIndex(0);
		pendingScrollTurnRef.current = null;
		prependScrollAnchorRef.current = null;
		urlTurnHandledRef.current = null;
		if (
			prevDetailKeyRef.current !== null &&
			prevDetailKeyRef.current !== detailKey
		) {
			resetInspectorTarget();
			setExportedResult(null);
			setExportError(null);
		}
		prevDetailKeyRef.current = detailKey;
	}, [detailKey, resetInspectorTarget]);

	useEffect(() => {
		return () => {
			exportRunIdRef.current += 1;
			exportAbortRef.current?.abort();
			exportAbortRef.current = null;
		};
	}, []);

	const forceAllTurns = find.open || searchParams.has("find");
	const activeStart =
		windowRange.key === detailKey
			? Math.max(
					0,
					Math.min(windowRange.start, Math.max(0, displayTurns.length - 1)),
				)
			: 0;
	const activeEnd =
		windowRange.key === detailKey
			? Math.min(
					displayTurns.length,
					Math.max(activeStart + INITIAL_TURN_WINDOW, windowRange.end),
				)
			: Math.min(displayTurns.length, INITIAL_TURN_WINDOW);

	const windowStart = forceAllTurns ? 0 : activeStart;
	const windowEnd = forceAllTurns ? displayTurns.length : activeEnd;
	const hasEarlierTurns = !forceAllTurns && windowStart > 0;
	const hasMoreTurns = !forceAllTurns && windowEnd < displayTurns.length;

	const data = detail.data;
	const summary = data?.summary;
	const childSessions = data?.childSessions ?? EMPTY_CHILD_SESSIONS;

	const visibleTurns = useMemo(
		() => displayTurns.slice(windowStart, windowEnd),
		[displayTurns, windowStart, windowEnd],
	);

	const minimapEntries = useMemo<TurnMinimapEntry[]>(() => {
		return displayTurns.map((turn, position) => {
			const turnItems = itemsByTurn.get(turn.id) ?? EMPTY_ITEMS;
			const turnNumber = turn.index >= 0 ? turn.index + 1 : position + 1;
			const preview = summarizeTurnPreview(
				turn,
				turnItems,
				turn.index >= 0
					? t("session.turnNumber", { index: turnNumber })
					: t("session.untracked"),
			);
			return {
				id: turn.id,
				index: turn.index,
				startedAt: preview.startedAt,
				promptText: preview.promptText,
			};
		});
	}, [displayTurns, itemsByTurn, t]);

	const exportTurnOptions = useMemo<ExportTurnOption[]>(() => {
		if (!data || data.turns.length <= 1) return [];
		const allItemsByTurn = new Map<string, DetailItem[]>();
		for (const item of data.items) {
			const list = allItemsByTurn.get(item.turnId) ?? [];
			list.push(item);
			allItemsByTurn.set(item.turnId, list);
		}
		return data.turns.map((turn, position) => {
			const turnNumber = turn.index >= 0 ? turn.index + 1 : position + 1;
			const turnItems = allItemsByTurn.get(turn.id) ?? EMPTY_ITEMS;
			const preview = summarizeTurnPreview(
				turn,
				turnItems,
				t("session.turnNumber", { index: turnNumber }),
			);
			let minTs = Infinity;
			let maxTs = -Infinity;
			const consider = (ts: number | null | undefined) => {
				if (ts !== null && ts !== undefined && Number.isFinite(ts)) {
					if (ts < minTs) minTs = ts;
					if (ts > maxTs) maxTs = ts;
				}
			};
			consider(turn.startedAt);
			consider(turn.endedAt);
			for (const item of turnItems) {
				consider(item.timestamp);
			}
			return {
				turnNumber,
				startedAt: preview.startedAt,
				startMs: minTs <= maxTs ? minTs : preview.startedAt,
				endMs: minTs <= maxTs ? maxTs : preview.startedAt,
				promptText: preview.promptText,
			};
		});
	}, [data, t]);

	const exportSubagents = useMemo<ExportSubagentWindow[]>(
		() =>
			childSessions.map((child) => ({
				startedAt: child.startedAt,
				endedAt: child.lastActivityAt ?? child.startedAt,
			})),
		[childSessions],
	);

	const currentExportTurn =
		exportTurnOptions.length > 0 && activeTurnIndex >= 0
			? Math.min(exportTurnOptions.length, Math.max(1, activeTurnIndex + 1))
			: undefined;

	const scrollToMountedTurn = useCallback(
		(turnIndex: number, behavior: ScrollBehavior = "auto"): boolean => {
			const container = conversationRef.current;
			const viewport = scrollAreaRef.current?.getViewport();
			if (!container || !viewport) return false;
			const targetEl = container.querySelector<HTMLElement>(
				`[data-turn-index="${turnIndex}"]`,
			);
			if (!targetEl) return false;
			const offset =
				targetEl.getBoundingClientRect().top -
				viewport.getBoundingClientRect().top +
				viewport.scrollTop;
			if (typeof viewport.scrollTo === "function") {
				viewport.scrollTo({ top: Math.max(0, offset - 12), behavior });
			} else {
				viewport.scrollTop = Math.max(0, offset - 12);
			}
			return true;
		},
		[],
	);

	const handleSelectTurn = useCallback(
		(turnIndex: number) => {
			const idx = displayTurns.findIndex((turn) => turn.index === turnIndex);
			if (idx < 0) return;
			setActiveTurnIndex(turnIndex);
			if (forceAllTurns || (idx >= windowStart && idx < windowEnd)) {
				scrollToMountedTurn(turnIndex, "smooth");
				return;
			}
			const nextStart = Math.max(0, idx - 5);
			const nextEnd = Math.min(displayTurns.length, idx + 8);
			pendingScrollTurnRef.current = turnIndex;
			setWindowRange({
				key: detailKey,
				start: nextStart,
				end: nextEnd,
			});
		},
		[
			displayTurns,
			forceAllTurns,
			windowStart,
			windowEnd,
			detailKey,
			scrollToMountedTurn,
		],
	);

	const handleLoadEarlierTurns = useCallback(() => {
		const firstMountedTurn = visibleTurns[0];
		const container = conversationRef.current;
		if (firstMountedTurn && container) {
			const firstEl = container.querySelector<HTMLElement>(
				`[data-turn-index="${firstMountedTurn.index}"]`,
			);
			if (firstEl) {
				prependScrollAnchorRef.current = {
					turnIndex: firstMountedTurn.index,
					top: firstEl.getBoundingClientRect().top,
				};
			}
		}
		setWindowRange({
			key: detailKey,
			start: Math.max(0, windowStart - TURN_WINDOW_STEP),
			end: windowEnd,
		});
	}, [visibleTurns, detailKey, windowStart, windowEnd]);

	useLayoutEffect(() => {
		const anchor = prependScrollAnchorRef.current;
		if (!anchor || windowStart < 0) return;
		prependScrollAnchorRef.current = null;
		const viewport = scrollAreaRef.current?.getViewport();
		const container = conversationRef.current;
		if (!viewport || !container) return;
		const el = container.querySelector<HTMLElement>(
			`[data-turn-index="${anchor.turnIndex}"]`,
		);
		if (!el) return;
		const delta = el.getBoundingClientRect().top - anchor.top;
		if (Math.abs(delta) > 0.5) {
			viewport.scrollTop += delta;
		}
	}, [windowStart]);

	useEffect(() => {
		const pending = pendingScrollTurnRef.current;
		if (pending === null || visibleTurns.length === 0) return;
		if (scrollToMountedTurn(pending, "auto")) {
			pendingScrollTurnRef.current = null;
		}
	}, [visibleTurns, scrollToMountedTurn]);

	useEffect(() => {
		const turnParam = searchParams.get("turn");
		if (!turnParam || displayTurns.length === 0) return;
		const sig = `${detailKey}:${turnParam}`;
		if (urlTurnHandledRef.current === sig) return;
		const numeric = Number(turnParam);
		if (!Number.isFinite(numeric)) return;
		const match =
			displayTurns.find((turn) => turn.index === numeric) ??
			displayTurns.find((turn) => turn.index + 1 === numeric);
		if (!match) return;
		urlTurnHandledRef.current = sig;
		handleSelectTurn(match.index);
	}, [searchParams, displayTurns, detailKey, handleSelectTurn]);

	useEffect(() => {
		if (!hasEarlierTurns) return;
		const node = topSentinelRef.current;
		if (!node || typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					startTransition(() => {
						handleLoadEarlierTurns();
					});
				}
			},
			{ rootMargin: "320px 0px" },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [hasEarlierTurns, handleLoadEarlierTurns]);

	useEffect(() => {
		if (!hasMoreTurns) return;
		const node = bottomSentinelRef.current;
		if (!node || typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					startTransition(() => {
						setWindowRange((prev) => {
							const baseStart = prev.key === detailKey ? prev.start : 0;
							const baseEnd =
								prev.key === detailKey ? prev.end : INITIAL_TURN_WINDOW;
							return {
								key: detailKey,
								start: baseStart,
								end: Math.min(displayTurns.length, baseEnd + TURN_WINDOW_STEP),
							};
						});
					});
				}
			},
			{ rootMargin: "400px 0px" },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [hasMoreTurns, detailKey, displayTurns.length]);

	useEffect(() => {
		const viewport = scrollAreaRef.current?.getViewport();
		if (!viewport || displayTurns.length === 0 || visibleTurns.length === 0) {
			return;
		}
		let rafId: number | null = null;
		const updateActiveFromScroll = () => {
			rafId = null;
			const container = conversationRef.current;
			if (!container) return;
			const sections = Array.from(
				container.querySelectorAll<HTMLElement>("[data-turn-index]"),
			);
			if (sections.length === 0) return;

			const atBottom =
				viewport.scrollHeight > viewport.clientHeight + 8 &&
				viewport.scrollTop + viewport.clientHeight >=
					viewport.scrollHeight - 40;
			if (atBottom) {
				const lastIndex = Number(sections.at(-1)?.dataset.turnIndex);
				if (Number.isFinite(lastIndex)) {
					setActiveTurnIndex((prev) => (prev === lastIndex ? prev : lastIndex));
					return;
				}
			}

			const viewportRect = viewport.getBoundingClientRect();
			const anchorY = viewportRect.top + viewportRect.height * 0.28;
			let candidate: number | null = null;
			for (const section of sections) {
				const rawIndex = Number(section.dataset.turnIndex);
				if (!Number.isFinite(rawIndex)) continue;
				const rect = section.getBoundingClientRect();
				if (rect.top <= anchorY || candidate === null) {
					candidate = rawIndex;
				}
				if (rect.bottom >= anchorY && rect.top <= anchorY) {
					candidate = rawIndex;
					break;
				}
				if (rect.top > anchorY) break;
			}
			if (candidate !== null) {
				setActiveTurnIndex((prev) => (prev === candidate ? prev : candidate));
			}
		};
		updateActiveFromScroll();
		const onScroll = () => {
			if (rafId !== null) return;
			rafId = window.requestAnimationFrame(updateActiveFromScroll);
		};
		viewport.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			viewport.removeEventListener("scroll", onScroll);
			if (rafId !== null) window.cancelAnimationFrame(rafId);
		};
	}, [displayTurns.length, visibleTurns]);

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

	const handleStepInspect = useCallback(
		(delta: -1 | 1) => {
			if (currentStepIndex < 0) return;
			const next = inspectableSteps[currentStepIndex + delta];
			if (!next) return;
			openInspector(next, inspectorTab);
		},
		[currentStepIndex, inspectableSteps, openInspector, inspectorTab],
	);

	useEffect(() => {
		const onToggleExpandAll = () => {
			const container = conversationRef.current;
			if (!container) return;
			const buttons = Array.from(
				container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
			).filter(
				(button) =>
					!button.closest("[data-work-group-scroll]") &&
					!button.querySelector(":scope > .min-w-0.flex-1"),
			);
			if (buttons.length === 0) return;
			const hasCollapsed = buttons.some(
				(button) => button.getAttribute("aria-expanded") !== "true",
			);
			for (const button of buttons) {
				const isExpanded = button.getAttribute("aria-expanded") === "true";
				if (hasCollapsed ? !isExpanded : isExpanded) {
					button.click();
				}
			}
		};
		window.addEventListener(
			"coding-tokens:toggle-expand-all",
			onToggleExpandAll,
		);
		return () =>
			window.removeEventListener(
				"coding-tokens:toggle-expand-all",
				onToggleExpandAll,
			);
	}, []);

	useEffect(() => {
		const stepTurn = (delta: 1 | -1) => {
			if (displayTurns.length === 0) return;
			const currentPos = displayTurns.findIndex(
				(turn) => turn.index === activeTurnIndex,
			);
			const nextPos =
				currentPos < 0
					? delta > 0
						? 0
						: displayTurns.length - 1
					: Math.max(0, Math.min(displayTurns.length - 1, currentPos + delta));
			const target = displayTurns[nextPos];
			if (!target) return;
			handleSelectTurn(target.index);
		};
		const onNextTurn = () => stepTurn(1);
		const onPrevTurn = () => stepTurn(-1);
		window.addEventListener("coding-tokens:turn-next", onNextTurn);
		window.addEventListener("coding-tokens:turn-prev", onPrevTurn);
		return () => {
			window.removeEventListener("coding-tokens:turn-next", onNextTurn);
			window.removeEventListener("coding-tokens:turn-prev", onPrevTurn);
		};
	}, [displayTurns, activeTurnIndex, handleSelectTurn]);

	const isExportingCurrentSession = exportState?.sessionKey === detailKey;
	const currentExportProgress = isExportingCurrentSession
		? exportState.progress
		: null;

	const cancelExport = useCallback(() => {
		exportRunIdRef.current += 1;
		exportAbortRef.current?.abort();
		exportAbortRef.current = null;
		setExportState(null);
	}, []);

	async function exportMarkdown(options: SingleExportOptions): Promise<void> {
		const targetHarness = harness;
		const targetSessionId = sessionId;
		const targetSessionKey = detailKey;
		if (exportState?.sessionKey === targetSessionKey) return;

		exportAbortRef.current?.abort();
		exportAbortRef.current = null;

		const runId = exportRunIdRef.current + 1;
		exportRunIdRef.current = runId;
		const controller = new AbortController();
		exportAbortRef.current = controller;

		const estimatedTotal = options.includeSubagents
			? 1 + childSessions.length
			: 1;
		setExportError(null);
		setExportedResult(null);
		setExportState({
			runId,
			sessionKey: targetSessionKey,
			progress: { completed: 0, total: estimatedTotal },
		});

		const isCurrentRun = () =>
			exportRunIdRef.current === runId && !controller.signal.aborted;
		const isCurrentSession = () =>
			isCurrentRun() && activeDetailKeyRef.current === targetSessionKey;

		try {
			const picked = await api.chooseExportDirectory().catch(() => ({
				supported: false,
				path: null,
				cancelled: false,
			}));
			if (!isCurrentSession()) return;

			const exportOptions = {
				includeTimestamps: options.includeTimestamps,
				includeTokenStats: options.includeTokenStats,
				includeReasoning: options.includeReasoning,
				includeAgentMessages: options.includeAgentMessages,
				includeSubagents: options.includeSubagents,
				...(options.scopeSubagentsToRange !== undefined
					? { scopeSubagentsToRange: options.scopeSubagentsToRange }
					: {}),
				...(options.turnStart !== undefined
					? { turnStart: options.turnStart }
					: {}),
				...(options.turnEnd !== undefined ? { turnEnd: options.turnEnd } : {}),
			};
			const onProgress = (progress: SingleExportProgress) => {
				if (!isCurrentRun()) return;
				setExportState((prev) =>
					prev && prev.runId === runId ? { ...prev, progress } : prev,
				);
			};

			if (picked.supported) {
				if (picked.cancelled || !picked.path) return;
				const result = await api.exportSessionStream(
					targetHarness,
					targetSessionId,
					options.level,
					{
						...exportOptions,
						directory: picked.path,
						signal: controller.signal,
						onProgress,
					},
				);
				if (!isCurrentSession()) return;
				setExportedResult({
					path: result.path,
					filesWritten: result.filesWritten,
					subagentCount: result.subagentCount,
				});
				void api.revealPath(result.path).catch(() => {});
			} else {
				const result = await api.exportSessionStream(
					targetHarness,
					targetSessionId,
					options.level,
					{
						...exportOptions,
						download: true,
						signal: controller.signal,
						onProgress,
					},
				);
				if (!isCurrentSession()) return;
				setExportedResult({
					path: result.filename || result.path,
					filesWritten: result.filesWritten,
					subagentCount: result.subagentCount,
				});
			}
		} catch (error) {
			if (
				controller.signal.aborted ||
				(error instanceof DOMException && error.name === "AbortError") ||
				(error instanceof Error && error.name === "AbortError")
			) {
				return;
			}
			if (!isCurrentSession()) return;
			setExportError(error instanceof Error ? error.message : String(error));
		} finally {
			if (exportAbortRef.current === controller) {
				exportAbortRef.current = null;
			}
			if (exportRunIdRef.current === runId) {
				setExportState(null);
			}
		}
	}

	const headerLeft = (
		<div className="flex min-w-0 flex-1 select-none items-center gap-1.5">
			{summary ? (
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<HarnessDot harness={summary.harness} />
					<Link
						to={sessionsPath(
							range,
							summary.cwd ? { project: summary.cwd } : undefined,
						)}
						className="no-drag electrobun-webkit-app-region-no-drag hidden max-w-[140px] shrink-0 select-none truncate text-[12px] text-muted-foreground transition-colors hover:text-foreground md:inline"
					>
						{localizeLabel(t, summary.projectName)}
					</Link>
					<span className="hidden select-none text-muted-foreground/40 md:inline">
						/
					</span>
					{data?.parentSession ? (
						<>
							<Link
								to={`/sessions/${data.parentSession.harness}/${encodeURIComponent(data.parentSession.sessionId)}`}
								className="no-drag electrobun-webkit-app-region-no-drag max-w-[140px] shrink-0 select-none truncate text-[12px] text-muted-foreground transition-colors hover:text-foreground sm:max-w-[180px]"
								title={data.parentSession.title}
							>
								{formatCompactSubagentTitle(
									localizeLabel(t, data.parentSession.title),
									null,
								)}
							</Link>
							<span className="select-none text-muted-foreground/40">/</span>
						</>
					) : null}
					{(() => {
						const rawTitle = localizeLabel(t, summary.title);
						const displayTitle =
							summary.isSubagent || summary.isReview
								? formatCompactSubagentTitle(rawTitle, null)
								: rawTitle;
						return (
							<>
								<h1
									className="min-w-0 select-none truncate text-[13px] font-medium text-foreground"
									title={summary.title}
								>
									{displayTitle}
								</h1>
								<SessionRoleBadge
									isReview={summary.isReview}
									isSubagent={summary.isSubagent}
									subagentRole={summary.subagentRole}
									subagentType={summary.subagentType}
									title={displayTitle}
								/>
							</>
						);
					})()}
				</div>
			) : null}
		</div>
	);

	const headerRight = (
		<div className="flex shrink-0 select-none items-center gap-1">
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
				<SubagentsPopover
					childSessions={childSessions}
					sessionCwd={summary?.cwd}
				/>
			) : null}
			{(data && summary) || childSessions.length > 0 ? (
				<span
					aria-hidden="true"
					className="mx-0.5 h-3.5 w-px bg-border-subtle"
				/>
			) : null}
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant={find.open ? "subtle" : "ghost"}
						size="icon-sm"
						onClick={find.toggle}
						aria-pressed={find.open}
						aria-label={t("common.find")}
						className={cn(
							"no-drag electrobun-webkit-app-region-no-drag select-none",
							!find.open && "text-muted-foreground hover:text-foreground",
						)}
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
				key={detailKey}
				sessionKey={detailKey}
				defaultDetailLevel={settings.defaultDetailLevel}
				exporting={isExportingCurrentSession}
				exportProgress={currentExportProgress}
				iconOnly
				subagentCount={childSessions.length}
				subagents={exportSubagents}
				turnOptions={exportTurnOptions}
				currentTurn={currentExportTurn}
				onExport={exportMarkdown}
				onCancelExport={cancelExport}
			/>
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant={inspectorOpen ? "subtle" : "ghost"}
						size="icon-sm"
						onClick={toggleInspector}
						aria-pressed={inspectorOpen}
						aria-label={t("workspace.toggleInspector")}
						className={cn(
							"no-drag electrobun-webkit-app-region-no-drag select-none",
							!inspectorOpen && "text-muted-foreground hover:text-foreground",
						)}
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
					<SessionRail activeHarness={harness} activeSessionId={sessionId} />

					<div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
						{!leftSidebarOpen ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant="ghost"
										size="icon-xs"
										onClick={toggleLeftSidebar}
										aria-label={t("workspace.expandSessionList")}
										className="absolute left-3 top-3 z-20 size-7 rounded-lg border border-border-subtle bg-surface/80 text-muted-foreground shadow-xs backdrop-blur-xs hover:bg-hover hover:text-foreground"
									>
										<PanelLeftOpen className="size-3.5" />
									</Button>
								</TooltipTrigger>
								<TooltipContent side="right">
									{t("workspace.expandSessionList")}
								</TooltipContent>
							</Tooltip>
						) : null}
						{data && summary && minimapEntries.length >= 2 ? (
							<TurnMinimap
								entries={minimapEntries}
								activeTurnIndex={activeTurnIndex}
								onSelectTurn={handleSelectTurn}
							/>
						) : null}
						{isExportingCurrentSession ? (
							<div
								role="status"
								aria-live="polite"
								data-testid="session-export-status-pill"
								className="absolute bottom-4 right-4 z-30 w-[min(calc(100%-2rem),320px)] rounded-xl border border-border/70 bg-popover/95 px-3.5 py-2.5 shadow-lg backdrop-blur-md"
							>
								<div className="flex items-center justify-between gap-2">
									<div className="flex min-w-0 flex-1 items-center gap-2">
										<Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
										<span className="truncate text-[12px] font-medium text-foreground">
											{t("common.exporting")}
										</span>
										{currentExportProgress &&
										currentExportProgress.total > 1 ? (
											<span className="shrink-0 text-[11px] text-muted-foreground tabular">
												{formatNumber(currentExportProgress.completed)} /{" "}
												{formatNumber(currentExportProgress.total)}
											</span>
										) : null}
									</div>
									<Button
										type="button"
										variant="ghost"
										size="xs"
										data-testid="session-export-pill-cancel"
										onClick={cancelExport}
										className="h-6 shrink-0 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
									>
										{t("common.cancel")}
									</Button>
								</div>
								{currentExportProgress?.currentTitle ? (
									<p className="mt-1 truncate text-[11px] text-muted-foreground">
										{currentExportProgress.currentTitle}
									</p>
								) : null}
								<div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
									{currentExportProgress && currentExportProgress.total > 1 ? (
										<div
											className="h-full bg-foreground transition-[width] duration-150"
											style={{
												width: `${Math.max(
													6,
													Math.min(
														100,
														Math.round(
															(currentExportProgress.completed /
																currentExportProgress.total) *
																100,
														),
													),
												)}%`,
											}}
										/>
									) : (
										<div className="h-full w-2/5 animate-pulse rounded-full bg-foreground/75" />
									)}
								</div>
							</div>
						) : null}
						<ScrollArea
							ref={scrollAreaRef}
							className="min-h-0 flex-1"
							overflow="y"
						>
							<div
								ref={contentColumnRef}
								style={
									customContentWidth !== null
										? { maxWidth: `${customContentWidth}px` }
										: undefined
								}
								className={cn(
									"relative mx-auto w-full px-4 pb-24 pt-5 sm:px-8 xl:px-11",
									customContentWidth === null &&
										SESSION_CONTENT_WIDTH_CLASSES[
											settings.sessionContentWidth ?? "standard"
										],
									!leftSidebarOpen && "max-lg:pt-14",
								)}
							>
								<hr
									aria-orientation="vertical"
									aria-label={t("settings.sessionContentWidth")}
									data-conversation-resize="left"
									onPointerDown={(event) => beginContentResize("left", event)}
									onDoubleClick={resetContentWidth}
									className={cn(
										"group absolute inset-y-0 -left-1.5 z-20 m-0 hidden h-full w-3 cursor-col-resize touch-none border-0 bg-transparent md:block",
										"after:absolute after:inset-y-4 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:rounded-full after:transition-colors",
										resizingContentSide === "left"
											? "after:bg-primary/60"
											: "after:bg-transparent hover:after:bg-border/80",
									)}
								/>
								<hr
									aria-orientation="vertical"
									aria-label={t("settings.sessionContentWidth")}
									data-conversation-resize="right"
									onPointerDown={(event) => beginContentResize("right", event)}
									onDoubleClick={resetContentWidth}
									className={cn(
										"group absolute inset-y-0 -right-1.5 z-20 m-0 hidden h-full w-3 cursor-col-resize touch-none border-0 bg-transparent md:block",
										"after:absolute after:inset-y-4 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:rounded-full after:transition-colors",
										resizingContentSide === "right"
											? "after:bg-primary/60"
											: "after:bg-transparent hover:after:bg-border/80",
									)}
								/>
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
										descriptionClassName="select-text"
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
												className="mb-3 select-text rounded-xl bg-warning-surface px-3.5 py-2.5 text-[11.5px] text-warning"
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
												{hasEarlierTurns ? (
													<div ref={topSentinelRef} className="h-px" />
												) : null}
												{visibleTurns.map((turn) => (
													<SessionTurn
														key={turn.id}
														turn={turn}
														items={itemsByTurn.get(turn.id) ?? EMPTY_ITEMS}
														harness={summary.harness}
														sessionCwd={summary.cwd}
														showRawIo={filters.showRawIo}
														childSessions={childSessions}
													/>
												))}
												{hasMoreTurns ? (
													<div ref={bottomSentinelRef} className="h-px" />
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
						harness={summary?.harness}
						childSessions={childSessions}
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
					exportedResult={exportedResult}
					exportError={exportError}
					onClose={() => {
						setExportedResult(null);
						setExportError(null);
					}}
				/>
			</div>
		</TooltipProvider>
	);
}
