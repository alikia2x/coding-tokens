import { filterVisibleAntigravityWindows } from "@shared/quota-display";
import type {
	QuotaHistorySeries,
	QuotaProviderConfig,
	QuotaProviderId,
	QuotaProviderSnapshot,
} from "@shared/types";
import { useEffect, useId, useMemo, useState } from "react";
import {
	Area,
	AreaChart,
	CartesianGrid,
	Line,
	LineChart,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import { EmptyState } from "~/components/empty-state";
import { SectionHeading } from "~/components/section-heading";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { categoricalColors } from "~/lib/chart-colors";
import { useDateLocale } from "~/lib/date-locale";
import { useT } from "~/lib/i18n";
import { useQuotaHistory } from "~/lib/queries";
import { type QuotaHistoryRange, useAppStore } from "~/lib/store";
import {
	localizeQuotaWindowLabel,
	QUOTA_PROVIDER_META,
	resolveHistoryTimeRange,
	sortQuotaWindows,
} from "./quota-format";

const CHART_MARGIN = { top: 8, right: 14, left: 0, bottom: 2 };
const MAX_ALL_SERIES = 8;
const MIN_DOMAIN_SPAN_MS = 10 * 60_000;
const SHORT_SPAN_THRESHOLD_MS = 36 * 3_600_000;

interface SeriesMeta {
	key: string;
	label: string;
	color: string;
}

interface ChartPoint {
	capturedAt: number;
	[seriesKey: string]: number;
}

const NICE_TIME_STEPS_MS = [
	5 * 60_000,
	10 * 60_000,
	15 * 60_000,
	30 * 60_000,
	60 * 60_000,
	2 * 60 * 60_000,
	3 * 60 * 60_000,
	6 * 60 * 60_000,
	12 * 60 * 60_000,
	24 * 60 * 60_000,
	2 * 24 * 60 * 60_000,
	7 * 24 * 60 * 60_000,
	14 * 24 * 60 * 60_000,
];

function computeNiceTimeTicks(minMs: number, maxMs: number): number[] {
	const span = maxMs - minMs;
	if (!Number.isFinite(span) || span <= 0) return [minMs];
	const targetTicks = 5;
	const idealStep = span / targetTicks;
	const step =
		NICE_TIME_STEPS_MS.find((candidate) => candidate >= idealStep) ??
		Math.ceil(idealStep / (24 * 60 * 60_000)) * (24 * 60 * 60_000);

	// Align ticks to local time boundaries (so 30m/1h/1d ticks land on :00 / :30 / midnight)
	const tzOffsetMs = new Date(minMs).getTimezoneOffset() * 60_000;
	const localMin = minMs - tzOffsetMs;
	const firstLocal = Math.ceil(localMin / step) * step;
	const ticks: number[] = [];
	for (let local = firstLocal; local + tzOffsetMs <= maxMs; local += step) {
		ticks.push(local + tzOffsetMs);
		if (ticks.length >= 8) break;
	}
	return ticks.length >= 2 ? ticks : [minMs, maxMs];
}

function formatAxisTick(
	timestamp: number,
	spanMs: number,
	localeCode: string,
): string {
	const date = new Date(timestamp);
	if (spanMs < SHORT_SPAN_THRESHOLD_MS) {
		return new Intl.DateTimeFormat(localeCode, {
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		}).format(date);
	}
	return new Intl.DateTimeFormat(localeCode, {
		month: "short",
		day: "numeric",
	}).format(date);
}

function formatTooltipTimestamp(timestamp: number, localeCode: string): string {
	return new Intl.DateTimeFormat(localeCode, {
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(new Date(timestamp));
}

function HistoryTooltip({
	active,
	payload,
	seriesMeta,
	localeCode,
}: {
	active?: boolean;
	payload?: Array<{ payload?: ChartPoint }>;
	seriesMeta: SeriesMeta[];
	localeCode: string;
}) {
	const t = useT();
	const data = payload?.[0]?.payload;
	if (!active || !data) return null;

	const visibleSeries = seriesMeta.filter(
		(item) => typeof data[item.key] === "number",
	);
	if (visibleSeries.length === 0) return null;

	return (
		<div className="min-w-48 max-w-72 rounded-xl border border-border/70 bg-popover/95 px-3 py-2.5 text-popover-foreground shadow-lg backdrop-blur-md">
			<div className="text-[11.5px] font-semibold text-foreground tabular">
				{formatTooltipTimestamp(data.capturedAt, localeCode)}
			</div>
			<div className="mt-2 space-y-1">
				{visibleSeries.map((series) => (
					<div
						key={series.key}
						className="flex items-center justify-between gap-4 text-[11px]"
					>
						<span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
							<span
								className="size-2 shrink-0 rounded-full"
								style={{ background: series.color }}
							/>
							<span className="truncate">{series.label}</span>
						</span>
						<span className="shrink-0 font-medium text-foreground tabular">
							{t("quotas.percentLeft", {
								percent: Math.round(Number(data[series.key])),
							})}
						</span>
					</div>
				))}
			</div>
		</div>
	);
}

function selectBalancedSeries(
	series: readonly QuotaHistorySeries[],
	windowOrderByProvider: Map<QuotaProviderId, Map<string, number>>,
	singleProvider: boolean,
): QuotaHistorySeries[] {
	const byProvider = new Map<QuotaProviderId, QuotaHistorySeries[]>();
	for (const item of series) {
		const list = byProvider.get(item.providerId) ?? [];
		list.push(item);
		byProvider.set(item.providerId, list);
	}

	const sortedProviders = [...byProvider.keys()].sort((left, right) => {
		const leftName = QUOTA_PROVIDER_META[left]?.displayName ?? left;
		const rightName = QUOTA_PROVIDER_META[right]?.displayName ?? right;
		return leftName.localeCompare(rightName);
	});

	const orderedGroups = sortedProviders.map((providerId) => {
		const orderMap = windowOrderByProvider.get(providerId);
		const items = [...(byProvider.get(providerId) ?? [])];
		items.sort((left, right) => {
			const leftOrder = orderMap?.get(left.windowId) ?? 999;
			const rightOrder = orderMap?.get(right.windowId) ?? 999;
			if (leftOrder !== rightOrder) return leftOrder - rightOrder;
			return left.windowId.localeCompare(right.windowId);
		});
		return items;
	});

	if (singleProvider) {
		return orderedGroups.flat().slice(0, MAX_ALL_SERIES);
	}

	const flatCount = orderedGroups.reduce((sum, group) => sum + group.length, 0);
	if (flatCount <= MAX_ALL_SERIES) {
		return orderedGroups.flat();
	}

	// Round-robin across providers so every enabled provider keeps representation
	const picked: QuotaHistorySeries[] = [];
	let depth = 0;
	while (picked.length < MAX_ALL_SERIES) {
		let addedInPass = false;
		for (const group of orderedGroups) {
			const item = group[depth];
			if (item) {
				picked.push(item);
				addedInPass = true;
				if (picked.length >= MAX_ALL_SERIES) break;
			}
		}
		if (!addedInPass) break;
		depth += 1;
	}
	return picked;
}

const HISTORY_RANGES: QuotaHistoryRange[] = ["24h", "7d", "30d", "90d"];

export function QuotaHistoryChart({
	snapshots,
	configs = [],
	lastRefreshedAt,
}: {
	snapshots: readonly QuotaProviderSnapshot[];
	configs?: readonly QuotaProviderConfig[];
	lastRefreshedAt?: number | null;
}) {
	const t = useT();
	const { code } = useDateLocale();
	const gradientPrefix = useId().replace(/:/g, "");
	const [mountNow] = useState(() => Date.now());
	const historyProvider = useAppStore(
		(state) => state.quotasPage.historyProvider,
	);
	const historyRange = useAppStore((state) => state.quotasPage.historyRange);
	const setHistoryProvider = useAppStore(
		(state) => state.setQuotasHistoryProvider,
	);
	const setHistoryRange = useAppStore((state) => state.setQuotasHistoryRange);

	const enabledProviderIds = useMemo(() => {
		if (configs.length > 0) {
			return new Set(
				configs.filter((cfg) => cfg.enabled).map((cfg) => cfg.providerId),
			);
		}
		return new Set(snapshots.map((snap) => snap.providerId));
	}, [configs, snapshots]);

	const effectiveProvider: QuotaProviderId | "all" =
		historyProvider !== "all" && !enabledProviderIds.has(historyProvider)
			? "all"
			: historyProvider;

	useEffect(() => {
		if (effectiveProvider !== historyProvider) {
			setHistoryProvider("all");
		}
	}, [effectiveProvider, historyProvider, setHistoryProvider]);

	const anchorMs = lastRefreshedAt ?? mountNow;
	const { from } = useMemo(
		() => resolveHistoryTimeRange(historyRange, anchorMs),
		[historyRange, anchorMs],
	);

	const history = useQuotaHistory(
		{
			providerId: effectiveProvider === "all" ? undefined : effectiveProvider,
			from,
		},
		true,
	);

	const providerOptions = useMemo(() => {
		const seen = new Map<QuotaProviderId, string>();
		for (const snapshot of snapshots) {
			if (!enabledProviderIds.has(snapshot.providerId)) continue;
			if (snapshot.windows.length > 0 && !seen.has(snapshot.providerId)) {
				seen.set(snapshot.providerId, snapshot.displayName);
			}
		}
		for (const item of history.data?.series ?? []) {
			if (!enabledProviderIds.has(item.providerId)) continue;
			if (!seen.has(item.providerId)) {
				seen.set(
					item.providerId,
					QUOTA_PROVIDER_META[item.providerId]?.displayName ?? item.providerId,
				);
			}
		}
		return [...seen.entries()]
			.map(([id, name]) => ({ id, name }))
			.sort((left, right) => left.name.localeCompare(right.name));
	}, [snapshots, history.data?.series, enabledProviderIds]);

	const { chartData, seriesMeta, domainMin, domainMax, spanMs, axisTicks } =
		useMemo(() => {
			const visibleIds = new Set(
				snapshots.flatMap((s) =>
					filterVisibleAntigravityWindows(s).map(
						(w) => `${s.providerId}:${w.id}`,
					),
				),
			);
			const rawSeries = (history.data?.series ?? []).filter((item) => {
				if (item.points.length === 0) return false;
				if (
					item.providerId === "antigravity" &&
					!visibleIds.has(`antigravity:${item.windowId}`) &&
					item.points.every((p) => p.usedPercent === 0) &&
					visibleIds.size > 0
				)
					return false;
				if (
					effectiveProvider === "all" &&
					!enabledProviderIds.has(item.providerId)
				) {
					return false;
				}
				return true;
			});

			const windowOrderByProvider = new Map<
				QuotaProviderId,
				Map<string, number>
			>();
			const liveWindowByKey = new Map<
				string,
				{ fetchedAt: number; remainingPercent: number; label: string }
			>();
			for (const snap of snapshots) {
				if (!enabledProviderIds.has(snap.providerId)) continue;
				const sorted = sortQuotaWindows(snap.windows);
				const orderMap = new Map<string, number>();
				sorted.forEach((win, index) => {
					orderMap.set(win.id, index);
					const rem =
						win.remainingPercent !== null
							? Math.max(0, Math.min(100, win.remainingPercent))
							: win.usedPercent !== null
								? Math.max(0, Math.min(100, 100 - win.usedPercent))
								: null;
					if (rem !== null) {
						liveWindowByKey.set(`${snap.providerId}:${win.id}`, {
							fetchedAt: snap.fetchedAt,
							remainingPercent: rem,
							label: win.label,
						});
					}
				});
				windowOrderByProvider.set(snap.providerId, orderMap);
			}

			if (rawSeries.length === 0) {
				return {
					chartData: [] as ChartPoint[],
					seriesMeta: [] as SeriesMeta[],
					domainMin: from,
					domainMax: anchorMs,
					spanMs: Math.max(1, anchorMs - from),
					axisTicks: computeNiceTimeTicks(from, anchorMs),
				};
			}

			const selected = selectBalancedSeries(
				rawSeries,
				windowOrderByProvider,
				effectiveProvider !== "all",
			);

			const meta: SeriesMeta[] = selected.map((item, index) => {
				const providerName =
					QUOTA_PROVIDER_META[item.providerId]?.displayName ?? item.providerId;
				const localizedWindow = localizeQuotaWindowLabel(t, {
					id: item.windowId,
					label: item.windowLabel,
					windowMinutes: null,
				});
				const label =
					effectiveProvider === "all" && providerOptions.length > 1
						? `${providerName} (${localizedWindow})`
						: localizedWindow;
				return {
					key: `${item.providerId}:${item.windowId}`,
					label,
					color: categoricalColors[index] ?? "var(--chart-1)",
				};
			});

			const bucketMap = new Map<number, ChartPoint>();
			const putPoint = (ts: number, key: string, remainingPercent: number) => {
				let row = bucketMap.get(ts);
				if (!row) {
					row = { capturedAt: ts };
					bucketMap.set(ts, row);
				}
				row[key] = Math.max(0, Math.min(100, remainingPercent));
			};

			for (const item of selected) {
				const key = `${item.providerId}:${item.windowId}`;
				let lastTs = -1;
				for (const point of item.points) {
					const remaining = Math.max(0, Math.min(100, 100 - point.usedPercent));
					putPoint(point.capturedAt, key, remaining);
					if (point.capturedAt > lastTs) lastTs = point.capturedAt;
				}
				const live = liveWindowByKey.get(key);
				if (live && live.fetchedAt > lastTs && live.fetchedAt >= from) {
					putPoint(live.fetchedAt, key, live.remainingPercent);
				}
			}

			const sortedPoints = [...bucketMap.values()].sort(
				(left, right) => left.capturedAt - right.capturedAt,
			);

			const firstTs = sortedPoints[0]?.capturedAt ?? from;
			const lastTs =
				sortedPoints[sortedPoints.length - 1]?.capturedAt ?? anchorMs;
			const rawSpan = lastTs - firstTs;
			let minDomain = firstTs;
			let maxDomain = lastTs;
			if (rawSpan < MIN_DOMAIN_SPAN_MS) {
				const pad = Math.round((MIN_DOMAIN_SPAN_MS - rawSpan) / 2);
				minDomain = firstTs - pad;
				maxDomain = lastTs + pad;
			}

			return {
				chartData: sortedPoints,
				seriesMeta: meta,
				domainMin: minDomain,
				domainMax: maxDomain,
				spanMs: Math.max(1, maxDomain - minDomain),
				axisTicks: computeNiceTimeTicks(minDomain, maxDomain),
			};
		}, [
			history.data,
			snapshots,
			enabledProviderIds,
			effectiveProvider,
			providerOptions.length,
			from,
			anchorMs,
			t,
		]);

	const yTicks = useMemo(() => {
		let min = 100;
		for (const point of chartData)
			for (const series of seriesMeta)
				min = Math.min(min, point[series.key] ?? 100);
		const step =
			[2.5, 5, 10, 15, 20].find((interval) => 100 - 4 * interval <= min) ?? 25;
		return [100 - 4 * step, 100 - 3 * step, 100 - 2 * step, 100 - step, 100];
	}, [chartData, seriesMeta]);
	const useMultiSeriesLine = seriesMeta.length > 1;
	const useInlineProviderPills =
		providerOptions.length > 1 && providerOptions.length <= 5;
	const showProviderSelect = providerOptions.length > 5;

	return (
		<section className="mt-8 border-t border-border-subtle pt-6">
			<SectionHeading
				as="h2"
				title={t("quotas.historyTitle")}
				description={t("quotas.historyDescription")}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						{useInlineProviderPills ? (
							<ToggleGroup
								type="single"
								size="sm"
								value={effectiveProvider}
								onValueChange={(value) => {
									if (value) {
										setHistoryProvider(value as QuotaProviderId | "all");
									}
								}}
								aria-label={t("quotas.allProviders")}
							>
								<ToggleGroupItem value="all" className="px-2.5 text-[11.5px]">
									{t("quotas.filter.allDetected")}
								</ToggleGroupItem>
								{providerOptions.map((option) => (
									<ToggleGroupItem
										key={option.id}
										value={option.id}
										className="px-2.5 text-[11.5px]"
									>
										{option.name}
									</ToggleGroupItem>
								))}
							</ToggleGroup>
						) : showProviderSelect ? (
							<Select
								value={effectiveProvider}
								onValueChange={(value) =>
									setHistoryProvider(value as QuotaProviderId | "all")
								}
							>
								<SelectTrigger size="sm" className="w-[164px] text-[12px]">
									<SelectValue />
								</SelectTrigger>
								<SelectContent align="end">
									<SelectItem value="all">
										{t("quotas.allProviders")}
									</SelectItem>
									{providerOptions.map((option) => (
										<SelectItem key={option.id} value={option.id}>
											{option.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						) : null}

						<ToggleGroup
							type="single"
							size="sm"
							value={historyRange}
							onValueChange={(value) => {
								if (
									value === "24h" ||
									value === "7d" ||
									value === "30d" ||
									value === "90d"
								) {
									setHistoryRange(value);
								}
							}}
							aria-label={t("quotas.historyRange")}
						>
							{HISTORY_RANGES.map((rangeKey) => (
								<ToggleGroupItem
									key={rangeKey}
									value={rangeKey}
									className="px-2.5 text-[11.5px]"
								>
									{t(`quotas.range.${rangeKey}`)}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
					</div>
				}
			/>

			{history.isLoading && !history.data ? (
				<Skeleton className="mt-4 h-[250px] rounded-xl" />
			) : history.isError && !history.data ? (
				<div className="mt-4 select-text rounded-xl bg-destructive-surface p-4 text-[12.5px] text-destructive">
					{history.error.message}
				</div>
			) : chartData.length === 0 ? (
				<EmptyState
					className="mt-4"
					title={t("quotas.historyEmptyTitle")}
					description={t("quotas.historyEmptyDescription")}
				/>
			) : (
				<>
					<div className="mt-5 h-[250px]">
						<ResponsiveContainer width="100%" height="100%">
							{useMultiSeriesLine ? (
								<LineChart data={chartData} margin={CHART_MARGIN}>
									<CartesianGrid
										vertical={false}
										stroke="var(--chart-grid)"
										strokeDasharray="3 3"
									/>
									<XAxis
										dataKey="capturedAt"
										type="number"
										scale="time"
										domain={[domainMin, domainMax]}
										ticks={axisTicks}
										tickFormatter={(timestamp: number) =>
											formatAxisTick(timestamp, spanMs, code)
										}
										axisLine={false}
										tickLine={false}
										tickMargin={10}
										tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
									/>
									<YAxis
										domain={[yTicks[0] ?? 0, 100]}
										ticks={yTicks}
										axisLine={false}
										tickLine={false}
										width={40}
										tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
										tickFormatter={(value: number) => `${value}%`}
									/>
									<Tooltip
										content={
											<HistoryTooltip
												seriesMeta={seriesMeta}
												localeCode={code}
											/>
										}
										isAnimationActive={false}
									/>
									{seriesMeta.map((series) => (
										<Line
											key={series.key}
											type="stepAfter"
											dataKey={series.key}
											stroke={series.color}
											strokeWidth={1.75}
											dot={
												chartData.length <= 8
													? { r: 2.5, fill: series.color, strokeWidth: 0 }
													: false
											}
											activeDot={{ r: 3.5 }}
											connectNulls
											isAnimationActive={false}
										/>
									))}
								</LineChart>
							) : (
								<AreaChart data={chartData} margin={CHART_MARGIN}>
									<defs>
										{seriesMeta.map((series) => (
											<linearGradient
												key={series.key}
												id={`${gradientPrefix}-${series.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`}
												x1="0"
												y1="0"
												x2="0"
												y2="1"
											>
												<stop
													offset="0%"
													stopColor={series.color}
													stopOpacity={0.22}
												/>
												<stop
													offset="100%"
													stopColor={series.color}
													stopOpacity={0.02}
												/>
											</linearGradient>
										))}
									</defs>
									<CartesianGrid
										vertical={false}
										stroke="var(--chart-grid)"
										strokeDasharray="3 3"
									/>
									<XAxis
										dataKey="capturedAt"
										type="number"
										scale="time"
										domain={[domainMin, domainMax]}
										ticks={axisTicks}
										tickFormatter={(timestamp: number) =>
											formatAxisTick(timestamp, spanMs, code)
										}
										axisLine={false}
										tickLine={false}
										tickMargin={10}
										tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
									/>
									<YAxis
										domain={[yTicks[0] ?? 0, 100]}
										ticks={yTicks}
										axisLine={false}
										tickLine={false}
										width={40}
										tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
										tickFormatter={(value: number) => `${value}%`}
									/>
									<Tooltip
										content={
											<HistoryTooltip
												seriesMeta={seriesMeta}
												localeCode={code}
											/>
										}
										isAnimationActive={false}
									/>
									{seriesMeta.map((series) => (
										<Area
											key={series.key}
											type="stepAfter"
											dataKey={series.key}
											stroke={series.color}
											strokeWidth={1.75}
											fill={`url(#${gradientPrefix}-${series.key.replace(/[^a-zA-Z0-9_-]/g, "_")})`}
											dot={
												chartData.length <= 8
													? { r: 2.5, fill: series.color, strokeWidth: 0 }
													: false
											}
											connectNulls
											isAnimationActive={false}
										/>
									))}
								</AreaChart>
							)}
						</ResponsiveContainer>
					</div>

					<div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5">
						{seriesMeta.map((series) => (
							<span
								key={series.key}
								className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
							>
								<span
									className="size-2 shrink-0 rounded-full"
									style={{ background: series.color }}
								/>
								<span>{series.label}</span>
							</span>
						))}
					</div>
				</>
			)}
		</section>
	);
}
