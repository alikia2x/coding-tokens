import { dlopen, FFIType, ptr } from "bun:ffi";
import path from "node:path";
import { normalizeAppLocale } from "@shared/locale";
import {
	computeWindowPace,
	isUnlimitedUnit,
	PROVIDER_ACCENT_COLORS,
	resolveWindowRemainingPercent,
	selectMenuBarWindow,
} from "@shared/quota-display";
import {
	type AppSettings,
	QUOTA_PROVIDER_IDS,
	type QuotaProviderId,
	type QuotaStatusPayload,
} from "@shared/types";
import {
	formatDurationSecondsLocalized,
	formatExtraUsageValueLocalized,
	formatQuotaPlanName,
	formatResetCountdownLocalized,
	formatResetLabelLocalized,
	formatWindowAmountLocalized,
	getQuotaSnapshotState,
	getQuotaStateMeta,
	localizeExtraUsageLabel,
	localizeQuotaWindowLabel,
	sortQuotaSnapshots,
	sortQuotaWindows,
} from "../app/components/quota-format";
import { createLocaleTranslator } from "../app/lib/locale-resources";
import type {
	MacLoginItemAdapter,
	MacLoginItemStatus,
} from "./launch-at-login";
import { getOpenMainWindowLabel, type NativeStatusBar } from "./tray";

export interface NativeStatusBarHandle
	extends NativeStatusBar,
		MacLoginItemAdapter {
	syncAppActivation(regular: boolean, activateWindow: boolean): boolean;
	wasLaunchedAtLogin(): boolean;
}

function formatNativeMenuRefreshedTime(
	fetchedAt: number,
	locale: string,
	now: number,
	justNowLabel: string,
): string {
	if (!Number.isFinite(fetchedAt)) return "";
	const deltaMs = now - fetchedAt;
	if (deltaMs >= 0 && deltaMs < 24 * 3_600_000) {
		if (deltaMs < 60_000) {
			return justNowLabel;
		}
		try {
			const relative = new Intl.RelativeTimeFormat(locale, {
				numeric: "auto",
			});
			const minutes = Math.floor(deltaMs / 60_000);
			if (minutes < 60) {
				return relative.format(-minutes, "minute");
			}
			const hours = Math.floor(minutes / 60);
			return relative.format(-hours, "hour");
		} catch {
			// Fall back to local clock time when RelativeTimeFormat is unavailable.
		}
	}
	return new Date(fetchedAt).toLocaleTimeString(locale, {
		hour: "2-digit",
		minute: "2-digit",
	});
}

export function nativeMenuModel(
	payload: QuotaStatusPayload | null,
	settings: AppSettings,
	_visible: boolean,
	now = Date.now(),
) {
	const locale = normalizeAppLocale(settings.locale);
	const t = createLocaleTranslator(locale);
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
			const rows = sortQuotaWindows(s.windows).map((w) => {
				const fill = percent(resolveWindowRemainingPercent(w));
				const pace = computeWindowPace(w, id, now);
				const reset = formatResetLabelLocalized(
					t,
					w.resetsAt,
					now,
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
							? isUnlimitedUnit(w.unit)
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
			});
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
				token: QUOTA_PROVIDER_IDS.indexOf(id) + 1,
				name: s.displayName,
				plan: formatQuotaPlanName(s.planName) ?? "",
				color: PROVIDER_ACCENT_COLORS[id],
				fill: primary ? percent(resolveWindowRemainingPercent(primary)) : null,
				status: payload?.refreshing
					? t("quotas.popover.refreshing")
					: state !== "healthy"
						? t(getQuotaStateMeta(state).labelKey)
						: t("quotas.lastRefreshed", {
								time: formatNativeMenuRefreshedTime(
									s.fetchedAt,
									locale,
									now,
									t("common.justNow"),
								),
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
		refreshingLabel: t("quotas.popover.refreshing"),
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
				label: getOpenMainWindowLabel(locale),
				key: "",
			},
			{ label: t("updates.checkNow"), key: "" },
			{ label: t("quotas.popover.quit"), key: "q" },
		],
	};
}

export function loadNativeMenu(
	views: string,
	dispatch: (command: number, provider: QuotaProviderId | null) => void,
): NativeStatusBarHandle | null {
	if (process.platform !== "darwin") return null;
	try {
		const dylibPath = path.join(views, "../quota-menu.dylib");
		const { symbols } = dlopen(dylibPath, {
			syncStatusItems: { args: [FFIType.ptr], returns: FFIType.bool },
			nextMenuEvent: { args: [], returns: FFIType.i32 },
			removeStatusItems: { args: [], returns: FFIType.void },
		});
		let syncAppActivationSymbol:
			| ((regular: boolean, activateWindow: boolean) => void)
			| null = null;
		try {
			syncAppActivationSymbol = dlopen(dylibPath, {
				syncAppActivation: {
					args: [FFIType.bool, FFIType.bool],
					returns: FFIType.void,
				},
			}).symbols.syncAppActivation;
		} catch {
			syncAppActivationSymbol = null;
		}
		let loginItemSymbols: {
			setLaunchAtLogin: (enabled: boolean) => boolean;
			getLaunchAtLoginStatus: () => number;
			wasLaunchedAtLogin: () => boolean;
		} | null = null;
		try {
			loginItemSymbols = dlopen(dylibPath, {
				setLaunchAtLogin: {
					args: [FFIType.bool],
					returns: FFIType.bool,
				},
				getLaunchAtLoginStatus: {
					args: [],
					returns: FFIType.i32,
				},
				wasLaunchedAtLogin: {
					args: [],
					returns: FFIType.bool,
				},
			}).symbols;
		} catch {
			loginItemSymbols = null;
		}
		const events = setInterval(() => {
			for (
				let value = symbols.nextMenuEvent();
				value >= 0;
				value = symbols.nextMenuEvent()
			) {
				dispatch(
					value % 100,
					QUOTA_PROVIDER_IDS[Math.floor(value / 100) - 1] ?? null,
				);
			}
		}, 30);
		let lastPayloadJson = "";
		return {
			sync(payload, settings, visible, items, choices) {
				const json = JSON.stringify({
					...nativeMenuModel(payload, settings, visible),
					icons: path.join(views, "mainview/tray-providers"),
					selected: settings.traySelectedProvider ?? null,
					items,
					choices,
				});
				if (json === lastPayloadJson) {
					return true;
				}
				const data = Buffer.from(`${json}\0`);
				const ok = symbols.syncStatusItems(ptr(data));
				if (ok) {
					lastPayloadJson = json;
				}
				return ok;
			},
			syncAppActivation(regular, activateWindow) {
				if (!syncAppActivationSymbol) return false;
				try {
					syncAppActivationSymbol(regular, activateWindow);
					return true;
				} catch (error) {
					console.warn("Native app activation sync failed", error);
					return false;
				}
			},
			setLaunchAtLogin(enabled) {
				if (!loginItemSymbols) return false;
				try {
					return Boolean(loginItemSymbols.setLaunchAtLogin(enabled));
				} catch (error) {
					console.warn("Native launch-at-login sync failed", error);
					return false;
				}
			},
			getLaunchAtLoginStatus(): MacLoginItemStatus {
				if (!loginItemSymbols) return "unavailable";
				try {
					const code = loginItemSymbols.getLaunchAtLoginStatus();
					if (code === 1) return "enabled";
					if (code === 2) return "requires_approval";
					if (code === 0) return "disabled";
					return "unavailable";
				} catch {
					return "unavailable";
				}
			},
			wasLaunchedAtLogin() {
				if (!loginItemSymbols) return false;
				try {
					return Boolean(loginItemSymbols.wasLaunchedAtLogin());
				} catch {
					return false;
				}
			},
			remove() {
				clearInterval(events);
				lastPayloadJson = "";
				symbols.removeStatusItems();
			},
		};
	} catch (error) {
		console.warn("Native menu unavailable", error);
		return null;
	}
}
