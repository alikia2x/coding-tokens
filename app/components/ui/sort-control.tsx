import { cn } from "cn";
import {
	ArrowDown,
	ArrowDownWideNarrow,
	ArrowUp,
	ArrowUpNarrowWide,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { useT } from "~/lib/i18n";
import type { SortDirection } from "~/lib/store";

export interface SortOption<T extends string = string> {
	value: T;
	label: string;
}

export function SortControl<T extends string>({
	value,
	options,
	direction,
	onValueChange,
	onToggleDirection,
	label,
	className,
}: {
	value: T;
	options: ReadonlyArray<SortOption<T>>;
	direction: SortDirection;
	onValueChange: (value: T) => void;
	onToggleDirection: () => void;
	label?: string;
	className?: string;
}) {
	const t = useT();
	const sortByLabel = label ?? t("common.sortBy");
	const directionLabel =
		direction === "asc" ? t("common.ascending") : t("common.descending");

	return (
		<div
			className={cn(
				"flex shrink-0 select-none items-center gap-0.5 rounded-lg bg-surface/80 p-0.5",
				className,
			)}
		>
			<Select value={value} onValueChange={(next) => onValueChange(next as T)}>
				<Tooltip>
					<TooltipTrigger asChild>
						<SelectTrigger
							size="sm"
							aria-label={sortByLabel}
							className="h-7 min-w-26 gap-1.5 rounded-md border-0 bg-transparent px-2 text-[12px] shadow-none hover:bg-hover"
						>
							<SelectValue />
						</SelectTrigger>
					</TooltipTrigger>
					<TooltipContent side="bottom">{sortByLabel}</TooltipContent>
				</Tooltip>
				<SelectContent align="end">
					{options.map((option) => (
						<SelectItem key={option.value} value={option.value}>
							{option.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						onClick={onToggleDirection}
						aria-label={directionLabel}
						className="size-7 text-muted-foreground hover:text-foreground"
					>
						{direction === "asc" ? (
							<ArrowUpNarrowWide className="size-3.5" />
						) : (
							<ArrowDownWideNarrow className="size-3.5" />
						)}
					</Button>
				</TooltipTrigger>
				<TooltipContent side="bottom">{directionLabel}</TooltipContent>
			</Tooltip>
		</div>
	);
}

export function ColumnSortButton({
	label,
	active,
	direction,
	align = "right",
	onClick,
	className,
}: {
	label: string;
	active: boolean;
	direction: SortDirection;
	align?: "left" | "right";
	onClick: () => void;
	className?: string;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			className={cn(
				"inline-flex select-none items-center gap-1 whitespace-nowrap transition-colors hover:text-foreground",
				align === "right" && "ml-auto justify-self-end",
				className,
			)}
		>
			<span className={active ? "text-foreground" : undefined}>{label}</span>
			{active ? (
				direction === "asc" ? (
					<ArrowUp className="size-3 shrink-0 text-foreground" />
				) : (
					<ArrowDown className="size-3 shrink-0 text-foreground" />
				)
			) : null}
		</button>
	);
}
