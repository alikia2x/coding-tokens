import type { LinkedSessionSummary, SessionSummary } from "@shared/types";
import { getHarnessLabel, HARNESS_NAMES } from "@shared/types";
import { cn } from "cn";
import { ChevronRight, Filter, GitBranch, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { FacetFilter } from "~/components/facet-filter";
import { HarnessDot } from "~/components/harness-badge";
import { ModelBrandIcon } from "~/components/model-badge";
import { SessionRoleBadge } from "~/components/session-role-badge";
import { formatCompactSubagentTitle } from "~/components/tool-renderers";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import {
	formatCost,
	formatNumber,
	formatSmartDate,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { useAppStore } from "~/lib/store";
import { UNKNOWN_PROJECT_KEY } from "~/lib/time-range";
import { useSessionsFilter } from "~/lib/use-sessions-filter";

type RailChild = SessionSummary | LinkedSessionSummary;

const CHILD_CAP = 6;

function RailSessionItem({
	session,
	activeKey,
	childItems = [],
	onSelect,
}: {
	session: SessionSummary;
	activeKey: string;
	childItems?: RailChild[];
	onSelect?: () => void;
}) {
	const t = useT();
	const active = session.key === activeKey;
	const hasActiveChild = childItems.some((child) => child.key === activeKey);
	const [expanded, setExpanded] = useState(() => active || hasActiveChild);
	const [showAllChildren, setShowAllChildren] = useState(false);

	useEffect(() => {
		if (active || hasActiveChild) {
			setExpanded(true);
		}
	}, [active, hasActiveChild]);

	const isExpanded = childItems.length > 0 && expanded;
	const visibleChildren = showAllChildren
		? childItems
		: childItems.slice(0, CHILD_CAP);
	const hiddenCount = Math.max(0, childItems.length - visibleChildren.length);

	return (
		<div className="min-w-0">
			<div className="group/item flex min-w-0 items-center gap-0.5">
				<Link
					to={`/sessions/${session.harness}/${encodeURIComponent(session.sessionId)}`}
					onClick={onSelect}
					className={cn(
						"block min-w-0 flex-1 overflow-hidden rounded-lg px-2.5 py-2 transition-colors",
						active
							? "bg-rail-active font-medium text-foreground shadow-2xs"
							: "text-foreground/85 hover:bg-hover/75",
					)}
				>
					<div className="flex min-w-0 items-center gap-1.5">
						<HarnessDot harness={session.harness} />
						{session.isLive ? (
							<span
								className="size-1.5 shrink-0 rounded-full bg-success"
								title={t("session.live")}
							/>
						) : null}
						<span className="min-w-0 flex-1 truncate text-[12px]">
							{localizeLabel(t, session.title)}
						</span>
					</div>
					<div className="mt-1 flex min-w-0 items-center justify-between gap-2 text-[10.5px] font-normal text-muted-foreground">
						<span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
							{session.models[0] ? (
								<ModelBrandIcon
									model={session.models[0]}
									className="size-2.5 shrink-0"
								/>
							) : null}
							<span className="truncate">
								{localizeLabel(t, session.projectName)}
							</span>
						</span>
						<span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap tabular">
							<span>{formatTokens(totalTokens(session.totals))}</span>
							{session.totals.costUsd > 0 ? (
								<span>{formatCost(session.totals.costUsd)}</span>
							) : null}
							<span>{formatSmartDate(session.lastActivityAt)}</span>
						</span>
					</div>
					{session.isSubagent || session.isReview ? (
						<div className="mt-1">
							<SessionRoleBadge
								isReview={session.isReview}
								isSubagent={session.isSubagent}
								subagentRole={session.subagentRole}
								subagentType={session.subagentType}
							/>
						</div>
					) : null}
				</Link>
				{childItems.length > 0 ? (
					<button
						type="button"
						aria-expanded={isExpanded}
						aria-label={t("session.subagents")}
						title={t("count.subagents", {
							count: childItems.length,
							formatted: formatNumber(childItems.length),
						})}
						onClick={() => setExpanded((prev) => !prev)}
						className={cn(
							"inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1 text-[10px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground tabular",
							isExpanded && "text-foreground",
						)}
					>
						<GitBranch className="size-2.5" />
						<span>{childItems.length}</span>
					</button>
				) : null}
			</div>

			{isExpanded ? (
				<div className="ml-3 mt-0.5 min-w-0 space-y-0.5 border-l border-border/50 pl-2">
					{visibleChildren.map((child) => {
						const childActive = child.key === activeKey;
						const role = child.subagentRole || child.subagentType || null;
						const childTitle = formatCompactSubagentTitle(
							localizeLabel(t, child.title),
							role,
						);
						const childModel = "models" in child ? child.models[0] : undefined;
						return (
							<Link
								key={child.key}
								to={`/sessions/${child.harness}/${encodeURIComponent(child.sessionId)}`}
								onClick={onSelect}
								className={cn(
									"block min-w-0 w-full overflow-hidden rounded-lg px-2 py-1.5 transition-colors",
									childActive
										? "bg-rail-active font-medium text-foreground shadow-2xs"
										: "text-foreground/80 hover:bg-hover/70",
								)}
							>
								<div className="flex min-w-0 items-center gap-1.5">
									<span className="min-w-0 flex-1 truncate text-[11.5px]">
										{childTitle}
									</span>
								</div>
								<div className="mt-0.5 flex min-w-0 items-center justify-between gap-2 text-[10px] text-muted-foreground">
									<span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
										{childModel ? (
											<ModelBrandIcon
												model={childModel}
												className="size-2.5 shrink-0"
											/>
										) : null}
										{child.isReview ? (
											<span className="shrink-0 rounded bg-surface px-1 py-0 text-[9.5px] text-foreground/85">
												{t("session.review")}
											</span>
										) : null}
										{role && role.toLowerCase() !== childTitle.toLowerCase() ? (
											<span className="truncate font-mono text-[9.5px]">
												{role}
											</span>
										) : null}
									</span>
									<span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap tabular">
										<span>{formatTokens(totalTokens(child.totals))}</span>
										{child.totals.costUsd > 0 ? (
											<span>{formatCost(child.totals.costUsd)}</span>
										) : null}
									</span>
								</div>
							</Link>
						);
					})}
					{hiddenCount > 0 ? (
						<button
							type="button"
							onClick={() => setShowAllChildren(true)}
							className="w-full rounded-md px-2 py-1 text-left text-[10.5px] text-muted-foreground transition-colors hover:bg-hover/60 hover:text-foreground tabular"
						>
							{t("common.showMore", {
								count: hiddenCount,
								formatted: formatNumber(hiddenCount),
							})}
						</button>
					) : null}
				</div>
			) : null}
		</div>
	);
}

export function SessionRail({
	activeHarness,
	activeSessionId,
	activeChildSessions,
}: {
	activeHarness: string;
	activeSessionId: string;
	activeChildSessions?: LinkedSessionSummary[];
}) {
	const t = useT();
	const leftOpen = useAppStore(
		(state) => state.sessionWorkspace.leftSidebarOpen,
	);
	const setLeftSidebarOpen = useAppStore((state) => state.setLeftSidebarOpen);

	const {
		harness,
		projects,
		models,
		includeInternal,
		showEmpty,
		committedQuery,
		draftQuery,
		setDraftQuery,
		grouped,
		expandedGroups,
		childrenByParentKey,
		deferredFiltered,
		deferredGroups,
		counts,
		harnessBaseSessions,
		projectOptions,
		modelOptions,
		hasFilters,
		status,
		toggleGroup,
		updateSessionFilters,
		commitSearch,
		clearSearch,
		clearFilters,
		toggleInternal,
	} = useSessionsFilter({ syncUrl: false });

	if (!leftOpen) return null;

	const activeKey = `${activeHarness}:${activeSessionId}`;
	const harnessItems = status.data?.harnesses?.length
		? status.data.harnesses.filter(
				(info) =>
					(counts.get(info.harness) ?? 0) > 0 || harness === info.harness,
			)
		: HARNESS_NAMES.filter(
				(name) => (counts.get(name) ?? 0) > 0 || harness === name,
			).map((name) => ({ harness: name }));

	const childItemsFor = (session: SessionSummary): RailChild[] => {
		const fromCatalog = childrenByParentKey.get(session.key);
		if (fromCatalog && fromCatalog.length > 0) return fromCatalog;
		if (session.key === activeKey && activeChildSessions?.length) {
			return activeChildSessions;
		}
		return [];
	};

	const filterNestedRows = (rows: SessionSummary[]) => {
		if (!includeInternal) return rows;
		const rowKeySet = new Set(rows.map((s) => s.key));
		return rows.filter((session) => {
			if (!session.parentSessionId) return true;
			const parentKey = `${session.harness}:${session.parentSessionId}`;
			return !rowKeySet.has(parentKey);
		});
	};

	const railBody = (
		<div className="flex h-full min-h-0 flex-col bg-rail">
			<div className="flex items-center gap-1.5 px-2.5 pb-1.5 pt-2.5">
				<div className="relative min-w-0 flex-1">
					<Search className="pointer-events-none absolute left-2.5 top-2 size-3.5 text-muted-foreground" />
					<Input
						value={draftQuery}
						onChange={(event) => {
							const next = event.target.value;
							setDraftQuery(next);
							if (!next && committedQuery) clearSearch();
						}}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing) return;
							if (event.key === "Enter") {
								event.preventDefault();
								commitSearch(draftQuery);
							}
							if (event.key === "Escape" && (draftQuery || committedQuery)) {
								event.preventDefault();
								clearSearch();
							}
						}}
						placeholder={t("sessions.search")}
						className="h-7.5 border-0 bg-background/85 pl-8 pr-7 text-[11.5px] shadow-none"
					/>
					{draftQuery || committedQuery ? (
						<button
							type="button"
							onClick={clearSearch}
							aria-label={t("common.clear")}
							className="absolute right-1.5 top-1.5 rounded-md p-0.5 text-muted-foreground hover:text-foreground"
						>
							<X className="size-3" />
						</button>
					) : null}
				</div>

				<Popover>
					<Tooltip>
						<TooltipTrigger asChild>
							<PopoverTrigger asChild>
								<Button
									variant={hasFilters ? "subtle" : "ghost"}
									size="icon-xs"
									aria-label={t("common.filters")}
									className="relative shrink-0 text-muted-foreground hover:text-foreground"
								>
									<Filter className="size-3.5" />
									{hasFilters ? (
										<span className="absolute right-1 top-1 size-1.5 rounded-full bg-info" />
									) : null}
								</Button>
							</PopoverTrigger>
						</TooltipTrigger>
						<TooltipContent side="bottom">{t("common.filters")}</TooltipContent>
					</Tooltip>
					<PopoverContent
						align="start"
						sideOffset={8}
						className="w-64 rounded-xl p-3"
					>
						<div className="space-y-3">
							<div>
								<div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
									{t("common.harnesses")}
								</div>
								<div className="max-h-40 space-y-0.5 overflow-y-auto">
									<button
										type="button"
										onClick={() => updateSessionFilters({ harness: null })}
										className={cn(
											"flex w-full items-center justify-between rounded-lg px-2 py-1 text-[11.5px] transition-colors hover:bg-hover",
											!harness && "bg-active-surface font-medium",
										)}
									>
										<span>{t("filters.allHarnesses")}</span>
										<span className="tabular">
											{harnessBaseSessions.length}
										</span>
									</button>
									{harnessItems.map((item) => (
										<button
											key={item.harness}
											type="button"
											onClick={() =>
												updateSessionFilters({ harness: item.harness })
											}
											className={cn(
												"flex w-full items-center gap-2 rounded-lg px-2 py-1 text-[11.5px] transition-colors hover:bg-hover",
												harness === item.harness &&
													"bg-active-surface font-medium",
											)}
										>
											<HarnessDot harness={item.harness} />
											<span className="flex-1 truncate text-left">
												{getHarnessLabel(item.harness)}
											</span>
											<span className="tabular">
												{counts.get(item.harness) ?? 0}
											</span>
										</button>
									))}
								</div>
							</div>
							<div className="grid gap-1.5 pt-1 [&>button]:w-full [&>button]:justify-between">
								<FacetFilter
									label={t("common.project")}
									options={projectOptions}
									values={projects}
									onChange={(values) =>
										updateSessionFilters({ projects: values })
									}
								/>
								<FacetFilter
									label={t("common.model")}
									options={modelOptions}
									values={models}
									onChange={(values) =>
										updateSessionFilters({ models: values })
									}
								/>
							</div>
							<div className="flex flex-col gap-1 pt-1">
								<Button
									variant={includeInternal ? "secondary" : "subtle"}
									size="sm"
									className="justify-start text-[11.5px]"
									onClick={toggleInternal}
								>
									{includeInternal
										? t("sessions.internalShown")
										: t("sessions.internal")}
								</Button>
								<Button
									variant={showEmpty ? "secondary" : "subtle"}
									size="sm"
									className="justify-start text-[11.5px]"
									onClick={() =>
										updateSessionFilters({ showEmpty: !showEmpty })
									}
								>
									{t("sessions.empty")}
								</Button>
								{hasFilters ? (
									<Button
										variant="ghost"
										size="sm"
										className="justify-start text-[11.5px]"
										onClick={clearFilters}
									>
										<X className="size-3.5" />
										{t("common.clear")}
									</Button>
								) : null}
							</div>
						</div>
					</PopoverContent>
				</Popover>
			</div>

			<ScrollArea
				className="min-h-0 flex-1"
				overflow="y"
				contentClassName="px-2 pb-4 pt-1 space-y-1"
			>
				{deferredFiltered.length === 0 ? (
					<div className="px-2 py-8 text-center text-[11.5px] text-muted-foreground">
						{t("empty.sessionsFilters")}
					</div>
				) : grouped && deferredGroups ? (
					deferredGroups.slice(0, 40).map(([cwd, rows]) => {
						const visibleRows = filterNestedRows(rows);
						const containsActive = rows.some(
							(s) =>
								s.key === activeKey ||
								childItemsFor(s).some((child) => child.key === activeKey),
						);
						const open =
							Boolean(committedQuery) ||
							containsActive ||
							expandedGroups.has(cwd);
						return (
							<div key={cwd} className="space-y-0.5">
								<button
									type="button"
									onClick={() => toggleGroup(cwd)}
									className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-hover/65 hover:text-foreground"
								>
									<ChevronRight
										className={cn(
											"size-3 shrink-0 transition-transform duration-150",
											open && "rotate-90",
										)}
									/>
									<span className="min-w-0 flex-1 truncate">
										{cwd === UNKNOWN_PROJECT_KEY
											? t("projects.unknown")
											: localizeLabel(t, rows[0]?.projectName)}
									</span>
									<span className="shrink-0 text-[10px] tabular">
										{rows.length}
									</span>
								</button>
								{open ? (
									<div className="min-w-0 space-y-0.5 pl-2">
										{visibleRows.slice(0, 60).map((session) => (
											<RailSessionItem
												key={session.key}
												session={session}
												activeKey={activeKey}
												childItems={childItemsFor(session)}
											/>
										))}
									</div>
								) : null}
							</div>
						);
					})
				) : (
					filterNestedRows(deferredFiltered)
						.slice(0, 120)
						.map((session) => (
							<RailSessionItem
								key={session.key}
								session={session}
								activeKey={activeKey}
								childItems={childItemsFor(session)}
							/>
						))
				)}
			</ScrollArea>
		</div>
	);

	return (
		<>
			<aside
				aria-label={t("common.sessions")}
				className="panel-transition hidden h-full w-[268px] shrink-0 overflow-hidden border-r border-border-subtle xl:w-[288px] lg:flex lg:flex-col animate-in fade-in-0 slide-in-from-left-2 duration-150"
			>
				{railBody}
			</aside>
			<div className="fixed inset-0 z-50 flex bg-background/60 backdrop-blur-xs lg:hidden">
				<aside
					aria-label={t("common.sessions")}
					className="h-full w-[min(86vw,320px)] overflow-hidden border-r border-border-subtle bg-rail shadow-xl"
				>
					{railBody}
				</aside>
				<button
					type="button"
					aria-label={t("common.close")}
					className="flex-1"
					onClick={() => setLeftSidebarOpen(false)}
				/>
			</div>
		</>
	);
}
