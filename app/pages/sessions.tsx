import { HARNESS_LABELS } from "@shared/types";
import { Download, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { PageContainer } from "~/components/page-container";
import { BatchExportDialog } from "~/components/sessions/batch-export-dialog";
import { SessionList } from "~/components/sessions/session-list";
import { SessionsSidebar } from "~/components/sessions/sessions-sidebar";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { type TranslationKey, useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import type { SessionSortKey } from "~/lib/store";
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
		rangeLabel,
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
		expandedGroups,
		parsed,
		isBodySearching,
		bodySnippets,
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

	return (
		<PageContainer className="pt-6">
			<div className="grid gap-6 lg:grid-cols-[232px_minmax(0,1fr)]">
				<SessionsSidebar
					harness={harness}
					projects={projects}
					models={models}
					includeInternal={includeInternal}
					showEmpty={showEmpty}
					hasFilters={hasFilters}
					totalFiltered={filtered.length}
					totalBase={harnessBaseSessions.length}
					counts={counts}
					projectOptions={projectOptions}
					modelOptions={modelOptions}
					status={status.data}
					rangeLabel={rangeLabel}
					onSelectHarness={(next) => updateSessionFilters({ harness: next })}
					onSetProjects={(values) => updateSessionFilters({ projects: values })}
					onSetModels={(values) => updateSessionFilters({ models: values })}
					onToggleInternal={toggleInternal}
					onToggleEmpty={() => updateSessionFilters({ showEmpty: !showEmpty })}
					onClearFilters={clearFilters}
				/>

				<section className="min-w-0">
					<div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-card/50 p-2">
						<div className="relative min-w-48 flex-1">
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
									if (
										event.key === "Escape" &&
										(draftQuery || committedQuery)
									) {
										event.preventDefault();
										clearSearch();
									}
								}}
								placeholder={t("sessions.search")}
								className="h-8 border-0 bg-transparent pl-8 pr-14 text-[12px] shadow-none focus-visible:ring-0"
								data-search-input
							/>
							{draftQuery || committedQuery ? (
								<div className="absolute right-1.5 top-1 flex items-center gap-0.5">
									{draftQuery.trim() !== committedQuery ? (
										<Button
											type="button"
											variant="ghost"
											size="icon-sm"
											className="h-6 w-6 text-[10px] text-muted-foreground"
											onClick={() => commitSearch(draftQuery)}
											aria-label={t("common.search")}
										>
											↵
										</Button>
									) : null}
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										className="h-6 w-6 text-muted-foreground"
										onClick={clearSearch}
										aria-label={t("common.clear")}
									>
										<X className="size-3.5" />
									</Button>
								</div>
							) : null}
						</div>

						<div className="flex flex-wrap items-center gap-1.5">
							<Select
								value={sort}
								onValueChange={(value) =>
									setSessionsPatch({ sort: value as SortKey })
								}
							>
								<SelectTrigger size="sm" className="w-[124px] text-[12px]">
									<SelectValue />
								</SelectTrigger>
								<SelectContent align="end">
									{Object.entries(sortLabels).map(([value, label]) => (
										<SelectItem key={value} value={value}>
											{t(label)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>

							<div className="flex h-8 items-center gap-2 rounded-md border border-border/70 px-2.5 text-[12px] text-muted-foreground">
								<Switch
									checked={grouped}
									onCheckedChange={(checked) =>
										setSessionsPatch({ grouped: checked })
									}
									aria-label={t("sessions.groupByProject")}
								/>
								{t("sessions.group")}
							</div>

							{grouped ? (
								<Button
									variant="ghost"
									size="sm"
									onClick={() =>
										setSessionsExpanded(allExpanded ? [] : allGroupKeys)
									}
								>
									{allExpanded
										? t("sessions.collapseAll")
										: t("sessions.expandAll")}
								</Button>
							) : null}

							<Button
								variant="outline"
								size="sm"
								disabled={filtered.length === 0}
								onClick={() => setExportDialogOpen(true)}
							>
								<Download className="size-3.5" />
								{t("common.export")}
							</Button>
						</div>
					</div>

					{filtered.length === 0 && directIdMatches.length > 0 ? (
						<div className="mt-3 rounded-lg border bg-card p-3">
							<div className="mb-2 text-[11px] text-muted-foreground">
								{t("common.sessions")}
							</div>
							<div className="divide-y">
								{directIdMatches.map((match) => (
									<Link
										key={match.key}
										to={`/sessions/${match.harness}/${encodeURIComponent(match.sessionId)}`}
										className="flex items-center justify-between gap-3 py-2 text-[12px] transition-colors hover:text-foreground"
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
								: committedQuery &&
									bodySearchError(bodySnippets, sessions.error)
						}
						filtered={deferredFiltered}
						groups={deferredGroups}
						expandedGroups={expandedGroups}
						forceExpand={Boolean(committedQuery)}
						snippets={bodySnippets}
						terms={parsed.terms}
						hasFilters={hasFilters}
						onToggleGroup={toggleGroup}
						onClearFilters={clearFilters}
					/>
				</section>
			</div>

			<BatchExportDialog
				open={exportDialogOpen}
				sessionKeys={exportSessionKeys}
				defaultDetailLevel={defaultDetailLevel}
				onOpenChange={setExportDialogOpen}
			/>
		</PageContainer>
	);
}

function bodySearchError(
	_snippets: Record<string, string>,
	error: Error | null,
): string | null {
	return error ? error.message : null;
}
