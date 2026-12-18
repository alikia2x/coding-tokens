import { resolveWindowRemainingPercent } from "@shared/quota-display";
import type { QuotaProviderId } from "@shared/types";
import { cn } from "cn";
import { PanelTop, RotateCw, Search, SlidersHorizontal, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "~/components/empty-state";
import { PageContainer } from "~/components/page-container";
import { QuotaAttentionRow, QuotaCard } from "~/components/quota-card";
import {
	QuotaConfigDialog,
	type QuotaConfigTab,
} from "~/components/quota-config-dialog";
import {
	filterQuotaSnapshots,
	formatResetCountdownLocalized,
	isActiveQuotaSnapshot,
	isAttentionQuotaSnapshot,
	isDetectedQuotaSnapshot,
	localizeQuotaWindowLabel,
	normalizeQuotaFilterTab,
	sortQuotaSnapshots,
} from "~/components/quota-format";
import { QuotaHistoryChart } from "~/components/quota-history-chart";
import { QuotaValueSection } from "~/components/quota-value-section";
import { SectionHeading } from "~/components/section-heading";
import { SummaryStrip } from "~/components/summary-strip";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { formatNumber, formatRelativeTime } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { useQuotas, useRefreshQuotas } from "~/lib/queries";
import { type QuotaFilterTab, useAppStore } from "~/lib/store";

const AUTO_REFRESH_AGE_MS = 15 * 60_000;

export function QuotasPage() {
	const t = useT();
	const quotas = useQuotas();
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30000);
		return () => clearInterval(timer);
	}, []);
	const refreshQuotas = useRefreshQuotas();
	const rawFilter = useAppStore((state) => state.quotasPage.filter);
	const filter = normalizeQuotaFilterTab(rawFilter);
	const setFilter = useAppStore((state) => state.setQuotasFilter);
	const query = useAppStore((state) => state.quotasPage.query);
	const setQuery = useAppStore((state) => state.setQuotasQuery);
	const [configOpen, setConfigOpen] = useState(false);
	const [configTab, setConfigTab] = useState<QuotaConfigTab>("providers");
	const [focusProviderId, setFocusProviderId] =
		useState<QuotaProviderId | null>(null);
	const [refreshingProvider, setRefreshingProvider] =
		useState<QuotaProviderId | null>(null);
	const autoRefreshedOnMountRef = useRef(false);

	const snapshots = quotas.data?.providers ?? [];
	const configs = quotas.data?.configs ?? [];
	const lastRefreshedAt = quotas.data?.lastRefreshedAt ?? null;
	const isRefreshing = Boolean(
		quotas.data?.refreshing || refreshQuotas.isPending,
	);

	useEffect(() => {
		if (autoRefreshedOnMountRef.current || !quotas.data || isRefreshing) return;
		const hasAgedStale = snapshots.some(
			(snap) => snap.stale && snap.windows.length > 0 && !snap.errorCode,
		);
		const isOldRefresh =
			lastRefreshedAt !== null &&
			Date.now() - lastRefreshedAt > AUTO_REFRESH_AGE_MS;
		if (hasAgedStale || isOldRefresh) {
			autoRefreshedOnMountRef.current = true;
			void refreshQuotas.mutateAsync(undefined).catch(() => {});
		}
	}, [quotas.data, isRefreshing, snapshots, lastRefreshedAt, refreshQuotas]);

	const detectedSnapshots = useMemo(() => {
		const configMap = new Map(configs.map((cfg) => [cfg.providerId, cfg]));
		return snapshots.filter((snap) => {
			const cfg = configMap.get(snap.providerId);
			return cfg?.enabled !== false && isDetectedQuotaSnapshot(snap, cfg);
		});
	}, [snapshots, configs]);

	const tabCounts = useMemo(() => {
		let active = 0;
		let attention = 0;
		for (const item of detectedSnapshots) {
			if (isActiveQuotaSnapshot(item)) active += 1;
			if (isAttentionQuotaSnapshot(item)) attention += 1;
		}
		return {
			all: detectedSnapshots.length,
			active,
			attention,
		};
	}, [detectedSnapshots]);

	const summaryMetrics = useMemo(() => {
		let lowest: {
			remaining: number;
			displayName: string;
			windowLabel: string;
		} | null = null;
		let soonest: {
			resetsAt: number;
			displayName: string;
		} | null = null;

		for (const snap of detectedSnapshots) {
			for (const win of snap.windows) {
				const rem = resolveWindowRemainingPercent(win);
				if (rem !== null && (lowest === null || rem < lowest.remaining)) {
					lowest = {
						remaining: rem,
						displayName: snap.displayName,
						windowLabel: localizeQuotaWindowLabel(t, win),
					};
				}
				if (
					win.resetsAt !== null &&
					Number.isFinite(win.resetsAt) &&
					win.resetsAt > now &&
					(soonest === null || win.resetsAt < soonest.resetsAt)
				) {
					soonest = {
						resetsAt: win.resetsAt,
						displayName: snap.displayName,
					};
				}
			}
		}

		return {
			lowest,
			soonest,
			soonestText: soonest
				? formatResetCountdownLocalized(t, soonest.resetsAt, now)
				: null,
		};
	}, [detectedSnapshots, t, now]);

	const filteredSnapshots = useMemo(() => {
		const filtered = filterQuotaSnapshots(snapshots, configs, filter, query);
		return sortQuotaSnapshots(filtered);
	}, [snapshots, configs, filter, query]);

	const activeFiltered = useMemo(
		() => filteredSnapshots.filter(isActiveQuotaSnapshot),
		[filteredSnapshots],
	);
	const attentionOnlyFiltered = useMemo(
		() => filteredSnapshots.filter((snap) => !isActiveQuotaSnapshot(snap)),
		[filteredSnapshots],
	);

	function handleOpenConfig(
		providerId?: QuotaProviderId,
		tab: QuotaConfigTab = "providers",
	): void {
		setFocusProviderId(providerId ?? null);
		setConfigTab(providerId ? "providers" : tab);
		setConfigOpen(true);
	}

	async function handleRefreshAll(): Promise<void> {
		setRefreshingProvider(null);
		await refreshQuotas.mutateAsync(undefined).catch(() => {});
	}

	async function handleRefreshProvider(
		providerId: QuotaProviderId,
	): Promise<void> {
		setRefreshingProvider(providerId);
		try {
			await refreshQuotas.mutateAsync([providerId]);
		} catch {
			// surfaced via refreshQuotas.error
		} finally {
			setRefreshingProvider(null);
		}
	}

	if (quotas.isLoading && !quotas.data) {
		return (
			<PageContainer className="max-w-[1160px]">
				<Skeleton className="h-7 w-36 rounded-lg" />
				<Skeleton className="mt-5 h-20 rounded-xl" />
				<div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
					{Array.from({ length: 6 }, (_, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: static loading skeleton
						<Skeleton key={index} className="h-44 rounded-xl" />
					))}
				</div>
			</PageContainer>
		);
	}

	if (quotas.isError && !quotas.data) {
		return (
			<PageContainer className="max-w-[1160px]">
				<div className="select-text rounded-xl bg-destructive-surface p-4 text-sm text-destructive">
					{t("quotas.loadError")} {quotas.error.message}
				</div>
			</PageContainer>
		);
	}

	const activeErrorMessage =
		(quotas.isError && quotas.data ? quotas.error.message : null) ??
		(refreshQuotas.isError ? refreshQuotas.error.message : null);

	const showFilterBar =
		detectedSnapshots.length > 3 ||
		tabCounts.attention > 0 ||
		query.trim().length > 0;

	const summaryItems: Array<{
		label: string;
		value: string;
		detail?: ReactNode;
	}> = [
		{
			label: t("quotas.summary.active"),
			value: formatNumber(tabCounts.active),
			detail:
				tabCounts.all !== tabCounts.active
					? t("quotas.summary.detectedDetail", {
							count: tabCounts.all,
						})
					: undefined,
		},
		{
			label: t("quotas.summary.lowestRemaining"),
			value: summaryMetrics.lowest
				? `${Math.round(summaryMetrics.lowest.remaining)}%`
				: "—",
			detail: summaryMetrics.lowest ? (
				<span className="block truncate">
					{summaryMetrics.lowest.displayName}{" "}
					{summaryMetrics.lowest.windowLabel}
				</span>
			) : undefined,
		},
		{
			label: t("quotas.summary.nextReset"),
			value: summaryMetrics.soonestText ?? "—",
			detail: summaryMetrics.soonest?.displayName,
		},
	];
	if (tabCounts.attention > 0) {
		summaryItems.push({
			label: t("quotas.summary.attention"),
			value: formatNumber(tabCounts.attention),
		});
	}

	return (
		<PageContainer className="page-enter max-w-[1160px]">
			<SectionHeading
				as="h1"
				title={t("nav.quotas")}
				description={t("quotas.description")}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						{lastRefreshedAt ? (
							<span className="whitespace-nowrap text-[11.5px] text-muted-foreground tabular">
								{t("quotas.lastRefreshed", {
									time: formatRelativeTime(lastRefreshedAt),
								})}
							</span>
						) : null}
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => handleOpenConfig(undefined, "menubar")}
						>
							<PanelTop className="size-3.5" />
							<span>{t("quotas.menuBarAction")}</span>
						</Button>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => handleOpenConfig()}
						>
							<SlidersHorizontal className="size-3.5" />
							<span>{t("quotas.configureProviders")}</span>
						</Button>
						<Button
							type="button"
							variant="subtle"
							size="sm"
							disabled={isRefreshing}
							onClick={() => void handleRefreshAll()}
						>
							<RotateCw
								className={cn("size-3.5", isRefreshing && "animate-spin")}
							/>
							<span>
								{isRefreshing
									? t("status.refreshing")
									: t("quotas.refreshAction")}
							</span>
						</Button>
					</div>
				}
			/>

			<SummaryStrip items={summaryItems} />

			{showFilterBar ? (
				<div className="mt-4 flex flex-wrap items-center justify-between gap-3">
					<div className="relative min-w-[200px] flex-1">
						<Search className="pointer-events-none absolute top-2.5 left-3 size-3.5 text-muted-foreground" />
						<Input
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							placeholder={t("quotas.searchPlaceholder")}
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
										className="absolute top-1.5 right-2 inline-flex size-5.5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
									>
										<X className="size-3.5" />
									</button>
								</TooltipTrigger>
								<TooltipContent>{t("common.clear")}</TooltipContent>
							</Tooltip>
						) : null}
					</div>

					<Tabs
						value={filter}
						onValueChange={(value) => setFilter(value as QuotaFilterTab)}
					>
						<TabsList>
							<TabsTrigger value="all">
								<span>{t("quotas.filter.allDetected")}</span>
								{tabCounts.all > 0 ? (
									<span className="ml-1.5 text-[11px] text-muted-foreground tabular">
										{tabCounts.all}
									</span>
								) : null}
							</TabsTrigger>
							<TabsTrigger value="active">
								<span>{t("quotas.filter.active")}</span>
								{tabCounts.active > 0 ? (
									<span className="ml-1.5 text-[11px] text-muted-foreground tabular">
										{tabCounts.active}
									</span>
								) : null}
							</TabsTrigger>
							<TabsTrigger value="attention">
								<span>{t("quotas.filter.attention")}</span>
								{tabCounts.attention > 0 ? (
									<span className="ml-1.5 text-[11px] text-muted-foreground tabular">
										{tabCounts.attention}
									</span>
								) : null}
							</TabsTrigger>
						</TabsList>
					</Tabs>
				</div>
			) : null}

			{activeErrorMessage ? (
				<div className="mt-4 select-text rounded-xl bg-destructive-surface px-3.5 py-2.5 text-[12px] text-destructive">
					{activeErrorMessage}
				</div>
			) : null}

			{filteredSnapshots.length === 0 ? (
				<EmptyState
					className="mt-5"
					title={t("quotas.emptyTitle")}
					description={
						query.trim()
							? t("quotas.emptySearchDescription")
							: t("quotas.emptyDescription")
					}
					action={
						query.trim() ? (
							<Button
								type="button"
								variant="subtle"
								size="sm"
								onClick={() => setQuery("")}
							>
								{t("common.clear")}
							</Button>
						) : (
							<Button
								type="button"
								variant="subtle"
								size="sm"
								onClick={() => handleOpenConfig()}
							>
								{t("quotas.configureProviders")}
							</Button>
						)
					}
				/>
			) : (
				<>
					{activeFiltered.length > 0 ? (
						<div
							className={cn(
								"mt-5 grid items-stretch gap-4 md:grid-cols-2",
								activeFiltered.length >= 3 && "xl:grid-cols-3",
							)}
						>
							{activeFiltered.map((snapshot) => (
								<QuotaCard
									key={`${snapshot.providerId}:${snapshot.accountKey}`}
									snapshot={snapshot}
									nowMs={now}
									pageRefreshedAt={lastRefreshedAt}
									refreshing={
										isRefreshing &&
										(refreshingProvider === null ||
											refreshingProvider === snapshot.providerId)
									}
									onRefreshProvider={(providerId) =>
										void handleRefreshProvider(providerId)
									}
									onConfigureProvider={(providerId) =>
										handleOpenConfig(providerId)
									}
								/>
							))}
						</div>
					) : null}

					{attentionOnlyFiltered.length > 0 ? (
						<section
							className={cn(
								activeFiltered.length > 0
									? "mt-7 border-t border-border-subtle pt-5"
									: "mt-5",
							)}
						>
							{activeFiltered.length > 0 ? (
								<SectionHeading
									as="h2"
									title={t("quotas.attentionSectionTitle")}
								/>
							) : null}
							<div
								className={cn(
									"-mx-3 divide-y divide-border-subtle/50",
									activeFiltered.length > 0 && "mt-2",
								)}
							>
								{attentionOnlyFiltered.map((snapshot) => (
									<QuotaAttentionRow
										key={`${snapshot.providerId}:${snapshot.accountKey}`}
										snapshot={snapshot}
										refreshing={
											isRefreshing &&
											(refreshingProvider === null ||
												refreshingProvider === snapshot.providerId)
										}
										onRefreshProvider={(providerId) =>
											void handleRefreshProvider(providerId)
										}
										onConfigureProvider={(providerId) =>
											handleOpenConfig(providerId)
										}
									/>
								))}
							</div>
						</section>
					) : null}
				</>
			)}

			<QuotaValueSection />

			<QuotaHistoryChart
				snapshots={detectedSnapshots}
				configs={configs}
				lastRefreshedAt={lastRefreshedAt}
			/>

			<QuotaConfigDialog
				open={configOpen}
				onOpenChange={setConfigOpen}
				configs={configs}
				snapshots={snapshots}
				initialProviderId={focusProviderId}
				initialTab={configTab}
			/>
		</PageContainer>
	);
}
