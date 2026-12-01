import { cn } from "cn";
import type { ReactNode } from "react";

export function SectionHeading({
	title,
	description,
	actions,
	className,
}: {
	title: ReactNode;
	description?: ReactNode;
	actions?: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"flex flex-wrap items-center justify-between gap-3",
				className,
			)}
		>
			<div className="min-w-0">
				<h2 className="text-[14px] font-semibold tracking-[-0.015em] text-foreground">
					{title}
				</h2>
				{description ? (
					<p className="mt-0.5 text-[12px] text-muted-foreground">
						{description}
					</p>
				) : null}
			</div>
			{actions ? (
				<div className="flex shrink-0 items-center gap-2">{actions}</div>
			) : null}
		</div>
	);
}
