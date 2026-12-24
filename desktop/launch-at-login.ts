import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const LAUNCH_AT_LOGIN_BACKGROUND_ARG = "--background";
export const MAC_LAUNCH_AGENT_LABEL = "dev.codingtokens.app";
export const WINDOWS_RUN_KEY =
	"HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export const WINDOWS_RUN_VALUE_NAME = "Coding Tokens";
export const LINUX_AUTOSTART_FILENAME = "coding-tokens.desktop";

export type MacLoginItemStatus =
	| "enabled"
	| "disabled"
	| "requires_approval"
	| "unavailable";

export interface MacLoginItemAdapter {
	setLaunchAtLogin(enabled: boolean): boolean;
	getLaunchAtLoginStatus(): MacLoginItemStatus;
}

export interface LaunchAtLoginSyncOptions {
	platform?: NodeJS.Platform;
	execPath?: string;
	homeDir?: string;
	xdgConfigHome?: string;
	nativeMac?: MacLoginItemAdapter | null;
	runCommand?: (command: string, args: string[]) => void;
}

export interface LaunchAtLoginSyncResult {
	ok: boolean;
	method:
		| "macos-smappservice"
		| "macos-launch-agent"
		| "windows-registry"
		| "linux-xdg-autostart"
		| "unsupported";
	error?: string;
}

export function shouldStartHiddenAtLaunch({
	argv,
	wasOpenedAtLogin,
	trayAvailable,
}: {
	argv: readonly string[];
	wasOpenedAtLogin?: boolean;
	trayAvailable: boolean;
}): boolean {
	if (!trayAvailable) return false;
	if (wasOpenedAtLogin) return true;
	return (
		argv.includes(LAUNCH_AT_LOGIN_BACKGROUND_ARG) || argv.includes("--hidden")
	);
}

export function resolveMacAppBundlePath(execPath: string): string | null {
	const normalized = execPath.replace(/\\/g, "/");
	const marker = ".app/Contents/MacOS/";
	const index = normalized.indexOf(marker);
	if (index === -1) return null;
	return normalized.slice(0, index + 4);
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

export function buildMacLaunchAgentPlist({
	label = MAC_LAUNCH_AGENT_LABEL,
	programArguments,
}: {
	label?: string;
	programArguments: readonly string[];
}): string {
	const argsXml = programArguments
		.map((arg) => `\t\t<string>${escapeXml(arg)}</string>`)
		.join("\n");
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${escapeXml(label)}</string>
\t<key>ProgramArguments</key>
\t<array>
${argsXml}
\t</array>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>ProcessType</key>
\t<string>Interactive</string>
</dict>
</plist>
`;
}

export function buildWindowsRunCommand(execPath: string): string {
	const escaped = execPath.replace(/"/g, '\\"');
	return `"${escaped}" ${LAUNCH_AT_LOGIN_BACKGROUND_ARG}`;
}

export function buildLinuxAutostartDesktopEntry({
	execPath,
	name = "Coding Tokens",
	comment = "Local token usage reports for coding harnesses",
}: {
	execPath: string;
	name?: string;
	comment?: string;
}): string {
	const escapedExec = execPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
	return `[Desktop Entry]
Type=Application
Version=1.0
Name=${name}
Comment=${comment}
Exec="${escapedExec}" ${LAUNCH_AT_LOGIN_BACKGROUND_ARG}
Terminal=false
X-GNOME-Autostart-enabled=true
`;
}

function removeFileIfExists(filePath: string): void {
	if (existsSync(filePath)) {
		unlinkSync(filePath);
	}
}

function defaultRunCommand(command: string, args: string[]): void {
	execFileSync(command, args, { stdio: "ignore" });
}

export function syncLaunchAtLogin(
	enabled: boolean,
	options: LaunchAtLoginSyncOptions = {},
): LaunchAtLoginSyncResult {
	const platform = options.platform ?? process.platform;
	const execPath = options.execPath ?? process.execPath;
	const homeDir = options.homeDir ?? os.homedir();
	const runCommand = options.runCommand ?? defaultRunCommand;

	if (platform === "darwin") {
		const plistPath = path.join(
			homeDir,
			"Library",
			"LaunchAgents",
			`${MAC_LAUNCH_AGENT_LABEL}.plist`,
		);
		const nativeMac = options.nativeMac ?? null;

		if (nativeMac) {
			const status = nativeMac.getLaunchAtLoginStatus();
			if (status !== "unavailable") {
				const ok = nativeMac.setLaunchAtLogin(enabled);
				if (ok) {
					try {
						removeFileIfExists(plistPath);
					} catch {}
					return { ok: true, method: "macos-smappservice" };
				}
			}
		}

		try {
			if (enabled) {
				mkdirSync(path.dirname(plistPath), { recursive: true });
				const appBundlePath = resolveMacAppBundlePath(execPath);
				const programArguments = appBundlePath
					? [
							"/usr/bin/open",
							"-g",
							"-a",
							appBundlePath,
							"--args",
							LAUNCH_AT_LOGIN_BACKGROUND_ARG,
						]
					: [execPath, LAUNCH_AT_LOGIN_BACKGROUND_ARG];
				writeFileSync(
					plistPath,
					buildMacLaunchAgentPlist({ programArguments }),
					"utf8",
				);
			} else {
				removeFileIfExists(plistPath);
			}
			return { ok: true, method: "macos-launch-agent" };
		} catch (error) {
			return {
				ok: false,
				method: "macos-launch-agent",
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}

	if (platform === "win32") {
		try {
			if (enabled) {
				runCommand("reg.exe", [
					"add",
					WINDOWS_RUN_KEY,
					"/v",
					WINDOWS_RUN_VALUE_NAME,
					"/t",
					"REG_SZ",
					"/d",
					buildWindowsRunCommand(execPath),
					"/f",
				]);
			} else {
				try {
					runCommand("reg.exe", [
						"delete",
						WINDOWS_RUN_KEY,
						"/v",
						WINDOWS_RUN_VALUE_NAME,
						"/f",
					]);
				} catch {
					// Deleting a non-existent registry value exits non-zero.
				}
			}
			return { ok: true, method: "windows-registry" };
		} catch (error) {
			return {
				ok: false,
				method: "windows-registry",
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}

	if (platform === "linux") {
		const configHome =
			options.xdgConfigHome?.trim() ||
			process.env.XDG_CONFIG_HOME?.trim() ||
			path.join(homeDir, ".config");
		const desktopPath = path.join(
			configHome,
			"autostart",
			LINUX_AUTOSTART_FILENAME,
		);
		try {
			if (enabled) {
				mkdirSync(path.dirname(desktopPath), { recursive: true });
				writeFileSync(
					desktopPath,
					buildLinuxAutostartDesktopEntry({ execPath }),
					"utf8",
				);
			} else {
				removeFileIfExists(desktopPath);
			}
			return { ok: true, method: "linux-xdg-autostart" };
		} catch (error) {
			return {
				ok: false,
				method: "linux-xdg-autostart",
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}

	return { ok: false, method: "unsupported" };
}
