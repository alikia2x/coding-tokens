import { type AppLocale, SESSION_DETAIL_LEVELS } from "@shared/types";
import { cn } from "cn";
import {
	Activity,
	Eye,
	Layout,
	Palette,
	RotateCw,
	Sliders,
	Square,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { PageContainer } from "~/components/page-container";
import { PricingCatalogDialog } from "~/components/pricing/pricing-catalog-dialog";
import { SectionHeading } from "~/components/section-heading";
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
	const t = useT();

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
		el?.scrollIntoView({ behavior: "smooth", block: "start" });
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
			<div className="flex items-end justify-between gap-3 border-b border-border/70 pb-4">
				<SectionHeading
					title={t("nav.settings")}
					description={t("settings.subtitle")}
				/>
				<span className="rounded bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
					{saving ? t("settings.saving") : t("settings.savedLocally")}
				</span>
			</div>

			<div className="mt-6 grid gap-8 lg:grid-cols-[200px_minmax(0,1fr)]">
				<nav
					aria-label={t("nav.settings")}
					className="flex gap-1 overflow-x-auto pb-1 lg:sticky lg:top-6 lg:flex-col lg:self-start"
				>
					{navItems.map((item) => (
						<button
							key={item.id}
							type="button"
							onClick={() => scrollToSection(item.id)}
							className={cn(
								"flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-left text-[12px] transition-colors",
								activeNav === item.id
									? "bg-muted font-medium text-foreground"
									: "text-muted-foreground hover:bg-hover hover:text-foreground",
							)}
						>
							{item.icon}
							<span>{item.label}</span>
						</button>
					))}
				</nav>

				<div className="max-w-3xl space-y-8">
					<SettingsGroup id="appearance" title={t("settings.appearance")}>
						<Row
							label={t("settings.theme")}
							description={t("settings.themeHint")}
						>
							<ToggleGroup
								type="single"
								variant="outline"
								size="sm"
								value={settings.theme}
								onValueChange={(value) => {
									if (!value) return;
									setMode(value as "light" | "dark" | "system");
									update({ theme: value as "light" | "dark" | "system" });
								}}
							>
								<ToggleGroupItem value="light" className="px-3 text-[11px]">
									{t("theme.light")}
								</ToggleGroupItem>
								<ToggleGroupItem value="dark" className="px-3 text-[11px]">
									{t("theme.dark")}
								</ToggleGroupItem>
								<ToggleGroupItem value="system" className="px-3 text-[11px]">
									{t("theme.system")}
								</ToggleGroupItem>
							</ToggleGroup>
						</Row>
						<Row label={t("settings.language")}>
							<Select
								value={settings.locale}
								onValueChange={(value) => {
									const locale = value as AppLocale;
									update({ locale });
									setAppLocale(locale);
								}}
							>
								<SelectTrigger size="sm" className="w-[170px] text-[12px]">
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
						</Row>
					</SettingsGroup>

					<SettingsGroup id="workspace" title={t("settings.workspace")}>
						<Row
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
						</Row>
						<Row
							label={t("settings.inspectorMode")}
							description={t("settings.inspectorModeHint")}
						>
							<ToggleGroup
								type="single"
								variant="outline"
								size="sm"
								value={settings.inspectorDefaultMode ?? "side"}
								onValueChange={(value) => {
									if (value === "side" || value === "inline") {
										update({ inspectorDefaultMode: value });
									}
								}}
							>
								<ToggleGroupItem value="side" className="px-3 text-[11px]">
									{t("settings.inspectorSide")}
								</ToggleGroupItem>
								<ToggleGroupItem value="inline" className="px-3 text-[11px]">
									{t("settings.inspectorInline")}
								</ToggleGroupItem>
							</ToggleGroup>
						</Row>
						<Row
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
								<SelectTrigger size="sm" className="w-[170px] text-[12px]">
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
						</Row>
						<Row label={t("range.timeRange")}>
							<Select
								value={settings.defaultRange}
								onValueChange={(value) => update({ defaultRange: value })}
							>
								<SelectTrigger size="sm" className="w-[170px] text-[12px]">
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
						</Row>
						<Row label={t("settings.sessionDetail")}>
							<Select
								value={settings.defaultDetailLevel}
								onValueChange={(value) =>
									update({
										defaultDetailLevel:
											value as typeof settings.defaultDetailLevel,
									})
								}
							>
								<SelectTrigger size="sm" className="w-[170px] text-[12px]">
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
						</Row>
						<Row label={t("settings.includeReviewsSubagents")}>
							<Switch
								checked={settings.includeInternal}
								onCheckedChange={(checked) =>
									update({ includeInternal: checked })
								}
								aria-label={t("settings.includeInternalAria")}
							/>
						</Row>
					</SettingsGroup>

					<SettingsGroup id="display" title={t("settings.displayDefaults")}>
						<Row label={t("session.filter.tools")}>
							<Switch
								checked={settings.defaultShowTools ?? true}
								onCheckedChange={(checked) =>
									update({ defaultShowTools: checked })
								}
								aria-label={t("session.filter.tools")}
							/>
						</Row>
						<Row label={t("session.filter.reasoning")}>
							<Switch
								checked={settings.defaultShowReasoning ?? true}
								onCheckedChange={(checked) =>
									update({ defaultShowReasoning: checked })
								}
								aria-label={t("session.filter.reasoning")}
							/>
						</Row>
						<Row label={t("session.filter.interim")}>
							<Switch
								checked={settings.defaultShowIntermediate ?? true}
								onCheckedChange={(checked) =>
									update({ defaultShowIntermediate: checked })
								}
								aria-label={t("session.filter.interim")}
							/>
						</Row>
						<Row label={t("session.filter.system")}>
							<Switch
								checked={settings.defaultShowSystem ?? false}
								onCheckedChange={(checked) =>
									update({ defaultShowSystem: checked })
								}
								aria-label={t("session.filter.system")}
							/>
						</Row>
						<Row label={t("session.filter.other")}>
							<Switch
								checked={settings.defaultShowOther ?? false}
								onCheckedChange={(checked) =>
									update({ defaultShowOther: checked })
								}
								aria-label={t("session.filter.other")}
							/>
						</Row>
						<Row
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
						</Row>
					</SettingsGroup>

					<SettingsGroup id="sync" title={t("settings.syncAndLive")}>
						<Row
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
						</Row>
						<Row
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
								<SelectTrigger size="sm" className="w-[170px] text-[12px]">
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
						</Row>
						<Row label={t("settings.autoRefresh")}>
							<Select
								value={String(settings.autoRefreshMinutes)}
								onValueChange={(value) =>
									update({ autoRefreshMinutes: Number(value) })
								}
							>
								<SelectTrigger size="sm" className="w-[170px] text-[12px]">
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
						</Row>
						<Row label={t("status.lastIndexed")}>
							<span className="text-[12px] text-muted-foreground tabular">
								{formatDateTime(status.data?.indexedAt ?? null)}
							</span>
						</Row>
						<Row label={t("status.refresh")}>
							<div className="flex items-center gap-3">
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
									<Button
										variant="outline"
										size="sm"
										disabled={cancelRefresh.isPending}
										onClick={() => cancelRefresh.mutate()}
									>
										<Square className="size-3 fill-current" />
										{t("status.cancel")}
									</Button>
								) : (
									<Button
										variant="outline"
										size="sm"
										disabled={isIndexing || refresh.isPending}
										onClick={() => refresh.mutate()}
									>
										<RotateCw className={isIndexing ? "animate-spin" : ""} />
										{t("status.refresh")}
									</Button>
								)}
							</div>
						</Row>
					</SettingsGroup>

					<SettingsGroup id="explore" title={t("settings.exploreAndPricing")}>
						<Row label={t("explore.mode")}>
							<Select
								value={settings.exploreMode}
								onValueChange={(value) =>
									update({ exploreMode: value as typeof settings.exploreMode })
								}
							>
								<SelectTrigger size="sm" className="w-[170px] text-[12px]">
									<SelectValue />
								</SelectTrigger>
								<SelectContent align="end">
									<SelectItem value="time">{t("explore.overTime")}</SelectItem>
									<SelectItem value="dimension">
										{t("explore.byDimension")}
									</SelectItem>
								</SelectContent>
							</Select>
						</Row>
						<Row label={t("explore.metric")}>
							<Select
								value={settings.exploreMetric}
								onValueChange={(value) =>
									update({
										exploreMetric: value as typeof settings.exploreMetric,
									})
								}
							>
								<SelectTrigger size="sm" className="w-[170px] text-[12px]">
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
						</Row>
						<Row label={t("explore.chart")}>
							<Select
								value={settings.exploreChart}
								onValueChange={(value) =>
									update({
										exploreChart: value as typeof settings.exploreChart,
									})
								}
							>
								<SelectTrigger size="sm" className="w-[170px] text-[12px]">
									<SelectValue />
								</SelectTrigger>
								<SelectContent align="end">
									<SelectItem value="bar">{t("chart.bar")}</SelectItem>
									<SelectItem value="line">{t("chart.line")}</SelectItem>
									<SelectItem value="area">{t("chart.area")}</SelectItem>
								</SelectContent>
							</Select>
						</Row>
						<Row label={t("pricing.title")}>
							<div className="flex items-center gap-3">
								{pricingStatus ? (
									<span className="text-[12px] text-muted-foreground tabular">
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
									variant="outline"
									size="sm"
									onClick={() => setPricingOpen(true)}
								>
									{t("pricing.configure")}
								</Button>
							</div>
						</Row>
						<Row label={t("harnesses.dataSources")}>
							<Link
								to="/harnesses"
								className="text-[12px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
							>
								{t("harnesses.viewDataSources")}
							</Link>
						</Row>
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
			<h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
				{title}
			</h2>
			<div className="mt-2 divide-y divide-border/70 rounded-lg border border-border/80 bg-card px-4">
				{children}
			</div>
		</section>
	);
}

function Row({
	label,
	description,
	children,
}: {
	label: string;
	description?: string;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-4 py-3">
			<div className="min-w-0 flex-1">
				<div className="text-[12.5px] text-foreground">{label}</div>
				{description ? (
					<div className="mt-0.5 text-[11px] text-muted-foreground">
						{description}
					</div>
				) : null}
			</div>
			<div className="shrink-0">{children}</div>
		</div>
	);
}
