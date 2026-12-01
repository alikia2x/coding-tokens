import { cn } from "cn";
import type { ReactNode } from "react";

export function PageContainer({
	className,
	children,
}: {
	className?: string;
	children: ReactNode;
}) {
	return (
		<div
			className={cn(
				"mx-auto w-full max-w-[1520px] px-5 pb-20 pt-4 sm:px-8 lg:px-10",
				className,
			)}
		>
			{children}
		</div>
	);
}
