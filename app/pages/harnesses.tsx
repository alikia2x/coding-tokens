import { matchesTextQuery, parseSearchQuery } from "@shared/search";
import type { HarnessReportRow } from "@shared/types";
import { cn } from "cn";
import {
	AlertTriangle,
	ArrowUpRight,
	Check,
	ChevronRight,
	Copy,
	Search,
	X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { EmptyState } from "~/components/empty-state";
import { HarnessDot } from "~/components/harness-badge";
import { PageContainer } from "~/components/page-container";
import { SectionHeading } from "~/components/section-heading";
import { SummaryStrip } from "~/components/summary-strip";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import { ColumnSortButton, SortControl } from "~/components/ui/sort-control";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import {
	formatCost,
	formatNumber,
	formatPercent,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { useResolvedRange } from "~/lib/hooks";
import { useT } from "~/lib/i18n";
import { useHarnesses } from "~/lib/queries";
import {
	type HarnessSortKey,
	type SortDirection,
	useAppStore,
} from "~/lib/store";
import { type ResolvedRange, sessionsPath } from "~/lib/time-range";

function resolveCostShare(row: HarnessReportRow, totalCost: number): number {
	if (Number.isFinite(row.costShare)) return row.costShare;
	return totalCost > 0 ? row.totals.costUsd / totalCost : 0;
}

function compareHarnesses(
	left: HarnessReportRow,
	right: HarnessReportRow,
	key: HarnessSortKey,
	direction: SortDirection,
	totalCost: number,
): number {
	const sign = direction === "asc" ? 1 : -1;
	let primary = 0;
	switch (key) {
		case "name":
			primary = left.label.localeCompare(right.label);
			break;
		case "costShare":
			primary =
				resolveCostShare(left, totalCost) - resolveCostShare(right, totalCost);
			break;
		case "sessions":
			primary = left.totals.sessions - right.totals.sessions;
			break;
		case "requests":
			primary = left.totals.requests - right.totals.requests;
			break;
		case "tokens":
			primary = totalTokens(left.totals) - totalTokens(right.totals);
			break;
		default:
			primary = left.totals.costUsd - right.totals.costUsd;
			break;
	}
	if (primary !== 0) return primary * sign;
	const tokenTie =
		(totalTokens(left.totals) - totalTokens(right.totals)) * sign;
	if (tokenTie !== 0) return tokenTie;
	return left.label.localeCompare(right.label);
}

export function HarnessesPage() {
	const range = useResolvedRange();
	const harnesses = useHarnesses(range);
	const query = useAppStore((state) => state.harnessesPage.query);
	const openList = useAppStore((state) => state.harnessesPage.open);
	const sort = useAppStore((state) => state.harnessesPage.sort);
	const setQuery = useAppStore((state) => state.setHarnessesQuery);
	const toggleHarnessOpen = useAppStore((state) => state.toggleHarnessOpen);
	const setSort = useAppStore((state) => state.setHarnessesSort);
	const open = useMemo(() => new Set(openList), [openList]);
	const t = useT();
	const parsed = useMemo(() => parseSearchQuery(query), [query]);
	const totals = harnesses.data?.totals;
	const totalCost = totals?.costUsd ?? 0;
	const rows = useMemo(() => {
		const filtered = (harnesses.data?.rows ?? [])
			.filter((row) => row.totals.sessions > 0 || row.totals.requests > 0)
			.filter((row) =>
				matchesTextQuery(
					parsed,
					[
						row.label,
						row.harness,
						...row.paths,
						...row.topModels.map((model) => model.model),
					],
					{
						harness: [row.label, row.harness],
						model: row.topModels.map((model) => model.model),
					},
				),
			);
		return [...filtered].sort((left, right) =>
			compareHarnesses(left, right, sort.key, sort.direction, totalCost),
		);
	}, [harnesses.data, parsed, sort, totalCost]);

	const sortOptions = useMemo(
		() => [
			{ value: "cost" as HarnessSortKey, label: t("metric.cost") },
			{ value: "costShare" as HarnessSortKey, label: t("metric.costShare") },
			{ value: "tokens" as HarnessSortKey, label: t("metric.tokens") },
			{ value: "sessions" as HarnessSortKey, label: t("common.sessions") },
			{ value: "requests" as HarnessSortKey, label: t("metric.requests") },
			{ value: "name" as HarnessSortKey, label: t("common.harness") },
		],
		[t],
	);

	function onSortKeyChange(key: HarnessSortKey): void {
		setSort({
			key,
			direction: key === "name" ? "asc" : "desc",
		});
	}

	function toggleSortDirection(): void {
		setSort({
			key: sort.key,
			direction: sort.direction === "desc" ? "asc" : "desc",
		});
	}

	function onHeaderSort(key: HarnessSortKey): void {
		if (sort.key === key) {
			toggleSortDirection();
		} else {
			onSortKeyChange(key);
		}
	}

	function toggle(harness: string): void {
		toggleHarnessOpen(harness);
	}

	if (harnesses.isLoading && !harnesses.data) {
		return (
			<PageContainer>
				<Skeleton className="h-7 w-36 rounded-lg" />
				<Skeleton className="mt-4 h-20 rounded-xl" />
				<div className="mt-4 space-y-2.5">
					{Array.from({ length: 5 }, (_, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: static placeholder list
						<Skeleton key={index} className="h-14 rounded-xl" />
					))}
				</div>
			</PageContainer>
		);
	}

	if (harnesses.isError && !harnesses.data) {
		return (
			<PageContainer>
				<div className="select-text rounded-xl bg-destructive-surface p-4 text-sm text-destructive">
					{t("error.usageLoad")} {harnesses.error.message}
				</div>
			</PageContainer>
		);
	}

	return (
		<PageContainer className="page-enter max-w-[1160px]">
			<SectionHeading
				as="h1"
				title={t("common.harnesses")}
				description={t("harnesses.description")}
			/>
			<SummaryStrip
				items={[
					{
						label: t("metric.cost"),
						value: formatCost(totals?.costUsd ?? 0),
					},
					{
						label: t("metric.tokens"),
						value: formatTokens(totals ? totalTokens(totals) : 0),
					},
					{
						label: t("metric.requests"),
						value: formatNumber(totals?.requests ?? 0),
					},
					{
						label: t("common.sessions"),
						value: formatNumber(totals?.sessions ?? 0),
					},
				]}
			/>
			<div className="mt-4 flex flex-wrap items-center justify-between gap-3">
				<div className="relative min-w-0 flex-1">
					<Search className="pointer-events-none absolute left-3 top-2.5 size-3.5 text-muted-foreground" />
					<Input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t("harnesses.search")}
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

				<SortControl
					value={sort.key}
					options={sortOptions}
					direction={sort.direction}
					onValueChange={onSortKeyChange}
					onToggleDirection={toggleSortDirection}
					className="lg:hidden"
				/>
			</div>

			{harnesses.isError ? (
				<div className="mt-4 select-text rounded-xl bg-destructive-surface p-4 text-sm text-destructive">
					{t("error.usageLoad")} {harnesses.error.message}
				</div>
			) : null}

			{rows.length === 0 ? (
				<EmptyState
					className="mt-4"
					title={t("empty.results")}
					description={t("empty.widenSearch")}
				/>
			) : (
				<div className="mt-5">
					<div className="hidden select-none grid-cols-[minmax(180px,1.4fr)_130px_76px_76px_92px_104px_20px] items-center gap-3 border-b border-border-subtle pb-2 text-[11px] font-medium text-muted-foreground lg:grid">
						<ColumnSortButton
							label={t("common.harness")}
							active={sort.key === "name"}
							direction={sort.direction}
							align="left"
							onClick={() => onHeaderSort("name")}
						/>
						<ColumnSortButton
							label={t("metric.costShare")}
							active={sort.key === "costShare"}
							direction={sort.direction}
							align="left"
							onClick={() => onHeaderSort("costShare")}
						/>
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
						<span />
					</div>
					<div className="-mx-3 mt-1 space-y-1">
						{rows.map((row) => (
							<HarnessRow
								key={row.harness}
								row={row}
								open={open.has(row.harness)}
								range={range}
								onToggle={() => toggle(row.harness)}
							/>
						))}
					</div>
				</div>
			)}
		</PageContainer>
	);
}

function HarnessRow({
	row,
	open,
	range,
	onToggle,
}: {
	row: HarnessReportRow;
	open: boolean;
	range: ResolvedRange;
	onToggle: () => void;
}) {
	const t = useT();
	const [copiedPath, setCopiedPath] = useState<string | null>(null);

	function copyPath(path: string): void {
		void navigator.clipboard?.writeText(path);
		setCopiedPath(path);
		setTimeout(() => {
			setCopiedPath((prev) => (prev === path ? null : prev));
		}, 1500);
	}

	return (
		<div
			className={cn(
				"rounded-xl transition-colors",
				open ? "bg-surface/45" : "hover:bg-hover/55",
			)}
		>
			<button
				type="button"
				onClick={onToggle}
				aria-expanded={open}
				className="grid w-full min-w-0 select-none grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-3 text-left lg:grid-cols-[minmax(180px,1.4fr)_130px_76px_76px_92px_104px_20px]"
			>
				<span className="flex min-w-0 flex-col">
					<span className="flex items-center gap-2">
						<HarnessDot harness={row.harness} className="size-2.5" />
						<span className="truncate text-[12.5px] font-medium text-foreground">
							{row.label}
						</span>
						{row.warnings.length ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<span className="inline-flex text-warning">
										<AlertTriangle className="size-3.5" />
									</span>
								</TooltipTrigger>
								<TooltipContent>{row.warnings[0]}</TooltipContent>
							</Tooltip>
						) : null}
					</span>
					{row.paths[0] ? (
						<span
							className="mt-0.5 truncate pl-4.5 font-mono text-[10.5px] text-muted-foreground"
							title={row.paths[0]}
						>
							{row.paths[0]}
						</span>
					) : null}
				</span>

				<span className="hidden items-center gap-2 lg:flex">
					<span className="h-1 flex-1 overflow-hidden rounded-full bg-muted/90">
						<span
							className="block h-full rounded-full bg-chart-1/80 transition-[width] duration-300"
							style={{
								width:
									row.costShare > 0
										? `${Math.max(2, row.costShare * 100)}%`
										: "0%",
							}}
						/>
					</span>
					<span className="w-10 shrink-0 text-right text-[11px] text-muted-foreground tabular">
						{formatPercent(row.costShare)}
					</span>
				</span>

				<span className="hidden text-right text-[12px] tabular lg:block">
					{formatNumber(row.totals.sessions)}
				</span>
				<span className="hidden text-right text-[12px] tabular lg:block">
					{formatNumber(row.totals.requests)}
				</span>
				<span className="hidden text-right text-[12px] tabular lg:block">
					{formatTokens(totalTokens(row.totals))}
				</span>
				<span className="shrink-0 whitespace-nowrap text-right text-[12.5px] font-medium tabular">
					{formatCost(row.totals.costUsd)}
				</span>
				<ChevronRight
					className={cn(
						"size-4 justify-self-end text-muted-foreground transition-transform duration-150",
						open && "rotate-90",
					)}
				/>
			</button>

			<div className="collapse-grid" data-open={open}>
				<div>
					<div className="grid gap-6 px-4 pb-4 pt-1 lg:grid-cols-[1.05fr_1fr]">
						<div>
							<div className="select-none text-[11.5px] font-medium text-muted-foreground">
								{t("harnesses.dataSources")}
							</div>
							<div className="mt-1.5 space-y-1">
								{row.paths.map((path) => (
									<div
										key={path}
										className="group/path flex items-center justify-between gap-2 rounded-md px-2 py-1 transition-colors hover:bg-hover/65"
									>
										<span
											className="min-w-0 select-text truncate font-mono text-[10.5px] text-muted-foreground"
											title={path}
										>
											{path}
										</span>
										<Tooltip>
											<TooltipTrigger asChild>
												<button
													type="button"
													onClick={() => copyPath(path)}
													aria-label={t("common.copyPath")}
													className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover/path:opacity-100 hover:text-foreground"
												>
													{copiedPath === path ? (
														<Check className="size-3 text-success" />
													) : (
														<Copy className="size-3" />
													)}
												</button>
											</TooltipTrigger>
											<TooltipContent>
												{copiedPath === path
													? t("common.copied")
													: t("common.copyPath")}
											</TooltipContent>
										</Tooltip>
									</div>
								))}
							</div>

							{row.warnings.length ? (
								<div className="mt-2.5 flex items-start gap-2 rounded-lg bg-warning-surface px-2.5 py-2 text-[11.5px] text-warning">
									<AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
									<span className="select-text">{row.warnings[0]}</span>
								</div>
							) : null}
						</div>

						<div>
							<div className="flex select-none items-center justify-between text-[11.5px]">
								<span className="font-medium text-muted-foreground">
									{t("overview.topModels")}
								</span>
								<Link
									to={sessionsPath(range, { harness: row.harness })}
									className="inline-flex items-center gap-1 text-[11px] font-medium text-link hover:underline"
								>
									<span>{t("harnesses.viewSessions")}</span>
									<ArrowUpRight className="size-3" />
								</Link>
							</div>
							<div className="-mx-2 mt-1.5 space-y-0.5">
								{row.topModels.map((model) => (
									<Link
										key={model.model}
										to={sessionsPath(range, {
											harness: row.harness,
											model: model.model,
										})}
										className="grid grid-cols-[minmax(0,1fr)_80px_84px] items-center gap-3 rounded-md px-2 py-1.5 text-[11.5px] transition-colors hover:bg-hover/75"
									>
										<span className="min-w-0 select-text truncate font-medium text-foreground">
											{model.model}
										</span>
										<span className="select-text text-right text-muted-foreground tabular">
											{formatTokens(model.tokens)}
										</span>
										<span className="select-text text-right font-medium tabular">
											{formatCost(model.costUsd)}
										</span>
									</Link>
								))}
								{!row.topModels.length ? (
									<p className="px-2 py-3 text-[11.5px] text-muted-foreground">
										{t("empty.modelUsage")}
									</p>
								) : null}
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
