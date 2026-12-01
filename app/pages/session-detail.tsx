import type {
	DetailItem,
	LinkedSessionSummary,
	TurnSummary,
} from "@shared/types";
import { cn } from "cn";
import {
	ArrowUpRight,
	Brain,
	ChevronLeft,
	Code2,
	FolderOpen,
	GitBranch,
	Layers,
	MessageSquareMore,
	Search,
	Settings2,
	Wrench,
} from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import { EmptyState } from "~/components/empty-state";
import { HarnessBadge } from "~/components/harness-badge";
import { PageContainer } from "~/components/page-container";
import { SessionFindBar } from "~/components/session-find-bar";
import { SessionRoleBadge } from "~/components/session-role-badge";
import { SessionTurn } from "~/components/session-turn";
import { SessionUsagePanel } from "~/components/session-usage-panel";
import {
	SessionExportPopover,
	type SingleExportOptions,
} from "~/components/sessions/session-export-popover";
import { Badge } from "~/components/ui/badge";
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
import { api } from "~/lib/api";
import {
	formatCost,
	formatDateTime,
	formatNumber,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { useProgressiveLimit, useResolvedRange } from "~/lib/hooks";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { useResolveSession, useSessionDetail } from "~/lib/queries";
import { useSettings } from "~/lib/settings";
import { type SessionDetailFilters, useAppStore } from "~/lib/store";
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
			<PopoverTrigger asChild>
				<Button variant="outline" size="sm" className="gap-1.5">
					<GitBranch className="size-3.5 text-muted-foreground" />
					<span>{t("session.subagents")}</span>
					<Badge
						variant="secondary"
						className="rounded px-1.5 text-[10px] tabular"
					>
						{childSessions.length}
					</Badge>
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-96 p-2">
				<div className="flex items-center justify-between px-2 py-1.5 text-[11px] font-medium text-muted-foreground">
					<span>{t("session.subagents")}</span>
					<span className="tabular">
						{t("count.subagents", {
							count: childSessions.length,
							formatted: formatNumber(childSessions.length),
						})}
					</span>
				</div>
				<ScrollArea className="max-h-80">
					<div className="divide-y divide-border/50">
						{childSessions.map((child) => {
							const childTokens = totalTokens(child.totals);
							return (
								<Link
									key={child.key}
									to={`/sessions/${child.harness}/${encodeURIComponent(child.sessionId)}`}
									onClick={() => setOpen(false)}
									className="flex items-center justify-between gap-3 rounded-md px-2 py-2 text-[12px] transition-colors hover:bg-hover/70"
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

function FilterPill({
	active,
	label,
	count,
	icon,
	onClick,
	className,
}: {
	active: boolean;
	label: string;
	count?: number;
	icon?: ReactNode;
	onClick: () => void;
	className?: string;
}) {
	return (
		<button
			type="button"
			aria-pressed={active}
			onClick={onClick}
			className={cn(
				"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors",
				active
					? "border-border bg-secondary font-medium text-foreground"
					: "border-border/60 bg-transparent text-muted-foreground hover:bg-hover/60 hover:text-foreground",
				className,
			)}
		>
			{icon}
			<span>{label}</span>
			{count !== undefined && count > 0 ? (
				<span
					className={cn(
						"text-[10px] tabular",
						active ? "text-foreground/75" : "text-muted-foreground/70",
					)}
				>
					{formatNumber(count)}
				</span>
			) : null}
		</button>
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
				<div className="mt-4 divide-y rounded-lg border">
					{matches.map((match) => (
						<Link
							key={match.key}
							to={`/sessions/${match.harness}/${encodeURIComponent(match.sessionId)}`}
							className="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-muted/50"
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
	const filters = useAppStore((state) => state.sessionDetail.filters);
	const toggleSessionFilter = useAppStore((state) => state.toggleSessionFilter);
	const resetSessionFilters = useAppStore((state) => state.resetSessionFilters);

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

	if (detail.isLoading && !detail.data) {
		return (
			<PageContainer>
				<Skeleton className="h-6 w-80" />
				<Skeleton className="mt-3 h-40 rounded-lg" />
				<Skeleton className="mt-3 h-[420px] rounded-lg" />
			</PageContainer>
		);
	}

	if (detail.isError) {
		return (
			<PageContainer>
				<EmptyState
					title={t("error.sessionLoad")}
					description={detail.error.message}
					action={
						<Button variant="outline" size="sm" asChild>
							<Link to={backToSessionsPath}>{t("nav.backToSessions")}</Link>
						</Button>
					}
				/>
			</PageContainer>
		);
	}

	const data = detail.data;
	if (!data) return null;

	const summary = data.summary;
	const childSessions = data.childSessions ?? [];

	return (
		<PageContainer className="pt-5">
			<div className="mx-auto w-full max-w-[1040px]">
				<Link
					to={backToSessionsPath}
					className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
				>
					<ChevronLeft className="size-3.5" />
					{t("common.sessions")}
				</Link>

				<div className="mt-3 flex flex-wrap items-start justify-between gap-3">
					<div className="min-w-0">
						<h1
							className="line-clamp-2 max-w-4xl text-[22px] font-semibold leading-7 tracking-[-0.025em]"
							title={summary.title}
						>
							{localizeLabel(t, summary.title)}
						</h1>
						<div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
							<HarnessBadge harness={summary.harness} />
							<span className="truncate">
								{localizeLabel(t, summary.projectName)}
							</span>
							<span className="tabular">
								{formatDateTime(summary.startedAt)}
							</span>
							<SessionRoleBadge
								isReview={summary.isReview}
								isSubagent={summary.isSubagent}
								subagentRole={summary.subagentRole}
								subagentType={summary.subagentType}
							/>
							{data.parentSession ? (
								<Link
									to={`/sessions/${data.parentSession.harness}/${encodeURIComponent(data.parentSession.sessionId)}`}
									className="inline-flex max-w-64 items-center gap-1 rounded-md border border-border/70 bg-card px-2 py-0.5 text-[11px] text-foreground/90 transition-colors hover:bg-hover"
									title={data.parentSession.title}
								>
									<ArrowUpRight className="size-3 shrink-0 text-muted-foreground" />
									<span className="shrink-0 text-muted-foreground">
										{t("session.parentShort")}
									</span>
									<span className="truncate font-medium">
										{localizeLabel(t, data.parentSession.title)}
									</span>
								</Link>
							) : null}
						</div>
					</div>
					<div className="flex shrink-0 items-center gap-1.5">
						{childSessions.length > 0 ? (
							<SubagentsPopover childSessions={childSessions} />
						) : null}
						<Button
							variant={find.open ? "secondary" : "outline"}
							size="sm"
							onClick={find.toggle}
							aria-pressed={find.open}
						>
							<Search />
							{t("common.find")}
						</Button>
						<SessionExportPopover
							defaultDetailLevel={settings.defaultDetailLevel}
							exporting={exporting}
							onExport={exportMarkdown}
						/>
					</div>
				</div>

				<div className="mt-3">
					<SessionUsagePanel
						summary={summary}
						stats={data.stats}
						turns={data.turns}
						subagentTotals={data.subagentTotals}
						combinedTotals={data.combinedTotals}
						subagentCount={childSessions.length}
					/>
				</div>

				{data.warnings.map((warning, index) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: warning strings may repeat across sources
						key={`${index}:${warning}`}
						className="mt-2 rounded-md bg-warning-surface px-3 py-2 text-[11px] text-warning"
					>
						{warning}
					</div>
				))}

				{data.items.length > 0 ? (
					<div className="mt-2 flex flex-wrap items-center gap-1.5 border-y border-border/60 py-2">
						<FilterPill
							active={filters.showTools}
							label={t("session.filter.tools")}
							count={counts.tools}
							icon={<Wrench className="size-3" />}
							onClick={() => toggleSessionFilter("showTools")}
						/>
						<FilterPill
							active={filters.showReasoning}
							label={t("session.filter.reasoning")}
							count={counts.reasoning}
							icon={<Brain className="size-3" />}
							onClick={() => toggleSessionFilter("showReasoning")}
						/>
						<FilterPill
							active={filters.showIntermediate}
							label={t("session.filter.interim")}
							count={counts.interim}
							icon={<MessageSquareMore className="size-3" />}
							onClick={() => toggleSessionFilter("showIntermediate")}
						/>
						<FilterPill
							active={filters.showSystem}
							label={t("session.filter.system")}
							count={counts.system}
							icon={<Settings2 className="size-3" />}
							onClick={() => toggleSessionFilter("showSystem")}
						/>
						<FilterPill
							active={filters.showOther}
							label={t("session.filter.other")}
							count={counts.other}
							icon={<Layers className="size-3" />}
							onClick={() => toggleSessionFilter("showOther")}
						/>
						<FilterPill
							active={filters.showRawIo}
							label={t("session.filter.rawIo")}
							icon={<Code2 className="size-3" />}
							onClick={() => toggleSessionFilter("showRawIo")}
							className="sm:ml-auto"
						/>
					</div>
				) : null}

				{data.items.length === 0 ? (
					<EmptyState className="mt-4" title={t("session.emptySession")} />
				) : filteredItems.length === 0 ? (
					<EmptyState
						className="mt-4"
						title={t("session.emptyFiltered")}
						description={t("session.emptyFilteredHint")}
						action={
							<Button variant="outline" size="sm" onClick={resetSessionFilters}>
								{t("common.reset")}
							</Button>
						}
					/>
				) : (
					<div className="mt-2" ref={conversationRef}>
						{displayTurns.slice(0, turnWindow.limit).map((turn) => (
							<SessionTurn
								key={turn.id}
								turn={turn}
								items={itemsByTurn.get(turn.id) ?? []}
								harness={summary.harness}
								showRawIo={filters.showRawIo}
								childSessions={childSessions}
							/>
						))}
						{turnWindow.hasMore ? (
							<div ref={turnWindow.sentinelRef} className="h-px" />
						) : null}
					</div>
				)}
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
		</PageContainer>
	);
}
