import type {
	QuotaCycleModelUsage,
	QuotaModelCapacityEstimate,
	QuotaPoolValueSummary,
	QuotaProviderId,
	QuotaProviderValueReport,
	QuotaValueCycleRow,
	QuotaWindowCadence,
	QuotaWindowCapacityEstimate,
} from "@shared/types";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { ArrowUpRight, ChevronDown, ChevronRight } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import {
	CartesianGrid,
	Line,
	LineChart,
	Tooltip as RechartsTooltip,
	ReferenceLine,
	ResponsiveContainer,
	XAxis,
	YAxis,
} from "recharts";
import { SectionHeading } from "~/components/section-heading";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { api } from "~/lib/api";
import { colorForKey, otherColor } from "~/lib/chart-colors";
import {
	type DateLocaleCode,
	formatBucketLabelFor,
	useDateLocale,
} from "~/lib/date-locale";
import { useT } from "~/lib/i18n";
import { useQuotaValue, useUpdateQuotaConfig } from "~/lib/queries";
import { type QuotaCycleLedgerState, useAppStore } from "~/lib/store";
import { QuotaBrandMark } from "./quota-brand-mark";
import {
	buildPoolModelCapacityRows,
	buildPoolSummaryItems,
	buildWeeklyTrendChartData,
	formatCyclePercent,
	formatCycleTimeRange,
	formatQuotaCompactNumber,
	formatQuotaMultiplier,
	formatQuotaPlanName,
	formatQuotaUsd,
	formatValueHistoryTooltipDate,
	hasPoolCapacityContent,
	localizePoolLabel,
	localizeQuotaModelName,
	localizeQuotaWindowLabel,
	type PoolCapacityBreakdown,
	type PoolModelCapacityRow,
	quotaCadenceLabelKey,
	resolveProviderPools,
	resolveSecondaryWindowLabel,
	utcBucketToLocalMidnight,
	type ValueTrendSeriesMeta,
	type WeeklyTrendChartRow,
	type WeeklyTrendMode,
} from "./quota-format";

const CYCLE_PAGE_SIZE = 20;

function modelSwatchColor(model: string): string {
	return model === "__OTHER__" ? otherColor : colorForKey(model);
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
			setErrorMessage(t("quotas.value.invalidPrice"));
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
							price: formatQuotaUsd(report.monthlyPriceUsd, true),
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
							onChange={(e) => {
								setDraft(e.target.value);
								if (errorMessage) setErrorMessage(null);
							}}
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

function ModelCapacityCell({
	estimate,
}: {
	estimate: QuotaModelCapacityEstimate | null;
}) {
	const t = useT();
	if (!estimate || estimate.estimatedCapacityUsd === null) {
		return (
			<div className="text-right text-[12.5px] text-muted-foreground tabular">
				—
			</div>
		);
	}

	const primary = formatQuotaUsd(estimate.estimatedCapacityUsd);
	const hasPureRange =
		estimate.pureSampleCount >= 2 &&
		estimate.pureP25Usd !== null &&
		estimate.pureP75Usd !== null;
	const pureRangeText =
		hasPureRange && estimate.pureP25Usd !== null && estimate.pureP75Usd !== null
			? `${formatQuotaUsd(estimate.pureP25Usd)} - ${formatQuotaUsd(estimate.pureP75Usd)}`
			: null;

	const content = (
		<div className="space-y-0.5 text-right tabular">
			<div className="text-[12.5px] font-medium text-foreground">{primary}</div>
			{pureRangeText ? (
				<div className="text-[10.5px] text-muted-foreground">
					{pureRangeText}
				</div>
			) : null}
		</div>
	);

	if (!hasPureRange) return content;

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<div className="cursor-help">{content}</div>
			</TooltipTrigger>
			<TooltipContent className="space-y-1 text-[11px] tabular">
				<div className="font-medium text-foreground">
					{t("quotas.value.pureRangeLabel", {
						count: estimate.pureSampleCount,
					})}
				</div>
				{estimate.pureMedianUsd !== null ? (
					<div className="flex items-center justify-between gap-4">
						<span className="text-muted-foreground">
							{t("quotas.value.pureMedianLabel")}
						</span>
						<span className="font-medium">
							{formatQuotaUsd(estimate.pureMedianUsd)}
						</span>
					</div>
				) : null}
				<div className="flex items-center justify-between gap-4">
					<span className="text-muted-foreground">
						{t("quotas.value.dist.iqr")}
					</span>
					<span className="font-medium">{pureRangeText}</span>
				</div>
			</TooltipContent>
		</Tooltip>
	);
}

function ExplicitLimitWindowsTable({
	windows,
}: {
	windows: readonly QuotaWindowCapacityEstimate[];
}) {
	const t = useT();
	if (windows.length === 0) return null;

	return (
		<div className="overflow-x-auto">
			<table className="w-full border-collapse text-left">
				<thead>
					<tr className="border-b border-border-subtle/60 text-[11px] font-medium text-muted-foreground">
						<th className="px-3 py-2">{t("quotas.value.col.window")}</th>
						<th className="px-3 py-2 text-right">
							{t("quotas.value.col.explicitLimit")}
						</th>
						<th className="px-3 py-2 text-right">
							{t("quotas.value.col.monthlyCapacity")}
						</th>
						<th className="px-3 py-2 text-right">
							{t("quotas.value.col.modelMultiplier")}
						</th>
					</tr>
				</thead>
				<tbody className="divide-y divide-border-subtle/50">
					{windows.map((win) => (
						<tr
							key={win.windowId}
							className="transition-colors hover:bg-hover/35"
						>
							<td className="px-3 py-2.5">
								<div className="flex items-center gap-2">
									<span className="text-[12.5px] font-medium text-foreground">
										{localizeQuotaWindowLabel(t, {
											id: win.windowId,
											label: win.windowLabel,
											windowMinutes: win.windowMinutes,
										})}
									</span>
									<Badge variant="subtle">
										{t("quotas.value.explicitLimitTag")}
									</Badge>
								</div>
							</td>
							<td className="px-3 py-2.5 text-right text-[12.5px] font-medium text-foreground tabular">
								{formatQuotaUsd(
									win.effectiveCapacityUsd ?? win.estimatedCapacityUsd,
								)}
							</td>
							<td className="px-3 py-2.5 text-right text-[12.5px] text-muted-foreground tabular">
								{formatQuotaUsd(win.impliedMonthlyUsd)}
							</td>
							<td className="px-3 py-2.5 text-right text-[12.5px] font-medium text-foreground tabular">
								{formatQuotaMultiplier(win.effectiveMultiplier ?? null)}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function PoolSummaryStrip({ breakdown }: { breakdown: PoolCapacityBreakdown }) {
	const t = useT();
	const items = useMemo(() => buildPoolSummaryItems(breakdown), [breakdown]);
	if (items.length === 0) return null;

	const { headerLabel: secondaryHeaderLabel } = resolveSecondaryWindowLabel(
		t,
		breakdown.secondaryWindow,
	);

	return (
		<div className="flex flex-wrap items-stretch gap-x-8 gap-y-3 rounded-xl bg-surface/40 px-4 py-3">
			{items.map((item) => {
				const label =
					item.kind === "five_hour"
						? t("quotas.value.col.fiveHourCapacity")
						: item.kind === "secondary"
							? secondaryHeaderLabel
							: localizeQuotaWindowLabel(t, {
									id: item.window.windowId,
									label: item.window.windowLabel,
									windowMinutes: item.window.windowMinutes,
								});

				return (
					<div key={item.key} className="min-w-28 space-y-0.5 tabular">
						<div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
							<span>{label}</span>
							{item.isExplicitLimit ? (
								<Badge variant="subtle">
									{t("quotas.value.explicitLimitTag")}
								</Badge>
							) : null}
						</div>
						<div className="text-[18px] font-semibold tracking-tight text-foreground">
							{formatQuotaUsd(item.capacityUsd)}
						</div>
						{item.capacityTokens !== null || item.capacityRequests !== null ? (
							<div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
								{item.capacityTokens !== null ? (
									<span>
										{t("quotas.value.actualTokens", {
											tokens: formatQuotaCompactNumber(item.capacityTokens),
										})}
									</span>
								) : null}
								{item.capacityRequests !== null ? (
									<span>
										{t("quotas.value.requestsCount", {
											count: formatQuotaCompactNumber(item.capacityRequests),
										})}
									</span>
								) : null}
							</div>
						) : item.effectiveMultiplier !== null ||
							item.impliedMonthlyUsd !== null ? (
							<div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
								{item.effectiveMultiplier !== null ? (
									<span>{formatQuotaMultiplier(item.effectiveMultiplier)}</span>
								) : null}
								{item.impliedMonthlyUsd !== null ? (
									<span>
										{t("quotas.value.monthlyEquivalent", {
											amount: formatQuotaUsd(item.impliedMonthlyUsd),
										})}
									</span>
								) : null}
							</div>
						) : null}
					</div>
				);
			})}
		</div>
	);
}

function PoolModelCapacityTable({
	breakdown,
}: {
	breakdown: PoolCapacityBreakdown;
}) {
	const t = useT();

	const hasFiveHour = breakdown.fiveHourWindow !== null;
	const secondaryWin = breakdown.secondaryWindow;
	const { badgeLabel: secondaryBadgeLabel, headerLabel: secondaryHeaderLabel } =
		resolveSecondaryWindowLabel(t, secondaryWin);

	const renderTokensRequestsCell = (row: PoolModelCapacityRow) => {
		const lines: Array<{
			key: string;
			cadenceLabel: string | null;
			est: QuotaModelCapacityEstimate;
		}> = [];
		if (row.fiveHour) {
			lines.push({
				key: "5h",
				cadenceLabel: secondaryWin ? t("quotas.value.cadence.fiveHour") : null,
				est: row.fiveHour,
			});
		}
		if (row.secondary && secondaryWin) {
			lines.push({
				key: "secondary",
				cadenceLabel: hasFiveHour ? secondaryBadgeLabel : null,
				est: row.secondary,
			});
		}
		if (lines.length === 0) {
			return <span className="text-[12px] text-muted-foreground">—</span>;
		}
		return (
			<div className="space-y-1 text-right tabular">
				{lines.map((line) => {
					const tok =
						line.est.estimatedCapacityTokens !== null
							? formatQuotaCompactNumber(line.est.estimatedCapacityTokens)
							: "—";
					const req =
						line.est.estimatedCapacityRequests !== null
							? t("quotas.value.requestsCount", {
									count: formatQuotaCompactNumber(
										line.est.estimatedCapacityRequests,
									),
								})
							: "—";
					return (
						<div
							key={line.key}
							className="flex items-center justify-end gap-2 text-[11.5px]"
						>
							{line.cadenceLabel ? (
								<span className="text-[10.5px] text-muted-foreground">
									{line.cadenceLabel}
								</span>
							) : null}
							<span className="font-medium text-foreground">{tok}</span>
							<span className="text-muted-foreground">{req}</span>
						</div>
					);
				})}
			</div>
		);
	};

	const renderSampleCyclesCell = (row: PoolModelCapacityRow) => {
		const lines: Array<{
			key: string;
			cadenceLabel: string | null;
			sampleCount: number;
			pureCount: number;
		}> = [];
		if (row.fiveHour) {
			lines.push({
				key: "5h",
				cadenceLabel: secondaryWin ? t("quotas.value.cadence.fiveHour") : null,
				sampleCount: row.fiveHour.sampleCount,
				pureCount: row.fiveHour.pureSampleCount,
			});
		}
		if (row.secondary && secondaryWin) {
			lines.push({
				key: "secondary",
				cadenceLabel: hasFiveHour ? secondaryBadgeLabel : null,
				sampleCount: row.secondary.sampleCount,
				pureCount: row.secondary.pureSampleCount,
			});
		}
		if (lines.length === 0) {
			return <span className="text-[12px] text-muted-foreground">—</span>;
		}
		return (
			<div className="space-y-1 text-right tabular">
				{lines.map((line) => (
					<div
						key={line.key}
						className="flex items-center justify-end gap-1.5 text-[11.5px]"
					>
						{line.cadenceLabel ? (
							<span className="text-[10.5px] text-muted-foreground">
								{line.cadenceLabel}
							</span>
						) : null}
						<span className="font-medium text-foreground">
							{line.sampleCount}
						</span>
						{line.pureCount > 0 ? (
							<span className="text-[10.5px] text-muted-foreground">
								{t("quotas.value.pureSampleCount", { count: line.pureCount })}
							</span>
						) : null}
					</div>
				))}
			</div>
		);
	};

	return (
		<div className="space-y-4">
			{breakdown.rows.length > 0 ? (
				<div className="overflow-x-auto">
					<table className="w-full border-collapse text-left">
						<thead>
							<tr className="border-b border-border-subtle/60 text-[11px] font-medium text-muted-foreground">
								<th className="px-3 py-2">{t("quotas.value.col.model")}</th>
								{hasFiveHour ? (
									<th className="px-3 py-2 text-right">
										{t("quotas.value.col.fiveHourCapacity")}
									</th>
								) : null}
								{secondaryWin ? (
									<th className="px-3 py-2 text-right">
										{secondaryHeaderLabel}
									</th>
								) : null}
								<th className="px-3 py-2 text-right">
									{t("quotas.value.col.tokensRequests")}
								</th>
								<th className="px-3 py-2 text-right">
									{t("quotas.value.col.modelMultiplier")}
								</th>
								<th className="px-3 py-2 text-right">
									{t("quotas.value.col.sampleCycles")}
								</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-border-subtle/50">
							{breakdown.rows.map((row) => (
								<tr
									key={row.model}
									className="transition-colors hover:bg-hover/35"
								>
									<td className="px-3 py-2.5">
										<div className="flex items-center gap-2">
											<span
												className="size-2 shrink-0 rounded-full"
												style={{ background: modelSwatchColor(row.model) }}
											/>
											<span className="text-[12.5px] font-medium text-foreground">
												{localizeQuotaModelName(t, row.model)}
											</span>
										</div>
									</td>
									{hasFiveHour ? (
										<td className="px-3 py-2.5">
											<ModelCapacityCell estimate={row.fiveHour} />
										</td>
									) : null}
									{secondaryWin ? (
										<td className="px-3 py-2.5">
											<ModelCapacityCell estimate={row.secondary} />
										</td>
									) : null}
									<td className="px-3 py-2.5">
										{renderTokensRequestsCell(row)}
									</td>
									<td className="px-3 py-2.5 text-right text-[12.5px] font-medium text-foreground tabular">
										{formatQuotaMultiplier(row.singleModelMultiplier)}
									</td>
									<td className="px-3 py-2.5">{renderSampleCyclesCell(row)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : null}

			{breakdown.explicitLimitWindows.length > 0 ? (
				<ExplicitLimitWindowsTable windows={breakdown.explicitLimitWindows} />
			) : null}

			{breakdown.subWindows.length > 0 ? (
				<div className="flex flex-wrap items-center gap-3 pt-1 text-[11.5px] text-muted-foreground tabular">
					{breakdown.subWindows.map((win) => (
						<div key={win.windowId} className="flex items-center gap-1.5">
							<span>
								{localizeQuotaWindowLabel(t, {
									id: win.windowId,
									label: win.windowLabel,
									windowMinutes: win.windowMinutes,
								})}
							</span>
							<span className="font-medium text-foreground">
								{formatQuotaUsd(
									win.effectiveCapacityUsd ?? win.estimatedCapacityUsd,
								)}
							</span>
						</div>
					))}
				</div>
			) : null}
		</div>
	);
}

export function ModelBreakdownSection({
	breakdown,
	poolScope,
	defaultOpen = false,
}: {
	breakdown: PoolCapacityBreakdown;
	poolScope?: string;
	defaultOpen?: boolean;
}) {
	const t = useT();
	const storedOpen = useAppStore((state) =>
		poolScope
			? state.quotasPage.modelBreakdownOpenByPool[poolScope]
			: undefined,
	);
	const setModelBreakdownOpen = useAppStore(
		(state) => state.setQuotasModelBreakdownOpen,
	);
	const [localOpen, setLocalOpen] = useState(defaultOpen);
	const isOpen = poolScope ? (storedOpen ?? defaultOpen) : localOpen;

	const toggleOpen = () => {
		if (poolScope) {
			setModelBreakdownOpen(poolScope, !isOpen);
		} else {
			setLocalOpen((prev) => !prev);
		}
	};

	if (breakdown.rows.length === 0 && breakdown.subWindows.length === 0) {
		return null;
	}

	return (
		<div className="space-y-3 pt-1">
			<button
				type="button"
				aria-expanded={isOpen}
				onClick={toggleOpen}
				className="flex w-full items-center justify-between gap-2 rounded-lg px-1 py-1.5 text-left transition-colors hover:bg-hover/40"
			>
				<span className="flex items-center gap-2">
					<span className="text-muted-foreground">
						{isOpen ? (
							<ChevronDown className="size-3.5" />
						) : (
							<ChevronRight className="size-3.5" />
						)}
					</span>
					<span className="text-[12.5px] font-medium text-foreground">
						{t("quotas.value.modelBreakdownTitle")}
					</span>
					{breakdown.rows.length > 0 ? (
						<Badge variant="subtle" className="tabular">
							{t("quotas.value.modelCount", {
								count: breakdown.rows.length,
							})}
						</Badge>
					) : null}
				</span>
			</button>

			{isOpen ? <PoolModelCapacityTable breakdown={breakdown} /> : null}
		</div>
	);
}

function WeeklyTrendTooltip({
	active,
	payload,
	mode,
	seriesMeta,
	localeCode,
}: {
	active?: boolean;
	payload?: Array<{ payload?: WeeklyTrendChartRow }>;
	mode: WeeklyTrendMode;
	seriesMeta: ValueTrendSeriesMeta[];
	localeCode: DateLocaleCode;
}) {
	const t = useT();
	if (!active || !payload || payload.length === 0) return null;
	const row = payload[0]?.payload;
	if (!row) return null;
	const visible = seriesMeta.filter(
		(meta) =>
			typeof row[meta.key] === "number" && Number.isFinite(row[meta.key]),
	);
	if (visible.length === 0) return null;

	return (
		<div className="min-w-48 max-w-80 rounded-xl border border-border/70 bg-popover/95 px-3 py-2.5 text-popover-foreground shadow-lg backdrop-blur-md">
			<div className="text-[11px] font-semibold text-foreground tabular">
				{formatValueHistoryTooltipDate(row.timestamp, "weekly", localeCode)}
			</div>
			<div className="mt-2 space-y-2">
				{visible.map((meta) => {
					const val = row[meta.key] as number;
					const pointMeta = row.meta?.[meta.key];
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
									{mode === "normalized"
										? formatCyclePercent(val * 100)
										: formatQuotaUsd(val)}
								</span>
							</div>
							{mode === "normalized" && pointMeta ? (
								<div className="space-y-0.5 pl-3.5 text-[10.5px] text-muted-foreground tabular">
									{pointMeta.normalizedCapacityUsd !== undefined ? (
										<div className="flex items-center justify-between gap-3">
											<span>{t("quotas.value.normalizedUsdLabel")}</span>
											<span>
												{formatQuotaUsd(pointMeta.normalizedCapacityUsd)}
											</span>
										</div>
									) : null}
									{pointMeta.rawCapacityUsd !== undefined ? (
										<div className="flex items-center justify-between gap-3">
											<span>{t("quotas.value.rawCapacityLabel")}</span>
											<span>{formatQuotaUsd(pointMeta.rawCapacityUsd)}</span>
										</div>
									) : null}
									{pointMeta.dominantModel ? (
										<div className="truncate">
											{localizeQuotaModelName(t, pointMeta.dominantModel)}
										</div>
									) : null}
								</div>
							) : null}
							{mode === "model" && pointMeta ? (
								<div className="flex items-center justify-between gap-3 pl-3.5 text-[10.5px] text-muted-foreground tabular">
									<span>
										{t("quotas.value.sampleCount", {
											count: pointMeta.sampleCount,
										})}
									</span>
									{pointMeta.usageUsd !== undefined ? (
										<span>{formatQuotaUsd(pointMeta.usageUsd)}</span>
									) : null}
								</div>
							) : null}
						</div>
					);
				})}
			</div>
		</div>
	);
}

function PoolWeeklyTrendChart({
	report,
	poolKey,
}: {
	report: QuotaProviderValueReport;
	poolKey: string | null;
}) {
	const t = useT();
	const dateLocale = useDateLocale();
	const localeCode = dateLocale.code;
	const poolScope = `${report.providerId}:${report.accountKey}:${poolKey ?? "default"}`;
	const trendState = useAppStore(
		(state) => state.quotasPage.trendByPool[poolScope],
	);
	const setPoolTrend = useAppStore((state) => state.setQuotasPoolTrend);
	const mode = trendState?.mode ?? "normalized";
	const selectedCadence = trendState?.cadence ?? null;
	const selectedModels = trendState?.models ?? null;

	const chartModel = useMemo(
		() =>
			buildWeeklyTrendChartData({
				report,
				poolKey,
				mode,
				selectedCadence,
				selectedModels,
				t,
			}),
		[report, poolKey, mode, selectedCadence, selectedModels, t],
	);

	function toggleModelPill(model: string) {
		const current =
			selectedModels === null ? chartModel.selectedModelKeys : selectedModels;
		if (current.includes(model)) {
			if (current.length <= 1) return;
			setPoolTrend(poolScope, {
				models: current.filter((item) => item !== model),
			});
		} else {
			setPoolTrend(poolScope, { models: [...current, model] });
		}
	}

	if (!chartModel.hasNormalizedData && !chartModel.hasModelData) {
		return null;
	}

	return (
		<div className="space-y-3 pt-2">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h4 className="text-[12.5px] font-medium text-foreground">
					{t("quotas.value.trendTitle")}
				</h4>
				<div className="flex flex-wrap items-center gap-2">
					{chartModel.availableCadences.length > 1 &&
					chartModel.effectiveCadence ? (
						<ToggleGroup
							type="single"
							value={chartModel.effectiveCadence}
							onValueChange={(value) => {
								if (value) {
									setPoolTrend(poolScope, {
										cadence: value as QuotaWindowCadence,
									});
								}
							}}
							size="sm"
						>
							{chartModel.availableCadences.map((cadence) => (
								<ToggleGroupItem
									key={cadence}
									value={cadence}
									className="text-[11px]"
								>
									{t(quotaCadenceLabelKey(cadence))}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
					) : null}
					<ToggleGroup
						type="single"
						value={chartModel.effectiveMode}
						onValueChange={(value) => {
							if (value === "normalized" || value === "model") {
								setPoolTrend(poolScope, { mode: value });
							}
						}}
						size="sm"
					>
						<ToggleGroupItem value="normalized" className="text-[11px]">
							{t("quotas.value.trendNormalized")}
						</ToggleGroupItem>
						<ToggleGroupItem
							value="model"
							disabled={!chartModel.hasModelData}
							className="text-[11px]"
						>
							{t("quotas.value.trendByModel")}
						</ToggleGroupItem>
					</ToggleGroup>
				</div>
			</div>

			{chartModel.effectiveMode === "model" &&
			chartModel.availableModels.length > 0 ? (
				<div className="flex flex-wrap items-center gap-1.5">
					{chartModel.availableModels.map((opt) => {
						const active = chartModel.selectedModelKeys.includes(opt.model);
						return (
							<button
								key={opt.model}
								type="button"
								onClick={() => toggleModelPill(opt.model)}
								aria-pressed={active}
								className={cn(
									"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors",
									active
										? "border-border bg-surface text-foreground"
										: "border-border-subtle/70 bg-transparent text-muted-foreground hover:bg-hover/50 hover:text-foreground",
								)}
							>
								<span
									className="size-2 shrink-0 rounded-full"
									style={{
										background: opt.color,
										opacity: active ? 1 : 0.45,
									}}
								/>
								<span>{opt.label}</span>
							</button>
						);
					})}
				</div>
			) : null}

			{chartModel.rows.length < 2 ? (
				<div className="rounded-xl border border-dashed border-border-subtle/80 bg-surface/25 px-4 py-6 text-center text-[12px] text-muted-foreground">
					{t("quotas.value.historyPending")}
				</div>
			) : (
				<div className="space-y-2">
					<div className="h-52 w-full">
						<ResponsiveContainer width="100%" height="100%">
							<LineChart
								data={chartModel.rows}
								margin={{ top: 8, right: 12, left: 0, bottom: 4 }}
							>
								<CartesianGrid
									stroke="var(--border-subtle)"
									strokeDasharray="3 3"
									vertical={false}
								/>
								{chartModel.effectiveMode === "normalized" ? (
									<ReferenceLine
										y={1}
										stroke="var(--border)"
										strokeDasharray="4 4"
									/>
								) : null}
								<XAxis
									dataKey="timestamp"
									type="number"
									domain={["dataMin", "dataMax"]}
									tickCount={Math.min(6, Math.max(2, chartModel.rows.length))}
									tickFormatter={(ts: number) =>
										formatBucketLabelFor(
											utcBucketToLocalMidnight(ts),
											chartModel.tickUnit,
											localeCode,
										)
									}
									tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
									axisLine={false}
									tickLine={false}
									minTickGap={40}
								/>
								<YAxis
									tickFormatter={(v: number) =>
										chartModel.effectiveMode === "normalized"
											? formatCyclePercent(v * 100)
											: formatQuotaUsd(v)
									}
									tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
									axisLine={false}
									tickLine={false}
									width={52}
								/>
								<RechartsTooltip
									content={
										<WeeklyTrendTooltip
											mode={chartModel.effectiveMode}
											seriesMeta={chartModel.seriesMeta}
											localeCode={localeCode}
										/>
									}
								/>
								{chartModel.seriesMeta.map((series) => (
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
						{chartModel.seriesMeta.map((series) => (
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

function CycleSessionsExpansion({
	cycle,
	modelFilter,
}: {
	cycle: QuotaValueCycleRow;
	modelFilter: string;
}) {
	const t = useT();
	const activeModel = modelFilter === "all" ? null : modelFilter;

	const query = useQuery({
		queryKey: [
			"quotaValueCycleSessions",
			cycle.providerId,
			cycle.poolKey,
			cycle.cycleStartMs,
			cycle.cycleEndMs,
			activeModel,
		],
		queryFn: ({ signal }) =>
			api.quotaValueCycleSessions(
				{
					providerId: cycle.providerId,
					poolKey: cycle.poolKey,
					startMs: cycle.cycleStartMs,
					endMs: cycle.cycleEndMs,
					model: activeModel,
				},
				{ signal },
			),
	});

	if (query.isLoading) {
		return (
			<div className="space-y-2 py-1">
				<Skeleton className="h-8 w-full rounded-lg" />
				<Skeleton className="h-8 w-full rounded-lg" />
			</div>
		);
	}

	if (query.isError) {
		return (
			<div className="py-2 text-[12px] text-destructive">
				{t("quotas.value.cycleSessionsLoadFailed")}
			</div>
		);
	}

	const sessions = query.data?.sessions ?? [];
	if (sessions.length === 0) {
		return (
			<div className="py-2 text-[12px] text-muted-foreground">
				{t("quotas.value.noCycleSessions")}
			</div>
		);
	}

	return (
		<div className="divide-y divide-border-subtle/40">
			{sessions.map((session) => {
				const sessionTo = `/sessions/${session.harness}/${encodeURIComponent(session.sessionId)}`;
				const topModels = [...session.models]
					.sort((a, b) => b.usageUsd - a.usageUsd || b.tokens - a.tokens)
					.slice(0, 3);
				return (
					<Link
						key={session.key}
						to={sessionTo}
						className="group flex flex-wrap items-center justify-between gap-3 py-2 text-[12px] transition-colors hover:text-foreground"
					>
						<div className="min-w-0 flex-1 space-y-0.5">
							<div className="flex items-center gap-1.5 font-medium text-foreground group-hover:text-primary">
								<span className="truncate">
									{session.title || session.sessionId}
								</span>
								<ArrowUpRight className="size-3.5 shrink-0 opacity-60 transition-opacity group-hover:opacity-100" />
							</div>
							{topModels.length > 0 ? (
								<div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
									{topModels.map((m) => (
										<span
											key={m.model}
											className="inline-flex items-center gap-1"
										>
											<span
												className="size-1.5 rounded-full"
												style={{ background: modelSwatchColor(m.model) }}
											/>
											<span>{localizeQuotaModelName(t, m.model)}</span>
										</span>
									))}
								</div>
							) : null}
						</div>

						<div className="flex items-center gap-4 text-[11.5px] tabular">
							<span className="text-muted-foreground">
								{formatQuotaCompactNumber(session.tokens)}
							</span>
							<span className="min-w-16 text-right font-medium text-foreground">
								{formatQuotaUsd(session.usageUsd)}
							</span>
						</div>
					</Link>
				);
			})}
		</div>
	);
}

function CycleModelMixCell({
	models,
	totalUsageUsd,
	totalTokens,
	pricedRecordRatio,
}: {
	models: readonly QuotaCycleModelUsage[];
	totalUsageUsd: number;
	totalTokens: number;
	pricedRecordRatio: number;
}) {
	const t = useT();
	const sorted = useMemo(
		() =>
			[...models].sort(
				(a, b) => b.usageUsd - a.usageUsd || b.tokens - a.tokens,
			),
		[models],
	);
	const top = sorted.slice(0, 3);
	const extraCount = Math.max(0, sorted.length - top.length);
	const hasUnpriced =
		Number.isFinite(pricedRecordRatio) && pricedRecordRatio < 0.999;
	const unpricedPercent = Math.max(
		1,
		Math.round((1 - pricedRecordRatio) * 100),
	);

	return (
		<div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
			{top.map((m) => {
				const share =
					totalUsageUsd > 0
						? Math.round((m.usageUsd / totalUsageUsd) * 100)
						: totalTokens > 0
							? Math.round((m.tokens / totalTokens) * 100)
							: 0;
				return (
					<span
						key={m.model}
						className="inline-flex items-center gap-1 text-[11.5px] text-foreground tabular"
					>
						<span
							className="size-1.5 shrink-0 rounded-full"
							style={{ background: modelSwatchColor(m.model) }}
						/>
						<span>{localizeQuotaModelName(t, m.model)}</span>
						{share > 0 ? (
							<span className="text-[10.5px] text-muted-foreground">
								{share}%
							</span>
						) : null}
					</span>
				);
			})}
			{extraCount > 0 ? (
				<span className="text-[11px] text-muted-foreground tabular">
					+{extraCount}
				</span>
			) : null}
			{hasUnpriced ? (
				<Badge variant="warning">
					{t("quotas.value.unpricedShare", { percent: unpricedPercent })}
				</Badge>
			) : null}
			{top.length === 0 && !hasUnpriced ? (
				<span className="text-[11.5px] text-muted-foreground">—</span>
			) : null}
		</div>
	);
}

export function CycleLedgerSection({
	report,
	pools,
	defaultOpen = false,
}: {
	report: QuotaProviderValueReport;
	pools: readonly QuotaPoolValueSummary[];
	defaultOpen?: boolean;
}) {
	const t = useT();
	const dateLocale = useDateLocale();
	const localeCode = dateLocale.code;

	const activeAccountKey = report.accountKey;
	const accountScope = `${report.providerId}:${activeAccountKey}`;
	const storedLedger = useAppStore(
		(state) => state.quotasPage.cycleLedgerByAccount[accountScope],
	);
	const setCycleLedger = useAppStore((state) => state.setQuotasCycleLedger);

	const isLedgerOpen = storedLedger?.isOpen ?? defaultOpen;
	const poolFilter = storedLedger?.poolFilter ?? "all";
	const cadenceFilter = storedLedger?.cadenceFilter ?? "all";
	const modelFilter = storedLedger?.modelFilter ?? "all";
	const offset = storedLedger?.offset ?? 0;
	const expandedKey = storedLedger?.expandedKey ?? null;

	const updateLedger = (patch: Partial<QuotaCycleLedgerState>) => {
		setCycleLedger(accountScope, patch);
	};

	const availableModels = useMemo(() => {
		const seen = new Map<string, number>();
		for (const win of report.windows) {
			for (const m of win.models ?? []) {
				if (m.model === "__OTHER__") continue;
				seen.set(m.model, Math.max(seen.get(m.model) ?? 0, m.totalUsageUsd));
			}
		}
		for (const pt of report.weeklyModelSeries ?? []) {
			if (pt.model === "__OTHER__") continue;
			seen.set(pt.model, Math.max(seen.get(pt.model) ?? 0, pt.usageUsd));
		}
		return Array.from(seen.entries())
			.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
			.map(([model]) => model);
	}, [report]);

	const availableCadences = useMemo(() => {
		const order: QuotaWindowCadence[] = [
			"five_hour",
			"weekly",
			"daily",
			"monthly",
		];
		const present = new Set(report.windows.map((w) => w.cadence));
		const ordered = order.filter((c) => present.has(c));
		return ordered.length > 0 ? ordered : (["five_hour", "weekly"] as const);
	}, [report.windows]);

	const query = useQuery({
		queryKey: [
			"quotaValueCycles",
			report.providerId,
			activeAccountKey,
			poolFilter,
			cadenceFilter,
			modelFilter,
			offset,
		],
		enabled: isLedgerOpen,
		queryFn: ({ signal }) =>
			api.quotaValueCycles(
				{
					providerId: report.providerId,
					accountKey: activeAccountKey || undefined,
					pool: poolFilter === "all" ? undefined : poolFilter,
					windowType: cadenceFilter === "all" ? undefined : cadenceFilter,
					model: modelFilter === "all" ? undefined : modelFilter,
					historyDays: 90,
					limit: CYCLE_PAGE_SIZE,
					offset,
				},
				{ signal },
			),
	});

	const cycles = query.data?.cycles ?? [];
	const total = query.data?.total ?? 0;
	const showPoolLabel = pools.length > 1;
	const colSpan = 5;

	return (
		<div className="space-y-3 pt-1">
			<div className="flex flex-wrap items-center justify-between gap-2.5">
				<button
					type="button"
					aria-expanded={isLedgerOpen}
					onClick={() => updateLedger({ isOpen: !isLedgerOpen })}
					className="flex items-center gap-2 rounded-lg px-1 py-1.5 text-left transition-colors hover:bg-hover/40"
				>
					<span className="text-muted-foreground">
						{isLedgerOpen ? (
							<ChevronDown className="size-3.5" />
						) : (
							<ChevronRight className="size-3.5" />
						)}
					</span>
					<span className="text-[12.5px] font-medium text-foreground">
						{t("quotas.value.ledgerTitle")}
					</span>
					{isLedgerOpen && query.data && total > 0 ? (
						<Badge variant="subtle" className="tabular">
							{t("quotas.value.sampleCount", { count: total })}
						</Badge>
					) : null}
				</button>
				{isLedgerOpen ? (
					<div className="flex flex-wrap items-center gap-2">
						{pools.length > 1 ? (
							<Select
								value={poolFilter}
								onValueChange={(value) => {
									updateLedger({
										poolFilter: value,
										offset: 0,
										expandedKey: null,
									});
								}}
							>
								<SelectTrigger size="sm" className="h-7 text-[11.5px]">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="all">
										{t("quotas.value.filter.allPools")}
									</SelectItem>
									{pools.map((pool) => (
										<SelectItem key={pool.poolKey} value={pool.poolKey}>
											{localizePoolLabel(t, pool.poolKey, pool.poolLabel)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						) : null}

						<ToggleGroup
							type="single"
							value={cadenceFilter}
							onValueChange={(value) => {
								if (value) {
									updateLedger({
										cadenceFilter: value,
										offset: 0,
										expandedKey: null,
									});
								}
							}}
							size="sm"
						>
							<ToggleGroupItem value="all" className="text-[11px]">
								{t("quotas.value.filter.allCadences")}
							</ToggleGroupItem>
							{availableCadences.map((cadence) => (
								<ToggleGroupItem
									key={cadence}
									value={cadence}
									className="text-[11px]"
								>
									{t(quotaCadenceLabelKey(cadence))}
								</ToggleGroupItem>
							))}
						</ToggleGroup>

						{availableModels.length > 0 ? (
							<Select
								value={modelFilter}
								onValueChange={(value) => {
									updateLedger({
										modelFilter: value,
										offset: 0,
										expandedKey: null,
									});
								}}
							>
								<SelectTrigger size="sm" className="h-7 max-w-48 text-[11.5px]">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="all">
										{t("quotas.value.filter.allModels")}
									</SelectItem>
									{availableModels.map((model) => (
										<SelectItem key={model} value={model}>
											{model}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						) : null}
					</div>
				) : null}
			</div>

			{isLedgerOpen ? (
				query.isLoading && !query.data ? (
					<div className="space-y-2">
						<Skeleton className="h-10 w-full rounded-lg" />
						<Skeleton className="h-10 w-full rounded-lg" />
						<Skeleton className="h-10 w-full rounded-lg" />
					</div>
				) : query.isError ? (
					<div className="rounded-xl border border-dashed border-border-subtle/80 bg-surface/25 px-4 py-5 text-center text-[12px] text-destructive">
						{t("quotas.value.cyclesLoadFailed")}
					</div>
				) : cycles.length === 0 ? (
					<div className="rounded-xl border border-dashed border-border-subtle/80 bg-surface/25 px-4 py-5 text-center text-[12px] text-muted-foreground">
						{t("quotas.value.noCycles")}
					</div>
				) : (
					<div className="space-y-2.5">
						<div className="overflow-x-auto">
							<table className="w-full border-collapse text-left">
								<thead>
									<tr className="border-b border-border-subtle/60 text-[11px] font-medium text-muted-foreground">
										<th className="px-3 py-2">
											{t("quotas.value.col.timeRange")}
										</th>
										<th className="px-3 py-2 text-right">
											{t("quotas.value.col.quotaChange")}
										</th>
										<th className="px-3 py-2 text-right">
											{t("quotas.value.col.matchedUsage")}
										</th>
										<th className="px-3 py-2">
											{t("quotas.value.col.modelMix")}
										</th>
										<th className="px-3 py-2 text-right">
											{t("quotas.value.col.impliedCapacity")}
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-border-subtle/50">
									{cycles.map((cycle) => {
										const rowKey = `${cycle.accountKey}:${cycle.windowId}:${cycle.cycleStartMs}:${cycle.cycleEndMs}`;
										const isExpanded = expandedKey === rowKey;
										return (
											<Fragment key={rowKey}>
												<tr
													onClick={() =>
														updateLedger({
															expandedKey: isExpanded ? null : rowKey,
														})
													}
													className={cn(
														"cursor-pointer transition-colors hover:bg-hover/35",
														isExpanded && "bg-surface/35",
													)}
												>
													<td className="px-3 py-2.5 align-top">
														<button
															type="button"
															aria-expanded={isExpanded}
															onClick={(e) => {
																e.stopPropagation();
																updateLedger({
																	expandedKey: isExpanded ? null : rowKey,
																});
															}}
															className="flex items-start gap-2 text-left"
														>
															<span className="mt-0.5 text-muted-foreground">
																{isExpanded ? (
																	<ChevronDown className="size-3.5" />
																) : (
																	<ChevronRight className="size-3.5" />
																)}
															</span>
															<div className="space-y-1">
																<div className="text-[12px] font-medium text-foreground tabular">
																	{formatCycleTimeRange(
																		cycle.cycleStartMs,
																		cycle.cycleEndMs,
																		localeCode,
																	)}
																</div>
																<div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted-foreground">
																	<span>
																		{localizeQuotaWindowLabel(t, {
																			id: cycle.windowId,
																			label: cycle.windowLabel,
																			windowMinutes: cycle.windowMinutes,
																		})}
																	</span>
																	{showPoolLabel ? (
																		<Badge variant="subtle">
																			{localizePoolLabel(
																				t,
																				cycle.poolKey,
																				cycle.poolLabel,
																			)}
																		</Badge>
																	) : null}
																	{!cycle.isClean ? (
																		<Badge variant="warning">
																			{t("quotas.value.cycleNonClean")}
																		</Badge>
																	) : null}
																</div>
															</div>
														</button>
													</td>
													<td className="px-3 py-2.5 text-right align-top tabular">
														<div className="text-[12px] font-medium text-foreground">
															{formatCyclePercent(cycle.startPercent)} →{" "}
															{formatCyclePercent(cycle.endPercent)}
														</div>
														<div className="mt-0.5 text-[10.5px] text-muted-foreground">
															Δ{formatCyclePercent(cycle.deltaPercent)}
														</div>
													</td>
													<td className="px-3 py-2.5 text-right align-top tabular">
														<div className="text-[12px] font-medium text-foreground">
															{formatQuotaUsd(cycle.usageUsd)}
														</div>
														<div className="mt-0.5 flex items-center justify-end gap-2 text-[10.5px] text-muted-foreground">
															<span>
																{formatQuotaCompactNumber(cycle.tokens)}
															</span>
															<span>
																{t("quotas.value.requestsCount", {
																	count: formatQuotaCompactNumber(
																		cycle.requests,
																	),
																})}
															</span>
														</div>
													</td>
													<td className="px-3 py-2.5 align-top">
														<CycleModelMixCell
															models={cycle.models}
															totalUsageUsd={cycle.usageUsd}
															totalTokens={cycle.tokens}
															pricedRecordRatio={cycle.pricedRecordRatio}
														/>
													</td>
													<td className="px-3 py-2.5 text-right align-top text-[12.5px] font-medium text-foreground tabular">
														{cycle.impliedCapacityUsd > 0
															? formatQuotaUsd(cycle.impliedCapacityUsd)
															: "—"}
													</td>
												</tr>
												{isExpanded ? (
													<tr className="bg-surface/20">
														<td colSpan={colSpan} className="px-8 py-2.5">
															<CycleSessionsExpansion
																cycle={cycle}
																modelFilter={modelFilter}
															/>
														</td>
													</tr>
												) : null}
											</Fragment>
										);
									})}
								</tbody>
							</table>
						</div>

						{total > CYCLE_PAGE_SIZE ? (
							<div className="flex items-center justify-between gap-2 pt-1 text-[11.5px] text-muted-foreground tabular">
								<span>
									{t("quotas.value.cyclesShowing", {
										from: offset + 1,
										to: Math.min(offset + cycles.length, total),
										total,
									})}
								</span>
								<div className="flex items-center gap-1.5">
									<Button
										type="button"
										variant="ghost"
										size="xs"
										disabled={offset <= 0}
										onClick={() => {
											updateLedger({
												offset: Math.max(0, offset - CYCLE_PAGE_SIZE),
												expandedKey: null,
											});
										}}
									>
										{t("quotas.value.prevPage")}
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="xs"
										disabled={offset + cycles.length >= total}
										onClick={() => {
											updateLedger({
												offset: offset + CYCLE_PAGE_SIZE,
												expandedKey: null,
											});
										}}
									>
										{t("quotas.value.nextPage")}
									</Button>
								</div>
							</div>
						) : null}
					</div>
				)
			) : null}
		</div>
	);
}

export function ProviderValueDetail({
	report,
}: {
	report: QuotaProviderValueReport;
}) {
	const t = useT();
	const pools = useMemo(() => resolveProviderPools(report), [report]);
	const accountScope = `${report.providerId}:${report.accountKey}`;
	const selectedPoolKey = useAppStore(
		(state) => state.quotasPage.selectedPoolByAccount[accountScope] ?? null,
	);
	const setSelectedPool = useAppStore((state) => state.setQuotasSelectedPool);

	const activePool = useMemo(() => {
		if (pools.length === 0) return null;
		if (selectedPoolKey) {
			const matched = pools.find((p) => p.poolKey === selectedPoolKey);
			if (matched) return matched;
		}
		return pools[0] ?? null;
	}, [pools, selectedPoolKey]);

	const activeBreakdown = useMemo(
		() =>
			activePool
				? buildPoolModelCapacityRows(activePool, report.monthlyPriceUsd)
				: null,
		[activePool, report.monthlyPriceUsd],
	);

	return (
		<div className="space-y-5 pt-2">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex items-center gap-2">
					<QuotaBrandMark
						providerId={report.providerId}
						harnessId={report.harnessId}
					/>
					<h3 className="text-[13.5px] font-semibold text-foreground">
						{report.displayName}
					</h3>
				</div>
				<div className="flex flex-wrap items-center gap-4 text-[11.5px] text-muted-foreground tabular">
					<span>
						{t("quotas.value.actualTokens", {
							tokens: formatQuotaCompactNumber(report.actualTokens),
						})}
					</span>
					<span>
						{t("quotas.value.actualRequests", {
							count: formatQuotaCompactNumber(report.actualRequests),
						})}
					</span>
				</div>
			</div>

			{pools.length > 1 && activePool ? (
				<Tabs
					value={activePool.poolKey}
					onValueChange={(value) => setSelectedPool(accountScope, value)}
				>
					<TabsList>
						{pools.map((pool) => (
							<TabsTrigger key={pool.poolKey} value={pool.poolKey}>
								{localizePoolLabel(t, pool.poolKey, pool.poolLabel)}
							</TabsTrigger>
						))}
					</TabsList>
				</Tabs>
			) : null}

			{activePool && activeBreakdown ? (
				hasPoolCapacityContent(activeBreakdown) ? (
					<>
						<PoolSummaryStrip breakdown={activeBreakdown} />
						<PoolWeeklyTrendChart
							key={activePool.poolKey}
							report={report}
							poolKey={activePool.poolKey}
						/>
						<ModelBreakdownSection
							key={`models:${activePool.poolKey}`}
							poolScope={`${accountScope}:${activePool.poolKey}`}
							breakdown={activeBreakdown}
						/>
					</>
				) : (
					<div className="rounded-xl border border-dashed border-border-subtle/80 bg-surface/25 px-4 py-6 text-center text-[12px] text-muted-foreground">
						{t("quotas.value.poolNoUsage", {
							pool: localizePoolLabel(
								t,
								activePool.poolKey,
								activePool.poolLabel,
							),
						})}
					</div>
				)
			) : (
				<div className="rounded-xl border border-dashed border-border-subtle/80 bg-surface/25 px-4 py-5 text-center text-[12px] text-muted-foreground">
					{t("quotas.value.noObservations")}
				</div>
			)}

			<CycleLedgerSection
				key={`${report.providerId}:${report.accountKey}`}
				report={report}
				pools={pools}
			/>
		</div>
	);
}

export function QuotaValueSection() {
	const t = useT();
	const periodDays = useAppStore((state) => state.quotasPage.valuePeriodDays);
	const setPeriodDays = useAppStore((state) => state.setQuotasValuePeriodDays);
	const selectedKey = useAppStore((state) => state.quotasPage.selectedValueKey);
	const setSelectedKey = useAppStore(
		(state) => state.setQuotasSelectedValueKey,
	);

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
	}, [activeReport, selectedKey, setSelectedKey]);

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
										{t("quotas.value.realizedMultiplier")}
									</div>
									<div className="text-[20px] font-semibold tracking-tight text-foreground tabular">
										{formatQuotaMultiplier(report.realizedMultiplier)}
									</div>
									<div className="text-[11px] text-muted-foreground tabular">
										{t("quotas.value.actualUsageShort", {
											amount: formatQuotaUsd(report.actualUsageUsd),
											days: report.actualPeriodDays,
										})}
									</div>
								</div>

								<div className="space-y-0.5">
									<div className="text-[11px] text-muted-foreground">
										{t("quotas.value.planMultiplier")}
									</div>
									<div className="text-[20px] font-semibold tracking-tight text-foreground tabular">
										{formatQuotaMultiplier(report.planMultiplier)}
									</div>
									<div className="text-[11px] text-muted-foreground tabular">
										{report.estimatedMonthlyCapacityUsd !== null
											? t("quotas.value.monthlyEquivalent", {
													amount: formatQuotaUsd(
														report.estimatedMonthlyCapacityUsd,
													),
												})
											: t("quotas.value.awaitingQuotaDelta")}
									</div>
								</div>
							</button>
						</article>
					);
				})}
			</div>

			{activeReport ? (
				<ProviderValueDetail
					key={`${activeReport.providerId}:${activeReport.accountKey}`}
					report={activeReport}
				/>
			) : null}
		</section>
	);
}
