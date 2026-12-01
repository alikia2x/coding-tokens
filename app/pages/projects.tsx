import { matchesTextQuery, parseSearchQuery } from "@shared/search";
import { HARNESS_LABELS, type ProjectReportRow } from "@shared/types";
import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router";
import { Sparkline } from "~/components/charts/sparkline";
import { EmptyState } from "~/components/empty-state";
import { HarnessDotCluster } from "~/components/harness-badge";
import { PageContainer } from "~/components/page-container";
import { SectionHeading } from "~/components/section-heading";
import { SummaryStrip } from "~/components/summary-strip";
import { formatDisplayPath } from "~/components/tool-renderers";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import {
	formatCost,
	formatNumber,
	formatRelativeTime,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { useResolvedRange } from "~/lib/hooks";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { useProjects } from "~/lib/queries";
import { type ProjectSortKey, useAppStore } from "~/lib/store";
import { sessionsPath, UNKNOWN_PROJECT_KEY } from "~/lib/time-range";

function compareNullable(
	left: number | null,
	right: number | null,
	direction: "asc" | "desc",
): number {
	if (left === null && right === null) return 0;
	if (left === null) return 1;
	if (right === null) return -1;
	return direction === "asc" ? left - right : right - left;
}

function compareProjects(
	left: ProjectReportRow,
	right: ProjectReportRow,
	key: string,
	direction: "asc" | "desc",
): number {
	if (key === "recent") {
		return compareNullable(
			left.lastActivityAt,
			right.lastActivityAt,
			direction,
		);
	}
	const sign = direction === "asc" ? 1 : -1;
	switch (key) {
		case "name":
			return left.name.localeCompare(right.name) * sign;
		case "sessions":
			return (left.totals.sessions - right.totals.sessions) * sign;
		case "requests":
			return (left.totals.requests - right.totals.requests) * sign;
		case "tokens":
			return (totalTokens(left.totals) - totalTokens(right.totals)) * sign;
		default:
			return (left.totals.costUsd - right.totals.costUsd) * sign;
	}
}

export function ProjectsPage() {
	const range = useResolvedRange();
	const projects = useProjects(range);
	const query = useAppStore((state) => state.projectsPage.query);
	const sort = useAppStore((state) => state.projectsPage.sort);
	const setQuery = useAppStore((state) => state.setProjectsQuery);
	const setSort = useAppStore((state) => state.setProjectsSort);
	const t = useT();
	const parsed = useMemo(() => parseSearchQuery(query), [query]);

	const rows = useMemo(() => {
		const filtered = (projects.data?.rows ?? []).filter((row) => {
			const localized = localizeLabel(t, row.name);
			const harnessLabels = row.harnesses.map(
				(harness) => HARNESS_LABELS[harness] ?? harness,
			);
			return matchesTextQuery(
				parsed,
				[
					row.name,
					localized,
					row.cwd ?? "",
					...row.models,
					...row.harnesses,
					...harnessLabels,
				],
				{
					project: [row.name, localized, row.cwd ?? ""],
					model: row.models,
					harness: [...row.harnesses, ...harnessLabels],
				},
			);
		});
		return [...filtered].sort((left, right) =>
			compareProjects(left, right, sort.key, sort.direction),
		);
	}, [projects.data, parsed, sort, t]);

	const summary = useMemo(
		() =>
			rows.reduce(
				(acc, row) => ({
					sessions: acc.sessions + row.totals.sessions,
					requests: acc.requests + row.totals.requests,
					tokens: acc.tokens + totalTokens(row.totals),
					cost: acc.cost + row.totals.costUsd,
				}),
				{ sessions: 0, requests: 0, tokens: 0, cost: 0 },
			),
		[rows],
	);

	const maxCost = useMemo(() => {
		const peak = Math.max(0, ...rows.map((row) => row.totals.costUsd));
		return peak > 0 ? peak : 1;
	}, [rows]);

	function onSortKeyChange(key: string): void {
		const nextKey = key as ProjectSortKey;
		setSort({
			key: nextKey,
			direction: nextKey === "name" ? "asc" : "desc",
		});
	}

	function toggleSortDirection(): void {
		setSort({
			key: sort.key,
			direction: sort.direction === "desc" ? "asc" : "desc",
		});
	}

	function onHeaderSort(key: ProjectSortKey): void {
		if (sort.key === key) {
			toggleSortDirection();
		} else {
			onSortKeyChange(key);
		}
	}

	const isInitialLoading = projects.isLoading && !projects.data;

	return (
		<PageContainer className="page-enter max-w-[1160px]">
			<SectionHeading
				title={
					<span className="text-[22px] font-semibold tracking-[-0.025em]">
						{t("common.projects")}
					</span>
				}
				description={
					<span className="mt-0.5 inline-block text-[12.5px] text-muted-foreground">
						{t("count.activeProjects", {
							count: rows.length,
							formatted: formatNumber(rows.length),
						})}
					</span>
				}
			/>

			<SummaryStrip
				items={[
					{ label: t("metric.cost"), value: formatCost(summary.cost) },
					{ label: t("metric.tokens"), value: formatTokens(summary.tokens) },
					{
						label: t("metric.requests"),
						value: formatNumber(summary.requests),
					},
					{
						label: t("common.sessions"),
						value: formatNumber(summary.sessions),
					},
				]}
			/>

			<div className="mt-4 flex flex-wrap items-center justify-between gap-3">
				<div className="relative w-full sm:w-80 md:w-96">
					<Search className="pointer-events-none absolute left-3 top-2.5 size-3.5 text-muted-foreground" />
					<Input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t("projects.search")}
						className="h-8.5 rounded-xl border-0 bg-surface/85 pl-8.5 pr-8 text-[12.5px] shadow-none"
						data-search-input
					/>
					{query ? (
						<Tooltip>
							<TooltipTrigger asChild>
								<button
									type="button"
									onClick={() => setQuery("")}
									aria-label={t("common.clear")}
									className="absolute right-2 top-1.5 inline-flex size-5.5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
								>
									<X className="size-3.5" />
								</button>
							</TooltipTrigger>
							<TooltipContent>{t("common.clear")}</TooltipContent>
						</Tooltip>
					) : null}
				</div>

				<div className="flex items-center gap-0.5 rounded-lg bg-surface/80 p-0.5">
					<Select value={sort.key} onValueChange={onSortKeyChange}>
						<SelectTrigger
							size="sm"
							className="h-7 min-w-28 rounded-md border-0 bg-transparent px-2 text-[12px] shadow-none hover:bg-hover"
							aria-label={t("common.sortBy")}
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							<SelectItem value="cost">{t("metric.cost")}</SelectItem>
							<SelectItem value="tokens">{t("metric.tokens")}</SelectItem>
							<SelectItem value="sessions">{t("common.sessions")}</SelectItem>
							<SelectItem value="requests">{t("metric.requests")}</SelectItem>
							<SelectItem value="recent">{t("common.last")}</SelectItem>
							<SelectItem value="name">{t("common.project")}</SelectItem>
						</SelectContent>
					</Select>
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								className="size-7 text-muted-foreground hover:text-foreground"
								onClick={toggleSortDirection}
								aria-label={
									sort.direction === "asc"
										? t("common.ascending")
										: t("common.descending")
								}
							>
								{sort.direction === "asc" ? (
									<ArrowUp className="size-3.5" />
								) : (
									<ArrowDown className="size-3.5" />
								)}
							</Button>
						</TooltipTrigger>
						<TooltipContent>
							{sort.direction === "asc"
								? t("common.ascending")
								: t("common.descending")}
						</TooltipContent>
					</Tooltip>
				</div>
			</div>

			{isInitialLoading && (
				<div className="mt-4 space-y-2">
					{Array.from({ length: 8 }, (_, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: static placeholder list
						<Skeleton key={index} className="h-14 rounded-xl" />
					))}
				</div>
			)}
			{projects.isError && (
				<div className="mt-4 rounded-xl bg-destructive-surface p-4 text-sm text-destructive">
					{t("error.usageLoad")} {projects.error.message}
				</div>
			)}
			{!isInitialLoading && !projects.isError && rows.length === 0 && (
				<EmptyState
					className="mt-4"
					title={t("empty.projectsInRange")}
					description={t("empty.widenSearch")}
				/>
			)}
			{!isInitialLoading && rows.length > 0 && (
				<div className="mt-5">
					<div className="hidden grid-cols-[minmax(200px,1.25fr)_88px_64px_72px_84px_116px_72px_96px] items-center gap-3 border-b border-border-subtle pb-2 text-[11px] font-medium text-muted-foreground lg:grid">
						<ColumnSortButton
							label={t("common.project")}
							active={sort.key === "name"}
							direction={sort.direction}
							align="left"
							onClick={() => onHeaderSort("name")}
						/>
						<span>{t("common.harnesses")}</span>
						<ColumnSortButton
							label={t("common.sessions")}
							active={sort.key === "sessions"}
							direction={sort.direction}
							onClick={() => onHeaderSort("sessions")}
						/>
						<ColumnSortButton
							label={t("metric.requests")}
							active={sort.key === "requests"}
							direction={sort.direction}
							onClick={() => onHeaderSort("requests")}
						/>
						<ColumnSortButton
							label={t("metric.tokens")}
							active={sort.key === "tokens"}
							direction={sort.direction}
							onClick={() => onHeaderSort("tokens")}
						/>
						<ColumnSortButton
							label={t("metric.cost")}
							active={sort.key === "cost"}
							direction={sort.direction}
							onClick={() => onHeaderSort("cost")}
						/>
						<ColumnSortButton
							label={t("common.last")}
							active={(sort.key as string) === "recent"}
							direction={sort.direction}
							onClick={() => onHeaderSort("recent" as ProjectSortKey)}
						/>
						<span className="text-right">{t("common.trend")}</span>
					</div>
					<div className="-mx-3 mt-1 space-y-0.5">
						{rows.map((row) => {
							const shareWidth =
								row.totals.costUsd > 0
									? Math.max(3, (row.totals.costUsd / maxCost) * 100)
									: 0;
							return (
								<Link
									key={row.cwd ?? row.name}
									to={sessionsPath(range, {
										project: row.cwd ?? UNKNOWN_PROJECT_KEY,
									})}
									className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-3 py-2.5 text-[12.5px] transition-colors hover:bg-hover/65 lg:grid-cols-[minmax(200px,1.25fr)_88px_64px_72px_84px_116px_72px_96px]"
								>
									<div className="min-w-0">
										<div className="truncate font-medium text-foreground">
											{localizeLabel(t, row.name)}
										</div>
										{row.cwd ? (
											<div className="truncate font-mono text-[10.5px] text-muted-foreground">
												{formatDisplayPath(row.cwd)}
											</div>
										) : null}
									</div>

									<div className="hidden lg:flex lg:items-center">
										<HarnessDotCluster harnesses={row.harnesses} />
									</div>

									<span className="hidden text-right text-[12px] tabular lg:block">
										{formatNumber(row.totals.sessions)}
									</span>
									<span className="hidden text-right text-[12px] tabular lg:block">
										{formatNumber(row.totals.requests)}
									</span>
									<span className="hidden text-right text-[12px] tabular lg:block">
										{formatTokens(totalTokens(row.totals))}
									</span>

									<div className="text-right">
										<div className="text-[12.5px] font-medium tabular">
											{formatCost(row.totals.costUsd)}
										</div>
										<div className="ml-auto mt-1 h-[2.5px] w-20 overflow-hidden rounded-full bg-border/50 max-lg:hidden">
											<div
												className="h-full rounded-full bg-chart-1/65 transition-[width] duration-300"
												style={{ width: `${shareWidth}%` }}
											/>
										</div>
										<div className="text-[10.5px] text-muted-foreground tabular lg:hidden">
											{formatTokens(totalTokens(row.totals))}
										</div>
									</div>

									<span className="hidden text-right text-[11px] text-muted-foreground lg:block">
										{formatRelativeTime(row.lastActivityAt)}
									</span>
									<div className="hidden justify-end lg:flex">
										<Sparkline values={row.sparkline} className="h-5 w-24" />
									</div>
								</Link>
							);
						})}
					</div>
				</div>
			)}
		</PageContainer>
	);
}

function ColumnSortButton({
	label,
	active,
	direction,
	align = "right",
	onClick,
}: {
	label: string;
	active: boolean;
	direction: "asc" | "desc";
	align?: "left" | "right";
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			className={
				align === "right"
					? "ml-auto inline-flex items-center gap-1 transition-colors hover:text-foreground"
					: "inline-flex items-center gap-1 transition-colors hover:text-foreground"
			}
		>
			<span className={active ? "text-foreground" : undefined}>{label}</span>
			{active ? (
				direction === "asc" ? (
					<ArrowUp className="size-3 text-foreground" />
				) : (
					<ArrowDown className="size-3 text-foreground" />
				)
			) : null}
		</button>
	);
}
