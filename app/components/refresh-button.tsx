import type { StatusPayload } from "@shared/types";
import { getHarnessLabel } from "@shared/types";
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

export function RefreshButton({ status }: { status: StatusPayload }) {
	const refresh = useRefreshData();
	const cancel = useCancelRefresh();
	const t = useT();
	const busy = status.indexing || refresh.isPending;
	const canCancel = Boolean(status.indexing && status.canCancel);
	const total = status.progress?.total ?? 0;
	const completed = status.progress?.completed ?? 0;
	const ratio = total > 0 ? Math.min(1, Math.max(0.05, completed / total)) : 0;
	const radius = 10;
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

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={canCancel ? t("status.cancel") : t("status.refresh")}
					disabled={busy && !canCancel}
					onClick={handleClick}
					className={
						refresh.isError && !busy ? "relative text-destructive" : "relative"
					}
				>
					{busy ? (
						<span className="relative inline-flex size-6 items-center justify-center">
							{total > 0 ? (
								<svg
									viewBox="0 0 24 24"
									className="size-5 -rotate-90"
									aria-hidden="true"
								>
									<circle
										cx="12"
										cy="12"
										r={radius}
										fill="none"
										stroke="currentColor"
										strokeOpacity="0.18"
										strokeWidth="2"
									/>
									<circle
										cx="12"
										cy="12"
										r={radius}
										fill="none"
										stroke="currentColor"
										strokeWidth="2"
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
								<Square className="absolute size-2 fill-current opacity-75" />
							) : null}
						</span>
					) : (
						<RotateCw />
					)}
				</Button>
			</TooltipTrigger>
			<TooltipContent className="space-y-0.5 text-[11px]">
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
