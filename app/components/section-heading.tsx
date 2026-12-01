import { cn } from "cn";
import type { ReactNode } from "react";

export function SectionHeading({
	title,
	description,
	actions,
	as = "h2",
	className,
}: {
	title: ReactNode;
	description?: ReactNode;
	actions?: ReactNode;
	as?: "h1" | "h2";
	className?: string;
}) {
	const HeadingTag = as;
	return (
		<div
			className={cn(
				"flex flex-wrap items-center justify-between gap-3",
				className,
			)}
		>
			<div className="min-w-0">
				<HeadingTag
					className={cn(
						"text-foreground",
						as === "h1"
							? "text-[22px] font-semibold tracking-[-0.025em]"
							: "text-[14px] font-semibold tracking-[-0.015em]",
					)}
				>
					{title}
				</HeadingTag>
				{description ? (
					<div
						className={cn(
							"text-muted-foreground",
							as === "h1" ? "mt-1 text-[12.5px]" : "mt-0.5 text-[12px]",
						)}
					>
						{description}
					</div>
				) : null}
			</div>
			{actions ? (
				<div className="flex shrink-0 items-center gap-2">{actions}</div>
			) : null}
		</div>
	);
}
