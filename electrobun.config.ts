import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ElectrobunConfig } from "electrobun";

const pkg = JSON.parse(
	readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version: string };

function flag(name: string, fallback = false): boolean {
	const value = process.env[name]?.trim().toLowerCase();
	if (!value) return fallback;
	return value === "1" || value === "true" || value === "yes";
}

const DEFAULT_RELEASES_BASE_URL =
	"https://github.com/alikia2x/coding-tokens/releases/latest/download";

// Signing is opt-in so local prototype builds stay unsigned.
const codesign = flag("CODESIGN");
const releaseBaseUrl =
	process.env.RELEASES_BASE_URL?.trim() || DEFAULT_RELEASES_BASE_URL;

const nativeFiles: Record<string, string> = {};
if (process.platform === "darwin") {
	const root = path.dirname(fileURLToPath(import.meta.url));
	mkdirSync(path.join(root, ".cache"), { recursive: true });
	const output = ".cache/quota-menu.dylib";
	const arch = process.arch === "arm64" ? "arm64" : "x86_64";
	execFileSync("xcrun", [
		"swiftc",
		"-module-cache-path",
		path.join(root, ".cache/swift"),
		"-target",
		`${arch}-apple-macos12`,
		"-emit-library",
		path.join(root, "desktop/QuotaMenu.swift"),
		"-o",
		path.join(root, output),
	]);
	nativeFiles[output] = "quota-menu.dylib";
}

const config = {
	app: {
		name: "Coding Tokens",
		identifier: "dev.codingtokens.app",
		version: pkg.version,
		description: "Local token usage reports for coding harnesses",
	},
	build: {
		mainProcess: "bun",
		bun: {
			entrypoint: "desktop/index.ts",
			alias: {
				"@shared": path.resolve("shared"),
			},
		},
		copy: {
			...nativeFiles,
			dist: "views/mainview",
			"assets/tray-iconTemplate.png": "views/mainview/tray-iconTemplate.png",
			"assets/tray-iconTemplate@2x.png":
				"views/mainview/tray-iconTemplate@2x.png",
			"assets/tray-icon.png": "views/mainview/tray-icon.png",
			"assets/tray-providers": "views/mainview/tray-providers",
		},
		watchIgnore: ["dist/**"],
		mac: {
			bundleCEF: false,
			icons: "assets/icon.iconset",
			codesign,
			notarize: codesign && flag("NOTARIZE"),
			createDmg: flag("CREATE_DMG", true),
		},
		linux: {
			bundleCEF: false,
			icon: "assets/icon.png",
		},
		win: {
			bundleCEF: false,
			icon: "assets/icon.ico",
		},
	},
	runtime: {
		exitOnLastWindowClosed: false,
	},
	scripts: {
		postBuild: "./scripts/patch-macos-plist.ts",
		postWrap: "./scripts/patch-macos-plist.ts",
	},
	...(releaseBaseUrl
		? {
				release: {
					baseUrl: releaseBaseUrl,
				},
			}
		: {}),
} satisfies ElectrobunConfig;

export default config;
