import type { StatusPayload } from "@shared/types";
import { cn } from "cn";
import {
	ArrowDownToLine,
	Blocks,
	Compass,
	FolderKanban,
	Gauge,
	LayoutGrid,
	MessagesSquare,
	RotateCw,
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
import { useResolvedRange } from "~/lib/hooks";
import { type TranslationKey, useT } from "~/lib/i18n";
import { useApplyUpdate } from "~/lib/queries";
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
	{
		to: "/quotas",
		label: "nav.quotas",
		icon: Gauge,
		shortcut: "7",
	},
];

function navHref(to: string, rangeQuery: string, extraQuery?: string): string {
	const parts = [rangeQuery, extraQuery].filter(Boolean);
	return parts.length > 0 ? `${to}?${parts.join("&")}` : to;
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
	const updateState = status.update;
	const applyUpdate = useApplyUpdate();
	const hasUpdateAttention = Boolean(
		updateState?.supported &&
			(updateState.stage === "available" || updateState.stage === "ready"),
	);
	const updateSettingsHref = navHref(
		"/settings",
		rangeQuery,
		"section=updates",
	);

	const updateVersionTag = updateState?.latestVersion
		? `v${updateState.latestVersion.replace(/^v/iu, "")}`
		: "";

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
					{updateState?.supported && updateState.stage === "ready" ? (
						<div className="mb-1 flex flex-col gap-1.5 rounded-lg border border-border bg-card/85 p-2 shadow-2xs">
							<NavLink
								to={updateSettingsHref}
								className="flex items-center gap-1.5 text-[11.5px] font-medium text-foreground hover:underline"
							>
								<ArrowDownToLine className="size-3.5 shrink-0 text-primary" />
								<span className="truncate">
									{t("updates.readyVersion", {
										version: updateVersionTag,
									})}
								</span>
							</NavLink>
							<Button
								size="sm"
								className="h-7 w-full text-[11.5px]"
								disabled={applyUpdate.isPending}
								onClick={() => applyUpdate.mutate()}
							>
								{t("updates.restart")}
							</Button>
						</div>
					) : updateState?.supported && updateState.stage === "downloading" ? (
						<NavLink
							to={updateSettingsHref}
							className="mb-1 flex items-center gap-2 rounded-lg border border-border-subtle bg-card/60 px-2.5 py-1.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
						>
							<RotateCw className="size-3.5 shrink-0 animate-spin" />
							<span className="truncate tabular">
								{updateState.progress != null
									? t("updates.downloadingProgress", {
											progress: Math.round(updateState.progress),
										})
									: t("updates.downloading")}
							</span>
						</NavLink>
					) : updateState?.supported && updateState.stage === "available" ? (
						<NavLink
							to={updateSettingsHref}
							className="mb-1 flex items-center gap-2 rounded-lg border border-border-subtle bg-card/60 px-2.5 py-1.5 text-[11.5px] font-medium text-foreground transition-colors hover:bg-hover"
						>
							<span className="size-1.5 shrink-0 rounded-full bg-primary" />
							<span className="truncate">
								{t("updates.availableVersion", {
									version: updateVersionTag,
								})}
							</span>
						</NavLink>
					) : null}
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
						{hasUpdateAttention ? (
							<span className="size-1.5 shrink-0 rounded-full bg-primary" />
						) : null}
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
	const hasUpdateAttention = Boolean(
		status.update?.supported &&
			(status.update.stage === "available" || status.update.stage === "ready"),
	);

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
						"relative flex size-9 items-center justify-center rounded-lg transition-colors",
						isActive
							? "bg-rail-active text-foreground shadow-2xs"
							: "text-muted-foreground hover:bg-hover hover:text-foreground",
					)
				}
			>
				<Settings className="size-[17px]" />
				{hasUpdateAttention ? (
					<span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-primary" />
				) : null}
			</NavLink>
		</nav>
	);
}
