import type { BreakdownRow } from "@shared/types";
import { Link } from "react-router";
import { ModelBrandIcon } from "~/components/model-badge";
import { formatCost, formatTokens, totalTokens } from "~/lib/format";
import { useResolvedRange } from "~/lib/hooks";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { sessionsPath } from "~/lib/time-range";

export function TopModels({
	rows,
	metric = "cost",
	onToggleMetric,
}: {
	rows: BreakdownRow[];
	metric?: "cost" | "tokens";
	onToggleMetric?: () => void;
}) {
	const range = useResolvedRange();
	const t = useT();
	const sorted = [...rows]
		.sort((left, right) =>
			metric === "tokens"
				? totalTokens(right.totals) - totalTokens(left.totals)
				: right.totals.costUsd - left.totals.costUsd,
		)
		.slice(0, 5);
	const rawMax = Math.max(
		0,
		...sorted.map((row) =>
			metric === "tokens" ? totalTokens(row.totals) : row.totals.costUsd,
		),
	);
	const max = rawMax > 0 ? rawMax : 1;
	return (
		<div>
			<div className="flex items-baseline justify-between gap-2">
				<h2 className="text-[14px] font-semibold tracking-[-0.015em]">
					{t("overview.topModels")}
				</h2>
				{onToggleMetric ? (
					<button
						type="button"
						onClick={onToggleMetric}
						className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
					>
						{metric === "tokens" ? t("chart.byTokens") : t("chart.byCost")}
					</button>
				) : (
					<span className="text-[11px] text-muted-foreground">
						{metric === "tokens" ? t("chart.byTokens") : t("chart.byCost")}
					</span>
				)}
			</div>
			<div className="mt-2.5 -mx-2 space-y-1">
				{sorted.map((row) => {
					const tokens = totalTokens(row.totals);
					const primaryValue =
						metric === "tokens"
							? formatTokens(tokens)
							: formatCost(row.totals.costUsd);
					const secondaryValue =
						metric === "tokens"
							? formatCost(row.totals.costUsd)
							: formatTokens(tokens);
					const ratio =
						metric === "tokens" ? tokens / max : row.totals.costUsd / max;
					return (
						<Link
							key={row.key}
							to={sessionsPath(range, { model: row.key })}
							className="block rounded-lg px-2 py-1.5 transition-colors hover:bg-hover/70"
						>
							<div className="flex items-center justify-between gap-2">
								<span className="flex min-w-0 items-center gap-2">
									<ModelBrandIcon model={row.label} />
									<span className="truncate text-[12px] font-medium text-foreground/90">
										{localizeLabel(t, row.label)}
									</span>
								</span>
								<span className="shrink-0 text-[12px] font-medium tabular">
									{primaryValue}
								</span>
							</div>
							<div className="mt-1.5 flex items-center gap-2.5 pl-5.5">
								<div className="h-1 flex-1 overflow-hidden rounded-full bg-muted/85">
									<div
										className="h-full rounded-full bg-chart-1 transition-[width] duration-300"
										style={{
											width: ratio > 0 ? `${Math.max(2, ratio * 100)}%` : "0%",
										}}
									/>
								</div>
								<span className="min-w-[68px] shrink-0 whitespace-nowrap text-right text-[10.5px] text-muted-foreground tabular">
									{secondaryValue}
								</span>
							</div>
						</Link>
					);
				})}
				{!sorted.length ? (
					<p className="py-6 text-center text-[12px] text-muted-foreground">
						{t("empty.models")}
					</p>
				) : null}
			</div>
		</div>
	);
}
