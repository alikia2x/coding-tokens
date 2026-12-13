import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	type AppSettings,
	DEFAULT_SETTINGS,
	type QuotaProviderId,
	type QuotaProviderSnapshot,
	type QuotaStatusPayload,
	type QuotaWindow,
	type TrayIconStyle,
	type TrayMergedSource,
	type TrayResetTimeStyle,
	type TrayTextMode,
} from "@shared/types";
import { GlobalWindow } from "happy-dom";
import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TranslateFn } from "../../app/components/quota-format";
import i18n from "../../app/lib/i18n";

interface MenuBarPreviewItem {
	providerId: QuotaProviderId;
	label: string;
	snapshot: QuotaProviderSnapshot;
	selectedWindow: QuotaWindow | null;
	primaryRemaining: number;
	secondaryRemaining: number | null;
	resetsAt: number | null;
	stale: boolean;
}

interface MenuBarPreviewModule {
	MenuBarPreview: ComponentType<{
		settings: AppSettings;
		quotasPayload?: QuotaStatusPayload | null;
		className?: string;
		nowMs?: number;
	}>;
	resolveEffectiveTrayIconStyle: (settings: AppSettings) => TrayIconStyle;
	resolveEffectiveTrayMergedSource: (settings: AppSettings) => TrayMergedSource;
	selectMenuBarPreviewItems: (
		quotasPayload: QuotaStatusPayload | null | undefined,
		settings: AppSettings,
		nowMs?: number,
	) => MenuBarPreviewItem[];
	formatMenuBarReadoutText: (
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
	) => string;
}

interface ResidentTraySectionModule {
	getProviderWindowOptions: (
		providerId: QuotaProviderId,
		snapshot: QuotaProviderSnapshot | null | undefined,
		t: TranslateFn,
	) => Array<{ value: string; label: string; shortLabel?: string }>;
	buildResidentTrayEntries: (params: {
		settings: AppSettings;
		update: (partial: Partial<AppSettings>) => void;
		t: TranslateFn;
		quotasPayload?: QuotaStatusPayload | null;
		includeProviderWindowEntries?: boolean;
	}) => Array<{ id: string; label: string; control: ReactNode }>;
}

const MENU_BAR_PREVIEW_MODULE_PATH =
	"../../app/components/settings/menu-bar-preview.tsx";
const RESIDENT_TRAY_SECTION_MODULE_PATH =
	"../../app/components/settings/resident-tray-section.tsx";

const {
	formatMenuBarReadoutText,
	MenuBarPreview,
	resolveEffectiveTrayIconStyle,
	resolveEffectiveTrayMergedSource,
	selectMenuBarPreviewItems,
} = (await import(MENU_BAR_PREVIEW_MODULE_PATH)) as MenuBarPreviewModule;

let buildResidentTrayEntries: ResidentTraySectionModule["buildResidentTrayEntries"];
let getProviderWindowOptions: ResidentTraySectionModule["getProviderWindowOptions"];
let tempWindow: GlobalWindow | null = null;
const hadWindow = "window" in globalThis;
const hadDocument = "document" in globalThis;
const prevWindow = (globalThis as Record<string, unknown>).window;
const prevDocument = (globalThis as Record<string, unknown>).document;

beforeAll(async () => {
	if (!hadDocument) {
		tempWindow = new GlobalWindow();
		(globalThis as Record<string, unknown>).window = tempWindow;
		(globalThis as Record<string, unknown>).document = tempWindow.document;
	}
	const mod = (await import(
		RESIDENT_TRAY_SECTION_MODULE_PATH
	)) as ResidentTraySectionModule;
	buildResidentTrayEntries = mod.buildResidentTrayEntries;
	getProviderWindowOptions = mod.getProviderWindowOptions;
});

afterAll(async () => {
	if (tempWindow) {
		await tempWindow.happyDOM.close();
		tempWindow = null;
		if (hadWindow) {
			(globalThis as Record<string, unknown>).window = prevWindow;
		} else {
			delete (globalThis as Record<string, unknown>).window;
		}
		if (hadDocument) {
			(globalThis as Record<string, unknown>).document = prevDocument;
		} else {
			delete (globalThis as Record<string, unknown>).document;
		}
	}
});

const NOW_MS = Date.UTC(2026, 4, 15, 12, 0, 0);
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function fixedT(locale: "en" | "zh-CN"): TranslateFn {
	return i18n.getFixedT(locale) as unknown as TranslateFn;
}

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
	return {
		...DEFAULT_SETTINGS,
		...overrides,
	};
}

function makeWindow(overrides: Partial<QuotaWindow> = {}): QuotaWindow {
	return {
		id: "primary",
		label: "5-hour session",
		usedPercent: 20,
		remainingPercent: 80,
		windowMinutes: 300,
		resetsAt: NOW_MS + 2 * HOUR_MS,
		resetDescription: null,
		usedAmount: null,
		limitAmount: null,
		unit: null,
		isPrimary: true,
		paceExpectedPercent: 40,
		...overrides,
	};
}

function makeSnapshot(
	overrides: Partial<QuotaProviderSnapshot> = {},
): QuotaProviderSnapshot {
	return {
		providerId: "antigravity",
		accountKey: "acct-1",
		displayName: "Antigravity",
		harnessId: "antigravity",
		credentialStatus: "valid",
		fetchStatus: "ok",
		authSource: "local_rpc",
		planName: "Ultra",
		accountLabel: null,
		windows: [
			makeWindow({
				id: "antigravity-quota-summary-gemini-5h",
				label: "Gemini 5-hour",
				usedPercent: 10,
				remainingPercent: 90,
				windowMinutes: 300,
				resetsAt: NOW_MS + 2 * HOUR_MS,
				isPrimary: true,
			}),
			makeWindow({
				id: "antigravity-quota-summary-gemini-weekly",
				label: "Gemini weekly",
				usedPercent: 16,
				remainingPercent: 84,
				windowMinutes: 10_080,
				resetsAt: NOW_MS + 3 * DAY_MS + 4 * HOUR_MS,
				isPrimary: false,
			}),
		],
		extraUsage: null,
		resetCreditsCount: null,
		errorCode: null,
		errorMessage: null,
		fetchedAt: NOW_MS,
		lastValidAt: NOW_MS,
		stale: false,
		...overrides,
	};
}

function makePayload(
	providers: QuotaProviderSnapshot[],
	disabled: string[] = [],
): QuotaStatusPayload {
	return {
		providers,
		configs: providers.map((snap) => ({
			providerId: snap.providerId,
			enabled: !disabled.includes(snap.providerId),
			hasManualKey: false,
		})),
		refreshing: false,
		lastRefreshedAt: NOW_MS,
		nextRefreshAt: NOW_MS + 5 * 60_000,
	};
}

describe("menu-bar-preview", () => {
	test("defaults to brand_with_text style and renders Antigravity brand mark with G W 84% readout", () => {
		const settings = makeSettings();
		expect(resolveEffectiveTrayIconStyle(settings)).toBe("brand_with_text");
		expect(
			resolveEffectiveTrayIconStyle({ ...settings, trayIconStyle: undefined }),
		).toBe("brand_with_text");

		// Sample fallback without live quotas renders Antigravity brand icon + G W 84%
		const html = renderToStaticMarkup(
			createElement(MenuBarPreview, { settings, nowMs: NOW_MS }),
		);
		expect(html).toContain('data-preview-style="brand_with_text"');
		expect(html).toContain('data-preview-provider="antigravity"');
		expect(html).toContain("data-preview-readout");
		expect(html).toContain(">G W 84%<");
		expect(html).toContain("size-[16px]");
		expect(html).not.toContain("clipPath");

		// Dual-bar meter style hides readout text and renders dual-bar SVG
		const meterHtml = renderToStaticMarkup(
			createElement(MenuBarPreview, {
				settings: makeSettings({ trayIconStyle: "meter" }),
				nowMs: NOW_MS,
			}),
		);
		expect(meterHtml).toContain('data-preview-style="meter"');
		expect(meterHtml).toContain("clipPath");
		expect(meterHtml).not.toContain("data-preview-readout");

		// Dual-bar meter_with_text renders both dual-bar SVG and readout text
		const meterTextHtml = renderToStaticMarkup(
			createElement(MenuBarPreview, {
				settings: makeSettings({ trayIconStyle: "meter_with_text" }),
				nowMs: NOW_MS,
			}),
		);
		expect(meterTextHtml).toContain('data-preview-style="meter_with_text"');
		expect(meterTextHtml).toContain("clipPath");
		expect(meterTextHtml).toContain(">G W 84%<");
	});

	test("current_selection merged source prefers traySelectedProvider, then trayPrimaryProvider, then fallback", () => {
		expect(resolveEffectiveTrayMergedSource(makeSettings())).toBe(
			"current_selection",
		);
		expect(
			resolveEffectiveTrayMergedSource(
				makeSettings({ trayMergedSource: undefined, trayDisplayMode: "auto" }),
			),
		).toBe("current_selection");

		const agy = makeSnapshot({ providerId: "antigravity" });
		const codex = makeSnapshot({
			providerId: "codex",
			displayName: "Codex",
			harnessId: "codex",
			windows: [
				makeWindow({
					id: "primary",
					label: "5-hour session",
					usedPercent: 28,
					remainingPercent: 72,
					windowMinutes: 300,
				}),
				makeWindow({
					id: "secondary",
					label: "Weekly",
					usedPercent: 12,
					remainingPercent: 88,
					windowMinutes: 10_080,
					isPrimary: false,
				}),
			],
		});
		const payload = makePayload([agy, codex]);

		// traySelectedProvider wins when active
		const selectedItems = selectMenuBarPreviewItems(
			payload,
			makeSettings({
				trayMergedSource: "current_selection",
				traySelectedProvider: "antigravity",
				trayPrimaryProvider: "codex",
			}),
			NOW_MS,
		);
		expect(selectedItems.map((i) => i.providerId)).toEqual(["antigravity"]);

		// Falls back to trayPrimaryProvider when traySelectedProvider is not active
		const primaryFallbackItems = selectMenuBarPreviewItems(
			payload,
			makeSettings({
				trayMergedSource: "current_selection",
				traySelectedProvider: "claude",
				trayPrimaryProvider: "antigravity",
			}),
			NOW_MS,
		);
		expect(primaryFallbackItems.map((i) => i.providerId)).toEqual([
			"antigravity",
		]);

		// Falls back to lowest fresh candidate when neither selected nor primary matches
		const defaultFallbackItems = selectMenuBarPreviewItems(
			payload,
			makeSettings({
				trayMergedSource: "current_selection",
				traySelectedProvider: null,
				trayPrimaryProvider: null,
			}),
			NOW_MS,
		);
		expect(defaultFallbackItems.map((i) => i.providerId)).toEqual(["codex"]);
	});

	test("trayProviderWindows selects Antigravity antigravity-quota-summary-gemini-weekly as G W 84%", () => {
		const agy = makeSnapshot({
			providerId: "antigravity",
			windows: [
				makeWindow({
					id: "antigravity-quota-summary-gemini-5h",
					label: "Gemini 5-hour",
					usedPercent: 40,
					remainingPercent: 60,
					windowMinutes: 300,
					resetsAt: NOW_MS + HOUR_MS,
					isPrimary: true,
				}),
				makeWindow({
					id: "antigravity-quota-summary-gemini-weekly",
					label: "Gemini weekly",
					usedPercent: 16,
					remainingPercent: 84,
					windowMinutes: 10_080,
					resetsAt: NOW_MS + 3 * DAY_MS,
					isPrimary: false,
				}),
			],
		});
		const payload = makePayload([agy]);
		const settings = makeSettings({
			trayProviderWindows: {
				antigravity: "antigravity-quota-summary-gemini-weekly",
			},
			trayShowWindowLabel: true,
		});

		const items = selectMenuBarPreviewItems(payload, settings, NOW_MS);
		expect(items).toHaveLength(1);
		const [firstItem] = items;
		expect(firstItem).toBeDefined();
		expect(firstItem?.selectedWindow?.id).toBe(
			"antigravity-quota-summary-gemini-weekly",
		);
		expect(firstItem?.primaryRemaining).toBe(84);

		const text = formatMenuBarReadoutText(firstItem as (typeof items)[number], {
			textMode: "percent",
			showUsed: false,
			resetTimeStyle: "countdown",
			showWindowLabel: true,
			trayProviderWindows: settings.trayProviderWindows,
			nowMs: NOW_MS,
		});
		expect(text).toBe("G W 84%");

		const html = renderToStaticMarkup(
			createElement(MenuBarPreview, {
				settings,
				quotasPayload: payload,
				nowMs: NOW_MS,
			}),
		);
		expect(html).toContain(">G W 84%<");
	});

	test("trayShowWindowLabel: false hides window prefix in readout and preview", () => {
		const agy = makeSnapshot({ providerId: "antigravity" });
		const codex = makeSnapshot({
			providerId: "codex",
			displayName: "Codex",
			harnessId: "codex",
			windows: [
				makeWindow({
					id: "primary",
					label: "5-hour session",
					usedPercent: 28,
					remainingPercent: 72,
					windowMinutes: 300,
					resetsAt: NOW_MS + 2 * HOUR_MS,
				}),
				makeWindow({
					id: "secondary",
					label: "Weekly",
					usedPercent: 12,
					remainingPercent: 88,
					windowMinutes: 10_080,
					resetsAt: NOW_MS + 4 * DAY_MS,
					isPrimary: false,
				}),
			],
		});

		// Auto-selected Antigravity hides "G W" prefix when trayShowWindowLabel is false
		const agyPayload = makePayload([agy]);
		const [agyItem] = selectMenuBarPreviewItems(
			agyPayload,
			makeSettings({ trayShowWindowLabel: false }),
			NOW_MS,
		);
		if (!agyItem) throw new Error("Expected antigravity preview item");
		expect(
			formatMenuBarReadoutText(agyItem, {
				textMode: "percent",
				showUsed: false,
				resetTimeStyle: "countdown",
				showWindowLabel: true,
				nowMs: NOW_MS,
			}),
		).toBe("G W 84%");
		expect(
			formatMenuBarReadoutText(agyItem, {
				textMode: "percent",
				showUsed: false,
				resetTimeStyle: "countdown",
				showWindowLabel: false,
				nowMs: NOW_MS,
			}),
		).toBe("84%");

		// Codex hides "5h" prefix when trayShowWindowLabel is false
		const codexPayload = makePayload([codex]);
		const codexHtml = renderToStaticMarkup(
			createElement(MenuBarPreview, {
				settings: makeSettings({
					trayShowWindowLabel: false,
					traySelectedProvider: "codex",
				}),
				quotasPayload: codexPayload,
				nowMs: NOW_MS,
			}),
		);
		expect(codexHtml).toContain(">72%<");
		expect(codexHtml).not.toContain("5h 72%");
	});

	test("trayTextMode: icon_only omits readout text while keeping the brand icon", () => {
		const agy = makeSnapshot({ providerId: "antigravity" });
		const payload = makePayload([agy]);
		const settings = makeSettings({
			trayIconStyle: "brand_with_text",
			trayTextMode: "icon_only",
		});

		const [item] = selectMenuBarPreviewItems(payload, settings, NOW_MS);
		if (!item) throw new Error("Expected antigravity preview item");
		expect(
			formatMenuBarReadoutText(item, {
				textMode: "icon_only",
				showUsed: false,
				resetTimeStyle: "countdown",
				showWindowLabel: true,
				nowMs: NOW_MS,
			}),
		).toBe("");

		const html = renderToStaticMarkup(
			createElement(MenuBarPreview, {
				settings,
				quotasPayload: payload,
				nowMs: NOW_MS,
			}),
		);
		expect(html).toContain('data-preview-provider="antigravity"');
		expect(html).toContain("<svg");
		expect(html).not.toContain("data-preview-readout");
		expect(html).not.toContain("84%");
	});

	test("getProviderWindowOptions and buildResidentTrayEntries expose per-provider window selectors cleanly", () => {
		const tEn = fixedT("en");
		const tZh = fixedT("zh-CN");

		const agySnapshot = makeSnapshot({
			providerId: "antigravity",
			windows: [
				makeWindow({
					id: "antigravity-quota-summary-gemini-5h",
					label: "Gemini (5h)",
				}),
				makeWindow({
					id: "antigravity-quota-summary-gemini-weekly",
					label: "Gemini (Weekly)",
					windowMinutes: 10_080,
				}),
				makeWindow({
					id: "extra-model-window",
					label: "Experimental",
					windowMinutes: 1440,
				}),
			],
		});
		const agyOptions = getProviderWindowOptions(
			"antigravity",
			agySnapshot,
			tZh,
		);
		expect(agyOptions.map((o) => o.value)).toEqual([
			"auto",
			"antigravity-quota-summary-gemini-5h",
			"antigravity-quota-summary-gemini-weekly",
			"antigravity-quota-summary-3p-5h",
			"antigravity-quota-summary-3p-weekly",
			"extra-model-window",
		]);
		expect(agyOptions[2]).toEqual({
			value: "antigravity-quota-summary-gemini-weekly",
			label: "Gemini 每周",
			shortLabel: "G W",
		});

		const claudeSnapshot = makeSnapshot({
			providerId: "claude",
			displayName: "Claude",
			harnessId: "claude",
			windows: [
				makeWindow({
					id: "five_hour",
					label: "5-hour session",
					windowMinutes: 300,
				}),
				makeWindow({
					id: "seven_day",
					label: "Weekly",
					windowMinutes: 10_080,
					isPrimary: false,
				}),
				makeWindow({
					id: "seven_day_opus",
					label: "Weekly Opus",
					windowMinutes: 10_080,
					isPrimary: false,
				}),
			],
		});
		const claudeOptions = getProviderWindowOptions(
			"claude",
			claudeSnapshot,
			tEn,
		);
		expect(claudeOptions.map((o) => o.value)).toEqual([
			"auto",
			"session",
			"weekly",
			"seven_day_opus",
		]);

		const entries = buildResidentTrayEntries({
			settings: makeSettings(),
			update: () => {},
			t: tEn,
			quotasPayload: makePayload([agySnapshot, claudeSnapshot]),
		});
		const ids = entries.map((entry) => entry.id);
		expect(ids).toContain("tray-icon-style");
		expect(ids).toContain("tray-text-mode");
		expect(ids).toContain("tray-show-window-label");
		expect(ids).toContain("tray-merged-source");
		expect(ids).toContain("tray-provider-window-antigravity");
		expect(ids).toContain("tray-provider-window-claude");

		const meterEntries = buildResidentTrayEntries({
			settings: makeSettings({
				trayIconStyle: "meter",
				trayTextMode: "icon_only",
			}),
			update: () => {},
			t: tEn,
			quotasPayload: makePayload([agySnapshot]),
		});
		const meterIds = meterEntries.map((entry) => entry.id);
		expect(meterIds).toContain("tray-icon-style");
		expect(meterIds).toContain("tray-text-mode");
		expect(meterIds).not.toContain("tray-show-window-label");
	});
});

test("menu visibility filters the preview without removing tools from settings", () => {
	const quotasPayload = makePayload([
		makeSnapshot(),
		makeSnapshot({ providerId: "codex", displayName: "Codex" }),
	]);
	const settings = makeSettings({
		trayMergeIcons: false,
		trayHiddenProviders: ["antigravity"],
	});
	expect(
		selectMenuBarPreviewItems(quotasPayload, settings, NOW_MS).map(
			(i) => i.providerId,
		),
	).toEqual(["codex"]);
	expect(
		selectMenuBarPreviewItems(
			quotasPayload,
			{ ...settings, trayHiddenProviders: ["antigravity", "codex"] },
			NOW_MS,
		),
	).toEqual([]);
	const ids = buildResidentTrayEntries({
		settings,
		update: () => {},
		t: fixedT("en"),
		quotasPayload,
	}).map((entry) => entry.id);
	expect(ids).toContain("tray-provider-window-antigravity");
	expect(ids).not.toContain("tray-merged-source");
	expect(ids).not.toContain("tray-primary-provider");
});
