import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
	Route,
	Routes,
	useLocation,
	useNavigate,
	useNavigationType,
} from "react-router";
import { AppShell } from "~/components/app-shell";
import { KeyboardShortcutsDialog } from "~/components/keyboard-shortcuts-dialog";
import { LoadingScreen } from "~/components/loading-screen";
import { Button } from "~/components/ui/button";
import { ScrollArea, type ScrollAreaHandle } from "~/components/ui/scroll-area";
import { TooltipProvider } from "~/components/ui/tooltip";
import { useResolvedRange } from "~/lib/hooks";
import { setAppLocale, useT } from "~/lib/i18n";
import {
	usePrefetchTabs,
	useRefreshData,
	useStatus,
	useSyncStream,
} from "~/lib/queries";
import { useSettings } from "~/lib/settings";
import { useAppStore } from "~/lib/store";
import { type ThemeMode, useTheme } from "~/lib/theme";
import { useAppShortcuts } from "~/lib/use-app-shortcuts";
import { ExplorePage } from "~/pages/explore";
import { HarnessesPage } from "~/pages/harnesses";
import { ModelsPage } from "~/pages/models";
import { NotFoundPage } from "~/pages/not-found";
import { OverviewPage } from "~/pages/overview";
import { ProjectsPage } from "~/pages/projects";
import { QuotasPage } from "~/pages/quotas";
import { SessionDetailPage, SessionIdRedirect } from "~/pages/session-detail";
import { SessionsPage } from "~/pages/sessions";
import { SettingsPage } from "~/pages/settings";
import { TrayPopoverPage } from "~/pages/tray-popover";

function isAbortError(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.name === "AbortError" || /abort/iu.test(error.name))
	);
}

function TrayPopoverShell() {
	useSyncStream(true);
	return (
		<TooltipProvider>
			<TrayPopoverPage />
		</TooltipProvider>
	);
}

export function App() {
	const location = useLocation();
	const isTrayPopoverRoute = location.pathname === "/tray-popover";
	const { settings, loaded: settingsLoaded } = useSettings();
	const { setMode } = useTheme();
	const applySettingsDefaults = useAppStore(
		(state) => state.applySettingsDefaults,
	);

	useEffect(() => {
		if (!settingsLoaded) return;
		setMode(settings.theme);
		setAppLocale(settings.locale);
		applySettingsDefaults(settings);
	}, [settingsLoaded, settings, setMode, applySettingsDefaults]);

	if (isTrayPopoverRoute) {
		return <TrayPopoverShell />;
	}

	return <MainApp />;
}

function MainApp() {
	const status = useStatus();
	const queryClient = useQueryClient();
	const location = useLocation();
	const navigate = useNavigate();
	const navigationType = useNavigationType();
	const range = useResolvedRange();
	const shortcuts = useAppShortcuts({
		isDesktop: Boolean(status.data?.desktopPlatform),
	});
	const t = useT();
	const { settings, loaded: settingsLoaded, update } = useSettings();
	const { mode, setMode } = useTheme();
	const refresh = useRefreshData();
	const mutateRefresh = refresh.mutate;

	useEffect(() => {
		const order: ThemeMode[] = ["system", "light", "dark"];
		const onCycleTheme = () => {
			const idx = order.indexOf(mode);
			const next = order[(idx + 1) % order.length] ?? "system";
			setMode(next);
			update({ theme: next });
		};
		window.addEventListener("coding-tokens:cycle-theme", onCycleTheme);
		return () =>
			window.removeEventListener("coding-tokens:cycle-theme", onCycleTheme);
	}, [mode, setMode, update]);

	useEffect(() => {
		const minutes = settings.autoRefreshMinutes;
		if (!settingsLoaded || !minutes) return;
		const timer = window.setInterval(() => mutateRefresh(), minutes * 60_000);
		return () => window.clearInterval(timer);
	}, [settingsLoaded, settings.autoRefreshMinutes, mutateRefresh]);

	const handleDesktopNavigate = useCallback(
		(path: string) => {
			navigate(path);
		},
		[navigate],
	);

	useSyncStream(Boolean(status.data), handleDesktopNavigate);
	usePrefetchTabs(range, Boolean(status.data?.ready));

	const indexedAt = status.data?.indexedAt ?? null;
	const pricingVersion = status.data?.pricingVersion ?? 0;
	const dataVersion = indexedAt ? `${indexedAt}:${pricingVersion}` : null;
	const previousDataVersion = useRef<string | null | undefined>(undefined);
	const scrollRef = useRef<ScrollAreaHandle>(null);
	const previousPathname = useRef(location.pathname);
	const liveScrollByPath = useRef<Record<string, number>>({});
	const restoringTargetRef = useRef<number | null>(null);

	const isWorkspaceDetail = /^\/sessions\/[^/]+\/[^/]+/u.test(
		location.pathname,
	);
	const isSettingsRoute = location.pathname.startsWith("/settings");
	const isFullHeightRoute = isWorkspaceDetail || isSettingsRoute;
	const ready = Boolean(status.data?.ready);

	useEffect(() => {
		if (!ready || isFullHeightRoute) return;
		const viewport = scrollRef.current?.getViewport();
		if (!viewport) return;
		const onScroll = () => {
			if (restoringTargetRef.current !== null) return;
			liveScrollByPath.current[previousPathname.current] = viewport.scrollTop;
		};
		const cancelRestore = () => {
			restoringTargetRef.current = null;
		};
		viewport.addEventListener("scroll", onScroll, { passive: true });
		viewport.addEventListener("wheel", cancelRestore, { passive: true });
		viewport.addEventListener("pointerdown", cancelRestore, { passive: true });
		return () => {
			viewport.removeEventListener("scroll", onScroll);
			viewport.removeEventListener("wheel", cancelRestore);
			viewport.removeEventListener("pointerdown", cancelRestore);
		};
	}, [ready, isFullHeightRoute]);

	useLayoutEffect(() => {
		if (previousPathname.current === location.pathname) return;
		const prevPath = previousPathname.current;
		const viewport = scrollRef.current?.getViewport();
		const captured =
			liveScrollByPath.current[prevPath] ?? viewport?.scrollTop ?? 0;
		useAppStore.getState().setScrollOffset(prevPath, captured);
		previousPathname.current = location.pathname;
		if (location.hash || !viewport || isFullHeightRoute) return;

		const target =
			navigationType !== "POP"
				? (useAppStore.getState().scrollOffsets[location.pathname] ?? 0)
				: (useAppStore.getState().scrollOffsets[location.pathname] ?? 0);

		liveScrollByPath.current[location.pathname] = target;
		if (target === 0) {
			restoringTargetRef.current = null;
			viewport.scrollTop = 0;
			return;
		}

		restoringTargetRef.current = target;
		viewport.scrollTop = target;
		let attempts = 0;
		let rafId = 0;
		const retryRestore = () => {
			if (restoringTargetRef.current !== target) return;
			viewport.scrollTop = target;
			attempts += 1;
			if (Math.abs(viewport.scrollTop - target) > 2 && attempts < 8) {
				rafId = window.requestAnimationFrame(retryRestore);
			} else {
				restoringTargetRef.current = null;
			}
		};
		rafId = window.requestAnimationFrame(retryRestore);
		return () => {
			window.cancelAnimationFrame(rafId);
			restoringTargetRef.current = null;
		};
	}, [location.pathname, location.hash, navigationType, isFullHeightRoute]);

	useEffect(() => {
		if (!status.data) return;
		if (
			dataVersion &&
			previousDataVersion.current !== undefined &&
			dataVersion !== previousDataVersion.current
		) {
			void queryClient.invalidateQueries({
				predicate: (query) =>
					query.queryKey[0] !== "status" && query.queryKey[0] !== "settings",
			});
		}
		previousDataVersion.current = dataVersion;
	}, [status.data, dataVersion, queryClient]);

	const statusHasRealError = status.isError && !isAbortError(status.error);

	if (statusHasRealError && !status.data)
		return (
			<LoadingScreen
				phase="Failed"
				progress={{ completed: 0, total: 5 }}
				error={status.error.message}
				onRetry={() => void status.refetch()}
			/>
		);
	if (!status.data)
		return (
			<LoadingScreen phase="Starting" progress={{ completed: 0, total: 5 }} />
		);
	if (!status.data.ready)
		return (
			<LoadingScreen
				phase={status.data.phase}
				progress={status.data.progress}
				error={status.data.error}
				onRetry={() => {
					if (status.data?.error) mutateRefresh();
					else void status.refetch();
				}}
			/>
		);

	const routes = (
		<Routes>
			<Route path="/" element={<OverviewPage />} />
			<Route path="/explore" element={<ExplorePage />} />
			<Route path="/sessions" element={<SessionsPage />} />
			<Route path="/sessions/:sessionId" element={<SessionIdRedirect />} />
			<Route
				path="/sessions/:harness/:sessionId"
				element={<SessionDetailPage />}
			/>
			<Route path="/projects" element={<ProjectsPage />} />
			<Route path="/models" element={<ModelsPage />} />
			<Route path="/harnesses" element={<HarnessesPage />} />
			<Route path="/quotas" element={<QuotasPage />} />
			<Route path="/settings" element={<SettingsPage />} />
			<Route path="*" element={<NotFoundPage />} />
		</Routes>
	);

	const connectionLost = statusHasRealError && Boolean(status.data);

	return (
		<TooltipProvider>
			<AppShell status={status.data}>
				{connectionLost ? (
					<div
						role="status"
						aria-live="polite"
						className="flex shrink-0 items-center justify-between gap-3 border-b border-warning/25 bg-warning-surface/75 px-4 py-1.5 text-[12px] text-foreground select-none"
					>
						<div className="flex min-w-0 items-center gap-2">
							<span className="size-1.5 shrink-0 rounded-full bg-warning" />
							<span className="truncate font-medium">
								{t("status.connectionLost")}
							</span>
						</div>
						<Button
							type="button"
							variant="outline"
							size="xs"
							disabled={status.isFetching}
							onClick={() => void status.refetch()}
							className="h-6 shrink-0 px-2.5 text-[11px]"
						>
							{t("status.retryConnection")}
						</Button>
					</div>
				) : null}
				{isFullHeightRoute ? (
					<main
						key={isWorkspaceDetail ? "session-workspace" : "settings-workspace"}
						className="min-h-0 flex-1 overflow-hidden"
					>
						{routes}
					</main>
				) : (
					<ScrollArea
						ref={scrollRef}
						className="min-h-0 flex-1"
						overflow="y"
						defer={false}
					>
						<main key={location.pathname} className="page-enter">
							{routes}
						</main>
					</ScrollArea>
				)}
				<KeyboardShortcutsDialog
					open={shortcuts.helpOpen}
					onOpenChange={shortcuts.setHelpOpen}
				/>
			</AppShell>
		</TooltipProvider>
	);
}
