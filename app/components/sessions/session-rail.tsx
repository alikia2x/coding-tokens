import type { SessionSummary } from "@shared/types";
import { getHarnessLabel, HARNESS_NAMES } from "@shared/types";
import { cn } from "cn";
import { ChevronRight, Filter, PanelLeftClose, Search, X } from "lucide-react";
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
import { formatCost, formatNumber, formatRelativeTime } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { useAppStore } from "~/lib/store";
import { UNKNOWN_PROJECT_KEY } from "~/lib/time-range";
import { useSessionsFilter } from "~/lib/use-sessions-filter";

function RailSessionItem({
	session,
	active,
	onSelect,
}: {
	session: SessionSummary;
	active: boolean;
	onSelect?: () => void;
}) {
	const t = useT();
	return (
		<Link
			to={`/sessions/${session.harness}/${encodeURIComponent(session.sessionId)}`}
			onClick={onSelect}
			className={cn(
				"block rounded-md px-2.5 py-2 transition-colors",
				active
					? "bg-muted text-foreground"
					: "text-foreground/85 hover:bg-hover/70",
			)}
		>
			<div className="flex items-center gap-1.5">
				<HarnessDot harness={session.harness} />
				{session.isLive ? (
					<span
						className="size-1.5 shrink-0 rounded-full bg-success"
						title={t("session.live")}
					/>
				) : null}
				<span className="min-w-0 flex-1 truncate text-[12px] font-medium">
					{localizeLabel(t, session.title)}
				</span>
			</div>
			<div className="mt-1 flex items-center justify-between gap-2 text-[10.5px] text-muted-foreground">
				<span className="min-w-0 truncate">
					{localizeLabel(t, session.projectName)}
				</span>
				<span className="flex shrink-0 items-center gap-2 tabular">
					<span>{formatCost(session.totals.costUsd)}</span>
					<span>{formatRelativeTime(session.lastActivityAt)}</span>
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
	);
}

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

	const railBody = (
		<div className="flex h-full min-h-0 flex-col bg-card/35">
			<div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-2.5">
				<div className="flex items-center gap-2">
					<Link
						to="/sessions"
						className="text-[12px] font-medium hover:underline"
					>
						{t("common.sessions")}
					</Link>
					<span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground tabular">
						{formatNumber(deferredFiltered.length)}
					</span>
				</div>
				<div className="flex items-center gap-1">
					<Popover>
						<PopoverTrigger asChild>
							<Button
								variant={hasFilters ? "secondary" : "ghost"}
								size="icon-sm"
								aria-label={t("common.filters")}
								className="size-7"
							>
								<Filter className="size-3.5" />
							</Button>
						</PopoverTrigger>
						<PopoverContent align="start" className="w-64 p-3">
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
												"flex w-full items-center justify-between rounded px-2 py-1 text-[11.5px] hover:bg-hover",
												!harness && "bg-muted font-medium",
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
													"flex w-full items-center gap-2 rounded px-2 py-1 text-[11.5px] hover:bg-hover",
													harness === item.harness && "bg-muted font-medium",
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
								<div className="grid gap-1.5 border-t border-border/60 pt-2.5 [&>button]:w-full [&>button]:justify-between">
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
								<div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
									<Button
										variant={includeInternal ? "secondary" : "outline"}
										size="sm"
										className="justify-start text-[11.5px]"
										onClick={toggleInternal}
									>
										{includeInternal
											? t("sessions.internalShown")
											: t("sessions.internal")}
									</Button>
									<Button
										variant={showEmpty ? "secondary" : "outline"}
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
					<Button
						variant="ghost"
						size="icon-sm"
						onClick={() => setLeftSidebarOpen(false)}
						aria-label={t("workspace.collapseSessionList")}
						className="size-7 text-muted-foreground hover:text-foreground"
					>
						<PanelLeftClose className="size-3.5" />
					</Button>
				</div>
			</div>

			<div className="border-b border-border/60 px-2.5 py-2">
				<div className="relative">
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
						className="h-7.5 pl-8 pr-7 text-[11.5px]"
					/>
					{draftQuery || committedQuery ? (
						<button
							type="button"
							onClick={clearSearch}
							aria-label={t("common.clear")}
							className="absolute right-1.5 top-1.5 rounded p-0.5 text-muted-foreground hover:text-foreground"
						>
							<X className="size-3" />
						</button>
					) : null}
				</div>
			</div>

			<ScrollArea
				className="min-h-0 flex-1"
				overflow="y"
				contentClassName="p-2 space-y-1"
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
									className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] font-medium text-muted-foreground hover:bg-hover/60 hover:text-foreground"
								>
									<ChevronRight
										className={cn(
											"size-3 shrink-0 transition-transform",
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
									<div className="space-y-0.5 pl-2">
										{rows.slice(0, 60).map((session) => (
											<RailSessionItem
												key={session.key}
												session={session}
												active={session.key === activeKey}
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
								active={session.key === activeKey}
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
				className="hidden h-full w-[280px] shrink-0 border-r border-border/80 xl:w-[300px] lg:flex lg:flex-col"
			>
				{railBody}
			</aside>
			<div className="fixed inset-0 z-50 flex bg-background/60 backdrop-blur-xs lg:hidden">
				<aside
					aria-label={t("common.sessions")}
					className="h-full w-[min(86vw,320px)] border-r border-border bg-card shadow-xl"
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
