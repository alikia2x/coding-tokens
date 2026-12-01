import { cn } from "cn";
import { Check, ChevronDown, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useT } from "~/lib/i18n";

export interface FacetOption {
	value: string;
	label: string;
	count: number;
}

export function FacetFilter({
	label,
	options,
	values,
	onChange,
	className,
}: {
	label: string;
	options: FacetOption[];
	values: string[];
	onChange: (values: string[]) => void;
	className?: string;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const filtered = useMemo(() => {
		const term = query.trim().toLowerCase();
		if (!term) return options;
		return options.filter(
			(option) =>
				option.label.toLowerCase().includes(term) ||
				option.value.toLowerCase().includes(term),
		);
	}, [options, query]);

	function toggle(value: string): void {
		onChange(
			values.includes(value)
				? values.filter((item) => item !== value)
				: [...values, value],
		);
	}

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setQuery("");
			}}
		>
			<PopoverTrigger asChild>
				<Button
					variant="subtle"
					size="sm"
					className={cn(
						"h-8 gap-1.5 rounded-lg px-2.5 text-[12px] font-normal",
						values.length > 0 && "bg-active-surface text-foreground",
						className,
					)}
				>
					<span className="truncate">{label}</span>
					<span className="ml-auto flex shrink-0 items-center gap-1.5">
						{values.length ? (
							<span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium leading-none text-primary-foreground tabular">
								{values.length}
							</span>
						) : null}
						<ChevronDown className="size-3 text-muted-foreground" />
					</span>
				</Button>
			</PopoverTrigger>
			<PopoverContent align="start" className="w-64 p-1.5">
				{options.length > 8 ? (
					<div className="relative mb-1.5">
						<Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
						<Input
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							placeholder={t("common.filterBy", { label })}
							className="h-8 pl-8 text-[12px]"
						/>
					</div>
				) : null}
				<ScrollArea className="max-h-64" overflow="y" contentClassName="pr-1">
					<div className="space-y-0.5">
						{filtered.map((option) => {
							const checked = values.includes(option.value);
							return (
								<button
									key={option.value}
									type="button"
									onClick={() => toggle(option.value)}
									className={cn(
										"flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-hover",
										checked && "bg-surface",
									)}
								>
									<span
										className={cn(
											"grid size-3.5 shrink-0 place-items-center rounded-[4px] border transition-colors",
											checked
												? "border-primary bg-primary text-primary-foreground"
												: "border-input bg-background",
										)}
									>
										{checked ? <Check className="size-2.5" /> : null}
									</span>
									<span className="min-w-0 flex-1 truncate text-[12px]">
										{option.label}
									</span>
									<span className="text-[10.5px] text-muted-foreground tabular">
										{option.count}
									</span>
								</button>
							);
						})}
					</div>
					{!filtered.length ? (
						<p className="px-2 py-6 text-center text-[12px] text-muted-foreground">
							{t("empty.matches")}
						</p>
					) : null}
				</ScrollArea>
				<div className="mt-1.5 flex items-center justify-between rounded-lg bg-surface/65 px-2 py-1">
					<Button
						variant="ghost"
						size="xs"
						disabled={!values.length}
						onClick={() => onChange([])}
					>
						{t("common.clear")}
					</Button>
					<Button variant="ghost" size="xs" onClick={() => setOpen(false)}>
						{t("common.done")}
					</Button>
				</div>
			</PopoverContent>
		</Popover>
	);
}
