import type { UsageBucket } from "@shared/types";
import { Check, ChevronDown } from "lucide-react";
import { useId, useMemo } from "react";
import {
	Bar,
	BarChart,
	BarStack,
	CartesianGrid,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { tokenColors } from "~/lib/chart-colors";
import {
	type DateLocaleCode,
	formatBucketLabelFor,
	formatBucketTooltipLabelFor,
	useDateLocale,
} from "~/lib/date-locale";
import {
	formatCompact,
	formatCost,
	formatCostAxis,
	formatNumber,
	totalTokens,
} from "~/lib/format";
import { useT } from "~/lib/i18n";

export type UsageMetric = "tokens" | "cost";

const CHART_MARGIN = { top: 8, right: 12, left: 0, bottom: 2 };
const BAR_TOP_RADIUS: [number, number, number, number] = [4, 4, 0, 0];
const TOOLTIP_CURSOR = {
	fill: "var(--active-surface)",
	fillOpacity: 0.45,
	radius: 4,
};

const tokenSeries = [
	{ key: "inputTokens", label: "metric.input", color: tokenColors.input },
	{ key: "outputTokens", label: "metric.output", color: tokenColors.output },
	{
		key: "cacheReadTokens",
		label: "metric.cacheRead",
		color: tokenColors.cacheRead,
	},
	{
		key: "cacheWriteTokens",
		label: "metric.cacheWrite",
		color: tokenColors.cacheWrite,
	},
] as const;

interface Point {
	key: string;
	label: string;
	tooltipLabel: string;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	reasoningTokens: number;
	costUsd: number;
	requests: number;
}

function pointOf(
	bucket: UsageBucket,
	unit: "hour" | "day" | "week" | "month",
	code: DateLocaleCode,
): Point {
	return {
		key: bucket.key,
		label: formatBucketLabelFor(bucket.start, unit, code),
		tooltipLabel: formatBucketTooltipLabelFor(bucket.start, unit, code),
		inputTokens: bucket.totals.inputTokens,
		outputTokens: bucket.totals.outputTokens,
		cacheReadTokens: bucket.totals.cacheReadTokens,
		cacheWriteTokens: bucket.totals.cacheWriteTokens,
		reasoningTokens: bucket.totals.reasoningTokens,
		costUsd: bucket.totals.costUsd,
		requests: bucket.totals.requests,
	};
}

function TokenTooltip({
	active,
	payload,
}: {
	active?: boolean;
	payload?: Array<{ payload?: Point }>;
}) {
	const t = useT();
	const data = payload?.[0]?.payload;
	if (!active || !data) return null;
	const total = totalTokens(data);
	return (
		<div className="min-w-48 rounded-xl border border-border/70 bg-popover/95 px-3 py-2.5 text-popover-foreground shadow-lg backdrop-blur-md">
			<div className="flex items-baseline justify-between gap-6">
				<span className="text-[11.5px] font-semibold">{data.tooltipLabel}</span>
				<span className="text-[12px] font-semibold tabular">
					{formatNumber(total)}
				</span>
			</div>
			<div className="mt-2 space-y-1">
				{tokenSeries.map((series) => (
					<div
						key={series.key}
						className="flex items-center justify-between gap-4 text-[11px]"
					>
						<span className="flex items-center gap-1.5 text-muted-foreground">
							<span
								className="size-2 rounded-full"
								style={{ background: series.color }}
							/>
							{t(series.label)}
						</span>
						<span className="tabular">{formatNumber(data[series.key])}</span>
					</div>
				))}
			</div>
			<div className="mt-2 flex items-center justify-between gap-4 rounded-lg bg-surface/80 px-2 py-1 text-[11px]">
				<span className="text-muted-foreground">{t("metric.requests")}</span>
				<span className="font-medium tabular">
					{formatNumber(data.requests)}
				</span>
			</div>
		</div>
	);
}

function CostTooltip({
	active,
	payload,
}: {
	active?: boolean;
	payload?: Array<{ payload?: Point }>;
}) {
	const t = useT();
	const data = payload?.[0]?.payload;
	if (!active || !data) return null;
	return (
		<div className="min-w-44 rounded-xl border border-border/70 bg-popover/95 px-3 py-2.5 text-popover-foreground shadow-lg backdrop-blur-md">
			<div className="flex items-baseline justify-between gap-6">
				<span className="text-[11.5px] font-semibold">{data.tooltipLabel}</span>
				<span className="text-[12px] font-semibold tabular">
					{formatCost(data.costUsd)}
				</span>
			</div>
			<div className="mt-2 flex items-center justify-between gap-4 rounded-lg bg-surface/80 px-2 py-1 text-[11px]">
				<span className="text-muted-foreground">{t("metric.requests")}</span>
				<span className="font-medium tabular">
					{formatNumber(data.requests)}
				</span>
			</div>
		</div>
	);
}

export type UsageBucketUnit = "hour" | "day" | "week" | "month";

const BUCKET_UNITS: UsageBucketUnit[] = ["hour", "day", "week", "month"];

export function UsageChart({
	buckets,
	metric,
	onMetricChange,
	unit,
	onUnitChange,
}: {
	buckets: UsageBucket[];
	metric: UsageMetric;
	onMetricChange: (metric: UsageMetric) => void;
	unit: UsageBucketUnit;
	onUnitChange?: (unit: UsageBucketUnit) => void;
}) {
	const t = useT();
	const { code } = useDateLocale();
	const gradientPrefix = useId().replace(/:/g, "");
	const data = useMemo(
		() => buckets.map((bucket) => pointOf(bucket, unit, code)),
		[buckets, unit, code],
	);
	const labelByKey = useMemo(
		() => new Map(data.map((point) => [point.key, point.label])),
		[data],
	);
	const empty = data.every(
		(point) =>
			point.inputTokens === 0 &&
			point.outputTokens === 0 &&
			point.cacheReadTokens === 0 &&
			point.costUsd === 0,
	);

	return (
		<div className="flex h-full flex-col">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex flex-wrap items-center gap-2">
					<h2 className="text-[14px] font-semibold tracking-[-0.015em]">
						{t("overview.usageOverTime")}
					</h2>
					{onUnitChange ? (
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<button
									type="button"
									className="inline-flex items-center gap-1 rounded-full bg-surface px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
								>
									<span>{t(`chart.by.${unit}`)}</span>
									<ChevronDown className="size-3 opacity-70" />
								</button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="start" className="min-w-28">
								{BUCKET_UNITS.map((option) => (
									<DropdownMenuItem
										key={option}
										onSelect={() => onUnitChange(option)}
										className="flex items-center justify-between gap-2 text-[12px]"
									>
										<span>{t(`chart.by.${option}`)}</span>
										{option === unit ? (
											<Check className="size-3.5 text-foreground" />
										) : null}
									</DropdownMenuItem>
								))}
							</DropdownMenuContent>
						</DropdownMenu>
					) : (
						<span className="text-[11.5px] text-muted-foreground">
							{t(`chart.by.${unit}`)}
						</span>
					)}
				</div>
				<ToggleGroup
					type="single"
					value={metric}
					onValueChange={(value) => {
						if (value === "tokens" || value === "cost") onMetricChange(value);
					}}
					size="sm"
					className="h-7.5"
					aria-label={t("chart.metric")}
				>
					<ToggleGroupItem
						value="tokens"
						className="h-6.5 px-2.5 text-[11.5px] font-medium text-muted-foreground hover:text-foreground"
					>
						{t("metric.tokens")}
					</ToggleGroupItem>
					<ToggleGroupItem
						value="cost"
						className="h-6.5 px-2.5 text-[11.5px] font-medium text-muted-foreground hover:text-foreground"
					>
						{t("metric.cost")}
					</ToggleGroupItem>
				</ToggleGroup>
			</div>

			{empty ? (
				<div className="flex min-h-[260px] flex-1 items-center justify-center text-[12px] text-muted-foreground">
					{t("empty.usage")}
				</div>
			) : (
				<div className="mt-4 min-h-[270px] flex-1">
					<ResponsiveContainer width="100%" height="100%">
						<BarChart data={data} margin={CHART_MARGIN}>
							<defs>
								{tokenSeries.map((series) => (
									<linearGradient
										key={series.key}
										id={`${gradientPrefix}-${series.key}`}
										x1="0"
										y1="0"
										x2="0"
										y2="1"
									>
										<stop
											offset="0%"
											stopColor={series.color}
											stopOpacity={0.96}
										/>
										<stop
											offset="100%"
											stopColor={series.color}
											stopOpacity={0.72}
										/>
									</linearGradient>
								))}
								<linearGradient
									id={`${gradientPrefix}-costUsd`}
									x1="0"
									y1="0"
									x2="0"
									y2="1"
								>
									<stop
										offset="0%"
										stopColor="var(--chart-1)"
										stopOpacity={0.96}
									/>
									<stop
										offset="100%"
										stopColor="var(--chart-1)"
										stopOpacity={0.68}
									/>
								</linearGradient>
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
								minTickGap={40}
								interval="preserveStartEnd"
								tickMargin={10}
								tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
							/>
							<YAxis
								axisLine={false}
								tickLine={false}
								width={metric === "cost" ? 56 : 48}
								tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
								tickFormatter={(value: number) =>
									metric === "cost"
										? formatCostAxis(value)
										: formatCompact(value)
								}
							/>
							<Tooltip
								cursor={TOOLTIP_CURSOR}
								content={
									metric === "tokens" ? <TokenTooltip /> : <CostTooltip />
								}
								isAnimationActive={false}
							/>
							{metric === "tokens" ? (
								<BarStack
									stackId={`tokens-${gradientPrefix}`}
									radius={BAR_TOP_RADIUS}
								>
									{tokenSeries.map((series) => (
										<Bar
											key={series.key}
											dataKey={series.key}
											fill={`url(#${gradientPrefix}-${series.key})`}
											isAnimationActive={false}
											maxBarSize={28}
										/>
									))}
								</BarStack>
							) : (
								<Bar
									dataKey="costUsd"
									fill={`url(#${gradientPrefix}-costUsd)`}
									radius={BAR_TOP_RADIUS}
									isAnimationActive={false}
									maxBarSize={28}
								/>
							)}
						</BarChart>
					</ResponsiveContainer>
				</div>
			)}

			{metric === "tokens" ? (
				<div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
					{tokenSeries.map((series) => (
						<span
							key={series.key}
							className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
						>
							<span
								className="size-2 rounded-full"
								style={{ background: series.color }}
							/>
							{t(series.label)}
						</span>
					))}
				</div>
			) : null}
		</div>
	);
}
