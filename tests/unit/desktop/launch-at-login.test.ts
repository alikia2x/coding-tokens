import { afterEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	LAUNCH_AT_LOGIN_BACKGROUND_ARG,
	LINUX_AUTOSTART_FILENAME,
	MAC_LAUNCH_AGENT_LABEL,
	resolveMacAppBundlePath,
	shouldStartHiddenAtLaunch,
	syncLaunchAtLogin,
	WINDOWS_RUN_KEY,
	WINDOWS_RUN_VALUE_NAME,
} from "../../../desktop/launch-at-login";

const tempDirs: string[] = [];

function createTempDir(): string {
	const dir = mkdtempSync(path.join(os.tmpdir(), "coding-tokens-autostart-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir && existsSync(dir)) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("desktop launch-at-login", () => {
	test("shouldStartHiddenAtLaunch stays visible when tray is unavailable", () => {
		expect(
			shouldStartHiddenAtLaunch({
				argv: ["launcher", LAUNCH_AT_LOGIN_BACKGROUND_ARG],
				wasOpenedAtLogin: true,
				trayAvailable: false,
			}),
		).toBe(false);
	});

	test("shouldStartHiddenAtLaunch detects --background, --hidden, and macOS login-item launch", () => {
		expect(
			shouldStartHiddenAtLaunch({
				argv: ["launcher"],
				wasOpenedAtLogin: false,
				trayAvailable: true,
			}),
		).toBe(false);
		expect(
			shouldStartHiddenAtLaunch({
				argv: ["launcher", LAUNCH_AT_LOGIN_BACKGROUND_ARG],
				wasOpenedAtLogin: false,
				trayAvailable: true,
			}),
		).toBe(true);
		expect(
			shouldStartHiddenAtLaunch({
				argv: ["launcher", "--hidden"],
				wasOpenedAtLogin: false,
				trayAvailable: true,
			}),
		).toBe(true);
		expect(
			shouldStartHiddenAtLaunch({
				argv: ["launcher"],
				wasOpenedAtLogin: true,
				trayAvailable: true,
			}),
		).toBe(true);
	});

	test("resolveMacAppBundlePath extracts .app bundle root from bundle executables", () => {
		expect(
			resolveMacAppBundlePath(
				"/Applications/Coding Tokens.app/Contents/MacOS/bun",
			),
		).toBe("/Applications/Coding Tokens.app");
		expect(resolveMacAppBundlePath("/usr/local/bin/bun")).toBeNull();
	});

	test("macOS prefers native SMAppService and cleans up stale LaunchAgent plist", () => {
		const homeDir = createTempDir();
		const plistPath = path.join(
			homeDir,
			"Library",
			"LaunchAgents",
			`${MAC_LAUNCH_AGENT_LABEL}.plist`,
		);
		mkdirSync(path.dirname(plistPath), { recursive: true });
		writeFileSync(plistPath, "<plist/>", "utf8");

		const calls: boolean[] = [];
		const result = syncLaunchAtLogin(true, {
			platform: "darwin",
			homeDir,
			nativeMac: {
				getLaunchAtLoginStatus: () => "disabled",
				setLaunchAtLogin: (enabled) => {
					calls.push(enabled);
					return true;
				},
			},
		});

		expect(result).toEqual({ ok: true, method: "macos-smappservice" });
		expect(calls).toEqual([true]);
		expect(existsSync(plistPath)).toBe(false);
	});

	test("macOS falls back to LaunchAgent plist when SMAppService is unavailable", () => {
		const homeDir = createTempDir();
		const plistPath = path.join(
			homeDir,
			"Library",
			"LaunchAgents",
			`${MAC_LAUNCH_AGENT_LABEL}.plist`,
		);

		const enableResult = syncLaunchAtLogin(true, {
			platform: "darwin",
			homeDir,
			execPath: "/Applications/Coding Tokens.app/Contents/MacOS/launcher",
			nativeMac: null,
		});

		expect(enableResult).toEqual({ ok: true, method: "macos-launch-agent" });
		expect(existsSync(plistPath)).toBe(true);
		const plist = readFileSync(plistPath, "utf8");
		expect(plist).toContain(`<string>${MAC_LAUNCH_AGENT_LABEL}</string>`);
		expect(plist).toContain("<string>/Applications/Coding Tokens.app</string>");
		expect(plist).toContain(
			`<string>${LAUNCH_AT_LOGIN_BACKGROUND_ARG}</string>`,
		);

		const disableResult = syncLaunchAtLogin(false, {
			platform: "darwin",
			homeDir,
			nativeMac: null,
		});
		expect(disableResult).toEqual({ ok: true, method: "macos-launch-agent" });
		expect(existsSync(plistPath)).toBe(false);
	});

	test("Windows writes and removes HKCU Run registry value", () => {
		const commands: Array<{ command: string; args: string[] }> = [];
		const runCommand = (command: string, args: string[]) => {
			commands.push({ command, args });
		};

		const enableResult = syncLaunchAtLogin(true, {
			platform: "win32",
			execPath: "C:\\Program Files\\Coding Tokens\\Coding Tokens.exe",
			runCommand,
		});
		expect(enableResult).toEqual({ ok: true, method: "windows-registry" });
		expect(commands[0]).toEqual({
			command: "reg.exe",
			args: [
				"add",
				WINDOWS_RUN_KEY,
				"/v",
				WINDOWS_RUN_VALUE_NAME,
				"/t",
				"REG_SZ",
				"/d",
				`"C:\\Program Files\\Coding Tokens\\Coding Tokens.exe" ${LAUNCH_AT_LOGIN_BACKGROUND_ARG}`,
				"/f",
			],
		});

		const disableResult = syncLaunchAtLogin(false, {
			platform: "win32",
			runCommand,
		});
		expect(disableResult).toEqual({ ok: true, method: "windows-registry" });
		expect(commands[1]).toEqual({
			command: "reg.exe",
			args: ["delete", WINDOWS_RUN_KEY, "/v", WINDOWS_RUN_VALUE_NAME, "/f"],
		});
	});

	test("Linux creates and removes XDG autostart .desktop entry", () => {
		const configHome = createTempDir();
		const desktopPath = path.join(
			configHome,
			"autostart",
			LINUX_AUTOSTART_FILENAME,
		);

		const enableResult = syncLaunchAtLogin(true, {
			platform: "linux",
			xdgConfigHome: configHome,
			execPath: "/opt/coding-tokens/coding-tokens",
		});
		expect(enableResult).toEqual({ ok: true, method: "linux-xdg-autostart" });
		expect(existsSync(desktopPath)).toBe(true);
		const content = readFileSync(desktopPath, "utf8");
		expect(content).toContain("Type=Application");
		expect(content).toContain(
			`Exec="/opt/coding-tokens/coding-tokens" ${LAUNCH_AT_LOGIN_BACKGROUND_ARG}`,
		);

		const disableResult = syncLaunchAtLogin(false, {
			platform: "linux",
			xdgConfigHome: configHome,
		});
		expect(disableResult).toEqual({ ok: true, method: "linux-xdg-autostart" });
		expect(existsSync(desktopPath)).toBe(false);
	});
});
