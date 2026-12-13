import {
	filterVisibleAntigravityWindows,
	formatMenuBarReadout,
	resolveWindowRemainingPercent,
	selectMenuBarWindow,
} from "@shared/quota-display";
import type {
	AppSettings,
	QuotaProviderId,
	QuotaProviderSnapshot,
	QuotaStatusPayload,
	QuotaWindow,
	TrayIconStyle,
	TrayMergedSource,
	TrayResetTimeStyle,
	TrayTextMode,
} from "@shared/types";
import { cn } from "cn";
import { useId, useMemo } from "react";
import { QuotaBrandMark } from "~/components/quota-brand-mark";
import { QUOTA_PROVIDER_META } from "~/components/quota-format";
import { useT } from "~/lib/i18n";

const MAX_UNMERGED_PREVIEW_ITEMS = 6;

export interface MenuBarPreviewItem {
	providerId: QuotaProviderId;
	label: string;
	snapshot: QuotaProviderSnapshot;
	selectedWindow: QuotaWindow | null;
	primaryRemaining: number;
	secondaryRemaining: number | null;
	resetsAt: number | null;
	stale: boolean;
}

export function resolveEffectiveTrayIconStyle(
	settings: AppSettings,
): TrayIconStyle {
	if (
		settings.trayIconStyle === "brand_with_text" ||
		settings.trayIconStyle === "meter" ||
		settings.trayIconStyle === "meter_with_text"
	) {
		return settings.trayIconStyle;
	}
	if (
		settings.showTrayWindowTitle === false ||
		settings.trayDisplayMode === "icon_only"
	) {
		return "meter";
	}
	if (
		settings.trayDisplayMode === "lowest_remaining" ||
		settings.trayDisplayMode === "primary_provider"
	) {
		return "meter_with_text";
	}
	return "brand_with_text";
}

export function resolveEffectiveTrayMergedSource(
	settings: AppSettings,
): TrayMergedSource {
	if (
		settings.trayMergedSource === "current_selection" ||
		settings.trayMergedSource === "auto" ||
		settings.trayMergedSource === "lowest_remaining" ||
		settings.trayMergedSource === "primary_provider"
	) {
		return settings.trayMergedSource;
	}
	if (settings.trayDisplayMode === "lowest_remaining") {
		return "lowest_remaining";
	}
	if (settings.trayDisplayMode === "primary_provider") {
		return "primary_provider";
	}
	return "current_selection";
}

function clampPercent(value: number): number {
	return Math.max(0, Math.min(100, value));
}

function pickSecondaryWindow(
	windows: readonly QuotaWindow[],
	primary: QuotaWindow | null,
): QuotaWindow | null {
	return (
		windows.find(
			(window) =>
				window !== primary &&
				window.id !== primary?.id &&
				resolveWindowRemainingPercent(window) !== null,
		) ?? null
	);
}

function resolveSnapshotForPreview(
	snapshot: QuotaProviderSnapshot,
	preference: string,
): QuotaProviderSnapshot {
	const visibleWindows = filterVisibleAntigravityWindows(snapshot);
	if (visibleWindows === snapshot.windows) {
		return snapshot;
	}
	if (preference === "auto") {
		return { ...snapshot, windows: visibleWindows };
	}
	const visibleSnapshot: QuotaProviderSnapshot = {
		...snapshot,
		windows: visibleWindows,
	};
	const visibleMatch = selectMenuBarWindow(visibleSnapshot, preference);
	const fullMatch = selectMenuBarWindow(snapshot, preference);
	if (fullMatch && visibleMatch?.id !== fullMatch.id) {
		return snapshot;
	}
	return visibleSnapshot;
}

function buildPreviewItemFromSnapshot(
	snapshot: QuotaProviderSnapshot,
	settings: AppSettings,
	nowMs: number,
): MenuBarPreviewItem | null {
	const rawPref = settings.trayProviderWindows?.[snapshot.providerId];
	const preference = rawPref?.trim() || "auto";
	const effectiveSnapshot = resolveSnapshotForPreview(snapshot, preference);
	const primaryWindow = selectMenuBarWindow(
		effectiveSnapshot,
		preference,
		nowMs,
	);
	const primaryRemaining = primaryWindow
		? resolveWindowRemainingPercent(primaryWindow)
		: null;
	if (primaryRemaining === null || !primaryWindow) {
		return null;
	}

	const secondaryWindow = pickSecondaryWindow(
		effectiveSnapshot.windows,
		primaryWindow,
	);
	const secondaryRemaining = secondaryWindow
		? resolveWindowRemainingPercent(secondaryWindow)
		: null;

	return {
		providerId: snapshot.providerId,
		label:
			QUOTA_PROVIDER_META[snapshot.providerId]?.displayName ??
			snapshot.displayName ??
			snapshot.providerId,
		snapshot: effectiveSnapshot,
		selectedWindow: primaryWindow,
		primaryRemaining: Math.round(clampPercent(primaryRemaining)),
		secondaryRemaining:
			secondaryRemaining !== null
				? Math.round(clampPercent(secondaryRemaining))
				: null,
		resetsAt:
			primaryWindow.resetsAt !== null && Number.isFinite(primaryWindow.resetsAt)
				? primaryWindow.resetsAt
				: null,
		stale: snapshot.stale,
	};
}

function buildSampleSnapshots(nowMs: number): QuotaProviderSnapshot[] {
	const hourMs = 3_600_000;
	const dayMs = 86_400_000;
	return [
		{
			providerId: "antigravity",
			accountKey: "sample-antigravity",
			displayName: QUOTA_PROVIDER_META.antigravity.displayName,
			harnessId: "antigravity",
			credentialStatus: "valid",
			fetchStatus: "ok",
			authSource: "local_rpc",
			planName: "Ultra",
			accountLabel: null,
			windows: [
				{
					id: "antigravity-quota-summary-gemini-5h",
					label: "Gemini 5-hour",
					usedPercent: 10,
					remainingPercent: 90,
					windowMinutes: 300,
					resetsAt: nowMs + 2 * hourMs,
					resetDescription: null,
					usedAmount: null,
					limitAmount: null,
					unit: null,
					isPrimary: true,
					paceExpectedPercent: 60,
				},
				{
					id: "antigravity-quota-summary-gemini-weekly",
					label: "Gemini weekly",
					usedPercent: 16,
					remainingPercent: 84,
					windowMinutes: 10_080,
					resetsAt: nowMs + 3 * dayMs + 4 * hourMs,
					resetDescription: null,
					usedAmount: null,
					limitAmount: null,
					unit: null,
					isPrimary: false,
					paceExpectedPercent: 55,
				},
			],
			extraUsage: null,
			resetCreditsCount: null,
			errorCode: null,
			errorMessage: null,
			fetchedAt: nowMs,
			lastValidAt: nowMs,
			stale: false,
		},
		{
			providerId: "codex",
			accountKey: "sample-codex",
			displayName: QUOTA_PROVIDER_META.codex.displayName,
			harnessId: "codex",
			credentialStatus: "valid",
			fetchStatus: "ok",
			authSource: "credential_file",
			planName: "Pro",
			accountLabel: null,
			windows: [
				{
					id: "primary",
					label: "5-hour session",
					usedPercent: 10,
					remainingPercent: 90,
					windowMinutes: 300,
					resetsAt: nowMs + 110 * 60_000,
					resetDescription: null,
					usedAmount: null,
					limitAmount: null,
					unit: null,
					isPrimary: true,
					paceExpectedPercent: 63,
				},
				{
					id: "secondary",
					label: "Weekly",
					usedPercent: 6,
					remainingPercent: 94,
					windowMinutes: 10_080,
					resetsAt: nowMs + 4 * dayMs,
					resetDescription: null,
					usedAmount: null,
					limitAmount: null,
					unit: null,
					isPrimary: false,
					paceExpectedPercent: 43,
				},
			],
			extraUsage: null,
			resetCreditsCount: null,
			errorCode: null,
			errorMessage: null,
			fetchedAt: nowMs,
			lastValidAt: nowMs,
			stale: false,
		},
	];
}

function buildSamplePreviewItems(
	nowMs: number,
	settings: AppSettings,
): MenuBarPreviewItem[] {
	return buildSampleSnapshots(nowMs)
		.map((snapshot) => buildPreviewItemFromSnapshot(snapshot, settings, nowMs))
		.filter((item): item is MenuBarPreviewItem => item !== null);
}

function extractActivePreviewItems(
	quotasPayload: QuotaStatusPayload | null | undefined,
	settings: AppSettings,
	nowMs: number,
): MenuBarPreviewItem[] {
	if (!quotasPayload || !Array.isArray(quotasPayload.providers)) {
		return [];
	}

	const disabled = new Set(
		(quotasPayload.configs ?? [])
			.filter((cfg) => !cfg.enabled)
			.map((cfg) => cfg.providerId),
	);
	const byProvider = new Map<QuotaProviderId, MenuBarPreviewItem>();

	for (const snapshot of quotasPayload.providers) {
		if (disabled.has(snapshot.providerId)) continue;
		if (
			snapshot.credentialStatus !== "valid" &&
			snapshot.credentialStatus !== "refresh_pending"
		) {
			continue;
		}
		const candidate = buildPreviewItemFromSnapshot(snapshot, settings, nowMs);
		if (!candidate) continue;

		const existing = byProvider.get(snapshot.providerId);
		if (
			!existing ||
			(existing.stale && !candidate.stale) ||
			(existing.stale === candidate.stale &&
				candidate.primaryRemaining < existing.primaryRemaining)
		) {
			byProvider.set(snapshot.providerId, candidate);
		}
	}

	return [...byProvider.values()];
}

export function selectMenuBarPreviewItems(
	quotasPayload: QuotaStatusPayload | null | undefined,
	settings: AppSettings,
	nowMs = Date.now(),
): MenuBarPreviewItem[] {
	const activeItems = extractActivePreviewItems(quotasPayload, settings, nowMs);
	const candidates = (
		quotasPayload ? activeItems : buildSamplePreviewItems(nowMs, settings)
	).filter((item) => !settings.trayHiddenProviders?.includes(item.providerId));
	const mergeIcons = settings.trayMergeIcons ?? true;

	if (!mergeIcons) {
		return candidates
			.sort((a, b) => a.label.localeCompare(b.label))
			.slice(0, MAX_UNMERGED_PREVIEW_ITEMS);
	}

	const mergedSource = resolveEffectiveTrayMergedSource(settings);
	const sortFreshFirst = (
		left: MenuBarPreviewItem,
		right: MenuBarPreviewItem,
	) =>
		Number(left.stale) - Number(right.stale) ||
		left.primaryRemaining - right.primaryRemaining;
	const sortLowestFirst = (
		left: MenuBarPreviewItem,
		right: MenuBarPreviewItem,
	) =>
		left.primaryRemaining - right.primaryRemaining ||
		Number(left.stale) - Number(right.stale);

	if (mergedSource === "lowest_remaining") {
		const lowest = [...candidates].sort(sortLowestFirst)[0];
		return lowest ? [lowest] : [];
	}

	if (mergedSource === "current_selection") {
		if (settings.traySelectedProvider) {
			const selected = candidates.find(
				(item) => item.providerId === settings.traySelectedProvider,
			);
			if (selected) return [selected];
		}
		if (settings.trayPrimaryProvider) {
			const preferred = candidates.find(
				(item) => item.providerId === settings.trayPrimaryProvider,
			);
			if (preferred) return [preferred];
		}
		const fallback = [...candidates].sort(sortFreshFirst)[0];
		return fallback ? [fallback] : [];
	}

	if (settings.trayPrimaryProvider) {
		const preferred = candidates.find(
			(item) => item.providerId === settings.trayPrimaryProvider,
		);
		if (preferred) return [preferred];
	}

	const fallback = [...candidates].sort(sortFreshFirst)[0];
	return fallback ? [fallback] : [];
}

export function formatMenuBarReadoutText(
	item: MenuBarPreviewItem,
	options: {
		textMode: TrayTextMode;
		showUsed: boolean;
		resetTimeStyle: TrayResetTimeStyle;
		showWindowLabel?: boolean;
		windowPreference?: string | null;
		trayProviderWindows?: Partial<Record<QuotaProviderId, string>>;
		nowMs?: number;
	},
): string {
	return formatMenuBarReadout(item.snapshot, {
		trayProviderWindows: options.trayProviderWindows,
		windowPreference: options.windowPreference,
		trayTextMode: options.textMode,
		trayShowUsed: options.showUsed,
		trayResetTimeStyle: options.resetTimeStyle,
		trayShowWindowLabel: options.showWindowLabel ?? true,
		nowMs: options.nowMs,
	}).text;
}

interface MeterBarSpec {
	x: number;
	y: number;
	w: number;
	h: number;
	r: number;
	percent: number | null;
}

function DualBarMeterSvg({
	primaryPercent,
	secondaryPercent,
	stale,
}: {
	primaryPercent: number;
	secondaryPercent: number | null;
	stale: boolean;
}) {
	const rawId = useId().replace(/:/g, "");
	const hasSecondary = secondaryPercent !== null;
	const bars: MeterBarSpec[] = hasSecondary
		? [
				{ x: 3, y: 5, w: 30, h: 12, r: 6, percent: primaryPercent },
				{ x: 3, y: 23, w: 30, h: 8, r: 4, percent: secondaryPercent },
			]
		: [
				{ x: 3, y: 6, w: 30, h: 16, r: 8, percent: primaryPercent },
				{ x: 3, y: 26, w: 30, h: 6, r: 3, percent: null },
			];

	const trackFillOpacity = stale ? 0.16 : 0.24;
	const trackStrokeOpacity = stale ? 0.28 : 0.44;
	const fillOpacity = stale ? 0.55 : 1;

	return (
		<svg
			viewBox="0 0 36 36"
			width={18}
			height={18}
			aria-hidden="true"
			className="size-[18px] shrink-0 text-foreground"
		>
			<defs>
				{bars.map((bar, index) => (
					<clipPath key={bar.y} id={`${rawId}-bar-${index}`}>
						<rect
							x={bar.x}
							y={bar.y}
							width={bar.w}
							height={bar.h}
							rx={bar.r}
							ry={bar.r}
						/>
					</clipPath>
				))}
			</defs>
			{bars.map((bar, index) => {
				const isEmptySecondary = bar.percent === null;
				const fillWidth =
					bar.percent === null
						? 0
						: Math.round((bar.w * clampPercent(bar.percent)) / 100);
				return (
					<g key={bar.y}>
						<rect
							x={bar.x + 0.8}
							y={bar.y + 0.8}
							width={bar.w - 1.6}
							height={bar.h - 1.6}
							rx={Math.max(1, bar.r - 0.8)}
							ry={Math.max(1, bar.r - 0.8)}
							fill="currentColor"
							fillOpacity={
								isEmptySecondary ? trackFillOpacity * 0.45 : trackFillOpacity
							}
							stroke="currentColor"
							strokeWidth={1.6}
							strokeOpacity={
								isEmptySecondary
									? trackStrokeOpacity * 0.55
									: trackStrokeOpacity
							}
						/>
						{fillWidth > 0 ? (
							<g clipPath={`url(#${rawId}-bar-${index})`}>
								<rect
									x={bar.x}
									y={bar.y}
									width={fillWidth}
									height={bar.h}
									fill="currentColor"
									fillOpacity={fillOpacity}
								/>
							</g>
						) : null}
					</g>
				);
			})}
		</svg>
	);
}

export function MenuBarPreview({
	settings,
	quotasPayload,
	className,
	nowMs: nowMsOverride,
}: {
	settings: AppSettings;
	quotasPayload?: QuotaStatusPayload | null;
	className?: string;
	nowMs?: number;
}) {
	const t = useT();
	const defaultNowMs = Date.now();
	const nowMs = nowMsOverride ?? defaultNowMs;
	const iconStyle = resolveEffectiveTrayIconStyle(settings);
	const textMode: TrayTextMode = settings.trayTextMode ?? "percent";
	const showUsed = settings.trayShowUsed ?? false;
	const showWindowLabel = settings.trayShowWindowLabel ?? true;
	const resetTimeStyle: TrayResetTimeStyle =
		settings.trayResetTimeStyle ?? "countdown";

	const items = useMemo(
		() => selectMenuBarPreviewItems(quotasPayload, settings, nowMs),
		[quotasPayload, settings, nowMs],
	);

	return (
		<div
			data-menu-bar-preview
			data-preview-style={iconStyle}
			className={cn(
				"flex items-center justify-between gap-3 rounded-xl border border-border-subtle/80 bg-surface/55 px-4 py-2.5",
				className,
			)}
		>
			<span className="shrink-0 select-none text-[11px] font-medium text-muted-foreground">
				{t("settings.tray.preview")}
			</span>

			<div className="flex flex-wrap items-center justify-end gap-3">
				{!items.length && (
					<span className="text-xs text-muted-foreground">
						{t("quotas.popover.empty")}
					</span>
				)}
				{items.map((item) => {
					const primaryFill = showUsed
						? clampPercent(100 - item.primaryRemaining)
						: clampPercent(item.primaryRemaining);
					const secondaryFill =
						item.secondaryRemaining !== null
							? showUsed
								? clampPercent(100 - item.secondaryRemaining)
								: clampPercent(item.secondaryRemaining)
							: null;
					const readoutText =
						iconStyle === "meter" || textMode === "icon_only"
							? null
							: formatMenuBarReadoutText(item, {
									textMode,
									showUsed,
									resetTimeStyle,
									showWindowLabel,
									trayProviderWindows: settings.trayProviderWindows,
									nowMs,
								}) || null;

					return (
						<div
							key={item.providerId}
							title={item.label}
							data-preview-provider={item.providerId}
							className="inline-flex select-none items-center gap-1.5"
						>
							{iconStyle === "brand_with_text" ? (
								<QuotaBrandMark
									providerId={item.providerId}
									className="size-[16px] text-foreground"
								/>
							) : (
								<DualBarMeterSvg
									primaryPercent={primaryFill}
									secondaryPercent={secondaryFill}
									stale={item.stale}
								/>
							)}
							{readoutText ? (
								<span
									data-preview-readout
									className="text-[12px] font-medium leading-none tracking-[-0.01em] text-foreground tabular-nums"
								>
									{readoutText}
								</span>
							) : null}
						</div>
					);
				})}
			</div>
		</div>
	);
}
