import path from "node:path";
import type { DesktopPopoverAction } from "@shared/types";
import {
	clampPageZoom,
	DEFAULT_PAGE_ZOOM,
	type PageZoomAction,
	stepPageZoom,
} from "@shared/zoom";
import Electrobun, {
	BrowserWindow,
	Screen,
	Tray,
	Updater,
	Utils,
} from "electrobun/main";
import {
	type ApplicationMenuItemConfig,
	on as onApplicationMenu,
	setApplicationMenu,
} from "electrobun/main/app-menu";
import { VIEWS_FOLDER } from "electrobun/main/paths";
import pkg from "../package.json";
import { resolveDatabasePath } from "../server/data/database";
import { store } from "../server/data/store";
import { startServer } from "../server/start";
import { shouldShowMacDockIcon } from "./dock";
import {
	shouldStartHiddenAtLaunch,
	syncLaunchAtLogin,
} from "./launch-at-login";
import { loadNativeMenu } from "./native-menu";
import { createDesktopTrayController, type TrayAction } from "./tray";
import {
	createTrayPopoverController,
	type TrayPopoverController,
} from "./tray-popover";
import { createDesktopUpdater } from "./updater";
import {
	attachWindowMinSizeGuard,
	DEFAULT_MIN_WINDOW_SIZE,
} from "./window-constraints";

const isMac = process.platform === "darwin";
const cmdOrCtrl = isMac ? "Command" : "Control";

const appSubmenu: ApplicationMenuItemConfig[] = [
	{ role: "about" },
	{ type: "divider" },
];
if (isMac) {
	appSubmenu.push(
		{ role: "hide", accelerator: "Command+H" },
		{ role: "hideOthers", accelerator: "Command+Alt+H" },
		{ role: "showAll" },
		{ type: "divider" },
	);
}
appSubmenu.push({
	role: "quit",
	accelerator: isMac ? "Command+Q" : "Control+Q",
});

if (isMac) {
	setApplicationMenu([
		{
			label: "Coding Tokens",
			submenu: appSubmenu,
		},
		{
			label: "Edit",
			submenu: [
				{ role: "undo", accelerator: `${cmdOrCtrl}+Z` },
				{ role: "redo", accelerator: `${cmdOrCtrl}+Shift+Z` },
				{ type: "divider" },
				{ role: "cut", accelerator: `${cmdOrCtrl}+X` },
				{ role: "copy", accelerator: `${cmdOrCtrl}+C` },
				{ role: "paste", accelerator: `${cmdOrCtrl}+V` },
				{ role: "pasteAndMatchStyle", accelerator: `${cmdOrCtrl}+Shift+V` },
				{ role: "delete" },
				{ type: "divider" },
				{ role: "selectAll", accelerator: `${cmdOrCtrl}+A` },
			],
		},
		{
			label: "View",
			submenu: [
				{
					label: "Actual Size",
					action: "zoom-reset",
					accelerator: `${cmdOrCtrl}+0`,
				},
				{
					label: "Zoom In",
					action: "zoom-in",
					accelerator: `${cmdOrCtrl}+Plus`,
				},
				{
					label: "Zoom Out",
					action: "zoom-out",
					accelerator: `${cmdOrCtrl}+-`,
				},
			],
		},
		{
			label: "Window",
			submenu: [
				{ role: "minimize", accelerator: `${cmdOrCtrl}+M` },
				{ role: "zoom" },
				{ role: "close", accelerator: `${cmdOrCtrl}+W` },
				{ type: "divider" },
				{ role: "bringAllToFront" },
			],
		},
	]);
}

const DESKTOP_PREFERRED_PORT = 4318;
const staticDir = path.join(VIEWS_FOLDER, "mainview");
const databasePath = resolveDatabasePath({});
let mainWindow: BrowserWindow | undefined;
let popoverController: TrayPopoverController | null = null;
let currentPageZoom = DEFAULT_PAGE_ZOOM;

const applyPageZoom = (nextLevel: number, persist = true): number => {
	const clamped = clampPageZoom(nextLevel);
	currentPageZoom = clamped;
	try {
		mainWindow?.setPageZoom(clamped);
	} catch {}
	if (persist) {
		try {
			store.writeSettings({ pageZoom: clamped });
		} catch {}
	}
	return clamped;
};

const changePageZoom = (action: PageZoomAction, level?: number): number => {
	return applyPageZoom(stepPageZoom(currentPageZoom, action, level));
};
const updater = createDesktopUpdater({
	adapter: Updater,
	fallbackVersion: pkg.version,
	getAutoUpdateMode: () => store.readSettings().autoUpdateMode ?? "auto",
	onStateChange: (next) => store.setUpdateState(next),
});
const { server, port } = startServer({
	port: DESKTOP_PREFERRED_PORT,
	fallbackPortZero: true,
	hostname: "127.0.0.1",
	staticDir,
	dbPath: databasePath,
	desktopPlatform: process.platform,
	deferStartMs: 250,
	useIndexWorker: true,
	pickDirectory: async () => {
		const selected = await Utils.openFileDialog({
			startingFolder: "",
			canChooseFiles: false,
			canChooseDirectory: true,
			allowsMultipleSelection: false,
		});
		return selected[0] ?? null;
	},
	revealPath: (targetPath: string) => {
		Utils.showItemInFolder(targetPath);
	},
	openExternal: (url: string) => {
		Utils.openExternal(url);
	},
	updateController: updater,
	toggleWindowMaximize: () => {
		if (!mainWindow) return;
		if (mainWindow.isMaximized()) {
			mainWindow.unmaximize();
		} else {
			mainWindow.maximize();
		}
	},
	getPageZoom: () => currentPageZoom,
	setPageZoom: (action: PageZoomAction, level?: number) =>
		changePageZoom(action, level),
	onPopoverAction: (action: DesktopPopoverAction) => {
		handlePopoverAction(action);
	},
});

const createMainWindow = (): BrowserWindow => {
	const win = new BrowserWindow({
		title: "Coding Tokens",
		url: `http://127.0.0.1:${port}`,
		frame: {
			width: 1360,
			height: 900,
		},
		titleBarStyle: isMac ? "hiddenInset" : "default",
		trafficLightOffset: isMac ? { x: 14, y: 5 } : undefined,
		hidden: true,
	});
	attachWindowMinSizeGuard(win, DEFAULT_MIN_WINDOW_SIZE);
	win.webview?.on("dom-ready", () => {
		try {
			win.setPageZoom(currentPageZoom);
		} catch {}
	});

	win.on("will-close", (event) => {
		const closeEvent = event as { response?: { allow: boolean } } | undefined;
		const shouldHideToTray =
			!isQuitting &&
			trayController.isAvailable() &&
			store.readSettings().closeToTray !== false;
		if (shouldHideToTray) {
			if (closeEvent) {
				closeEvent.response = { allow: false };
			}
			hideMainWindow();
			return;
		}
		if (closeEvent) {
			closeEvent.response = { allow: true };
		}
	});

	win.on("close", () => {
		if (mainWindow === win) {
			mainWindow = undefined;
		}
		mainWindowVisible = false;
		trayController.setWindowVisible(false);
		if (
			isQuitting ||
			store.readSettings().closeToTray === false ||
			!trayController.isAvailable()
		) {
			quitDesktopApp();
		} else {
			syncDockIconVisibility(undefined, { activateWindow: false });
		}
	});

	return win;
};

let isQuitting = false;
let mainWindowVisible = false;
let serverStopped = false;
let unsubscribeEvents: (() => void) | null = null;
let pendingFullscreenHideTimer: ReturnType<typeof setTimeout> | null = null;

const clearPendingFullscreenHide = () => {
	if (pendingFullscreenHideTimer) {
		clearTimeout(pendingFullscreenHideTimer);
		pendingFullscreenHideTimer = null;
	}
};

mainWindow = createMainWindow();

const stopDesktopServer = () => {
	if (serverStopped) return;
	serverStopped = true;
	unsubscribeEvents?.();
	unsubscribeEvents = null;
	updater.dispose();
	try {
		server.stop();
	} catch {}
	try {
		store.close();
	} catch {}
};

const readInitialQuotas = () => {
	try {
		return store.quotasStatus();
	} catch {
		return null;
	}
};

const syncDockIconVisibility = (
	settings = store.readSettings(),
	options?: { activateWindow?: boolean },
) => {
	if (!isMac) return;
	const shouldShow = shouldShowMacDockIcon({
		alwaysHideDockIcon: settings.alwaysHideDockIcon,
		mainWindowVisible,
		trayAvailable: trayController.isAvailable(),
	});
	const activateWindow = options?.activateWindow ?? false;
	try {
		if (nativeStatusBar?.syncAppActivation(shouldShow, activateWindow)) {
			return;
		}
		if (Utils.isDockIconVisible() !== shouldShow) {
			Utils.setDockIconVisible(shouldShow);
		}
	} catch (error) {
		console.error("Failed to sync macOS Dock icon visibility", error);
	}
};

const showMainWindow = () => {
	clearPendingFullscreenHide();
	let win = mainWindow;
	if (!win) {
		win = createMainWindow();
		mainWindow = win;
	}
	try {
		if (win.isMinimized()) {
			win.unminimize();
		}
		win.show();
		win.activate();
	} catch {
		mainWindow = undefined;
		win = createMainWindow();
		mainWindow = win;
		try {
			win.show();
			win.activate();
		} catch {}
	}
	mainWindowVisible = true;
	trayController.setWindowVisible(true);
	syncDockIconVisibility(undefined, { activateWindow: true });
};

const finishHideMainWindow = (win: BrowserWindow) => {
	clearPendingFullscreenHide();
	if (mainWindow !== win) return;
	try {
		win.hide();
	} catch {}
	mainWindowVisible = false;
	trayController.setWindowVisible(false);
	syncDockIconVisibility(undefined, { activateWindow: false });
};

const hideMainWindow = () => {
	const win = mainWindow;
	if (!win) return;
	clearPendingFullscreenHide();
	let isFullScreen = false;
	try {
		isFullScreen = win.isFullScreen();
	} catch {}
	if (isFullScreen) {
		try {
			win.setFullScreen(false);
		} catch {}
		const deadline = Date.now() + 1200;
		const waitForExit = () => {
			if (mainWindow !== win) {
				clearPendingFullscreenHide();
				return;
			}
			let stillFullScreen = false;
			try {
				stillFullScreen = win.isFullScreen();
			} catch {}
			if (!stillFullScreen || Date.now() >= deadline) {
				finishHideMainWindow(win);
				return;
			}
			pendingFullscreenHideTimer = setTimeout(waitForExit, 50);
			pendingFullscreenHideTimer.unref?.();
		};
		pendingFullscreenHideTimer = setTimeout(waitForExit, 50);
		pendingFullscreenHideTimer.unref?.();
		return;
	}
	finishHideMainWindow(win);
};

const quitDesktopApp = () => {
	isQuitting = true;
	clearPendingFullscreenHide();
	popoverController?.dispose();
	trayController.remove();
	stopDesktopServer();
	Utils.quit();
};

const navigateMainWindow = (targetPath: string) => {
	showMainWindow();
	try {
		store.emitDesktopNavigate(targetPath);
	} catch {}
	try {
		const escapedPath = JSON.stringify(targetPath);
		mainWindow?.webview?.executeJavascript(
			`if (window.location.pathname + window.location.search !== ${escapedPath}) { window.history.pushState(null, "", ${escapedPath}); window.dispatchEvent(new PopStateEvent("popstate")); }`,
		);
	} catch {}
};

const handlePopoverAction = (action: DesktopPopoverAction) => {
	switch (action.type) {
		case "open-quotas":
			popoverController?.hide();
			navigateMainWindow("/quotas");
			break;
		case "open-tray-settings":
			popoverController?.hide();
			navigateMainWindow("/settings?section=tray");
			break;
		case "toggle-window":
			popoverController?.hide();
			showMainWindow();
			break;
		case "select-provider":
			store.writeSettings({
				traySelectedProvider: action.providerId ?? null,
			});
			break;
		case "resize":
			if (typeof action.height === "number") {
				popoverController?.resize(action.height);
			}
			break;
		case "hide":
			popoverController?.hide();
			break;
		case "quit":
			popoverController?.dispose();
			quitDesktopApp();
			break;
	}
};

const handleTrayAction = (action: TrayAction) => {
	switch (action.type) {
		case "toggle-window":
			showMainWindow();
			break;
		case "open-quotas":
			navigateMainWindow("/quotas");
			break;
		case "open-tray-settings":
			navigateMainWindow("/settings?section=tray");
			break;
		case "refresh-quotas":
			void store.refreshQuotas().catch((error: unknown) => {
				console.error("Failed to refresh quotas from tray", error);
			});
			break;
		case "refresh-provider":
			void store.refreshQuotas([action.providerId]).catch((error: unknown) => {
				console.error(
					`Failed to refresh quota for ${action.providerId}`,
					error,
				);
			});
			break;
		case "quit":
			quitDesktopApp();
			break;
	}
};

const nativeStatusBar = loadNativeMenu(VIEWS_FOLDER, (command, provider) => {
	switch (command) {
		case 0:
			store.writeSettings({ traySelectedProvider: provider });
			break;
		case 1:
			navigateMainWindow("/quotas");
			break;
		case 2:
			handleTrayAction(
				provider
					? { type: "refresh-provider", providerId: provider }
					: { type: "refresh-quotas" },
			);
			break;
		case 3:
			handleTrayAction({ type: "open-tray-settings" });
			break;
		case 4:
			showMainWindow();
			break;
		case 5:
			showMainWindow();
			void updater.checkForUpdate().catch(console.error);
			break;
		case 6:
			quitDesktopApp();
			break;
	}
});
const trayController = createDesktopTrayController({
	nativeStatusBar,
	createTray: (options) => new Tray(options),
	platform: process.platform,
	viewsDir: staticDir,
	usePopover: process.platform !== "linux",
	initialPayload: readInitialQuotas(),
	initialSettings: store.readSettings(),
	initialWindowVisible: mainWindowVisible,
	onAction: handleTrayAction,
	onTrayClick: (click) => {
		const { providerId, bounds } = click;
		popoverController ??= createTrayPopoverController({
			url: `http://127.0.0.1:${port}/tray-popover`,
			createWindow: (windowOptions) => new BrowserWindow(windowOptions),
			getPrimaryDisplay: () => Screen.getPrimaryDisplay(),
			getAllDisplays: () => Screen.getAllDisplays(),
			isMac,
		});

		popoverController.toggle({
			providerId,
			trayBounds: bounds,
			mainWindowVisible,
		});
	},
});

const initialSettings = store.readSettings();
let lastLaunchAtLogin = initialSettings.launchAtLogin ?? false;
currentPageZoom = clampPageZoom(initialSettings.pageZoom ?? DEFAULT_PAGE_ZOOM);
try {
	mainWindow?.setPageZoom(currentPageZoom);
} catch {}

if (isMac) {
	onApplicationMenu("application-menu-clicked", (event) => {
		const action = (event as { data?: { action?: string } } | undefined)?.data
			?.action;
		if (action === "zoom-in") {
			changePageZoom("in");
		} else if (action === "zoom-out") {
			changePageZoom("out");
		} else if (action === "zoom-reset") {
			changePageZoom("reset");
		}
	});
}

if (isMac && nativeStatusBar) {
	const nativeStatus = nativeStatusBar.getLaunchAtLoginStatus();
	if (nativeStatus === "enabled" && !lastLaunchAtLogin) {
		lastLaunchAtLogin = true;
		store.writeSettings({ launchAtLogin: true });
	} else if (nativeStatus === "disabled" && lastLaunchAtLogin) {
		lastLaunchAtLogin = false;
		store.writeSettings({ launchAtLogin: false });
	}
}

const startHidden = shouldStartHiddenAtLaunch({
	argv: process.argv,
	wasOpenedAtLogin: nativeStatusBar?.wasLaunchedAtLogin() ?? false,
	trayAvailable: trayController.isAvailable(),
});

if (startHidden) {
	mainWindowVisible = false;
	trayController.setWindowVisible(false);
	syncDockIconVisibility(initialSettings, { activateWindow: false });
} else {
	showMainWindow();
}

const trayRefreshInterval = setInterval(() => trayController.update({}), 30000);
trayRefreshInterval.unref();

unsubscribeEvents = store.subscribeEvents((event) => {
	if (event.event === "quota:updated") {
		trayController.update({ payload: event.data });
	} else if (event.event === "settings:updated") {
		trayController.update({ settings: event.data });
		syncDockIconVisibility(event.data, { activateWindow: mainWindowVisible });
		if (
			typeof event.data.pageZoom === "number" &&
			Math.abs(clampPageZoom(event.data.pageZoom) - currentPageZoom) > 0.001
		) {
			applyPageZoom(event.data.pageZoom, false);
		}
		const nextLaunchAtLogin = event.data.launchAtLogin ?? false;
		if (nextLaunchAtLogin !== lastLaunchAtLogin) {
			lastLaunchAtLogin = nextLaunchAtLogin;
			const result = syncLaunchAtLogin(nextLaunchAtLogin, {
				nativeMac: nativeStatusBar,
			});
			if (!result.ok) {
				console.error("Failed to sync launch at login", result.error);
			}
		}
	}
});

void updater.init().catch((error) => {
	console.error("Failed to initialize updater", error);
});

Electrobun.events.on("reopen", () => {
	showMainWindow();
});

Electrobun.events.on("before-quit", (event) => {
	isQuitting = true;
	clearPendingFullscreenHide();
	const quitEvent = event as { response?: { allow: boolean } } | undefined;
	if (quitEvent) {
		quitEvent.response = { allow: true };
	}
	popoverController?.dispose();
	trayController.remove();
	stopDesktopServer();
});

process.on("SIGINT", quitDesktopApp);
process.on("SIGTERM", quitDesktopApp);

console.log(`Coding Tokens window: http://127.0.0.1:${port}`);
console.log(`Views: ${staticDir}`);
console.log(`Database: ${databasePath}`);
console.log(`Window: ${mainWindow?.id}`);
