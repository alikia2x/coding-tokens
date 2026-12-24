import {
	canonicalizeAntigravityWindowId,
	NAMED_WINDOW_SHORT_LABELS,
} from "@shared/quota-display";
import type {
	AppSettings,
	QuotaProviderId,
	QuotaProviderSnapshot,
	QuotaStatusPayload,
	TrayIconStyle,
	TrayMergedSource,
	TrayResetTimeStyle,
	TrayTextMode,
} from "@shared/types";
import { cn } from "cn";
import type { ReactNode } from "react";
import { QuotaBrandMark } from "~/components/quota-brand-mark";
import {
	localizeQuotaWindowLabel,
	QUOTA_PROVIDER_META,
	type TranslateFn,
} from "~/components/quota-format";
import {
	MenuBarPreview,
	resolveEffectiveTrayIconStyle,
	resolveEffectiveTrayMergedSource,
} from "~/components/settings/menu-bar-preview";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { formatNumber } from "~/lib/format";
import { type TranslationKey, useT } from "~/lib/i18n";
import { useQuotas, useStatus } from "~/lib/queries";
import { useSettings } from "~/lib/settings";
import { isMacOS } from "~/lib/use-app-shortcuts";

export interface SettingEntry {
	id: string;
	label: string;
	description?: string;
	descriptionClassName?: string;
	keywords?: string;
	disabled?: boolean;
	control: ReactNode;
}

export interface ProviderWindowOption {
	value: string;
	label: string;
	shortLabel?: string;
}

interface TrayProviderItem {
	providerId: QuotaProviderId;
	snapshot: QuotaProviderSnapshot | null;
}

const TRAY_TEXT_MODES: ReadonlyArray<{
	value: TrayTextMode;
	labelKey: TranslationKey;
}> = [
	{ value: "percent", labelKey: "settings.tray.textModePercent" },
	{ value: "reset_time", labelKey: "settings.tray.textModeResetTime" },
	{ value: "both", labelKey: "settings.tray.textModeBoth" },
	{ value: "pace", labelKey: "settings.tray.textModePace" },
	{ value: "icon_only", labelKey: "settings.tray.textModeIconOnly" },
];

const TRAY_MERGED_SOURCES: ReadonlyArray<{
	value: TrayMergedSource;
	labelKey: TranslationKey;
}> = [
	{
		value: "current_selection",
		labelKey: "settings.tray.mergedSourceCurrent",
	},
	{ value: "lowest_remaining", labelKey: "settings.tray.mergedSourceLowest" },
	{ value: "primary_provider", labelKey: "settings.tray.mergedSourcePrimary" },
	{ value: "auto", labelKey: "settings.tray.mergedSourceAuto" },
];

const ANTIGRAVITY_CANONICAL_WINDOWS = [
	{
		id: "antigravity-quota-summary-gemini-5h",
		legacyId: "gemini_5h",
		label: "Gemini 5-hour",
		windowMinutes: 300,
	},
	{
		id: "antigravity-quota-summary-gemini-weekly",
		legacyId: "gemini_weekly",
		label: "Gemini weekly",
		windowMinutes: 10_080,
	},
	{
		id: "antigravity-quota-summary-3p-5h",
		legacyId: "3p_5h",
		label: "Claude/GPT 5-hour",
		windowMinutes: 300,
	},
	{
		id: "antigravity-quota-summary-3p-weekly",
		legacyId: "3p_weekly",
		label: "Claude/GPT weekly",
		windowMinutes: 10_080,
	},
] as const;

const QUOTA_REFRESH_OPTIONS = [1, 5, 15, 30, 60] as const;

export function getTraySectionTitleKey(
	desktopPlatform?: string | null,
): TranslationKey {
	if (desktopPlatform === "win32" || desktopPlatform === "linux") {
		return "settings.tray.sectionSystemTray";
	}
	return "settings.tray.section";
}

export function getProviderWindowOptions(
	providerId: QuotaProviderId,
	snapshot: QuotaProviderSnapshot | null | undefined,
	t: TranslateFn,
): ProviderWindowOption[] {
	const options: ProviderWindowOption[] = [
		{ value: "auto", label: t("settings.tray.windowAuto") },
	];
	const seenValues = new Set<string>(["auto"]);

	if (providerId === "antigravity") {
		const canonicalLegacyIds = new Set<string>();
		for (const item of ANTIGRAVITY_CANONICAL_WINDOWS) {
			seenValues.add(item.id);
			canonicalLegacyIds.add(item.legacyId);
			options.push({
				value: item.id,
				label: localizeQuotaWindowLabel(t, {
					id: item.id,
					label: item.label,
					windowMinutes: item.windowMinutes,
				}),
				shortLabel: NAMED_WINDOW_SHORT_LABELS[item.id],
			});
		}

		for (const win of snapshot?.windows ?? []) {
			if (seenValues.has(win.id) || canonicalLegacyIds.has(win.id)) {
				continue;
			}
			seenValues.add(win.id);
			options.push({
				value: win.id,
				label: localizeQuotaWindowLabel(t, win),
				shortLabel: NAMED_WINDOW_SHORT_LABELS[win.id],
			});
		}
		return options;
	}

	const windows = snapshot?.windows ?? [];
	if (windows.length <= 1) {
		return options;
	}

	const sessionWindow = windows.find(
		(win) =>
			win.windowMinutes === 300 ||
			win.id === "five_hour" ||
			win.id === "session",
	);
	const weeklyWindow = windows.find(
		(win) =>
			win.windowMinutes === 10_080 ||
			win.id === "weekly" ||
			win.id === "seven_day",
	);
	const sessionLabel = t("settings.tray.windowSession");
	const weeklyLabel = t("settings.tray.windowWeekly");

	if (sessionWindow) {
		seenValues.add("session");
		options.push({
			value: "session",
			label: sessionLabel,
			shortLabel: "5h",
		});
	}
	if (weeklyWindow) {
		seenValues.add("weekly");
		options.push({
			value: "weekly",
			label: weeklyLabel,
			shortLabel: "W",
		});
	}

	for (const win of windows) {
		if (seenValues.has(win.id)) continue;
		const localized = localizeQuotaWindowLabel(t, win);
		if (
			sessionWindow &&
			win.id === sessionWindow.id &&
			localized === sessionLabel
		) {
			continue;
		}
		if (
			weeklyWindow &&
			win.id === weeklyWindow.id &&
			localized === weeklyLabel
		) {
			continue;
		}
		seenValues.add(win.id);
		options.push({
			value: win.id,
			label: localized,
		});
	}

	return options;
}

function normalizeProviderWindowValue(
	providerId: QuotaProviderId,
	rawValue: string | undefined,
	snapshot: QuotaProviderSnapshot | null | undefined,
	options: readonly ProviderWindowOption[],
): string {
	const trimmed = rawValue?.trim();
	if (!trimmed || trimmed === "auto") return "auto";
	const mapped =
		providerId === "antigravity"
			? canonicalizeAntigravityWindowId(trimmed)
			: trimmed;
	if (options.some((opt) => opt.value === mapped)) {
		return mapped;
	}
	if (snapshot) {
		const matched = snapshot.windows.find((win) => win.id === mapped);
		if (matched) {
			if (
				matched.windowMinutes === 300 &&
				options.some((opt) => opt.value === "session")
			) {
				return "session";
			}
			if (
				matched.windowMinutes === 10_080 &&
				options.some((opt) => opt.value === "weekly")
			) {
				return "weekly";
			}
		}
	}
	return "auto";
}

function getTrayProviders(
	quotasPayload?: QuotaStatusPayload | null,
	settings?: AppSettings,
): TrayProviderItem[] {
	const disabled = new Set<QuotaProviderId>();
	for (const cfg of quotasPayload?.configs ?? []) {
		if (!cfg.enabled) {
			disabled.add(cfg.providerId);
		}
	}

	const bestSnapshotByProvider = new Map<
		QuotaProviderId,
		QuotaProviderSnapshot
	>();
	for (const snapshot of quotasPayload?.providers ?? []) {
		if (disabled.has(snapshot.providerId)) continue;
		const existing = bestSnapshotByProvider.get(snapshot.providerId);
		if (
			!existing ||
			(existing.stale && !snapshot.stale) ||
			snapshot.windows.length > existing.windows.length
		) {
			bestSnapshotByProvider.set(snapshot.providerId, snapshot);
		}
	}

	const selectedIds = new Set<QuotaProviderId>();
	for (const [providerId, snapshot] of bestSnapshotByProvider) {
		if (
			snapshot.windows.length ||
			snapshot.extraUsage?.enabled ||
			snapshot.resetCreditsCount
		)
			selectedIds.add(providerId);
	}

	for (const [rawId, pref] of Object.entries(
		settings?.trayProviderWindows ?? {},
	)) {
		const providerId = rawId as QuotaProviderId;
		if (!pref || pref === "auto" || disabled.has(providerId)) continue;
		if (
			providerId === "antigravity" ||
			bestSnapshotByProvider.has(providerId)
		) {
			selectedIds.add(providerId);
		}
	}

	return [...selectedIds]
		.sort((left, right) => {
			const leftName = QUOTA_PROVIDER_META[left]?.displayName ?? left;
			const rightName = QUOTA_PROVIDER_META[right]?.displayName ?? right;
			return leftName.localeCompare(rightName);
		})
		.map((providerId) => ({
			providerId,
			snapshot: bestSnapshotByProvider.get(providerId) ?? null,
		}));
}

function ProviderWindowSelect({
	providerId,
	snapshot,
	settings,
	update,
	t,
}: {
	providerId: QuotaProviderId;
	snapshot: QuotaProviderSnapshot | null;
	settings: AppSettings;
	update: (partial: Partial<AppSettings>) => void;
	t: TranslateFn;
}) {
	const hidden = settings.trayHiddenProviders ?? [];
	const enabled = !hidden.includes(providerId);
	const toggle = (
		<Switch
			checked={enabled}
			aria-label={QUOTA_PROVIDER_META[providerId].displayName}
			onCheckedChange={(checked) =>
				update({
					trayHiddenProviders: checked
						? hidden.filter((id) => id !== providerId)
						: [...hidden, providerId],
					...(!checked && settings.traySelectedProvider === providerId
						? { traySelectedProvider: null }
						: {}),
					...(!checked && settings.trayPrimaryProvider === providerId
						? {
								trayPrimaryProvider: null,
								trayMergedSource: "current_selection" as const,
							}
						: {}),
				})
			}
		/>
	);
	if (
		!enabled ||
		(providerId !== "antigravity" &&
			(!snapshot || snapshot.windows.length <= 1))
	) {
		return toggle;
	}
	const options = getProviderWindowOptions(providerId, snapshot, t);
	const currentValue = normalizeProviderWindowValue(
		providerId,
		settings.trayProviderWindows?.[providerId],
		snapshot,
		options,
	);

	return (
		<div className="flex items-center gap-3">
			<Select
				value={currentValue}
				onValueChange={(value) =>
					update({
						trayProviderWindows: {
							...(settings.trayProviderWindows ?? {}),
							[providerId]: value,
						},
					})
				}
			>
				<SelectTrigger
					size="sm"
					className="w-[212px] text-[12px]"
					aria-label={
						QUOTA_PROVIDER_META[providerId]?.displayName ?? providerId
					}
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent align="end">
					{options.map((option) => (
						<SelectItem key={option.value} value={option.value}>
							<span className="inline-flex items-center gap-1.5">
								<span>{option.label}</span>
								{option.shortLabel ? (
									<span className="font-mono text-[10.5px] text-muted-foreground">
										{option.shortLabel}
									</span>
								) : null}
							</span>
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{toggle}
		</div>
	);
}

export function ResidentTrayDesktopNote({
	desktopPlatform,
	statusLoaded,
	t,
}: {
	desktopPlatform?: string | null;
	statusLoaded: boolean;
	t: TranslateFn;
}) {
	if (!statusLoaded || desktopPlatform) {
		return null;
	}
	return (
		<p className="mb-4 rounded-xl border border-border-subtle/70 bg-surface/45 px-3.5 py-2.5 text-[12px] leading-relaxed text-muted-foreground">
			{t("settings.tray.desktopOnlyNote")}
		</p>
	);
}

export function buildResidentTrayEntries({
	settings,
	update,
	t,
	quotasPayload,
	includeProviderWindowEntries = true,
	desktopPlatform,
}: {
	settings: AppSettings;
	update: (partial: Partial<AppSettings>) => void;
	t: TranslateFn;
	quotasPayload?: QuotaStatusPayload | null;
	includeProviderWindowEntries?: boolean;
	desktopPlatform?: string | null;
}): SettingEntry[] {
	const isMac = desktopPlatform ? desktopPlatform === "darwin" : isMacOS();
	const mergeIcons = settings.trayMergeIcons ?? true;
	const effectiveIconStyle: TrayIconStyle =
		resolveEffectiveTrayIconStyle(settings);
	const iconKind: "brand" | "meter" =
		effectiveIconStyle === "brand_with_text" ? "brand" : "meter";
	const effectiveTextMode: TrayTextMode =
		effectiveIconStyle === "meter"
			? "icon_only"
			: (settings.trayTextMode ?? "percent");
	const effectiveMergedSource: TrayMergedSource =
		resolveEffectiveTrayMergedSource(settings);
	const effectiveResetTimeStyle: TrayResetTimeStyle =
		settings.trayResetTimeStyle ?? "countdown";

	const showWindowLabelDisabled = effectiveTextMode === "icon_only";
	const mergedSourceDisabled = !mergeIcons;
	const primaryProviderDisabled =
		!mergeIcons ||
		effectiveMergedSource === "lowest_remaining" ||
		effectiveMergedSource === "current_selection";

	const primaryProviderValue = settings.trayPrimaryProvider ?? "__none__";
	const quotaRefreshValue = String(settings.quotaAutoRefreshMinutes ?? 5);
	const trayProviders = getTrayProviders(quotasPayload, settings);
	const visible = trayProviders.filter(
		({ providerId }) => !settings.trayHiddenProviders?.includes(providerId),
	);

	const entries: SettingEntry[] = [
		{
			id: "tray-merge-icons",
			label: t("settings.tray.mergeIcons"),
			description: t("settings.tray.mergeIconsHint"),
			keywords:
				"tray menu bar merge icons separate multiple 托盘 菜单栏 合并 图标",
			control: (
				<Switch
					checked={mergeIcons}
					onCheckedChange={(checked) => update({ trayMergeIcons: checked })}
					aria-label={t("settings.tray.mergeIcons")}
				/>
			),
		},
		{
			id: "tray-icon-style",
			label: t("settings.tray.iconStyle"),
			description: t("settings.tray.iconStyleHint"),
			keywords:
				"tray menu bar style brand meter icon progress bar 托盘 菜单栏 样式 图标 进度条",
			control: (
				<Select
					value={iconKind}
					onValueChange={(value) => {
						if (value !== "brand" && value !== "meter") {
							return;
						}
						update({
							trayIconStyle:
								value === "brand"
									? "brand_with_text"
									: effectiveTextMode === "icon_only"
										? "meter"
										: "meter_with_text",
							trayTextMode: effectiveTextMode,
						});
					}}
				>
					<SelectTrigger size="sm" className="w-[196px] text-[12px]">
						<SelectValue />
					</SelectTrigger>
					<SelectContent align="end">
						<SelectItem value="brand">
							{t("settings.tray.styleBrand")}
						</SelectItem>
						<SelectItem value="meter">
							{t("settings.tray.styleMeter")}
						</SelectItem>
					</SelectContent>
				</Select>
			),
		},
		{
			id: "tray-text-mode",
			label: t("settings.tray.textMode"),
			description: t("settings.tray.textModeHint"),
			keywords:
				"tray menu bar readout text percent reset time pace icon only 托盘 菜单栏 文字 百分比 重置 节奏 仅图标",
			control: (
				<Select
					value={effectiveTextMode}
					onValueChange={(value) => {
						const nextTextMode = value as TrayTextMode;
						update({
							trayTextMode: nextTextMode,
							...(iconKind === "meter"
								? {
										trayIconStyle:
											nextTextMode === "icon_only"
												? "meter"
												: "meter_with_text",
									}
								: {}),
						});
					}}
				>
					<SelectTrigger size="sm" className="w-[196px] text-[12px]">
						<SelectValue />
					</SelectTrigger>
					<SelectContent align="end">
						{TRAY_TEXT_MODES.map((option) => (
							<SelectItem key={option.value} value={option.value}>
								{t(option.labelKey)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			),
		},
		{
			id: "tray-show-window-label",
			label: t("settings.tray.showWindowLabel"),
			description: t("settings.tray.showWindowLabelHint"),
			keywords:
				"tray menu bar window prefix label short g w 5h 托盘 菜单栏 窗口 简称 前缀",
			disabled: showWindowLabelDisabled,
			control: (
				<Switch
					checked={settings.trayShowWindowLabel ?? true}
					disabled={showWindowLabelDisabled}
					onCheckedChange={(checked) =>
						update({ trayShowWindowLabel: checked })
					}
					aria-label={t("settings.tray.showWindowLabel")}
				/>
			),
		},
		{
			id: "tray-merged-source",
			label: t("settings.tray.mergedSource"),
			description: t("settings.tray.mergedSourceHint"),
			keywords:
				"tray menu bar merged source current selection auto lowest primary 托盘 菜单栏 来源 当前 自动 最低 首选",
			disabled: mergedSourceDisabled,
			control: (
				<Select
					value={effectiveMergedSource}
					disabled={mergedSourceDisabled}
					onValueChange={(value) => {
						const source = value as TrayMergedSource;
						update({
							trayMergedSource: source,
						});
					}}
				>
					<SelectTrigger size="sm" className="w-[196px] text-[12px]">
						<SelectValue />
					</SelectTrigger>
					<SelectContent align="end">
						{TRAY_MERGED_SOURCES.map((option) => (
							<SelectItem key={option.value} value={option.value}>
								{t(option.labelKey)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			),
		},
		{
			id: "tray-primary-provider",
			label: t("settings.tray.primaryProvider"),
			description: t("settings.tray.primaryProviderHint"),
			keywords: "tray primary provider quota menu bar 托盘 菜单栏 额度 首选",
			disabled: primaryProviderDisabled,
			control: (
				<Select
					value={primaryProviderValue}
					disabled={primaryProviderDisabled}
					onValueChange={(value) =>
						update({
							trayPrimaryProvider:
								value === "__none__" ? null : (value as QuotaProviderId),
						})
					}
				>
					<SelectTrigger size="sm" className="w-[196px] text-[12px]">
						<SelectValue />
					</SelectTrigger>
					<SelectContent align="end">
						<SelectItem value="__none__">
							{t("settings.tray.primaryProviderAuto")}
						</SelectItem>
						{visible.map(({ providerId }) => (
							<SelectItem key={providerId} value={providerId}>
								{QUOTA_PROVIDER_META[providerId].displayName}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			),
		},
		{
			id: "tray-show-used",
			label: t("settings.tray.showUsed"),
			description: t("settings.tray.showUsedHint"),
			keywords:
				"tray menu bar used remaining percent invert 托盘 菜单栏 已用 剩余 百分比",
			control: (
				<Switch
					checked={settings.trayShowUsed ?? false}
					onCheckedChange={(checked) => update({ trayShowUsed: checked })}
					aria-label={t("settings.tray.showUsed")}
				/>
			),
		},
		{
			id: "tray-reset-time-style",
			label: t("settings.tray.resetTimeStyle"),
			description: t("settings.tray.resetTimeStyleHint"),
			keywords:
				"tray menu bar reset time countdown clock 托盘 菜单栏 重置 倒计时 时间",
			control: (
				<ToggleGroup
					type="single"
					size="sm"
					value={effectiveResetTimeStyle}
					onValueChange={(value) => {
						if (value !== "countdown" && value !== "clock") return;
						update({ trayResetTimeStyle: value });
					}}
				>
					<ToggleGroupItem value="countdown" className="px-2.5 text-[12px]">
						{t("settings.tray.resetTimeCountdown")}
					</ToggleGroupItem>
					<ToggleGroupItem value="clock" className="px-2.5 text-[12px]">
						{t("settings.tray.resetTimeClock")}
					</ToggleGroupItem>
				</ToggleGroup>
			),
		},
		{
			id: "launch-at-login",
			label: t("settings.tray.launchAtLogin"),
			description: t("settings.tray.launchAtLoginHint"),
			keywords:
				"launch at login autostart startup boot background 开机 自启 自动启动 登录 启动",
			control: (
				<Switch
					checked={settings.launchAtLogin ?? false}
					onCheckedChange={(checked) => update({ launchAtLogin: checked })}
					aria-label={t("settings.tray.launchAtLogin")}
				/>
			),
		},
		{
			id: "close-to-tray",
			label: t("settings.tray.closeToTray"),
			description: t("settings.tray.closeToTrayHint"),
			keywords: "tray menu bar resident hide close window 托盘 菜单栏 常驻",
			control: (
				<Switch
					checked={settings.closeToTray ?? true}
					onCheckedChange={(checked) => update({ closeToTray: checked })}
					aria-label={t("settings.tray.closeToTray")}
				/>
			),
		},
		...(isMac
			? [
					{
						id: "always-hide-dock-icon",
						label: t("settings.tray.alwaysHideDockIcon"),
						description: t("settings.tray.alwaysHideDockIconHint"),
						keywords:
							"dock icon macos always hide tray menu bar 程序坞 图标 始终 隐藏 常驻 托盘 菜单栏",
						control: (
							<Switch
								checked={settings.alwaysHideDockIcon ?? false}
								onCheckedChange={(checked) =>
									update({ alwaysHideDockIcon: checked })
								}
								aria-label={t("settings.tray.alwaysHideDockIcon")}
							/>
						),
					},
				]
			: []),
		{
			id: "quota-auto-refresh",
			label: t("settings.tray.quotaAutoRefresh"),
			description: t("settings.tray.quotaAutoRefreshHint"),
			keywords:
				"quota auto refresh interval polling minutes 额度 轮询 自动更新 托盘",
			control: (
				<Select
					value={quotaRefreshValue}
					onValueChange={(value) =>
						update({ quotaAutoRefreshMinutes: Number(value) })
					}
				>
					<SelectTrigger size="sm" className="w-[172px] text-[12px]">
						<SelectValue />
					</SelectTrigger>
					<SelectContent align="end">
						<SelectItem value="0">{t("settings.off")}</SelectItem>
						{QUOTA_REFRESH_OPTIONS.map((minutes) => (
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
	];

	if (includeProviderWindowEntries) {
		for (const { providerId, snapshot } of trayProviders) {
			const displayName =
				QUOTA_PROVIDER_META[providerId]?.displayName ?? providerId;
			entries.push({
				id: `tray-provider-window-${providerId}`,
				label: displayName,
				description: t("settings.tray.providerWindows"),
				keywords: `${displayName} ${providerId} tray menu bar window quota 托盘 菜单栏 窗口 额度`,
				control: (
					<ProviderWindowSelect
						providerId={providerId}
						snapshot={snapshot}
						settings={settings}
						update={update}
						t={t}
					/>
				),
			});
		}
	}

	return entries.filter((entry) => !entry.disabled);
}

export function useResidentTrayEntries({
	settings,
	update,
	t,
}: {
	settings: AppSettings;
	update: (partial: Partial<AppSettings>) => void;
	t: TranslateFn;
}): SettingEntry[] {
	const quotas = useQuotas();
	const status = useStatus();
	return buildResidentTrayEntries({
		settings,
		update,
		t,
		quotasPayload: quotas.data ?? null,
		desktopPlatform: status.data?.desktopPlatform,
	});
}

export function MenuBarSettingsPanel({
	showDesktopNote = true,
	snapshots,
	className,
}: {
	showDesktopNote?: boolean;
	snapshots?: readonly QuotaProviderSnapshot[];
	className?: string;
}) {
	const t = useT();
	const { settings, update } = useSettings();
	const quotas = useQuotas();
	const status = useStatus();
	const effectivePayload: QuotaStatusPayload | null =
		quotas.data ??
		(snapshots && snapshots.length > 0
			? {
					providers: [...snapshots],
					configs: [],
					refreshing: false,
					lastRefreshedAt: null,
					nextRefreshAt: null,
				}
			: null);
	const entries = buildResidentTrayEntries({
		settings,
		update,
		t,
		quotasPayload: effectivePayload,
		includeProviderWindowEntries: false,
		desktopPlatform: status.data?.desktopPlatform,
	});
	const trayProviders = getTrayProviders(effectivePayload, settings);

	return (
		<div className={className}>
			{showDesktopNote ? (
				<ResidentTrayDesktopNote
					desktopPlatform={status.data?.desktopPlatform}
					statusLoaded={status.data !== undefined}
					t={t}
				/>
			) : null}

			<MenuBarPreview
				settings={settings}
				quotasPayload={effectivePayload}
				className="mb-4"
			/>

			{trayProviders.length > 0 ? (
				<section className="mb-4">
					<div className="mb-2 select-none px-1">
						<h3 className="text-[12.5px] font-medium text-foreground">
							{t("settings.tray.providerWindows")}
						</h3>
						<p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
							{t("settings.tray.providerWindowsHint")}
						</p>
					</div>
					<div className="divide-y divide-border-subtle/70 rounded-xl border border-border-subtle/80 bg-card/40 px-4">
						{trayProviders.map(({ providerId, snapshot }) => {
							const displayName =
								QUOTA_PROVIDER_META[providerId]?.displayName ?? providerId;
							return (
								<div
									key={providerId}
									data-provider-window-row={providerId}
									className="flex flex-wrap items-center justify-between gap-4 py-3"
								>
									<div className="flex min-w-0 flex-1 select-none items-center gap-2.5">
										<QuotaBrandMark providerId={providerId} />
										<span className="truncate text-[13px] font-medium text-foreground">
											{displayName}
										</span>
									</div>
									<div className="shrink-0">
										<ProviderWindowSelect
											providerId={providerId}
											snapshot={snapshot}
											settings={settings}
											update={update}
											t={t}
										/>
									</div>
								</div>
							);
						})}
					</div>
				</section>
			) : null}
			<div className="divide-y divide-border-subtle/70 rounded-xl border border-border-subtle/80 bg-card/40 px-4">
				{entries.map((entry) => (
					<div
						key={entry.id}
						className="flex flex-wrap items-center justify-between gap-4 py-3.5"
					>
						<div
							className={cn(
								"min-w-0 flex-1 select-none",
								entry.disabled && "opacity-55",
							)}
						>
							<div className="text-[13px] font-medium text-foreground">
								{entry.label}
							</div>
							{entry.description ? (
								<div
									className={cn(
										"mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground",
										entry.descriptionClassName,
									)}
								>
									{entry.description}
								</div>
							) : null}
						</div>
						<div className="shrink-0">{entry.control}</div>
					</div>
				))}
			</div>
		</div>
	);
}
