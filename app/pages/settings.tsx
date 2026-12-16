import {
	type AppLocale,
	type AutoUpdateMode,
	SESSION_DETAIL_LEVELS,
	type SessionContentWidth,
} from "@shared/types";
import { cn } from "cn";
import {
	Activity,
	ArrowDownToLine,
	ArrowUpRight,
	Eye,
	Keyboard,
	Layout,
	Monitor,
	Moon,
	Palette,
	PanelTop,
	RotateCw,
	Search,
	Sliders,
	Square,
	Sun,
	X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { EmptyState } from "~/components/empty-state";
import { PricingCatalogDialog } from "~/components/pricing/pricing-catalog-dialog";
import {
	getTraySectionTitleKey,
	MenuBarSettingsPanel,
	type SettingEntry,
	useResidentTrayEntries,
} from "~/components/settings/resident-tray-section";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { api } from "~/lib/api";
import { formatDateTime, formatNumber, formatRelativeTime } from "~/lib/format";
import {
	SUPPORTED_LOCALES,
	setAppLocale,
	type TranslationKey,
	useT,
} from "~/lib/i18n";
import {
	useApplyUpdate,
	useCancelRefresh,
	useCheckForUpdate,
	useClearCodexBarHistory,
	useCodexBarImportStatus,
	useDownloadUpdate,
	useImportCodexBarHistory,
	usePricing,
	useRefreshData,
	useStatus,
} from "~/lib/queries";
import { useSettings } from "~/lib/settings";
import { useTheme } from "~/lib/theme";
import { RANGE_PRESETS } from "~/lib/time-range";
import { isMacOS, modKeyLabel, SHORTCUT_GROUPS } from "~/lib/use-app-shortcuts";

type SettingsSectionId =
	| "appearance"
	| "workspace"
	| "display"
	| "tray"
	| "shortcuts"
	| "sync"
	| "explore"
	| "updates";

const SETTINGS_SECTION_IDS = new Set<SettingsSectionId>([
	"appearance",
	"workspace",
	"display",
	"tray",
	"shortcuts",
	"sync",
	"explore",
	"updates",
]);

export function SettingsPage() {
	const { settings, update, saving } = useSettings();
	const { setMode } = useTheme();
	const status = useStatus();
	const pricing = usePricing();
	const pricingStatus = pricing.data?.status;
	const refresh = useRefreshData();
	const cancelRefresh = useCancelRefresh();
	const importCodexBar = useImportCodexBarHistory();
	const clearCodexBar = useClearCodexBarHistory();
	const checkForUpdate = useCheckForUpdate();
	const downloadUpdate = useDownloadUpdate();
	const applyUpdate = useApplyUpdate();
	const [pricingOpen, setPricingOpen] = useState(false);
	const [searchParams, setSearchParams] = useSearchParams();
	const sectionParam = searchParams.get("section");
	const initialSection: SettingsSectionId =
		sectionParam && SETTINGS_SECTION_IDS.has(sectionParam as SettingsSectionId)
			? (sectionParam as SettingsSectionId)
			: "appearance";
	const [activeNav, setActiveNav] = useState<SettingsSectionId>(initialSection);
	const [searchQuery, setSearchQuery] = useState("");
	const [confirmClearCodexBar, setConfirmClearCodexBar] = useState(false);
	const cancelClearButtonRef = useRef<HTMLButtonElement | null>(null);
	const pointerDownInsideClearConfirmRef = useRef(false);
	const t = useT();

	useEffect(() => {
		if (
			sectionParam &&
			SETTINGS_SECTION_IDS.has(sectionParam as SettingsSectionId)
		) {
			setActiveNav(sectionParam as SettingsSectionId);
			setSearchQuery("");
		}
	}, [sectionParam]);

	const desktopPlatform = status.data?.desktopPlatform;
	const showCodexBarImport = desktopPlatform
		? desktopPlatform === "darwin"
		: isMacOS();
	const codexBarStatus = useCodexBarImportStatus(showCodexBarImport);
	const traySectionTitle = t(getTraySectionTitleKey(desktopPlatform));
	const trayEntries = useResidentTrayEntries({ settings, update, t });

	const navItems: Array<{
		id: SettingsSectionId;
		label: string;
		subtitle?: string;
		keywords?: string;
		icon: ReactNode;
	}> = [
		{
			id: "appearance",
			label: t("settings.appearance"),
			icon: <Palette className="size-4" />,
		},
		{
			id: "workspace",
			label: t("settings.workspace"),
			icon: <Layout className="size-4" />,
		},
		{
			id: "display",
			label: t("settings.displayDefaults"),
			icon: <Eye className="size-4" />,
		},
		{
			id: "tray",
			label: traySectionTitle,
			subtitle: t("settings.tray.subtitle"),
			keywords:
				"tray menu bar resident quota polling 托盘 菜单栏 常驻 轮询 额度",
			icon: <PanelTop className="size-4" />,
		},
		{
			id: "shortcuts",
			label: t("settings.shortcuts"),
			subtitle: t("settings.shortcutsHint"),
			icon: <Keyboard className="size-4" />,
		},
		{
			id: "sync",
			label: t("settings.syncAndLive"),
			icon: <Activity className="size-4" />,
		},
		{
			id: "explore",
			label: t("settings.exploreAndPricing"),
			icon: <Sliders className="size-4" />,
		},
		{
			id: "updates",
			label: t("updates.section"),
			keywords: "updates version auto update 自动更新 版本",
			icon: <ArrowDownToLine className="size-4" />,
		},
	];

	const concurrencyValue =
		settings.syncConcurrency === undefined ||
		settings.syncConcurrency === "auto"
			? "auto"
			: String(settings.syncConcurrency);

	const isIndexing = Boolean(status.data?.indexing);
	const canCancel = Boolean(status.data?.indexing && status.data?.canCancel);
	const hasImportedCodexBar = (codexBarStatus.data?.totalPoints ?? 0) > 0;
	const codexBarBusy = importCodexBar.isPending || clearCodexBar.isPending;
	const codexBarSummary =
		codexBarStatus.data && codexBarStatus.data.totalPoints > 0
			? t("quotas.codexBarImportedSummary", {
					points: formatNumber(codexBarStatus.data.totalPoints),
					providers: formatNumber(codexBarStatus.data.providerCount),
				})
			: undefined;
	const codexBarError = importCodexBar.isError
		? importCodexBar.error.message || t("quotas.importFailed")
		: clearCodexBar.isError
			? clearCodexBar.error.message || t("quotas.clearCodexBarFailed")
			: codexBarStatus.isError
				? codexBarStatus.error.message || t("quotas.codexBarStatusFailed")
				: null;

	useEffect(() => {
		if ((!hasImportedCodexBar || codexBarBusy) && confirmClearCodexBar) {
			setConfirmClearCodexBar(false);
		}
	}, [hasImportedCodexBar, codexBarBusy, confirmClearCodexBar]);

	useEffect(() => {
		if (!confirmClearCodexBar) return;
		cancelClearButtonRef.current?.focus();
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				setConfirmClearCodexBar(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [confirmClearCodexBar]);
	const codexBarDescription = codexBarError ?? codexBarSummary;
	const codexBarActionStatus = importCodexBar.isPending
		? t("quotas.importingCodexBar")
		: clearCodexBar.isPending
			? t("quotas.clearingCodexBar")
			: importCodexBar.isSuccess
				? importCodexBar.data.inserted === 0 &&
					importCodexBar.data.duplicates > 0
					? t("quotas.importUpToDate")
					: t("quotas.imported", {
							count: formatNumber(importCodexBar.data.inserted),
						})
				: clearCodexBar.isSuccess
					? t("quotas.codexBarCleared", {
							count: formatNumber(clearCodexBar.data.deletedPoints),
						})
					: null;
	const updateState = status.data?.update;
	const appVersion =
		updateState?.currentVersion ?? status.data?.appVersion ?? "0.0.0";
	const updateStage = updateState?.stage ?? "disabled";
	const releaseUrl =
		updateState?.releaseUrl ??
		"https://github.com/alikia2x/coding-tokens/releases/latest";
	const updateError =
		(applyUpdate.isError ? applyUpdate.error.message : null) ??
		(downloadUpdate.isError ? downloadUpdate.error.message : null) ??
		(checkForUpdate.isError ? checkForUpdate.error.message : null) ??
		(updateStage === "error" ? updateState?.error : null);

	const formatVersionTag = (version: string | null | undefined) =>
		version ? `v${version.replace(/^v/iu, "")}` : "";

	const updateDescription = (() => {
		if (updateError) return updateError;
		if (!updateState?.supported) return undefined;
		switch (updateStage) {
			case "available":
				return t("updates.availableVersion", {
					version: formatVersionTag(updateState.latestVersion),
				});
			case "ready":
				return t("updates.readyVersion", {
					version: formatVersionTag(updateState.latestVersion),
				});
			case "up-to-date":
				return t("updates.upToDate");
			default:
				return undefined;
		}
	})();

	const settingSections: Record<
		Exclude<SettingsSectionId, "shortcuts">,
		SettingEntry[]
	> = {
		appearance: [
			{
				id: "theme",
				label: t("settings.theme"),
				description: t("settings.themeHint"),
				control: (
					<ToggleGroup
						type="single"
						size="sm"
						value={settings.theme}
						onValueChange={(value) => {
							if (!value) return;
							setMode(value as "light" | "dark" | "system");
							update({ theme: value as "light" | "dark" | "system" });
						}}
					>
						<ToggleGroupItem value="light" className="gap-1.5 px-2.5">
							<Sun className="size-3.5" />
							<span>{t("theme.light")}</span>
						</ToggleGroupItem>
						<ToggleGroupItem value="dark" className="gap-1.5 px-2.5">
							<Moon className="size-3.5" />
							<span>{t("theme.dark")}</span>
						</ToggleGroupItem>
						<ToggleGroupItem value="system" className="gap-1.5 px-2.5">
							<Monitor className="size-3.5" />
							<span>{t("theme.system")}</span>
						</ToggleGroupItem>
					</ToggleGroup>
				),
			},
			{
				id: "language",
				label: t("settings.language"),
				control: (
					<Select
						value={settings.locale}
						onValueChange={(value) => {
							const locale = value as AppLocale;
							update({ locale });
							setAppLocale(locale);
						}}
					>
						<SelectTrigger size="sm" className="w-[172px] text-[12px]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							{SUPPORTED_LOCALES.map((item) => (
								<SelectItem key={item.code} value={item.code}>
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				),
			},
		],
		workspace: [
			{
				id: "default-sidebar",
				label: t("settings.defaultSidebarOpen"),
				description: t("settings.defaultSidebarOpenHint"),
				control: (
					<Switch
						checked={settings.defaultSessionSidebarOpen ?? true}
						onCheckedChange={(checked) =>
							update({ defaultSessionSidebarOpen: checked })
						}
						aria-label={t("settings.defaultSidebarOpen")}
					/>
				),
			},
			{
				id: "session-content-width",
				label: t("settings.sessionContentWidth"),
				description: t("settings.sessionContentWidthHint"),
				control: (
					<ToggleGroup
						type="single"
						size="sm"
						value={settings.sessionContentWidth ?? "standard"}
						onValueChange={(value) => {
							if (
								value === "narrow" ||
								value === "standard" ||
								value === "wide" ||
								value === "full"
							) {
								update({ sessionContentWidth: value as SessionContentWidth });
							}
						}}
					>
						<ToggleGroupItem value="narrow" className="px-2.5">
							{t("settings.widthNarrow")}
						</ToggleGroupItem>
						<ToggleGroupItem value="standard" className="px-2.5">
							{t("settings.widthStandard")}
						</ToggleGroupItem>
						<ToggleGroupItem value="wide" className="px-2.5">
							{t("settings.widthWide")}
						</ToggleGroupItem>
						<ToggleGroupItem value="full" className="px-2.5">
							{t("settings.widthFull")}
						</ToggleGroupItem>
					</ToggleGroup>
				),
			},
			{
				id: "inspector-mode",
				label: t("settings.inspectorMode"),
				description: t("settings.inspectorModeHint"),
				control: (
					<ToggleGroup
						type="single"
						size="sm"
						value={settings.inspectorDefaultMode ?? "side"}
						onValueChange={(value) => {
							if (value === "side" || value === "inline") {
								update({ inspectorDefaultMode: value });
							}
						}}
					>
						<ToggleGroupItem value="side" className="px-3">
							{t("settings.inspectorSide")}
						</ToggleGroupItem>
						<ToggleGroupItem value="inline" className="px-3">
							{t("settings.inspectorInline")}
						</ToggleGroupItem>
					</ToggleGroup>
				),
			},
			{
				id: "work-block-height",
				label: t("settings.workBlockHeight"),
				description: t("settings.workBlockHeightHint"),
				control: (
					<Select
						value={settings.workBlockMaxHeight ?? "standard"}
						onValueChange={(value) =>
							update({
								workBlockMaxHeight: value as "compact" | "standard" | "tall",
							})
						}
					>
						<SelectTrigger size="sm" className="w-[172px] text-[12px]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							<SelectItem value="compact">
								{t("settings.heightCompact")}
							</SelectItem>
							<SelectItem value="standard">
								{t("settings.heightStandard")}
							</SelectItem>
							<SelectItem value="tall">{t("settings.heightTall")}</SelectItem>
						</SelectContent>
					</Select>
				),
			},
			{
				id: "default-range",
				label: t("range.timeRange"),
				control: (
					<Select
						value={settings.defaultRange}
						onValueChange={(value) => update({ defaultRange: value })}
					>
						<SelectTrigger size="sm" className="w-[172px] text-[12px]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							{RANGE_PRESETS.map((preset) => (
								<SelectItem key={preset.key} value={preset.key}>
									{t(preset.label)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				),
			},
			{
				id: "session-detail",
				label: t("settings.sessionDetail"),
				control: (
					<Select
						value={settings.defaultDetailLevel}
						onValueChange={(value) =>
							update({
								defaultDetailLevel: value as typeof settings.defaultDetailLevel,
							})
						}
					>
						<SelectTrigger size="sm" className="w-[172px] text-[12px]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							{SESSION_DETAIL_LEVELS.map((level) => (
								<SelectItem key={level.value} value={level.value}>
									{t(level.label as TranslationKey)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				),
			},
			{
				id: "include-internal",
				label: t("settings.includeReviewsSubagents"),
				control: (
					<Switch
						checked={settings.includeInternal}
						onCheckedChange={(checked) => update({ includeInternal: checked })}
						aria-label={t("settings.includeInternalAria")}
					/>
				),
			},
		],
		display: [
			{
				id: "filter-tools",
				label: t("session.filter.tools"),
				control: (
					<Switch
						checked={settings.defaultShowTools ?? true}
						onCheckedChange={(checked) => update({ defaultShowTools: checked })}
						aria-label={t("session.filter.tools")}
					/>
				),
			},
			{
				id: "filter-reasoning",
				label: t("session.filter.reasoning"),
				control: (
					<Switch
						checked={settings.defaultShowReasoning ?? true}
						onCheckedChange={(checked) =>
							update({ defaultShowReasoning: checked })
						}
						aria-label={t("session.filter.reasoning")}
					/>
				),
			},
			{
				id: "filter-interim",
				label: t("session.filter.interim"),
				control: (
					<Switch
						checked={settings.defaultShowIntermediate ?? true}
						onCheckedChange={(checked) =>
							update({ defaultShowIntermediate: checked })
						}
						aria-label={t("session.filter.interim")}
					/>
				),
			},
			{
				id: "filter-system",
				label: t("session.filter.system"),
				control: (
					<Switch
						checked={settings.defaultShowSystem ?? false}
						onCheckedChange={(checked) =>
							update({ defaultShowSystem: checked })
						}
						aria-label={t("session.filter.system")}
					/>
				),
			},
			{
				id: "filter-other",
				label: t("session.filter.other"),
				control: (
					<Switch
						checked={settings.defaultShowOther ?? false}
						onCheckedChange={(checked) => update({ defaultShowOther: checked })}
						aria-label={t("session.filter.other")}
					/>
				),
			},
			{
				id: "filter-raw-io",
				label: t("session.filter.rawIo"),
				description: t("settings.rawIoHint"),
				control: (
					<Switch
						checked={settings.defaultShowRawIo ?? false}
						onCheckedChange={(checked) => update({ defaultShowRawIo: checked })}
						aria-label={t("session.filter.rawIo")}
					/>
				),
			},
		],
		tray: trayEntries,
		sync: [
			{
				id: "live-tracking",
				label: t("settings.liveTracking"),
				description: t("settings.liveTrackingHint"),
				control: (
					<Switch
						checked={settings.liveTrackingEnabled ?? true}
						onCheckedChange={(checked) =>
							update({ liveTrackingEnabled: checked })
						}
						aria-label={t("settings.liveTracking")}
					/>
				),
			},
			{
				id: "sync-concurrency",
				label: t("settings.syncConcurrency"),
				description: t("settings.syncConcurrencyHint"),
				control: (
					<Select
						value={concurrencyValue}
						onValueChange={(value) =>
							update({
								syncConcurrency: value === "auto" ? "auto" : Number(value),
							})
						}
					>
						<SelectTrigger size="sm" className="w-[172px] text-[12px]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							<SelectItem value="auto">
								{t("settings.concurrencyAuto")}
							</SelectItem>
							{[2, 4, 6, 8].map((workers) => (
								<SelectItem key={workers} value={String(workers)}>
									{t("settings.concurrencyWorkers", {
										count: workers,
										formatted: formatNumber(workers),
									})}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				),
			},
			{
				id: "auto-refresh",
				label: t("settings.autoRefresh"),
				control: (
					<Select
						value={String(settings.autoRefreshMinutes)}
						onValueChange={(value) =>
							update({ autoRefreshMinutes: Number(value) })
						}
					>
						<SelectTrigger size="sm" className="w-[172px] text-[12px]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							<SelectItem value="0">{t("settings.off")}</SelectItem>
							{[5, 15, 30, 60].map((minutes) => (
								<SelectItem key={minutes} value={String(minutes)}>
									{t("units.minutesCount", {
										count: minutes,
										formatted: formatNumber(minutes),
									})}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				),
			},
			{
				id: "last-indexed",
				label: t("status.lastIndexed"),
				control: (
					<span className="select-text text-[12px] text-muted-foreground tabular">
						{formatDateTime(status.data?.indexedAt ?? null)}
					</span>
				),
			},
			{
				id: "refresh-data",
				label: t("status.refresh"),
				control: (
					<div className="flex items-center gap-2.5">
						{refresh.isError ? (
							<span className="select-text text-[11px] text-destructive">
								{refresh.error.message}
							</span>
						) : null}
						{isIndexing && (status.data?.progress?.total ?? 0) > 0 ? (
							<span className="text-[11px] text-muted-foreground tabular">
								{formatNumber(status.data?.progress?.completed ?? 0)} /{" "}
								{formatNumber(status.data?.progress?.total ?? 0)}
							</span>
						) : null}
						{canCancel ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant="subtle"
										size="icon-sm"
										aria-label={t("status.cancel")}
										disabled={cancelRefresh.isPending}
										onClick={() => cancelRefresh.mutate()}
									>
										<Square className="size-3 fill-current" />
									</Button>
								</TooltipTrigger>
								<TooltipContent>{t("status.cancel")}</TooltipContent>
							</Tooltip>
						) : (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant="subtle"
										size="icon-sm"
										aria-label={t("status.refresh")}
										disabled={isIndexing || refresh.isPending}
										onClick={() => refresh.mutate()}
									>
										<RotateCw
											className={isIndexing ? "animate-spin" : undefined}
										/>
									</Button>
								</TooltipTrigger>
								<TooltipContent>{t("status.refresh")}</TooltipContent>
							</Tooltip>
						)}
					</div>
				),
			},
			...(showCodexBarImport
				? [
						{
							id: "import-codexbar",
							label: t("quotas.importCodexBar"),
							description: codexBarDescription,
							descriptionClassName: codexBarError
								? "select-text text-destructive"
								: undefined,
							keywords:
								"codexbar import clear quota history 导入 清除 额度 历史",
							control: (
								<div className="flex flex-wrap items-center justify-end gap-2">
									{codexBarActionStatus ? (
										<span
											role="status"
											className="text-[12px] text-muted-foreground"
										>
											{codexBarActionStatus}
										</span>
									) : null}
									{hasImportedCodexBar ? (
										confirmClearCodexBar ? (
											<fieldset
												aria-label={t("quotas.confirmClearCodexBar")}
												className="m-0 inline-flex items-center gap-1.5 border-0 p-0"
												onMouseDownCapture={() => {
													pointerDownInsideClearConfirmRef.current = true;
													window.setTimeout(() => {
														pointerDownInsideClearConfirmRef.current = false;
													}, 0);
												}}
												onKeyDown={(event) => {
													if (event.key === "Escape") {
														event.preventDefault();
														event.stopPropagation();
														setConfirmClearCodexBar(false);
													}
												}}
												onBlur={(event) => {
													if (pointerDownInsideClearConfirmRef.current) {
														pointerDownInsideClearConfirmRef.current = false;
														return;
													}
													if (
														!event.currentTarget.contains(
															event.relatedTarget as Node | null,
														)
													) {
														setConfirmClearCodexBar(false);
													}
												}}
											>
												<Button
													ref={cancelClearButtonRef}
													type="button"
													variant="ghost"
													size="sm"
													disabled={codexBarBusy}
													onClick={() => setConfirmClearCodexBar(false)}
												>
													<span>{t("common.cancel")}</span>
												</Button>
												<Button
													type="button"
													variant="destructive"
													size="sm"
													disabled={codexBarBusy}
													onClick={() => {
														setConfirmClearCodexBar(false);
														importCodexBar.reset();
														clearCodexBar.mutate();
													}}
												>
													{clearCodexBar.isPending ? (
														<RotateCw className="size-3.5 animate-spin" />
													) : null}
													<span>{t("quotas.confirmClearCodexBar")}</span>
												</Button>
											</fieldset>
										) : (
											<Button
												type="button"
												variant="ghost"
												size="sm"
												disabled={codexBarBusy}
												onClick={() => setConfirmClearCodexBar(true)}
											>
												{clearCodexBar.isPending ? (
													<RotateCw className="size-3.5 animate-spin" />
												) : null}
												<span>{t("common.clear")}</span>
											</Button>
										)
									) : null}
									<Button
										type="button"
										variant="subtle"
										size="sm"
										disabled={codexBarBusy}
										onClick={() => {
											setConfirmClearCodexBar(false);
											clearCodexBar.reset();
											importCodexBar.mutate();
										}}
									>
										{importCodexBar.isPending ? (
											<RotateCw className="size-3.5 animate-spin" />
										) : null}
										<span>{t("common.import")}</span>
									</Button>
								</div>
							),
						} satisfies SettingEntry,
					]
				: []),
		],
		explore: [
			{
				id: "explore-mode",
				label: t("explore.mode"),
				control: (
					<Select
						value={settings.exploreMode}
						onValueChange={(value) =>
							update({ exploreMode: value as typeof settings.exploreMode })
						}
					>
						<SelectTrigger size="sm" className="w-[172px] text-[12px]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							<SelectItem value="time">{t("explore.overTime")}</SelectItem>
							<SelectItem value="dimension">
								{t("explore.byDimension")}
							</SelectItem>
						</SelectContent>
					</Select>
				),
			},
			{
				id: "explore-metric",
				label: t("explore.metric"),
				control: (
					<Select
						value={settings.exploreMetric}
						onValueChange={(value) =>
							update({
								exploreMetric: value as typeof settings.exploreMetric,
							})
						}
					>
						<SelectTrigger size="sm" className="w-[172px] text-[12px]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							<SelectItem value="cost">{t("metric.cost")}</SelectItem>
							<SelectItem value="tokens">{t("metric.tokens")}</SelectItem>
							<SelectItem value="requests">{t("metric.requests")}</SelectItem>
							<SelectItem value="sessions">{t("common.sessions")}</SelectItem>
						</SelectContent>
					</Select>
				),
			},
			{
				id: "explore-chart",
				label: t("explore.chart"),
				control: (
					<Select
						value={settings.exploreChart}
						onValueChange={(value) =>
							update({
								exploreChart: value as typeof settings.exploreChart,
							})
						}
					>
						<SelectTrigger size="sm" className="w-[172px] text-[12px]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							<SelectItem value="bar">{t("chart.bar")}</SelectItem>
							<SelectItem value="line">{t("chart.line")}</SelectItem>
							<SelectItem value="area">{t("chart.area")}</SelectItem>
						</SelectContent>
					</Select>
				),
			},
			{
				id: "pricing",
				label: t("pricing.title"),
				control: (
					<div className="flex items-center gap-3">
						{pricingStatus ? (
							<span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground tabular">
								{pricingStatus.lastError ||
								pricingStatus.state === "offline" ||
								!pricingStatus.fetchedAt ? (
									<span
										className={cn(
											"size-1.5 rounded-full",
											pricingStatus.lastError
												? "bg-destructive"
												: pricingStatus.state === "offline"
													? "bg-muted-foreground/60"
													: "bg-warning",
										)}
									/>
								) : null}
								{pricingStatus.lastError ? (
									<span className="text-destructive">
										{t("pricing.pillSyncFailed")}
									</span>
								) : pricingStatus.state === "offline" ? (
									t("pricing.status.offline")
								) : pricingStatus.fetchedAt ? (
									t("pricing.updatedAgo", {
										time: formatRelativeTime(pricingStatus.fetchedAt),
									})
								) : (
									t("pricing.status.missing")
								)}
							</span>
						) : null}
						<Button
							variant="subtle"
							size="sm"
							onClick={() => setPricingOpen(true)}
						>
							{t("pricing.configure")}
						</Button>
					</div>
				),
			},
			{
				id: "data-sources",
				label: t("harnesses.dataSources"),
				control: (
					<Link
						to="/harnesses"
						className="inline-flex select-none items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
					>
						<span>{t("harnesses.viewDataSources")}</span>
						<ArrowUpRight className="size-3.5" />
					</Link>
				),
			},
		],
		updates: [
			{
				id: "app-version",
				label: t("updates.version"),
				description: updateDescription,
				descriptionClassName: updateError ? "text-destructive" : undefined,
				keywords: `version update ${appVersion}`,
				control: (
					<div className="flex flex-wrap items-center justify-end gap-2.5">
						<span className="inline-flex items-center rounded-md border border-border-subtle bg-surface px-2 py-0.5 font-mono text-[11.5px] text-foreground/85 tabular">
							v{appVersion}
						</span>
						{updateState?.supported ? (
							updateStage === "ready" ? (
								<Button
									size="sm"
									disabled={applyUpdate.isPending}
									onClick={() => applyUpdate.mutate()}
								>
									{t("updates.restart")}
								</Button>
							) : updateStage === "available" ? (
								<Button
									variant="subtle"
									size="sm"
									disabled={downloadUpdate.isPending}
									onClick={() => downloadUpdate.mutate()}
								>
									{t("updates.download")}
								</Button>
							) : (
								<Button
									variant="subtle"
									size="sm"
									disabled={
										updateStage === "checking" ||
										updateStage === "downloading" ||
										updateStage === "applying" ||
										checkForUpdate.isPending
									}
									onClick={() => checkForUpdate.mutate()}
								>
									{updateStage === "checking" ||
									updateStage === "downloading" ||
									updateStage === "applying" ? (
										<RotateCw className="size-3.5 animate-spin" />
									) : null}
									<span>
										{updateStage === "checking"
											? t("updates.checking")
											: updateStage === "downloading"
												? updateState.progress != null
													? t("updates.downloadingProgress", {
															progress: Math.round(updateState.progress),
														})
													: t("updates.downloading")
												: updateStage === "applying"
													? t("updates.installing")
													: t("updates.checkNow")}
									</span>
								</Button>
							)
						) : null}
					</div>
				),
			},
			{
				id: "auto-update",
				label: t("updates.autoUpdate"),
				keywords: "auto update mode 自动更新 更新",
				control: (
					<Select
						value={settings.autoUpdateMode ?? "auto"}
						onValueChange={(value) =>
							update({ autoUpdateMode: value as AutoUpdateMode })
						}
					>
						<SelectTrigger size="sm" className="w-[172px] text-[12px]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							<SelectItem value="auto">{t("updates.modeAuto")}</SelectItem>
							<SelectItem value="notify">{t("updates.modeNotify")}</SelectItem>
							<SelectItem value="off">{t("updates.modeOff")}</SelectItem>
						</SelectContent>
					</Select>
				),
			},
			{
				id: "release-history",
				label: t("updates.releases"),
				control: status.data?.desktopPlatform ? (
					<Button
						variant="subtle"
						size="sm"
						onClick={() => void api.openReleasePage().catch(() => {})}
					>
						<span>{t("updates.openReleases")}</span>
						<ArrowUpRight className="size-3.5" />
					</Button>
				) : (
					<a
						href={releaseUrl}
						target="_blank"
						rel="noreferrer"
						className="inline-flex select-none items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
					>
						<span>{t("updates.openReleases")}</span>
						<ArrowUpRight className="size-3.5" />
					</a>
				),
			},
		],
	};

	const normalizedQuery = searchQuery.trim().toLowerCase();
	const isSearching = normalizedQuery.length > 0;

	const searchMatches = (() => {
		if (!isSearching) return null;
		const matchedGroups: Array<{
			id: SettingsSectionId;
			title: string;
			entries: SettingEntry[];
		}> = [];

		for (const nav of navItems) {
			if (nav.id === "shortcuts") {
				const sectionMatches = nav.label
					.toLowerCase()
					.includes(normalizedQuery);
				const shortcutEntries: SettingEntry[] = [];
				const mod = modKeyLabel();
				for (const group of SHORTCUT_GROUPS) {
					const groupTitle = t(group.label);
					for (const item of group.items) {
						const itemLabel = t(item.label);
						const keysText = item.keys.join(" ");
						if (
							sectionMatches ||
							groupTitle.toLowerCase().includes(normalizedQuery) ||
							itemLabel.toLowerCase().includes(normalizedQuery) ||
							keysText.toLowerCase().includes(normalizedQuery)
						) {
							shortcutEntries.push({
								id: item.id,
								label: itemLabel,
								description: groupTitle,
								control: <ShortcutKeycaps tokens={item.keys} />,
							});
						}
					}
				}
				const editingLabel = t("shortcuts.editing");
				const editingKeys = [mod, "C", "V", "X", "A"];
				if (
					sectionMatches ||
					editingLabel.toLowerCase().includes(normalizedQuery) ||
					editingKeys.join(" ").toLowerCase().includes(normalizedQuery)
				) {
					shortcutEntries.push({
						id: "shortcuts-editing",
						label: editingLabel,
						control: <ShortcutKeycaps tokens={editingKeys} />,
					});
				}
				if (shortcutEntries.length > 0) {
					matchedGroups.push({
						id: "shortcuts",
						title: nav.label,
						entries: shortcutEntries,
					});
				}
				continue;
			}

			const entries = settingSections[nav.id];
			const sectionMatches =
				nav.label.toLowerCase().includes(normalizedQuery) ||
				Boolean(nav.keywords?.toLowerCase().includes(normalizedQuery));
			const filtered = sectionMatches
				? entries
				: entries.filter((entry) => {
						const haystack = [entry.label, entry.description, entry.keywords]
							.filter(Boolean)
							.join(" ")
							.toLowerCase();
						return haystack.includes(normalizedQuery);
					});
			if (filtered.length > 0) {
				matchedGroups.push({
					id: nav.id,
					title: nav.label,
					entries: filtered,
				});
			}
		}

		return matchedGroups;
	})();

	const activeMeta = navItems.find((item) => item.id === activeNav);
	const mod = modKeyLabel();

	return (
		<div className="page-enter flex h-full min-h-0 flex-col md:flex-row">
			<aside className="flex w-full shrink-0 select-none flex-col border-b border-border-subtle/75 bg-rail/35 md:w-[236px] md:border-r md:border-b-0">
				<div className="px-3.5 pt-4 pb-2.5 md:pt-5">
					<div className="flex items-center justify-between gap-2 px-1">
						<h2 className="text-[15px] font-semibold tracking-[-0.015em] text-foreground">
							{t("nav.settings")}
						</h2>
						{saving ? (
							<span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground md:hidden">
								<span className="size-1.5 animate-pulse rounded-full bg-warning" />
								{t("settings.saving")}
							</span>
						) : null}
					</div>
					<div className="relative mt-2.5">
						<Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
						<input
							type="search"
							value={searchQuery}
							onChange={(event) => setSearchQuery(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Escape" && searchQuery) {
									event.preventDefault();
									setSearchQuery("");
								}
							}}
							placeholder={t("settings.search")}
							aria-label={t("settings.search")}
							data-search-input
							className="h-8 w-full rounded-lg border border-border-subtle/80 bg-background/80 pr-7 pl-8 text-[12.5px] text-foreground transition-colors outline-none placeholder:text-muted-foreground/75 focus:border-border focus:bg-card focus:ring-2 focus:ring-ring/20"
						/>
						{searchQuery ? (
							<button
								type="button"
								onClick={() => setSearchQuery("")}
								aria-label={t("common.clear")}
								className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
							>
								<X className="size-3.5" />
							</button>
						) : null}
					</div>
				</div>

				<nav
					aria-label={t("settings.navLabel")}
					className="no-scrollbar flex gap-1 overflow-x-auto px-3 pb-2.5 md:flex-1 md:flex-col md:gap-0.5 md:overflow-y-auto md:px-2.5 md:py-1"
				>
					{navItems.map((item) => {
						const isActive = !isSearching && activeNav === item.id;
						return (
							<button
								key={item.id}
								type="button"
								onClick={() => {
									setActiveNav(item.id);
									if (searchQuery) setSearchQuery("");
									if (sectionParam && sectionParam !== item.id) {
										const next = new URLSearchParams(searchParams);
										next.delete("section");
										setSearchParams(next, { replace: true });
									}
								}}
								className={cn(
									"flex h-8.5 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors",
									isActive
										? "bg-rail-active font-medium text-foreground shadow-2xs ring-1 ring-border"
										: "text-muted-foreground hover:bg-hover/70 hover:text-foreground",
								)}
							>
								<span className="shrink-0 opacity-80">{item.icon}</span>
								<span className="truncate">{item.label}</span>
							</button>
						);
					})}
				</nav>

				{saving ? (
					<div className="mt-auto hidden min-h-10 items-center px-4 py-3 md:flex">
						<span className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-card/70 px-2.5 py-1 text-[11px] text-muted-foreground">
							<span className="size-1.5 animate-pulse rounded-full bg-warning" />
							{t("settings.saving")}
						</span>
					</div>
				) : null}
			</aside>

			<div className="min-w-0 flex-1 overflow-hidden">
				<ScrollArea className="h-full" overflow="y">
					<div className="mx-auto w-full max-w-[700px] px-6 py-7 md:px-10 md:py-9">
						{isSearching ? (
							<div className="space-y-7">
								{searchMatches && searchMatches.length > 0 ? (
									searchMatches.map((group) => (
										<section key={group.id} className="space-y-2.5">
											<h2 className="select-none text-[12px] font-semibold tracking-wide text-muted-foreground uppercase">
												{group.title}
											</h2>
											<div className="divide-y divide-border-subtle/70 rounded-xl border border-border-subtle/80 bg-card/40 px-4">
												{group.entries.map((entry) => (
													<SettingRow
														key={entry.id}
														label={entry.label}
														description={entry.description}
														descriptionClassName={entry.descriptionClassName}
														disabled={entry.disabled}
													>
														{entry.control}
													</SettingRow>
												))}
											</div>
										</section>
									))
								) : (
									<EmptyState title={t("settings.noResults")} />
								)}
							</div>
						) : activeNav === "shortcuts" ? (
							<div>
								<header className="mb-6 select-none">
									<h1 className="text-[20px] font-semibold tracking-[-0.02em] text-foreground">
										{activeMeta?.label}
									</h1>
									{activeMeta?.subtitle ? (
										<p className="mt-1 text-[12.5px] text-muted-foreground">
											{activeMeta.subtitle}
										</p>
									) : null}
								</header>
								<div className="space-y-6">
									{SHORTCUT_GROUPS.map((group) => (
										<section key={group.id} className="space-y-2">
											<h2 className="select-none text-[11.5px] font-semibold tracking-wide text-muted-foreground uppercase">
												{t(group.label)}
											</h2>
											<div className="divide-y divide-border-subtle/70 rounded-xl border border-border-subtle/80 bg-card/40 px-4">
												{group.items.map((item) => (
													<SettingRow key={item.id} label={t(item.label)}>
														<ShortcutKeycaps tokens={item.keys} />
													</SettingRow>
												))}
											</div>
										</section>
									))}
									<div className="divide-y divide-border-subtle/70 rounded-xl border border-border-subtle/80 bg-card/40 px-4">
										<SettingRow label={t("shortcuts.editing")}>
											<ShortcutKeycaps tokens={[mod, "C", "V", "X", "A"]} />
										</SettingRow>
									</div>
								</div>
							</div>
						) : (
							<div>
								<header className="mb-6 select-none">
									<h1 className="text-[20px] font-semibold tracking-[-0.02em] text-foreground">
										{activeMeta?.label}
									</h1>
									{activeNav === "appearance" ? (
										<p className="mt-1 text-[12.5px] text-muted-foreground">
											{t("settings.subtitle")}
										</p>
									) : activeMeta?.subtitle ? (
										<p className="mt-1 text-[12.5px] text-muted-foreground">
											{activeMeta.subtitle}
										</p>
									) : null}
								</header>
								{activeNav === "tray" ? (
									<MenuBarSettingsPanel />
								) : (
									<div className="divide-y divide-border-subtle/70 rounded-xl border border-border-subtle/80 bg-card/40 px-4">
										{settingSections[activeNav].map((entry) => (
											<SettingRow
												key={entry.id}
												label={entry.label}
												description={entry.description}
												descriptionClassName={entry.descriptionClassName}
												disabled={entry.disabled}
											>
												{entry.control}
											</SettingRow>
										))}
									</div>
								)}
							</div>
						)}
					</div>
				</ScrollArea>
			</div>

			<PricingCatalogDialog open={pricingOpen} onOpenChange={setPricingOpen} />
		</div>
	);
}

function ShortcutKeycaps({ tokens }: { tokens: string[] }) {
	return (
		<div className="flex shrink-0 items-center gap-1 select-none">
			{tokens.map((token, index) => (
				<kbd
					// biome-ignore lint/suspicious/noArrayIndexKey: keycap sequence is positional
					key={`${token}-${index}`}
					className="inline-flex min-w-5.5 items-center justify-center rounded-md border border-border-subtle bg-surface px-1.5 py-0.5 font-mono text-[11px] leading-none text-foreground/85 shadow-2xs"
				>
					{token}
				</kbd>
			))}
		</div>
	);
}

function SettingRow({
	label,
	description,
	descriptionClassName,
	disabled,
	children,
}: {
	label: string;
	description?: string;
	descriptionClassName?: string;
	disabled?: boolean;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
			<div
				className={cn("min-w-0 flex-1 select-none", disabled && "opacity-55")}
			>
				<div className="text-[13px] font-medium text-foreground">{label}</div>
				{description ? (
					<div
						className={cn(
							"mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground",
							descriptionClassName,
						)}
					>
						{description}
					</div>
				) : null}
			</div>
			<div className="shrink-0">{children}</div>
		</div>
	);
}
