import type {
	SessionStats,
	SessionSummary,
	TurnSummary,
	UsageTotals,
} from "@shared/types";
import { cn } from "cn";
import { useMemo, useState } from "react";
import {
	Bar,
	BarChart,
	CartesianGrid,
	Tooltip as RechartsTooltip,
	ResponsiveContainer,
	XAxis,
	YAxis,
} from "recharts";
import { CopyButton } from "~/components/copy-button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { tokenColors } from "~/lib/chart-colors";
import {
	formatCost,
	formatDateTime,
	formatDuration,
	formatLatency,
	formatNumber,
	formatPercent,
	formatThroughput,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { useT } from "~/lib/i18n";

const TURN_CHART_MARGIN = { top: 4, right: 4, left: 0, bottom: 0 };
const TURN_TOOLTIP_CURSOR = { fill: "var(--hover)", fillOpacity: 0.7 };

const tokenParts = [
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

type ScopeMode = "main" | "subagents" | "combined";
type DetailTab = "overview" | "models" | "turns" | "meta";

function TokenMixRing({
	totals,
	size = 14,
}: {
	totals: UsageTotals;
	size?: number;
}) {
	const total = totalTokens(totals);
	const strokeWidth = 2.4;
	const radius = (size - strokeWidth) / 2;
	const circumference = 2 * Math.PI * radius;

	if (total <= 0) {
		return (
			<svg
				width={size}
				height={size}
				viewBox={`0 0 ${size} ${size}`}
				className="shrink-0"
				aria-hidden="true"
			>
				<circle
					cx={size / 2}
					cy={size / 2}
					r={radius}
					fill="none"
					stroke="currentColor"
					strokeOpacity={0.22}
					strokeWidth={strokeWidth}
				/>
			</svg>
		);
	}

	let offset = 0;
	const segments = tokenParts
		.map((part) => {
			const value = totals[part.key];
			const fraction = value > 0 ? value / total : 0;
			const length = fraction * circumference;
			const currentOffset = offset;
			offset += length;
			return {
				key: part.key,
				color: part.color,
				length,
				offset: currentOffset,
			};
		})
		.filter((segment) => segment.length > 0.25);

	return (
		<svg
			width={size}
			height={size}
			viewBox={`0 0 ${size} ${size}`}
			className="-rotate-90 shrink-0"
			aria-hidden="true"
		>
			<circle
				cx={size / 2}
				cy={size / 2}
				r={radius}
				fill="none"
				stroke="currentColor"
				strokeOpacity={0.12}
				strokeWidth={strokeWidth}
			/>
			{segments.map((segment) => (
				<circle
					key={segment.key}
					cx={size / 2}
					cy={size / 2}
					r={radius}
					fill="none"
					stroke={segment.color}
					strokeWidth={strokeWidth}
					strokeDasharray={`${segment.length} ${circumference}`}
					strokeDashoffset={-segment.offset}
					strokeLinecap="butt"
				/>
			))}
		</svg>
	);
}

export function SessionUsagePopover({
	summary,
	stats,
	turns,
	subagentTotals,
	combinedTotals,
	subagentCount = 0,
}: {
	summary: SessionSummary;
	stats: SessionStats;
	turns: TurnSummary[];
	subagentTotals?: UsageTotals;
	combinedTotals?: UsageTotals;
	subagentCount?: number;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);

	const hasSubagentBreakdown = Boolean(
		subagentTotals &&
			combinedTotals &&
			(subagentCount > 0 ||
				subagentTotals.requests > 0 ||
				totalTokens(subagentTotals) > 0),
	);
	const displayTotals =
		hasSubagentBreakdown && combinedTotals ? combinedTotals : summary.totals;
	const displayTokens = totalTokens(displayTotals);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<Tooltip>
				<TooltipTrigger asChild>
					<PopoverTrigger asChild>
						<button
							type="button"
							aria-label={t("session.usageSummary")}
							aria-expanded={open}
							className={cn(
								"inline-flex h-7 items-center gap-2 rounded-lg px-2 text-[11.5px] font-medium transition-colors tabular",
								open
									? "bg-active-surface text-foreground"
									: "text-foreground/90 hover:bg-hover",
							)}
						>
							<TokenMixRing totals={displayTotals} />
							<span>{formatTokens(displayTokens)}</span>
							{displayTotals.costUsd > 0 ? (
								<span className="text-muted-foreground">
									{formatCost(displayTotals.costUsd)}
								</span>
							) : null}
						</button>
					</PopoverTrigger>
				</TooltipTrigger>
				<TooltipContent side="bottom">
					{t("session.usageSummary")}
				</TooltipContent>
			</Tooltip>
			<PopoverContent
				align="end"
				sideOffset={8}
				className="w-[min(94vw,560px)] rounded-xl p-0"
			>
				<ScrollArea
					className="max-h-[min(78vh,540px)] [scrollbar-gutter:stable]"
					overflow="y"
				>
					<div className="p-4">
						<SessionUsagePanel
							summary={summary}
							stats={stats}
							turns={turns}
							subagentTotals={subagentTotals}
							combinedTotals={combinedTotals}
							subagentCount={subagentCount}
						/>
					</div>
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}

export function SessionUsagePanel({
	summary,
	stats,
	turns,
	subagentTotals,
	combinedTotals,
	subagentCount = 0,
}: {
	summary: SessionSummary;
	stats: SessionStats;
	turns: TurnSummary[];
	subagentTotals?: UsageTotals;
	combinedTotals?: UsageTotals;
	subagentCount?: number;
}) {
	const t = useT();
	const [activeTab, setActiveTab] = useState<DetailTab>("overview");
	const [scopeMode, setScopeMode] = useState<ScopeMode>("combined");

	const mainTotals = summary.totals;
	const hasSubagentBreakdown = Boolean(
		subagentTotals &&
			combinedTotals &&
			(subagentCount > 0 ||
				subagentTotals.requests > 0 ||
				totalTokens(subagentTotals) > 0),
	);

	const activeTotals = useMemo(() => {
		if (!hasSubagentBreakdown) return mainTotals;
		if (scopeMode === "subagents" && subagentTotals) return subagentTotals;
		if (scopeMode === "combined" && combinedTotals) return combinedTotals;
		return mainTotals;
	}, [
		hasSubagentBreakdown,
		scopeMode,
		mainTotals,
		subagentTotals,
		combinedTotals,
	]);

	const activeTokens = totalTokens(activeTotals);
	const mainTokens = totalTokens(mainTotals);
	const cacheDenominator =
		mainTotals.inputTokens +
		mainTotals.cacheReadTokens +
		mainTotals.cacheWriteTokens;
	const cacheHit =
		cacheDenominator > 0 ? mainTotals.cacheReadTokens / cacheDenominator : null;

	const modelMax = useMemo(
		() =>
			Math.max(1, ...stats.models.map((model) => totalTokens(model.totals))),
		[stats.models],
	);
	const turnData = useMemo(
		() =>
			turns
				.filter((turn) => turn.index >= 0)
				.map((turn) => ({
					label: `T${turn.index + 1}`,
					tokens: totalTokens(turn.totals),
					cost: turn.totals.costUsd,
					durationMs: turn.durationMs ?? null,
					ttftMs: turn.ttftMs ?? null,
					tokensPerSecond: turn.tokensPerSecond ?? null,
				})),
		[turns],
	);
	const metrics = stats.metrics;
	const hasGenerationMetrics = Boolean(
		metrics &&
			(metrics.avgTtftMs !== null ||
				metrics.tokensPerSecond !== null ||
				metrics.modelDurationMs !== null ||
				metrics.toolDurationMs !== null),
	);
	const splitTotalMs =
		(metrics?.modelDurationMs ?? 0) + (metrics?.toolDurationMs ?? 0);
	const showTimeSplit =
		Boolean(metrics?.modelDurationMs && metrics.modelDurationMs > 0) &&
		Boolean(metrics?.toolDurationMs && metrics.toolDurationMs > 0) &&
		splitTotalMs > 0;

	return (
		<section className="space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-[12.5px] font-semibold text-foreground">
					{t("session.usage")}
				</span>
				{hasSubagentBreakdown ? (
					<div className="inline-flex items-center rounded-lg bg-surface p-0.5 text-[10.5px]">
						<button
							type="button"
							onClick={() => setScopeMode("main")}
							className={cn(
								"rounded-md px-2 py-0.5 transition-colors",
								scopeMode === "main"
									? "bg-tab-active font-medium text-foreground ring-1 ring-border shadow-xs"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{t("session.mainSession")}
						</button>
						<button
							type="button"
							onClick={() => setScopeMode("subagents")}
							className={cn(
								"rounded-md px-2 py-0.5 transition-colors",
								scopeMode === "subagents"
									? "bg-tab-active font-medium text-foreground ring-1 ring-border shadow-xs"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{t("session.subagents")}
						</button>
						<button
							type="button"
							onClick={() => setScopeMode("combined")}
							className={cn(
								"rounded-md px-2 py-0.5 transition-colors",
								scopeMode === "combined"
									? "bg-tab-active font-medium text-foreground ring-1 ring-border shadow-xs"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{t("session.combinedTotal")}
						</button>
					</div>
				) : null}
			</div>

			<div className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-5">
				<CompactMetric
					label={t("metric.cost")}
					value={formatCost(activeTotals.costUsd)}
				/>
				<CompactMetric
					label={t("metric.tokens")}
					value={formatTokens(activeTokens)}
				/>
				<CompactMetric
					label={t("metric.requests")}
					value={formatNumber(activeTotals.requests)}
				/>
				<CompactMetric
					label={t("metric.messages")}
					value={formatNumber(activeTotals.messages)}
				/>
				<CompactMetric
					label={t("metric.duration")}
					value={formatDuration(summary.durationMs)}
				/>
			</div>

			{hasSubagentBreakdown && subagentTotals && combinedTotals ? (
				<div className="space-y-2.5 border-t border-border-subtle pt-3.5">
					<div className="flex items-center justify-between gap-2 text-[10.5px] text-muted-foreground">
						<span className="font-medium">{t("session.subagentUsage")}</span>
						{subagentCount > 0 ? (
							<span className="tabular">
								{t("count.subagents", {
									count: subagentCount,
									formatted: formatNumber(subagentCount),
								})}
							</span>
						) : null}
					</div>
					<div className="grid gap-4 sm:grid-cols-3">
						<BreakdownColumn
							label={t("session.mainSession")}
							totals={mainTotals}
						/>
						<BreakdownColumn
							label={t("session.subagents")}
							totals={subagentTotals}
						/>
						<BreakdownColumn
							label={t("session.combinedTotal")}
							totals={combinedTotals}
							emphasized
						/>
					</div>
				</div>
			) : null}

			<Tabs
				value={activeTab}
				onValueChange={(next) => setActiveTab(next as DetailTab)}
			>
				<TabsList className="w-full justify-start">
					<TabsTrigger value="overview">{t("metric.tokenMix")}</TabsTrigger>
					<TabsTrigger value="models">{t("common.models")}</TabsTrigger>
					{turnData.length > 0 ? (
						<TabsTrigger value="turns">{t("metric.tokensByTurn")}</TabsTrigger>
					) : null}
					<TabsTrigger value="meta">{t("session.metadata")}</TabsTrigger>
				</TabsList>

				<TabsContent value="overview" className="pt-2">
					<div>
						<div className="flex justify-end">
							<span className="select-text text-[10.5px] text-muted-foreground tabular">
								{formatTokens(mainTokens)}
							</span>
						</div>
						<div className="mt-1.5 flex h-2 gap-0.5 overflow-hidden rounded-full bg-muted">
							{tokenParts.map((part) => {
								const pct =
									mainTokens > 0
										? (mainTotals[part.key] / mainTokens) * 100
										: 0;
								if (pct <= 0) return null;
								return (
									<div
										key={part.key}
										className="h-full first:rounded-l-full last:rounded-r-full"
										style={{
											width: `${pct}%`,
											background: part.color,
										}}
									/>
								);
							})}
						</div>
						<div className="mt-3 grid grid-cols-2 gap-x-5 gap-y-2">
							{tokenParts.map((part) => (
								<div key={part.key}>
									<div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
										<span
											className="size-1.5 rounded-full"
											style={{ background: part.color }}
										/>
										{t(part.label)}
									</div>
									<div className="mt-0.5 flex items-baseline gap-1.5">
										<span className="select-text text-[12px] font-medium tabular">
											{formatTokens(mainTotals[part.key])}
										</span>
										<span className="select-text text-[10px] text-muted-foreground tabular">
											{formatPercent(
												mainTokens ? mainTotals[part.key] / mainTokens : 0,
											)}
										</span>
									</div>
								</div>
							))}
						</div>
						<div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-border-subtle/70 pt-2.5 text-[10.5px] text-muted-foreground">
							<span>
								{t("metric.cacheHit")}{" "}
								<span className="select-text font-medium text-foreground tabular">
									{formatPercent(cacheHit)}
								</span>
							</span>
							{mainTotals.costUsd > 0 ? (
								<span>
									{t("metric.costPerRequest")}{" "}
									<span className="select-text font-medium text-foreground tabular">
										{formatCost(
											mainTotals.requests
												? mainTotals.costUsd / mainTotals.requests
												: 0,
										)}
									</span>
								</span>
							) : null}
							<span>
								{t("metric.tokensPerRequest")}{" "}
								<span className="select-text font-medium text-foreground tabular">
									{formatTokens(
										mainTotals.requests ? mainTokens / mainTotals.requests : 0,
									)}
								</span>
							</span>
							<span>
								{t("metric.toolCalls")}{" "}
								<span className="select-text font-medium text-foreground tabular">
									{formatNumber(stats.toolCalls)}
								</span>
							</span>
						</div>
					</div>

					{hasGenerationMetrics && metrics ? (
						<div className="mt-4 space-y-2.5">
							<div className="text-[11px] font-medium text-muted-foreground">
								{t("metric.generationPerformance")}
							</div>
							<div className="grid grid-cols-2 gap-x-4 gap-y-3">
								<Stat
									label={t("metric.ttft")}
									value={formatLatency(metrics.avgTtftMs)}
									detail={
										metrics.p50TtftMs !== null &&
										metrics.p50TtftMs !== metrics.avgTtftMs
											? t("metric.p50", {
													value: formatLatency(metrics.p50TtftMs),
												})
											: undefined
									}
								/>
								<Stat
									label={t("metric.throughput")}
									value={formatThroughput(metrics.tokensPerSecond)}
								/>
								<Stat
									label={t("metric.modelTime")}
									value={formatLatency(metrics.modelDurationMs)}
								/>
								<Stat
									label={t("metric.toolTime")}
									value={formatLatency(metrics.toolDurationMs)}
									detail={
										metrics.avgToolDurationMs !== null
											? t("metric.avgToolDuration", {
													value: formatLatency(metrics.avgToolDurationMs),
												})
											: undefined
									}
								/>
							</div>
							{showTimeSplit ? (
								<div className="pt-1">
									<div className="flex items-baseline justify-between text-[10px] text-muted-foreground">
										<span>{t("metric.timeSplit")}</span>
										<span className="flex items-center gap-2 tabular">
											<span>
												{t("metric.modelTime")}{" "}
												{formatPercent(
													(metrics.modelDurationMs ?? 0) / splitTotalMs,
												)}
											</span>
											<span>
												{t("metric.toolTime")}{" "}
												{formatPercent(
													(metrics.toolDurationMs ?? 0) / splitTotalMs,
												)}
											</span>
										</span>
									</div>
									<div className="mt-1.5 flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-muted">
										<div
											className="rounded-l-full"
											style={{
												width: `${((metrics.modelDurationMs ?? 0) / splitTotalMs) * 100}%`,
												background: "var(--chart-1)",
											}}
										/>
										<div
											className="rounded-r-full"
											style={{
												width: `${((metrics.toolDurationMs ?? 0) / splitTotalMs) * 100}%`,
												background: "var(--chart-2)",
											}}
										/>
									</div>
								</div>
							) : null}
						</div>
					) : null}
				</TabsContent>

				<TabsContent value="models" className="space-y-3 pt-2">
					{stats.models.map((model) => {
						const modelTokens = totalTokens(model.totals);
						return (
							<div
								key={model.model}
								className="border-b border-border-subtle/50 pb-2.5 last:border-b-0 last:pb-0"
							>
								<div className="flex items-baseline justify-between gap-3 text-[11.5px]">
									<span className="select-text truncate font-medium">
										{model.model}
									</span>
									<span className="shrink-0 select-text font-medium tabular">
										{formatTokens(modelTokens)}
									</span>
								</div>
								<div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
									<div
										className="h-full rounded-full bg-chart-1"
										style={{
											width:
												modelTokens > 0
													? `${Math.max(2, (modelTokens / modelMax) * 100)}%`
													: "0%",
										}}
									/>
								</div>
								<div className="mt-1 flex justify-between text-[10px] text-muted-foreground tabular">
									<span className="select-text">
										{t("count.requests", {
											count: model.totals.requests,
											formatted: formatNumber(model.totals.requests),
										})}
									</span>
									{model.totals.costUsd > 0 ? (
										<span className="select-text">
											{formatCost(model.totals.costUsd)}
										</span>
									) : null}
								</div>
							</div>
						);
					})}
				</TabsContent>

				{turnData.length > 0 ? (
					<TabsContent value="turns" className="pt-2">
						<div className="flex justify-end">
							<span className="text-[10px] text-muted-foreground tabular">
								{t("count.turns", {
									count: stats.turns,
									formatted: formatNumber(stats.turns),
								})}
							</span>
						</div>
						<div className="mt-2 h-[140px]">
							<ResponsiveContainer width="100%" height="100%">
								<BarChart data={turnData} margin={TURN_CHART_MARGIN}>
									<CartesianGrid vertical={false} stroke="var(--chart-grid)" />
									<XAxis
										dataKey="label"
										axisLine={false}
										tickLine={false}
										minTickGap={24}
										tickMargin={4}
									/>
									<YAxis
										axisLine={false}
										tickLine={false}
										width={52}
										tickMargin={6}
										tickFormatter={formatTokens}
									/>
									<RechartsTooltip
										content={<TurnTooltip />}
										cursor={TURN_TOOLTIP_CURSOR}
										isAnimationActive={false}
									/>
									<Bar
										dataKey="tokens"
										fill="var(--chart-1)"
										radius={[3, 3, 0, 0]}
										maxBarSize={22}
										isAnimationActive={false}
									/>
								</BarChart>
							</ResponsiveContainer>
						</div>
					</TabsContent>
				) : null}

				<TabsContent value="meta" className="pt-2">
					<div className="grid gap-3 text-[11px] sm:grid-cols-2">
						<Meta
							label={t("session.started")}
							value={formatDateTime(summary.startedAt)}
						/>
						<Meta
							label={t("session.lastActivity")}
							value={formatDateTime(summary.lastActivityAt)}
						/>
						<Meta label={t("common.project")} value={summary.projectName} />
						<div className="min-w-0">
							<div className="text-[10px] text-muted-foreground">
								{t("session.id")}
							</div>
							<div className="mt-0.5 flex items-center gap-1">
								<span className="select-text truncate font-mono text-[10.5px]">
									{summary.sessionId}
								</span>
								<CopyButton
									value={summary.sessionId}
									label={t("session.copyId")}
								/>
							</div>
						</div>
						{summary.cwd ? (
							<div className="min-w-0 sm:col-span-2">
								<div className="text-[10px] text-muted-foreground">
									{t("session.path")}
								</div>
								<div className="mt-0.5 select-text truncate font-mono text-[10.5px]">
									{summary.cwd}
								</div>
							</div>
						) : null}
					</div>
				</TabsContent>
			</Tabs>
		</section>
	);
}

function CompactMetric({ label, value }: { label: string; value: string }) {
	return (
		<div className="min-w-0">
			<div className="whitespace-nowrap text-[10.5px] text-muted-foreground">
				{label}
			</div>
			<div className="mt-0.5 select-text whitespace-nowrap text-[13.5px] font-semibold leading-5 text-foreground tabular">
				{value}
			</div>
		</div>
	);
}

function TurnTooltip({
	active,
	payload,
	label,
}: {
	active?: boolean;
	payload?: Array<{
		payload?: {
			tokens: number;
			cost: number;
			durationMs?: number | null;
			ttftMs?: number | null;
			tokensPerSecond?: number | null;
		};
	}>;
	label?: string;
}) {
	const t = useT();
	const point = payload?.[0]?.payload;
	if (!active || !point) return null;
	return (
		<div className="min-w-40 rounded-xl border border-border/70 bg-popover px-3 py-2 text-popover-foreground shadow-md">
			<div className="text-[11px] font-medium">{label}</div>
			<div className="mt-1 flex items-center justify-between gap-4 text-[11px]">
				<span className="text-muted-foreground">{t("metric.tokens")}</span>
				<span className="tabular">{formatTokens(point.tokens)}</span>
			</div>
			<div className="flex items-center justify-between gap-4 text-[11px]">
				<span className="text-muted-foreground">{t("metric.cost")}</span>
				<span className="tabular">{formatCost(point.cost)}</span>
			</div>
			{point.ttftMs !== null && point.ttftMs !== undefined ? (
				<div className="flex items-center justify-between gap-4 text-[11px]">
					<span className="text-muted-foreground">{t("metric.ttft")}</span>
					<span className="tabular">{formatLatency(point.ttftMs)}</span>
				</div>
			) : null}
			{point.tokensPerSecond !== null && point.tokensPerSecond !== undefined ? (
				<div className="flex items-center justify-between gap-4 text-[11px]">
					<span className="text-muted-foreground">
						{t("metric.throughput")}
					</span>
					<span className="tabular">
						{formatThroughput(point.tokensPerSecond)}
					</span>
				</div>
			) : null}
			{point.durationMs !== null && point.durationMs !== undefined ? (
				<div className="flex items-center justify-between gap-4 text-[11px]">
					<span className="text-muted-foreground">{t("metric.duration")}</span>
					<span className="tabular">{formatLatency(point.durationMs)}</span>
				</div>
			) : null}
		</div>
	);
}

function Stat({
	label,
	value,
	detail,
}: {
	label: string;
	value: string;
	detail?: string;
}) {
	return (
		<div className="min-w-0">
			<div className="text-[10.5px] text-muted-foreground">{label}</div>
			<div className="mt-0.5 select-text whitespace-nowrap text-[13px] font-semibold leading-5 tabular">
				{value}
			</div>
			{detail ? (
				<div className="mt-0.5 select-text text-[10px] text-muted-foreground tabular">
					{detail}
				</div>
			) : null}
		</div>
	);
}

function BreakdownColumn({
	label,
	totals,
	emphasized = false,
}: {
	label: string;
	totals: UsageTotals;
	emphasized?: boolean;
}) {
	const t = useT();
	const tokens = totalTokens(totals);
	return (
		<div className="min-w-0">
			<div className="text-[10.5px] text-muted-foreground">{label}</div>
			<div
				className={cn(
					"mt-0.5 select-text text-[13px] font-semibold tabular",
					emphasized ? "text-foreground" : "text-foreground/90",
				)}
			>
				{formatCost(totals.costUsd)}
			</div>
			<div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10.5px] text-muted-foreground tabular">
				<span className="select-text">{formatTokens(tokens)}</span>
				<span className="select-text">
					{t("count.requests", {
						count: totals.requests,
						formatted: formatNumber(totals.requests),
					})}
				</span>
			</div>
		</div>
	);
}

function Meta({ label, value }: { label: string; value: string }) {
	return (
		<div className="min-w-0">
			<div className="text-[10px] text-muted-foreground">{label}</div>
			<div className="mt-0.5 select-text truncate tabular">{value}</div>
		</div>
	);
}
