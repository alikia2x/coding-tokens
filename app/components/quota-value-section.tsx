import type {
	QuotaMetricDistribution,
	QuotaProviderId,
	QuotaProviderValueReport,
	QuotaWindowCadence,
	QuotaWindowCapacityEstimate,
} from "@shared/types";
import { cn } from "cn";
import { useEffect, useMemo, useState } from "react";
import {
	CartesianGrid,
	Line,
	LineChart,
	Tooltip as RechartsTooltip,
	ResponsiveContainer,
	XAxis,
	YAxis,
} from "recharts";
import { SectionHeading } from "~/components/section-heading";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { Skeleton } from "~/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import {
	type DateLocaleCode,
	formatBucketLabelFor,
	useDateLocale,
} from "~/lib/date-locale";
import {
	formatCompact,
	formatCostAxis,
	formatNumber,
	formatTokens,
} from "~/lib/format";
import { useT } from "~/lib/i18n";
import { useQuotaValue, useUpdateQuotaConfig } from "~/lib/queries";
import { QuotaBrandMark } from "./quota-brand-mark";
import {
	buildValueTrendChartData,
	formatQuotaPlanName,
	formatValueHistoryTooltipDate,
	localizeQuotaWindowLabel,
	type ValueTrendChartMetric,
	type ValueTrendChartRow,
	type ValueTrendSeriesMeta,
} from "./quota-format";

function formatUsd(value: number, compactWhole = false): string {
	if (!Number.isFinite(value)) return "—";
	const abs = Math.abs(value);
	const sign = value < 0 ? "-" : "";
	if (abs > 0 && abs < 0.01) {
		const formatted = new Intl.NumberFormat("en-US", {
			minimumFractionDigits: 2,
			maximumFractionDigits: 4,
		}).format(abs);
		return `${sign}$${formatted}`;
	}
	const whole = compactWhole && Math.abs(abs - Math.round(abs)) < 0.005;
	const formatted = new Intl.NumberFormat("en-US", {
		minimumFractionDigits: whole ? 0 : 2,
		maximumFractionDigits: whole ? 0 : 2,
	}).format(whole ? Math.round(abs) : abs);
	return `${sign}$${formatted}`;
}

function formatMultiplier(value: number | null): string {
	if (value === null || !Number.isFinite(value)) return "—";
	if (value >= 100) return `${Math.round(value)}×`;
	return `${value.toFixed(1)}×`;
}

function formatUtilization(ratio: number | null): string {
	if (ratio === null || !Number.isFinite(ratio)) return "—";
	return `${Math.round(ratio * 100)}%`;
}

function DistributionCell({
	primary,
	dist,
	formatValue,
}: {
	primary: string;
	dist: QuotaMetricDistribution;
	formatValue: (value: number) => string;
}) {
	const t = useT();
	const showRange = dist.sampleCount >= 2;
	const rangeText = showRange
		? `${formatValue(dist.p25)} - ${formatValue(dist.p75)}`
		: null;

	const content = (
		<div className="space-y-0.5 text-right tabular">
			<div className="text-[12.5px] font-medium text-foreground">{primary}</div>
			{rangeText ? (
				<div className="text-[10.5px] text-muted-foreground">{rangeText}</div>
			) : null}
		</div>
	);

	if (!showRange) return content;

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<div className="cursor-help">{content}</div>
			</TooltipTrigger>
			<TooltipContent className="space-y-1 text-[11px] tabular">
				<div className="flex items-center justify-between gap-4">
					<span className="text-muted-foreground">
						{t("quotas.value.dist.mean")}
					</span>
					<span className="font-medium">{formatValue(dist.mean)}</span>
				</div>
				<div className="flex items-center justify-between gap-4">
					<span className="text-muted-foreground">
						{t("quotas.value.dist.median")}
					</span>
					<span className="font-medium">{formatValue(dist.median)}</span>
				</div>
				<div className="flex items-center justify-between gap-4">
					<span className="text-muted-foreground">
						{t("quotas.value.dist.iqr")}
					</span>
					<span className="font-medium">
						{formatValue(dist.p25)} - {formatValue(dist.p75)}
					</span>
				</div>
				<div className="flex items-center justify-between gap-4">
					<span className="text-muted-foreground">
						{t("quotas.value.dist.minMax")}
					</span>
					<span className="font-medium">
						{formatValue(dist.min)} - {formatValue(dist.max)}
					</span>
				</div>
			</TooltipContent>
		</Tooltip>
	);
}

function PriceEditor({
	report,
	onSaved,
}: {
	report: QuotaProviderValueReport;
	onSaved?: () => void;
}) {
	const t = useT();
	const updateConfig = useUpdateQuotaConfig();
	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState("");
	const [errorMessage, setErrorMessage] = useState<string | null>(null);

	function handleOpenChange(nextOpen: boolean) {
		if (nextOpen) {
			setDraft(
				report.monthlyPriceUsd !== null ? String(report.monthlyPriceUsd) : "",
			);
			setErrorMessage(null);
		}
		setOpen(nextOpen);
	}

	async function save() {
		const trimmed = draft.trim();
		const parsed = trimmed === "" ? null : Number(trimmed);
		if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) {
			return;
		}
		setErrorMessage(null);
		try {
			await updateConfig.mutateAsync({
				providerId: report.providerId,
				monthlyPriceUsd: parsed,
			});
			setOpen(false);
			onSaved?.();
		} catch (error) {
			setErrorMessage(error instanceof Error ? error.message : String(error));
		}
	}

	async function resetToDefault() {
		setErrorMessage(null);
		try {
			await updateConfig.mutateAsync({
				providerId: report.providerId,
				monthlyPriceUsd: null,
			});
			setOpen(false);
			onSaved?.();
		} catch (error) {
			setErrorMessage(error instanceof Error ? error.message : String(error));
		}
	}

	return (
		<Popover open={open} onOpenChange={handleOpenChange}>
			<PopoverTrigger asChild>
				<button
					type="button"
					onClick={(e) => e.stopPropagation()}
					className="rounded-md px-1.5 py-0.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground tabular"
				>
					{report.monthlyPriceUsd !== null ? (
						t("quotas.value.perMonth", {
							price: formatUsd(report.monthlyPriceUsd, true),
						})
					) : (
						<span className="text-primary">{t("quotas.value.setPrice")}</span>
					)}
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				className="w-56 p-3"
				onClick={(e) => e.stopPropagation()}
			>
				<div className="flex items-center justify-between gap-2 pb-2">
					<span className="text-[12px] font-medium text-foreground">
						{t("quotas.value.setPrice")}
					</span>
					{report.priceSource === "user" ? (
						<button
							type="button"
							disabled={updateConfig.isPending}
							onClick={() => void resetToDefault()}
							className="text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-45"
						>
							{t("quotas.value.resetPrice")}
						</button>
					) : null}
				</div>
				<form
					onSubmit={(e) => {
						e.preventDefault();
						e.stopPropagation();
						void save();
					}}
				>
					<div className="relative">
						<span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
							$
						</span>
						<Input
							type="text"
							inputMode="decimal"
							value={draft}
							onChange={(e) => setDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Escape") setOpen(false);
							}}
							placeholder={
								report.inferredMonthlyPriceUsd !== null
									? String(report.inferredMonthlyPriceUsd)
									: "20"
							}
							className="h-8 pl-6 pr-3 text-[13px] tabular"
							autoFocus
						/>
					</div>
					{errorMessage ? (
						<p className="mt-1.5 text-[11px] text-destructive">
							{errorMessage}
						</p>
					) : null}
					<div className="flex items-center justify-end gap-1.5 pt-2.5">
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={() => setOpen(false)}
						>
							{t("common.cancel")}
						</Button>
						<Button type="submit" size="xs" disabled={updateConfig.isPending}>
							{t("quotas.value.savePrice")}
						</Button>
					</div>
				</form>
			</PopoverContent>
		</Popover>
	);
}

function cadenceLabelKey(cadence: QuotaWindowCadence) {
	switch (cadence) {
		case "five_hour":
			return "quotas.value.cadence.fiveHour" as const;
		case "daily":
			return "quotas.value.cadence.daily" as const;
		case "weekly":
			return "quotas.value.cadence.weekly" as const;
		case "monthly":
			return "quotas.value.cadence.monthly" as const;
		default:
			return "quotas.value.cadence.other" as const;
	}
}

function ValueHistoryTooltip({
	active,
	payload,
	metric,
	cadence,
	seriesMeta,
	localeCode,
}: {
	active?: boolean;
	payload?: Array<{ payload?: ValueTrendChartRow }>;
	metric: ValueTrendChartMetric;
	cadence: QuotaWindowCadence | null;
	seriesMeta: ValueTrendSeriesMeta[];
	localeCode: DateLocaleCode;
}) {
	if (!active || !payload || payload.length === 0) return null;
	const row = payload[0]?.payload;
	if (!row) return null;
	const visible = seriesMeta.filter(
		(meta) =>
			typeof row[meta.key] === "number" && Number.isFinite(row[meta.key]),
	);
	if (visible.length === 0) return null;

	return (
		<div className="min-w-44 max-w-72 rounded-xl border border-border/70 bg-popover/95 px-3 py-2 text-popover-foreground shadow-lg backdrop-blur-md">
			<div className="text-[11px] font-semibold text-foreground tabular">
				{formatValueHistoryTooltipDate(row.timestamp, cadence, localeCode)}
			</div>
			<div className="mt-1.5 space-y-1.5">
				{visible.map((meta) => {
					const val = row[meta.key] as number;
					const dominantModel = row.dominantModels?.[meta.key];
					return (
						<div key={meta.key} className="space-y-0.5 text-[11px]">
							<div className="flex items-center justify-between gap-4">
								<span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
									<span
										className="size-2 shrink-0 rounded-full"
										style={{ background: meta.color }}
									/>
									<span className="truncate">{meta.label}</span>
								</span>
								<span className="shrink-0 font-medium text-foreground tabular">
									{metric === "multiplier"
										? formatMultiplier(val)
										: formatUsd(val)}
								</span>
							</div>
							{dominantModel ? (
								<div className="truncate pl-3.5 text-[10px] text-muted-foreground/85">
									{dominantModel}
								</div>
							) : null}
						</div>
					);
				})}
			</div>
		</div>
	);
}

function ProviderValueTrendChart({
	report,
	metric,
	onMetricChange,
}: {
	report: QuotaProviderValueReport;
	metric: ValueTrendChartMetric;
	onMetricChange: (metric: ValueTrendChartMetric) => void;
}) {
	const t = useT();
	const dateLocale = useDateLocale();
	const localeCode = dateLocale.code;
	const [selectedCadence, setSelectedCadence] =
		useState<QuotaWindowCadence | null>(null);

	const {
		effectiveMetric,
		hasMultiplierPoints,
		availableCadences,
		effectiveCadence,
		rows,
		seriesMeta,
		tickUnit,
	} = useMemo(
		() =>
			buildValueTrendChartData({
				report,
				metric,
				selectedCadence,
				t,
			}),
		[report, metric, selectedCadence, t],
	);

	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h4 className="text-[12.5px] font-medium text-foreground">
					{t("quotas.value.historyTitle")}
				</h4>
				<div className="flex flex-wrap items-center gap-2">
					{availableCadences.length > 1 && effectiveCadence ? (
						<ToggleGroup
							type="single"
							value={effectiveCadence}
							onValueChange={(value) => {
								if (value) {
									setSelectedCadence(value as QuotaWindowCadence);
								}
							}}
							size="sm"
						>
							{availableCadences.map((cadence) => (
								<ToggleGroupItem
									key={cadence}
									value={cadence}
									className="text-[11px]"
								>
									{t(cadenceLabelKey(cadence))}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
					) : null}
					<ToggleGroup
						type="single"
						value={effectiveMetric}
						onValueChange={(value) => {
							if (value === "capacity" || value === "multiplier") {
								onMetricChange(value);
							}
						}}
						size="sm"
					>
						<ToggleGroupItem value="capacity" className="text-[11px]">
							{t("quotas.value.metricCapacity")}
						</ToggleGroupItem>
						<ToggleGroupItem
							value="multiplier"
							disabled={!hasMultiplierPoints}
							className="text-[11px]"
						>
							{t("quotas.value.metricMultiplier")}
						</ToggleGroupItem>
					</ToggleGroup>
				</div>
			</div>

			{rows.length < 2 ? (
				<div className="rounded-xl border border-dashed border-border-subtle/80 bg-surface/25 px-4 py-6 text-center text-[12px] text-muted-foreground">
					{t("quotas.value.historyPending")}
				</div>
			) : (
				<div className="space-y-2">
					<div className="h-52 w-full">
						<ResponsiveContainer width="100%" height="100%">
							<LineChart
								data={rows}
								margin={{ top: 8, right: 12, left: 0, bottom: 4 }}
							>
								<CartesianGrid
									stroke="var(--border-subtle)"
									strokeDasharray="3 3"
									vertical={false}
								/>
								<XAxis
									dataKey="timestamp"
									type="number"
									domain={["dataMin", "dataMax"]}
									tickCount={Math.min(5, Math.max(2, rows.length))}
									tickFormatter={(ts: number) =>
										formatBucketLabelFor(ts, tickUnit, localeCode)
									}
									tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
									axisLine={false}
									tickLine={false}
									minTickGap={40}
								/>
								<YAxis
									tickFormatter={(v: number) =>
										effectiveMetric === "multiplier"
											? `${Number.isInteger(v) ? v : Number(v.toFixed(1))}×`
											: formatCostAxis(v)
									}
									tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
									axisLine={false}
									tickLine={false}
									width={52}
								/>
								<RechartsTooltip
									content={
										<ValueHistoryTooltip
											metric={effectiveMetric}
											cadence={effectiveCadence}
											seriesMeta={seriesMeta}
											localeCode={localeCode}
										/>
									}
								/>
								{seriesMeta.map((series) => (
									<Line
										key={series.key}
										type="monotone"
										dataKey={series.key}
										name={series.label}
										stroke={series.color}
										strokeWidth={2}
										dot={{ r: 3, strokeWidth: 1.5 }}
										activeDot={{ r: 4.5 }}
										connectNulls
										isAnimationActive={false}
									/>
								))}
							</LineChart>
						</ResponsiveContainer>
					</div>

					<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
						{seriesMeta.map((series) => (
							<span
								key={series.key}
								className="inline-flex items-center gap-1.5"
							>
								<span
									className="size-2 rounded-full"
									style={{ background: series.color }}
								/>
								<span>{series.label}</span>
							</span>
						))}
					</div>
				</div>
			)}
		</div>
	);
}

function WindowCapacityTable({
	windows,
}: {
	windows: readonly QuotaWindowCapacityEstimate[];
}) {
	const t = useT();
	if (windows.length === 0) {
		return (
			<div className="rounded-xl border border-dashed border-border-subtle/80 bg-surface/25 px-4 py-5 text-center text-[12px] text-muted-foreground">
				{t("quotas.value.noObservations")}
			</div>
		);
	}

	return (
		<div className="overflow-x-auto">
			<table className="w-full border-collapse text-left">
				<thead>
					<tr className="border-b border-border-subtle/60 text-[11px] font-medium text-muted-foreground">
						<th className="px-3.5 py-2.5">{t("quotas.value.col.window")}</th>
						<th className="px-3.5 py-2.5 text-right">
							{t("quotas.value.col.apiUsd")}
						</th>
						<th className="px-3.5 py-2.5 text-right">
							{t("quotas.value.col.tokens")}
						</th>
						<th className="px-3.5 py-2.5 text-right">
							{t("quotas.value.col.requests")}
						</th>
						<th className="px-3.5 py-2.5 text-right">
							{t("quotas.value.col.sessions")}
						</th>
					</tr>
				</thead>
				<tbody className="divide-y divide-border-subtle/50">
					{windows.map((win) => (
						<tr
							key={win.windowId}
							className="transition-colors hover:bg-hover/35"
						>
							<td className="px-3.5 py-2.5">
								<div className="text-[12.5px] font-medium text-foreground">
									{localizeQuotaWindowLabel(t, {
										id: win.windowId,
										label: win.windowLabel,
										windowMinutes: win.windowMinutes,
									})}
								</div>
								<div className="mt-0.5 text-[10.5px] text-muted-foreground tabular">
									{t("quotas.value.sampleCount", { count: win.sampleCount })}
								</div>
							</td>
							<td className="px-3.5 py-2.5">
								<DistributionCell
									primary={formatUsd(win.estimatedCapacityUsd)}
									dist={win.usdDistribution}
									formatValue={formatUsd}
								/>
							</td>
							<td className="px-3.5 py-2.5">
								<DistributionCell
									primary={formatTokens(win.tokensDistribution.median)}
									dist={win.tokensDistribution}
									formatValue={formatTokens}
								/>
							</td>
							<td className="px-3.5 py-2.5">
								<DistributionCell
									primary={formatCompact(
										Math.round(win.requestsDistribution.median),
									)}
									dist={win.requestsDistribution}
									formatValue={(v) => formatCompact(Math.round(v))}
								/>
							</td>
							<td className="px-3.5 py-2.5">
								<DistributionCell
									primary={formatNumber(
										Math.round(win.sessionsDistribution.median),
									)}
									dist={win.sessionsDistribution}
									formatValue={(v) => formatNumber(Math.round(v))}
								/>
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export function QuotaValueSection() {
	const t = useT();
	const [periodDays, setPeriodDays] = useState<number>(30);
	const [selectedKey, setSelectedKey] = useState<string | null>(null);
	const [chartMetric, setChartMetric] =
		useState<ValueTrendChartMetric>("capacity");

	const query = useQuotaValue({ periodDays, historyDays: 90 });
	const providers = query.data?.providers ?? [];

	const activeReport = useMemo(() => {
		if (providers.length === 0) return null;
		if (selectedKey) {
			const found = providers.find(
				(item) => `${item.providerId}:${item.accountKey}` === selectedKey,
			);
			if (found) return found;
		}
		return providers[0] ?? null;
	}, [providers, selectedKey]);

	useEffect(() => {
		if (!activeReport) return;
		const key = `${activeReport.providerId}:${activeReport.accountKey}`;
		if (selectedKey !== key) {
			setSelectedKey(key);
		}
	}, [activeReport, selectedKey]);

	if (query.isLoading && !query.data) {
		return (
			<section className="mt-8 space-y-3 border-t border-border-subtle pt-6">
				<Skeleton className="h-6 w-52 rounded-lg" />
				<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
					<Skeleton className="h-36 rounded-xl" />
					<Skeleton className="h-36 rounded-xl" />
				</div>
			</section>
		);
	}

	if (providers.length === 0) {
		return null;
	}

	return (
		<section className="mt-8 space-y-5 border-t border-border-subtle pt-6">
			<SectionHeading
				as="h2"
				title={t("quotas.value.title")}
				actions={
					<ToggleGroup
						type="single"
						value={String(periodDays)}
						onValueChange={(value) => {
							const parsed = Number(value);
							if (parsed === 30 || parsed === 90) {
								setPeriodDays(parsed);
							}
						}}
						size="sm"
					>
						<ToggleGroupItem value="30" className="text-[11.5px]">
							{t("quotas.value.period30d")}
						</ToggleGroupItem>
						<ToggleGroupItem value="90" className="text-[11.5px]">
							{t("quotas.value.period90d")}
						</ToggleGroupItem>
					</ToggleGroup>
				}
			/>

			<div
				className={cn(
					"grid gap-3.5 md:grid-cols-2",
					providers.length >= 3 && "xl:grid-cols-3",
				)}
			>
				{providers.map((report) => {
					const key = `${report.providerId}:${report.accountKey}`;
					const isSelected =
						activeReport !== null &&
						`${activeReport.providerId}:${activeReport.accountKey}` === key;
					const planLabel = formatQuotaPlanName(report.planName);

					return (
						<article
							key={key}
							className={cn(
								"flex flex-col gap-3 rounded-xl border p-4 text-left transition-colors",
								isSelected
									? "border-primary/45 bg-surface/65"
									: "border-border-subtle/80 bg-card/30 hover:bg-surface/45",
							)}
						>
							<div className="flex items-start justify-between gap-2">
								<button
									type="button"
									onClick={() => setSelectedKey(key)}
									className="flex min-w-0 flex-1 items-center gap-2 text-left"
								>
									<QuotaBrandMark
										providerId={report.providerId as QuotaProviderId}
										harnessId={report.harnessId}
									/>
									<div className="min-w-0">
										<div className="flex flex-wrap items-baseline gap-x-1.5">
											<span className="truncate text-[13px] font-semibold text-foreground">
												{report.displayName}
											</span>
											{planLabel ? (
												<span className="text-[11px] text-muted-foreground">
													{planLabel}
												</span>
											) : null}
										</div>
									</div>
								</button>
								<PriceEditor report={report} />
							</div>

							<button
								type="button"
								onClick={() => setSelectedKey(key)}
								className="grid grid-cols-2 gap-3 border-t border-border-subtle/50 pt-3 text-left"
							>
								<div className="space-y-0.5">
									<div className="text-[11px] text-muted-foreground">
										{t("quotas.value.planMultiplier")}
									</div>
									<div className="text-[20px] font-semibold tracking-tight text-foreground tabular">
										{formatMultiplier(report.planMultiplier)}
									</div>
									<div className="text-[11px] text-muted-foreground tabular">
										{report.estimatedMonthlyCapacityUsd !== null
											? t("quotas.value.monthlyEquivalent", {
													amount: formatUsd(report.estimatedMonthlyCapacityUsd),
												})
											: t("quotas.value.awaitingQuotaDelta")}
									</div>
								</div>

								<div className="space-y-0.5">
									<div className="text-[11px] text-muted-foreground">
										{t("quotas.value.realizedMultiplier")}
									</div>
									<div className="text-[20px] font-semibold tracking-tight text-foreground tabular">
										{formatMultiplier(report.realizedMultiplier)}
									</div>
									<div className="text-[11px] text-muted-foreground tabular">
										{t("quotas.value.actualUsageShort", {
											amount: formatUsd(report.actualUsageUsd),
											days: report.actualPeriodDays,
										})}
									</div>
								</div>
							</button>

							{report.utilizationRatio !== null ||
							report.totalObservations > 0 ? (
								<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular">
									{report.utilizationRatio !== null ? (
										<span>
											{t("quotas.value.utilization", {
												percent: formatUtilization(report.utilizationRatio),
											})}
										</span>
									) : (
										<span />
									)}
									{report.totalObservations > 0 ? (
										<span>
											{t("quotas.value.sampleCount", {
												count: report.totalObservations,
											})}
										</span>
									) : null}
								</div>
							) : null}
						</article>
					);
				})}
			</div>

			{activeReport ? (
				<div className="space-y-6 pt-2">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex items-center gap-2">
							<QuotaBrandMark
								providerId={activeReport.providerId}
								harnessId={activeReport.harnessId}
							/>
							<h3 className="text-[13.5px] font-semibold text-foreground">
								{activeReport.displayName}
							</h3>
						</div>
						<div className="flex flex-wrap items-center gap-4 text-[11.5px] text-muted-foreground tabular">
							<span>
								{t("quotas.value.actualTokens", {
									tokens: formatTokens(activeReport.actualTokens),
								})}
							</span>
							<span>
								{t("quotas.value.actualRequests", {
									count: formatCompact(activeReport.actualRequests),
								})}
							</span>
							<span>
								{t("quotas.value.actualSessions", {
									count: formatNumber(activeReport.actualSessions),
								})}
							</span>
						</div>
					</div>

					<div className="space-y-2.5">
						<h4 className="text-[12.5px] font-medium text-foreground">
							{t("quotas.value.capacityTitle")}
						</h4>
						<WindowCapacityTable windows={activeReport.windows} />
					</div>

					<ProviderValueTrendChart
						key={`${activeReport.providerId}:${activeReport.accountKey}`}
						report={activeReport}
						metric={chartMetric}
						onMetricChange={setChartMetric}
					/>
				</div>
			) : null}
		</section>
	);
}
