import { cn } from "cn";
import type { ReactNode } from "react";

export function EmptyState({
	title,
	description,
	descriptionClassName,
	action,
	className,
}: {
	title: string;
	description?: string;
	descriptionClassName?: string;
	action?: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"flex min-h-44 flex-col items-center justify-center rounded-2xl bg-surface/65 px-6 py-10 text-center",
				className,
			)}
		>
			<p className="text-[13.5px] font-medium text-foreground">{title}</p>
			{description ? (
				<p
					className={cn(
						"mt-1.5 max-w-sm text-[12.5px] text-muted-foreground",
						descriptionClassName,
					)}
				>
					{description}
				</p>
			) : null}
			{action ? <div className="mt-4">{action}</div> : null}
		</div>
	);
}
