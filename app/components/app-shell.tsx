import type { StatusPayload } from "@shared/types";
import { cn } from "cn";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router";
import { AppMobileNav, AppRail } from "~/components/app-rail";
import { CommandSearch } from "~/components/command-search";
import { LanguageToggle } from "~/components/language-toggle";
import { RefreshButton } from "~/components/refresh-button";
import { ThemeToggle } from "~/components/theme-toggle";
import { TimeRangePicker } from "~/components/time-range-picker";
import { useResolvedRange } from "~/lib/hooks";
import { type TranslationKey, useT } from "~/lib/i18n";
import { rangeQueryString } from "~/lib/time-range";

const NAV_EXPANDED_STORAGE_KEY = "coding-tokens:nav-expanded";

function readNavPreference(): boolean {
	try {
		const raw = window.localStorage.getItem(NAV_EXPANDED_STORAGE_KEY);
		if (raw === "false") return false;
	} catch {
		// ignore storage restrictions
	}
	return true;
}

interface TopBarSlotContextValue {
	leftTarget: HTMLDivElement | null;
	rightTarget: HTMLDivElement | null;
	registerSlot: (side: "left" | "right") => () => void;
}

const TopBarSlotContext = createContext<TopBarSlotContextValue | null>(null);

const ROUTE_TITLES: Array<{
	prefix: string;
	label: TranslationKey;
	exact?: boolean;
}> = [
	{ prefix: "/", label: "nav.overview", exact: true },
	{ prefix: "/explore", label: "nav.explore" },
	{ prefix: "/sessions", label: "common.sessions" },
	{ prefix: "/projects", label: "common.projects" },
	{ prefix: "/models", label: "common.models" },
	{ prefix: "/harnesses", label: "common.harnesses" },
	{ prefix: "/settings", label: "nav.settings" },
];

function getRouteLabel(pathname: string): TranslationKey | null {
	for (const item of ROUTE_TITLES) {
		if (
			item.exact ? pathname === item.prefix : pathname.startsWith(item.prefix)
		) {
			return item.label;
		}
	}
	return null;
}

export function TopBarSlot({
	left,
	right,
	hideDefaultLeft = false,
	hideDefaultRight = false,
	fallbackClassName,
}: {
	left?: ReactNode;
	right?: ReactNode;
	hideDefaultLeft?: boolean;
	hideDefaultRight?: boolean;
	fallbackClassName?: string;
}) {
	const ctx = useContext(TopBarSlotContext);
	const hasLeft = left !== undefined || hideDefaultLeft;
	const hasRight = right !== undefined || hideDefaultRight;
	const registerSlot = ctx?.registerSlot;

	useLayoutEffect(() => {
		if (!registerSlot || !hasLeft) return;
		return registerSlot("left");
	}, [registerSlot, hasLeft]);

	useLayoutEffect(() => {
		if (!registerSlot || !hasRight) return;
		return registerSlot("right");
	}, [registerSlot, hasRight]);

	if (!ctx) {
		if (left === undefined && right === undefined) return null;
		return (
			<div
				className={cn(
					"flex h-11 shrink-0 items-center justify-between gap-3 px-4",
					fallbackClassName,
				)}
			>
				<div className="flex min-w-0 flex-1 items-center gap-2.5">{left}</div>
				<div className="flex shrink-0 items-center gap-1.5">{right}</div>
			</div>
		);
	}

	return (
		<>
			{left !== undefined && ctx.leftTarget
				? createPortal(left, ctx.leftTarget)
				: null}
			{right !== undefined && ctx.rightTarget
				? createPortal(right, ctx.rightTarget)
				: null}
		</>
	);
}

export function AppShell({
	status,
	children,
}: {
	status: StatusPayload;
	children: ReactNode;
}) {
	const location = useLocation();
	const t = useT();
	const range = useResolvedRange();
	const rangeQuery = rangeQueryString(range);
	const isDetail = /^\/sessions\/[^/]+\/[^/]+/u.test(location.pathname);
	const isSettings = location.pathname.startsWith("/settings");
	const hasTrafficLights = status.desktopPlatform === "darwin";

	const [navExpandedPref, setNavExpandedPref] =
		useState<boolean>(readNavPreference);
	const [detailNavOverride, setDetailNavOverride] = useState(false);

	useEffect(() => {
		if (isDetail) {
			setDetailNavOverride(false);
		}
	}, [isDetail]);

	const effectiveNavExpanded = isDetail ? detailNavOverride : navExpandedPref;

	const toggleNavExpanded = useCallback(() => {
		if (isDetail) {
			setDetailNavOverride((prev) => !prev);
			return;
		}
		setNavExpandedPref((prev) => {
			const next = !prev;
			try {
				window.localStorage.setItem(NAV_EXPANDED_STORAGE_KEY, String(next));
			} catch {
				// ignore storage restrictions
			}
			return next;
		});
	}, [isDetail]);

	const [leftTarget, setLeftTarget] = useState<HTMLDivElement | null>(null);
	const [rightTarget, setRightTarget] = useState<HTMLDivElement | null>(null);
	const [customLeftCount, setCustomLeftCount] = useState(0);
	const [customRightCount, setCustomRightCount] = useState(0);

	const registerSlot = useCallback((side: "left" | "right") => {
		const setCount = side === "left" ? setCustomLeftCount : setCustomRightCount;
		setCount((prev) => prev + 1);
		return () => {
			setCount((prev) => Math.max(0, prev - 1));
		};
	}, []);

	const slotCtx = useMemo<TopBarSlotContextValue>(
		() => ({ leftTarget, rightTarget, registerSlot }),
		[leftTarget, rightTarget, registerSlot],
	);

	const routeLabel = getRouteLabel(location.pathname);
	const showDefaultLeft = customLeftCount === 0 && !isDetail;
	const showDefaultRight = customRightCount === 0 && !isDetail && !isSettings;

	return (
		<TopBarSlotContext.Provider value={slotCtx}>
			<div className="flex h-screen flex-col overflow-hidden bg-rail text-foreground">
				<header
					className={cn(
						"drag-region relative z-40 flex h-11 shrink-0 items-center gap-3 pr-4 sm:pr-6",
						hasTrafficLights ? "pl-[86px]" : "pl-4",
					)}
				>
					<div
						ref={setLeftTarget}
						id="app-topbar-left"
						className="no-drag flex min-w-0 flex-1 items-center gap-3"
					>
						{showDefaultLeft ? (
							<div className="flex min-w-0 items-center gap-2 text-[12.5px]">
								<Link
									to={rangeQuery ? `/?${rangeQuery}` : "/"}
									className="font-display shrink-0 font-semibold tracking-[-0.015em] text-foreground/90 transition-colors hover:text-foreground"
								>
									Coding Tokens
								</Link>
								{routeLabel ? (
									<>
										<span className="text-muted-foreground/45">/</span>
										<span className="truncate font-medium text-muted-foreground">
											{t(routeLabel)}
										</span>
									</>
								) : null}
							</div>
						) : null}
					</div>

					<div
						ref={setRightTarget}
						id="app-topbar-right"
						className="no-drag ml-auto flex shrink-0 items-center gap-1.5"
					>
						{showDefaultRight ? <TimeRangePicker /> : null}
					</div>

					<div className="no-drag flex items-center gap-1 md:hidden">
						<CommandSearch variant="icon" tooltipSide="bottom" />
						<RefreshButton status={status} tooltipSide="bottom" />
						<LanguageToggle tooltipSide="bottom" />
						<ThemeToggle tooltipSide="bottom" />
					</div>
				</header>

				<div className="flex min-h-0 flex-1 overflow-hidden">
					<AppRail
						status={status}
						expanded={effectiveNavExpanded}
						onToggleExpanded={toggleNavExpanded}
					/>
					<div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background md:rounded-tl-xl md:border-t md:border-l md:border-border-subtle">
						{children}
					</div>
				</div>

				<AppMobileNav status={status} />
			</div>
		</TopBarSlotContext.Provider>
	);
}
