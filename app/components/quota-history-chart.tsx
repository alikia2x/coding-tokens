import type {
	QuotaHistorySeries,
	QuotaProviderConfig,
	QuotaProviderId,
	QuotaProviderSnapshot,
} from "@shared/types";
import { Minus, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { EmptyState } from "~/components/empty-state";
import { SectionHeading } from "~/components/section-heading";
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
import { categoricalColors, colorForKey } from "~/lib/chart-colors";
import {
	type DateLocaleCode,
	formatBucketLabelFor,
	formatBucketTooltipLabelFor,
	formatRangeDates,
	useDateLocale,
} from "~/lib/date-locale";
import { useT } from "~/lib/i18n";
import { useQuotaHistory } from "~/lib/queries";
import { useResolvedRange } from "~/lib/range";
import { useAppStore } from "~/lib/store";
import { isMacOS } from "~/lib/use-app-shortcuts";
import { CodexBarImport } from "./quota-config-dialog";
import {
	type QuotaChartPoint as ChartPoint,
	localizeQuotaWindowLabel,
	QUOTA_PROVIDER_META,
	quotaChartRows,
	quotaHistoryBounds,
	quotaHistoryTicks,
	sortQuotaWindows,
} from "./quota-format";
import { type TimeWindow, useQuotaViewport } from "./quota-viewport";

const MAX_ALL_SERIES = 8;
interface SeriesMeta {
	key: string;
	label: string;
	color: string;
}

function formatAxisTick(timestamp: number, span: number, code: DateLocaleCode) {
	const d = new Date(timestamp);
	if (span <= 36 * 3600000 && (d.getHours() || d.getMinutes()))
		return formatBucketLabelFor(timestamp, "hour", code);
	return formatBucketLabelFor(
		timestamp,
		span > 120 * 86400000 ? "month" : "day",
		code,
	);
}
function HistoryTooltip({
	data,
	seriesMeta,
	localeCode,
}: {
	data: ChartPoint;
	seriesMeta: SeriesMeta[];
	localeCode: DateLocaleCode;
}) {
	const t = useT();
	const visibleSeries = seriesMeta.filter(
		(item) => typeof data[item.key] === "number",
	);
	if (visibleSeries.length === 0) return null;

	return (
		<div className="min-w-48 max-w-72 rounded-xl border border-border/70 bg-popover/95 px-3 py-2.5 text-popover-foreground shadow-lg backdrop-blur-md">
			<div className="text-[11.5px] font-semibold text-foreground tabular">
				{formatBucketTooltipLabelFor(data.capturedAt, "hour", localeCode)}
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

function HistoryPlot({
	rows,
	series,
	initial,
	now,
}: {
	rows: ChartPoint[];
	series: SeriesMeta[];
	initial: TimeWindow;
	now: number;
}) {
	const { code } = useDateLocale();
	const t = useT();
	const origin = rows[0]?.capturedAt ?? initial.start;
	const available = {
		start: Math.min(origin, initial.start),
		end: Math.max(now, initial.end),
	};
	const { plot, view, width, cursor, reset, zoom, custom, limits } =
		useQuotaViewport(initial, available);
	const span = view.end - view.start;
	const paths = useMemo(
		() =>
			series.map(({ key, color }) => {
				let d = "";
				let continuous = false;
				let previous = -1;
				for (const [index, point] of rows.entries()) {
					const value = point[key];
					if (value === undefined) {
						continuous = false;
						continue;
					}
					const x = (point.capturedAt - origin) / 60000;
					const y = Math.round((100 - value) * 100) / 100;
					if (!continuous) d += `M${x} ${y}h0`;
					else if (previous !== y) d += `H${x}V${y}`;
					if (rows[index + 1]?.[key] === undefined) d += `H${x}`;
					previous = y;
					continuous = true;
				}
				return (
					<path
						key={key}
						d={d}
						stroke={color}
						fill="none"
						strokeWidth={2}
						strokeLinecap="round"
						strokeLinejoin="round"
						vectorEffect="non-scaling-stroke"
					/>
				);
			}),
		[rows, series, origin],
	);
	const safeWidth = width > 0 ? width : 800;
	const ticks = quotaHistoryTicks(view.start, view.end);
	const stride = Math.max(1, Math.ceil((ticks.length * 90) / safeWidth));
	const target = view.start + (cursor ?? 0) * span;
	let lo = 0,
		hi = rows.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if ((rows[mid]?.capturedAt ?? 0) < target) lo = mid + 1;
		else hi = mid;
	}
	const maxDistMs = (36 * span) / safeWidth;
	let nearby: (typeof rows)[number] | undefined;
	if (cursor !== null && Number.isFinite(target)) {
		let bestDist = maxDistMs;
		for (let i = lo; i < rows.length; i++) {
			const row = rows[i];
			if (!row) break;
			const dist = Math.abs(row.capturedAt - target);
			if (dist >= bestDist) break;
			if (
				row.capturedAt >= view.start &&
				row.capturedAt <= view.end &&
				series.some((s) => row[s.key] !== undefined)
			) {
				bestDist = dist;
				nearby = row;
				break;
			}
		}
		for (let i = lo - 1; i >= 0; i--) {
			const row = rows[i];
			if (!row) break;
			const dist = Math.abs(row.capturedAt - target);
			if (dist >= bestDist) break;
			if (
				row.capturedAt >= view.start &&
				row.capturedAt <= view.end &&
				series.some((s) => row[s.key] !== undefined)
			) {
				bestDist = dist;
				nearby = row;
				break;
			}
		}
	}
	const label =
		!Number.isFinite(view.start) || !Number.isFinite(view.end)
			? ""
			: span <= 36 * 3600000
				? new Intl.DateTimeFormat(code, {
						month: "short",
						day: "numeric",
						hour: "numeric",
						minute: "2-digit",
					}).formatRange(view.start, view.end)
				: formatRangeDates(view.start, view.end + 1, code);
	return (
		<>
			<div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
				<span className="tabular">{label}</span>
				<div className="flex items-center gap-1">
					<Button
						size="sm"
						variant="ghost"
						aria-label={t("quotas.zoomOut")}
						onClick={() => zoom(1.5)}
						disabled={span >= limits.end - limits.start}
					>
						<Minus className="size-3.5" />
					</Button>
					<Button
						size="sm"
						variant="ghost"
						aria-label={t("quotas.zoomIn")}
						onClick={() => zoom(1 / 1.5)}
						disabled={span <= 60000}
					>
						<Plus className="size-3.5" />
					</Button>
					<Button size="sm" variant="ghost" disabled={!custom} onClick={reset}>
						{t("common.reset")}
					</Button>
				</div>
			</div>
			<div className="pt-4 pr-7 pb-8 pl-12">
				<div
					ref={plot}
					className="relative h-60 cursor-grab touch-pan-y select-none text-[11px] text-muted-foreground tabular active:cursor-grabbing"
				>
					{[0, 25, 50, 75, 100].map((n) => (
						<div
							key={n}
							className="pointer-events-none absolute inset-x-0 border-t border-dashed border-border-subtle"
							style={{ bottom: `${n}%` }}
						>
							<span className="absolute right-full mr-3 -translate-y-1/2">
								{n}%
							</span>
						</div>
					))}
					{ticks.map((ts, i) =>
						i % stride === 0 ? (
							<span
								key={ts}
								className="pointer-events-none absolute top-full mt-3 -translate-x-1/2 whitespace-nowrap"
								style={{ left: `${((ts - view.start) / span) * 100}%` }}
							>
								{formatAxisTick(ts, span, code)}
							</span>
						) : null,
					)}
					<svg
						aria-hidden="true"
						className="pointer-events-none absolute inset-0 size-full"
						viewBox={`${(view.start - origin) / 60000} -1 ${span / 60000} 102`}
						preserveAspectRatio="none"
					>
						{paths}
					</svg>
					{nearby && (
						<div
							className="pointer-events-none absolute inset-y-0 z-10 border-l border-muted-foreground/60"
							style={{
								left: `${((nearby.capturedAt - view.start) / span) * 100}%`,
							}}
						>
							{series.map((s) =>
								nearby[s.key] !== undefined ? (
									<span
										key={s.key}
										className="absolute size-2 -translate-x-1/2 translate-y-1/2 rounded-full ring-2 ring-background"
										style={{ bottom: `${nearby[s.key]}%`, background: s.color }}
									/>
								) : null,
							)}
							<div
								className={
									cursor !== null && cursor > 0.5
										? "absolute top-2 right-3"
										: "absolute top-2 left-3"
								}
							>
								<HistoryTooltip
									data={nearby}
									seriesMeta={series}
									localeCode={code}
								/>
							</div>
						</div>
					)}
				</div>
			</div>
		</>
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
		if (byProvider.has("antigravity")) return orderedGroups.flat();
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
	// Keep the other providers' slots when Antigravity reports additional windows.
	for (const group of orderedGroups) {
		if (group[0]?.providerId !== "antigravity") continue;
		for (const item of group) if (!picked.includes(item)) picked.push(item);
	}
	return picked;
}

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
	const range = useResolvedRange();
	const focus = useAppStore((s) => s.quotasPage.focusedQuotaSeries);
	const setFocus = useAppStore((s) => s.setFocusedQuotaSeries);
	const [mountNow] = useState(() => Date.now());
	const historyProvider = useAppStore(
		(state) => state.quotasPage.historyProvider,
	);
	const setHistoryProvider = useAppStore(
		(state) => state.setQuotasHistoryProvider,
	);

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

	const now = Math.max(mountNow, lastRefreshedAt ?? 0);
	const { from, until: anchorMs } = quotaHistoryBounds(
		range,
		Math.max(
			mountNow,
			lastRefreshedAt ?? 0,
			range.key === "custom" ? 0 : (range.until ?? 0),
		),
	);
	// Keep the query key stable across live refreshes. Gestures only change the SVG viewport.
	const history = useQuotaHistory(
		{
			providerId: effectiveProvider === "all" ? undefined : effectiveProvider,
			from: 0,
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

	const { chartData, seriesMeta, domainMin, domainMax } = useMemo(() => {
		const rawSeries = (history.data?.series ?? []).filter((item) => {
			if (item.points.length === 0) return false;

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
			const windowName = localizeQuotaWindowLabel(t, {
				id: item.windowId,
				label: item.windowLabel,
				windowMinutes: null,
			});
			const peers = selected.filter(
				(s) =>
					s.providerId === item.providerId &&
					s.windowLabel === item.windowLabel,
			);
			const localizedWindow =
				peers.length > 1
					? `${windowName} (${peers.indexOf(item) + 1})`
					: windowName;
			const label =
				effectiveProvider === "all" && providerOptions.length > 1
					? `${providerName} (${localizedWindow})`
					: localizedWindow;
			return {
				key: `${item.providerId}:${item.windowId}`,
				label,
				color:
					categoricalColors[index] ??
					colorForKey(`${item.providerId}:${item.windowId}`),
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
			if (live && live.fetchedAt > lastTs) {
				putPoint(live.fetchedAt, key, live.remainingPercent);
			}
		}

		const sortedPoints = [...bucketMap.values()].sort(
			(left, right) => left.capturedAt - right.capturedAt,
		);

		const minDomain = from || sortedPoints[0]?.capturedAt || anchorMs;
		const maxDomain = Math.max(minDomain + 1, anchorMs);
		return {
			chartData: quotaChartRows(
				sortedPoints,
				meta.map((m) => m.key),
			),
			seriesMeta: meta,
			domainMin: minDomain,
			domainMax: maxDomain,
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

	const focused = seriesMeta.find((item) => item.key === focus);
	const visible = useMemo(
		() => (focused ? [focused] : seriesMeta),
		[focused, seriesMeta],
	);
	const useInlineProviderPills =
		providerOptions.length > 1 && providerOptions.length <= 5;
	const showProviderSelect = providerOptions.length > 5;

	return (
		<section className="mt-8 border-t border-border-subtle pt-6">
			<SectionHeading
				as="h2"
				title={t("quotas.historyTitle")}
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
						{isMacOS() ? <CodexBarImport compact /> : null}
					</div>
				}
			/>

			{history.isLoading && !history.data ? (
				<Skeleton className="mt-4 h-[280px] rounded-xl" />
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
					<HistoryPlot
						rows={chartData}
						series={visible}
						initial={{ start: domainMin, end: domainMax }}
						now={now}
					/>
					<div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5">
						{seriesMeta.map((series) => (
							<button
								type="button"
								key={series.key}
								disabled={seriesMeta.length === 1}
								aria-pressed={focused === series}
								onClick={() => setFocus(focused === series ? null : series.key)}
								className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs enabled:cursor-pointer enabled:hover:bg-hover ${focused && focused !== series ? "text-muted-foreground opacity-60" : "text-foreground"}`}
							>
								<span
									className="size-2 shrink-0 rounded-full"
									style={{ background: series.color }}
								/>
								<span>{series.label}</span>
							</button>
						))}
					</div>
				</>
			)}
		</section>
	);
}
