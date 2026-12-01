import type { StatusPayload } from "@shared/types";
import { getHarnessLabel } from "@shared/types";
import { cn } from "cn";
import { RotateCw, Square } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { formatNumber, formatRelativeTime } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { useCancelRefresh, useRefreshData } from "~/lib/queries";

export function RefreshButton({
	status,
	tooltipSide = "bottom",
	expanded = false,
}: {
	status: StatusPayload;
	tooltipSide?: "top" | "right" | "bottom" | "left";
	expanded?: boolean;
}) {
	const refresh = useRefreshData();
	const cancel = useCancelRefresh();
	const t = useT();
	const busy = status.indexing || refresh.isPending;
	const canCancel = Boolean(status.indexing && status.canCancel);
	const total = status.progress?.total ?? 0;
	const completed = status.progress?.completed ?? 0;
	const ratio = total > 0 ? Math.min(1, Math.max(0.06, completed / total)) : 0;
	const radius = 9.5;
	const circumference = 2 * Math.PI * radius;
	const dashOffset = circumference * (1 - ratio);

	const activeHarnessLabel = status.progress?.activeHarness
		? getHarnessLabel(status.progress.activeHarness)
		: null;

	const handleClick = () => {
		if (canCancel && !cancel.isPending) {
			cancel.mutate();
			return;
		}
		if (!busy) {
			refresh.mutate();
		}
	};

	const iconNode = busy ? (
		<span className="relative inline-flex size-4 shrink-0 items-center justify-center">
			{total > 0 ? (
				<svg
					viewBox="0 0 24 24"
					className="size-4 -rotate-90"
					aria-hidden="true"
				>
					<circle
						cx="12"
						cy="12"
						r={radius}
						fill="none"
						stroke="currentColor"
						strokeOpacity="0.18"
						strokeWidth="2.2"
					/>
					<circle
						cx="12"
						cy="12"
						r={radius}
						fill="none"
						stroke="currentColor"
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeDasharray={circumference}
						strokeDashoffset={dashOffset}
						className="transition-[stroke-dashoffset] duration-200"
					/>
				</svg>
			) : (
				<RotateCw className="size-3.5 animate-spin" />
			)}
			{canCancel ? (
				<Square className="absolute size-1.5 fill-current opacity-80" />
			) : null}
		</span>
	) : (
		<RotateCw className="size-4 shrink-0" />
	);

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					variant="ghost"
					size={expanded ? "sm" : "icon-sm"}
					aria-label={canCancel ? t("status.cancel") : t("status.refresh")}
					disabled={busy && !canCancel}
					onClick={handleClick}
					className={cn(
						"relative",
						expanded &&
							"h-8.5 w-full justify-start gap-2.5 px-2.5 text-[13px] font-normal",
						refresh.isError && !busy && "text-destructive",
						busy && "text-foreground",
					)}
				>
					{iconNode}
					{expanded ? (
						<span className="min-w-0 flex-1 truncate text-left">
							{canCancel
								? t("status.cancel")
								: busy
									? total > 0
										? `${formatNumber(completed)} / ${formatNumber(total)}`
										: t("status.refreshing")
									: t("status.refresh")}
						</span>
					) : null}
				</Button>
			</TooltipTrigger>
			<TooltipContent side={tooltipSide} className="space-y-0.5 text-[11px]">
				{busy ? (
					<>
						<div className="font-medium">
							{activeHarnessLabel
								? t("status.loadingTarget", { target: activeHarnessLabel })
								: t("status.refreshing")}
						</div>
						{total > 0 ? (
							<div className="opacity-80 tabular">
								{formatNumber(completed)} / {formatNumber(total)}
							</div>
						) : null}
						{canCancel ? (
							<div className="opacity-70">{t("status.clickToCancel")}</div>
						) : null}
					</>
				) : refresh.isError ? (
					<div>{refresh.error.message}</div>
				) : (
					<div>
						{t("status.lastIndexed")} {formatRelativeTime(status.indexedAt)}
					</div>
				)}
			</TooltipContent>
		</Tooltip>
	);
}
