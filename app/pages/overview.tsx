import { ArrowUpRight } from "lucide-react";
import { useEffect, useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import { HarnessShare } from "~/components/charts/harness-share";
import { ContributionHeatmap } from "~/components/charts/heatmap";
import { TopModels } from "~/components/charts/top-models";
import { UsageChart, type UsageMetric } from "~/components/charts/usage-chart";
import { HarnessDot } from "~/components/harness-badge";
import { KpiCard } from "~/components/kpi-card";
import { PageContainer } from "~/components/page-container";
import { SectionHeading } from "~/components/section-heading";
import { TokenTotal } from "~/components/token-total";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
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
import { useHeatmap, useOverview } from "~/lib/queries";
import { useRangeLabel } from "~/lib/range";
import { useSettings } from "~/lib/settings";
import { useAppStore } from "~/lib/store";
import {
	rangeQueryString,
	sessionsPath,
	UNKNOWN_PROJECT_KEY,
} from "~/lib/time-range";

function perSessionRatio(
	numerator: number,
	sessions: number,
): { count: number; formatted: string } {
	if (!sessions || numerator <= 0) {
		return { count: 0, formatted: formatNumber(0) };
	}
	const ratio = numerator / sessions;
	if (ratio < 1) {
		const rounded = Number(ratio.toFixed(1)) || 0.1;
		return { count: rounded, formatted: formatNumber(rounded) };
	}
	const rounded = Math.round(ratio);
	return { count: rounded, formatted: formatNumber(rounded) };
}

export function OverviewPage() {
	const range = useResolvedRange();
	const { settings, update: updateSettings } = useSettings();
	const [searchParams, setSearchParams] = useSearchParams();
	const rangeSignature = `${range.key}:${range.from ?? ""}:${range.until ?? ""}`;
	const metric = useAppStore((state) => state.overview.metric);
	const bucketSelection = useAppStore(
		(state) => state.overview.bucketSelection,
	);
	const setOverviewMetric = useAppStore((state) => state.setOverviewMetric);
	const setOverviewBucketSelection = useAppStore(
		(state) => state.setOverviewBucketSelection,
	);

	useEffect(() => {
		const urlMetric = searchParams.get("metric");
		if (urlMetric === "tokens" || urlMetric === "cost") {
			if (urlMetric !== useAppStore.getState().overview.metric) {
				setOverviewMetric(urlMetric);
			}
		} else {
			const storedMetric = useAppStore.getState().overview.metric;
			if (storedMetric === "tokens") {
				const params = new URLSearchParams(searchParams);
				params.set("metric", storedMetric);
				setSearchParams(params, { replace: true });
			}
		}
	}, [searchParams, setOverviewMetric, setSearchParams]);

	const bucketOverride =
		bucketSelection?.signature === rangeSignature
			? bucketSelection.unit
			: undefined;
	const overview = useOverview(range, bucketOverride);
	const heatmap = useHeatmap();
	const t = useT();
	const rangeLabel = useRangeLabel();
	const rangeQuery = rangeQueryString(range);

	const data = overview.data;

	const maxProjectValue = useMemo(() => {
		if (!data?.projects.length) return 1;
		const values = data.projects.map((project) =>
			metric === "tokens"
				? totalTokens(project.totals)
				: project.totals.costUsd,
		);
		const peak = Math.max(0, ...values);
		return peak > 0 ? peak : 1;
	}, [data?.projects, metric]);

	if (overview.isLoading && !overview.data) return <OverviewSkeleton />;
	if (overview.isError) {
		return (
			<PageContainer>
				<div className="rounded-xl bg-destructive-surface p-4 text-sm text-destructive">
					{t("error.usageLoad")} {overview.error.message}
				</div>
			</PageContainer>
		);
	}
	if (!data) return null;

	const tokens = totalTokens(data.totals);
	const cacheShare = tokens > 0 ? data.totals.cacheReadTokens / tokens : 0;
	const previousRequests = data.previous?.requests ?? 0;
	const activeHarnessCount = data.harnesses.filter(
		(row) => row.totals.requests > 0,
	).length;
	const requestsPerSession = perSessionRatio(
		data.totals.requests,
		data.totals.sessions,
	);
	const messagesPerSession = perSessionRatio(
		data.totals.messages,
		data.totals.sessions,
	);

	return (
		<PageContainer className="page-enter">
			<div className="flex flex-wrap items-end justify-between gap-3">
				<div>
					<h1 className="text-[22px] font-semibold tracking-[-0.025em]">
						{t("nav.overview")}
					</h1>
					<div className="mt-1.5 flex flex-wrap items-center gap-3 text-[12px] text-muted-foreground">
						<span>{rangeLabel}</span>
						<span>
							{t("count.requests", {
								count: data.totals.requests,
								formatted: formatNumber(data.totals.requests),
							})}
						</span>
						<span>
							{t("count.sessions", {
								count: data.totals.sessions,
								formatted: formatNumber(data.totals.sessions),
							})}
						</span>
					</div>
				</div>
				<span className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground tabular">
					<span className="size-1.5 rounded-full bg-success/80" />
					{t("common.updated")} {formatRelativeTime(data.indexedAt)}
				</span>
			</div>

			<div className="mt-6 grid grid-cols-2 gap-x-6 gap-y-5 border-b border-border-subtle pb-6 lg:grid-cols-[1.1fr_1.2fr_1fr_1fr_1fr]">
				<KpiCard
					emphasis="primary"
					label={t("metric.cost")}
					value={formatCost(data.totals.costUsd)}
					detail={t("count.harnesses", {
						count: activeHarnessCount,
						formatted: formatNumber(activeHarnessCount),
					})}
					previous={
						previousRequests
							? {
									current: data.totals.costUsd,
									previous: data.previous?.costUsd ?? null,
								}
							: undefined
					}
				/>
				<KpiCard
					emphasis="primary"
					label={t("metric.tokens")}
					value={<TokenTotal totals={data.totals} />}
					detail={t("metric.cacheReadShare", {
						value: formatPercent(cacheShare),
					})}
					previous={
						previousRequests
							? {
									current: tokens,
									previous: data.previous ? totalTokens(data.previous) : null,
								}
							: undefined
					}
				/>
				<KpiCard
					emphasis="secondary"
					label={t("metric.requests")}
					value={formatNumber(data.totals.requests)}
					detail={t("metric.costPerRequestValue", {
						value: formatCost(
							data.totals.requests
								? data.totals.costUsd / data.totals.requests
								: 0,
						),
					})}
					previous={
						previousRequests
							? {
									current: data.totals.requests,
									previous: data.previous?.requests ?? null,
								}
							: undefined
					}
				/>
				<KpiCard
					emphasis="secondary"
					label={t("common.sessions")}
					value={formatNumber(data.totals.sessions)}
					detail={t("count.requestsPerSession", requestsPerSession)}
					previous={
						previousRequests
							? {
									current: data.totals.sessions,
									previous: data.previous?.sessions ?? null,
								}
							: undefined
					}
				/>
				<KpiCard
					emphasis="secondary"
					label={t("metric.messages")}
					value={formatNumber(data.totals.messages)}
					detail={t("count.messagesPerSession", messagesPerSession)}
					previous={
						previousRequests
							? {
									current: data.totals.messages,
									previous: data.previous?.messages ?? null,
								}
							: undefined
					}
				/>
			</div>

			<div className="mt-7 grid gap-8 lg:grid-cols-[minmax(0,1.7fr)_minmax(310px,1fr)]">
				<div className="flex min-w-0 flex-col">
					<UsageChart
						buckets={data.buckets}
						metric={metric}
						onMetricChange={(next: UsageMetric) => {
							setOverviewMetric(next);
							const params = new URLSearchParams(searchParams);
							params.set("metric", next);
							setSearchParams(params, { replace: true });
						}}
						unit={data.bucketUnit}
						onUnitChange={(next) => {
							setOverviewBucketSelection({
								signature: rangeSignature,
								unit: next,
							});
						}}
					/>
				</div>
				<div className="flex flex-col gap-7 lg:border-l lg:border-border-subtle lg:pl-7">
					<HarnessShare
						rows={data.harnesses}
						projectRows={data.projects}
						dimension={settings.overviewShareDimension}
						metric={metric}
						onToggleDimension={() =>
							updateSettings({
								overviewShareDimension:
									settings.overviewShareDimension === "project"
										? "harness"
										: "project",
							})
						}
					/>
					<div className="border-t border-border-subtle pt-6">
						<TopModels rows={data.models} metric={metric} />
					</div>
				</div>
			</div>

			<div className="mt-8 border-t border-border-subtle pt-6">
				{heatmap.isError ? (
					<div className="rounded-xl bg-destructive-surface p-4 text-sm text-destructive">
						{t("error.usageLoad")} {heatmap.error.message}
					</div>
				) : heatmap.data ? (
					<ContributionHeatmap
						days={heatmap.data.days}
						maxTokens={heatmap.data.maxTokens}
						totals={heatmap.data.totals}
					/>
				) : (
					<Skeleton className="h-[176px] rounded-xl" />
				)}
			</div>

			<div className="mt-8 grid gap-8 border-t border-border-subtle pt-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
				<div>
					<SectionHeading
						title={t("overview.topProjects")}
						actions={
							<Tooltip>
								<TooltipTrigger asChild>
									<Button variant="ghost" size="icon-xs" asChild>
										<Link
											to={`/projects?${rangeQuery}`}
											aria-label={t("common.allProjects")}
										>
											<ArrowUpRight className="size-3.5" />
										</Link>
									</Button>
								</TooltipTrigger>
								<TooltipContent>{t("common.allProjects")}</TooltipContent>
							</Tooltip>
						}
					/>
					<div className="-mx-2.5 mt-3 space-y-1">
						{data.projects.map((project) => {
							const tokensCount = totalTokens(project.totals);
							const ratio =
								(metric === "tokens" ? tokensCount : project.totals.costUsd) /
								maxProjectValue;
							return (
								<Link
									key={project.cwd ?? project.name}
									to={sessionsPath(range, {
										project: project.cwd ?? UNKNOWN_PROJECT_KEY,
									})}
									className="block rounded-lg px-2.5 py-2 transition-colors hover:bg-hover/70"
								>
									<div className="flex items-center justify-between gap-3">
										<span className="min-w-0 truncate text-[12.5px] font-medium text-foreground">
											{localizeLabel(t, project.name)}
										</span>
										<div className="flex shrink-0 items-center gap-3 text-[12px] tabular">
											<span className="w-14 shrink-0 text-right text-[11px] text-muted-foreground">
												{formatTokens(tokensCount)}
											</span>
											<span className="min-w-[78px] shrink-0 whitespace-nowrap text-right font-medium">
												{formatCost(project.totals.costUsd)}
											</span>
										</div>
									</div>
									<div className="mt-1.5 flex items-center gap-3">
										<div className="h-1 flex-1 overflow-hidden rounded-full bg-muted/90">
											<div
												className="h-full rounded-full bg-chart-1/80 transition-[width] duration-300"
												style={{
													width:
														ratio > 0 ? `${Math.max(2, ratio * 100)}%` : "0%",
												}}
											/>
										</div>
										<span className="shrink-0 text-[10.5px] text-muted-foreground tabular">
											{t("count.sessions", {
												count: project.totals.sessions,
												formatted: formatNumber(project.totals.sessions),
											})}
										</span>
										<span className="shrink-0 text-right text-[10.5px] text-muted-foreground">
											{formatRelativeTime(project.lastActivityAt)}
										</span>
									</div>
								</Link>
							);
						})}
					</div>
					{!data.projects.length ? (
						<p className="py-8 text-center text-[12px] text-muted-foreground">
							{t("empty.projectActivity")}
						</p>
					) : null}
				</div>

				<div className="lg:border-l lg:border-border-subtle lg:pl-7">
					<SectionHeading
						title={t("overview.recentSessions")}
						actions={
							<Tooltip>
								<TooltipTrigger asChild>
									<Button variant="ghost" size="icon-xs" asChild>
										<Link
											to={sessionsPath(range)}
											aria-label={t("common.allSessions")}
										>
											<ArrowUpRight className="size-3.5" />
										</Link>
									</Button>
								</TooltipTrigger>
								<TooltipContent>{t("common.allSessions")}</TooltipContent>
							</Tooltip>
						}
					/>
					<div className="-mx-2.5 mt-3 space-y-1">
						{data.recentSessions.map((session) => (
							<Link
								key={session.key}
								to={`/sessions/${session.harness}/${encodeURIComponent(session.sessionId)}`}
								className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-hover/70"
							>
								<HarnessDot harness={session.harness} />
								{session.isLive ? (
									<span
										className="size-1.5 shrink-0 animate-pulse rounded-full bg-success"
										title={t("session.live")}
									/>
								) : null}
								<div className="min-w-0 flex-1">
									<div className="truncate text-[12.5px] font-medium text-foreground">
										{localizeLabel(t, session.title)}
									</div>
									<div className="truncate text-[11px] text-muted-foreground">
										{localizeLabel(t, session.projectName)}
									</div>
								</div>
								<div className="shrink-0 text-right">
									<div className="text-[12px] font-medium tabular">
										{formatCost(session.totals.costUsd)}
									</div>
									<div className="text-[10.5px] text-muted-foreground">
										{formatRelativeTime(session.lastActivityAt)}
									</div>
								</div>
							</Link>
						))}
					</div>
					{!data.recentSessions.length ? (
						<p className="py-8 text-center text-[12px] text-muted-foreground">
							{t("empty.sessionsInRange")}
						</p>
					) : null}
				</div>
			</div>
		</PageContainer>
	);
}

function OverviewSkeleton() {
	return (
		<PageContainer>
			<Skeleton className="h-7 w-36 rounded-lg" />
			<div className="mt-6 grid grid-cols-2 gap-6 border-b border-border-subtle pb-6 lg:grid-cols-5">
				{Array.from({ length: 5 }, (_, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: static placeholder list
					<Skeleton key={index} className="h-[80px] rounded-xl" />
				))}
			</div>
			<div className="mt-7 grid gap-8 lg:grid-cols-[minmax(0,1.7fr)_minmax(310px,1fr)]">
				<Skeleton className="h-[340px] rounded-xl" />
				<div className="flex flex-col gap-6">
					<Skeleton className="h-[160px] rounded-xl" />
					<Skeleton className="h-[160px] rounded-xl" />
				</div>
			</div>
		</PageContainer>
	);
}
