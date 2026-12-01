import type { StatusPayload } from "@shared/types";
import { cn } from "cn";
import {
	Blocks,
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
import { useResolvedRange } from "~/lib/hooks";
import { type TranslationKey, useT } from "~/lib/i18n";
import { rangeQueryString } from "~/lib/time-range";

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
}: {
	status: StatusPayload;
	expanded: boolean;
}) {
	const t = useT();
	const range = useResolvedRange();
	const rangeQuery = rangeQueryString(range);
	const pricingError = status.pricing?.lastError;

	return (
		<aside
			aria-label={t("nav.primary")}
			aria-hidden={!expanded}
			inert={!expanded}
			className={cn(
				"hidden h-full shrink-0 select-none overflow-hidden bg-rail text-rail-foreground transition-[width,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] md:flex",
				expanded
					? "w-[192px] opacity-100"
					: "pointer-events-none w-0 opacity-0",
			)}
		>
			<div className="flex h-full w-[192px] shrink-0 flex-col justify-between pt-2 pb-3">
				<nav className="flex flex-col gap-1 px-2.5">
					{primaryNavItems.map((item) => {
						const Icon = item.icon;
						const showPricingDot =
							item.to === "/models" && Boolean(pricingError);
						return (
							<NavLink
								key={item.to}
								to={navHref(item.to, rangeQuery)}
								end={item.end}
								aria-label={t(item.label)}
								className={({ isActive }) =>
									cn(
										"relative flex h-8.5 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors duration-150",
										isActive
											? "bg-rail-active font-medium text-foreground shadow-2xs ring-1 ring-border"
											: "text-muted-foreground hover:bg-hover hover:text-foreground",
									)
								}
							>
								<Icon className="size-4 shrink-0" />
								<span className="min-w-0 flex-1 truncate">{t(item.label)}</span>
								{showPricingDot ? (
									<span
										className="size-1.5 shrink-0 rounded-full bg-warning"
										title={pricingError ?? undefined}
									/>
								) : null}
							</NavLink>
						);
					})}
				</nav>

				<div className="flex flex-col gap-1 px-2.5 pt-3">
					<CommandSearch variant="icon" tooltipSide="right" expanded />
					<RefreshButton status={status} tooltipSide="right" expanded />
					<LanguageToggle
						menuSide="right"
						menuAlign="end"
						tooltipSide="right"
						expanded
					/>
					<ThemeToggle
						menuSide="right"
						menuAlign="end"
						tooltipSide="right"
						expanded
					/>
					<NavLink
						to={navHref("/settings", rangeQuery)}
						aria-label={t("nav.settings")}
						className={({ isActive }) =>
							cn(
								"flex h-8.5 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors duration-150",
								isActive
									? "bg-rail-active font-medium text-foreground shadow-2xs ring-1 ring-border"
									: "text-muted-foreground hover:bg-hover hover:text-foreground",
							)
						}
					>
						<Settings className="size-4 shrink-0" />
						<span className="min-w-0 flex-1 truncate">{t("nav.settings")}</span>
					</NavLink>
				</div>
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
			className="flex h-12 shrink-0 select-none items-center justify-around border-t border-border-subtle bg-rail px-2 md:hidden"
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
