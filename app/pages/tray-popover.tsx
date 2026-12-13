import {
	filterVisibleAntigravityWindows,
	PROVIDER_ACCENT_COLORS,
	resolveWindowRemainingPercent,
	resolveWindowUsedPercent,
	selectMenuBarWindow,
} from "@shared/quota-display";
import type {
	DesktopPopoverAction,
	QuotaProviderId,
	QuotaProviderSnapshot,
	QuotaWindow,
	TrayResetTimeStyle,
} from "@shared/types";
import { cn } from "cn";
import {
	AlertTriangle,
	ChevronRight,
	LayoutGrid,
	RotateCw,
} from "lucide-react";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { QuotaBrandMark } from "~/components/quota-brand-mark";
import {
	formatCommandCodeSpendSummary,
	formatExtraUsageValueLocalized,
	formatQuotaPlanName,
	formatWindowAmountLocalized,
	isActiveQuotaSnapshot,
	localizeExtraUsageLabel,
	sanitizeDiagnosticDetail,
	sortQuotaSnapshots,
	sortQuotaWindows,
	type TranslateFn,
} from "~/components/quota-format";
import {
	QuotaMeterRow,
	ResetCreditsSection,
} from "~/components/quota-meter-bar";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { api } from "~/lib/api";
import { formatRelativeTime } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { useQuotas, useRefreshQuotas } from "~/lib/queries";
import { useSettings } from "~/lib/settings";
import { isMacOS } from "~/lib/use-app-shortcuts";

type PopoverTab = "overview" | QuotaProviderId;

interface PopoverOpenEventDetail {
	providerId?: QuotaProviderId | null;
	tab?: PopoverTab | null;
	mainWindowVisible?: boolean;
}

const MAX_OVERVIEW_PROVIDERS = 6;
const MAX_POPOVER_HEIGHT = 640;

const POPOVER_SHORT_LABELS: Partial<Record<QuotaProviderId, string>> = {
	claude: "Claude",
	codex: "Codex",
	gemini: "Gemini",
	copilot: "Copilot",
	cursor: "Cursor",
	antigravity: "Antigravity",
	kiro: "Kiro",
	amp: "Amp",
	kimi: "Kimi",
	zai: "Z.AI",
	minimax: "MiniMax",
	"opencode-go": "OpenCode",
	kilo: "Kilo",
	factory: "Factory",
	devin: "Devin",
	windsurf: "Windsurf",
	jetbrains: "JetBrains",
	zed: "Zed",
	commandcode: "Command",
	mimo: "MiMo",
	zenmux: "ZenMux",
	"ollama-cloud": "Ollama",
	volcengine: "Volcengine",
	alibaba: "Alibaba",
	qwencloud: "Qwen",
	openrouter: "OpenRouter",
	grok: "Grok",
	augment: "Augment",
	warp: "Warp",
};

function firePopoverAction(action: DesktopPopoverAction): void {
	void api.desktopPopoverAction(action).catch(() => {});
}

function getVisibleWindows(
	t: TranslateFn,
	snapshot: QuotaProviderSnapshot,
): QuotaWindow[] {
	const filtered = filterVisibleAntigravityWindows(snapshot);
	const sorted = sortQuotaWindows(filtered);
	const meaningful = sorted.filter((window) => {
		if (resolveWindowRemainingPercent(window) !== null) return true;
		if (window.unit?.trim().toLowerCase() === "unlimited") return true;
		return formatWindowAmountLocalized(t, window) !== null;
	});
	return meaningful.length > 0 ? meaningful : sorted;
}

function resolveInitialTab(): PopoverTab {
	if (typeof window === "undefined") return "overview";
	const params = new URLSearchParams(window.location.search);
	const provider = params.get("provider");
	if (provider && provider !== "overview") {
		return provider as QuotaProviderId;
	}
	return "overview";
}

function clampUnderlinePercent(value: number | null): number {
	if (value === null || !Number.isFinite(value) || value < 0.5) return 0;
	if (value >= 99.5) return 100;
	return value;
}

export function TrayPopoverPage() {
	const t = useT();
	const quotas = useQuotas();
	const refreshQuotas = useRefreshQuotas();
	const { settings } = useSettings();
	const [activeTab, setActiveTab] = useState<PopoverTab>(resolveInitialTab);
	const [mainWindowVisible, setMainWindowVisible] = useState(true);
	const [nowMs, setNowMs] = useState(() => Date.now());
	const [refreshingProvider, setRefreshingProvider] =
		useState<QuotaProviderId | null>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const lastReportedHeightRef = useRef<number>(0);

	const isMac = useMemo(() => isMacOS(), []);
	const showUsed = Boolean(settings.trayShowUsed);
	const resetTimeStyle: TrayResetTimeStyle =
		settings.trayResetTimeStyle ?? "countdown";
	const trayProviderWindows = settings.trayProviderWindows;

	const activeProviders = useMemo(() => {
		const providers = quotas.data?.providers ?? [];
		const configs = quotas.data?.configs ?? [];
		const configMap = new Map(configs.map((cfg) => [cfg.providerId, cfg]));
		const filtered = providers.filter((snapshot) => {
			const cfg = configMap.get(snapshot.providerId);
			if (
				cfg?.enabled === false ||
				settings.trayHiddenProviders?.includes(snapshot.providerId)
			)
				return false;
			return isActiveQuotaSnapshot(snapshot);
		});
		return sortQuotaSnapshots(filtered);
	}, [quotas.data, settings.trayHiddenProviders]);

	const visibleOverviewProviders = useMemo(
		() => activeProviders.slice(0, MAX_OVERVIEW_PROVIDERS),
		[activeProviders],
	);

	const effectiveTab: PopoverTab = useMemo(() => {
		if (activeProviders.length === 1 && activeProviders[0]) {
			return activeProviders[0].providerId;
		}
		if (
			activeTab !== "overview" &&
			!activeProviders.some((snap) => snap.providerId === activeTab)
		) {
			return "overview";
		}
		return activeTab;
	}, [activeProviders, activeTab]);

	const selectedSnapshot = useMemo(() => {
		if (effectiveTab === "overview") return null;
		return (
			activeProviders.find((snap) => snap.providerId === effectiveTab) ?? null
		);
	}, [activeProviders, effectiveTab]);

	const isRefreshing = Boolean(
		quotas.data?.refreshing || refreshQuotas.isPending,
	);

	useLayoutEffect(() => {
		const docEl = document.documentElement;
		const body = document.body;
		const rootEl = document.getElementById("root");
		const prevHtmlBg = docEl.style.background;
		const prevBodyBg = body.style.background;
		const prevBodyMinWidth = body.style.minWidth;
		const prevRootHeight = rootEl?.style.height ?? "";

		docEl.style.background = "transparent";
		body.style.background = "transparent";
		body.style.minWidth = "0px";
		if (rootEl) rootEl.style.height = "auto";

		return () => {
			docEl.style.background = prevHtmlBg;
			body.style.background = prevBodyBg;
			body.style.minWidth = prevBodyMinWidth;
			if (rootEl) rootEl.style.height = prevRootHeight;
		};
	}, []);

	useEffect(() => {
		const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
		const onWake = () => setNowMs(Date.now());
		window.addEventListener("focus", onWake);
		document.addEventListener("visibilitychange", onWake);
		return () => {
			window.clearInterval(timer);
			window.removeEventListener("focus", onWake);
			document.removeEventListener("visibilitychange", onWake);
		};
	}, []);

	useEffect(() => {
		const onPopoverOpen = (event: Event) => {
			const detail = (event as CustomEvent<PopoverOpenEventDetail>).detail;
			if (detail?.tab === "overview") {
				setActiveTab("overview");
			} else if (detail?.providerId) {
				setActiveTab(detail.providerId);
			} else if (detail?.tab) {
				setActiveTab(detail.tab);
			} else {
				setActiveTab("overview");
			}
			if (typeof detail?.mainWindowVisible === "boolean") {
				setMainWindowVisible(detail.mainWindowVisible);
			}
			lastReportedHeightRef.current = 0;
			setNowMs(Date.now());
			window.requestAnimationFrame(() => {
				const node = rootRef.current;
				if (!node) return;
				const measured = Math.min(
					MAX_POPOVER_HEIGHT,
					Math.ceil(node.scrollHeight),
				);
				if (measured > 0) {
					lastReportedHeightRef.current = measured;
					firePopoverAction({ type: "resize", height: measured });
				}
			});
		};
		window.addEventListener("coding-tokens:popover-open", onPopoverOpen);
		return () =>
			window.removeEventListener("coding-tokens:popover-open", onPopoverOpen);
	}, []);

	const handleSelectTab = useCallback((tab: PopoverTab) => {
		setActiveTab(tab);
		if (tab !== "overview") {
			firePopoverAction({ type: "select-provider", providerId: tab });
		}
	}, []);

	const handleRefreshAll = useCallback(() => {
		if (isRefreshing) return;
		setRefreshingProvider(null);
		void refreshQuotas.mutateAsync(undefined).catch(() => {});
	}, [isRefreshing, refreshQuotas]);

	const handleRefreshProvider = useCallback(
		(providerId: QuotaProviderId) => {
			if (isRefreshing) return;
			setRefreshingProvider(providerId);
			void refreshQuotas
				.mutateAsync([providerId])
				.catch(() => {})
				.finally(() => setRefreshingProvider(null));
		},
		[isRefreshing, refreshQuotas],
	);

	const handleToggleWindow = useCallback(() => {
		setMainWindowVisible((prev) => !prev);
		firePopoverAction({ type: "toggle-window" });
	}, []);

	useEffect(() => {
		const tabOrder: PopoverTab[] =
			activeProviders.length > 1
				? ["overview", ...activeProviders.map((snap) => snap.providerId)]
				: [];

		const onKeyDown = (event: KeyboardEvent) => {
			const meta = event.metaKey || event.ctrlKey;
			const key = event.key.toLowerCase();

			if (event.key === "Escape") {
				event.preventDefault();
				firePopoverAction({ type: "hide" });
				return;
			}
			if (meta && !event.altKey && !event.shiftKey && key === "r") {
				event.preventDefault();
				handleRefreshAll();
				return;
			}
			if (meta && !event.altKey && !event.shiftKey && event.key === ",") {
				event.preventDefault();
				firePopoverAction({ type: "open-tray-settings" });
				return;
			}
			if (meta && !event.altKey && !event.shiftKey && key === "q") {
				event.preventDefault();
				firePopoverAction({ type: "quit" });
				return;
			}
			if (
				!meta &&
				!event.altKey &&
				tabOrder.length > 1 &&
				(event.key === "ArrowLeft" || event.key === "ArrowRight")
			) {
				event.preventDefault();
				const currentIndex = Math.max(0, tabOrder.indexOf(effectiveTab));
				const delta = event.key === "ArrowRight" ? 1 : -1;
				const nextTab =
					tabOrder[(currentIndex + delta + tabOrder.length) % tabOrder.length];
				if (nextTab) handleSelectTab(nextTab);
			}
		};

		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [activeProviders, effectiveTab, handleRefreshAll, handleSelectTab]);

	useEffect(() => {
		const node = rootRef.current;
		if (!node) return;
		let rafId = 0;

		const reportHeight = () => {
			const measured = Math.min(
				MAX_POPOVER_HEIGHT,
				Math.ceil(node.scrollHeight),
			);
			if (measured <= 0 || measured === lastReportedHeightRef.current) return;
			lastReportedHeightRef.current = measured;
			firePopoverAction({ type: "resize", height: measured });
		};

		const scheduleReport = () => {
			if (rafId) window.cancelAnimationFrame(rafId);
			rafId = window.requestAnimationFrame(reportHeight);
		};

		scheduleReport();
		const observer = new ResizeObserver(scheduleReport);
		observer.observe(node);

		return () => {
			if (rafId) window.cancelAnimationFrame(rafId);
			observer.disconnect();
		};
	}, []);

	const shortcutPrefix = isMac ? "⌘" : "Ctrl+";

	return (
		<div
			ref={rootRef}
			className="w-full select-none overflow-hidden rounded-2xl border border-border/80 bg-popover/95 text-popover-foreground shadow-2xl backdrop-blur-xl"
		>
			{activeProviders.length > 1 ? (
				<nav
					aria-label={t("quotas.popover.overview")}
					className="flex items-stretch gap-1 overflow-x-auto border-b border-border-subtle/70 px-2 pt-2 pb-1.5 no-scrollbar"
				>
					<button
						type="button"
						onClick={() => handleSelectTab("overview")}
						aria-current={effectiveTab === "overview" ? "page" : undefined}
						className={cn(
							"flex min-w-0 shrink-0 flex-col items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition-colors",
							effectiveTab === "overview"
								? "bg-[#0A84FF] text-white"
								: "text-muted-foreground hover:bg-foreground/8 hover:text-foreground",
						)}
					>
						<LayoutGrid className="size-4 shrink-0" />
						<span className="max-w-16 truncate leading-none">
							{t("quotas.popover.overview")}
						</span>
					</button>

					{activeProviders.map((snapshot) => {
						const isSelected = effectiveTab === snapshot.providerId;
						const shortName =
							POPOVER_SHORT_LABELS[snapshot.providerId] ?? snapshot.displayName;
						const selectedWin = selectMenuBarWindow(
							snapshot,
							trayProviderWindows?.[snapshot.providerId],
							nowMs,
						);
						const rawPercent = selectedWin
							? showUsed
								? resolveWindowUsedPercent(selectedWin)
								: resolveWindowRemainingPercent(selectedWin)
							: null;
						const barWidth = clampUnderlinePercent(rawPercent);
						const accentColor =
							PROVIDER_ACCENT_COLORS[snapshot.providerId] ?? "#49A3B0";

						return (
							<button
								key={`${snapshot.providerId}:${snapshot.accountKey}`}
								type="button"
								onClick={() => handleSelectTab(snapshot.providerId)}
								aria-current={isSelected ? "page" : undefined}
								className={cn(
									"flex min-w-[54px] shrink-0 flex-col items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium transition-colors",
									isSelected
										? "bg-[#0A84FF] text-white"
										: "text-muted-foreground hover:bg-foreground/8 hover:text-foreground",
								)}
							>
								<QuotaBrandMark
									providerId={snapshot.providerId}
									harnessId={snapshot.harnessId}
									className={cn("size-4", isSelected && "text-white")}
								/>
								<span className="max-w-16 truncate leading-none">
									{shortName}
								</span>
								<span
									aria-hidden="true"
									className={cn(
										"mt-0.5 h-[2px] w-full overflow-hidden rounded-full",
										isSelected ? "bg-black/25" : "bg-foreground/15",
									)}
								>
									<span
										className="block h-full rounded-full transition-[width] duration-300"
										style={{
											width: `${barWidth}%`,
											backgroundColor: accentColor,
										}}
									/>
								</span>
							</button>
						);
					})}
				</nav>
			) : null}

			<div className="max-h-[400px] overflow-y-auto">
				{quotas.isLoading && !quotas.data ? (
					<div className="space-y-3 p-3.5">
						<Skeleton className="h-4 w-28 rounded-md" />
						<Skeleton className="h-12 w-full rounded-lg" />
						<Skeleton className="h-12 w-full rounded-lg" />
					</div>
				) : activeProviders.length === 0 ? (
					<div className="flex flex-col items-center gap-2 px-5 py-7 text-center">
						<p className="text-[13px] font-medium text-foreground">
							{t("quotas.popover.empty")}
						</p>
						<p className="text-[11.5px] leading-relaxed text-muted-foreground">
							{t("quotas.popover.emptyHint")}
						</p>
						<Button
							type="button"
							size="xs"
							variant="outline"
							className="mt-1"
							onClick={() => firePopoverAction({ type: "open-quotas" })}
						>
							{t("quotas.popover.openQuotas")}
						</Button>
					</div>
				) : effectiveTab === "overview" ? (
					<div className="divide-y divide-border-subtle/70">
						{visibleOverviewProviders.map((snapshot) => (
							<OverviewProviderSection
								key={`${snapshot.providerId}:${snapshot.accountKey}`}
								snapshot={snapshot}
								showUsed={showUsed}
								resetTimeStyle={resetTimeStyle}
								nowMs={nowMs}
								onSelect={() => handleSelectTab(snapshot.providerId)}
							/>
						))}
					</div>
				) : selectedSnapshot ? (
					<ProviderDetailSection
						snapshot={selectedSnapshot}
						showUsed={showUsed}
						resetTimeStyle={resetTimeStyle}
						nowMs={nowMs}
						refreshing={
							isRefreshing &&
							(refreshingProvider === null ||
								refreshingProvider === selectedSnapshot.providerId)
						}
						onRefresh={() => handleRefreshProvider(selectedSnapshot.providerId)}
					/>
				) : null}
			</div>

			<div className="border-t border-border-subtle/70 p-1.5">
				<PopoverActionRow
					label={t("quotas.popover.openQuotas")}
					onClick={() => firePopoverAction({ type: "open-quotas" })}
				/>
				<PopoverActionRow
					label={
						isRefreshing
							? t("quotas.popover.refreshing")
							: t("quotas.popover.refresh")
					}
					shortcut={`${shortcutPrefix}R`}
					disabled={isRefreshing}
					onClick={handleRefreshAll}
				/>
				<PopoverActionRow
					label={t("quotas.popover.menuBarSettings")}
					shortcut={`${shortcutPrefix},`}
					onClick={() => firePopoverAction({ type: "open-tray-settings" })}
				/>
				<PopoverActionRow
					label={
						mainWindowVisible
							? t("quotas.popover.hideWindow")
							: t("quotas.popover.showWindow")
					}
					onClick={handleToggleWindow}
				/>
				<div className="my-1 h-px bg-border-subtle/70" />
				<PopoverActionRow
					label={t("quotas.popover.quit")}
					shortcut={`${shortcutPrefix}Q`}
					onClick={() => firePopoverAction({ type: "quit" })}
				/>
			</div>
		</div>
	);
}

function OverviewProviderSection({
	snapshot,
	showUsed,
	resetTimeStyle,
	nowMs,
	onSelect,
}: {
	snapshot: QuotaProviderSnapshot;
	showUsed: boolean;
	resetTimeStyle: TrayResetTimeStyle;
	nowMs: number;
	onSelect: () => void;
}) {
	const t = useT();
	const planLabel = formatQuotaPlanName(snapshot.planName);
	const spendSummary = formatCommandCodeSpendSummary(t, snapshot);
	const visibleWindows = getVisibleWindows(t, snapshot);
	const updatedLabel = t("quotas.lastRefreshed", {
		time: formatRelativeTime(snapshot.fetchedAt, nowMs),
	});
	const hasResetCredits =
		(snapshot.resetCredits && snapshot.resetCredits.length > 0) ||
		(snapshot.resetCreditsCount !== null && snapshot.resetCreditsCount > 0);

	return (
		<button
			type="button"
			onClick={onSelect}
			className="block w-full px-3.5 py-3 text-left transition-colors hover:bg-foreground/[0.04]"
		>
			<div className="flex items-start justify-between gap-2.5">
				<div className="min-w-0 flex-1">
					<div className="flex min-w-0 items-center gap-2">
						<span className="truncate text-[13.5px] font-semibold text-foreground">
							{snapshot.displayName}
						</span>
					</div>
					<p className="mt-0.5 text-[11px] text-muted-foreground tabular">
						{updatedLabel}
					</p>
				</div>

				<div className="flex shrink-0 items-center gap-2 pt-0.5">
					{planLabel || spendSummary ? (
						<div className="flex flex-col items-end text-right">
							<div className="flex items-baseline gap-2">
								{planLabel ? (
									<span className="text-[11.5px] font-medium text-muted-foreground">
										{planLabel}
									</span>
								) : null}
								{spendSummary ? (
									<span className="text-[11px] text-muted-foreground tabular">
										{spendSummary}
									</span>
								) : null}
							</div>
						</div>
					) : null}
					<ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70" />
				</div>
			</div>

			<div className="mt-2.5 space-y-2.5">
				{visibleWindows.map((window) => (
					<QuotaMeterRow
						key={window.id}
						window={window}
						providerId={snapshot.providerId}
						sessionEquivalent={snapshot.sessionEquivalent}
						showUsed={showUsed}
						resetTimeStyle={resetTimeStyle}
						nowMs={nowMs}
					/>
				))}

				{hasResetCredits ? (
					<ResetCreditsSection
						resetCredits={snapshot.resetCredits}
						resetCreditsCount={snapshot.resetCreditsCount}
						nowMs={nowMs}
					/>
				) : null}
			</div>
		</button>
	);
}

function ProviderDetailSection({
	snapshot,
	showUsed,
	resetTimeStyle,
	nowMs,
	refreshing,
	onRefresh,
}: {
	snapshot: QuotaProviderSnapshot;
	showUsed: boolean;
	resetTimeStyle: TrayResetTimeStyle;
	nowMs: number;
	refreshing: boolean;
	onRefresh: () => void;
}) {
	const t = useT();
	const planLabel = formatQuotaPlanName(snapshot.planName);
	const spendSummary = formatCommandCodeSpendSummary(t, snapshot);
	const visibleWindows = getVisibleWindows(t, snapshot);
	const updatedLabel = t("quotas.lastRefreshed", {
		time: formatRelativeTime(snapshot.fetchedAt, nowMs),
	});
	const hasExtraUsage = Boolean(snapshot.extraUsage?.enabled);
	const hasResetCredits =
		(snapshot.resetCredits && snapshot.resetCredits.length > 0) ||
		(snapshot.resetCreditsCount !== null && snapshot.resetCreditsCount > 0);
	const diagnosticDetail = sanitizeDiagnosticDetail(
		snapshot.errorCode,
		snapshot.errorMessage,
	);
	const staleText =
		snapshot.errorCode || snapshot.errorMessage
			? t("quotas.hint.stale")
			: snapshot.lastValidAt
				? t("quotas.hint.staleAged", {
						time: formatRelativeTime(snapshot.lastValidAt, nowMs),
					})
				: t("quotas.hint.stale");

	return (
		<div className="space-y-3 px-3.5 py-3">
			<div className="flex items-start justify-between gap-2.5">
				<div className="min-w-0 flex-1">
					<div className="flex min-w-0 items-center gap-2">
						<QuotaBrandMark
							providerId={snapshot.providerId}
							harnessId={snapshot.harnessId}
							className="size-4 shrink-0"
						/>
						<h2 className="truncate text-[14px] font-semibold text-foreground">
							{snapshot.displayName}
						</h2>
					</div>
					<div className="mt-0.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
						<span className="tabular">{updatedLabel}</span>
						{snapshot.accountLabel ? (
							<span className="min-w-0 select-text truncate">
								{snapshot.accountLabel}
							</span>
						) : null}
					</div>
				</div>

				<div className="flex shrink-0 items-center gap-1.5">
					{planLabel || spendSummary ? (
						<div className="flex flex-col items-end text-right">
							{planLabel ? (
								<span className="text-[11.5px] font-medium text-muted-foreground">
									{planLabel}
								</span>
							) : null}
							{spendSummary ? (
								<span className="select-text text-[11px] text-muted-foreground tabular">
									{spendSummary}
								</span>
							) : null}
						</div>
					) : null}
					<button
						type="button"
						disabled={refreshing}
						onClick={onRefresh}
						aria-label={t("quotas.refreshProvider")}
						className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground disabled:opacity-50"
					>
						<RotateCw
							className={cn("size-3.5", refreshing && "animate-spin")}
						/>
					</button>
				</div>
			</div>

			<div className="space-y-3">
				{visibleWindows.map((window) => (
					<QuotaMeterRow
						key={window.id}
						window={window}
						providerId={snapshot.providerId}
						sessionEquivalent={snapshot.sessionEquivalent}
						showUsed={showUsed}
						resetTimeStyle={resetTimeStyle}
						nowMs={nowMs}
					/>
				))}

				{hasExtraUsage && snapshot.extraUsage ? (
					<div className="flex items-center justify-between gap-3 border-t border-border-subtle/60 pt-2.5 text-[11.5px]">
						<span className="min-w-0 truncate text-muted-foreground">
							{localizeExtraUsageLabel(t, snapshot.extraUsage)}
						</span>
						<span className="shrink-0 select-text font-medium text-foreground tabular">
							{formatExtraUsageValueLocalized(t, snapshot.extraUsage)}
						</span>
					</div>
				) : null}

				{hasResetCredits ? (
					<ResetCreditsSection
						resetCredits={snapshot.resetCredits}
						resetCreditsCount={snapshot.resetCreditsCount}
						nowMs={nowMs}
						bordered={!hasExtraUsage}
					/>
				) : null}

				{snapshot.stale || diagnosticDetail ? (
					<div className="flex items-start gap-1.5 border-t border-border-subtle/60 pt-2.5 text-[11px] text-warning">
						<AlertTriangle className="mt-0.5 size-3 shrink-0" />
						<span className="min-w-0 select-text leading-snug">
							{snapshot.stale ? staleText : diagnosticDetail}
						</span>
					</div>
				) : null}
			</div>
		</div>
	);
}

function PopoverActionRow({
	label,
	shortcut,
	disabled = false,
	onClick,
}: {
	label: string;
	shortcut?: string;
	disabled?: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			disabled={disabled}
			onClick={onClick}
			className="flex h-8 w-full items-center justify-between gap-3 rounded-lg px-2.5 text-[13px] text-popover-foreground transition-colors hover:bg-foreground/8 disabled:pointer-events-none disabled:opacity-50"
		>
			<span className="truncate">{label}</span>
			{shortcut ? (
				<span className="shrink-0 text-[11px] text-muted-foreground tabular">
					{shortcut}
				</span>
			) : null}
		</button>
	);
}
