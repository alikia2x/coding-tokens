import type { StatusPayload } from "@shared/types";
import { cn } from "cn";
import {
	Blocks,
	ChevronsLeft,
	ChevronsRight,
	Compass,
	FolderKanban,
	LayoutGrid,
	MessagesSquare,
	Settings,
	Shapes,
} from "lucide-react";
import type { ComponentType } from "react";
import { NavLink } from "react-router";
import { CommandSearch } from "~/components/command-search";
import { LanguageToggle } from "~/components/language-toggle";
import { RefreshButton } from "~/components/refresh-button";
import { ThemeToggle } from "~/components/theme-toggle";
import { Button } from "~/components/ui/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { useResolvedRange } from "~/lib/hooks";
import { type TranslationKey, useT } from "~/lib/i18n";
import { rangeQueryString } from "~/lib/time-range";
import { isMacOS } from "~/lib/use-app-shortcuts";

export interface RailNavItem {
	to: string;
	label: TranslationKey;
	icon: ComponentType<{ className?: string }>;
	shortcut: string;
	end?: boolean;
}

export const primaryNavItems: RailNavItem[] = [
	{
		to: "/",
		label: "nav.overview",
		icon: LayoutGrid,
		shortcut: "1",
		end: true,
	},
	{
		to: "/explore",
		label: "nav.explore",
		icon: Compass,
		shortcut: "2",
	},
	{
		to: "/sessions",
		label: "common.sessions",
		icon: MessagesSquare,
		shortcut: "3",
	},
	{
		to: "/projects",
		label: "common.projects",
		icon: FolderKanban,
		shortcut: "4",
	},
	{
		to: "/models",
		label: "common.models",
		icon: Shapes,
		shortcut: "5",
	},
	{
		to: "/harnesses",
		label: "common.harnesses",
		icon: Blocks,
		shortcut: "6",
	},
];

function navHref(to: string, rangeQuery: string): string {
	return rangeQuery ? `${to}?${rangeQuery}` : to;
}

export function AppRail({
	status,
	expanded,
	onToggleExpanded,
}: {
	status: StatusPayload;
	expanded: boolean;
	onToggleExpanded: () => void;
}) {
	const t = useT();
	const range = useResolvedRange();
	const rangeQuery = rangeQueryString(range);
	const pricingError = status.pricing?.lastError;
	const modPrefix = isMacOS() ? "⌘" : "Ctrl+";

	return (
		<aside
			aria-label={t("nav.primary")}
			className={cn(
				"hidden shrink-0 flex-col justify-between overflow-hidden bg-rail py-3 text-rail-foreground transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] md:flex",
				expanded ? "w-[188px] px-2.5" : "w-[54px] items-center px-1.5",
			)}
		>
			<div className={cn("flex flex-col gap-2", !expanded && "items-center")}>
				<div
					className={cn(
						"flex items-center",
						expanded ? "justify-between px-1" : "justify-center",
					)}
				>
					{expanded ? (
						<span className="truncate px-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/75">
							{t("nav.primary")}
						</span>
					) : null}
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								onClick={onToggleExpanded}
								aria-label={t("nav.toggleSidebar")}
								aria-expanded={expanded}
								className="size-7 text-muted-foreground hover:bg-hover hover:text-foreground"
							>
								{expanded ? (
									<ChevronsLeft className="size-3.5" />
								) : (
									<ChevronsRight className="size-3.5" />
								)}
							</Button>
						</TooltipTrigger>
						<TooltipContent side="right">
							{t("nav.toggleSidebar")}
						</TooltipContent>
					</Tooltip>
				</div>

				<nav
					className={cn(
						"flex flex-col gap-1",
						!expanded && "items-center gap-1.5",
					)}
				>
					{primaryNavItems.map((item) => {
						const Icon = item.icon;
						const showPricingDot =
							item.to === "/models" && Boolean(pricingError);
						const link = (
							<NavLink
								key={item.to}
								to={navHref(item.to, rangeQuery)}
								end={item.end}
								aria-label={t(item.label)}
								className={({ isActive }) =>
									cn(
										"relative flex items-center rounded-lg transition-colors duration-150",
										expanded
											? "h-8.5 w-full gap-2.5 px-2.5 text-[13px]"
											: "size-9 justify-center",
										isActive
											? "bg-rail-active font-medium text-foreground shadow-2xs ring-1 ring-border"
											: "text-muted-foreground hover:bg-hover hover:text-foreground",
									)
								}
							>
								<Icon className="size-4 shrink-0" />
								{expanded ? (
									<span className="min-w-0 flex-1 truncate">
										{t(item.label)}
									</span>
								) : null}
								{showPricingDot ? (
									<span
										className={cn(
											"size-1.5 shrink-0 rounded-full bg-warning",
											!expanded && "absolute top-1.5 right-1.5",
										)}
										title={pricingError ?? undefined}
									/>
								) : null}
							</NavLink>
						);

						if (expanded) return link;
						return (
							<Tooltip key={item.to}>
								<TooltipTrigger asChild>{link}</TooltipTrigger>
								<TooltipContent
									side="right"
									className="flex items-center gap-2"
								>
									<span>{t(item.label)}</span>
									<kbd className="rounded bg-background/15 px-1 py-0.5 font-mono text-[10px] leading-none">
										{modPrefix}
										{item.shortcut}
									</kbd>
								</TooltipContent>
							</Tooltip>
						);
					})}
				</nav>
			</div>

			<div
				className={cn(
					"flex flex-col gap-1 pt-3",
					!expanded && "items-center gap-1.5",
				)}
			>
				<CommandSearch variant="icon" tooltipSide="right" expanded={expanded} />
				<RefreshButton
					status={status}
					tooltipSide="right"
					expanded={expanded}
				/>
				<LanguageToggle
					menuSide="right"
					menuAlign="end"
					tooltipSide="right"
					expanded={expanded}
				/>
				<ThemeToggle
					menuSide="right"
					menuAlign="end"
					tooltipSide="right"
					expanded={expanded}
				/>
				{(() => {
					const settingsLink = (
						<NavLink
							to={navHref("/settings", rangeQuery)}
							aria-label={t("nav.settings")}
							className={({ isActive }) =>
								cn(
									"flex items-center rounded-lg transition-colors duration-150",
									expanded
										? "h-8.5 w-full gap-2.5 px-2.5 text-[13px]"
										: "size-9 justify-center",
									isActive
										? "bg-rail-active font-medium text-foreground shadow-2xs ring-1 ring-border"
										: "text-muted-foreground hover:bg-hover hover:text-foreground",
								)
							}
						>
							<Settings className="size-4 shrink-0" />
							{expanded ? (
								<span className="min-w-0 flex-1 truncate">
									{t("nav.settings")}
								</span>
							) : null}
						</NavLink>
					);

					if (expanded) return settingsLink;
					return (
						<Tooltip>
							<TooltipTrigger asChild>{settingsLink}</TooltipTrigger>
							<TooltipContent side="right">{t("nav.settings")}</TooltipContent>
						</Tooltip>
					);
				})()}
			</div>
		</aside>
	);
}

export function AppMobileNav({ status }: { status: StatusPayload }) {
	const t = useT();
	const range = useResolvedRange();
	const rangeQuery = rangeQueryString(range);
	const pricingError = status.pricing?.lastError;

	return (
		<nav
			aria-label={t("nav.primary")}
			className="flex h-12 shrink-0 items-center justify-around border-t border-border-subtle bg-rail px-2 md:hidden"
		>
			{primaryNavItems.map((item) => {
				const Icon = item.icon;
				const showPricingDot = item.to === "/models" && Boolean(pricingError);
				return (
					<NavLink
						key={item.to}
						to={navHref(item.to, rangeQuery)}
						end={item.end}
						aria-label={t(item.label)}
						className={({ isActive }) =>
							cn(
								"relative flex size-9 items-center justify-center rounded-lg transition-colors",
								isActive
									? "bg-rail-active text-foreground shadow-2xs"
									: "text-muted-foreground hover:bg-hover hover:text-foreground",
							)
						}
					>
						<Icon className="size-[17px]" />
						{showPricingDot ? (
							<span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-warning" />
						) : null}
					</NavLink>
				);
			})}
			<NavLink
				to={navHref("/settings", rangeQuery)}
				aria-label={t("nav.settings")}
				className={({ isActive }) =>
					cn(
						"flex size-9 items-center justify-center rounded-lg transition-colors",
						isActive
							? "bg-rail-active text-foreground shadow-2xs"
							: "text-muted-foreground hover:bg-hover hover:text-foreground",
					)
				}
			>
				<Settings className="size-[17px]" />
			</NavLink>
		</nav>
	);
}
