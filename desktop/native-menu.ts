import { dlopen, FFIType, ptr } from "bun:ffi";
import path from "node:path";
import {
	computeWindowPace,
	filterVisibleAntigravityWindows,
	PROVIDER_ACCENT_COLORS,
	resolveWindowRemainingPercent,
	selectMenuBarWindow,
} from "@shared/quota-display";
import type {
	AppSettings,
	QuotaProviderId,
	QuotaStatusPayload,
} from "@shared/types";
import {
	formatDurationSecondsLocalized,
	formatExtraUsageValueLocalized,
	formatQuotaPlanName,
	formatResetCountdownLocalized,
	formatWindowAmountLocalized,
	getQuotaSnapshotState,
	getQuotaStateMeta,
	localizeExtraUsageLabel,
	localizeQuotaWindowLabel,
	sortQuotaSnapshots,
	sortQuotaWindows,
	type TranslateFn,
} from "../app/components/quota-format";
import { LOCALE_RESOURCES } from "../app/lib/locale-resources";
import type { NativeStatusBar } from "./tray";
import { formatTrayResetLabel, normalizeTrayLocale } from "./tray-locales";

export function nativeMenuModel(
	payload: QuotaStatusPayload | null,
	settings: AppSettings,
	visible: boolean,
	now = Date.now(),
) {
	const locale = normalizeTrayLocale(settings.locale);
	const t: TranslateFn = (key, args) =>
		LOCALE_RESOURCES[locale][key].replace(/{{(\w+)}}/g, (_, name) =>
			String(args?.[name] ?? ""),
		);
	const disabled = new Set(
		payload?.configs.filter((c) => !c.enabled).map((c) => c.providerId),
	);
	const used = settings.trayShowUsed;
	const percent = (remaining: number | null) =>
		remaining === null ? null : Math.round(used ? 100 - remaining : remaining);
	const providers = sortQuotaSnapshots(payload?.providers ?? [])
		.filter(
			(s) =>
				!disabled.has(s.providerId) &&
				(s.windows.length || s.extraUsage?.enabled || s.resetCreditsCount),
		)
		.map((s) => {
			const id = s.providerId;
			const primary = selectMenuBarWindow(
				s,
				settings.trayProviderWindows?.[id],
				now,
			);
			const state = getQuotaSnapshotState(s);
			const rows = sortQuotaWindows(filterVisibleAntigravityWindows(s)).map(
				(w) => {
					const fill = percent(resolveWindowRemainingPercent(w));
					const pace = computeWindowPace(w, id, now);
					const reset = formatTrayResetLabel(
						w.resetsAt,
						now,
						locale,
						settings.trayResetTimeStyle,
					);
					const amount = formatWindowAmountLocalized(t, w);
					const forecast = pace?.willLastToReset
						? t("quotas.pace.lastsUntilReset")
						: pace?.etaSeconds != null
							? t("quotas.pace.runsOutIn", {
									time: formatDurationSecondsLocalized(t, pace.etaSeconds),
								})
							: "";
					return {
						title: localizeQuotaWindowLabel(t, w),
						value:
							fill === null
								? w.unit?.toLowerCase() === "unlimited"
									? t("quotas.unlimited")
									: (amount ?? "")
								: t(used ? "quotas.percentUsed" : "quotas.percentLeft", {
										percent: fill,
									}),
						reset: reset ?? w.resetDescription ?? "",
						fill,
						marker:
							pace && pace.stage !== "on_track"
								? percent(100 - pace.expectedUsedPercent)
								: null,
						warning: !!pace && pace.deltaPercent > 0,
						note:
							pace && pace.stage !== "on_track"
								? t(
										pace.deltaPercent < 0
											? "quotas.pace.inReserve"
											: "quotas.pace.inDeficit",
										{ percent: Math.round(Math.abs(pace.deltaPercent)) },
									)
								: fill !== null
									? (amount ?? "")
									: "",
						forecast,
						hint: pace?.showsHeadroomHint ? t("quotas.pace.headroomHint") : "",
					};
				},
			);
			const credits =
				s.resetCredits?.filter(
					(c) => c.expiresAt === null || c.expiresAt > now,
				) ?? [];
			const count = s.resetCredits?.length
				? credits.length
				: s.resetCreditsCount;
			const expiry = Math.min(...credits.map((c) => c.expiresAt ?? Infinity));
			const extra = s.extraUsage;
			return {
				id,
				token: providerIds.indexOf(id) + 1,
				name: s.displayName,
				plan: formatQuotaPlanName(s.planName) ?? "",
				color: PROVIDER_ACCENT_COLORS[id],
				fill: primary ? percent(resolveWindowRemainingPercent(primary)) : null,
				status: payload?.refreshing
					? t("quotas.popover.refreshing")
					: state !== "healthy"
						? t(getQuotaStateMeta(state).labelKey)
						: t("quotas.lastRefreshed", {
								time: new Date(s.fetchedAt).toLocaleTimeString(locale, {
									hour: "2-digit",
									minute: "2-digit",
								}),
							}),
				rows,
				details: [
					...(count
						? [
								{
									title: t("quotas.resetCredits"),
									value: t("quotas.resetCreditsAvailable", { count }),
									time: formatResetCountdownLocalized(t, expiry, now) ?? "",
								},
							]
						: []),
					...(extra?.enabled
						? [
								{
									title: localizeExtraUsageLabel(t, extra),
									value: formatExtraUsageValueLocalized(t, extra),
									time: "",
								},
							]
						: []),
				],
			};
		});
	return {
		providers,
		overview: t("quotas.popover.overview"),
		empty: t("quotas.popover.empty"),
		actions: [
			{ label: t("quotas.popover.openQuotas"), key: "" },
			{
				label: t(
					payload?.refreshing
						? "quotas.popover.refreshing"
						: "quotas.popover.refresh",
				),
				key: "r",
				disabled: !!payload?.refreshing,
			},
			{ label: t("quotas.popover.menuBarSettings"), key: "," },
			{
				label: t(
					visible ? "quotas.popover.hideWindow" : "quotas.popover.showWindow",
				),
				key: "",
			},
			{ label: t("updates.checkNow"), key: "" },
			{ label: t("quotas.popover.quit"), key: "q" },
		],
	};
}

const providerIds = Object.keys(PROVIDER_ACCENT_COLORS) as QuotaProviderId[];

export function loadNativeMenu(
	views: string,
	dispatch: (command: number, provider: QuotaProviderId | null) => void,
): NativeStatusBar | null {
	if (process.platform !== "darwin") return null;
	try {
		const { symbols } = dlopen(path.join(views, "../quota-menu.dylib"), {
			syncStatusItems: { args: [FFIType.ptr], returns: FFIType.bool },
			nextMenuEvent: { args: [], returns: FFIType.i32 },
			removeStatusItems: { args: [], returns: FFIType.void },
		});
		const events = setInterval(() => {
			for (
				let value = symbols.nextMenuEvent();
				value >= 0;
				value = symbols.nextMenuEvent()
			) {
				dispatch(value % 100, providerIds[Math.floor(value / 100) - 1] ?? null);
			}
		}, 100);
		return {
			sync(payload, settings, visible, items, choices) {
				const data = Buffer.from(
					`${JSON.stringify({
						...nativeMenuModel(payload, settings, visible),
						icons: path.join(views, "mainview/tray-providers"),
						selected: settings.traySelectedProvider ?? null,
						items,
						choices,
					})}\0`,
				);
				return symbols.syncStatusItems(ptr(data));
			},
			remove() {
				clearInterval(events);
				symbols.removeStatusItems();
			},
		};
	} catch (error) {
		console.warn("Native menu unavailable", error);
		return null;
	}
}
