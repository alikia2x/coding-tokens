import { getHarnessLabel, HARNESS_NAMES } from "@shared/types";
import { cn } from "cn";
import {
	ArrowUpRight,
	BarChart3,
	Clock,
	Layers,
	LayoutGrid,
	RotateCcw,
	TrendingUp,
	X,
} from "lucide-react";
import {
	type ReactElement,
	useCallback,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
} from "react";
import { Link, useNavigationType, useSearchParams } from "react-router";
import {
	Area,
	AreaChart,
	type AreaRevealShapeProps,
	Bar,
	BarChart,
	CartesianGrid,
	Line,
	LineChart,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import { EmptyState } from "~/components/empty-state";
import { FacetFilter, type FacetOption } from "~/components/facet-filter";
import { PageContainer } from "~/components/page-container";
import { SectionHeading } from "~/components/section-heading";
import { SummaryStrip } from "~/components/summary-strip";
import { TokenTotal } from "~/components/token-total";
import { Button } from "~/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import {
	TooltipContent,
	TooltipTrigger,
	Tooltip as UiTooltip,
} from "~/components/ui/tooltip";
import {
	categoricalColors,
	colorForSeries,
	otherColor,
} from "~/lib/chart-colors";
import {
	formatBucketLabelFor,
	formatBucketTooltipLabelFor,
	useDateLocale,
} from "~/lib/date-locale";
import {
	formatCost,
	formatCostAxis,
	formatNumber,
	formatPercent,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { useResolvedRange } from "~/lib/hooks";
import { type TranslationKey, useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { useExplore, useModels, useProjects, useStatus } from "~/lib/queries";
import { useSettings } from "~/lib/settings";
import { buildAdditiveStackedAreaPaths } from "~/lib/stacked-area";
import { type ExploreSlice, useAppStore } from "~/lib/store";
import { sessionsPath, UNKNOWN_PROJECT_KEY } from "~/lib/time-range";

type Metric = "tokens" | "cost" | "requests" | "sessions";
type Dimension = "harness" | "project" | "model";
type Mode = "time" | "dimension";
type Bucket = "hour" | "day" | "week" | "month";
type Chart = "bar" | "line" | "area";

function isExploreBucket(value: string | null): value is Bucket {
	return (
		value === "hour" || value === "day" || value === "week" || value === "month"
	);
}

const EXPLORE_URL_KEYS = [
	"mode",
	"metric",
	"dimension",
	"bucket",
	"breakdown",
	"chart",
	"harness",
	"project",
	"model",
] as const;

function hasUrlExploreParams(params: URLSearchParams): boolean {
	return EXPLORE_URL_KEYS.some((key) => params.has(key));
}

function metricValue(
	totals: {
		inputTokens: number;
		outputTokens: number;
		cacheReadTokens: number;
		cacheWriteTokens: number;
		costUsd: number;
		requests: number;
		sessions: number;
	},
	metric: Metric,
): number {
	if (metric === "tokens") return totalTokens(totals);
	if (metric === "cost") return totals.costUsd;
	if (metric === "requests") return totals.requests;
	return totals.sessions;
}

function formatMetric(value: number, metric: Metric): string {
	if (metric === "cost") return formatCost(value);
	if (metric === "tokens") return formatTokens(value);
	return formatNumber(value);
}

export function exploreSeriesColor(
	key: string,
	index: number,
	dimension: Dimension | null,
): string {
	if (key === "__other") return otherColor;
	if (!key || key === "all" || key === "value") {
		return categoricalColors[0] ?? "var(--chart-1)";
	}
	if (dimension === "harness") {
		return colorForSeries(key, index, "harness");
	}
	if (index < categoricalColors.length) {
		return categoricalColors[index] ?? colorForSeries(key, index, dimension);
	}
	return colorForSeries(key, index, dimension);
}

export function ExplorePage() {
	const range = useResolvedRange();
	const [searchParams, setSearchParams] = useSearchParams();
	const navigationType = useNavigationType();
	const areaClipPrefix = useId().replace(/:/g, "");
	const status = useStatus();
	const projects = useProjects(range);
	const models = useModels(range);
	const { settings, update: updateSettings } = useSettings();
	const t = useT();
	const { code } = useDateLocale();

	const storeExplore = useAppStore((state) => state.explore);
	const bucketSelection = useAppStore((state) => state.explore.bucketSelection);
	const setExploreField = useAppStore((state) => state.setExploreField);
	const setExploreBucketSelection = useAppStore(
		(state) => state.setExploreBucketSelection,
	);
	const applyExploreUrlState = useAppStore(
		(state) => state.applyExploreUrlState,
	);
	const resetExploreState = useAppStore((state) => state.resetExploreState);
	const rangeSignature =
		range.key === "custom"
			? `custom:${range.from ?? ""}:${range.until ?? ""}`
			: range.key;
	const prevRangeSignatureRef = useRef<string | null>(null);
	const ownSyncRef = useRef<string | null>(null);
	const mountedRef = useRef(false);

	const buildExploreParams = useCallback(
		(
			base: URLSearchParams,
			slice: ExploreSlice,
			activeRangeSignature: string,
		): URLSearchParams => {
			const next = new URLSearchParams();
			for (const key of ["range", "from", "to"]) {
				const value = base.get(key);
				if (value) next.set(key, value);
			}
			if (slice.mode) next.set("mode", slice.mode);
			if (slice.metric) next.set("metric", slice.metric);
			if (slice.dimension) next.set("dimension", slice.dimension);
			if (slice.bucketSelection?.signature === activeRangeSignature) {
				next.set("bucket", slice.bucketSelection.unit);
			}
			if (slice.breakdown) next.set("breakdown", slice.breakdown);
			if (slice.chart) next.set("chart", slice.chart);
			for (const item of slice.harnesses) next.append("harness", item);
			for (const item of slice.projects) next.append("project", item);
			for (const item of slice.models) next.append("model", item);
			return next;
		},
		[],
	);

	useLayoutEffect(() => {
		const rawSearch = searchParams.toString();
		const rangeChanged =
			prevRangeSignatureRef.current !== null &&
			prevRangeSignatureRef.current !== rangeSignature;
		prevRangeSignatureRef.current = rangeSignature;

		if (rangeChanged) {
			if (useAppStore.getState().explore.bucketSelection) {
				setExploreBucketSelection(null);
			}
			if (searchParams.has("bucket")) {
				setSearchParams(
					(previous) => {
						const next = new URLSearchParams(previous);
						next.delete("bucket");
						ownSyncRef.current = next.toString();
						return next;
					},
					{ replace: true },
				);
				return;
			}
		}

		if (ownSyncRef.current === rawSearch) {
			ownSyncRef.current = null;
			mountedRef.current = true;
			return;
		}
		if (
			hasUrlExploreParams(searchParams) &&
			(!mountedRef.current || navigationType !== "POP")
		) {
			mountedRef.current = true;
			const urlBucket = searchParams.get("bucket");
			applyExploreUrlState({
				mode: (searchParams.get("mode") as Mode | null) ?? null,
				metric: (searchParams.get("metric") as Metric | null) ?? null,
				dimension: (searchParams.get("dimension") as Dimension | null) ?? null,
				bucket: null,
				bucketSelection: isExploreBucket(urlBucket)
					? { signature: rangeSignature, unit: urlBucket }
					: null,
				breakdown:
					(searchParams.get("breakdown") as (Dimension | "none") | null) ??
					null,
				chart: (searchParams.get("chart") as Chart | null) ?? null,
				harnesses: searchParams.getAll("harness"),
				projects: searchParams.getAll("project"),
				models: searchParams.getAll("model"),
			});
			return;
		}
		mountedRef.current = true;
		const current = useAppStore.getState().explore;
		const mirrored = buildExploreParams(searchParams, current, rangeSignature);
		const mirroredStr = mirrored.toString();
		if (mirroredStr !== rawSearch) {
			ownSyncRef.current = mirroredStr;
			setSearchParams(mirrored, { replace: true });
		}
	}, [
		searchParams,
		navigationType,
		rangeSignature,
		applyExploreUrlState,
		setExploreBucketSelection,
		buildExploreParams,
		setSearchParams,
	]);

	const mode = (storeExplore.mode ?? settings.exploreMode) as Mode;
	const metric = (storeExplore.metric ?? settings.exploreMetric) as Metric;
	const dimension = (storeExplore.dimension ??
		settings.exploreDimension) as Dimension;
	const bucketOverride: Bucket | undefined =
		bucketSelection?.signature === rangeSignature
			? bucketSelection.unit
			: settings.exploreBucket && settings.exploreBucket !== "auto"
				? (settings.exploreBucket as Bucket)
				: undefined;
	const breakdown = (storeExplore.breakdown ?? settings.exploreBreakdown) as
		| Dimension
		| "none";
	const chart = (storeExplore.chart ??
		(mode === "dimension" ? "bar" : settings.exploreChart)) as Chart;
	const harnesses = storeExplore.harnesses;
	const projectValues = storeExplore.projects;
	const modelValues = storeExplore.models;
	const activeMetric = metric;

	const explore = useExplore({
		from: range.from,
		until: range.until,
		mode,
		metric: activeMetric,
		dimension,
		bucket: bucketOverride,
		breakdown,
		harnesses,
		projects: projectValues,
		models: modelValues,
	});
	const displayBucket = (explore.data?.bucket ??
		bucketOverride ??
		"day") as Bucket;

	const harnessOptions = useMemo<FacetOption[]>(() => {
		if (status.data?.harnesses?.length) {
			return status.data.harnesses
				.filter(
					(item) =>
						item.sessions > 0 ||
						item.records > 0 ||
						harnesses.includes(item.harness),
				)
				.map((item) => ({
					value: item.harness,
					label: getHarnessLabel(item.harness),
					count: item.sessions,
				}));
		}
		return harnesses
			.filter((value): value is (typeof HARNESS_NAMES)[number] =>
				HARNESS_NAMES.includes(value as (typeof HARNESS_NAMES)[number]),
			)
			.map((harness) => ({
				value: harness,
				label: getHarnessLabel(harness),
				count: 0,
			}));
	}, [status.data, harnesses]);
	const projectOptions = useMemo<FacetOption[]>(() => {
		const map = new Map<string, FacetOption>();
		for (const row of projects.data?.rows ?? []) {
			if (!row.cwd) continue;
			map.set(row.cwd, {
				value: row.cwd,
				label: localizeLabel(t, row.name),
				count: row.totals.sessions,
			});
		}
		for (const selectedCwd of projectValues) {
			if (!map.has(selectedCwd)) {
				map.set(selectedCwd, {
					value: selectedCwd,
					label: selectedCwd.split("/").at(-1) || selectedCwd,
					count: 0,
				});
			}
		}
		return [...map.values()];
	}, [projects.data, projectValues, t]);
	const modelOptions = useMemo<FacetOption[]>(() => {
		const map = new Map<string, FacetOption>();
		for (const row of models.data?.rows ?? []) {
			map.set(row.model, {
				value: row.model,
				label: localizeLabel(t, row.model),
				count: row.totals.requests,
			});
		}
		for (const selectedModel of modelValues) {
			if (!map.has(selectedModel)) {
				map.set(selectedModel, {
					value: selectedModel,
					label: localizeLabel(t, selectedModel),
					count: 0,
				});
			}
		}
		return [...map.values()];
	}, [models.data, modelValues, t]);

	function setValue(
		key: "mode" | "metric" | "dimension" | "breakdown" | "chart",
		value: string,
	): void {
		setExploreField(key, value as ExploreSlice[typeof key]);
		const next = new URLSearchParams(searchParams);
		next.set(key, value);
		ownSyncRef.current = next.toString();
		setSearchParams(next, { replace: true });
		const settingsKey = {
			mode: "exploreMode",
			metric: "exploreMetric",
			dimension: "exploreDimension",
			breakdown: "exploreBreakdown",
			chart: "exploreChart",
		}[key] as
			| "exploreMode"
			| "exploreMetric"
			| "exploreDimension"
			| "exploreBreakdown"
			| "exploreChart"
			| undefined;
		if (settingsKey) updateSettings({ [settingsKey]: value });
	}

	function setList(
		key: "harness" | "project" | "model",
		values: string[],
	): void {
		const sliceKey =
			key === "harness"
				? "harnesses"
				: key === "project"
					? "projects"
					: "models";
		setExploreField(sliceKey, values);
		const next = new URLSearchParams(searchParams);
		next.delete(key);
		for (const value of values) next.append(key, value);
		ownSyncRef.current = next.toString();
		setSearchParams(next, { replace: true });
	}

	function reset(): void {
		resetExploreState();
		const next = new URLSearchParams();
		for (const key of ["range", "from", "to"]) {
			const value = searchParams.get(key);
			if (value) next.set(key, value);
		}
		ownSyncRef.current = next.toString();
		setSearchParams(next, { replace: true });
	}

	const data = useMemo(() => {
		if (!explore.data) return [];
		if (mode === "dimension")
			return explore.data.rows.map((row, index) => {
				const localized = localizeLabel(t, row.label);
				return {
					key: `${row.key}::${index}`,
					label: localized,
					tooltipLabel: localized,
					value: metricValue(row.totals, activeMetric),
				};
			});
		return explore.data.xLabels.map((label, index) => {
			const start = explore.data?.starts[index];
			const hasStart = typeof start === "number" && Number.isFinite(start);
			const axisLabel = hasStart
				? formatBucketLabelFor(start, displayBucket, code)
				: label;
			const row: Record<string, string | number> = {
				key: hasStart ? String(start) : `${label}::${index}`,
				label: axisLabel,
				tooltipLabel: hasStart
					? formatBucketTooltipLabelFor(start, displayBucket, code)
					: label,
			};
			for (const series of explore.data?.series ?? [])
				row[series.key] = series.points[index]?.value ?? 0;
			return row;
		});
	}, [explore.data, mode, activeMetric, displayBucket, code, t]);

	const labelByKey = useMemo(
		() =>
			new Map(data.map((point) => [String(point.key), String(point.label)])),
		[data],
	);

	const series = useMemo(
		() =>
			mode === "dimension"
				? [
						{
							key: "value",
							label: t(metricLabel(activeMetric)),
							color: categoricalColors[0] ?? "var(--chart-1)",
						},
					]
				: (explore.data?.series ?? []).map((item, index) => ({
						key: item.key,
						label: localizeLabel(t, item.label),
						color: exploreSeriesColor(
							item.key,
							index,
							breakdown === "none" ? null : breakdown,
						),
					})),
		[mode, activeMetric, explore.data?.series, breakdown, t],
	);

	const colorByKey = useMemo(
		() => new Map(series.map((item) => [item.key, item.color])),
		[series],
	);

	const seriesOrder = useMemo(
		() => new Map(series.map((item, index) => [item.key, index])),
		[series],
	);

	const seriesKeys = useMemo(() => series.map((item) => item.key), [series]);

	const tableRows =
		mode === "dimension"
			? (explore.data?.rows ?? []).map((row, index) => ({
					key: row.key,
					label: localizeLabel(t, row.label),
					totals: row.totals,
					color:
						dimension === "harness"
							? exploreSeriesColor(row.key, index, "harness")
							: undefined,
				}))
			: (explore.data?.series ?? []).map((item, index) => ({
					key: item.key,
					label: localizeLabel(t, item.label),
					totals: item.totals,
					color: exploreSeriesColor(
						item.key,
						index,
						breakdown === "none" ? null : breakdown,
					),
				}));
	const totalMetric = explore.data
		? metricValue(explore.data.totals, activeMetric)
		: 0;

	const hasActiveFilters =
		harnesses.length > 0 || projectValues.length > 0 || modelValues.length > 0;

	return (
		<PageContainer className="page-enter">
			<SectionHeading
				as="h1"
				title={t("nav.explore")}
				description={t("explore.description")}
			/>

			<div className="mt-5 space-y-2.5">
				<div className="flex flex-wrap items-center gap-2">
					<ToggleGroup
						type="single"
						value={mode}
						onValueChange={(value) => {
							if (value === "time" || value === "dimension") {
								setValue("mode", value);
							}
						}}
						size="sm"
						className="h-8"
						aria-label={t("explore.mode")}
					>
						<ToggleGroupItem
							value="time"
							className="h-7 gap-1.5 px-2.5 text-[12px]"
						>
							<Clock className="size-3.5" />
							<span>{t("explore.overTime")}</span>
						</ToggleGroupItem>
						<ToggleGroupItem
							value="dimension"
							className="h-7 gap-1.5 px-2.5 text-[12px]"
						>
							<LayoutGrid className="size-3.5" />
							<span>{t("explore.byDimension")}</span>
						</ToggleGroupItem>
					</ToggleGroup>

					<Select
						value={activeMetric}
						onValueChange={(value) => setValue("metric", value)}
					>
						<SelectTrigger
							size="sm"
							className="h-8 gap-1.5 text-[12px]"
							aria-label={t("explore.metric")}
						>
							<span className="text-[11px] text-muted-foreground">
								{t("explore.metric")}
							</span>
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="start">
							<SelectItem value="cost">{t("metric.cost")}</SelectItem>
							<SelectItem value="tokens">{t("metric.tokens")}</SelectItem>
							<SelectItem value="requests">{t("metric.requests")}</SelectItem>
							<SelectItem value="sessions">{t("common.sessions")}</SelectItem>
						</SelectContent>
					</Select>

					{mode === "time" ? (
						<>
							<Select
								value={breakdown}
								onValueChange={(value) => setValue("breakdown", value)}
							>
								<SelectTrigger
									size="sm"
									className="h-8 gap-1.5 text-[12px]"
									aria-label={t("explore.breakdown")}
								>
									<span className="text-[11px] text-muted-foreground">
										{t("explore.breakdown")}
									</span>
									<SelectValue />
								</SelectTrigger>
								<SelectContent align="start">
									<SelectItem value="none">{t("common.none")}</SelectItem>
									<SelectItem value="harness">{t("common.harness")}</SelectItem>
									<SelectItem value="project">{t("common.project")}</SelectItem>
									<SelectItem value="model">{t("common.model")}</SelectItem>
								</SelectContent>
							</Select>
							<Select
								value={displayBucket}
								onValueChange={(value) => {
									const next = new URLSearchParams(searchParams);
									if (value === "auto") {
										setExploreBucketSelection(null);
										next.delete("bucket");
									} else if (isExploreBucket(value)) {
										setExploreBucketSelection({
											signature: rangeSignature,
											unit: value,
										});
										next.set("bucket", value);
									} else {
										return;
									}
									ownSyncRef.current = next.toString();
									setSearchParams(next, { replace: true });
								}}
							>
								<SelectTrigger
									size="sm"
									className="h-8 gap-1.5 text-[12px]"
									aria-label={t("explore.interval")}
								>
									<span className="text-[11px] text-muted-foreground">
										{t("explore.interval")}
									</span>
									<SelectValue />
								</SelectTrigger>
								<SelectContent align="start">
									<SelectItem value="auto">
										{t("explore.bucketAuto")}
									</SelectItem>
									<SelectItem value="hour">{t("interval.hour")}</SelectItem>
									<SelectItem value="day">{t("interval.day")}</SelectItem>
									<SelectItem value="week">{t("interval.week")}</SelectItem>
									<SelectItem value="month">{t("interval.month")}</SelectItem>
								</SelectContent>
							</Select>
						</>
					) : (
						<Select
							value={dimension}
							onValueChange={(value) => setValue("dimension", value)}
						>
							<SelectTrigger
								size="sm"
								className="h-8 gap-1.5 text-[12px]"
								aria-label={t("explore.dimension")}
							>
								<span className="text-[11px] text-muted-foreground">
									{t("explore.dimension")}
								</span>
								<SelectValue />
							</SelectTrigger>
							<SelectContent align="start">
								<SelectItem value="harness">{t("common.harness")}</SelectItem>
								<SelectItem value="project">{t("common.project")}</SelectItem>
								<SelectItem value="model">{t("common.model")}</SelectItem>
							</SelectContent>
						</Select>
					)}

					<div className="ml-auto flex items-center gap-1.5">
						<ToggleGroup
							type="single"
							value={chart}
							onValueChange={(value) => {
								if (value === "bar" || value === "line" || value === "area") {
									setValue("chart", value);
								}
							}}
							size="sm"
							className="h-8"
							aria-label={t("explore.chartType")}
						>
							<UiTooltip>
								<TooltipTrigger asChild>
									<ToggleGroupItem
										value="bar"
										aria-label={t("chart.bar")}
										className="h-7 w-7 px-0"
									>
										<BarChart3 className="size-3.5" />
									</ToggleGroupItem>
								</TooltipTrigger>
								<TooltipContent>{t("chart.bar")}</TooltipContent>
							</UiTooltip>
							<UiTooltip>
								<TooltipTrigger asChild>
									<ToggleGroupItem
										value="line"
										aria-label={t("chart.line")}
										className="h-7 w-7 px-0"
									>
										<TrendingUp className="size-3.5" />
									</ToggleGroupItem>
								</TooltipTrigger>
								<TooltipContent>{t("chart.line")}</TooltipContent>
							</UiTooltip>
							<UiTooltip>
								<TooltipTrigger asChild>
									<ToggleGroupItem
										value="area"
										aria-label={t("chart.area")}
										className="h-7 w-7 px-0"
									>
										<Layers className="size-3.5" />
									</ToggleGroupItem>
								</TooltipTrigger>
								<TooltipContent>{t("chart.area")}</TooltipContent>
							</UiTooltip>
						</ToggleGroup>

						<UiTooltip>
							<TooltipTrigger asChild>
								<Button
									variant="ghost"
									size="icon-sm"
									onClick={reset}
									aria-label={t("common.reset")}
								>
									<RotateCcw className="size-3.5" />
								</Button>
							</TooltipTrigger>
							<TooltipContent>{t("common.reset")}</TooltipContent>
						</UiTooltip>
					</div>
				</div>

				<div className="flex flex-wrap items-center gap-1.5">
					<span className="mr-1 text-[11px] font-medium text-muted-foreground">
						{t("common.filters")}
					</span>
					<FacetFilter
						label={t("common.harness")}
						options={harnessOptions}
						values={harnesses}
						onChange={(values) => setList("harness", values)}
					/>
					<FacetFilter
						label={t("common.project")}
						options={projectOptions}
						values={projectValues}
						onChange={(values) => setList("project", values)}
					/>
					<FacetFilter
						label={t("common.model")}
						options={modelOptions}
						values={modelValues}
						onChange={(values) => setList("model", values)}
					/>

					{hasActiveFilters ? (
						<div className="flex flex-wrap items-center gap-1.5 pl-1">
							{harnesses.map((item) => (
								<button
									key={`h-${item}`}
									type="button"
									onClick={() =>
										setList(
											"harness",
											harnesses.filter((v) => v !== item),
										)
									}
									className="inline-flex items-center gap-1 rounded-full bg-active-surface px-2.5 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-hover"
								>
									<span>{getHarnessLabel(item)}</span>
									<X className="size-3 text-muted-foreground" />
								</button>
							))}
							{projectValues.map((item) => (
								<button
									key={`p-${item}`}
									type="button"
									onClick={() =>
										setList(
											"project",
											projectValues.filter((v) => v !== item),
										)
									}
									className="inline-flex items-center gap-1 rounded-full bg-active-surface px-2.5 py-0.5 font-mono text-[10.5px] font-medium text-foreground transition-colors hover:bg-hover"
								>
									<span>{item.split("/").at(-1) || item}</span>
									<X className="size-3 text-muted-foreground" />
								</button>
							))}
							{modelValues.map((item) => (
								<button
									key={`m-${item}`}
									type="button"
									onClick={() =>
										setList(
											"model",
											modelValues.filter((v) => v !== item),
										)
									}
									className="inline-flex items-center gap-1 rounded-full bg-active-surface px-2.5 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-hover"
								>
									<span>{item}</span>
									<X className="size-3 text-muted-foreground" />
								</button>
							))}
						</div>
					) : null}
				</div>
			</div>

			<SummaryStrip
				columns={5}
				items={[
					{
						label: t("metric.cost"),
						value: formatCost(explore.data?.totals.costUsd ?? 0),
					},
					{
						label: t("metric.tokens"),
						value: explore.data ? (
							<TokenTotal totals={explore.data.totals} />
						) : (
							formatTokens(0)
						),
					},
					{
						label: t("metric.requests"),
						value: formatNumber(explore.data?.totals.requests ?? 0),
					},
					{
						label: t("common.sessions"),
						value: formatNumber(explore.data?.totals.sessions ?? 0),
					},
					{
						label: t("metric.messages"),
						value: formatNumber(explore.data?.totals.messages ?? 0),
					},
				]}
			/>

			<div className="mt-6">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<SectionHeading title={t(metricLabel(activeMetric))} />
					<UiTooltip>
						<TooltipTrigger asChild>
							<Button variant="ghost" size="icon-xs" asChild>
								<Link
									to={sessionsPath(searchParams)}
									aria-label={t("explore.openInSessions")}
								>
									<ArrowUpRight className="size-3.5" />
								</Link>
							</Button>
						</TooltipTrigger>
						<TooltipContent>{t("explore.openInSessions")}</TooltipContent>
					</UiTooltip>
				</div>

				{explore.isLoading && !explore.data ? (
					<Skeleton className="mt-4 h-[330px] rounded-xl" />
				) : explore.isError ? (
					<div className="mt-4 select-text rounded-xl bg-destructive-surface p-4 text-sm text-destructive">
						{t("error.usageLoad")} {explore.error.message}
					</div>
				) : data.length === 0 ? (
					<EmptyState
						className="mt-4 border-0 bg-transparent"
						title={t("empty.filters")}
						description={t("empty.widenFilter")}
					/>
				) : (
					<div className="mt-4 h-[340px]">
						<ResponsiveContainer width="100%" height="100%">
							{chart === "line" ? (
								<LineChart
									data={data}
									margin={{ top: 12, right: 20, left: 0, bottom: 0 }}
								>
									<CartesianGrid
										vertical={false}
										stroke="var(--chart-grid)"
										strokeDasharray="3 3"
									/>
									<XAxis
										dataKey="key"
										tickFormatter={(key: string) => labelByKey.get(key) ?? key}
										axisLine={false}
										tickLine={false}
										minTickGap={32}
									/>
									<YAxis
										axisLine={false}
										tickLine={false}
										width={54}
										tickFormatter={(value: number) =>
											activeMetric === "cost"
												? formatCostAxis(value)
												: formatMetric(value, activeMetric)
										}
									/>
									<Tooltip
										content={
											<ExploreTooltip
												metric={activeMetric}
												colorByKey={colorByKey}
												seriesOrder={seriesOrder}
												totalLabel={t("common.total")}
												stacked={false}
											/>
										}
										isAnimationActive={false}
										cursor={{
											stroke: "var(--muted-foreground)",
											strokeOpacity: 0.35,
											strokeDasharray: "3 3",
										}}
									/>
									{series.map((item) => (
										<Line
											key={item.key}
											type="monotone"
											dataKey={item.key}
											name={item.label}
											stroke={item.color ?? categoricalColors[0]}
											strokeWidth={1.85}
											dot={false}
											activeDot={{
												r: 3.5,
												stroke: "var(--card)",
												strokeWidth: 1.5,
											}}
											isAnimationActive={false}
										/>
									))}
								</LineChart>
							) : chart === "area" ? (
								<AreaChart
									data={data}
									margin={{ top: 12, right: 20, left: 0, bottom: 0 }}
								>
									<defs>
										{series.map((item, index) => {
											const color =
												item.color ?? categoricalColors[0] ?? "var(--chart-1)";
											const stacked = series.length > 1;
											const isOther = item.key === "__other";
											return (
												<linearGradient
													key={item.key}
													id={`explore-area-${areaClipPrefix}-${index}`}
													x1="0"
													y1="0"
													x2="0"
													y2="1"
												>
													{stacked ? (
														<>
															<stop
																offset="0%"
																stopColor={color}
																stopOpacity={isOther ? 0.28 : 0.68}
															/>
															<stop
																offset="100%"
																stopColor={color}
																stopOpacity={isOther ? 0.14 : 0.44}
															/>
														</>
													) : (
														<>
															<stop
																offset="0%"
																stopColor={color}
																stopOpacity={0.38}
															/>
															<stop
																offset="60%"
																stopColor={color}
																stopOpacity={0.14}
															/>
															<stop
																offset="100%"
																stopColor={color}
																stopOpacity={0.02}
															/>
														</>
													)}
												</linearGradient>
											);
										})}
									</defs>
									<CartesianGrid
										vertical={false}
										stroke="var(--chart-grid)"
										strokeDasharray="3 3"
									/>
									<XAxis
										dataKey="key"
										tickFormatter={(key: string) => labelByKey.get(key) ?? key}
										axisLine={false}
										tickLine={false}
										minTickGap={32}
									/>
									<YAxis
										axisLine={false}
										tickLine={false}
										width={54}
										tickFormatter={(value: number) =>
											activeMetric === "cost"
												? formatCostAxis(value)
												: formatMetric(value, activeMetric)
										}
									/>
									<Tooltip
										content={
											<ExploreTooltip
												metric={activeMetric}
												colorByKey={colorByKey}
												seriesOrder={seriesOrder}
												totalLabel={t("common.total")}
												stacked={series.length > 1}
											/>
										}
										isAnimationActive={false}
										cursor={{
											stroke: "var(--muted-foreground)",
											strokeOpacity: 0.35,
											strokeDasharray: "3 3",
										}}
									/>
									{series.map((item, index) => {
										const color =
											item.color ?? categoricalColors[0] ?? "var(--chart-1)";
										const stacked = series.length > 1;
										const isOther = item.key === "__other";
										return (
											<Area
												key={item.key}
												type="monotone"
												stackId="explore"
												dataKey={item.key}
												name={item.label}
												stroke={color}
												fill={`url(#explore-area-${areaClipPrefix}-${index})`}
												fillOpacity={1}
												strokeWidth={isOther ? 1.25 : stacked ? 1.6 : 1.8}
												dot={false}
												activeDot={renderActiveAreaDot(item.key, color)}
												shape={(shapeProps) => (
													<StackedAreaShape
														{...shapeProps}
														seriesKeys={seriesKeys}
														seriesIndex={index}
													/>
												)}
												isAnimationActive={false}
											/>
										);
									})}
								</AreaChart>
							) : mode === "dimension" ? (
								<BarChart
									layout="vertical"
									data={data}
									margin={{ top: 8, right: 20, left: 8, bottom: 0 }}
								>
									<CartesianGrid
										horizontal={false}
										stroke="var(--chart-grid)"
										strokeDasharray="3 3"
									/>
									<XAxis
										type="number"
										axisLine={false}
										tickLine={false}
										tickFormatter={(value: number) =>
											activeMetric === "cost"
												? formatCostAxis(value)
												: formatMetric(value, activeMetric)
										}
									/>
									<YAxis
										type="category"
										dataKey="key"
										axisLine={false}
										tickLine={false}
										width={172}
										tickFormatter={(key: string) => {
											const value = labelByKey.get(key) ?? key;
											return value.length > 26
												? `${value.slice(0, 25)}…`
												: value;
										}}
									/>
									<Tooltip
										content={
											<ExploreTooltip
												metric={activeMetric}
												colorByKey={colorByKey}
												seriesOrder={seriesOrder}
												totalLabel={t("common.total")}
												stacked={false}
											/>
										}
										isAnimationActive={false}
										cursor={{ fill: "var(--hover)", fillOpacity: 0.65 }}
									/>
									<Bar
										dataKey="value"
										name={t(metricLabel(activeMetric))}
										fill={categoricalColors[0]}
										radius={[0, 4, 4, 0]}
										maxBarSize={18}
										isAnimationActive={false}
									/>
								</BarChart>
							) : (
								<BarChart
									data={data}
									margin={{ top: 8, right: 20, left: 0, bottom: 0 }}
								>
									<CartesianGrid
										vertical={false}
										stroke="var(--chart-grid)"
										strokeDasharray="3 3"
									/>
									<XAxis
										dataKey="key"
										tickFormatter={(key: string) => labelByKey.get(key) ?? key}
										axisLine={false}
										tickLine={false}
										minTickGap={32}
									/>
									<YAxis
										axisLine={false}
										tickLine={false}
										width={54}
										tickFormatter={(value: number) =>
											activeMetric === "cost"
												? formatCostAxis(value)
												: formatMetric(value, activeMetric)
										}
									/>
									<Tooltip
										content={
											<ExploreTooltip
												metric={activeMetric}
												colorByKey={colorByKey}
												seriesOrder={seriesOrder}
												totalLabel={t("common.total")}
												stacked={series.length > 1}
											/>
										}
										isAnimationActive={false}
										cursor={{ fill: "var(--hover)", fillOpacity: 0.65 }}
									/>
									{series.map((item, index) => (
										<Bar
											key={item.key}
											stackId="series"
											dataKey={item.key}
											name={item.label}
											fill={item.color ?? categoricalColors[0]}
											radius={index === series.length - 1 ? [4, 4, 0, 0] : 0}
											maxBarSize={32}
											isAnimationActive={false}
										/>
									))}
								</BarChart>
							)}
						</ResponsiveContainer>
					</div>
				)}
				<div className="mt-3 flex select-none flex-wrap gap-x-4 gap-y-1.5">
					{series.map((item) => (
						<span
							key={item.key}
							className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
						>
							<span
								className="size-2 rounded-full"
								style={{ background: item.color ?? categoricalColors[0] }}
							/>
							{item.label}
						</span>
					))}
				</div>
			</div>

			{tableRows.length > 0 ? (
				<div className="mt-7 border-t border-border-subtle pt-5">
					<div
						className={cn(
							"hidden select-none items-center gap-3 border-b border-border-subtle pb-2 text-[11px] font-medium text-muted-foreground md:grid",
							activeMetric === "sessions"
								? "grid-cols-[minmax(180px,1.5fr)_130px_116px_84px_88px_100px]"
								: "grid-cols-[minmax(180px,1.5fr)_130px_116px_96px_104px]",
						)}
					>
						<span>
							{mode === "time"
								? t("explore.series")
								: t(dimensionLabel(dimension))}
						</span>
						<span className="text-right">{t(metricLabel(activeMetric))}</span>
						<span className="text-right">{t("metric.share")}</span>
						{activeMetric !== "requests" ? (
							<span className="text-right">{t("metric.requests")}</span>
						) : null}
						{activeMetric !== "tokens" ? (
							<span className="text-right">{t("metric.tokens")}</span>
						) : null}
						{activeMetric !== "cost" ? (
							<span className="text-right">{t("metric.cost")}</span>
						) : null}
					</div>
					<div className="-mx-3 mt-1 space-y-0.5">
						{tableRows.map((row) => {
							const value = metricValue(row.totals, activeMetric);
							const share = totalMetric > 0 ? value / totalMetric : 0;
							const shareWidth = share > 0 ? Math.max(3, share * 100) : 0;
							return (
								<Link
									key={row.key}
									to={rowLink(
										row.key,
										mode,
										breakdown,
										dimension,
										searchParams,
									)}
									className={cn(
										"grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-3 py-2.5 text-[12.5px] transition-colors hover:bg-hover/65",
										activeMetric === "sessions"
											? "md:grid-cols-[minmax(180px,1.5fr)_130px_116px_84px_88px_100px]"
											: "md:grid-cols-[minmax(180px,1.5fr)_130px_116px_96px_104px]",
									)}
								>
									<span className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground">
										{row.color ? (
											<span
												className="size-2 shrink-0 rounded-full"
												style={{ background: row.color }}
											/>
										) : null}
										<span className="select-text truncate">{row.label}</span>
									</span>

									<span className="select-text text-right text-[12.5px] font-medium tabular">
										{activeMetric === "tokens" ? (
											<TokenTotal totals={row.totals} />
										) : (
											formatMetric(value, activeMetric)
										)}
									</span>

									<div className="hidden items-center justify-end gap-2 md:flex">
										<div className="h-1 w-12 overflow-hidden rounded-full bg-muted/90">
											<div
												className="h-full rounded-full transition-[width] duration-300"
												style={{
													width: `${shareWidth}%`,
													background: row.color ?? "var(--chart-1)",
												}}
											/>
										</div>
										<span className="w-11 select-text text-right text-[11.5px] text-muted-foreground tabular">
											{formatPercent(share)}
										</span>
									</div>

									{activeMetric !== "requests" ? (
										<span className="hidden select-text text-right text-[12px] tabular md:block">
											{formatNumber(row.totals.requests)}
										</span>
									) : null}
									{activeMetric !== "tokens" ? (
										<span className="hidden select-text text-right text-[12px] tabular md:block">
											{formatTokens(totalTokens(row.totals))}
										</span>
									) : null}
									{activeMetric !== "cost" ? (
										<span className="hidden select-text text-right text-[12px] tabular md:block">
											{formatCost(row.totals.costUsd)}
										</span>
									) : null}
								</Link>
							);
						})}
					</div>
				</div>
			) : null}
		</PageContainer>
	);
}

function metricLabel(metric: Metric): TranslationKey {
	if (metric === "tokens") return "metric.tokens";
	if (metric === "cost") return "metric.cost";
	if (metric === "requests") return "metric.requests";
	return "common.sessions";
}

function dimensionLabel(dimension: Dimension): TranslationKey {
	if (dimension === "harness") return "common.harness";
	if (dimension === "project") return "common.project";
	return "common.model";
}

function renderActiveAreaDot(seriesKey: string, color: string) {
	return (dotProps: {
		cx?: number;
		cy?: number;
		index?: number;
		payload?: Record<string, unknown>;
	}): ReactElement => {
		const value = Number(dotProps.payload?.[seriesKey] ?? 0);
		if (
			dotProps.cx == null ||
			dotProps.cy == null ||
			!Number.isFinite(dotProps.cx) ||
			!Number.isFinite(dotProps.cy) ||
			value <= 0
		) {
			return <g key={`dot-empty-${seriesKey}-${dotProps.index ?? 0}`} />;
		}
		return (
			<circle
				key={`dot-${seriesKey}-${dotProps.index ?? 0}`}
				cx={dotProps.cx}
				cy={dotProps.cy}
				r={3.5}
				fill={color}
				stroke="var(--card)"
				strokeWidth={1.5}
			/>
		);
	};
}

function StackedAreaShape({
	seriesKeys,
	seriesIndex,
	...curveProps
}: AreaRevealShapeProps & {
	seriesKeys: readonly string[];
	seriesIndex: number;
}): ReactElement | null {
	const points = curveProps.points;
	if (!points || points.length < 2) return null;

	const xs: number[] = [];
	for (const pt of points) {
		const x = Number(pt?.x);
		if (!Number.isFinite(x)) return null;
		xs.push(x);
	}

	let bestDelta = 0;
	let pxPerUnit = 0;
	let yZero = 0;
	const baseArr = Array.isArray(curveProps.baseLine)
		? curveProps.baseLine
		: null;
	for (let i = 0; i < points.length; i += 1) {
		const pt = points[i] as { y?: number | null; value?: unknown };
		const val = pt?.value;
		if (!Array.isArray(val) || val.length < 2 || pt?.y == null) continue;
		const v0 = Number(val[0]);
		const v1 = Number(val[1]);
		const delta = v1 - v0;
		const botY = baseArr
			? baseArr[i]?.y
			: typeof curveProps.baseLine === "number"
				? curveProps.baseLine
				: null;
		if (
			delta > bestDelta &&
			botY != null &&
			Number.isFinite(botY) &&
			Number.isFinite(pt.y)
		) {
			const unit = (Number(botY) - Number(pt.y)) / delta;
			if (unit > 0 && Number.isFinite(unit)) {
				bestDelta = delta;
				pxPerUnit = unit;
				yZero = Number(botY) + v0 * unit;
			}
		}
	}

	if (bestDelta <= 0 || pxPerUnit <= 0) return null;

	const heightsByLayer = seriesKeys.slice(0, seriesIndex + 1).map((key) =>
		points.map((pt) => {
			const raw = (pt as { payload?: Record<string, unknown> })?.payload?.[key];
			return Math.max(0, Number(raw ?? 0)) * pxPerUnit;
		}),
	);

	const paths = buildAdditiveStackedAreaPaths(xs, heightsByLayer, yZero)[
		seriesIndex
	];
	if (!paths?.fillPath) return null;

	return (
		<g>
			<path
				d={paths.fillPath}
				fill={curveProps.fill}
				fillOpacity={curveProps.fillOpacity}
				stroke="none"
			/>
			{paths.strokePath && curveProps.stroke && curveProps.stroke !== "none" ? (
				<path
					d={paths.strokePath}
					fill="none"
					stroke={curveProps.stroke}
					strokeWidth={curveProps.strokeWidth}
					strokeLinecap="round"
					strokeLinejoin="round"
				/>
			) : null}
		</g>
	);
}

export function ExploreTooltip({
	active,
	payload,
	label,
	metric,
	colorByKey,
	seriesOrder,
	totalLabel,
	stacked,
}: {
	active?: boolean;
	payload?: Array<{
		dataKey?: string | number;
		name?: string;
		value?: number;
		color?: string;
		payload?: { tooltipLabel?: string };
	}>;
	label?: string;
	metric: Metric;
	colorByKey: Map<string, string>;
	seriesOrder: Map<string, number>;
	totalLabel: string;
	stacked: boolean;
}) {
	if (!active || !payload?.length) return null;
	const nonZero = payload.filter((item) => Number(item.value ?? 0) > 0);
	const visible = nonZero.length > 0 ? nonZero : payload;
	const ordered = stacked
		? [...visible].sort(
				(left, right) =>
					(seriesOrder.get(String(right.dataKey ?? "")) ?? -1) -
					(seriesOrder.get(String(left.dataKey ?? "")) ?? -1),
			)
		: [...visible].sort(
				(left, right) => Number(right.value ?? 0) - Number(left.value ?? 0),
			);
	const heading = ordered[0]?.payload?.tooltipLabel ?? label;
	const bucketTotal = visible.reduce(
		(sum, item) => sum + Number(item.value ?? 0),
		0,
	);
	return (
		<div className="min-w-44 rounded-xl border border-border/70 bg-popover/95 px-3 py-2.5 text-popover-foreground shadow-lg backdrop-blur-md">
			<div className="text-[11.5px] font-semibold">{heading}</div>
			<div className="mt-2 space-y-1">
				{ordered.map((item) => {
					const key = String(item.dataKey ?? item.name ?? "");
					const swatch =
						colorByKey.get(key) ??
						(item.color &&
						item.color !== "none" &&
						!item.color.startsWith("url(")
							? item.color
							: (categoricalColors[0] ?? "var(--chart-1)"));
					return (
						<div
							key={key}
							className="flex items-center justify-between gap-4 text-[11px]"
						>
							<span className="flex items-center gap-1.5 text-muted-foreground">
								<span
									data-tooltip-swatch={key}
									className="size-2 shrink-0 rounded-full"
									style={{ background: swatch }}
								/>
								{item.name}
							</span>
							<span className="font-medium text-foreground tabular">
								{formatMetric(item.value ?? 0, metric)}
							</span>
						</div>
					);
				})}
				{stacked && ordered.length > 1 ? (
					<div className="mt-2 flex items-center justify-between gap-4 rounded-lg bg-surface/80 px-2 py-1 text-[11px]">
						<span className="text-muted-foreground">{totalLabel}</span>
						<span className="font-semibold text-foreground tabular">
							{formatMetric(bucketTotal, metric)}
						</span>
					</div>
				) : null}
			</div>
		</div>
	);
}

function rowLink(
	key: string,
	mode: Mode,
	breakdown: Dimension | "none",
	dimension: Dimension,
	searchParams: URLSearchParams,
): string {
	const dimensionKey = mode === "time" ? breakdown : dimension;
	if (key === "__other" || key === "all") return sessionsPath(searchParams);
	if (dimensionKey === "harness")
		return sessionsPath(searchParams, { harness: key });
	if (dimensionKey === "project")
		return sessionsPath(searchParams, { project: key || UNKNOWN_PROJECT_KEY });
	if (dimensionKey === "model")
		return sessionsPath(searchParams, { model: key });
	return sessionsPath(searchParams);
}
