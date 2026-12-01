import { type AppLocale, SESSION_DETAIL_LEVELS } from "@shared/types";
import { cn } from "cn";
import {
	Activity,
	ArrowUpRight,
	Eye,
	Layout,
	Monitor,
	Moon,
	Palette,
	RotateCw,
	Sliders,
	Square,
	Sun,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { PageContainer } from "~/components/page-container";
import { PricingCatalogDialog } from "~/components/pricing/pricing-catalog-dialog";
import { Button } from "~/components/ui/button";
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
import { formatDateTime, formatNumber, formatRelativeTime } from "~/lib/format";
import {
	SUPPORTED_LOCALES,
	setAppLocale,
	type TranslationKey,
	useT,
} from "~/lib/i18n";
import {
	useCancelRefresh,
	usePricing,
	useRefreshData,
	useStatus,
} from "~/lib/queries";
import { useSettings } from "~/lib/settings";
import { useTheme } from "~/lib/theme";
import { RANGE_PRESETS } from "~/lib/time-range";

type SettingsSectionId =
	| "appearance"
	| "workspace"
	| "display"
	| "sync"
	| "explore";

export function SettingsPage() {
	const { settings, update, saving } = useSettings();
	const { setMode } = useTheme();
	const status = useStatus();
	const pricing = usePricing();
	const pricingStatus = pricing.data?.status;
	const refresh = useRefreshData();
	const cancelRefresh = useCancelRefresh();
	const [pricingOpen, setPricingOpen] = useState(false);
	const [activeNav, setActiveNav] = useState<SettingsSectionId>("appearance");
	const [justSaved, setJustSaved] = useState(false);
	const wasSavingRef = useRef(false);
	const t = useT();

	useEffect(() => {
		if (saving) {
			wasSavingRef.current = true;
			setJustSaved(false);
			return;
		}
		if (!wasSavingRef.current) return;
		wasSavingRef.current = false;
		setJustSaved(true);
		const timer = window.setTimeout(() => setJustSaved(false), 1800);
		return () => window.clearTimeout(timer);
	}, [saving]);

	const navItems: Array<{
		id: SettingsSectionId;
		label: string;
		icon: ReactNode;
	}> = [
		{
			id: "appearance",
			label: t("settings.appearance"),
			icon: <Palette className="size-3.5" />,
		},
		{
			id: "workspace",
			label: t("settings.workspace"),
			icon: <Layout className="size-3.5" />,
		},
		{
			id: "display",
			label: t("settings.displayDefaults"),
			icon: <Eye className="size-3.5" />,
		},
		{
			id: "sync",
			label: t("settings.syncAndLive"),
			icon: <Activity className="size-3.5" />,
		},
		{
			id: "explore",
			label: t("settings.exploreAndPricing"),
			icon: <Sliders className="size-3.5" />,
		},
	];

	const scrollToSection = (id: SettingsSectionId) => {
		setActiveNav(id);
		const el = document.getElementById(`settings-${id}`);
		const viewport = el?.closest<HTMLElement>("[data-slot='scroll-area']");
		if (!el || !viewport) return;
		const offset =
			el.getBoundingClientRect().top -
			viewport.getBoundingClientRect().top +
			viewport.scrollTop;
		if (typeof viewport.scrollTo === "function") {
			viewport.scrollTo({ top: Math.max(0, offset - 16), behavior: "smooth" });
		} else {
			viewport.scrollTop = Math.max(0, offset - 16);
		}
	};

	const concurrencyValue =
		settings.syncConcurrency === undefined ||
		settings.syncConcurrency === "auto"
			? "auto"
			: String(settings.syncConcurrency);

	const isIndexing = Boolean(status.data?.indexing);
	const canCancel = Boolean(status.data?.indexing && status.data?.canCancel);

	return (
		<PageContainer>
			<div className="pb-6">
				<h1 className="text-[22px] font-semibold tracking-[-0.025em] text-foreground">
					{t("nav.settings")}
				</h1>
				<div className="mt-1 flex flex-wrap items-center gap-3">
					<p className="text-[13px] text-muted-foreground">
						{t("settings.subtitle")}
					</p>
					{saving || justSaved ? (
						<span className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground transition-opacity">
							{saving ? (
								<span className="size-1.5 animate-pulse rounded-full bg-warning" />
							) : null}
							{saving ? t("settings.saving") : t("settings.savedLocally")}
						</span>
					) : null}
				</div>
			</div>

			<div className="grid gap-10 lg:grid-cols-[180px_minmax(0,1fr)]">
				<nav
					aria-label={t("settings.navLabel")}
					className="no-scrollbar flex gap-1 overflow-x-auto pb-1 lg:sticky lg:top-4 lg:flex-col lg:self-start"
				>
					{navItems.map((item) => (
						<button
							key={item.id}
							type="button"
							onClick={() => scrollToSection(item.id)}
							className={cn(
								"flex h-8.5 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[12.5px] transition-colors",
								activeNav === item.id
									? "bg-active-surface/75 font-medium text-foreground"
									: "text-muted-foreground hover:bg-hover/70 hover:text-foreground",
							)}
						>
							<span className="shrink-0 opacity-80">{item.icon}</span>
							<span className="truncate">{item.label}</span>
						</button>
					))}
				</nav>

				<div className="max-w-[700px] space-y-10">
					<SettingsGroup id="appearance" title={t("settings.appearance")}>
						<SettingRow
							label={t("settings.theme")}
							description={t("settings.themeHint")}
						>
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
						</SettingRow>
						<SettingRow label={t("settings.language")}>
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
						</SettingRow>
					</SettingsGroup>

					<SettingsGroup id="workspace" title={t("settings.workspace")}>
						<SettingRow
							label={t("settings.defaultSidebarOpen")}
							description={t("settings.defaultSidebarOpenHint")}
						>
							<Switch
								checked={settings.defaultSessionSidebarOpen ?? true}
								onCheckedChange={(checked) =>
									update({ defaultSessionSidebarOpen: checked })
								}
								aria-label={t("settings.defaultSidebarOpen")}
							/>
						</SettingRow>
						<SettingRow
							label={t("settings.inspectorMode")}
							description={t("settings.inspectorModeHint")}
						>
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
						</SettingRow>
						<SettingRow
							label={t("settings.workBlockHeight")}
							description={t("settings.workBlockHeightHint")}
						>
							<Select
								value={settings.workBlockMaxHeight ?? "standard"}
								onValueChange={(value) =>
									update({
										workBlockMaxHeight: value as
											| "compact"
											| "standard"
											| "tall",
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
									<SelectItem value="tall">
										{t("settings.heightTall")}
									</SelectItem>
								</SelectContent>
							</Select>
						</SettingRow>
						<SettingRow label={t("range.timeRange")}>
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
						</SettingRow>
						<SettingRow label={t("settings.sessionDetail")}>
							<Select
								value={settings.defaultDetailLevel}
								onValueChange={(value) =>
									update({
										defaultDetailLevel:
											value as typeof settings.defaultDetailLevel,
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
						</SettingRow>
						<SettingRow label={t("settings.includeReviewsSubagents")}>
							<Switch
								checked={settings.includeInternal}
								onCheckedChange={(checked) =>
									update({ includeInternal: checked })
								}
								aria-label={t("settings.includeInternalAria")}
							/>
						</SettingRow>
					</SettingsGroup>

					<SettingsGroup id="display" title={t("settings.displayDefaults")}>
						<SettingRow label={t("session.filter.tools")}>
							<Switch
								checked={settings.defaultShowTools ?? true}
								onCheckedChange={(checked) =>
									update({ defaultShowTools: checked })
								}
								aria-label={t("session.filter.tools")}
							/>
						</SettingRow>
						<SettingRow label={t("session.filter.reasoning")}>
							<Switch
								checked={settings.defaultShowReasoning ?? true}
								onCheckedChange={(checked) =>
									update({ defaultShowReasoning: checked })
								}
								aria-label={t("session.filter.reasoning")}
							/>
						</SettingRow>
						<SettingRow label={t("session.filter.interim")}>
							<Switch
								checked={settings.defaultShowIntermediate ?? true}
								onCheckedChange={(checked) =>
									update({ defaultShowIntermediate: checked })
								}
								aria-label={t("session.filter.interim")}
							/>
						</SettingRow>
						<SettingRow label={t("session.filter.system")}>
							<Switch
								checked={settings.defaultShowSystem ?? false}
								onCheckedChange={(checked) =>
									update({ defaultShowSystem: checked })
								}
								aria-label={t("session.filter.system")}
							/>
						</SettingRow>
						<SettingRow label={t("session.filter.other")}>
							<Switch
								checked={settings.defaultShowOther ?? false}
								onCheckedChange={(checked) =>
									update({ defaultShowOther: checked })
								}
								aria-label={t("session.filter.other")}
							/>
						</SettingRow>
						<SettingRow
							label={t("session.filter.rawIo")}
							description={t("settings.rawIoHint")}
						>
							<Switch
								checked={settings.defaultShowRawIo ?? false}
								onCheckedChange={(checked) =>
									update({ defaultShowRawIo: checked })
								}
								aria-label={t("session.filter.rawIo")}
							/>
						</SettingRow>
					</SettingsGroup>

					<SettingsGroup id="sync" title={t("settings.syncAndLive")}>
						<SettingRow
							label={t("settings.liveTracking")}
							description={t("settings.liveTrackingHint")}
						>
							<Switch
								checked={settings.liveTrackingEnabled ?? true}
								onCheckedChange={(checked) =>
									update({ liveTrackingEnabled: checked })
								}
								aria-label={t("settings.liveTracking")}
							/>
						</SettingRow>
						<SettingRow
							label={t("settings.syncConcurrency")}
							description={t("settings.syncConcurrencyHint")}
						>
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
						</SettingRow>
						<SettingRow label={t("settings.autoRefresh")}>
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
						</SettingRow>
						<SettingRow label={t("status.lastIndexed")}>
							<span className="text-[12px] text-muted-foreground tabular">
								{formatDateTime(status.data?.indexedAt ?? null)}
							</span>
						</SettingRow>
						<SettingRow label={t("status.refresh")}>
							<div className="flex items-center gap-2.5">
								{refresh.isError ? (
									<span className="text-[11px] text-destructive">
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
						</SettingRow>
					</SettingsGroup>

					<SettingsGroup id="explore" title={t("settings.exploreAndPricing")}>
						<SettingRow label={t("explore.mode")}>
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
						</SettingRow>
						<SettingRow label={t("explore.metric")}>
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
									<SelectItem value="requests">
										{t("metric.requests")}
									</SelectItem>
									<SelectItem value="sessions">
										{t("common.sessions")}
									</SelectItem>
								</SelectContent>
							</Select>
						</SettingRow>
						<SettingRow label={t("explore.chart")}>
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
						</SettingRow>
						<SettingRow label={t("pricing.title")}>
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
						</SettingRow>
						<SettingRow label={t("harnesses.dataSources")}>
							<Link
								to="/harnesses"
								className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
							>
								<span>{t("harnesses.viewDataSources")}</span>
								<ArrowUpRight className="size-3.5" />
							</Link>
						</SettingRow>
					</SettingsGroup>
				</div>
			</div>

			<PricingCatalogDialog open={pricingOpen} onOpenChange={setPricingOpen} />
		</PageContainer>
	);
}

function SettingsGroup({
	id,
	title,
	children,
}: {
	id: string;
	title: string;
	children: ReactNode;
}) {
	return (
		<section id={`settings-${id}`} className="scroll-mt-6">
			<h2 className="border-b border-border-subtle pb-2 text-[14px] font-semibold tracking-[-0.015em] text-foreground">
				{title}
			</h2>
			<div className="mt-2 space-y-0.5">{children}</div>
		</section>
	);
}

function SettingRow({
	label,
	description,
	children,
}: {
	label: string;
	description?: string;
	children: ReactNode;
}) {
	return (
		<div className="-mx-2.5 flex flex-wrap items-center justify-between gap-4 rounded-xl px-2.5 py-2.5 transition-colors duration-150 hover:bg-hover/45">
			<div className="min-w-0 flex-1">
				<div className="text-[13px] font-medium text-foreground">{label}</div>
				{description ? (
					<div className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
						{description}
					</div>
				) : null}
			</div>
			<div className="shrink-0">{children}</div>
		</div>
	);
}
