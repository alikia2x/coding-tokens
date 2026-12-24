import type { HeatmapDay } from "@shared/types";
import { Fragment, useMemo, useState } from "react";
import {
	type DateLocaleCode,
	formatDateFor,
	formatMonthShortFor,
	formatWeekdayShortFor,
	useDateLocale,
} from "~/lib/date-locale";
import { formatCost, formatNumber, formatTokens } from "~/lib/format";
import { useT } from "~/lib/i18n";

const weekdayIds = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

function monthLabel(day: HeatmapDay, code: DateLocaleCode): string {
	return formatMonthShortFor(day.start, code);
}

export function heatmapCellColor(tokens: number, maxTokens: number): string {
	if (tokens <= 0 || maxTokens <= 0) return "var(--heat-0)";
	// A square-root scale keeps low-volume days visible without turning the
	// calendar into five hard buckets. Interpolate in Cartesian oklab so mixing
	// a warm neutral (--heat-0) with blue (--heat-4) never rotates through green.
	const strength = Math.sqrt(Math.min(1, tokens / maxTokens));
	const percent = Math.max(8, Math.round(strength * 100));
	return `color-mix(in oklab, var(--heat-4) ${percent}%, var(--heat-0))`;
}

export function ContributionHeatmap({
	days,
	maxTokens,
	totals,
}: {
	days: HeatmapDay[];
	maxTokens: number;
	totals: {
		tokens: number;
		costUsd: number;
		requests: number;
		sessions: number;
	};
}) {
	const t = useT();
	const { code } = useDateLocale();
	const [hovered, setHovered] = useState<HeatmapDay | null>(null);
	const weeks = useMemo(() => {
		const chunks: HeatmapDay[][] = [];
		for (let index = 0; index < days.length; index += 7)
			chunks.push(days.slice(index, index + 7));
		return chunks;
	}, [days]);
	const labels = useMemo(() => {
		const result: Array<{ index: number; label: string }> = [];
		let previous = "";
		for (const [index, week] of weeks.entries()) {
			const first = week[0];
			if (!first) continue;
			const label = monthLabel(first, code);
			if (label !== previous && (index === 0 || index >= 2)) {
				result.push({ index, label });
				previous = label;
			}
		}
		return result;
	}, [weeks, code]);
	const weekdayLabels = useMemo(() => {
		return Array.from({ length: 7 }, (_, index) => {
			if (index % 2 !== 1) return { index, label: "" };
			const sampleStart =
				weeks.find((week) => week[index])?.[index]?.start ??
				new Date(2024, 0, 7 + index).getTime();
			return {
				index,
				label: formatWeekdayShortFor(sampleStart, code),
			};
		});
	}, [weeks, code]);
	const labelByIndex = new Map(
		labels.map((label) => [label.index, label.label]),
	);
	const streak = useMemo(() => {
		let index = days.length - 1;
		const active = (day: HeatmapDay | undefined): boolean =>
			(day?.tokens ?? 0) > 0;
		// Today is still in progress: keep yesterday's streak alive when no
		// activity has been recorded yet.
		if (!active(days[index])) index -= 1;
		let count = 0;
		while (index >= 0 && active(days[index])) {
			count += 1;
			index -= 1;
		}
		return count;
	}, [days]);

	return (
		<div>
			<div className="flex select-none flex-wrap items-center justify-between gap-2">
				<div className="flex items-baseline gap-2.5">
					<h2 className="text-[14px] font-semibold tracking-[-0.015em]">
						{t("heatmap.title")}
					</h2>
					<span className="text-[11.5px] text-muted-foreground">
						{t("heatmap.period")}
					</span>
				</div>
				<div className="flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular">
					{hovered ? (
						<>
							<span className="font-medium text-foreground">
								{formatDateFor(hovered.start, code)}
							</span>
							<span>
								{t("count.tokens", {
									count: hovered.tokens,
									formatted: formatTokens(hovered.tokens),
								})}
							</span>
							<span>
								{t("count.requests", {
									count: hovered.requests,
									formatted: formatNumber(hovered.requests),
								})}
							</span>
							<span className="font-medium text-foreground">
								{formatCost(hovered.costUsd)}
							</span>
						</>
					) : (
						<>
							<span className="font-medium text-foreground">
								{t("heatmap.streak", { count: streak })}
							</span>
							<span>
								{t("count.tokens", {
									count: totals.tokens,
									formatted: formatTokens(totals.tokens),
								})}
							</span>
							<span>
								{t("count.requests", {
									count: totals.requests,
									formatted: formatNumber(totals.requests),
								})}
							</span>
							<span>{formatCost(totals.costUsd)}</span>
							<span>
								{t("metric.peak")} {formatNumber(maxTokens)}
							</span>
						</>
					)}
				</div>
			</div>
			<div
				className="mt-3.5 grid select-none gap-[3px]"
				style={{
					gridTemplateColumns: `24px repeat(${weeks.length}, minmax(0, 1fr))`,
				}}
			>
				<span />
				{weeks.map((week, index) => (
					<div
						key={`month-${week[0]?.date ?? index}`}
						className="relative h-[14px]"
					>
						{labelByIndex.get(index) ? (
							<span className="absolute left-0 top-0 whitespace-nowrap text-[9.5px] text-muted-foreground">
								{labelByIndex.get(index)}
							</span>
						) : null}
					</div>
				))}
				{weekdayIds.map((weekday, row) => (
					<Fragment key={weekday}>
						<span className="flex items-center justify-end pr-0.5 text-[9.5px] text-muted-foreground">
							{weekdayLabels[row]?.label}
						</span>
						{weeks.map((week) => {
							const day = week[row];
							if (!day)
								return (
									<span
										key={`empty-${weekday}-${week.at(-1)?.date ?? "none"}`}
									/>
								);
							return (
								<div
									key={day.date}
									// biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-focusable heatmap day cell
									tabIndex={0}
									className="aspect-square w-full rounded-[3px] transition-[transform,box-shadow] duration-100 hover:z-10 hover:scale-115 hover:ring-1 hover:ring-foreground/60 focus-visible:z-10 focus-visible:scale-115 focus-visible:ring-1 focus-visible:ring-foreground"
									style={{
										background: heatmapCellColor(day.tokens, maxTokens),
									}}
									onMouseEnter={() => setHovered(day)}
									onMouseLeave={() => setHovered(null)}
									onFocus={() => setHovered(day)}
									onBlur={() => setHovered(null)}
									role="img"
									aria-label={`${formatDateFor(day.start, code)}: ${t("count.tokens", { count: day.tokens, formatted: formatNumber(day.tokens) })}`}
								/>
							);
						})}
					</Fragment>
				))}
			</div>
			<div className="mt-2.5 flex select-none items-center gap-2 text-[10.5px] text-muted-foreground">
				<span>{t("common.less")}</span>
				<span
					aria-hidden
					className="h-2 w-[72px] rounded-full"
					style={{
						background:
							"linear-gradient(90deg in oklab, var(--heat-0), var(--heat-4))",
					}}
				/>
				<span>{t("common.more")}</span>
			</div>
		</div>
	);
}
