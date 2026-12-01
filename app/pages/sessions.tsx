import { getHarnessLabel, HARNESS_LABELS, HARNESS_NAMES } from "@shared/types";
import { cn } from "cn";
import {
	ArrowDownWideNarrow,
	ArrowUpNarrowWide,
	ChevronsDownUp,
	ChevronsUpDown,
	Download,
	FolderTree,
	Search,
	SlidersHorizontal,
	X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { FacetFilter } from "~/components/facet-filter";
import { HarnessDot } from "~/components/harness-badge";
import { PageContainer } from "~/components/page-container";
import { BatchExportDialog } from "~/components/sessions/batch-export-dialog";
import { SessionList } from "~/components/sessions/session-list";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { formatNumber } from "~/lib/format";
import { type TranslationKey, useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import type { SessionSortKey } from "~/lib/store";
import { UNKNOWN_PROJECT_KEY } from "~/lib/time-range";
import { useSessionsFilter } from "~/lib/use-sessions-filter";

type SortKey = SessionSortKey;

const sortLabels: Record<SortKey, TranslationKey> = {
	recent: "sessions.sortRecent",
	cost: "metric.cost",
	tokens: "metric.tokens",
	requests: "metric.requests",
	title: "sessions.sortTitle",
};

export function SessionsPage() {
	const t = useT();
	const [exportDialogOpen, setExportDialogOpen] = useState(false);

	const {
		sessions,
		status,
		harness,
		projects,
		models,
		includeInternal,
		showEmpty,
		committedQuery,
		draftQuery,
		setDraftQuery,
		grouped,
		sort,
		sortDirection,
		setSort,
		toggleSortDirection,
		expandedGroups,
		parsed,
		isBodySearching,
		bodySnippets,
		childrenByParentKey,
		filtered,
		deferredFiltered,
		deferredGroups,
		directIdMatches,
		harnessBaseSessions,
		counts,
		projectOptions,
		modelOptions,
		hasFilters,
		allGroupKeys,
		allExpanded,
		setSessionsPatch,
		setSessionsExpanded,
		toggleGroup,
		updateSessionFilters,
		commitSearch,
		clearSearch,
		clearFilters,
		toggleInternal,
		defaultDetailLevel,
	} = useSessionsFilter({ syncUrl: true });

	const exportSessionKeys = useMemo(
		() => (exportDialogOpen ? filtered.map((session) => session.key) : []),
		[exportDialogOpen, filtered],
	);

	const harnessItems = useMemo(() => {
		if (status.data?.harnesses?.length) {
			return status.data.harnesses
				.filter(
					(info) =>
						(counts.get(info.harness) ?? 0) > 0 || harness === info.harness,
				)
				.map((info) => ({ name: info.harness, info }));
		}
		return HARNESS_NAMES.filter(
			(name) => (counts.get(name) ?? 0) > 0 || harness === name,
		).map((name) => ({ name, info: undefined }));
	}, [status.data, counts, harness]);

	const activePopoverFiltersCount =
		projects.length +
		models.length +
		(includeInternal ? 1 : 0) +
		(showEmpty ? 1 : 0);

	return (
		<TooltipProvider delayDuration={250}>
			<PageContainer className="max-w-[1160px]">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="relative w-full sm:w-[360px] lg:w-[420px]">
						<Search className="pointer-events-none absolute left-3 top-2.5 size-3.5 text-muted-foreground" />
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
							className="h-8.5 rounded-xl border-0 bg-surface/85 pl-8.5 pr-14 text-[12.5px] shadow-none"
							data-search-input
						/>
						{draftQuery || committedQuery ? (
							<div className="absolute right-1.5 top-1 flex items-center gap-0.5">
								{draftQuery.trim() !== committedQuery ? (
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										className="text-[10px] text-muted-foreground"
										onClick={() => commitSearch(draftQuery)}
										aria-label={t("common.search")}
									>
										↵
									</Button>
								) : null}
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									className="text-muted-foreground"
									onClick={clearSearch}
									aria-label={t("common.clear")}
								>
									<X className="size-3.5" />
								</Button>
							</div>
						) : null}
					</div>

					<div className="flex shrink-0 flex-wrap items-center gap-2">
						<Popover>
							<PopoverTrigger asChild>
								<Button
									variant={activePopoverFiltersCount > 0 ? "subtle" : "ghost"}
									size="sm"
									aria-label={t("common.filters")}
									className={cn(
										"h-8 gap-1.5 rounded-lg px-2.5 text-[12px]",
										activePopoverFiltersCount === 0 &&
											"text-muted-foreground hover:text-foreground",
									)}
								>
									<SlidersHorizontal className="size-3.5" />
									<span>{t("common.filters")}</span>
									{activePopoverFiltersCount > 0 ? (
										<span className="rounded-full bg-info-surface px-1.5 py-0.5 text-[10px] font-medium text-info tabular">
											{activePopoverFiltersCount}
										</span>
									) : null}
								</Button>
							</PopoverTrigger>
							<PopoverContent
								align="end"
								sideOffset={8}
								className="w-72 rounded-xl p-3.5"
							>
								<div className="space-y-3">
									<div className="flex items-center justify-between">
										<span className="text-[12px] font-semibold">
											{t("common.filters")}
										</span>
										{hasFilters ? (
											<button
												type="button"
												onClick={clearFilters}
												className="rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
											>
												{t("common.clear")}
											</button>
										) : null}
									</div>

									<div className="grid gap-1.5 [&>button]:w-full [&>button]:justify-between">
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

									<div className="space-y-1 pt-1">
										<div className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[12px] hover:bg-hover/60">
											<span className="text-foreground/90">
												{t("sessions.internal")}
											</span>
											<Switch
												checked={includeInternal}
												onCheckedChange={toggleInternal}
												aria-label={t("sessions.internal")}
											/>
										</div>
										<div className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[12px] hover:bg-hover/60">
											<span className="text-foreground/90">
												{t("sessions.empty")}
											</span>
											<Switch
												checked={showEmpty}
												onCheckedChange={() =>
													updateSessionFilters({ showEmpty: !showEmpty })
												}
												aria-label={t("sessions.empty")}
											/>
										</div>
									</div>
								</div>
							</PopoverContent>
						</Popover>

						<div className="flex items-center gap-0.5 rounded-lg bg-surface/80 p-0.5">
							<Select
								value={sort}
								onValueChange={(value) => setSort(value as SortKey)}
							>
								<Tooltip>
									<TooltipTrigger asChild>
										<SelectTrigger
											size="sm"
											aria-label={t("sessions.sortBy")}
											className="h-7 gap-1.5 rounded-md border-0 bg-transparent px-2 text-[12px] shadow-none hover:bg-hover"
										>
											<SelectValue />
										</SelectTrigger>
									</TooltipTrigger>
									<TooltipContent side="bottom">
										{t("sessions.sortBy")}
									</TooltipContent>
								</Tooltip>
								<SelectContent align="end">
									{Object.entries(sortLabels).map(([value, label]) => (
										<SelectItem key={value} value={value}>
											{t(label)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant="ghost"
										size="icon-xs"
										onClick={toggleSortDirection}
										aria-label={
											sortDirection === "asc"
												? t("common.ascending")
												: t("common.descending")
										}
										className="size-7 text-muted-foreground hover:text-foreground"
									>
										{sortDirection === "asc" ? (
											<ArrowUpNarrowWide className="size-3.5" />
										) : (
											<ArrowDownWideNarrow className="size-3.5" />
										)}
									</Button>
								</TooltipTrigger>
								<TooltipContent side="bottom">
									{sortDirection === "asc"
										? t("common.ascending")
										: t("common.descending")}
								</TooltipContent>
							</Tooltip>
						</div>

						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									variant={grouped ? "subtle" : "ghost"}
									size="icon-sm"
									aria-pressed={grouped}
									aria-label={t("sessions.groupByProject")}
									onClick={() => setSessionsPatch({ grouped: !grouped })}
									className={cn(
										!grouped && "text-muted-foreground hover:text-foreground",
									)}
								>
									<FolderTree className="size-4" />
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">
								{t("sessions.groupByProject")}
							</TooltipContent>
						</Tooltip>

						{grouped ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant="ghost"
										size="icon-sm"
										aria-label={
											allExpanded
												? t("sessions.collapseAll")
												: t("sessions.expandAll")
										}
										onClick={() =>
											setSessionsExpanded(allExpanded ? [] : allGroupKeys)
										}
										className="text-muted-foreground hover:text-foreground"
									>
										{allExpanded ? (
											<ChevronsDownUp className="size-4" />
										) : (
											<ChevronsUpDown className="size-4" />
										)}
									</Button>
								</TooltipTrigger>
								<TooltipContent side="bottom">
									{allExpanded
										? t("sessions.collapseAll")
										: t("sessions.expandAll")}
								</TooltipContent>
							</Tooltip>
						) : null}

						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									variant="ghost"
									size="icon-sm"
									disabled={filtered.length === 0}
									aria-label={t("common.export")}
									onClick={() => setExportDialogOpen(true)}
									className="text-muted-foreground hover:text-foreground"
								>
									<Download className="size-4" />
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">
								{t("common.export")}
							</TooltipContent>
						</Tooltip>
					</div>
				</div>

				<div className="mt-3 flex flex-wrap items-center justify-between gap-2">
					<div className="no-scrollbar flex items-center gap-1 overflow-x-auto">
						<button
							type="button"
							onClick={() => updateSessionFilters({ harness: null })}
							className={cn(
								"inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] transition-colors",
								!harness
									? "bg-active-surface font-medium text-foreground"
									: "text-muted-foreground hover:bg-hover/70 hover:text-foreground",
							)}
						>
							<span>{t("filters.allHarnesses")}</span>
							<span className="text-[10.5px] opacity-70 tabular">
								{formatNumber(harnessBaseSessions.length)}
							</span>
						</button>
						{harnessItems.map(({ name, info }) => {
							const active = harness === name;
							return (
								<button
									key={name}
									type="button"
									onClick={() => updateSessionFilters({ harness: name })}
									title={
										info?.available
											? getHarnessLabel(name)
											: t("harnesses.notInstalled")
									}
									className={cn(
										"inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] transition-colors",
										active
											? "bg-active-surface font-medium text-foreground"
											: "text-muted-foreground hover:bg-hover/70 hover:text-foreground",
									)}
								>
									<HarnessDot harness={name} />
									<span>{getHarnessLabel(name)}</span>
									<span className="text-[10.5px] opacity-70 tabular">
										{formatNumber(counts.get(name) ?? 0)}
									</span>
								</button>
							);
						})}
					</div>

					<div className="flex shrink-0 items-center gap-2.5 text-[11px] text-muted-foreground tabular">
						<span>
							{t("count.sessions", {
								count: filtered.length,
								formatted: formatNumber(filtered.length),
							})}
						</span>
					</div>
				</div>

				{activePopoverFiltersCount > 0 ? (
					<div className="mt-2.5 flex flex-wrap items-center gap-1.5">
						{projects.map((cwd) => (
							<span
								key={cwd}
								className="inline-flex items-center gap-1 rounded-full bg-surface py-0.5 pl-2.5 pr-1 font-mono text-[10.5px] text-foreground/90"
							>
								<span>
									{cwd === UNKNOWN_PROJECT_KEY
										? t("projects.unknown")
										: (cwd.split("/").at(-1) ?? cwd)}
								</span>
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									aria-label={t("sessions.clearProjectFilter")}
									onClick={() =>
										updateSessionFilters({
											projects: projects.filter((value) => value !== cwd),
										})
									}
									className="size-4 text-muted-foreground hover:text-foreground"
								>
									<X className="size-3" />
								</Button>
							</span>
						))}
						{models.map((model) => (
							<span
								key={model}
								className="inline-flex items-center gap-1 rounded-full bg-surface py-0.5 pl-2.5 pr-1 text-[10.5px] text-foreground/90"
							>
								<span>{model}</span>
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									aria-label={t("sessions.clearModelFilter")}
									onClick={() =>
										updateSessionFilters({
											models: models.filter((value) => value !== model),
										})
									}
									className="size-4 text-muted-foreground hover:text-foreground"
								>
									<X className="size-3" />
								</Button>
							</span>
						))}
						{includeInternal ? (
							<span className="inline-flex items-center gap-1 rounded-full bg-surface py-0.5 pl-2.5 pr-1 text-[10.5px] text-foreground/90">
								<span>{t("sessions.internalShown")}</span>
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									aria-label={t("common.clear")}
									onClick={toggleInternal}
									className="size-4 text-muted-foreground hover:text-foreground"
								>
									<X className="size-3" />
								</Button>
							</span>
						) : null}
						{showEmpty ? (
							<span className="inline-flex items-center gap-1 rounded-full bg-surface py-0.5 pl-2.5 pr-1 text-[10.5px] text-foreground/90">
								<span>{t("sessions.empty")}</span>
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									aria-label={t("common.clear")}
									onClick={() => updateSessionFilters({ showEmpty: false })}
									className="size-4 text-muted-foreground hover:text-foreground"
								>
									<X className="size-3" />
								</Button>
							</span>
						) : null}
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={clearFilters}
							className="h-6 rounded-full px-2 text-[10.5px] text-muted-foreground hover:text-foreground"
						>
							{t("common.clear")}
						</Button>
					</div>
				) : null}

				{filtered.length === 0 && directIdMatches.length > 0 ? (
					<div className="mt-4 rounded-xl bg-surface/55 p-3">
						<div className="mb-1.5 px-2 text-[11px] font-medium text-muted-foreground">
							{t("common.sessions")}
						</div>
						<div className="space-y-0.5">
							{directIdMatches.map((match) => (
								<Link
									key={match.key}
									to={`/sessions/${match.harness}/${encodeURIComponent(match.sessionId)}`}
									className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-[12px] transition-colors hover:bg-hover/75"
								>
									<div className="min-w-0 flex-1">
										<div className="truncate font-medium">
											{localizeLabel(t, match.title)}
										</div>
										<div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
											{match.sessionId}
										</div>
									</div>
									<span className="shrink-0 text-[11px] text-muted-foreground">
										{HARNESS_LABELS[match.harness]}
									</span>
								</Link>
							))}
						</div>
					</div>
				) : null}

				<SessionList
					loading={(sessions.isLoading && !sessions.data) || isBodySearching}
					error={
						sessions.isError
							? sessions.error.message
							: committedQuery && bodySearchError(bodySnippets, sessions.error)
					}
					filtered={deferredFiltered}
					groups={deferredGroups}
					expandedGroups={expandedGroups}
					forceExpand={Boolean(committedQuery)}
					snippets={bodySnippets}
					terms={parsed.terms}
					hasFilters={hasFilters}
					includeInternal={includeInternal}
					childrenByParentKey={childrenByParentKey}
					onToggleGroup={toggleGroup}
					onClearFilters={clearFilters}
				/>

				<BatchExportDialog
					open={exportDialogOpen}
					sessionKeys={exportSessionKeys}
					defaultDetailLevel={defaultDetailLevel}
					onOpenChange={setExportDialogOpen}
				/>
			</PageContainer>
		</TooltipProvider>
	);
}

function bodySearchError(
	_snippets: Record<string, string>,
	error: Error | null,
): string | null {
	return error ? error.message : null;
}
