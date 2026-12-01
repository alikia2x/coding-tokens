import { cn } from "cn";
import type * as React from "react";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
	return (
		<input
			type={type}
			data-slot="input"
			className={cn(
				"h-8.5 w-full min-w-0 rounded-lg border border-transparent bg-surface/85 px-3 py-1.5 text-[13px] text-foreground transition-colors outline-none selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground/80 hover:bg-surface disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45",
				"focus-visible:border-border focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-ring/20",
				"aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
				className,
			)}
			{...props}
		/>
	);
}

export { Input };
