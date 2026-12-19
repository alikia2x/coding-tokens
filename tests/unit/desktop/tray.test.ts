import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	formatClockResetTime,
	formatCompactCountdown,
} from "@shared/quota-display";
import {
	type AppLocale,
	type AppSettings,
	DEFAULT_SETTINGS,
	type QuotaProviderConfig,
	type QuotaProviderId,
	type QuotaProviderSnapshot,
	type QuotaStatusPayload,
	type QuotaWindow,
} from "@shared/types";
import type {
	Display,
	MenuItemConfig,
	TrayOptions,
	WindowOptionsType,
} from "electrobun/main";
import { formatResetLabelLocalized } from "../../../app/components/quota-format";
import { createLocaleTranslator } from "../../../app/lib/locale-resources";
import { nativeMenuModel } from "../../../desktop/native-menu";
import {
	buildProviderTrayMenu,
	buildTrayMenu,
	buildTrayTitle,
	buildTrayTitleForProvider,
	createDesktopTrayController,
	type DesktopTrayInstance,
	parseTrayAction,
	resolveEffectiveTraySettings,
	selectTrayMeterTarget,
	type TrayClickContext,
} from "../../../desktop/tray";
import {
	ensureTrayMeterIconPath,
	getTrayMeterIconFilename,
	renderTrayMeterPng,
	renderTrayMeterRgba,
	TRAY_ICON_1X_SIZE,
	TRAY_ICON_NON_MAC_SIZE,
	TRAY_ICON_RETINA_SIZE,
} from "../../../desktop/tray-icon";
import {
	computePopoverFrame,
	createTrayPopoverController,
	type PopoverBrowserWindow,
} from "../../../desktop/tray-popover";
import { DataStore, normalizeSettings } from "../../../server/data/store";

const FORBIDDEN_CHARS_RE = /[·;；|•]/u;
const FORBIDDEN_JARGON_RE = /\bsnapshot\b|快照|检查|探测/iu;

function pad2(value: number): string {
	return String(value).padStart(2, "0");
}

function expectedLocalClock(ts: number, includeDate: boolean): string {
	const d = new Date(ts);
	const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
	if (!includeDate) return hhmm;
	return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${hhmm}`;
}

function makeWindow(overrides: Partial<QuotaWindow> = {}): QuotaWindow {
	return {
		id: "five_hour",
		label: "5-hour session",
		usedPercent: 32,
		remainingPercent: 68,
		windowMinutes: 300,
		resetsAt: 1_700_003_600_000,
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
		providerId: "claude",
		accountKey: "",
		displayName: "Claude",
		harnessId: "claude",
		credentialStatus: "valid",
		fetchStatus: "ok",
		authSource: "credential_file",
		planName: "Pro",
		accountLabel: null,
		windows: [makeWindow()],
		extraUsage: null,
		resetCreditsCount: null,
		errorCode: null,
		errorMessage: null,
		fetchedAt: 1_700_000_000_000,
		lastValidAt: 1_700_000_000_000,
		stale: false,
		...overrides,
	};
}

function makePayload(
	providers: QuotaProviderSnapshot[],
	configs: QuotaProviderConfig[] = [],
	refreshing = false,
): QuotaStatusPayload {
	return {
		providers,
		configs,
		refreshing,
		lastRefreshedAt: 1_700_000_000_000,
		nextRefreshAt: 1_700_000_300_000,
	};
}

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
	return {
		...DEFAULT_SETTINGS,
		...overrides,
	};
}

function collectMenuLabels(items: MenuItemConfig[]): string[] {
	const labels: string[] = [];
	for (const item of items) {
		if (item.type !== "normal") continue;
		labels.push(item.label);
		if (item.submenu) {
			labels.push(...collectMenuLabels(item.submenu));
		}
	}
	return labels;
}

describe("buildTrayTitle", () => {
	const claude = makeSnapshot({
		providerId: "claude",
		displayName: "Claude",
		windows: [makeWindow({ usedPercent: 32, remainingPercent: 68 })],
	});
	const codex = makeSnapshot({
		providerId: "codex",
		displayName: "Codex",
		windows: [makeWindow({ usedPercent: 58, remainingPercent: 42 })],
	});
	const gemini = makeSnapshot({
		providerId: "gemini",
		displayName: "Gemini",
		windows: [makeWindow({ usedPercent: 15, remainingPercent: 85 })],
	});

	test("returns empty string when trayIconStyle is meter, trayTextMode is icon_only, or legacy icon-only flags are used", () => {
		const payload = makePayload([claude, codex]);
		expect(
			buildTrayTitle(payload, makeSettings({ trayIconStyle: "meter" })),
		).toBe("");
		expect(
			buildTrayTitle(payload, makeSettings({ trayTextMode: "icon_only" })),
		).toBe("");
		expect(
			buildTrayTitle(payload, {
				...DEFAULT_SETTINGS,
				trayIconStyle: undefined,
				showTrayWindowTitle: false,
			}),
		).toBe("");
		expect(
			buildTrayTitle(payload, {
				...DEFAULT_SETTINGS,
				trayIconStyle: undefined,
				trayDisplayMode: "icon_only",
			}),
		).toBe("");
	});

	test("returns empty string instead of -- when payload is null or no valid snapshots exist", () => {
		const settings = makeSettings();
		expect(buildTrayTitle(null, settings)).toBe("");
		expect(buildTrayTitle(makePayload([]), settings)).toBe("");

		const unavailable = makePayload([
			makeSnapshot({
				providerId: "claude",
				credentialStatus: "missing",
				fetchStatus: "not_configured",
				windows: [],
			}),
			makeSnapshot({
				providerId: "gemini",
				credentialStatus: "discontinued",
				fetchStatus: "unavailable",
				windows: [],
			}),
			makeSnapshot({
				providerId: "codex",
				credentialStatus: "expired",
				fetchStatus: "error",
				windows: [],
			}),
		]);
		expect(buildTrayTitle(unavailable, settings)).toBe("");
	});

	test("default brand_with_text + current_selection shows selected provider, falls back to primary and highest-usage fresh provider", () => {
		const payload = makePayload([claude, codex, gemini]);
		expect(buildTrayTitle(payload, makeSettings())).toBe("42%");
		expect(
			buildTrayTitle(payload, makeSettings({ traySelectedProvider: "claude" })),
		).toBe("68%");
		expect(
			buildTrayTitle(
				payload,
				makeSettings({
					traySelectedProvider: "cursor",
					trayPrimaryProvider: "gemini",
				}),
			),
		).toBe("85%");
		expect(
			buildTrayTitle(payload, makeSettings({ trayPrimaryProvider: "gemini" })),
		).toBe("85%");

		expect(selectTrayMeterTarget(payload, makeSettings())).toEqual({
			providerId: "codex",
			label: "Codex",
			primaryRemaining: 42,
			secondaryRemaining: null,
			stale: false,
		});
		expect(
			selectTrayMeterTarget(
				payload,
				makeSettings({ traySelectedProvider: "claude" }),
			),
		).toEqual({
			providerId: "claude",
			label: "Claude",
			primaryRemaining: 68,
			secondaryRemaining: null,
			stale: false,
		});
		expect(
			selectTrayMeterTarget(
				payload,
				makeSettings({ trayPrimaryProvider: "gemini" }),
			),
		).toEqual({
			providerId: "gemini",
			label: "Gemini",
			primaryRemaining: 85,
			secondaryRemaining: null,
			stale: false,
		});
	});

	test("lowest_remaining mode returns ultra-compact percentage only without provider billboards", () => {
		const payload = makePayload([claude, codex, gemini]);
		const title = buildTrayTitle(
			payload,
			makeSettings({
				trayIconStyle: "meter_with_text",
				trayMergedSource: "lowest_remaining",
				trayPrimaryProvider: "gemini",
			}),
		);
		expect(title).toBe("42%");
		expect(title).not.toContain("Codex");
		expect(title).not.toContain("Claude");
	});

	test("primary_provider mode returns compact percentage for trayPrimaryProvider and empty string if unavailable", () => {
		const payload = makePayload([claude, codex]);
		expect(
			buildTrayTitle(
				payload,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayMergedSource: "primary_provider",
					trayPrimaryProvider: "claude",
				}),
			),
		).toBe("68%");

		expect(
			buildTrayTitle(
				payload,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayMergedSource: "primary_provider",
					trayPrimaryProvider: "gemini",
				}),
			),
		).toBe("");

		expect(
			buildTrayTitle(
				payload,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayMergedSource: "primary_provider",
					trayPrimaryProvider: null,
				}),
			),
		).toBe("42%");
	});

	test("resolves legacy trayDisplayMode and showTrayWindowTitle when new fields are absent", () => {
		const payload = makePayload([claude, codex, gemini]);
		const legacyLowest = {
			...DEFAULT_SETTINGS,
			trayIconStyle: undefined,
			trayMergedSource: undefined,
			trayDisplayMode: "lowest_remaining" as const,
			trayPrimaryProvider: "gemini" as const,
		};
		expect(resolveEffectiveTraySettings(legacyLowest)).toMatchObject({
			trayIconStyle: "meter_with_text",
			trayMergedSource: "lowest_remaining",
			trayMergeIcons: true,
			trayTextMode: "percent",
			trayShowUsed: false,
			trayResetTimeStyle: "countdown",
		});
		expect(buildTrayTitle(payload, legacyLowest)).toBe("42%");

		const legacyHidden = {
			...DEFAULT_SETTINGS,
			trayIconStyle: undefined,
			trayMergedSource: undefined,
			showTrayWindowTitle: false,
			trayDisplayMode: "primary_provider" as const,
		};
		expect(resolveEffectiveTraySettings(legacyHidden).trayIconStyle).toBe(
			"meter",
		);
		expect(buildTrayTitle(payload, legacyHidden)).toBe("");
	});

	test("supports meter vs brand_with_text/meter_with_text across trayTextMode values, trayShowUsed, and clock resets", () => {
		const nowMs = 1_700_000_000_000;
		const in23m = nowMs + 23 * 60_000;
		const in2h = nowMs + 2 * 60 * 60_000;
		const in6d = nowMs + 6 * 24 * 60 * 60_000;

		const snap = makeSnapshot({
			providerId: "claude",
			windows: [
				makeWindow({
					usedPercent: 40,
					remainingPercent: 60,
					windowMinutes: 300,
					resetsAt: in23m,
					paceExpectedPercent: 28,
				}),
			],
		});
		const snapAheadPace = makeSnapshot({
			providerId: "codex",
			windows: [
				makeWindow({
					usedPercent: 80,
					remainingPercent: 20,
					windowMinutes: 300,
					resetsAt: in2h,
					paceExpectedPercent: 60,
				}),
			],
		});
		const snapLongReset = makeSnapshot({
			providerId: "gemini",
			windows: [
				makeWindow({
					usedPercent: 40,
					remainingPercent: 60,
					windowMinutes: null,
					resetsAt: in6d,
					paceExpectedPercent: null,
				}),
			],
		});
		const snapNoReset = makeSnapshot({
			providerId: "amp",
			windows: [
				makeWindow({
					usedPercent: 40,
					remainingPercent: 60,
					windowMinutes: null,
					resetsAt: null,
					paceExpectedPercent: null,
				}),
			],
		});

		// meter icon style and icon_only text mode always return empty title
		expect(
			buildTrayTitleForProvider(
				snap,
				makeSettings({ trayIconStyle: "meter", trayTextMode: "both" }),
				nowMs,
			),
		).toBe("");
		expect(
			buildTrayTitleForProvider(
				snap,
				makeSettings({
					trayIconStyle: "brand_with_text",
					trayTextMode: "icon_only",
				}),
				nowMs,
			),
		).toBe("");

		// percent mode (remaining vs used)
		expect(
			buildTrayTitleForProvider(
				snap,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayTextMode: "percent",
					trayShowUsed: false,
				}),
				nowMs,
			),
		).toBe("60%");
		expect(
			buildTrayTitleForProvider(
				snap,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayTextMode: "percent",
					trayShowUsed: true,
				}),
				nowMs,
			),
		).toBe("40%");

		// reset_time mode (countdown: 23m / 2h / 6d, clock: HH:mm, fallback: percent)
		expect(
			buildTrayTitleForProvider(
				snap,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayTextMode: "reset_time",
					trayResetTimeStyle: "countdown",
				}),
				nowMs,
			),
		).toBe("23m");
		expect(
			buildTrayTitleForProvider(
				snapAheadPace,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayTextMode: "reset_time",
					trayResetTimeStyle: "countdown",
				}),
				nowMs,
			),
		).toBe("2h");
		expect(
			buildTrayTitleForProvider(
				snapLongReset,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayTextMode: "reset_time",
					trayResetTimeStyle: "countdown",
				}),
				nowMs,
			),
		).toBe("6d");
		expect(
			buildTrayTitleForProvider(
				snap,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayTextMode: "reset_time",
					trayResetTimeStyle: "clock",
				}),
				nowMs,
			),
		).toBe(expectedLocalClock(in23m, false));
		expect(
			buildTrayTitleForProvider(
				snapLongReset,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayTextMode: "reset_time",
					trayResetTimeStyle: "clock",
				}),
				nowMs,
			),
		).toBe(expectedLocalClock(in6d, false));
		expect(
			buildTrayTitleForProvider(
				snapNoReset,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayTextMode: "reset_time",
				}),
				nowMs,
			),
		).toBe("60%");

		// both mode
		const bothCountdown = buildTrayTitleForProvider(
			snap,
			makeSettings({
				trayIconStyle: "meter_with_text",
				trayTextMode: "both",
				trayResetTimeStyle: "countdown",
			}),
			nowMs,
		);
		expect(bothCountdown).toBe("60% 23m");
		expect(FORBIDDEN_CHARS_RE.test(bothCountdown)).toBe(false);

		const bothClock = buildTrayTitleForProvider(
			snap,
			makeSettings({
				trayIconStyle: "meter_with_text",
				trayTextMode: "both",
				trayResetTimeStyle: "clock",
				trayShowUsed: true,
			}),
			nowMs,
		);
		expect(bothClock).toBe(`40% ${expectedLocalClock(in23m, false)}`);
		expect(FORBIDDEN_CHARS_RE.test(bothClock)).toBe(false);

		// pace mode computed from windowMinutes + resetsAt
		// snap: 277/300m elapsed = 92.3% expected, 40% used -> -52%
		expect(
			buildTrayTitleForProvider(
				snap,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayTextMode: "pace",
				}),
				nowMs,
			),
		).toBe("60% -52%");
		// snapAheadPace: 180/300m elapsed = 60% expected, 80% used -> +20%
		expect(
			buildTrayTitleForProvider(
				snapAheadPace,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayTextMode: "pace",
				}),
				nowMs,
			),
		).toBe("20% +20%");
		expect(
			buildTrayTitleForProvider(
				snapLongReset,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayTextMode: "pace",
				}),
				nowMs,
			),
		).toBe("60%");

		// format helpers
		expect(formatCompactCountdown(nowMs + 20_000, nowMs)).toBe("1m");
		expect(formatCompactCountdown(nowMs - 5_000, nowMs)).toBeNull();
		expect(formatClockResetTime(null, nowMs, true)).toBeNull();
		expect(
			formatResetLabelLocalized(
				createLocaleTranslator("zh-CN"),
				in23m,
				nowMs,
				"clock",
			),
		).toBe(`将于 ${expectedLocalClock(in23m, false)} 重置`);
		expect(
			formatResetLabelLocalized(
				createLocaleTranslator("en"),
				in6d,
				nowMs,
				"clock",
			),
		).toBe(`Resets ${expectedLocalClock(in6d, true)}`);
	});

	test("extracts both primary and secondary windows for dual-bar meter and formats automatic readout with window label", () => {
		const zai = makeSnapshot({
			providerId: "zai",
			displayName: "Z.AI",
			windows: [
				makeWindow({
					id: "five_hour",
					usedPercent: 10,
					remainingPercent: 90,
					windowMinutes: 300,
				}),
				makeWindow({
					id: "weekly",
					label: "Weekly",
					usedPercent: 25,
					remainingPercent: 75,
					windowMinutes: 10_080,
					isPrimary: false,
				}),
			],
		});
		expect(selectTrayMeterTarget(makePayload([zai]), makeSettings())).toEqual({
			providerId: "zai",
			label: "Z.AI",
			primaryRemaining: 90,
			secondaryRemaining: 75,
			stale: false,
		});
		expect(
			buildTrayTitle(
				makePayload([zai]),
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayMergedSource: "primary_provider",
				}),
			),
		).toBe("W 75%");
		expect(
			buildTrayTitle(
				makePayload([zai]),
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayMergedSource: "primary_provider",
					trayProviderWindows: { zai: "session" },
					trayShowWindowLabel: false,
				}),
			),
		).toBe("90%");
	});

	test("excludes disabled providers and retains stale snapshots with valid windows", () => {
		const staleClaude = makeSnapshot({
			providerId: "claude",
			fetchStatus: "rate_limited",
			stale: true,
			windows: [makeWindow({ usedPercent: 25, remainingPercent: 75 })],
		});
		const payload = makePayload(
			[staleClaude, codex],
			[
				{ providerId: "claude", enabled: true, hasManualKey: false },
				{ providerId: "codex", enabled: false, hasManualKey: false },
			],
		);
		expect(selectTrayMeterTarget(payload, makeSettings())).toEqual({
			providerId: "claude",
			label: "Claude",
			primaryRemaining: 75,
			secondaryRemaining: null,
			stale: true,
		});
		expect(
			buildTrayTitle(
				payload,
				makeSettings({
					trayIconStyle: "meter_with_text",
					trayMergedSource: "lowest_remaining",
				}),
			),
		).toBe("75%");
	});

	test("deduplicates multiple accounts per provider and contains zero forbidden punctuation", () => {
		const workClaude = makeSnapshot({
			providerId: "claude",
			accountKey: "work",
			windows: [makeWindow({ usedPercent: 70, remainingPercent: 30 })],
		});
		const personalClaude = makeSnapshot({
			providerId: "claude",
			accountKey: "personal",
			windows: [makeWindow({ usedPercent: 10, remainingPercent: 90 })],
		});
		const custom = makeSnapshot({
			providerId: "custom-provider" as QuotaProviderId,
			displayName: "Custom · AI; Pro | Max •",
			windows: [makeWindow({ usedPercent: 45, remainingPercent: 55 })],
		});
		const target = selectTrayMeterTarget(
			makePayload([personalClaude, workClaude, custom]),
			makeSettings(),
		);
		expect(target?.providerId).toBe("claude");
		expect(target?.primaryRemaining).toBe(30);

		const title = buildTrayTitle(
			makePayload([personalClaude, workClaude, custom]),
			makeSettings({
				trayIconStyle: "meter_with_text",
				trayMergedSource: "lowest_remaining",
			}),
		);
		expect(title).toBe("30%");
		expect(FORBIDDEN_CHARS_RE.test(title)).toBe(false);
	});
});

describe("buildTrayMenu", () => {
	const nowMs = 1_700_000_000_000;

	test("shows Open Main Window regardless of visibility and empty provider state in en and zh-CN", () => {
		const visibleMenu = buildTrayMenu(null, true, nowMs, "en");
		expect(visibleMenu[0]).toEqual({
			type: "normal",
			label: "Open Main Window",
			action: "toggle-window",
		});
		expect(visibleMenu[1]).toEqual({
			type: "normal",
			label: "Open Quotas",
			action: "open-quotas",
		});
		expect(visibleMenu[3]).toEqual({
			type: "normal",
			label: "No quotas to show",
			enabled: false,
		});

		const hiddenMenu = buildTrayMenu(
			makePayload([], [], true),
			false,
			nowMs,
			"en",
		);
		expect(hiddenMenu[0]).toEqual({
			type: "normal",
			label: "Open Main Window",
			action: "toggle-window",
		});
		const refreshItem = hiddenMenu.find(
			(item) => item.type === "normal" && item.action === "refresh-quotas",
		);
		expect(refreshItem).toEqual({
			type: "normal",
			label: "Refreshing Quotas...",
			enabled: false,
			action: "refresh-quotas",
		});

		const zhMenu = buildTrayMenu(null, true, nowMs, "zh-CN");
		expect(zhMenu[0]).toEqual({
			type: "normal",
			label: "打开主窗口",
			action: "toggle-window",
		});
		expect(zhMenu[1]).toEqual({
			type: "normal",
			label: "查看额度",
			action: "open-quotas",
		});
		expect(zhMenu[3]).toEqual({
			type: "normal",
			label: "暂无可显示的额度",
			enabled: false,
		});
		expect(
			zhMenu.find(
				(item) => item.type === "normal" && item.action === "refresh-quotas",
			),
		).toEqual({
			type: "normal",
			label: "刷新额度",
			enabled: true,
			action: "refresh-quotas",
		});
		expect(
			zhMenu.find((item) => item.type === "normal" && item.action === "quit"),
		).toEqual({
			type: "normal",
			label: "退出 Coding Tokens",
			action: "quit",
		});
	});

	test("computes live reset countdown from resetsAt + nowMs instead of stale resetDescription", () => {
		const snap = makeSnapshot({
			providerId: "claude",
			displayName: "Claude",
			windows: [
				makeWindow({
					id: "five_hour",
					label: "5-hour session",
					usedPercent: 4,
					remainingPercent: 96,
					resetsAt: nowMs + (3 * 60 + 8) * 60_000,
					resetDescription: "Resets in 5h 0m",
				}),
				makeWindow({
					id: "monthly",
					label: "Monthly credits",
					usedPercent: 20,
					remainingPercent: 80,
					resetsAt: null,
					resetDescription: "Resets on the 1st",
					isPrimary: false,
				}),
			],
		});

		const enMenu = buildTrayMenu(makePayload([snap]), true, nowMs, "en");
		const enProvider = enMenu.find(
			(item) => item.type === "normal" && item.label.startsWith("Claude Pro"),
		);
		expect(enProvider?.type).toBe("normal");
		if (enProvider?.type === "normal") {
			const subLabels = collectMenuLabels(enProvider.submenu ?? []);
			expect(subLabels).toContain("5-hour session  96% left  Resets in 3h 8m");
			expect(subLabels).toContain(
				"Monthly credits  80% left  Resets on the 1st",
			);
			expect(subLabels.some((label) => label.includes("5h 0m"))).toBe(false);
			expect(subLabels.some((label) => label.includes("used"))).toBe(false);
		}

		const zhMenu = buildTrayMenu(makePayload([snap]), true, nowMs, "zh-CN");
		const zhProvider = zhMenu.find(
			(item) => item.type === "normal" && item.label.startsWith("Claude Pro"),
		);
		expect(zhProvider?.type).toBe("normal");
		if (zhProvider?.type === "normal") {
			expect(zhProvider.label).toBe("Claude Pro  剩余 96%");
			const subLabels = collectMenuLabels(zhProvider.submenu ?? []);
			expect(subLabels).toContain("5 小时会话  剩余 96%  3 小时 8 分钟后重置");
			expect(subLabels).toContain("月度额度  剩余 80%  Resets on the 1st");
		}
	});

	test("sorts active providers stably and alphabetically before attention providers regardless of fluctuating remaining%", () => {
		const geminiHigh = makeSnapshot({
			providerId: "gemini",
			displayName: "Gemini",
			planName: null,
			windows: [makeWindow({ remainingPercent: 85, usedPercent: 15 })],
		});
		const claudeMid = makeSnapshot({
			providerId: "claude",
			displayName: "Claude",
			planName: "Max",
			windows: [makeWindow({ remainingPercent: 68, usedPercent: 32 })],
		});
		const codexLow = makeSnapshot({
			providerId: "codex",
			displayName: "Codex",
			planName: "Plus",
			windows: [makeWindow({ remainingPercent: 22, usedPercent: 78 })],
		});
		const ampStale = makeSnapshot({
			providerId: "amp",
			displayName: "Amp",
			planName: null,
			fetchStatus: "rate_limited",
			stale: true,
			errorMessage:
				"HTTP 429 Too Many Requests: upstream quota endpoint temporarily backed off for 120 seconds",
			windows: [makeWindow({ remainingPercent: 12, usedPercent: 88 })],
		});
		const cursorExpired = makeSnapshot({
			providerId: "cursor",
			displayName: "Cursor",
			planName: null,
			credentialStatus: "expired",
			fetchStatus: "error",
			errorMessage:
				"OAuth session token expired, please re-authenticate in desktop IDE",
			windows: [],
		});
		const kiroDiscontinued = makeSnapshot({
			providerId: "kiro",
			displayName: "Kiro",
			planName: null,
			credentialStatus: "discontinued",
			fetchStatus: "unavailable",
			errorMessage: "Provider quota API has been discontinued",
			windows: [],
		});

		const menu = buildTrayMenu(
			makePayload([
				cursorExpired,
				geminiHigh,
				kiroDiscontinued,
				ampStale,
				claudeMid,
				codexLow,
			]),
			true,
			nowMs,
			"en",
		);

		const providerLabels = menu
			.filter(
				(item): item is Extract<MenuItemConfig, { type: "normal" }> =>
					item.type === "normal" && Boolean(item.submenu),
			)
			.map((item) => item.label);

		expect(providerLabels).toEqual([
			"Amp  12% left  Outdated",
			"Claude Max  68% left",
			"Codex Plus  22% left",
			"Gemini  85% left",
			"Cursor  Sign-in expired",
			"Kiro  Discontinued",
		]);

		// Flip remaining percentages drastically; order stays 100% identical
		const menuAfterTick = buildTrayMenu(
			makePayload([
				kiroDiscontinued,
				makeSnapshot({
					...codexLow,
					windows: [makeWindow({ remainingPercent: 99, usedPercent: 1 })],
				}),
				makeSnapshot({
					...geminiHigh,
					windows: [makeWindow({ remainingPercent: 5, usedPercent: 95 })],
				}),
				cursorExpired,
				makeSnapshot({
					...claudeMid,
					windows: [makeWindow({ remainingPercent: 10, usedPercent: 90 })],
				}),
				makeSnapshot({
					...ampStale,
					stale: false,
					fetchStatus: "ok",
					windows: [makeWindow({ remainingPercent: 95, usedPercent: 5 })],
				}),
			]),
			true,
			nowMs,
			"en",
		);

		const labelsAfterTick = menuAfterTick
			.filter(
				(item): item is Extract<MenuItemConfig, { type: "normal" }> =>
					item.type === "normal" && Boolean(item.submenu),
			)
			.map((item) => item.label);

		expect(labelsAfterTick).toEqual([
			"Amp  95% left",
			"Claude Max  10% left",
			"Codex Plus  99% left",
			"Gemini  5% left",
			"Cursor  Sign-in expired",
			"Kiro  Discontinued",
		]);
	});

	test("renders localized zh-CN submenus, known window labels, and never leaks raw errorMessage", () => {
		const antigravity = makeSnapshot({
			providerId: "antigravity",
			displayName: "Antigravity",
			planName: "Pro",
			accountLabel: "team@example.com",
			windows: [
				makeWindow({
					id: "gemini_5h",
					label: "Gemini (5h)",
					usedPercent: 32,
					remainingPercent: 68,
					resetsAt: nowMs + 90 * 60_000,
					isPrimary: true,
				}),
				makeWindow({
					id: "claude_weekly",
					label: "Claude & GPT (Weekly)",
					usedPercent: 45,
					remainingPercent: 55,
					resetsAt: nowMs + 3 * 24 * 60 * 60_000,
					isPrimary: false,
				}),
			],
			extraUsage: {
				enabled: true,
				usedAmount: 12.5,
				limitAmount: 50,
				remainingAmount: 37.5,
				currency: "USD",
				unit: "USD",
				label: "Extra usage",
			},
		});
		const codexRateLimited = makeSnapshot({
			providerId: "codex",
			displayName: "Codex",
			planName: "Plus",
			fetchStatus: "rate_limited",
			stale: true,
			errorMessage:
				"HTTP 429; retry later · backed off because of an excessively long raw English upstream response body",
			windows: [
				makeWindow({
					id: "primary",
					label: "Weekly",
					usedPercent: 60,
					remainingPercent: 40,
					usedAmount: 40,
					limitAmount: 100,
					unit: "credits",
					resetsAt: nowMs + 45 * 60_000,
				}),
			],
		});
		const copilotUnlimited = makeSnapshot({
			providerId: "copilot",
			displayName: "GitHub Copilot",
			planName: null,
			windows: [
				makeWindow({
					id: "chat",
					label: "Chat",
					usedPercent: null,
					remainingPercent: null,
					unit: "unlimited",
					resetsAt: null,
					isPrimary: true,
				}),
			],
		});
		const cursorExpired = makeSnapshot({
			providerId: "cursor",
			displayName: "Cursor",
			planName: null,
			credentialStatus: "expired",
			fetchStatus: "error",
			errorMessage: "Raw OAuth error stack trace",
			windows: [],
		});
		const hiddenMissing = makeSnapshot({
			providerId: "kiro",
			displayName: "Kiro",
			credentialStatus: "missing",
			fetchStatus: "not_configured",
			windows: [],
		});

		const zhMenu = buildTrayMenu(
			makePayload([
				antigravity,
				codexRateLimited,
				copilotUnlimited,
				cursorExpired,
				hiddenMissing,
			]),
			true,
			nowMs,
			"zh-CN",
		);

		const allLabels = collectMenuLabels(zhMenu);
		expect(allLabels.some((label) => label.includes("Kiro"))).toBe(false);
		for (const label of allLabels) {
			expect(FORBIDDEN_CHARS_RE.test(label)).toBe(false);
			expect(label.toLowerCase()).not.toContain("snapshot");
			expect(label).not.toContain("快照");
			expect(label).not.toContain("检查");
			expect(label).not.toContain("探测");
			expect(label).not.toContain("HTTP 429");
			expect(label).not.toContain("Raw OAuth error");
		}

		const agItem = zhMenu.find(
			(item) =>
				item.type === "normal" && item.label.startsWith("Antigravity Pro"),
		);
		expect(agItem?.type).toBe("normal");
		if (agItem?.type === "normal") {
			expect(agItem.label).toBe("Antigravity Pro  剩余 68%");
			const subLabels = collectMenuLabels(agItem.submenu ?? []);
			expect(subLabels).toContain("Pro  team@example.com");
			expect(subLabels).toContain(
				"Gemini 5 小时  剩余 68%  1 小时 30 分钟后重置",
			);
			expect(subLabels).toContain("Claude/GPT 每周  剩余 55%  3 天后重置");
			expect(subLabels).toContain("额外用量  $12.50 / $50.00");
			expect(
				agItem.submenu?.find(
					(item) => item.type === "normal" && item.label === "立即刷新",
				),
			).toEqual({
				type: "normal",
				label: "立即刷新",
				action: "refresh-provider:antigravity",
			});
		}

		const staleItem = zhMenu.find(
			(item) => item.type === "normal" && item.label.startsWith("Codex Plus"),
		);
		expect(staleItem?.type).toBe("normal");
		if (staleItem?.type === "normal") {
			expect(staleItem.label).toBe("Codex Plus  剩余 40%  数据较旧");
			const subLabels = collectMenuLabels(staleItem.submenu ?? []);
			expect(subLabels).toContain("请求受限");
			expect(subLabels).toContain(
				"每周限额  剩余 40%  40 / 100 积分  45 分钟后重置",
			);
		}

		const copilotItem = zhMenu.find(
			(item) =>
				item.type === "normal" && item.label.startsWith("GitHub Copilot"),
		);
		expect(copilotItem?.type).toBe("normal");
		if (copilotItem?.type === "normal") {
			expect(copilotItem.label).toBe("GitHub Copilot  不限额");
			expect(collectMenuLabels(copilotItem.submenu ?? [])).toContain(
				"对话额度  不限额",
			);
		}

		const expiredItem = zhMenu.find(
			(item) => item.type === "normal" && item.label.startsWith("Cursor"),
		);
		expect(expiredItem?.type).toBe("normal");
		if (expiredItem?.type === "normal") {
			expect(expiredItem.label).toBe("Cursor  登录已过期");
			expect(collectMenuLabels(expiredItem.submenu ?? [])).toContain(
				"登录已过期",
			);
		}
	});

	test("renders balance-only extraUsage remainingAmount and usedAmount cleanly across locales", () => {
		const codexBalance = makeSnapshot({
			providerId: "codex",
			displayName: "Codex",
			planName: "Plus",
			windows: [makeWindow({ remainingPercent: 80, usedPercent: 20 })],
			extraUsage: {
				enabled: true,
				usedAmount: null,
				limitAmount: null,
				remainingAmount: 18.5,
				currency: "USD",
				unit: null,
				label: "Credits",
			},
		});
		const ampUsedOnly = makeSnapshot({
			providerId: "amp",
			displayName: "Amp",
			planName: null,
			windows: [makeWindow({ remainingPercent: 60, usedPercent: 40 })],
			extraUsage: {
				enabled: true,
				usedAmount: 4.25,
				limitAmount: null,
				remainingAmount: null,
				currency: null,
				unit: "credits",
				label: "Balance",
			},
		});

		const enMenu = buildTrayMenu(
			makePayload([codexBalance, ampUsedOnly]),
			true,
			nowMs,
			"en",
		);
		const codexItem = enMenu.find(
			(item) => item.type === "normal" && item.label.startsWith("Codex Plus"),
		);
		if (codexItem?.type === "normal") {
			expect(collectMenuLabels(codexItem.submenu ?? [])).toContain(
				"Credits  $18.50",
			);
		}
		const ampItem = enMenu.find(
			(item) => item.type === "normal" && item.label.startsWith("Amp"),
		);
		if (ampItem?.type === "normal") {
			expect(collectMenuLabels(ampItem.submenu ?? [])).toContain(
				"Balance  4.25 credits",
			);
		}

		const zhMenu = buildTrayMenu(
			makePayload([codexBalance, ampUsedOnly]),
			true,
			nowMs,
			"zh-CN",
		);
		const zhCodex = zhMenu.find(
			(item) => item.type === "normal" && item.label.startsWith("Codex Plus"),
		);
		if (zhCodex?.type === "normal") {
			expect(collectMenuLabels(zhCodex.submenu ?? [])).toContain(
				"可用积分  $18.50",
			);
		}
		const zhAmp = zhMenu.find(
			(item) => item.type === "normal" && item.label.startsWith("Amp"),
		);
		if (zhAmp?.type === "normal") {
			expect(collectMenuLabels(zhAmp.submenu ?? [])).toContain(
				"Balance  4.25 积分",
			);
		}
	});

	test("formats localized reset countdowns cleanly across all supported locales", () => {
		const locales: AppLocale[] = [
			"en",
			"zh-CN",
			"zh-TW",
			"ja",
			"ko",
			"de",
			"es",
			"fr",
		];
		expect(
			formatResetLabelLocalized(
				createLocaleTranslator("zh-CN"),
				nowMs + (3 * 60 + 8) * 60_000,
				nowMs,
			),
		).toBe("3 小时 8 分钟后重置");
		expect(
			formatResetLabelLocalized(
				createLocaleTranslator("en"),
				nowMs + (3 * 60 + 8) * 60_000,
				nowMs,
			),
		).toBe("Resets in 3h 8m");
		expect(
			formatResetLabelLocalized(createLocaleTranslator("zh-CN"), null, nowMs),
		).toBeNull();

		for (const locale of locales) {
			const menu = buildTrayMenu(
				makePayload([makeSnapshot()]),
				true,
				nowMs,
				locale,
			);
			const settingsItem = menu.find(
				(item) =>
					item.type === "normal" && item.action === "open-tray-settings",
			);
			expect(settingsItem).toBeDefined();
			const labels = collectMenuLabels(menu);
			expect(labels.length).toBeGreaterThan(0);
			for (const label of labels) {
				expect(FORBIDDEN_CHARS_RE.test(label)).toBe(false);
				expect(FORBIDDEN_JARGON_RE.test(label)).toBe(false);
			}

			const usedClockMenu = buildTrayMenu(
				makePayload([
					makeSnapshot({
						windows: [
							makeWindow({
								usedPercent: 40,
								remainingPercent: 60,
								resetsAt: nowMs + 90 * 60_000,
							}),
						],
					}),
				]),
				true,
				nowMs,
				locale,
				{ showUsed: true, resetTimeStyle: "clock" },
			);
			for (const label of collectMenuLabels(usedClockMenu)) {
				expect(FORBIDDEN_CHARS_RE.test(label)).toBe(false);
				expect(FORBIDDEN_JARGON_RE.test(label)).toBe(false);
			}

			const providerMenu = buildProviderTrayMenu(
				makeSnapshot({
					windows: [
						makeWindow({
							usedPercent: 40,
							remainingPercent: 60,
							resetsAt: nowMs + 90 * 60_000,
						}),
					],
				}),
				true,
				nowMs,
				locale,
				{ showUsed: true, resetTimeStyle: "clock" },
			);
			expect(
				providerMenu.find(
					(item) =>
						item.type === "normal" && item.action === "open-tray-settings",
				),
			).toBeDefined();
			for (const label of collectMenuLabels(providerMenu)) {
				expect(FORBIDDEN_CHARS_RE.test(label)).toBe(false);
				expect(FORBIDDEN_JARGON_RE.test(label)).toBe(false);
			}
		}
	});

	test("formats trayShowUsed percentages and clock reset times in merged and provider menus", () => {
		const resetIn90m = nowMs + 90 * 60_000;
		const resetIn3d = nowMs + 3 * 24 * 60 * 60_000;
		const snap = makeSnapshot({
			providerId: "claude",
			displayName: "Claude",
			planName: "Pro",
			accountLabel: "dev@example.com",
			windows: [
				makeWindow({
					id: "five_hour",
					label: "5-hour session",
					usedPercent: 40,
					remainingPercent: 60,
					resetsAt: resetIn90m,
				}),
				makeWindow({
					id: "weekly",
					label: "Weekly",
					usedPercent: 25,
					remainingPercent: 75,
					resetsAt: resetIn3d,
					isPrimary: false,
				}),
			],
		});

		const zhMenu = buildTrayMenu(makePayload([snap]), true, nowMs, "zh-CN", {
			showUsed: true,
			resetTimeStyle: "clock",
		});
		expect(
			zhMenu.find(
				(item) =>
					item.type === "normal" && item.action === "open-tray-settings",
			),
		).toEqual({
			type: "normal",
			label: "菜单栏设置...",
			action: "open-tray-settings",
		});
		const zhProvider = zhMenu.find(
			(item) => item.type === "normal" && item.label.startsWith("Claude Pro"),
		);
		expect(zhProvider?.type).toBe("normal");
		if (zhProvider?.type === "normal") {
			expect(zhProvider.label).toBe("Claude Pro  已用 40%");
			const subLabels = collectMenuLabels(zhProvider.submenu ?? []);
			expect(subLabels).toContain(
				`5 小时会话  已用 40%  将于 ${expectedLocalClock(resetIn90m, false)} 重置`,
			);
			expect(subLabels).toContain(
				`每周限额  已用 25%  将于 ${expectedLocalClock(resetIn3d, true)} 重置`,
			);
		}

		const enProviderMenu = buildProviderTrayMenu(snap, false, nowMs, "en", {
			showUsed: true,
			resetTimeStyle: "clock",
		});
		const labels = collectMenuLabels(enProviderMenu);
		expect(labels).toContain("Claude Pro  40% used");
		expect(labels).toContain("dev@example.com");
		expect(labels).toContain(
			`5-hour session  40% used  Resets at ${expectedLocalClock(resetIn90m, false)}`,
		);
		expect(labels).toContain(
			`Weekly  25% used  Resets ${expectedLocalClock(resetIn3d, true)}`,
		);
		expect(
			enProviderMenu.find(
				(item) =>
					item.type === "normal" && item.action === "refresh-provider:claude",
			),
		).toBeDefined();
		expect(
			enProviderMenu.find(
				(item) => item.type === "normal" && item.action === "open-quotas",
			),
		).toBeDefined();
		expect(
			enProviderMenu.find(
				(item) =>
					item.type === "normal" && item.action === "open-tray-settings",
			),
		).toEqual({
			type: "normal",
			label: "Menu Bar Settings...",
			action: "open-tray-settings",
		});
		expect(
			enProviderMenu.find(
				(item) => item.type === "normal" && item.action === "toggle-window",
			),
		).toEqual({
			type: "normal",
			label: "Open Main Window",
			action: "toggle-window",
		});
		expect(
			enProviderMenu.find(
				(item) => item.type === "normal" && item.action === "quit",
			),
		).toBeDefined();
	});
});

describe("parseTrayAction & createDesktopTrayController", () => {
	test("parses tray menu actions cleanly", () => {
		expect(parseTrayAction("toggle-window")).toEqual({
			type: "toggle-window",
		});
		expect(parseTrayAction("open-quotas")).toEqual({ type: "open-quotas" });
		expect(parseTrayAction("open-tray-settings")).toEqual({
			type: "open-tray-settings",
		});
		expect(parseTrayAction("refresh-quotas")).toEqual({
			type: "refresh-quotas",
		});
		expect(parseTrayAction("refresh-provider:codex")).toEqual({
			type: "refresh-provider",
			providerId: "codex",
		});
		expect(parseTrayAction("quit")).toEqual({ type: "quit" });
		expect(parseTrayAction("")).toBeNull();
		expect(parseTrayAction("unknown")).toBeNull();
		expect(parseTrayAction(undefined)).toBeNull();
	});

	test("handles tray.id === 0 gracefully without calling native methods", () => {
		let setTitleCalls = 0;
		let setMenuCalls = 0;
		let onCalls = 0;
		let removeCalls = 0;
		const capturedOptions: TrayOptions[] = [];

		const controller = createDesktopTrayController({
			platform: "linux",
			createTray: (options) => {
				capturedOptions.push(options);
				return {
					id: 0,
					setTitle: () => {
						setTitleCalls += 1;
					},
					setMenu: () => {
						setMenuCalls += 1;
					},
					on: () => {
						onCalls += 1;
					},
					remove: () => {
						removeCalls += 1;
					},
				};
			},
			onAction: () => {},
		});

		expect(capturedOptions[0]?.image).toBe("views://mainview/tray-icon.png");
		expect(capturedOptions[0]?.template).toBe(false);
		expect(controller.isAvailable()).toBe(false);
		expect(controller.getTrayId()).toBe(0);

		controller.setWindowVisible(false);
		controller.update({ payload: makePayload([makeSnapshot()]) });
		controller.remove();

		expect(setTitleCalls).toBe(0);
		expect(setMenuCalls).toBe(0);
		expect(onCalls).toBe(0);
		expect(removeCalls).toBe(0);
	});

	test("wires macOS template icon directly via createTray without setImage, recreates on image change to preserve template rendering, updates title-only in place, and removes idempotently", () => {
		interface CreatedTray {
			id: number;
			options: TrayOptions;
			titles: string[];
			setImageCalls: string[];
			menus: MenuItemConfig[][];
			removeCalls: number;
			clickHandler?: (event: unknown) => void;
		}
		let nextId = 42;
		const createdTrays: CreatedTray[] = [];
		const actions: ReturnType<typeof parseTrayAction>[] = [];
		const cacheDir = mkdtempSync(join(tmpdir(), "coding-tokens-tray-test-"));

		try {
			const controller = createDesktopTrayController({
				platform: "darwin",
				iconCacheDir: cacheDir,
				initialPayload: makePayload([makeSnapshot()]),
				initialSettings: makeSettings({
					locale: "en",
					trayIconStyle: "meter",
				}),
				initialWindowVisible: true,
				now: () => 1_700_000_000_000,
				createTray: (options) => {
					const rec: CreatedTray = {
						id: nextId++,
						options,
						titles: [],
						setImageCalls: [],
						menus: [],
						removeCalls: 0,
					};
					createdTrays.push(rec);
					const mockTray: DesktopTrayInstance = {
						id: rec.id,
						setTitle: (title) => {
							rec.titles.push(title);
						},
						setImage: (imagePath) => {
							rec.setImageCalls.push(imagePath);
						},
						setMenu: (menu) => {
							rec.menus.push(menu);
						},
						on: (_name, handler) => {
							rec.clickHandler = handler;
						},
						remove: () => {
							rec.removeCalls += 1;
						},
					};
					return mockTray;
				},
				onAction: (action) => actions.push(action),
			});

			// Initial tray receives resolved meter template image directly in createTray (never setImage)
			expect(createdTrays).toHaveLength(1);
			expect(createdTrays[0]?.options.image).toBe(
				join(cacheDir, "meter-p68-sn-fTemplate@2x.png"),
			);
			expect(createdTrays[0]?.options.template).toBe(true);
			expect(createdTrays[0]?.options.width).toBe(18);
			expect(createdTrays[0]?.options.height).toBe(18);
			expect(createdTrays[0]?.options.title).toBe("");
			expect(createdTrays[0]?.setImageCalls).toEqual([]);
			expect(existsSync(createdTrays[0]?.options.image ?? "")).toBe(true);
			expect(controller.isAvailable()).toBe(true);
			expect(controller.getTrayId()).toBe(42);
			expect(createdTrays[0]?.menus[0]?.[0]).toEqual({
				type: "normal",
				label: "Open Main Window",
				action: "toggle-window",
			});

			// Identical image updates title/menu in place without recreating or calling setImage
			controller.setWindowVisible(false);
			expect(createdTrays).toHaveLength(1);
			expect(createdTrays[0]?.setImageCalls).toEqual([]);
			expect(createdTrays[0]?.menus[1]?.[0]).toEqual({
				type: "normal",
				label: "Open Main Window",
				action: "toggle-window",
			});

			// Updating quota values changes meter image path: on macOS recreates tray with template: true instead of calling setImage
			controller.update({
				payload: makePayload([
					makeSnapshot({
						windows: [
							makeWindow({
								id: "five_hour",
								remainingPercent: 67,
								usedPercent: 33,
							}),
							makeWindow({
								id: "weekly",
								label: "Weekly",
								remainingPercent: 87,
								usedPercent: 13,
								windowMinutes: 10_080,
								isPrimary: false,
							}),
						],
					}),
				]),
			});
			expect(createdTrays).toHaveLength(2);
			expect(createdTrays[0]?.removeCalls).toBe(1);
			expect(createdTrays[1]?.options.image).toBe(
				join(cacheDir, "meter-p67-s87-fTemplate@2x.png"),
			);
			expect(createdTrays[1]?.options.template).toBe(true);
			expect(createdTrays[1]?.setImageCalls).toEqual([]);
			expect(existsSync(createdTrays[1]?.options.image ?? "")).toBe(true);

			// Switching to meter_with_text + zh-CN keeps same image path: updates title and menu in place with zero recreation
			controller.update({
				settings: makeSettings({
					locale: "zh-CN",
					trayIconStyle: "meter_with_text",
					trayMergedSource: "lowest_remaining",
				}),
			});
			expect(createdTrays).toHaveLength(2);
			expect(createdTrays[1]?.titles.at(-1)).toBe("5h 67%");
			expect(createdTrays[1]?.menus.at(-1)?.[0]).toEqual({
				type: "normal",
				label: "打开主窗口",
				action: "toggle-window",
			});
			expect(createdTrays[1]?.menus.at(-1)?.[1]).toEqual({
				type: "normal",
				label: "查看额度",
				action: "open-quotas",
			});

			// Toggling trayShowUsed flips dynamic meter bar fill from remaining (67/87) to used (33/13) and recreates template tray
			controller.update({
				settings: makeSettings({
					locale: "zh-CN",
					trayIconStyle: "meter_with_text",
					trayMergedSource: "lowest_remaining",
					trayShowUsed: true,
				}),
			});
			expect(createdTrays).toHaveLength(3);
			expect(createdTrays[2]?.options.title).toBe("5h 33%");
			expect(createdTrays[2]?.options.image).toBe(
				join(cacheDir, "meter-p33-s13-fTemplate@2x.png"),
			);
			expect(createdTrays[2]?.options.template).toBe(true);

			// Clearing quota data falls back to the static template icon
			controller.update({ payload: makePayload([]) });
			expect(createdTrays).toHaveLength(4);
			expect(createdTrays[3]?.options.image).toBe(
				"views://mainview/tray-iconTemplate.png",
			);

			// Zero setImage calls ever made on macOS across the entire lifecycle
			expect(createdTrays.every((t) => t.setImageCalls.length === 0)).toBe(
				true,
			);

			const emitClick = createdTrays[3]?.clickHandler;
			emitClick?.({ data: { action: "open-quotas" } });
			emitClick?.({ data: { action: "open-tray-settings" } });
			emitClick?.({ data: { action: "refresh-provider:claude" } });
			emitClick?.({ data: { action: "" } });
			expect(actions).toEqual([
				{ type: "open-quotas" },
				{ type: "open-tray-settings" },
				{ type: "refresh-provider", providerId: "claude" },
			]);

			controller.remove();
			controller.remove();
			expect(createdTrays.every((t) => t.removeCalls === 1)).toBe(true);
			expect(controller.isAvailable()).toBe(false);
			expect(controller.getTrayId()).toBe(0);
			expect(controller.getTrayIds()).toEqual([]);
		} finally {
			rmSync(cacheDir, { recursive: true, force: true });
		}
	});

	test("multi-tray mode spawns independent trays per enabled active provider, caps at 6, reconciles mode toggles, and cleans up all handles", () => {
		interface MockTrayRecord {
			id: number;
			options: TrayOptions;
			titles: string[];
			images: string[];
			menus: MenuItemConfig[][];
			removed: boolean;
			removeCalls: number;
			clickHandler?: (event: unknown) => void;
		}

		let nextId = 100;
		const records: MockTrayRecord[] = [];
		const actions: ReturnType<typeof parseTrayAction>[] = [];
		const cacheDir = mkdtempSync(join(tmpdir(), "coding-tokens-multi-tray-"));
		const nowMs = 1_700_000_000_000;

		const claude = makeSnapshot({
			providerId: "claude",
			displayName: "Claude",
			windows: [
				makeWindow({
					id: "five_hour",
					usedPercent: 40,
					remainingPercent: 60,
					resetsAt: nowMs + 23 * 60_000,
				}),
				makeWindow({
					id: "weekly",
					label: "Weekly",
					usedPercent: 20,
					remainingPercent: 80,
					isPrimary: false,
				}),
			],
		});
		const codex = makeSnapshot({
			providerId: "codex",
			displayName: "Codex",
			windows: [
				makeWindow({
					id: "five_hour",
					usedPercent: 10,
					remainingPercent: 90,
					resetsAt: nowMs + 2 * 60 * 60_000,
				}),
			],
		});
		const disabledGemini = makeSnapshot({
			providerId: "gemini",
			displayName: "Gemini",
			windows: [makeWindow({ usedPercent: 50, remainingPercent: 50 })],
		});

		try {
			const controller = createDesktopTrayController({
				platform: "darwin",
				iconCacheDir: cacheDir,
				now: () => nowMs,
				initialPayload: makePayload(
					[codex, claude, disabledGemini],
					[{ providerId: "gemini", enabled: false, hasManualKey: false }],
				),
				initialSettings: makeSettings({
					trayMergeIcons: false,
					trayIconStyle: "meter_with_text",
					trayTextMode: "both",
					trayResetTimeStyle: "countdown",
					trayShowUsed: false,
				}),
				createTray: (options) => {
					const rec: MockTrayRecord = {
						id: nextId++,
						options,
						titles: [options.title ?? ""],
						images: [],
						menus: [],
						removed: false,
						removeCalls: 0,
					};
					records.push(rec);
					return {
						id: rec.id,
						setTitle: (title) => {
							rec.titles.push(title);
						},
						setImage: (imagePath) => {
							rec.images.push(imagePath);
						},
						setMenu: (menu) => {
							rec.menus.push(menu);
						},
						on: (_name, handler) => {
							rec.clickHandler = handler;
						},
						remove: () => {
							rec.removed = true;
							rec.removeCalls += 1;
						},
					};
				},
				onAction: (action) => actions.push(action),
			});

			// Spawned 2 independent trays in alphabetical order (Claude, Codex); disabled Gemini excluded
			expect(records).toHaveLength(2);
			expect(controller.getTrayIds()).toEqual([100, 101]);

			const claudeTray = records[0];
			const codexTray = records[1];
			expect(claudeTray?.options.title).toBe("5h 60% 23m");
			expect(claudeTray?.options.image).toBe(
				join(cacheDir, "meter-p60-s80-fTemplate@2x.png"),
			);
			expect(claudeTray?.images).toEqual([]);
			expect(
				claudeTray?.menus[0]?.some(
					(item) =>
						item.type === "normal" && item.action === "refresh-provider:claude",
				),
			).toBe(true);
			expect(
				claudeTray?.menus[0]?.some(
					(item) =>
						item.type === "normal" && item.action === "open-tray-settings",
				),
			).toBe(true);

			expect(codexTray?.options.title).toBe("90% 2h");
			expect(codexTray?.options.image).toBe(
				join(cacheDir, "meter-p90-sn-fTemplate@2x.png"),
			);
			expect(codexTray?.images).toEqual([]);
			expect(
				codexTray?.menus[0]?.some(
					(item) =>
						item.type === "normal" && item.action === "refresh-provider:codex",
				),
			).toBe(true);

			// Click events from each tray route cleanly
			codexTray?.clickHandler?.({ data: { action: "open-tray-settings" } });
			expect(actions).toEqual([{ type: "open-tray-settings" }]);

			// Updating with trayShowUsed flips BOTH trays' meter fill and recreates on macOS to preserve template rendering
			controller.update({
				settings: makeSettings({
					trayMergeIcons: false,
					trayIconStyle: "meter_with_text",
					trayTextMode: "percent",
					trayShowUsed: true,
				}),
			});
			const activeAfterFlip = records.filter((r) => !r.removed);
			expect(activeAfterFlip).toHaveLength(2);
			expect(activeAfterFlip[0]?.options.title).toBe("5h 40%");
			expect(activeAfterFlip[0]?.options.image).toBe(
				join(cacheDir, "meter-p40-s20-fTemplate@2x.png"),
			);
			expect(activeAfterFlip[1]?.options.title).toBe("10%");
			expect(activeAfterFlip[1]?.options.image).toBe(
				join(cacheDir, "meter-p10-sn-fTemplate@2x.png"),
			);
			expect(records.every((r) => r.images.length === 0)).toBe(true);

			// Capping at 6 trays when 8 enabled providers exist
			const eightProviders: QuotaProviderSnapshot[] = [
				"amp",
				"antigravity",
				"claude",
				"codex",
				"copilot",
				"cursor",
				"gemini",
				"kiro",
			].map((id) =>
				makeSnapshot({
					providerId: id as QuotaProviderId,
					displayName: id.toUpperCase(),
					windows: [makeWindow({ usedPercent: 20, remainingPercent: 80 })],
				}),
			);
			controller.update({ payload: makePayload(eightProviders) });
			expect(controller.getTrayIds()).toHaveLength(6);

			// Switching back to trayMergeIcons: true removes all 6 per-provider trays and spawns 1 merged tray
			controller.update({
				settings: makeSettings({
					trayMergeIcons: true,
					trayIconStyle: "meter",
				}),
			});
			expect(controller.getTrayIds()).toHaveLength(1);
			const activeRecords = records.filter((r) => !r.removed);
			expect(activeRecords).toHaveLength(1);

			// Switching to multi-tray mode with 0 active providers keeps 1 default fallback tray
			controller.update({
				payload: makePayload([]),
				settings: makeSettings({ trayMergeIcons: false }),
			});
			expect(controller.getTrayIds()).toHaveLength(1);
			expect(records.filter((r) => !r.removed)).toHaveLength(1);

			// controller.remove() cleans up every remaining tray idempotently
			controller.remove();
			controller.remove();
			expect(records.every((r) => r.removed && r.removeCalls === 1)).toBe(true);
			expect(controller.isAvailable()).toBe(false);
			expect(controller.getTrayIds()).toEqual([]);
		} finally {
			rmSync(cacheDir, { recursive: true, force: true });
		}
	});

	test("DataStore validates and persists the 6 new tray settings and upgrades legacy DB settings", () => {
		const tmpDir = mkdtempSync(join(tmpdir(), "coding-tokens-store-tray-"));
		const dbPath = join(tmpDir, "store.sqlite");
		const store = new DataStore();
		try {
			store.configure({
				dbPath,
				skipAutoPricingRefresh: true,
				skipAutoQuotaRefresh: true,
				skipLiveProbes: true,
			});

			const updated = store.writeSettings({
				trayMergeIcons: false,
				trayIconStyle: "meter_with_text",
				trayTextMode: "pace",
				trayMergedSource: "primary_provider",
				trayShowUsed: true,
				trayResetTimeStyle: "clock",
			});
			expect(updated.trayMergeIcons).toBe(false);
			expect(updated.trayIconStyle).toBe("meter_with_text");
			expect(updated.trayTextMode).toBe("pace");
			expect(updated.trayMergedSource).toBe("primary_provider");
			expect(updated.trayShowUsed).toBe(true);
			expect(updated.trayResetTimeStyle).toBe("clock");

			const reloaded = store.readSettings();
			expect(reloaded.trayMergeIcons).toBe(false);
			expect(reloaded.trayIconStyle).toBe("meter_with_text");
			expect(reloaded.trayTextMode).toBe("pace");
			expect(reloaded.trayMergedSource).toBe("primary_provider");
			expect(reloaded.trayShowUsed).toBe(true);
			expect(reloaded.trayResetTimeStyle).toBe("clock");

			// Invalid enum/boolean values fall back safely via normalizeSettings
			const sanitized = normalizeSettings({
				trayMergeIcons: "nope" as unknown as boolean,
				trayIconStyle: "billboard" as unknown as AppSettings["trayIconStyle"],
				trayTextMode: "verbose" as unknown as AppSettings["trayTextMode"],
				trayMergedSource:
					"random" as unknown as AppSettings["trayMergedSource"],
				trayShowUsed: 1 as unknown as boolean,
				trayResetTimeStyle:
					"iso" as unknown as AppSettings["trayResetTimeStyle"],
			});
			expect(sanitized.trayMergeIcons).toBe(true);
			expect(sanitized.trayIconStyle).toBe("brand_with_text");
			expect(sanitized.trayTextMode).toBe("percent");
			expect(sanitized.trayMergedSource).toBe("current_selection");
			expect(sanitized.trayShowUsed).toBe(false);
			expect(sanitized.trayResetTimeStyle).toBe("countdown");

			// Legacy DB row without new keys derives meter_with_text + lowest_remaining
			const upgraded = normalizeSettings({
				trayDisplayMode: "lowest_remaining",
			});
			expect(upgraded.trayIconStyle).toBe("meter_with_text");
			expect(upgraded.trayMergedSource).toBe("lowest_remaining");
		} finally {
			store.close();
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});

describe("CodexBar dual-bar tray meter icon renderer", () => {
	function readPngDimensions(bytes: Uint8Array): {
		signature: number[];
		width: number;
		height: number;
		colorType: number;
	} {
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		return {
			signature: Array.from(bytes.subarray(0, 8)),
			width: view.getUint32(16, false),
			height: view.getUint32(20, false),
			colorType: bytes[25] ?? -1,
		};
	}

	function sumAlpha(rgba: Uint8Array): number {
		let total = 0;
		for (let i = 3; i < rgba.length; i += 4) {
			total += rgba[i] ?? 0;
		}
		return total;
	}

	test("renders valid 36x36 RGBA template PNGs with distinct pixels for 100%, 50%, 0%, and stale", () => {
		const png100 = renderTrayMeterPng({
			primaryRemaining: 100,
			secondaryRemaining: 100,
			stale: false,
		});
		const meta = readPngDimensions(png100);
		expect(meta.signature).toEqual([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		]);
		expect(meta.width).toBe(TRAY_ICON_RETINA_SIZE);
		expect(meta.height).toBe(TRAY_ICON_RETINA_SIZE);
		expect(meta.colorType).toBe(6);

		const rgba100 = renderTrayMeterRgba({
			primaryRemaining: 100,
			secondaryRemaining: 100,
			stale: false,
		});
		const rgba50 = renderTrayMeterRgba({
			primaryRemaining: 50,
			secondaryRemaining: 50,
			stale: false,
		});
		const rgba0 = renderTrayMeterRgba({
			primaryRemaining: 0,
			secondaryRemaining: 0,
			stale: false,
		});
		const rgbaStale = renderTrayMeterRgba({
			primaryRemaining: 100,
			secondaryRemaining: 100,
			stale: true,
		});

		// Template mode keeps RGB pure black (0, 0, 0) while encoding geometry in alpha
		for (let i = 0; i < rgba50.rgba.length; i += 4) {
			expect(rgba50.rgba[i]).toBe(0);
			expect(rgba50.rgba[i + 1]).toBe(0);
			expect(rgba50.rgba[i + 2]).toBe(0);
		}

		const alpha100 = sumAlpha(rgba100.rgba);
		const alpha50 = sumAlpha(rgba50.rgba);
		const alpha0 = sumAlpha(rgba0.rgba);
		const alphaStale = sumAlpha(rgbaStale.rgba);

		expect(alpha0).toBeGreaterThan(0);
		expect(alpha50).toBeGreaterThan(alpha0);
		expect(alpha100).toBeGreaterThan(alpha50);
		expect(alpha100).toBeGreaterThan(alphaStale);
		expect(alphaStale).toBeGreaterThan(alpha0);
	});

	test("uses single-window prominent layout when secondaryRemaining is null and caches written temp files", () => {
		const dual = renderTrayMeterRgba({
			primaryRemaining: 75,
			secondaryRemaining: 50,
			stale: false,
		});
		const single = renderTrayMeterRgba({
			primaryRemaining: 75,
			secondaryRemaining: null,
			stale: false,
		});
		// Row y=19 is inside the single-window primary bar (y=6..22) but in the gap (y=17..23) of dual-bar
		const dualGapPixelAlpha = dual.rgba[(19 * 36 + 10) * 4 + 3] ?? 0;
		const singlePrimaryPixelAlpha = single.rgba[(19 * 36 + 10) * 4 + 3] ?? 0;
		expect(dualGapPixelAlpha).toBe(0);
		expect(singlePrimaryPixelAlpha).toBe(255);

		expect(
			getTrayMeterIconFilename({
				primaryRemaining: 67.4,
				secondaryRemaining: 86.6,
				stale: false,
				template: true,
			}),
		).toBe("meter-p67-s87-fTemplate@2x.png");

		const cacheDir = mkdtempSync(join(tmpdir(), "coding-tokens-icon-cache-"));
		try {
			const firstPath = ensureTrayMeterIconPath({
				primaryRemaining: 67,
				secondaryRemaining: 87,
				stale: false,
				template: true,
				cacheDir,
			});
			const firstMtime = statSync(firstPath).mtimeMs;
			const secondPath = ensureTrayMeterIconPath({
				primaryRemaining: 67.2,
				secondaryRemaining: 86.8,
				stale: false,
				template: true,
				cacheDir,
			});
			expect(secondPath).toBe(firstPath);
			expect(statSync(secondPath).mtimeMs).toBe(firstMtime);
		} finally {
			rmSync(cacheDir, { recursive: true, force: true });
		}
	});

	test("regenerated static fallback assets are valid CodexBar dual-bar PNGs", () => {
		const root = process.cwd();
		const expectedAssets = [
			{
				path: join(root, "assets/tray-iconTemplate@2x.png"),
				size: TRAY_ICON_RETINA_SIZE,
			},
			{
				path: join(root, "assets/tray-iconTemplate.png"),
				size: TRAY_ICON_1X_SIZE,
			},
			{
				path: join(root, "assets/tray-icon.png"),
				size: TRAY_ICON_NON_MAC_SIZE,
			},
		];

		for (const asset of expectedAssets) {
			const bytes = new Uint8Array(readFileSync(asset.path));
			const meta = readPngDimensions(bytes);
			expect(meta.signature).toEqual([
				0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
			]);
			expect(meta.width).toBe(asset.size);
			expect(meta.height).toBe(asset.size);
			expect(meta.colorType).toBe(6);
		}
	});
});

describe("CodexBar brand icon, per-provider window selection, popover routing, and popover geometry", () => {
	test("Antigravity with trayProviderWindows renders antigravityTemplate@2x.png + G W 84% and updates title via setTitle without recreating tray", () => {
		const created: Array<{
			id: number;
			options: TrayOptions;
			titles: string[];
			setImageCalls: string[];
			removeCalls: number;
		}> = [];
		let nextId = 200;

		const gemini5h = makeWindow({
			id: "antigravity-quota-summary-gemini-5h",
			label: "Gemini (5h)",
			usedPercent: 10,
			remainingPercent: 90,
			windowMinutes: 300,
			isPrimary: true,
		});
		const antigravity = makeSnapshot({
			providerId: "antigravity",
			displayName: "Antigravity",
			windows: [
				gemini5h,
				makeWindow({
					id: "antigravity-quota-summary-gemini-weekly",
					label: "Gemini (Weekly)",
					usedPercent: 16,
					remainingPercent: 84,
					windowMinutes: 10_080,
					isPrimary: false,
				}),
			],
		});

		const controller = createDesktopTrayController({
			platform: "darwin",
			initialPayload: makePayload([antigravity]),
			initialSettings: makeSettings({
				trayIconStyle: "brand_with_text",
				trayShowWindowLabel: true,
				trayProviderWindows: {
					antigravity: "antigravity-quota-summary-gemini-weekly",
				},
			}),
			createTray: (options) => {
				const rec: {
					id: number;
					options: TrayOptions;
					titles: string[];
					setImageCalls: string[];
					removeCalls: number;
				} = {
					id: nextId++,
					options,
					titles: [],
					setImageCalls: [],
					removeCalls: 0,
				};
				created.push(rec);
				return {
					id: rec.id,
					setTitle: (title) => {
						rec.titles.push(title);
					},
					setImage: (img) => {
						rec.setImageCalls.push(img);
					},
					setMenu: () => {},
					on: () => {},
					remove: () => {
						rec.removeCalls += 1;
					},
				};
			},
			onAction: () => {},
		});

		expect(created).toHaveLength(1);
		expect(created[0]?.options.image).toEndWith("antigravityTemplate@2x.png");
		expect(created[0]?.options.template).toBe(true);
		expect(created[0]?.options.width).toBe(18);
		expect(created[0]?.options.height).toBe(18);
		expect(created[0]?.options.title).toBe("G W 84%");
		expect(created[0]?.setImageCalls).toEqual([]);

		// Updating remaining percentage on the same provider changes only title via setTitle with zero tray recreation
		const updatedAntigravity = makeSnapshot({
			...antigravity,
			windows: [
				gemini5h,
				makeWindow({
					id: "antigravity-quota-summary-gemini-weekly",
					label: "Gemini (Weekly)",
					usedPercent: 25,
					remainingPercent: 75,
					windowMinutes: 10_080,
					isPrimary: false,
				}),
			],
		});
		controller.update({ payload: makePayload([updatedAntigravity]) });
		expect(created).toHaveLength(1);
		expect(created[0]?.titles).toEqual(["G W 75%"]);
		expect(created[0]?.setImageCalls).toEqual([]);

		// Switching selected provider to Claude changes brand image path, so macOS recreates tray with template: true
		const claude = makeSnapshot({
			providerId: "claude",
			displayName: "Claude",
			windows: [makeWindow({ usedPercent: 30, remainingPercent: 70 })],
		});
		controller.update({
			payload: makePayload([updatedAntigravity, claude]),
			settings: makeSettings({
				trayIconStyle: "brand_with_text",
				trayMergedSource: "current_selection",
				traySelectedProvider: "claude",
			}),
		});
		expect(created).toHaveLength(2);
		expect(created[0]?.removeCalls).toBe(1);
		expect(created[1]?.options.image).toEndWith("claudeTemplate@2x.png");
		expect(created[1]?.options.template).toBe(true);
		expect(created[1]?.options.title).toBe("70%");
		expect(created[1]?.setImageCalls).toEqual([]);

		controller.remove();
	});

	test("on non-macOS platforms, changing imagePath updates via setImage without recreating tray", () => {
		let createCount = 0;
		const setImageCalls: string[] = [];
		const setTitleCalls: string[] = [];

		const antigravity = makeSnapshot({
			providerId: "antigravity",
			displayName: "Antigravity",
			windows: [makeWindow({ usedPercent: 16, remainingPercent: 84 })],
		});
		const claude = makeSnapshot({
			providerId: "claude",
			displayName: "Claude",
			windows: [makeWindow({ usedPercent: 30, remainingPercent: 70 })],
		});

		const controller = createDesktopTrayController({
			platform: "linux",
			initialPayload: makePayload([antigravity, claude]),
			initialSettings: makeSettings({
				trayIconStyle: "brand_with_text",
				traySelectedProvider: "antigravity",
			}),
			createTray: () => {
				createCount += 1;
				return {
					id: 500 + createCount,
					setTitle: (title) => setTitleCalls.push(title),
					setImage: (img) => setImageCalls.push(img),
					setMenu: () => {},
					on: () => {},
					remove: () => {},
				};
			},
			onAction: () => {},
		});

		expect(createCount).toBe(1);
		controller.update({
			settings: makeSettings({
				trayIconStyle: "brand_with_text",
				traySelectedProvider: "claude",
			}),
		});
		expect(createCount).toBe(1);
		expect(setTitleCalls.at(-1)).toBe("70%");
		expect(setImageCalls).toHaveLength(1);
		expect(setImageCalls[0]).toEndWith("claude.png");
		controller.remove();
	});

	test("usePopover: true skips setMenu and routes empty-action tray-clicked to onTrayClick with tray bounds", () => {
		let setMenuCalls = 0;
		const clicks: TrayClickContext[] = [];
		const handlers = new Map<number, (event: unknown) => void>();
		let nextId = 300;

		const claude = makeSnapshot({
			providerId: "claude",
			displayName: "Claude",
			windows: [makeWindow({ remainingPercent: 65, usedPercent: 35 })],
		});

		const controller = createDesktopTrayController({
			platform: "darwin",
			usePopover: true,
			initialPayload: makePayload([claude]),
			initialSettings: makeSettings({ trayMergeIcons: true }),
			createTray: () => {
				const id = nextId++;
				return {
					id,
					setTitle: () => {},
					setImage: () => {},
					setMenu: () => {
						setMenuCalls += 1;
					},
					getBounds: () => ({ x: 1120, y: 945, width: 64, height: 37 }),
					on: (_name, handler) => {
						handlers.set(id, handler);
					},
					remove: () => {},
				};
			},
			onAction: () => {},
			onTrayClick: (ctx) => clicks.push(ctx),
		});

		expect(setMenuCalls).toBe(0);
		handlers.get(300)?.({ data: { action: "" } });
		expect(clicks).toEqual([
			{
				trayKey: "__merged__",
				providerId: null,
				bounds: { x: 1120, y: 945, width: 64, height: 37 },
			},
		]);

		// Switch to separate icons mode: providerId reflects the specific tray clicked
		controller.update({
			settings: makeSettings({ trayMergeIcons: false }),
		});
		expect(setMenuCalls).toBe(0);
		const separatedId = controller.getTrayIds()[0];
		expect(separatedId).toBeDefined();
		if (separatedId !== undefined) {
			handlers.get(separatedId)?.({ data: { action: "" } });
		}
		expect(clicks[1]).toEqual({
			trayKey: "claude",
			providerId: "claude",
			bounds: { x: 1120, y: 945, width: 64, height: 37 },
		});

		controller.remove();
	});

	test("computePopoverFrame converts macOS Cocoa bottom-left trayBounds.y to top-down coordinates and clamps within display workArea", () => {
		const primaryDisplay: Display = {
			id: 1,
			bounds: { x: 0, y: 0, width: 1512, height: 982 },
			workArea: { x: 0, y: 37, width: 1512, height: 945 },
			scaleFactor: 2,
			isPrimary: true,
		};
		const externalDisplay: Display = {
			id: 2,
			bounds: { x: 1512, y: 0, width: 1920, height: 1080 },
			workArea: { x: 1512, y: 25, width: 1920, height: 1055 },
			scaleFactor: 1,
			isPrimary: false,
		};

		// Centered under menu bar item on primary display: 982 - 945 = 37, +4 = 41
		const centered = computePopoverFrame({
			trayBounds: { x: 1120, y: 945, width: 72, height: 37 },
			width: 328,
			height: 460,
			primaryDisplay,
			displays: [primaryDisplay, externalDisplay],
			isMac: true,
		});
		expect(centered).toEqual({
			x: 992,
			y: 41,
			width: 328,
			height: 460,
		});

		// Clamped near right edge of primary display: maxX = 1512 - 328 - 8 = 1176
		const rightClamped = computePopoverFrame({
			trayBounds: { x: 1460, y: 945, width: 40, height: 37 },
			width: 328,
			height: 900,
			primaryDisplay,
			displays: [primaryDisplay],
			isMac: true,
		});
		expect(rightClamped).toEqual({
			x: 1176,
			y: 41,
			width: 328,
			height: 680,
		});

		// Clamped near left edge and minimum height
		const leftClamped = computePopoverFrame({
			trayBounds: { x: 4, y: 945, width: 32, height: 37 },
			width: 328,
			height: 120,
			primaryDisplay,
			displays: [primaryDisplay],
			isMac: true,
		});
		expect(leftClamped).toEqual({
			x: 8,
			y: 41,
			width: 328,
			height: 220,
		});

		// Multi-display lookup anchors inside secondary monitor workArea
		const onExternal = computePopoverFrame({
			trayBounds: { x: 2500, y: 957, width: 60, height: 25 },
			width: 328,
			height: 400,
			primaryDisplay,
			displays: [primaryDisplay, externalDisplay],
			isMac: true,
		});
		expect(onExternal).toEqual({
			x: 2366,
			y: 29,
			width: 328,
			height: 400,
		});

		// Null or zero trayBounds falls back to top-right of primary workArea
		const fallback = computePopoverFrame({
			trayBounds: { x: 0, y: 0, width: 0, height: 0 },
			width: 328,
			height: 460,
			primaryDisplay,
			displays: [primaryDisplay],
			isMac: true,
		});
		expect(fallback).toEqual({
			x: 1172,
			y: 45,
			width: 328,
			height: 460,
		});
	});

	test("createTrayPopoverController pre-creates hidden borderless window, guards blur/reopen races, resizes smoothly, and disposes cleanly", () => {
		let nowMs = 10_000;
		const primaryDisplay: Display = {
			id: 1,
			bounds: { x: 0, y: 0, width: 1512, height: 982 },
			workArea: { x: 0, y: 37, width: 1512, height: 945 },
			scaleFactor: 2,
			isPrimary: true,
		};

		let capturedOpts: Partial<WindowOptionsType> | null = null;
		const frames: Array<[number, number, number, number]> = [];
		const scripts: string[] = [];
		let alwaysOnTop = false;
		let visibleOnAllWorkspaces = false;
		let showCalls = 0;
		let activateCalls = 0;
		let hideCalls = 0;
		let closeCalls = 0;
		const blurHandlers: Array<(event: unknown) => void> = [];

		const popover = createTrayPopoverController({
			url: "http://127.0.0.1:4318",
			isMac: true,
			now: () => nowMs,
			getPrimaryDisplay: () => primaryDisplay,
			getAllDisplays: () => [primaryDisplay],
			createWindow: (opts) => {
				capturedOpts = opts;
				const mockWin: PopoverBrowserWindow = {
					id: 77,
					setFrame: (x, y, w, h) => {
						frames.push([x, y, w, h]);
					},
					setAlwaysOnTop: (val) => {
						alwaysOnTop = val;
					},
					setVisibleOnAllWorkspaces: (val) => {
						visibleOnAllWorkspaces = val;
					},
					show: () => {
						showCalls += 1;
					},
					hide: () => {
						hideCalls += 1;
					},
					activate: () => {
						activateCalls += 1;
					},
					close: () => {
						closeCalls += 1;
					},
					on: (name, handler) => {
						if (name === "blur") blurHandlers.push(handler);
					},
					webview: {
						executeJavascript: (script) => {
							scripts.push(script);
						},
					},
				};
				return mockWin;
			},
		});

		expect(capturedOpts).toMatchObject({
			title: "Coding Tokens Quotas",
			url: "http://127.0.0.1:4318/tray-popover",
			titleBarStyle: "hidden",
			transparent: true,
			hidden: true,
			activate: false,
			styleMask: {
				Borderless: true,
				Titled: false,
				Closable: false,
				Miniaturizable: false,
				Resizable: false,
				FullSizeContentView: true,
			},
		});
		expect(alwaysOnTop).toBe(true);
		expect(visibleOnAllWorkspaces).toBe(true);
		expect(popover.isVisible()).toBe(false);

		// First toggle opens positioned under tray and dispatches custom event
		popover.toggle({
			providerId: "antigravity",
			trayBounds: { x: 1120, y: 945, width: 72, height: 37 },
		});
		expect(popover.isVisible()).toBe(true);
		expect(showCalls).toBe(1);
		expect(activateCalls).toBe(1);
		expect(frames.at(-1)).toEqual([992, 41, 328, 460]);
		expect(scripts.at(-1)).toContain("coding-tokens:popover-open");
		expect(scripts.at(-1)).toContain('"antigravity"');

		// Immediate blur within 180ms guard is ignored
		nowMs += 100;
		for (const handler of blurHandlers) handler({});
		expect(popover.isVisible()).toBe(true);
		expect(hideCalls).toBe(0);

		// Smooth resize updates height while keeping x and y anchored
		popover.resize(520);
		expect(frames.at(-1)).toEqual([992, 41, 328, 520]);

		// Blur after 180ms hides the popover
		nowMs += 200;
		for (const handler of blurHandlers) handler({});
		expect(popover.isVisible()).toBe(false);
		expect(hideCalls).toBe(1);

		// Clicking the same tray icon within 220ms after blur stays closed (no flicker reopen)
		nowMs += 50;
		popover.toggle({
			providerId: "antigravity",
			trayBounds: { x: 1120, y: 945, width: 72, height: 37 },
		});
		expect(popover.isVisible()).toBe(false);
		expect(showCalls).toBe(1);

		// After 220ms guard expires, clicking again opens at resized height 520
		nowMs += 250;
		popover.toggle({
			providerId: "antigravity",
			trayBounds: { x: 1120, y: 945, width: 72, height: 37 },
		});
		expect(popover.isVisible()).toBe(true);
		expect(showCalls).toBe(2);
		expect(frames.at(-1)).toEqual([992, 41, 328, 520]);

		// dispose() closes window idempotently
		popover.dispose();
		popover.dispose();
		expect(closeCalls).toBe(1);
		expect(popover.isVisible()).toBe(false);
	});
});

test("native quota menu uses the chosen meter direction and excludes expired reset credits", () => {
	const now = 1700000000000;
	const snapshot = makeSnapshot({
		resetCredits: [-1, 3600000].map((offset) => ({
			id: String(offset),
			expiresAt: now + offset,
			grantedAt: null,
			resetType: null,
		})),
	});
	const model = nativeMenuModel(
		makePayload([snapshot], [], true),
		makeSettings({ locale: "en", trayShowUsed: true }),
		true,
		now,
	);
	expect(model.providers[0]?.rows[0]).toMatchObject({
		value: "32% used",
		fill: 32,
		reset: "Resets in 1h",
	});
	expect(model.providers[0]?.details).toEqual([
		{ title: "Reset credits", value: "1 available", time: "1h" },
	]);
	expect(model.actions.find((item) => item.key === "r")?.disabled).toBe(true);
	expect(model.actions[3]).toEqual({ label: "Open Main Window", key: "" });
	const hiddenModel = nativeMenuModel(
		makePayload([snapshot], [], false),
		makeSettings({ locale: "zh-CN", trayShowUsed: false }),
		false,
		now,
	);
	expect(hiddenModel.actions[3]).toEqual({ label: "打开主窗口", key: "" });
});

test("the native status item gets per-tab readouts and follows selection without recreating the tray", () => {
	const payload = makePayload([
		makeSnapshot(),
		makeSnapshot({
			providerId: "codex",
			displayName: "Codex",
			windows: [makeWindow({ remainingPercent: 58, usedPercent: 42 })],
		}),
	]);
	const initialSettings = makeSettings({
		traySelectedProvider: "claude",
		trayShowWindowLabel: false,
		trayIconStyle: "brand_with_text",
		trayMergedSource: "current_selection",
	});
	const titles: string[] = [];
	const choices = new Map<string, string>();
	const controller = createDesktopTrayController({
		platform: "darwin",
		initialPayload: payload,
		initialSettings,
		onAction: () => {},
		createTray: () => {
			throw Error("unexpected fallback tray");
		},
		nativeStatusBar: {
			sync(_payload, _settings, _visible, items, options) {
				titles.push(items[0]?.title ?? "");
				for (const readout of options) choices.set(readout.key, readout.title);
				return true;
			},
			remove() {},
		},
	});
	expect(choices.get("codex")).toBe("58%");
	expect(choices.get("claude")).toBe("68%");
	controller.update({
		settings: { ...initialSettings, traySelectedProvider: "codex" },
	});
	expect(titles).toEqual(["68%", "58%"]);
	controller.remove();
	expect(controller.isAvailable()).toBe(false);
});
