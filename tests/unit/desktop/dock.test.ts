import { describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { shouldShowMacDockIcon } from "../../../desktop/dock";
import patchMacOsPlist, {
	ensureLsUiElementInPlist,
	patchPlistFile,
	resolvePlistPathsFromEnv,
} from "../../../scripts/patch-macos-plist";

const SAMPLE_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key>
    <string>launcher</string>
    <key>CFBundleIdentifier</key>
    <string>dev.codingtokens.app</string>
</dict>
</plist>
`;

describe("shouldShowMacDockIcon", () => {
	test("always shows Dock icon when tray is unavailable", () => {
		expect(
			shouldShowMacDockIcon({
				alwaysHideDockIcon: true,
				mainWindowVisible: false,
				trayAvailable: false,
			}),
		).toBe(true);
		expect(
			shouldShowMacDockIcon({
				alwaysHideDockIcon: undefined,
				mainWindowVisible: true,
				trayAvailable: false,
			}),
		).toBe(true);
	});

	test("follows main window visibility by default when tray is available", () => {
		expect(
			shouldShowMacDockIcon({
				alwaysHideDockIcon: undefined,
				mainWindowVisible: true,
				trayAvailable: true,
			}),
		).toBe(true);
		expect(
			shouldShowMacDockIcon({
				alwaysHideDockIcon: undefined,
				mainWindowVisible: false,
				trayAvailable: true,
			}),
		).toBe(false);
		expect(
			shouldShowMacDockIcon({
				alwaysHideDockIcon: false,
				mainWindowVisible: true,
				trayAvailable: true,
			}),
		).toBe(true);
		expect(
			shouldShowMacDockIcon({
				alwaysHideDockIcon: false,
				mainWindowVisible: false,
				trayAvailable: true,
			}),
		).toBe(false);
	});

	test("always hides Dock icon when alwaysHideDockIcon is true and tray is available", () => {
		expect(
			shouldShowMacDockIcon({
				alwaysHideDockIcon: true,
				mainWindowVisible: true,
				trayAvailable: true,
			}),
		).toBe(false);
		expect(
			shouldShowMacDockIcon({
				alwaysHideDockIcon: true,
				mainWindowVisible: false,
				trayAvailable: true,
			}),
		).toBe(false);
	});
});

describe("patch-macos-plist", () => {
	test("inserts LSUIElement=true and is idempotent on repeat runs", () => {
		const once = ensureLsUiElementInPlist(SAMPLE_PLIST);
		expect(once).toContain("    <key>LSUIElement</key>\n    <true/>\n</dict>");
		const matches = once.match(/<key>\s*LSUIElement\s*<\/key>/g) ?? [];
		expect(matches).toHaveLength(1);

		const twice = ensureLsUiElementInPlist(once);
		expect(twice).toBe(once);
	});

	test("rewrites false and string values to true", () => {
		const withFalse = SAMPLE_PLIST.replace(
			"</dict>",
			"    <key>LSUIElement</key>\n    <false/>\n</dict>",
		);
		const patchedFalse = ensureLsUiElementInPlist(withFalse);
		expect(patchedFalse).toContain(
			"    <key>LSUIElement</key>\n    <true/>\n</dict>",
		);
		expect(patchedFalse).not.toContain("<false/>");

		const withString = SAMPLE_PLIST.replace(
			"</dict>",
			"    <key>LSUIElement</key>\n    <string>0</string>\n</dict>",
		);
		expect(ensureLsUiElementInPlist(withString)).toContain(
			"    <key>LSUIElement</key>\n    <true/>\n</dict>",
		);
	});

	test("leaves malformed plist without closing dict unchanged", () => {
		expect(ensureLsUiElementInPlist("<plist></plist>")).toBe("<plist></plist>");
	});

	test("patchPlistFile writes once and returns false when already patched or missing", () => {
		const tempRoot = mkdtempSync(path.join(tmpdir(), "ct-plist-"));
		try {
			const plistPath = path.join(tempRoot, "Info.plist");
			expect(patchPlistFile(plistPath)).toBe(false);

			writeFileSync(plistPath, SAMPLE_PLIST, "utf8");
			expect(patchPlistFile(plistPath)).toBe(true);
			expect(readFileSync(plistPath, "utf8")).toContain(
				"<key>LSUIElement</key>\n    <true/>",
			);
			expect(patchPlistFile(plistPath)).toBe(false);
		} finally {
			rmSync(tempRoot, { recursive: true, force: true });
		}
	});

	test("resolvePlistPathsFromEnv handles non-darwin no-op, wrapper path, and build dir scan", () => {
		const tempRoot = mkdtempSync(path.join(tmpdir(), "ct-wrap-"));
		try {
			const appDir = path.join(tempRoot, "Coding Tokens.app");
			const contentsDir = path.join(appDir, "Contents");
			mkdirSync(contentsDir, { recursive: true });
			const plistPath = path.join(contentsDir, "Info.plist");
			writeFileSync(plistPath, SAMPLE_PLIST, "utf8");

			expect(
				resolvePlistPathsFromEnv(
					{ ELECTROBUN_OS: "win", ELECTROBUN_WRAPPER_BUNDLE_PATH: appDir },
					"darwin",
				),
			).toEqual([]);
			expect(
				resolvePlistPathsFromEnv(
					{ ELECTROBUN_OS: "linux", ELECTROBUN_BUILD_DIR: tempRoot },
					"darwin",
				),
			).toEqual([]);
			expect(
				resolvePlistPathsFromEnv({ ELECTROBUN_BUILD_DIR: tempRoot }, "linux"),
			).toEqual([]);
			expect(
				resolvePlistPathsFromEnv(
					{ ELECTROBUN_OS: "macos", ELECTROBUN_WRAPPER_BUNDLE_PATH: appDir },
					"linux",
				),
			).toEqual([plistPath]);
			expect(
				resolvePlistPathsFromEnv(
					{ ELECTROBUN_OS: "macos", ELECTROBUN_BUILD_DIR: tempRoot },
					"darwin",
				),
			).toEqual([plistPath]);
			expect(
				resolvePlistPathsFromEnv(
					{
						ELECTROBUN_OS: "macos",
						ELECTROBUN_WRAPPER_BUNDLE_PATH: path.join(tempRoot, "Missing.app"),
					},
					"darwin",
				),
			).toEqual([]);
		} finally {
			rmSync(tempRoot, { recursive: true, force: true });
		}
	});

	test("default export hook patches Info.plist when invoked without import.meta.main", () => {
		const tempRoot = mkdtempSync(path.join(tmpdir(), "ct-hook-"));
		const prevOs = process.env.ELECTROBUN_OS;
		const prevWrapper = process.env.ELECTROBUN_WRAPPER_BUNDLE_PATH;
		const prevBuildDir = process.env.ELECTROBUN_BUILD_DIR;
		try {
			const appDir = path.join(tempRoot, "Coding Tokens.app");
			const contentsDir = path.join(appDir, "Contents");
			mkdirSync(contentsDir, { recursive: true });
			const plistPath = path.join(contentsDir, "Info.plist");
			writeFileSync(plistPath, SAMPLE_PLIST, "utf8");

			process.env.ELECTROBUN_OS = "macos";
			process.env.ELECTROBUN_WRAPPER_BUNDLE_PATH = appDir;
			delete process.env.ELECTROBUN_BUILD_DIR;

			patchMacOsPlist();
			expect(readFileSync(plistPath, "utf8")).toContain(
				"<key>LSUIElement</key>\n    <true/>",
			);
		} finally {
			if (prevOs === undefined) delete process.env.ELECTROBUN_OS;
			else process.env.ELECTROBUN_OS = prevOs;
			if (prevWrapper === undefined)
				delete process.env.ELECTROBUN_WRAPPER_BUNDLE_PATH;
			else process.env.ELECTROBUN_WRAPPER_BUNDLE_PATH = prevWrapper;
			if (prevBuildDir === undefined) delete process.env.ELECTROBUN_BUILD_DIR;
			else process.env.ELECTROBUN_BUILD_DIR = prevBuildDir;
			rmSync(tempRoot, { recursive: true, force: true });
		}
	});
});
