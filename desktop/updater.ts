import type {
	AppSettings,
	AppUpdateStage,
	AppUpdateState,
	AutoUpdateMode,
} from "@shared/types";

export const DEFAULT_RELEASE_PAGE_URL =
	"https://github.com/alikia2x/coding-tokens/releases/latest";

const STARTUP_CHECK_DELAY_MS = 2_500;
const PERIODIC_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const APPLY_HANDOFF_DELAY_MS = 120;

export interface AdapterLocalUpdateInfo {
	version: string;
	hash: string;
	baseUrl: string;
	channel: string;
	name: string;
}

export interface AdapterUpdateInfo {
	version: string;
	hash: string;
	updateAvailable: boolean;
	updateReady: boolean;
	error: string;
}

export interface AdapterStatusEntry {
	status: string;
	message: string;
	timestamp: number;
	details?: {
		progress?: number;
		bytesDownloaded?: number;
		totalBytes?: number;
		errorMessage?: string;
	};
}

export interface UpdaterAdapter {
	getLocalInfo: () => Promise<AdapterLocalUpdateInfo>;
	updateInfo: () => AdapterUpdateInfo;
	checkForUpdate: () => Promise<AdapterUpdateInfo>;
	downloadUpdate: () => Promise<void>;
	applyUpdate: () => Promise<void>;
	onStatusChange: (
		callback: ((entry: AdapterStatusEntry) => void) | null,
	) => void;
}

export interface DesktopUpdaterOptions {
	adapter: UpdaterAdapter;
	fallbackVersion: string;
	getAutoUpdateMode: () => AutoUpdateMode;
	onStateChange: (state: AppUpdateState) => void;
	startupDelayMs?: number;
	checkIntervalMs?: number;
	applyDelayMs?: number;
	now?: () => number;
}

export interface DesktopUpdaterController {
	init: () => Promise<AppUpdateState>;
	getState: () => AppUpdateState;
	checkForUpdate: () => Promise<AppUpdateState>;
	downloadUpdate: () => Promise<AppUpdateState>;
	applyUpdate: () => Promise<AppUpdateState>;
	onSettingsChange: (settings: AppSettings) => void;
	dispose: () => void;
}

export function deriveReleasePageUrl(baseUrl: string): string {
	const trimmed = baseUrl.trim();
	if (!trimmed) return DEFAULT_RELEASE_PAGE_URL;
	try {
		const parsed = new URL(trimmed);
		const match = /^\/([^/]+)\/([^/]+)\/releases\/latest\/download\/?$/u.exec(
			parsed.pathname,
		);
		if (parsed.hostname === "github.com" && match) {
			return `https://github.com/${match[1]}/${match[2]}/releases/latest`;
		}
	} catch {
		return DEFAULT_RELEASE_PAGE_URL;
	}
	return DEFAULT_RELEASE_PAGE_URL;
}

const DOWNLOADING_STATUSES = new Set([
	"downloading",
	"download-starting",
	"checking-local-tar",
	"local-tar-found",
	"local-tar-missing",
	"fetching-patch",
	"patch-found",
	"patch-not-found",
	"downloading-patch",
	"applying-patch",
	"extracting-version",
	"patch-chain-complete",
	"downloading-full-bundle",
]);

const APPLYING_STATUSES = new Set([
	"applying",
	"extracting",
	"replacing-app",
	"launching-new-version",
]);

export function createDesktopUpdater(
	options: DesktopUpdaterOptions,
): DesktopUpdaterController {
	const now = options.now ?? (() => Date.now());
	const startupDelayMs = options.startupDelayMs ?? STARTUP_CHECK_DELAY_MS;
	const checkIntervalMs = options.checkIntervalMs ?? PERIODIC_CHECK_INTERVAL_MS;
	const applyDelayMs = options.applyDelayMs ?? APPLY_HANDOFF_DELAY_MS;

	let state: AppUpdateState = {
		supported: false,
		channel: "",
		currentVersion: options.fallbackVersion,
		latestVersion: null,
		stage: "idle",
		message: null,
		error: null,
		progress: null,
		bytesDownloaded: null,
		totalBytes: null,
		checkedAt: null,
		releaseUrl: DEFAULT_RELEASE_PAGE_URL,
	};

	let initialized = false;
	let disposed = false;
	let initPromise: Promise<AppUpdateState> | null = null;
	let checkPromise: Promise<AppUpdateState> | null = null;
	let downloadPromise: Promise<AppUpdateState> | null = null;
	let startupTimer: ReturnType<typeof setTimeout> | null = null;
	let periodicTimer: ReturnType<typeof setInterval> | null = null;
	let applyTimer: ReturnType<typeof setTimeout> | null = null;

	const emitState = () => {
		if (disposed) return;
		options.onStateChange({ ...state });
	};

	const setState = (patch: Partial<AppUpdateState>) => {
		state = { ...state, ...patch };
		emitState();
	};

	const handleAdapterStatus = (entry: AdapterStatusEntry) => {
		if (disposed) return;
		const status = entry.status;
		const adapterInfo = options.adapter.updateInfo();

		if (status === "checking") {
			setState({
				stage: "checking",
				message: entry.message,
				error: null,
				progress: null,
				bytesDownloaded: null,
				totalBytes: null,
			});
			return;
		}

		if (status === "no-update" || status === "check-complete") {
			if (!state.supported || state.channel === "dev") {
				setState({
					stage: "disabled",
					latestVersion: null,
					message: entry.message,
					error: null,
					progress: null,
				});
				return;
			}
			setState({
				stage: "up-to-date",
				latestVersion: state.currentVersion,
				message: entry.message,
				error: null,
				progress: null,
				bytesDownloaded: null,
				totalBytes: null,
				checkedAt: now(),
			});
			return;
		}

		if (status === "update-available") {
			const ready = adapterInfo.updateReady;
			setState({
				stage: ready ? "ready" : "available",
				latestVersion: adapterInfo.version || state.latestVersion,
				message: entry.message,
				error: null,
				progress: ready ? 100 : null,
				checkedAt: now(),
			});
			return;
		}

		if (DOWNLOADING_STATUSES.has(status)) {
			setState({
				stage: "downloading",
				message: entry.message,
				error: null,
				...(status === "download-starting"
					? { progress: null, bytesDownloaded: null, totalBytes: null }
					: {}),
			});
			return;
		}

		if (status === "download-progress") {
			setState({
				stage: "downloading",
				message: entry.message,
				error: null,
				progress:
					typeof entry.details?.progress === "number"
						? entry.details.progress
						: state.progress,
				bytesDownloaded:
					typeof entry.details?.bytesDownloaded === "number"
						? entry.details.bytesDownloaded
						: state.bytesDownloaded,
				totalBytes:
					typeof entry.details?.totalBytes === "number"
						? entry.details.totalBytes
						: state.totalBytes,
			});
			return;
		}

		if (status === "decompressing") {
			setState({
				stage: "downloading",
				message: entry.message,
				error: null,
				progress: 100,
			});
			return;
		}

		if (status === "download-complete") {
			setState({
				stage: "ready",
				latestVersion: adapterInfo.version || state.latestVersion,
				message: entry.message,
				error: null,
				progress: 100,
			});
			return;
		}

		if (status === "complete") {
			setState({
				stage: "up-to-date",
				latestVersion: state.currentVersion,
				message: entry.message,
				error: null,
				progress: null,
				bytesDownloaded: null,
				totalBytes: null,
			});
			return;
		}

		if (APPLYING_STATUSES.has(status)) {
			setState({
				stage: "applying",
				message: entry.message,
				error: null,
			});
			return;
		}

		if (status === "idle") {
			const ready = adapterInfo.updateReady;
			setState({
				stage: ready ? "ready" : "idle",
				message: entry.message,
				progress: ready ? 100 : null,
			});
			return;
		}

		if (status === "error") {
			setState({
				stage: "error",
				message: entry.message,
				error: entry.details?.errorMessage ?? entry.message,
				progress: null,
			});
		}
	};

	const scheduleTimers = () => {
		if (disposed || !state.supported) return;
		if (!startupTimer && options.getAutoUpdateMode() !== "off") {
			startupTimer = setTimeout(() => {
				startupTimer = null;
				if (!disposed && options.getAutoUpdateMode() !== "off") {
					void checkForUpdate();
				}
			}, startupDelayMs);
		}
		if (!periodicTimer && checkIntervalMs > 0) {
			periodicTimer = setInterval(() => {
				if (!disposed && options.getAutoUpdateMode() !== "off") {
					void checkForUpdate();
				}
			}, checkIntervalMs);
		}
	};

	const init = async (): Promise<AppUpdateState> => {
		if (initialized) return { ...state };
		if (initPromise) return initPromise;

		initPromise = (async () => {
			options.adapter.onStatusChange(handleAdapterStatus);
			const localInfo = await options.adapter.getLocalInfo();
			const channel = localInfo.channel.trim();
			const baseUrl = localInfo.baseUrl.trim();
			const supported = Boolean(channel && channel !== "dev" && baseUrl);
			const initialStage: AppUpdateStage = supported ? "idle" : "disabled";
			initialized = true;
			setState({
				supported,
				channel,
				currentVersion: localInfo.version || options.fallbackVersion,
				stage: state.stage !== "idle" && supported ? state.stage : initialStage,
				releaseUrl: deriveReleasePageUrl(baseUrl),
			});
			scheduleTimers();
			return { ...state };
		})().finally(() => {
			initPromise = null;
		});

		return initPromise;
	};

	const downloadUpdate = async (): Promise<AppUpdateState> => {
		if (!initialized) await init();
		if (disposed || !state.supported) return { ...state };
		if (state.stage === "ready") return { ...state };
		if (downloadPromise) return downloadPromise;

		downloadPromise = (async () => {
			setState({
				stage: "downloading",
				error: null,
			});
			try {
				await options.adapter.downloadUpdate();
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				setState({
					stage: "error",
					error: message,
					progress: null,
				});
				return { ...state };
			}
			const info = options.adapter.updateInfo();
			if (info.error) {
				setState({
					stage: "error",
					error: info.error,
					progress: null,
				});
			} else if (info.updateReady) {
				setState({
					stage: "ready",
					latestVersion: info.version || state.latestVersion,
					progress: 100,
					error: null,
				});
			}
			return { ...state };
		})().finally(() => {
			downloadPromise = null;
		});

		return downloadPromise;
	};

	const checkForUpdate = async (): Promise<AppUpdateState> => {
		if (!initialized) await init();
		if (disposed || !state.supported) return { ...state };
		if (downloadPromise || state.stage === "applying") return { ...state };
		if (checkPromise) return checkPromise;

		checkPromise = (async () => {
			const checkedAt = now();
			let result: AdapterUpdateInfo;
			try {
				result = await options.adapter.checkForUpdate();
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				setState({
					stage: "error",
					error: message,
					checkedAt,
					progress: null,
				});
				return { ...state };
			}
			if (disposed) return { ...state };
			if (result.error) {
				setState({
					stage: "error",
					error: result.error,
					checkedAt,
					progress: null,
				});
				return { ...state };
			}
			if (result.updateAvailable) {
				const latestVersion = result.version || state.latestVersion;
				if (result.updateReady) {
					setState({
						stage: "ready",
						latestVersion,
						progress: 100,
						error: null,
						checkedAt,
					});
					return { ...state };
				}
				if (options.getAutoUpdateMode() === "auto") {
					setState({
						stage: "available",
						latestVersion,
						error: null,
						checkedAt,
					});
					void downloadUpdate().catch(() => {});
					return { ...state };
				}
				setState({
					stage: "available",
					latestVersion,
					error: null,
					checkedAt,
				});
				return { ...state };
			}
			setState({
				stage: "up-to-date",
				latestVersion: state.currentVersion,
				error: null,
				progress: null,
				bytesDownloaded: null,
				totalBytes: null,
				checkedAt,
			});
			return { ...state };
		})().finally(() => {
			checkPromise = null;
		});

		return checkPromise;
	};

	const applyUpdate = async (): Promise<AppUpdateState> => {
		if (!initialized) await init();
		if (!state.supported) {
			throw new Error("Updates are not supported in this build");
		}
		if (state.stage !== "ready" && !options.adapter.updateInfo().updateReady) {
			throw new Error("No downloaded update is ready to install");
		}
		setState({
			stage: "applying",
			error: null,
		});
		if (applyTimer) clearTimeout(applyTimer);
		applyTimer = setTimeout(() => {
			applyTimer = null;
			if (!disposed) {
				void options.adapter.applyUpdate();
			}
		}, applyDelayMs);
		return { ...state };
	};

	const onSettingsChange = (settings: AppSettings) => {
		if (disposed || !state.supported) return;
		const mode = settings.autoUpdateMode ?? "auto";
		if (mode === "auto" && state.stage === "available") {
			void downloadUpdate().catch(() => {});
			return;
		}
		if (mode !== "off" && state.stage === "idle" && state.checkedAt === null) {
			void checkForUpdate().catch(() => {});
		}
	};

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		if (startupTimer) {
			clearTimeout(startupTimer);
			startupTimer = null;
		}
		if (periodicTimer) {
			clearInterval(periodicTimer);
			periodicTimer = null;
		}
		if (applyTimer) {
			clearTimeout(applyTimer);
			applyTimer = null;
		}
		options.adapter.onStatusChange(null);
	};

	return {
		init,
		getState: () => ({ ...state }),
		checkForUpdate,
		downloadUpdate,
		applyUpdate,
		onSettingsChange,
		dispose,
	};
}
