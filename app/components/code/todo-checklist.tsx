import type { ToolTodoItem } from "@shared/types";
import { cn } from "cn";
import { CheckCircle2, Circle, Clock, XCircle } from "lucide-react";

function TodoIcon({ status }: { status: ToolTodoItem["status"] }) {
	switch (status) {
		case "completed":
			return <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />;
		case "in_progress":
			return <Clock className="mt-0.5 size-3.5 shrink-0 text-chart-1" />;
		case "cancelled":
			return (
				<XCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/70" />
			);
		default:
			return (
				<Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/70" />
			);
	}
}

export function TodoChecklist({
	items,
	variant = "contained",
}: {
	items: ToolTodoItem[];
	variant?: "contained" | "flush";
}) {
	if (items.length === 0) return null;
	return (
		<div
			className={
				variant === "flush"
					? "space-y-1"
					: "space-y-1 rounded-xl bg-surface/65 p-1.5"
			}
		>
			{items.map((item, index) => (
				<div
					key={item.id ?? `${index}-${item.content}`}
					className="flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-[12px] transition-colors hover:bg-hover/60"
				>
					<TodoIcon status={item.status} />
					<span
						className={cn(
							"min-w-0 flex-1 leading-5",
							item.status === "completed" &&
								"text-muted-foreground line-through",
							item.status === "cancelled" && "text-muted-foreground/70",
						)}
					>
						{item.content}
					</span>
					{item.priority ? (
						<span className="shrink-0 rounded-md bg-background/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
							{item.priority}
						</span>
					) : null}
				</div>
			))}
		</div>
	);
}
