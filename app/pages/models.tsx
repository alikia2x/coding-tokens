import { matchesTextQuery, parseSearchQuery } from "@shared/search";
import { HARNESS_LABELS, type ModelReportRow } from "@shared/types";
import { cn } from "cn";
import { Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Sparkline } from "~/components/charts/sparkline";
import { EmptyState } from "~/components/empty-state";
import { HarnessDotCluster } from "~/components/harness-badge";
import { ModelBrandIcon } from "~/components/model-badge";
import { PageContainer } from "~/components/page-container";
import { ModelPricingDialog } from "~/components/pricing/model-pricing-dialog";
import { PricingCatalogDialog } from "~/components/pricing/pricing-catalog-dialog";
import { PricingStatusPill } from "~/components/pricing/pricing-status-pill";
import { SectionHeading } from "~/components/section-heading";
import { SummaryStrip } from "~/components/summary-strip";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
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
	formatRelativeTime,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { useResolvedRange } from "~/lib/hooks";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { useModels } from "~/lib/queries";
import { type ModelSortKey, useAppStore } from "~/lib/store";
import { sessionsPath } from "~/lib/time-range";

function isRowUnpriced(row: ModelReportRow): boolean {
	return (
		row.pricing?.source === "unpriced" ||
		(row.totals.requests > 0 &&
			row.totals.unpricedRequests >= row.totals.requests)
	);
}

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

function compareModels(
	left: ModelReportRow,
	right: ModelReportRow,
	key: string,
	direction: "asc" | "desc",
): number {
	if (key === "cache" || key === "cacheShare") {
		return compareNullable(
			left.cacheReadShare,
			right.cacheReadShare,
			direction,
		);
	}
	if (key === "efficiency") {
		return compareNullable(
			left.costPerMillionTokens,
			right.costPerMillionTokens,
			direction,
		);
	}
	if (key === "recent") {
		return compareNullable(
			left.lastActivityAt,
			right.lastActivityAt,
			direction,
		);
	}
	const sign = direction === "asc" ? 1 : -1;
	switch (key) {
		case "model":
			return left.model.localeCompare(right.model) * sign;
		case "requests":
			return (left.totals.requests - right.totals.requests) * sign;
		case "tokens":
			return (totalTokens(left.totals) - totalTokens(right.totals)) * sign;
		default:
			return (left.totals.costUsd - right.totals.costUsd) * sign;
	}
}

export function ModelsPage() {
	const range = useResolvedRange();
	const models = useModels(range);
	const query = useAppStore((state) => state.modelsPage.query);
	const unpricedOnly = useAppStore((state) => state.modelsPage.unpricedOnly);
	const sort = useAppStore((state) => state.modelsPage.sort);
	const setQuery = useAppStore((state) => state.setModelsQuery);
	const setUnpricedOnly = useAppStore((state) => state.setModelsUnpricedOnly);
	const setSort = useAppStore((state) => state.setModelsSort);
	const [editingRow, setEditingRow] = useState<ModelReportRow | null>(null);
	const [catalogDialogOpen, setCatalogDialogOpen] = useState(false);
	const t = useT();
	const parsed = useMemo(() => parseSearchQuery(query), [query]);

	const allRows = models.data?.rows ?? [];
	const unpricedModelCount = useMemo(
		() => allRows.filter((row) => isRowUnpriced(row)).length,
		[allRows],
	);

	const rows = useMemo(() => {
		const filtered = allRows.filter((row) => {
			if (unpricedOnly && !isRowUnpriced(row)) {
				return false;
			}
			const localized = localizeLabel(t, row.model);
			const harnessLabels = row.harnesses.map(
				(harness) => HARNESS_LABELS[harness] ?? harness,
			);
			return matchesTextQuery(
				parsed,
				[
					row.model,
					localized,
					row.provider ?? "",
					...(row.pricing?.rawModelIds ?? []),
					...row.harnesses,
					...harnessLabels,
				],
				{
					model: [row.model, localized, ...(row.pricing?.rawModelIds ?? [])],
					harness: [...row.harnesses, ...harnessLabels],
				},
			);
		});
		return [...filtered].sort((left, right) =>
			compareModels(left, right, sort.key, sort.direction),
		);
	}, [allRows, unpricedOnly, parsed, sort, t]);

	const summary = useMemo(
		() =>
			rows.reduce(
				(acc, row) => ({
					requests: acc.requests + row.totals.requests,
					tokens: acc.tokens + totalTokens(row.totals),
					cacheRead: acc.cacheRead + row.totals.cacheReadTokens,
					cost: acc.cost + row.totals.costUsd,
				}),
				{ requests: 0, tokens: 0, cacheRead: 0, cost: 0 },
			),
		[rows],
	);
	const cacheShare =
		summary.tokens > 0 ? summary.cacheRead / summary.tokens : 0;

	const maxCost = useMemo(() => {
		const peak = Math.max(0, ...rows.map((row) => row.totals.costUsd));
		return peak > 0 ? peak : 1;
	}, [rows]);

	function onSortKeyChange(key: string): void {
		const nextKey = key as ModelSortKey;
		setSort({
			key: nextKey,
			direction: nextKey === "model" ? "asc" : "desc",
		});
	}

	function toggleSortDirection(): void {
		setSort({
			key: sort.key,
			direction: sort.direction === "desc" ? "asc" : "desc",
		});
	}

	function onHeaderSort(key: ModelSortKey): void {
		if (sort.key === key) {
			toggleSortDirection();
		} else {
			onSortKeyChange(key);
		}
	}

	const sortOptions = useMemo(
		() => [
			{ value: "cost" as ModelSortKey, label: t("metric.cost") },
			{ value: "tokens" as ModelSortKey, label: t("metric.tokens") },
			{ value: "requests" as ModelSortKey, label: t("metric.requests") },
			{ value: "cacheShare" as ModelSortKey, label: t("metric.cacheRead") },
			{
				value: "efficiency" as ModelSortKey,
				label: t("metric.costPerMillion"),
			},
			{ value: "recent" as ModelSortKey, label: t("common.last") },
			{ value: "model" as ModelSortKey, label: t("common.model") },
		],
		[t],
	);

	const isInitialLoading = models.isLoading && !models.data;

	return (
		<PageContainer className="page-enter max-w-[1160px]">
			<SectionHeading
				as="h1"
				title={t("common.models")}
				description={
					<span className="inline-flex flex-wrap items-center gap-2.5">
						<span>
							{t("count.activeModels", {
								count: rows.length,
								formatted: formatNumber(rows.length),
							})}
						</span>
						{unpricedModelCount > 0 || unpricedOnly ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<button
										type="button"
										onClick={() => setUnpricedOnly(!unpricedOnly)}
										aria-pressed={unpricedOnly}
										className={cn(
											"inline-flex select-none items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors",
											unpricedOnly
												? "bg-warning text-background"
												: "bg-warning-surface text-warning hover:opacity-90",
										)}
									>
										<span>
											{unpricedModelCount > 0
												? t("models.unpricedCount", {
														formatted: formatNumber(unpricedModelCount),
													})
												: t("models.unpricedZero")}
										</span>
										{unpricedOnly ? <X className="size-3 shrink-0" /> : null}
									</button>
								</TooltipTrigger>
								<TooltipContent>
									{unpricedOnly
										? t("models.showAllModels")
										: t("models.filterUnpriced")}
								</TooltipContent>
							</Tooltip>
						) : null}
					</span>
				}
				actions={
					<PricingStatusPill onClick={() => setCatalogDialogOpen(true)} />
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
						label: t("metric.cacheRead"),
						value: formatPercent(cacheShare),
					},
				]}
			/>

			<div className="mt-4 flex flex-wrap items-center justify-between gap-3">
				<div className="relative min-w-0 flex-1">
					<Search className="pointer-events-none absolute left-3 top-2.5 size-3.5 text-muted-foreground" />
					<Input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t("models.search")}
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
					className="xl:hidden"
				/>
			</div>

			{isInitialLoading && (
				<div className="mt-4 space-y-2">
					{Array.from({ length: 8 }, (_, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: static placeholder list
						<Skeleton key={index} className="h-14 rounded-xl" />
					))}
				</div>
			)}
			{models.isError && (
				<div className="mt-4 select-text rounded-xl bg-destructive-surface p-4 text-sm text-destructive">
					{t("error.usageLoad")} {models.error.message}
				</div>
			)}
			{!isInitialLoading && !models.isError && rows.length === 0 && (
				<EmptyState
					className="mt-4"
					title={t("empty.modelsInRange")}
					description={t("empty.widenSearch")}
					action={
						unpricedOnly || query.trim() ? (
							<Button
								variant="subtle"
								size="sm"
								onClick={() => {
									setUnpricedOnly(false);
									setQuery("");
								}}
							>
								{t("models.showAllModels")}
							</Button>
						) : undefined
					}
				/>
			)}
			{!isInitialLoading && rows.length > 0 && (
				<div className="mt-5">
					<div className="hidden select-none grid-cols-[minmax(200px,1fr)_72px_68px_80px_88px_96px_120px_72px_96px] items-center gap-3 border-b border-border-subtle pb-2 text-[11px] font-medium text-muted-foreground xl:grid">
						<ColumnSortButton
							label={t("common.model")}
							active={sort.key === "model"}
							direction={sort.direction}
							align="left"
							onClick={() => onHeaderSort("model")}
						/>
						<span className="whitespace-nowrap">{t("common.harnesses")}</span>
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
							label={t("metric.cacheRead")}
							active={sort.key === "cacheShare"}
							direction={sort.direction}
							onClick={() => onHeaderSort("cacheShare")}
						/>
						<ColumnSortButton
							label={t("metric.cost")}
							active={sort.key === "cost"}
							direction={sort.direction}
							onClick={() => onHeaderSort("cost")}
						/>
						<ColumnSortButton
							label={t("metric.costPerMillion")}
							active={sort.key === "efficiency"}
							direction={sort.direction}
							onClick={() => onHeaderSort("efficiency")}
						/>
						<ColumnSortButton
							label={t("common.last")}
							active={sort.key === "recent"}
							direction={sort.direction}
							onClick={() => onHeaderSort("recent")}
						/>
						<span className="whitespace-nowrap text-right">
							{t("common.trend")}
						</span>
					</div>
					<div className="-mx-3 mt-1 space-y-0.5">
						{rows.map((row) => {
							const isUnpriced = isRowUnpriced(row);
							const pricingSource = row.pricing?.source;
							const notableSource = isUnpriced
								? "unpriced"
								: pricingSource === "custom"
									? "custom"
									: null;
							const shareWidth =
								row.totals.costUsd > 0
									? Math.max(3, (row.totals.costUsd / maxCost) * 100)
									: 0;
							return (
								<div
									key={row.model}
									className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-3 py-2.5 text-[12.5px] transition-colors hover:bg-hover/65 xl:grid-cols-[minmax(200px,1fr)_72px_68px_80px_88px_96px_120px_72px_96px]"
								>
									<div className="flex min-w-0 items-center gap-2.5">
										<ModelBrandIcon model={row.model} className="size-4" />
										<div className="min-w-0">
											<div className="flex min-w-0 flex-wrap items-center gap-1.5">
												<Link
													to={sessionsPath(range, { model: row.model })}
													className="min-w-0 max-w-full select-text truncate font-medium text-foreground hover:underline"
												>
													{localizeLabel(t, row.model)}
												</Link>
												{notableSource ? (
													<Badge
														variant={isUnpriced ? "warning" : "info"}
														className="px-1.5 py-0 text-[9.5px]"
													>
														{t(`pricing.source.${notableSource}`)}
													</Badge>
												) : null}
											</div>
											{row.provider ? (
												<div className="mt-0.5 select-text truncate text-[10.5px] text-muted-foreground">
													{row.provider}
												</div>
											) : null}
										</div>
									</div>

									<div className="hidden xl:flex xl:items-center">
										<HarnessDotCluster harnesses={row.harnesses} />
									</div>

									<span className="hidden select-text text-right text-[12px] tabular xl:block">
										{formatNumber(row.totals.requests)}
									</span>
									<span className="hidden select-text text-right text-[12px] tabular xl:block">
										{formatTokens(totalTokens(row.totals))}
									</span>
									<span className="hidden select-text text-right text-[12px] tabular xl:block">
										{formatPercent(row.cacheReadShare)}
									</span>

									<div className="flex flex-col items-end">
										{isUnpriced ? (
											<button
												type="button"
												onClick={() => setEditingRow(row)}
												className="inline-flex select-none items-center rounded-full bg-warning-surface px-2 py-0.5 text-[11px] font-medium text-warning transition-opacity hover:opacity-85"
											>
												{t("models.setPrice")}
											</button>
										) : (
											<Tooltip>
												<TooltipTrigger asChild>
													<button
														type="button"
														onClick={() => setEditingRow(row)}
														aria-label={t("models.editPrice")}
														className="-mx-1.5 inline-flex select-none items-center rounded-md px-1.5 py-0.5 font-medium tabular transition-colors hover:bg-hover"
													>
														<span>{formatCost(row.totals.costUsd)}</span>
													</button>
												</TooltipTrigger>
												<TooltipContent>{t("models.editPrice")}</TooltipContent>
											</Tooltip>
										)}
										<div className="mt-1 h-[2.5px] w-20 overflow-hidden rounded-full bg-border/50 max-xl:hidden">
											<div
												className="h-full rounded-full bg-chart-1/65 transition-[width] duration-300"
												style={{ width: `${shareWidth}%` }}
											/>
										</div>
										<span className="select-text text-[10.5px] text-muted-foreground tabular xl:hidden">
											{formatTokens(totalTokens(row.totals))}
										</span>
									</div>

									<span className="hidden select-text text-right text-[12px] tabular xl:block">
										{row.costPerMillionTokens === null
											? "—"
											: formatCost(row.costPerMillionTokens)}
									</span>
									<span className="hidden select-text text-right text-[11px] text-muted-foreground xl:block">
										{formatRelativeTime(row.lastActivityAt)}
									</span>
									<div className="hidden justify-end xl:flex">
										<Sparkline values={row.sparkline} className="h-5 w-24" />
									</div>
								</div>
							);
						})}
					</div>
				</div>
			)}

			<ModelPricingDialog
				open={Boolean(editingRow)}
				onOpenChange={(next) => {
					if (!next) setEditingRow(null);
				}}
				row={editingRow}
			/>
			<PricingCatalogDialog
				open={catalogDialogOpen}
				onOpenChange={setCatalogDialogOpen}
				activeRows={allRows}
			/>
		</PageContainer>
	);
}
