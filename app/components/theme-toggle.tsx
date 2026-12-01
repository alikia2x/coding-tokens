import { cn } from "cn";
import { Monitor, Moon, Sun } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { type TranslationKey, useT } from "~/lib/i18n";
import { useSettings } from "~/lib/settings";
import { type ThemeMode, useTheme } from "~/lib/theme";

const modes: Array<{
	value: ThemeMode;
	label: TranslationKey;
	icon: typeof Sun;
}> = [
	{ value: "light", label: "theme.light", icon: Sun },
	{ value: "dark", label: "theme.dark", icon: Moon },
	{ value: "system", label: "theme.system", icon: Monitor },
];

export function ThemeToggle({
	menuSide = "bottom",
	menuAlign = "end",
	tooltipSide = "bottom",
	expanded = false,
}: {
	menuSide?: "top" | "right" | "bottom" | "left";
	menuAlign?: "start" | "center" | "end";
	tooltipSide?: "top" | "right" | "bottom" | "left";
	expanded?: boolean;
}) {
	const { mode, resolved, setMode } = useTheme();
	const { update } = useSettings();
	const t = useT();
	const Icon = resolved === "dark" ? Moon : Sun;
	const activeModeLabel =
		modes.find((item) => item.value === mode)?.label ?? "settings.theme";

	const trigger = (
		<DropdownMenuTrigger asChild>
			<Button
				variant="ghost"
				size={expanded ? "sm" : "icon-sm"}
				aria-label={t("app.colorTheme")}
				className={cn(
					expanded &&
						"h-8.5 w-full justify-start gap-2.5 px-2.5 text-[13px] font-normal",
				)}
			>
				<Icon className="size-4 shrink-0" />
				{expanded ? (
					<span className="min-w-0 flex-1 truncate text-left">
						{t(activeModeLabel)}
					</span>
				) : null}
			</Button>
		</DropdownMenuTrigger>
	);

	return (
		<DropdownMenu>
			{expanded ? (
				trigger
			) : (
				<Tooltip>
					<TooltipTrigger asChild>{trigger}</TooltipTrigger>
					<TooltipContent side={tooltipSide}>
						{t("app.colorTheme")}
					</TooltipContent>
				</Tooltip>
			)}
			<DropdownMenuContent
				side={menuSide}
				align={menuAlign}
				sideOffset={8}
				className="w-40"
			>
				<DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
					{t("settings.theme")}
				</DropdownMenuLabel>
				<DropdownMenuSeparator />
				<DropdownMenuRadioGroup
					value={mode}
					onValueChange={(value) => {
						if (value === "light" || value === "dark" || value === "system") {
							setMode(value);
							update({ theme: value });
						}
					}}
				>
					{modes.map((item) => (
						<DropdownMenuRadioItem
							key={item.value}
							value={item.value}
							className="text-[12.5px]"
						>
							<item.icon className="size-3.5" />
							{t(item.label)}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
