import type { SessionSummary } from "@shared/types";
import { getHarnessLabel, HARNESS_NAMES } from "@shared/types";
import { cn } from "cn";
import { ChevronRight, Filter, PanelLeftClose, Search, X } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { FacetFilter } from "~/components/facet-filter";
import { HarnessDot } from "~/components/harness-badge";
import { SessionRoleBadge } from "~/components/session-role-badge";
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
	formatSmartDate,
	formatTokens,
	sessionDisplayTotals,
	totalTokens,
} from "~/lib/format";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import {
	LEFT_SIDEBAR_MAX_WIDTH,
	LEFT_SIDEBAR_MIN_WIDTH,
	useAppStore,
} from "~/lib/store";
import { UNKNOWN_PROJECT_KEY } from "~/lib/time-range";
import { useSessionsFilter } from "~/lib/use-sessions-filter";

const RailSessionItem = memo(function RailSessionItem({
	session,
	activeKey,
	showRoleBadge,
	onSelect,
}: {
	session: SessionSummary;
	activeKey: string;
	showRoleBadge: boolean;
	onSelect?: () => void;
}) {
	const t = useT();
	const active = session.key === activeKey;
	const displayTotals = sessionDisplayTotals(session, showRoleBadge);
	const metric =
		displayTotals.costUsd > 0
			? formatCost(displayTotals.costUsd)
			: formatTokens(totalTokens(displayTotals));

	return (
		<div className="min-w-0">
			<Link
				to={`/sessions/${session.harness}/${encodeURIComponent(session.sessionId)}`}
				onClick={onSelect}
				className={cn(
					"block min-w-0 overflow-hidden rounded-lg px-2.5 py-2 transition-colors",
					active ? "bg-rail-active shadow-2xs" : "hover:bg-hover/75",
				)}
			>
				<div className="flex min-w-0 items-center gap-1.5">
					<HarnessDot harness={session.harness} />
					<span
						className={cn(
							"min-w-0 flex-1 select-text truncate text-[12px]",
							active ? "font-medium text-foreground" : "text-foreground/90",
						)}
					>
						{localizeLabel(t, session.title)}
					</span>
				</div>
				<div className="mt-1 flex min-w-0 items-center justify-between gap-2 text-[10.5px] text-muted-foreground">
					<span className="shrink-0 select-text whitespace-nowrap tabular text-muted-foreground/85">
						{formatSmartDate(session.lastActivityAt)}
					</span>
					<span className="shrink-0 select-text whitespace-nowrap font-medium text-foreground/75 tabular">
						{metric}
					</span>
				</div>
				{showRoleBadge && (session.isSubagent || session.isReview) ? (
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
		</div>
	);
});

export function SessionRail({
	activeHarness,
	activeSessionId,
}: {
	activeHarness: string;
	activeSessionId: string;
}) {
	const t = useT();
	const leftOpen = useAppStore(
		(state) => state.sessionWorkspace.leftSidebarOpen,
	);
	const leftSidebarWidth = useAppStore(
		(state) => state.sessionWorkspace.leftSidebarWidth,
	);
	const setLeftSidebarOpen = useAppStore((state) => state.setLeftSidebarOpen);
	const setLeftSidebarWidth = useAppStore((state) => state.setLeftSidebarWidth);

	const asideRef = useRef<HTMLElement>(null);
	const dragStartRef = useRef<{ x: number; startWidth: number } | null>(null);
	const [dragging, setDragging] = useState(false);

	useEffect(() => {
		if (!dragging) return;
		const prevUserSelect = document.body.style.userSelect;
		const prevCursor = document.body.style.cursor;
		document.body.style.userSelect = "none";
		document.body.style.cursor = "col-resize";

		const onMove = (event: PointerEvent) => {
			const drag = dragStartRef.current;
			if (!drag) return;
			const next = Math.min(
				LEFT_SIDEBAR_MAX_WIDTH,
				Math.max(
					LEFT_SIDEBAR_MIN_WIDTH,
					drag.startWidth + (event.clientX - drag.x),
				),
			);
			if (asideRef.current) {
				asideRef.current.style.width = `${next}px`;
			}
			setLeftSidebarWidth(next);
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
	}, [dragging, setLeftSidebarWidth]);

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

	const activeKey = `${activeHarness}:${activeSessionId}`;
	const harnessItems = status.data?.harnesses?.length
		? status.data.harnesses.filter(
				(info) =>
					(counts.get(info.harness) ?? 0) > 0 || harness === info.harness,
			)
		: HARNESS_NAMES.filter(
				(name) => (counts.get(name) ?? 0) > 0 || harness === name,
			).map((name) => ({ harness: name }));

	const railBody = (
		<div className="flex h-full min-h-0 flex-col bg-background">
			<div className="flex items-center gap-1 px-2.5 pb-1.5 pt-2.5">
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
						className="h-7.5 border-0 bg-surface/85 pl-8 pr-7 text-[11.5px] shadow-none"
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
									className={cn(
										"relative shrink-0",
										!hasFilters &&
											"text-muted-foreground hover:text-foreground",
									)}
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

				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size="icon-xs"
							onClick={() => setLeftSidebarOpen(false)}
							aria-label={t("workspace.collapseSessionList")}
							className="shrink-0 text-muted-foreground hover:text-foreground"
						>
							<PanelLeftClose className="size-3.5" />
						</Button>
					</TooltipTrigger>
					<TooltipContent side="bottom">
						{t("workspace.collapseSessionList")}
					</TooltipContent>
				</Tooltip>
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
						const containsActive = rows.some((s) => s.key === activeKey);
						const open =
							Boolean(committedQuery) ||
							containsActive ||
							expandedGroups.has(cwd);
						return (
							<div key={cwd} className="space-y-0.5">
								<button
									type="button"
									onClick={() => toggleGroup(cwd)}
									className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-hover/65 hover:text-foreground"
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
										{rows.slice(0, 60).map((session) => (
											<RailSessionItem
												key={session.key}
												session={session}
												activeKey={activeKey}
												showRoleBadge={includeInternal}
											/>
										))}
									</div>
								) : null}
							</div>
						);
					})
				) : (
					deferredFiltered
						.slice(0, 120)
						.map((session) => (
							<RailSessionItem
								key={session.key}
								session={session}
								activeKey={activeKey}
								showRoleBadge={includeInternal}
							/>
						))
				)}
			</ScrollArea>
		</div>
	);

	return (
		<>
			<aside
				ref={asideRef}
				aria-label={t("common.sessions")}
				aria-hidden={!leftOpen}
				inert={!leftOpen}
				style={{ width: leftOpen ? `${leftSidebarWidth}px` : "0px" }}
				className={cn(
					"relative hidden h-full shrink-0 overflow-hidden border-border-subtle/80 lg:flex lg:flex-col",
					dragging
						? "transition-none"
						: "transition-[width,opacity,border-width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
					leftOpen
						? "border-r opacity-100"
						: "pointer-events-none border-r-0 opacity-0",
				)}
			>
				<div
					className="h-full shrink-0"
					style={{ width: `${leftSidebarWidth}px` }}
				>
					{railBody}
				</div>
				<hr
					aria-orientation="vertical"
					onPointerDown={(event) => {
						event.preventDefault();
						event.currentTarget.setPointerCapture?.(event.pointerId);
						dragStartRef.current = {
							x: event.clientX,
							startWidth: leftSidebarWidth,
						};
						setDragging(true);
					}}
					onPointerMove={(event) => {
						const drag = dragStartRef.current;
						if (!drag) return;
						const next = Math.min(
							LEFT_SIDEBAR_MAX_WIDTH,
							Math.max(
								LEFT_SIDEBAR_MIN_WIDTH,
								drag.startWidth + (event.clientX - drag.x),
							),
						);
						if (asideRef.current) {
							asideRef.current.style.width = `${next}px`;
						}
						setLeftSidebarWidth(next);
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
					className="absolute inset-y-0 -right-1 z-20 m-0 h-full w-2 cursor-col-resize border-0 transition-colors hover:bg-ring/25"
				/>
			</aside>
			{leftOpen ? (
				<div className="fixed inset-0 z-50 flex bg-background/60 backdrop-blur-xs lg:hidden">
					<aside
						aria-label={t("common.sessions")}
						className="h-full w-[min(86vw,320px)] overflow-hidden border-r border-border-subtle/80 bg-background shadow-xl"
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
			) : null}
		</>
	);
}
