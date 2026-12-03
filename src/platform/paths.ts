import type { OsEnvProvider } from "./env";
import { defaultOsEnvProvider } from "./env";
import { expandPath, normalizePath, safeBasename } from "./normalizer";

export interface PlatformPathService {
	getHomeDir(): string;
	getConfigDir(appName?: string): string;
	getDataDir(appName?: string): string;
	getCacheDir(appName?: string): string;
	expandPath(rawPath: string): string;
	normalize(filePath: string): string;
	safeBasename(filePath: string): string;
	resolveHarnessPaths(harnessId: string): string[];
	resolveQuotaPaths?(providerId: string): string[];
	getJetBrainsConfigDirs?(): string[];
	getEnv?(name: string): string | undefined;
}

export function readPathEnv(
	paths: PlatformPathService,
	name: string,
): string | undefined {
	if (typeof paths.getEnv === "function") return paths.getEnv(name);
	const internal = (
		paths as unknown as { env?: { get: (k: string) => string | undefined } }
	).env;
	if (internal) return internal.get(name);
	return process.env[name];
}

export class DefaultPlatformPathService implements PlatformPathService {
	constructor(private readonly env: OsEnvProvider = defaultOsEnvProvider) {}

	getEnv(name: string): string | undefined {
		return this.env.get(name);
	}

	getHomeDir(): string {
		return normalizePath(this.env.homedir());
	}

	private getLinuxConfigDir(): string {
		const xdg = this.env.get("XDG_CONFIG_HOME");
		if (xdg) return normalizePath(xdg);
		return `${this.getHomeDir()}/.config`;
	}

	private getXdgDataDir(): string {
		const xdg = this.env.get("XDG_DATA_HOME");
		if (xdg) return normalizePath(xdg);
		return `${this.getHomeDir()}/.local/share`;
	}

	private getXdgCacheDir(): string {
		const xdg = this.env.get("XDG_CACHE_HOME");
		if (xdg) return normalizePath(xdg);
		return `${this.getHomeDir()}/.cache`;
	}

	private getWinAppDataDir(): string {
		const appData = this.env.get("APPDATA");
		if (appData) return normalizePath(appData);
		return `${this.getHomeDir()}/AppData/Roaming`;
	}

	private getWinLocalAppDataDir(): string {
		const localAppData = this.env.get("LOCALAPPDATA");
		if (localAppData) return normalizePath(localAppData);
		return `${this.getHomeDir()}/AppData/Local`;
	}

	private getVsCodeGlobalStorageDir(extensionId: string): string {
		const platform = this.env.platform();
		const home = this.getHomeDir();
		if (platform === "darwin") {
			return `${home}/Library/Application Support/Code/User/globalStorage/${extensionId}`;
		}
		if (platform === "win32") {
			return normalizePath(
				`${this.getWinAppDataDir()}/Code/User/globalStorage/${extensionId}`,
			);
		}
		return `${this.getLinuxConfigDir()}/Code/User/globalStorage/${extensionId}`;
	}

	getJetBrainsConfigDirs(): string[] {
		const envDir = this.env.get("JETBRAINS_CONFIG_DIR");
		if (envDir) return [this.expandPath(envDir)];
		const platform = this.env.platform();
		const home = this.getHomeDir();
		if (platform === "darwin") {
			return [`${home}/Library/Application Support/JetBrains`];
		}
		if (platform === "win32") {
			return [normalizePath(`${this.getWinAppDataDir()}/JetBrains`)];
		}
		return [`${this.getLinuxConfigDir()}/JetBrains`];
	}

	getConfigDir(appName = "coding-tokens"): string {
		const platform = this.env.platform();
		const home = this.getHomeDir();

		if (platform === "darwin") {
			return `${home}/Library/Application Support/${appName}`;
		}
		if (platform === "win32") {
			const appData = this.env.get("APPDATA");
			if (appData) return normalizePath(`${appData}/${appName}`);
			return `${home}/AppData/Roaming/${appName}`;
		}
		// Linux XDG
		const xdgConfig = this.env.get("XDG_CONFIG_HOME");
		if (xdgConfig) return normalizePath(`${xdgConfig}/${appName}`);
		return `${home}/.config/${appName}`;
	}

	getDataDir(appName = "coding-tokens"): string {
		const platform = this.env.platform();
		const home = this.getHomeDir();

		if (platform === "darwin") {
			return `${home}/Library/Application Support/${appName}`;
		}
		if (platform === "win32") {
			const localAppData = this.env.get("LOCALAPPDATA");
			if (localAppData) return normalizePath(`${localAppData}/${appName}`);
			return `${home}/AppData/Local/${appName}`;
		}
		// Linux XDG
		const xdgData = this.env.get("XDG_DATA_HOME");
		if (xdgData) return normalizePath(`${xdgData}/${appName}`);
		return `${home}/.local/share/${appName}`;
	}

	getCacheDir(appName = "coding-tokens"): string {
		const platform = this.env.platform();
		const home = this.getHomeDir();

		if (platform === "darwin") {
			return `${home}/Library/Caches/${appName}`;
		}
		if (platform === "win32") {
			const localAppData = this.env.get("LOCALAPPDATA");
			if (localAppData) {
				return normalizePath(`${localAppData}/${appName}/cache`);
			}
			return `${home}/AppData/Local/${appName}/cache`;
		}
		// Linux XDG
		const xdgCache = this.env.get("XDG_CACHE_HOME");
		if (xdgCache) return normalizePath(`${xdgCache}/${appName}`);
		return `${home}/.cache/${appName}`;
	}

	expandPath(rawPath: string): string {
		return expandPath(rawPath, this.env);
	}

	normalize(filePath: string): string {
		return normalizePath(filePath);
	}

	safeBasename(filePath: string): string {
		return safeBasename(filePath);
	}

	resolveHarnessPaths(harnessId: string): string[] {
		const platform = this.env.platform();
		const home = this.getHomeDir();
		const id = harnessId.toLowerCase();

		switch (id) {
			case "codex": {
				const envHome = this.env.get("CODEX_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.codex`;
				return [root, `${root}/sessions`, `${root}/archived_sessions`];
			}
			case "dsh": {
				const envHome = this.env.get("DSH_HOME");
				if (envHome) return [this.expandPath(envHome)];
				if (platform === "darwin") {
					return [
						`${home}/.dsh`,
						`${home}/Library/Application Support/dsh-desktop/harness`,
					];
				}
				if (platform === "win32") {
					const appData = this.env.get("APPDATA") ?? `${home}/AppData/Roaming`;
					return [
						`${home}/.dsh`,
						normalizePath(`${appData}/dsh-desktop/harness`),
					];
				}
				const dataHome =
					this.env.get("XDG_DATA_HOME") ?? `${home}/.local/share`;
				return [
					`${home}/.dsh`,
					normalizePath(`${dataHome}/dsh-desktop/harness`),
				];
			}
			case "opencode": {
				const envDb = this.env.get("OPENCODE_DB");
				if (envDb) return [this.expandPath(envDb)];
				const envData = this.env.get("OPENCODE_DATA_DIR");
				if (envData) return [this.expandPath(envData)];
				if (platform === "win32") {
					const localAppData =
						this.env.get("LOCALAPPDATA") ?? `${home}/AppData/Local`;
					return [
						normalizePath(`${localAppData}/opencode`),
						`${home}/.local/share/opencode`,
					];
				}
				if (platform === "darwin") {
					return [
						`${home}/Library/Application Support/opencode`,
						`${home}/.local/share/opencode`,
					];
				}
				const dataHome =
					this.env.get("XDG_DATA_HOME") ?? `${home}/.local/share`;
				return [normalizePath(`${dataHome}/opencode`)];
			}
			case "commandcode": {
				const envHome = this.env.get("COMMANDCODE_HOME");
				const root = envHome
					? this.expandPath(envHome)
					: `${home}/.commandcode`;
				return [root, `${root}/projects`];
			}
			case "antigravity": {
				const envHome = this.env.get("ANTIGRAVITY_HOME");
				if (envHome) return [this.expandPath(envHome)];
				const roots = [`${home}/.gemini/antigravity`, `${home}/.antigravity`];
				const t3Dir = this.env.get("T3_USER_DATA_DIR")
					? this.expandPath(this.env.get("T3_USER_DATA_DIR") as string)
					: `${home}/.t3/userdata`;
				roots.push(t3Dir);
				return roots;
			}
			case "claude": {
				const envDir = this.env.get("CLAUDE_CONFIG_DIR");
				return [envDir ? this.expandPath(envDir) : `${home}/.claude`];
			}
			case "aider": {
				const envHome = this.env.get("AIDER_HOME");
				const root = envHome
					? this.expandPath(envHome)
					: this.expandPath("~/.aider");
				return [root, this.expandPath("~/.aider.conf.yml")];
			}
			case "cline": {
				const linuxConfig = this.getLinuxConfigDir();
				const vsCodeStorage =
					platform === "darwin"
						? `${home}/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev`
						: platform === "win32"
							? normalizePath(
									`${this.env.get("APPDATA") ?? `${home}/AppData/Roaming`}/Code/User/globalStorage/saoudrizwan.claude-dev`,
								)
							: `${linuxConfig}/Code/User/globalStorage/saoudrizwan.claude-dev`;
				return [`${home}/.cline`, vsCodeStorage];
			}
			case "roo": {
				const linuxConfig = this.getLinuxConfigDir();
				const vsCodeStorage =
					platform === "darwin"
						? `${home}/Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline`
						: platform === "win32"
							? normalizePath(
									`${this.env.get("APPDATA") ?? `${home}/AppData/Roaming`}/Code/User/globalStorage/rooveterinaryinc.roo-cline`,
								)
							: `${linuxConfig}/Code/User/globalStorage/rooveterinaryinc.roo-cline`;
				return [vsCodeStorage];
			}
			case "continue": {
				return [`${home}/.continue`];
			}
			case "cursor": {
				const linuxConfig = this.getLinuxConfigDir();
				const cursorUser =
					platform === "darwin"
						? `${home}/Library/Application Support/Cursor/User`
						: platform === "win32"
							? normalizePath(
									`${this.env.get("APPDATA") ?? `${home}/AppData/Roaming`}/Cursor/User`,
								)
							: `${linuxConfig}/Cursor/User`;
				return [
					`${cursorUser}/globalStorage`,
					`${cursorUser}/workspaceStorage`,
				];
			}
			case "copilot": {
				const linuxConfig = this.getLinuxConfigDir();
				const codeUser =
					platform === "darwin"
						? `${home}/Library/Application Support/Code/User`
						: platform === "win32"
							? normalizePath(
									`${this.env.get("APPDATA") ?? `${home}/AppData/Roaming`}/Code/User`,
								)
							: `${linuxConfig}/Code/User`;
				return [`${codeUser}/workspaceStorage`];
			}
			case "windsurf": {
				const linuxConfig = this.getLinuxConfigDir();
				const windsurfUser =
					platform === "darwin"
						? `${home}/Library/Application Support/Windsurf/User`
						: platform === "win32"
							? normalizePath(
									`${this.env.get("APPDATA") ?? `${home}/AppData/Roaming`}/Windsurf/User`,
								)
							: `${linuxConfig}/Windsurf/User`;
				return [
					`${home}/.codeium`,
					`${home}/.windsurf`,
					`${windsurfUser}/globalStorage`,
					`${windsurfUser}/workspaceStorage`,
				];
			}
			case "goose": {
				return [`${home}/.local/share/goose`, `${home}/.goose`];
			}
			case "openhands": {
				return [`${home}/.openhands`, `${home}/.openhands-state`];
			}
			case "gemini": {
				const envHome = this.env.get("GEMINI_CLI_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.gemini`;
				return [root, `${root}/tmp`];
			}
			case "qwen": {
				const envHome = this.env.get("QWEN_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.qwen`;
				return [root, `${root}/projects`];
			}
			case "kimi": {
				const envShare = this.env.get("KIMI_SHARE_DIR");
				const envCode = this.env.get("KIMI_CODE_HOME");
				const shareRoot = envShare
					? this.expandPath(envShare)
					: `${home}/.kimi`;
				const codeRoot = envCode
					? this.expandPath(envCode)
					: `${home}/.kimi-code`;
				return Array.from(
					new Set([
						shareRoot,
						`${shareRoot}/sessions`,
						codeRoot,
						`${codeRoot}/sessions`,
					]),
				);
			}
			case "vibe": {
				const envHome = this.env.get("VIBE_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.vibe`;
				return [root, `${root}/logs/session`];
			}
			case "zed": {
				const envDir = this.env.get("ZED_DATA_DIR");
				if (envDir) return [this.expandPath(envDir)];
				if (platform === "darwin") {
					return [`${home}/Library/Application Support/Zed`];
				}
				if (platform === "win32") {
					return [normalizePath(`${this.getWinLocalAppDataDir()}/Zed`)];
				}
				return [normalizePath(`${this.getXdgDataDir()}/zed`)];
			}
			case "crush": {
				const envDir = this.env.get("CRUSH_DATA_DIR");
				if (envDir) return [this.expandPath(envDir)];
				if (platform === "win32") {
					return [normalizePath(`${this.getWinLocalAppDataDir()}/crush`)];
				}
				return [normalizePath(`${this.getXdgDataDir()}/crush`)];
			}
			case "hermes": {
				const envHome = this.env.get("HERMES_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.hermes`;
				return [root];
			}
			case "pi": {
				const envDir = this.env.get("PI_CODING_AGENT_DIR");
				const root = envDir ? this.expandPath(envDir) : `${home}/.pi/agent`;
				return [root, `${root}/sessions`];
			}
			case "omp": {
				const root = `${home}/.omp/agent`;
				return [root, `${root}/sessions`];
			}
			case "kilo": {
				const envDir = this.env.get("KILO_DATA_DIR");
				const kiloDbDir = envDir
					? this.expandPath(envDir)
					: platform === "win32"
						? normalizePath(`${this.getWinLocalAppDataDir()}/kilo`)
						: normalizePath(`${this.getXdgDataDir()}/kilo`);
				const vsCodeStorage =
					this.getVsCodeGlobalStorageDir("kilocode.kilo-code");
				return [kiloDbDir, vsCodeStorage];
			}
			case "openclaw": {
				const envHome = this.env.get("OPENCLAW_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.openclaw`;
				return [root, `${root}/agents`];
			}
			case "codebuff": {
				const envCodebuff = this.env.get("CODEBUFF_DATA_DIR");
				const envFreebuff = this.env.get("FREEBUFF_DATA_DIR");
				const configBase =
					platform === "win32"
						? this.getWinAppDataDir()
						: this.getLinuxConfigDir();
				const manicodeDir = envCodebuff
					? this.expandPath(envCodebuff)
					: normalizePath(`${configBase}/manicode`);
				const freebuffDir = envFreebuff
					? this.expandPath(envFreebuff)
					: normalizePath(`${configBase}/freebuff-desktop`);
				return Array.from(new Set([manicodeDir, freebuffDir]));
			}
			case "forge": {
				const envDir = this.env.get("FORGE_DIR");
				const root = envDir ? this.expandPath(envDir) : `${home}/.forge`;
				return [root];
			}
			case "gptme": {
				const envLogs = this.env.get("GPTME_LOGS_HOME");
				if (envLogs) return [this.expandPath(envLogs)];
				if (platform === "darwin") {
					return [
						normalizePath(`${this.getXdgDataDir()}/gptme/logs`),
						`${home}/Library/Application Support/gptme/logs`,
					];
				}
				if (platform === "win32") {
					return [normalizePath(`${this.getWinLocalAppDataDir()}/gptme/logs`)];
				}
				return [normalizePath(`${this.getXdgDataDir()}/gptme/logs`)];
			}
			case "iflow": {
				const envHome = this.env.get("IFLOW_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.iflow`;
				return [root, `${root}/projects`];
			}
			case "mux": {
				const envHome = this.env.get("MUX_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.mux`;
				return [root, `${root}/sessions`];
			}
			case "factory": {
				const envHome = this.env.get("FACTORY_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.factory`;
				return [root, `${root}/sessions`];
			}
			case "amp": {
				const envThreads = this.env.get("AMP_THREADS_DIR");
				if (envThreads) return [this.expandPath(envThreads)];
				const envData = this.env.get("AMP_DATA_DIR");
				if (envData) {
					const dataRoot = this.expandPath(envData);
					return [`${dataRoot}/threads`, dataRoot];
				}
				if (platform === "win32") {
					const base = normalizePath(`${this.getWinLocalAppDataDir()}/amp`);
					return [`${base}/threads`, base];
				}
				const base = normalizePath(`${this.getXdgDataDir()}/amp`);
				return [`${base}/threads`, base];
			}
			case "kiro": {
				const envHome = this.env.get("KIRO_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.kiro`;
				const cliDir =
					platform === "darwin"
						? `${home}/Library/Application Support/kiro-cli`
						: platform === "win32"
							? normalizePath(`${this.getWinLocalAppDataDir()}/kiro-cli`)
							: normalizePath(`${this.getXdgDataDir()}/kiro-cli`);
				return [root, `${root}/sessions`, cliDir];
			}
			case "junie": {
				const envHome = this.env.get("JUNIE_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.junie`;
				return [root, `${root}/sessions`];
			}
			case "augment": {
				const envHome = this.env.get("AUGMENT_HOME");
				const root = envHome ? this.expandPath(envHome) : `${home}/.augment`;
				return [root, `${root}/sessions`];
			}
			default:
				return [];
		}
	}

	resolveQuotaPaths(providerId: string): string[] {
		const platform = this.env.platform();
		const home = this.getHomeDir();
		const id = providerId.toLowerCase();

		switch (id) {
			case "claude": {
				const root = this.resolveHarnessPaths("claude")[0] ?? `${home}/.claude`;
				return [`${root}/.credentials.json`];
			}
			case "codex": {
				const envHome = this.env.get("CODEX_HOME");
				const paths: string[] = [];
				if (envHome) {
					paths.push(`${this.expandPath(envHome)}/auth.json`);
				}
				paths.push(
					`${home}/.config/codex/auth.json`,
					`${home}/.codex/auth.json`,
				);
				for (const openCodeDir of this.resolveHarnessPaths("opencode")) {
					paths.push(`${openCodeDir}/auth.json`);
				}
				return Array.from(new Set(paths));
			}
			case "gemini": {
				const root = this.resolveHarnessPaths("gemini")[0] ?? `${home}/.gemini`;
				return [`${root}/oauth_creds.json`, `${root}/settings.json`];
			}
			case "copilot": {
				const paths = [
					normalizePath(`${this.getLinuxConfigDir()}/gh/hosts.yml`),
					`${home}/.config/gh/hosts.yml`,
				];
				if (platform === "win32") {
					paths.push(
						normalizePath(`${this.getWinAppDataDir()}/GitHub CLI/hosts.yml`),
					);
				}
				return Array.from(new Set(paths));
			}
			case "cursor": {
				const globalStorage = this.resolveHarnessPaths("cursor")[0];
				return globalStorage ? [`${globalStorage}/state.vscdb`] : [];
			}
			case "antigravity": {
				return this.resolveHarnessPaths("antigravity");
			}
			case "kiro": {
				return Array.from(
					new Set([
						`${home}/.aws/sso/cache`,
						...this.resolveHarnessPaths("kiro"),
					]),
				);
			}
			case "amp": {
				const envData = this.env.get("AMP_DATA_DIR");
				if (envData) {
					return [`${this.expandPath(envData)}/secrets.json`];
				}
				if (platform === "win32") {
					return [
						normalizePath(`${this.getWinLocalAppDataDir()}/amp/secrets.json`),
					];
				}
				return [normalizePath(`${this.getXdgDataDir()}/amp/secrets.json`)];
			}
			case "kimi": {
				const envCode = this.env.get("KIMI_CODE_HOME");
				const envShare = this.env.get("KIMI_SHARE_DIR");
				const paths: string[] = [];
				if (envCode) {
					paths.push(`${this.expandPath(envCode)}/credentials/kimi-code.json`);
				}
				if (envShare) {
					paths.push(`${this.expandPath(envShare)}/credentials/kimi-code.json`);
				}
				paths.push(
					`${home}/.kimi-code/credentials/kimi-code.json`,
					`${home}/.kimi/credentials/kimi-code.json`,
				);
				return Array.from(new Set(paths));
			}
			case "opencode-go": {
				const paths: string[] = [];
				const envData = this.env.get("OPENCODE_DATA_DIR");
				if (envData) {
					paths.push(`${this.expandPath(envData)}/auth.json`);
				}
				if (platform === "win32") {
					paths.push(
						normalizePath(`${this.getWinLocalAppDataDir()}/opencode/auth.json`),
					);
				} else if (platform === "darwin") {
					paths.push(`${home}/Library/Application Support/opencode/auth.json`);
				}
				paths.push(normalizePath(`${this.getXdgDataDir()}/opencode/auth.json`));
				return Array.from(new Set(paths));
			}
			case "kilo": {
				const kiloDbDir = this.resolveHarnessPaths("kilo")[0];
				return kiloDbDir ? [`${kiloDbDir}/auth.json`] : [];
			}
			case "factory": {
				const root =
					this.resolveHarnessPaths("factory")[0] ?? `${home}/.factory`;
				return [`${root}/.env`, `${root}/auth.json`];
			}
			case "devin": {
				const envHome = this.env.get("DEVIN_HOME");
				const paths: string[] = [];
				if (envHome) {
					paths.push(`${this.expandPath(envHome)}/credentials.toml`);
				}
				paths.push(
					normalizePath(`${this.getXdgDataDir()}/devin/credentials.toml`),
					normalizePath(`${this.getLinuxConfigDir()}/devin/credentials.toml`),
				);
				if (platform === "darwin") {
					paths.push(
						`${home}/Library/Application Support/devin/credentials.toml`,
					);
				} else if (platform === "win32") {
					paths.push(
						normalizePath(`${this.getWinAppDataDir()}/devin/credentials.toml`),
						normalizePath(
							`${this.getWinLocalAppDataDir()}/devin/credentials.toml`,
						),
					);
				}
				return Array.from(new Set(paths));
			}
			case "windsurf": {
				const paths = this.resolveHarnessPaths("windsurf");
				const globalStorage = paths.find((p) => p.endsWith("/globalStorage"));
				return globalStorage ? [`${globalStorage}/state.vscdb`] : [];
			}
			case "jetbrains": {
				return this.getJetBrainsConfigDirs();
			}
			case "zed": {
				const paths: string[] = [];
				const envConfig = this.env.get("ZED_CONFIG_DIR");
				if (envConfig) {
					paths.push(`${this.expandPath(envConfig)}/settings.json`);
				}
				if (platform === "win32") {
					paths.push(
						normalizePath(`${this.getWinAppDataDir()}/Zed/settings.json`),
					);
				}
				paths.push(
					normalizePath(`${this.getLinuxConfigDir()}/zed/settings.json`),
				);
				return Array.from(new Set(paths));
			}
			case "commandcode": {
				return this.resolveHarnessPaths("commandcode");
			}
			case "augment": {
				return this.resolveHarnessPaths("augment");
			}
			case "warp": {
				const paths = [
					normalizePath(
						`${this.getXdgCacheDir()}/warp-terminal/warp-cache/usage.json`,
					),
					normalizePath(`${this.getXdgDataDir()}/warp-terminal`),
					`${home}/.warp`,
				];
				if (platform === "darwin") {
					paths.push(
						`${home}/Library/Application Support/dev.warp.Warp-Stable`,
					);
				} else if (platform === "win32") {
					paths.push(normalizePath(`${this.getWinLocalAppDataDir()}/warp`));
				}
				return Array.from(new Set(paths));
			}
			default:
				return [];
		}
	}
}

export const defaultPlatformPathService: PlatformPathService =
	new DefaultPlatformPathService();
