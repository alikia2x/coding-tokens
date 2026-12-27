import type { StatusPayload } from "@shared/types";
import { cn } from "cn";
import {
	ChevronLeft,
	ChevronRight,
	PanelLeftClose,
	PanelLeftOpen,
} from "lucide-react";
import {
	createContext,
	type MouseEvent,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useNavigationType } from "react-router";
import { AppMobileNav, AppRail } from "~/components/app-rail";
import {
	CommandSearch,
	CommandSearchDialog,
} from "~/components/command-search";
import { LanguageToggle } from "~/components/language-toggle";
import { RefreshButton } from "~/components/refresh-button";
import { ThemeToggle } from "~/components/theme-toggle";
import { TimeRangePicker } from "~/components/time-range-picker";
import { Button } from "~/components/ui/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { api } from "~/lib/api";
import { useT } from "~/lib/i18n";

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
	const navigate = useNavigate();
	const navigationType = useNavigationType();
	const t = useT();
	const isDetail = /^\/sessions\/[^/]+\/[^/]+/u.test(location.pathname);
	const isSettings = location.pathname.startsWith("/settings");
	const hasTrafficLights = status.desktopPlatform === "darwin";
	const historyIdx: number =
		typeof window !== "undefined" &&
		typeof window.history.state?.idx === "number"
			? window.history.state.idx
			: 0;
	const [maxHistoryIdx, setMaxHistoryIdx] = useState<number>(historyIdx);

	useEffect(() => {
		if (navigationType === "PUSH") {
			setMaxHistoryIdx(historyIdx);
		} else {
			setMaxHistoryIdx((prev) => Math.max(prev, historyIdx));
		}
	}, [historyIdx, navigationType]);

	const canGoBack = historyIdx > 0;
	const canGoForward = historyIdx < maxHistoryIdx;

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

	useEffect(() => {
		const onToggleNav = () => toggleNavExpanded();
		window.addEventListener("coding-tokens:toggle-nav", onToggleNav);
		return () =>
			window.removeEventListener("coding-tokens:toggle-nav", onToggleNav);
	}, [toggleNavExpanded]);

	const [leftTarget, setLeftTarget] = useState<HTMLDivElement | null>(null);
	const [rightTarget, setRightTarget] = useState<HTMLDivElement | null>(null);
	const [customRightCount, setCustomRightCount] = useState(0);

	const registerSlot = useCallback((side: "left" | "right") => {
		if (side !== "right") return () => {};
		setCustomRightCount((prev) => prev + 1);
		return () => {
			setCustomRightCount((prev) => Math.max(0, prev - 1));
		};
	}, []);

	const slotCtx = useMemo<TopBarSlotContextValue>(
		() => ({ leftTarget, rightTarget, registerSlot }),
		[leftTarget, rightTarget, registerSlot],
	);

	const showDefaultRight = customRightCount === 0 && !isDetail && !isSettings;

	const nonDragSelector =
		".no-drag, button, a, input, select, textarea, [role='button'], [role='combobox'], [role='tab']";
	const lastMouseUpMaximizeAtRef = useRef(0);
	const headerPressRef = useRef<{ x: number; y: number } | null>(null);
	const lastHeaderClickRef = useRef<{
		time: number;
		x: number;
		y: number;
	} | null>(null);

	const triggerToggleMaximize = useCallback(() => {
		void api.toggleWindowMaximize().catch(() => {});
	}, []);

	const handleDragRegionMouseDownCapture = useCallback(
		(event: MouseEvent<HTMLElement>) => {
			if (event.button !== 0) return;
			const target = event.target instanceof Element ? event.target : null;
			if (target?.closest(nonDragSelector)) {
				headerPressRef.current = null;
				lastHeaderClickRef.current = null;
				return;
			}
			headerPressRef.current = { x: event.screenX, y: event.screenY };
			if (event.detail >= 2) {
				// Prevent Electrobun's document bubble-phase mousedown listener from
				// starting a window move during the second click of a double-click.
				event.stopPropagation();
				event.preventDefault();
			}
		},
		[],
	);

	const handleDragRegionMouseUp = useCallback(
		(event: MouseEvent<HTMLElement>) => {
			if (event.button !== 0) return;
			const target = event.target instanceof Element ? event.target : null;
			const press = headerPressRef.current;
			headerPressRef.current = null;
			if (target?.closest(nonDragSelector)) {
				lastHeaderClickRef.current = null;
				return;
			}
			if (
				press &&
				(Math.abs(event.screenX - press.x) > 4 ||
					Math.abs(event.screenY - press.y) > 4)
			) {
				lastHeaderClickRef.current = null;
				return;
			}
			const now = Date.now();
			const prev = lastHeaderClickRef.current;
			const isRapidSecondClick =
				event.detail === 2 ||
				(prev !== null &&
					now - prev.time <= 500 &&
					Math.abs(event.screenX - prev.x) <= 4 &&
					Math.abs(event.screenY - prev.y) <= 4);
			if (isRapidSecondClick) {
				lastHeaderClickRef.current = null;
				lastMouseUpMaximizeAtRef.current = now;
				triggerToggleMaximize();
			} else {
				lastHeaderClickRef.current = {
					time: now,
					x: event.screenX,
					y: event.screenY,
				};
			}
		},
		[triggerToggleMaximize],
	);

	const handleDragRegionDoubleClick = useCallback(
		(event: MouseEvent<HTMLElement>) => {
			if (event.button !== 0) return;
			const target = event.target instanceof Element ? event.target : null;
			if (target?.closest(nonDragSelector)) {
				return;
			}
			lastHeaderClickRef.current = null;
			const now = Date.now();
			if (now - lastMouseUpMaximizeAtRef.current < 150) {
				lastMouseUpMaximizeAtRef.current = 0;
				return;
			}
			triggerToggleMaximize();
		},
		[triggerToggleMaximize],
	);

	return (
		<TopBarSlotContext.Provider value={slotCtx}>
			<div className="flex h-screen flex-col overflow-hidden bg-rail text-foreground">
				{/* biome-ignore lint/a11y/noStaticElementInteractions: desktop window drag region double-click maximizes or restores window */}
				<header
					onMouseDownCapture={handleDragRegionMouseDownCapture}
					onMouseUp={handleDragRegionMouseUp}
					onDoubleClick={handleDragRegionDoubleClick}
					className={cn(
						"drag-region electrobun-webkit-app-region-drag relative z-30 flex h-[40px] shrink-0 select-none items-center gap-2 bg-rail pr-2.5 sm:pr-3",
						hasTrafficLights ? "pl-[86px]" : "pl-3",
					)}
				>
					<div className="flex shrink-0 items-center gap-1">
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									onClick={toggleNavExpanded}
									aria-label={t("nav.toggleSidebar")}
									aria-expanded={effectiveNavExpanded}
									className="no-drag electrobun-webkit-app-region-no-drag hidden size-7 shrink-0 text-muted-foreground hover:bg-hover hover:text-foreground md:inline-flex"
								>
									{effectiveNavExpanded ? (
										<PanelLeftClose className="size-4" />
									) : (
										<PanelLeftOpen className="size-4" />
									)}
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">
								{t("nav.toggleSidebar")}
							</TooltipContent>
						</Tooltip>
						<div className="flex shrink-0 items-center gap-0.5">
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										disabled={!canGoBack}
										onClick={() => navigate(-1)}
										aria-label={t("common.back")}
										className="no-drag electrobun-webkit-app-region-no-drag size-7 text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-30"
									>
										<ChevronLeft className="size-4" />
									</Button>
								</TooltipTrigger>
								<TooltipContent side="bottom">
									{t("common.back")}
								</TooltipContent>
							</Tooltip>
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										disabled={!canGoForward}
										onClick={() => navigate(1)}
										aria-label={t("common.forward")}
										className="no-drag electrobun-webkit-app-region-no-drag size-7 text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-30"
									>
										<ChevronRight className="size-4" />
									</Button>
								</TooltipTrigger>
								<TooltipContent side="bottom">
									{t("common.forward")}
								</TooltipContent>
							</Tooltip>
						</div>
						<span className="mx-1 h-3.5 w-px shrink-0 bg-border-subtle/80" />
					</div>

					{!hasTrafficLights && !effectiveNavExpanded && !isDetail ? (
						<span className="font-display hidden shrink-0 truncate pr-1 text-[13px] font-semibold tracking-[-0.015em] text-foreground/90 md:inline">
							Coding Tokens
						</span>
					) : null}

					<div
						ref={setLeftTarget}
						id="app-topbar-left"
						className="flex min-w-0 flex-1 items-center gap-3"
					/>

					<div
						ref={setRightTarget}
						id="app-topbar-right"
						className="ml-auto flex shrink-0 items-center gap-1.5"
					>
						{showDefaultRight ? <TimeRangePicker /> : null}
					</div>

					<div className="flex items-center gap-1 md:hidden">
						<CommandSearch variant="icon" tooltipSide="bottom" />
						<RefreshButton status={status} tooltipSide="bottom" />
						<LanguageToggle tooltipSide="bottom" />
						<ThemeToggle tooltipSide="bottom" />
					</div>
				</header>

				<div
					data-app-frame
					className={cn(
						"flex min-h-0 flex-1 flex-col overflow-hidden bg-rail transition-[padding] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] md:flex-row md:pb-2 md:pr-2",
						effectiveNavExpanded ? "md:pl-0" : "md:pl-2",
					)}
				>
					<AppRail status={status} expanded={effectiveNavExpanded} />

					<div
						data-app-sheet
						className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-t border-border-subtle/75 bg-background md:rounded-xl md:border md:border-border-subtle/80"
					>
						{children}
					</div>
				</div>

				<AppMobileNav status={status} />
				<CommandSearchDialog />
			</div>
		</TopBarSlotContext.Provider>
	);
}
