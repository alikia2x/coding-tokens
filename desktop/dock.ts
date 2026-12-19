export interface MacDockVisibilityInput {
	hideDockIcon?: boolean;
	mainWindowVisible: boolean;
	trayAvailable: boolean;
}

/**
 * Determine whether the macOS Dock icon should be visible.
 * - Always show the Dock icon if the tray/menu bar item failed to initialize.
 * - Hide the Dock icon when `hideDockIcon` is enabled (the default).
 * - When `hideDockIcon` is explicitly `false`, tie Dock visibility to the main window.
 */
export function shouldShowMacDockIcon({
	hideDockIcon,
	mainWindowVisible,
	trayAvailable,
}: MacDockVisibilityInput): boolean {
	if (!trayAvailable) {
		return true;
	}
	if (hideDockIcon !== false) {
		return false;
	}
	return mainWindowVisible;
}
