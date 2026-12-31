import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type AppLocale,
	type AppSettings,
	DEFAULT_SETTINGS,
	type QuotaProviderId,
	type QuotaProviderSnapshot,
	type QuotaStatusPayload,
	type QuotaWindow,
} from "@shared/types";
import type { MenuItemConfig } from "electrobun/main";
import { nativeMenuModel } from "../../../desktop/native-menu";
import {
	buildProviderTrayMenu,
	buildTrayMenu,
	buildTrayTitle,
	buildTrayTitleForProvider,
	selectTrayMeterTarget,
} from "../../../desktop/tray";

const FORBIDDEN_COPY_RE = /[·;；|•]/u;
const FORBIDDEN_JARGON_RE = /\bsnapshot\b|快照|检查|探测/iu;

function makeWindow(overrides: Partial<QuotaWindow> = {}): QuotaWindow {
	return {
		id: "five_hour",
		label: "5-hour session",
		usedPercent: 32,
		remainingPercent: 68,
		windowMinutes: 300,
		resetsAt: 1_750_003_600_000,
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
		accountKey: "default",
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
		fetchedAt: 1_750_000_000_000,
		lastValidAt: 1_750_000_000_000,
		stale: false,
		...overrides,
	};
}

function makePayload(
	providers: QuotaProviderSnapshot[],
	configs: QuotaStatusPayload["configs"] = [],
): QuotaStatusPayload {
	return {
		providers,
		configs,
		refreshing: false,
		lastRefreshedAt: 1_750_000_000_000,
		nextRefreshAt: 1_750_000_300_000,
	};
}

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
	return { ...DEFAULT_SETTINGS, ...overrides };
}

function collectAllLabels(items: MenuItemConfig[]): string[] {
	const out: string[] = [];
	for (const item of items) {
		if (item.type !== "normal") continue;
		out.push(item.label);
		if (item.submenu) {
			out.push(...collectAllLabels(item.submenu));
		}
	}
	return out;
}

describe("Tray extreme input & copy integrity probes", () => {
	const nowMs = 1_750_000_000_000;

	test("handles negative, NaN, over-100%, and null percentages without producing NaN or out-of-range labels", () => {
		const payload = makePayload([
			makeSnapshot({
				providerId: "claude",
				windows: [
					makeWindow({
						id: "neg",
						label: "Negative",
						usedPercent: -25,
						remainingPercent: null,
					}),
				],
			}),
			makeSnapshot({
				providerId: "codex",
				windows: [
					makeWindow({
						id: "over",
						label: "Over",
						usedPercent: 145,
						remainingPercent: null,
					}),
				],
			}),
			makeSnapshot({
				providerId: "gemini",
				windows: [
					makeWindow({
						id: "nan_win",
						label: "Unknown",
						usedPercent: Number.NaN,
						remainingPercent: null,
						usedAmount: Number.NaN,
						limitAmount: Number.NaN,
					}),
				],
			}),
		]);

		expect(buildTrayTitle(payload, makeSettings())).toBe("0%");
		expect(
			buildTrayTitle(payload, makeSettings({ trayIconStyle: "meter" })),
		).toBe("");
		const compactTitle = buildTrayTitle(
			payload,
			makeSettings({
				trayIconStyle: "meter_with_text",
				trayMergedSource: "lowest_remaining",
			}),
		);
		expect(compactTitle).toBe("0%");
		expect(compactTitle).not.toContain("NaN");
		expect(
			selectTrayMeterTarget(
				payload,
				makeSettings({
					trayMergedSource: "primary_provider",
					trayPrimaryProvider: "claude",
				}),
			)?.primaryRemaining,
		).toBe(100);

		for (const locale of ["en", "zh-CN"] as AppLocale[]) {
			for (const showUsed of [false, true]) {
				for (const resetTimeStyle of ["countdown", "clock"] as const) {
					const menu = buildTrayMenu(payload, true, nowMs, locale, {
						showUsed,
						resetTimeStyle,
					});
					const labels = collectAllLabels(menu);
					for (const label of labels) {
						expect(label).not.toContain("NaN");
						expect(label).not.toContain("Infinity");
						expect(FORBIDDEN_COPY_RE.test(label)).toBe(false);
						expect(FORBIDDEN_JARGON_RE.test(label)).toBe(false);
					}
				}
			}
		}
	});

	test("never dumps raw long errorMessage or forbidden jargon into native tray menus", () => {
		const longError =
			"HTTP 500 Internal Server Error: unexpected token in JSON snapshot response at position 4291 while probing upstream endpoint";
		const payload = makePayload([
			makeSnapshot({
				providerId: "claude",
				fetchStatus: "error",
				stale: true,
				errorMessage: longError,
				windows: [
					makeWindow({
						resetsAt: nowMs + 75 * 60_000,
						resetDescription: "Resets in 99h 99m",
					}),
				],
			}),
			makeSnapshot({
				providerId: "codex",
				fetchStatus: "ok",
				stale: true,
				errorMessage: null,
				windows: [makeWindow()],
			}),
			makeSnapshot({
				providerId: "cursor",
				credentialStatus: "parse_error",
				fetchStatus: "error",
				errorMessage: longError,
				windows: [],
			}),
		]);

		for (const locale of ["en", "zh-CN"] as AppLocale[]) {
			const menu = buildTrayMenu(payload, true, nowMs, locale);
			const labels = collectAllLabels(menu);
			for (const label of labels) {
				expect(label).not.toContain("HTTP 500");
				expect(label).not.toContain("99h 99m");
				expect(FORBIDDEN_COPY_RE.test(label)).toBe(false);
				expect(FORBIDDEN_JARGON_RE.test(label)).toBe(false);
			}
		}
	});

	test("handles long provider names, multi-account snapshots, missing snapshots, and disabled providers cleanly", () => {
		const longName = `${"VeryLongProviderName".repeat(5)} · ; ； | •`;
		const payload = makePayload(
			[
				makeSnapshot({
					providerId: "custom-long" as QuotaProviderId,
					displayName: longName,
					planName: "Enterprise · Tier; One",
					accountLabel: "user@domain.com | org;1",
					errorMessage: "Warning · detail; here；extra",
					windows: [
						makeWindow({
							label: "Window · 5h; limit",
							unit: "USD · credits",
							resetsAt: null,
							resetDescription: "Resets · soon; maybe",
						}),
					],
				}),
				makeSnapshot({
					providerId: "claude",
					accountKey: "acct-a",
					accountLabel: "a@example.com",
					windows: [makeWindow({ usedPercent: 80, remainingPercent: 20 })],
				}),
				makeSnapshot({
					providerId: "claude",
					accountKey: "acct-b",
					accountLabel: "b@example.com",
					windows: [makeWindow({ usedPercent: 10, remainingPercent: 90 })],
				}),
				makeSnapshot({
					providerId: "cursor",
					credentialStatus: "missing",
					fetchStatus: "not_configured",
					windows: [],
				}),
				makeSnapshot({
					providerId: "codex",
					windows: [makeWindow({ usedPercent: 95, remainingPercent: 5 })],
				}),
			],
			[
				{ providerId: "codex", enabled: false, hasManualKey: false },
				{ providerId: "claude", enabled: true, hasManualKey: false },
			],
		);

		expect(buildTrayTitle(payload, makeSettings())).toBe("20%");
		expect(
			buildTrayTitle(payload, makeSettings({ trayIconStyle: "meter" })),
		).toBe("");
		const target = selectTrayMeterTarget(payload, makeSettings());
		expect(target?.providerId).toBe("claude");
		expect(target?.primaryRemaining).toBe(20);

		const title = buildTrayTitle(
			payload,
			makeSettings({
				trayIconStyle: "meter_with_text",
				trayMergedSource: "lowest_remaining",
			}),
		);
		expect(title).toBe("20%");
		expect(title).not.toContain("Codex");
		expect(title).not.toContain("VeryLongProviderName");
		expect(FORBIDDEN_COPY_RE.test(title)).toBe(false);

		for (const textMode of ["percent", "reset_time", "both", "pace"] as const) {
			for (const resetTimeStyle of ["countdown", "clock"] as const) {
				const perProviderTitle = buildTrayTitleForProvider(
					payload.providers[0] ?? null,
					makeSettings({
						trayIconStyle: "meter_with_text",
						trayTextMode: textMode,
						trayResetTimeStyle: resetTimeStyle,
					}),
					nowMs,
				);
				expect(FORBIDDEN_COPY_RE.test(perProviderTitle)).toBe(false);
				expect(FORBIDDEN_JARGON_RE.test(perProviderTitle)).toBe(false);
			}
		}

		const menu = buildTrayMenu(payload, false, nowMs, "en");
		const labels = collectAllLabels(menu);
		expect(labels.some((l) => l.includes("Codex"))).toBe(false);
		expect(labels.some((l) => l.includes("Cursor"))).toBe(false);
		expect(labels.some((l) => l.includes("Warning"))).toBe(false);
		for (const label of labels) {
			expect(FORBIDDEN_COPY_RE.test(label)).toBe(false);
			expect(FORBIDDEN_JARGON_RE.test(label)).toBe(false);
		}

		const providerMenu = buildProviderTrayMenu(
			payload.providers[0] ?? makeSnapshot(),
			false,
			nowMs,
			"en",
		);
		for (const label of collectAllLabels(providerMenu)) {
			expect(FORBIDDEN_COPY_RE.test(label)).toBe(false);
			expect(FORBIDDEN_JARGON_RE.test(label)).toBe(false);
		}
	});

	test("returns empty string instead of -- when no measurable quotas exist", () => {
		expect(buildTrayTitle(null, makeSettings())).toBe("");
		expect(buildTrayTitle(makePayload([]), makeSettings())).toBe("");
	});

	test("source scan: src/quotas/, src/cli/commands/quotas.ts, and desktop/tray.ts contain zero middle dots or fullwidth semicolons", () => {
		const root = process.cwd();
		const collectTs = (dir: string): string[] => {
			const out: string[] = [];
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const full = join(dir, entry.name);
				if (entry.isDirectory()) {
					out.push(...collectTs(full));
				} else if (entry.name.endsWith(".ts")) {
					out.push(full);
				}
			}
			return out;
		};

		const targets = [
			...collectTs(join(root, "src/quotas")),
			join(root, "src/cli/commands/quotas.ts"),
			join(root, "desktop/tray.ts"),
			join(root, "desktop/tray-icon.ts"),
			join(root, "desktop/native-menu.ts"),
			join(root, "desktop/tray-popover.ts"),
		];

		const violations: string[] = [];
		for (const filePath of targets) {
			const lines = readFileSync(filePath, "utf8").split("\n");
			lines.forEach((line, idx) => {
				// Ignore regex character class definitions used to strip forbidden characters
				if (line.includes("FORBIDDEN_TRAY_CHARS_RE")) return;
				if (/[·；]/.test(line)) {
					violations.push(`${filePath}:${idx + 1}: ${line.trim()}`);
				}
			});
		}

		expect(violations).toEqual([]);
	});

	test("nativeMenuModel formats recent refreshed timestamps as relative time", () => {
		const now = 1_750_000_000_000;
		const justNowModel = nativeMenuModel(
			makePayload([makeSnapshot({ fetchedAt: now - 15_000 })]),
			makeSettings({ locale: "en" }),
			true,
			now,
		);
		expect(justNowModel.providers[0]?.status).toBe("Updated just now");

		const threeMinEn = nativeMenuModel(
			makePayload([makeSnapshot({ fetchedAt: now - 3 * 60_000 })]),
			makeSettings({ locale: "en" }),
			true,
			now,
		);
		expect(threeMinEn.providers[0]?.status).toBe("Updated 3 minutes ago");

		const threeMinZh = nativeMenuModel(
			makePayload([makeSnapshot({ fetchedAt: now - 3 * 60_000 })]),
			makeSettings({ locale: "zh-CN" }),
			true,
			now,
		);
		expect(threeMinZh.providers[0]?.status).toBe("更新于 3分钟前");

		const twoHoursEn = nativeMenuModel(
			makePayload([makeSnapshot({ fetchedAt: now - 2 * 3_600_000 })]),
			makeSettings({ locale: "en" }),
			true,
			now,
		);
		expect(twoHoursEn.providers[0]?.status).toBe("Updated 2 hours ago");

		const olderModel = nativeMenuModel(
			makePayload([makeSnapshot({ fetchedAt: now - 30 * 3_600_000 })]),
			makeSettings({ locale: "en" }),
			true,
			now,
		);
		expect(olderModel.providers[0]?.status).toMatch(/^Updated \d{1,2}:\d{2}/);
	});

	test("nativeMenuModel exposes refreshingLabel and keeps Refresh at action index 1", () => {
		const enModel = nativeMenuModel(
			makePayload([makeSnapshot()]),
			makeSettings({ locale: "en" }),
			true,
		);
		expect(enModel.refreshingLabel).toBe("Refreshing…");
		expect(enModel.actions[1]?.key).toBe("r");
		expect(enModel.actions[1]?.disabled).toBe(false);

		const zhModel = nativeMenuModel(
			{ ...makePayload([makeSnapshot()]), refreshing: true },
			makeSettings({ locale: "zh-CN" }),
			true,
		);
		expect(zhModel.refreshingLabel).toBe("正在刷新…");
		expect(zhModel.actions[1]?.label).toBe("正在刷新…");
		expect(zhModel.actions[1]?.disabled).toBe(true);
	});
});
