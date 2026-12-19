export interface MacDockVisibilityInput {
	alwaysHideDockIcon?: boolean;
	mainWindowVisible: boolean;
	trayAvailable: boolean;
}

/**
 * Determine whether the macOS Dock icon should be visible.
 * - Always show the Dock icon if the tray/menu bar item failed to initialize.
 * - Keep the Dock icon hidden when `alwaysHideDockIcon` is enabled.
 * - By default, tie Dock visibility to whether the main window is open.
 */
export function shouldShowMacDockIcon({
	alwaysHideDockIcon,
	mainWindowVisible,
	trayAvailable,
}: MacDockVisibilityInput): boolean {
	if (!trayAvailable) {
		return true;
	}
	if (alwaysHideDockIcon === true) {
		return false;
	}
	return mainWindowVisible;
}
