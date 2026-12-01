import { cn } from "cn";
import type { ReactNode } from "react";

export function SummaryStrip({
	items,
	columns = 4,
	className,
}: {
	items: Array<{ label: string; value: ReactNode; detail?: ReactNode }>;
	columns?: 4 | 5;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"mt-5 grid grid-cols-2 gap-x-8 gap-y-4 border-b border-border-subtle pb-5",
				columns === 5 ? "sm:grid-cols-5" : "sm:grid-cols-4",
				className,
			)}
		>
			{items.map((item) => (
				<div key={item.label} className="min-w-0">
					<div className="select-none text-[11.5px] font-medium text-muted-foreground">
						{item.label}
					</div>
					<div className="mt-1 select-text text-[22px] font-semibold leading-tight tracking-[-0.025em] text-foreground tabular">
						{item.value}
					</div>
					{item.detail ? (
						<div className="mt-0.5 select-text text-[11.5px] text-muted-foreground">
							{item.detail}
						</div>
					) : null}
				</div>
			))}
		</div>
	);
}
