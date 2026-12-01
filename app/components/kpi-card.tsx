import { cn } from "cn";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { formatDelta } from "~/lib/format";
import { useT } from "~/lib/i18n";

export function KpiCard({
	label,
	value,
	detail,
	previous,
	className,
}: {
	label: string;
	value: ReactNode;
	detail?: ReactNode;
	previous?: { current: number; previous: number | null };
	className?: string;
}) {
	const delta = previous
		? formatDelta(previous.current, previous.previous)
		: null;
	const t = useT();
	return (
		<div
			className={cn("flex min-w-0 flex-col justify-between py-1", className)}
		>
			<div className="flex select-none items-center gap-2">
				<div className="text-[11.5px] font-medium text-muted-foreground">
					{label}
				</div>
				{delta ? (
					<span
						className={cn(
							"inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium tabular",
							delta.direction === "up"
								? "text-success"
								: "text-muted-foreground",
						)}
						title={t("metric.comparedPrevious")}
					>
						{delta.direction === "up" ? (
							<ArrowUpRight className="size-3" />
						) : delta.direction === "down" ? (
							<ArrowDownRight className="size-3" />
						) : null}
						{delta.label}
					</span>
				) : null}
			</div>
			<div className="mt-2 select-text text-[24px] font-semibold leading-none tracking-[-0.025em] text-foreground tabular">
				{value}
			</div>
			{detail ? (
				<div className="mt-2 select-text text-[11.5px] leading-4 text-muted-foreground">
					{detail}
				</div>
			) : null}
		</div>
	);
}
