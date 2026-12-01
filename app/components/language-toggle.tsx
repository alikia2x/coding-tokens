import type { AppLocale } from "@shared/types";
import { cn } from "cn";
import { Globe } from "lucide-react";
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
import { SUPPORTED_LOCALES, setAppLocale, useT } from "~/lib/i18n";
import { useSettings } from "~/lib/settings";

export function LanguageToggle({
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
	const { settings, update } = useSettings();
	const t = useT();
	const currentLocaleLabel =
		SUPPORTED_LOCALES.find((item) => item.code === settings.locale)?.label ??
		t("settings.language");

	const trigger = (
		<DropdownMenuTrigger asChild>
			<Button
				variant="ghost"
				size={expanded ? "sm" : "icon-sm"}
				aria-label={t("settings.language")}
				className={cn(
					expanded &&
						"h-8.5 w-full justify-start gap-2.5 px-2.5 text-[13px] font-normal",
				)}
			>
				<Globe className="size-4 shrink-0" />
				{expanded ? (
					<span className="min-w-0 flex-1 truncate text-left">
						{currentLocaleLabel}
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
						{t("settings.language")}
					</TooltipContent>
				</Tooltip>
			)}
			<DropdownMenuContent
				side={menuSide}
				align={menuAlign}
				sideOffset={8}
				className="w-44"
			>
				<DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
					{t("settings.language")}
				</DropdownMenuLabel>
				<DropdownMenuSeparator />
				<DropdownMenuRadioGroup
					value={settings.locale}
					onValueChange={(value) => {
						const locale = value as AppLocale;
						update({ locale });
						setAppLocale(locale);
					}}
				>
					{SUPPORTED_LOCALES.map((item) => (
						<DropdownMenuRadioItem
							key={item.code}
							value={item.code}
							className="text-[12.5px]"
						>
							{item.label}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
