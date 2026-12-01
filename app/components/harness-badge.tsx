import { harnessColor } from "@shared/colors";
import type { HarnessName } from "@shared/types";
import {
	getHarnessLabel,
	HARNESS_LABELS,
	HARNESS_SHORT_LABELS,
} from "@shared/types";
import { cn } from "cn";
import { Badge } from "~/components/ui/badge";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";

export { harnessColor };

export function HarnessDot({
	harness,
	className,
}: {
	harness: HarnessName;
	className?: string;
}) {
	return (
		<span
			aria-hidden
			className={cn("inline-block size-2 shrink-0 rounded-full", className)}
			style={{ background: harnessColor[harness] }}
		/>
	);
}

export function HarnessDotCluster({
	harnesses,
	maxVisible = 5,
	className,
}: {
	harnesses: HarnessName[];
	maxVisible?: number;
	className?: string;
}) {
	if (harnesses.length === 0) return null;
	const visible = harnesses.slice(0, maxVisible);
	const overflow = harnesses.length - visible.length;
	const labels = harnesses.map((harness) => getHarnessLabel(harness));
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span
					className={cn(
						"inline-flex items-center gap-1 rounded-full bg-surface/90 px-2 py-1 text-[10px] font-medium text-muted-foreground",
						className,
					)}
				>
					<span className="sr-only">{labels.join(", ")}</span>
					{visible.map((harness) => (
						<HarnessDot key={harness} harness={harness} className="size-2" />
					))}
					{overflow > 0 ? (
						<span className="ml-0.5 tabular">+{overflow}</span>
					) : null}
				</span>
			</TooltipTrigger>
			<TooltipContent side="top" className="max-w-64">
				<div className="flex flex-col gap-1">
					{harnesses.map((harness) => (
						<span key={harness} className="inline-flex items-center gap-1.5">
							<HarnessDot harness={harness} className="size-1.5" />
							<span>{getHarnessLabel(harness)}</span>
						</span>
					))}
				</div>
			</TooltipContent>
		</Tooltip>
	);
}

export function HarnessBadge({
	harness,
	short = false,
	className,
}: {
	harness: HarnessName;
	short?: boolean;
	className?: string;
}) {
	return (
		<Badge variant="subtle" className={cn("gap-1.5", className)}>
			<HarnessDot harness={harness} />
			{short ? HARNESS_SHORT_LABELS[harness] : HARNESS_LABELS[harness]}
		</Badge>
	);
}
