import { describe, expect, test } from "bun:test";
import {
	type AppUpdateState,
	type AutoUpdateMode,
	DEFAULT_SETTINGS,
} from "@shared/types";
import {
	type AdapterStatusEntry,
	type AdapterUpdateInfo,
	createDesktopUpdater,
	DEFAULT_RELEASE_PAGE_URL,
	deriveReleasePageUrl,
	type UpdaterAdapter,
} from "../../desktop/updater";

function createMockAdapter(options?: {
	channel?: string;
	version?: string;
	baseUrl?: string;
	checkResult?: AdapterUpdateInfo;
	downloadProgresses?: number[];
	downloadFails?: boolean;
}) {
	let statusCb: ((entry: AdapterStatusEntry) => void) | null = null;
	let currentInfo: AdapterUpdateInfo = {
		version: options?.version ?? "0.8.0",
		hash: "abc123",
		updateAvailable: false,
		updateReady: false,
		error: "",
	};
	let checkCalls = 0;
	let downloadCalls = 0;
	let applyCalls = 0;

	const emit = (
		status: string,
		message: string,
		details?: AdapterStatusEntry["details"],
	) => {
		statusCb?.({
			status,
			message,
			timestamp: Date.now(),
			details,
		});
	};

	const adapter: UpdaterAdapter = {
		getLocalInfo: async () => ({
			version: options?.version ?? "0.8.0",
			hash: "abc123",
			baseUrl:
				options?.baseUrl ??
				"https://github.com/alikia2x/coding-tokens/releases/latest/download",
			channel: options?.channel ?? "stable",
			name: "Coding Tokens",
		}),
		updateInfo: () => ({ ...currentInfo }),
		checkForUpdate: async () => {
			checkCalls += 1;
			emit("checking", "Checking for updates...");
			const result = options?.checkResult ?? {
				version: options?.version ?? "0.8.0",
				hash: "abc123",
				updateAvailable: false,
				updateReady: false,
				error: "",
			};
			currentInfo = { ...result };
			if (result.error) {
				emit("error", result.error, { errorMessage: result.error });
			} else if (result.updateAvailable) {
				emit("update-available", "Update available");
			} else {
				emit("no-update", "Already on latest version");
			}
			return { ...result };
		},
		downloadUpdate: async () => {
			downloadCalls += 1;
			emit("download-starting", "Starting update download...");
			if (options?.downloadFails) {
				currentInfo = {
					...currentInfo,
					updateReady: false,
					error: "Network timeout",
				};
				emit("error", "Failed to download update: Network timeout", {
					errorMessage: "Network timeout",
				});
				return;
			}
			for (const progress of options?.downloadProgresses ?? [25, 100]) {
				emit("download-progress", "Downloading update bundle...", {
					progress,
					bytesDownloaded: progress * 1000,
					totalBytes: 100_000,
				});
			}
			currentInfo = {
				...currentInfo,
				updateReady: true,
				error: "",
			};
			emit("download-complete", "Update bundle downloaded and prepared");
		},
		applyUpdate: async () => {
			applyCalls += 1;
			emit("applying", "Preparing update handoff...");
		},
		onStatusChange: (cb) => {
			statusCb = cb;
		},
	};

	return {
		adapter,
		emit,
		counts: () => ({ checkCalls, downloadCalls, applyCalls }),
	};
}

describe("desktop updater", () => {
	test("deriveReleasePageUrl converts GitHub download feed URL to releases page", () => {
		expect(
			deriveReleasePageUrl(
				"https://github.com/acme/coding-tokens/releases/latest/download",
			),
		).toBe("https://github.com/acme/coding-tokens/releases/latest");
		expect(deriveReleasePageUrl("")).toBe(DEFAULT_RELEASE_PAGE_URL);
		expect(deriveReleasePageUrl("https://cdn.example.com/updates")).toBe(
			DEFAULT_RELEASE_PAGE_URL,
		);
	});

	test("disables updates on dev channel", async () => {
		const mock = createMockAdapter({ channel: "dev" });
		const states: AppUpdateState[] = [];
		const updater = createDesktopUpdater({
			adapter: mock.adapter,
			fallbackVersion: "0.8.0",
			getAutoUpdateMode: () => "auto",
			onStateChange: (s) => states.push(s),
			startupDelayMs: 10,
		});

		const initial = await updater.init();
		expect(initial.supported).toBe(false);
		expect(initial.stage).toBe("disabled");
		expect(initial.channel).toBe("dev");

		const afterCheck = await updater.checkForUpdate();
		expect(afterCheck.stage).toBe("disabled");
		expect(mock.counts().checkCalls).toBe(0);
		updater.dispose();
	});

	test("auto mode automatically downloads update once check finds a new version", async () => {
		const mock = createMockAdapter({
			channel: "stable",
			version: "0.8.0",
			checkResult: {
				version: "0.9.0",
				hash: "def456",
				updateAvailable: true,
				updateReady: false,
				error: "",
			},
			downloadProgresses: [40, 100],
		});
		const states: AppUpdateState[] = [];
		const updater = createDesktopUpdater({
			adapter: mock.adapter,
			fallbackVersion: "0.8.0",
			getAutoUpdateMode: () => "auto",
			onStateChange: (s) => states.push(s),
			startupDelayMs: 60_000,
			checkIntervalMs: 0,
		});

		await updater.init();
		await updater.checkForUpdate();
		await new Promise((resolve) => setTimeout(resolve, 20));

		const finalState = updater.getState();
		expect(mock.counts().checkCalls).toBe(1);
		expect(mock.counts().downloadCalls).toBe(1);
		expect(finalState.stage).toBe("ready");
		expect(finalState.latestVersion).toBe("0.9.0");
		expect(finalState.progress).toBe(100);
		expect(
			states.some((s) => s.stage === "downloading" && s.progress === 40),
		).toBe(true);
		updater.dispose();
	});

	test("notify mode stops at available until user downloads or switches mode to auto", async () => {
		let mode: AutoUpdateMode = "notify";
		const mock = createMockAdapter({
			channel: "stable",
			version: "0.8.0",
			checkResult: {
				version: "0.9.0",
				hash: "def456",
				updateAvailable: true,
				updateReady: false,
				error: "",
			},
		});
		const updater = createDesktopUpdater({
			adapter: mock.adapter,
			fallbackVersion: "0.8.0",
			getAutoUpdateMode: () => mode,
			onStateChange: () => {},
			startupDelayMs: 60_000,
			checkIntervalMs: 0,
		});

		await updater.init();
		const checked = await updater.checkForUpdate();
		expect(checked.stage).toBe("available");
		expect(checked.latestVersion).toBe("0.9.0");
		expect(mock.counts().downloadCalls).toBe(0);

		mode = "auto";
		updater.onSettingsChange({ ...DEFAULT_SETTINGS, autoUpdateMode: "auto" });
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(mock.counts().downloadCalls).toBe(1);
		expect(updater.getState().stage).toBe("ready");
		updater.dispose();
	});

	test("applyUpdate rejects when not ready and runs handoff when ready", async () => {
		const mock = createMockAdapter({
			channel: "stable",
			version: "0.8.0",
			checkResult: {
				version: "0.9.0",
				hash: "def456",
				updateAvailable: true,
				updateReady: false,
				error: "",
			},
		});
		const updater = createDesktopUpdater({
			adapter: mock.adapter,
			fallbackVersion: "0.8.0",
			getAutoUpdateMode: () => "auto",
			onStateChange: () => {},
			startupDelayMs: 60_000,
			checkIntervalMs: 0,
			applyDelayMs: 10,
		});

		await updater.init();
		await expect(updater.applyUpdate()).rejects.toThrow(
			"No downloaded update is ready to install",
		);

		await updater.checkForUpdate();
		await new Promise((resolve) => setTimeout(resolve, 20));
		const applying = await updater.applyUpdate();
		expect(applying.stage).toBe("applying");

		await new Promise((resolve) => setTimeout(resolve, 25));
		expect(mock.counts().applyCalls).toBe(1);
		updater.dispose();
	});

	test("reconciled complete status after restart resets state to up-to-date", async () => {
		const mock = createMockAdapter({ channel: "stable", version: "0.9.0" });
		const updater = createDesktopUpdater({
			adapter: mock.adapter,
			fallbackVersion: "0.9.0",
			getAutoUpdateMode: () => "auto",
			onStateChange: () => {},
			startupDelayMs: 60_000,
			checkIntervalMs: 0,
		});

		await updater.init();
		mock.emit("complete", "Update to 0.9.0 completed successfully");
		const current = updater.getState();
		expect(current.stage).toBe("up-to-date");
		expect(current.latestVersion).toBe("0.9.0");
		expect(current.error).toBeNull();
		updater.dispose();
	});
});
