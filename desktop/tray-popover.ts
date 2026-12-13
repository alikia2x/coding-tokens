import type { QuotaProviderId } from "@shared/types";
import type { Display, WindowOptionsType } from "electrobun/main";
import type { TrayBounds } from "./tray";

export const DEFAULT_POPOVER_WIDTH = 328;
export const DEFAULT_POPOVER_HEIGHT = 460;
const MIN_POPOVER_HEIGHT = 220;
const MAX_POPOVER_HEIGHT = 680;
const MIN_CLAMPED_MAX_HEIGHT = 260;
const POPOVER_EDGE_MARGIN = 8;
const POPOVER_FALLBACK_RIGHT_MARGIN = 12;
const POPOVER_VERTICAL_GAP = 4;
const POPOVER_WORK_AREA_VERTICAL_PADDING = 24;
const SHOW_BLUR_GUARD_MS = 180;
const BLUR_REOPEN_GUARD_MS = 220;

const DEFAULT_FALLBACK_DISPLAY: Display = {
	id: 0,
	bounds: { x: 0, y: 0, width: 1440, height: 900 },
	workArea: { x: 0, y: 28, width: 1440, height: 872 },
	scaleFactor: 1,
	isPrimary: true,
};

export interface PopoverFrame {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface ComputePopoverFrameInput {
	trayBounds: TrayBounds | null | undefined;
	width: number;
	height: number;
	primaryDisplay: Display | null | undefined;
	displays?: readonly Display[] | null;
	isMac?: boolean;
}

export interface PopoverBrowserWindow {
	id: number;
	setFrame(x: number, y: number, width: number, height: number): void;
	setAlwaysOnTop(alwaysOnTop: boolean): void;
	setVisibleOnAllWorkspaces(visibleOnAllWorkspaces: boolean): void;
	show(): void;
	hide(): void;
	activate(): void;
	close(): void;
	on(name: string, handler: (event: unknown) => void): void;
	webview?: {
		executeJavascript?(script: string): void;
	};
}

export interface TrayPopoverControllerOptions {
	url: string;
	createWindow: (options: Partial<WindowOptionsType>) => PopoverBrowserWindow;
	getPrimaryDisplay: () => Display;
	getAllDisplays: () => Display[];
	isMac?: boolean;
	width?: number;
	initialHeight?: number;
	now?: () => number;
}

export interface TrayPopoverToggleInput {
	providerId?: QuotaProviderId | null;
	trayBounds?: TrayBounds | null;
	mainWindowVisible?: boolean;
}

export interface TrayPopoverController {
	toggle(input?: TrayPopoverToggleInput): void;
	resize(height: number): void;
	hide(): void;
	isVisible(): boolean;
	dispose(): void;
}

function isValidRect(rect: TrayBounds | null | undefined): rect is TrayBounds {
	if (!rect) return false;
	return (
		Number.isFinite(rect.x) &&
		Number.isFinite(rect.y) &&
		Number.isFinite(rect.width) &&
		Number.isFinite(rect.height) &&
		rect.width > 0 &&
		rect.height > 0
	);
}

function normalizeDisplay(display: Display | null | undefined): Display {
	if (!display || !isValidRect(display.bounds)) {
		return DEFAULT_FALLBACK_DISPLAY;
	}
	const workArea = isValidRect(display.workArea)
		? display.workArea
		: display.bounds;
	return {
		...display,
		workArea,
	};
}

function findContainingDisplay(
	centerX: number,
	centerY: number | null,
	primary: Display,
	displays?: readonly Display[] | null,
): Display {
	if (!displays || displays.length === 0) {
		return primary;
	}
	if (centerY !== null) {
		for (const candidate of displays) {
			if (!isValidRect(candidate.bounds)) continue;
			const left = candidate.bounds.x;
			const right = candidate.bounds.x + candidate.bounds.width;
			const top = candidate.bounds.y;
			const bottom = candidate.bounds.y + candidate.bounds.height;
			if (
				centerX >= left &&
				centerX <= right &&
				centerY >= top &&
				centerY <= bottom
			) {
				return normalizeDisplay(candidate);
			}
		}
	}
	for (const candidate of displays) {
		if (!isValidRect(candidate.bounds)) continue;
		const left = candidate.bounds.x;
		const right = candidate.bounds.x + candidate.bounds.width;
		if (centerX >= left && centerX <= right) {
			return normalizeDisplay(candidate);
		}
	}
	return primary;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

export function computePopoverFrame(
	input: ComputePopoverFrameInput,
): PopoverFrame {
	const primary = normalizeDisplay(input.primaryDisplay);
	const isMac = input.isMac ?? true;
	const trayBounds = isValidRect(input.trayBounds) ? input.trayBounds : null;
	const display = trayBounds
		? findContainingDisplay(
				trayBounds.x + trayBounds.width / 2,
				trayBounds.y + trayBounds.height / 2,
				primary,
				input.displays,
			)
		: primary;

	const workArea = display.workArea;
	const requestedWidth = Number.isFinite(input.width)
		? input.width
		: DEFAULT_POPOVER_WIDTH;
	const requestedHeight = Number.isFinite(input.height)
		? input.height
		: DEFAULT_POPOVER_HEIGHT;

	const maxAvailableWidth = Math.max(
		200,
		workArea.width - POPOVER_EDGE_MARGIN * 2,
	);
	const width = Math.round(clamp(requestedWidth, 200, maxAvailableWidth));
	const maxHeight = Math.min(
		MAX_POPOVER_HEIGHT,
		Math.max(
			MIN_CLAMPED_MAX_HEIGHT,
			workArea.height - POPOVER_WORK_AREA_VERTICAL_PADDING,
		),
	);
	const height = Math.round(
		clamp(requestedHeight, MIN_POPOVER_HEIGHT, maxHeight),
	);

	const minX = workArea.x + POPOVER_EDGE_MARGIN;
	const maxX = Math.max(
		minX,
		workArea.x + workArea.width - width - POPOVER_EDGE_MARGIN,
	);

	if (!trayBounds) {
		const fallbackX = Math.round(
			clamp(
				workArea.x + workArea.width - width - POPOVER_FALLBACK_RIGHT_MARGIN,
				minX,
				maxX,
			),
		);
		const fallbackY = Math.round(workArea.y + POPOVER_EDGE_MARGIN);
		return {
			x: fallbackX,
			y: fallbackY,
			width,
			height,
		};
	}

	const rawX = Math.round(trayBounds.x + trayBounds.width / 2 - width / 2);
	const x = Math.round(clamp(rawX, minX, maxX));

	let y: number;
	if (isMac) {
		const anchorTopDownY = primary.bounds.height - trayBounds.y;
		y = Math.round(anchorTopDownY + POPOVER_VERTICAL_GAP);
	} else {
		const belowY = Math.round(
			trayBounds.y + trayBounds.height + POPOVER_VERTICAL_GAP,
		);
		const bottomLimit = workArea.y + workArea.height - POPOVER_EDGE_MARGIN;
		if (belowY + height > bottomLimit) {
			y = Math.round(
				Math.max(
					workArea.y + POPOVER_EDGE_MARGIN,
					trayBounds.y - height - POPOVER_VERTICAL_GAP,
				),
			);
		} else {
			y = belowY;
		}
	}

	return { x, y, width, height };
}

function resolvePopoverUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (trimmed.endsWith("/tray-popover")) {
		return trimmed;
	}
	return `${trimmed.replace(/\/+$/, "")}/tray-popover`;
}

export function createTrayPopoverController(
	options: TrayPopoverControllerOptions,
): TrayPopoverController {
	const isMac = options.isMac ?? process.platform === "darwin";
	const now = options.now ?? (() => Date.now());
	const width = options.width ?? DEFAULT_POPOVER_WIDTH;
	const initialHeight = options.initialHeight ?? DEFAULT_POPOVER_HEIGHT;
	const popoverUrl = resolvePopoverUrl(options.url);

	let win: PopoverBrowserWindow | null = null;
	let visible = false;
	let disposed = false;
	let lastShownAt = 0;
	let lastBlurAt = 0;
	let lastProviderId: QuotaProviderId | null = null;
	let lastTrayBounds: TrayBounds | null = null;
	let currentFrame: PopoverFrame = {
		x: 0,
		y: 0,
		width,
		height: initialHeight,
	};

	const readDisplays = (): {
		primaryDisplay: Display | null;
		displays: Display[];
	} => {
		let primaryDisplay: Display | null = null;
		let displays: Display[] = [];
		try {
			primaryDisplay = options.getPrimaryDisplay();
		} catch {
			primaryDisplay = null;
		}
		try {
			displays = options.getAllDisplays();
		} catch {
			displays = [];
		}
		return { primaryDisplay, displays };
	};

	const hideWindow = () => {
		if (!win) {
			visible = false;
			return;
		}
		visible = false;
		try {
			win.hide();
		} catch {}
	};

	const ensureWindow = (): PopoverBrowserWindow | null => {
		if (disposed) return null;
		if (win) return win;
		try {
			const created = options.createWindow({
				title: "Coding Tokens Quotas",
				url: popoverUrl,
				frame: {
					x: currentFrame.x,
					y: currentFrame.y,
					width: currentFrame.width,
					height: currentFrame.height,
				},
				titleBarStyle: "hidden",
				transparent: true,
				hidden: true,
				activate: false,
				styleMask: {
					Borderless: true,
					Titled: false,
					Closable: false,
					Miniaturizable: false,
					Resizable: false,
					FullSizeContentView: true,
				},
			});
			created.setAlwaysOnTop(true);
			created.setVisibleOnAllWorkspaces(true);
			created.on("blur", () => {
				if (disposed || !visible) return;
				const nowMs = now();
				if (nowMs - lastShownAt < SHOW_BLUR_GUARD_MS) {
					return;
				}
				lastBlurAt = nowMs;
				hideWindow();
			});
			win = created;
			return created;
		} catch (error) {
			console.error("Failed to create tray popover window", error);
			return null;
		}
	};

	// Pre-create hidden window at startup so first tray click is immediate.
	ensureWindow();

	const toggle = (input: TrayPopoverToggleInput = {}) => {
		if (disposed) return;
		const instance = ensureWindow();
		if (!instance) return;

		const providerId = input.providerId ?? null;
		const trayBounds = input.trayBounds ?? null;
		const nowMs = now();

		if (visible && providerId === lastProviderId) {
			hideWindow();
			return;
		}

		if (
			lastBlurAt > 0 &&
			nowMs - lastBlurAt < BLUR_REOPEN_GUARD_MS &&
			providerId === lastProviderId
		) {
			return;
		}

		const { primaryDisplay, displays } = readDisplays();
		const frame = computePopoverFrame({
			trayBounds,
			width: currentFrame.width,
			height: currentFrame.height,
			primaryDisplay,
			displays,
			isMac,
		});
		currentFrame = frame;
		lastTrayBounds = trayBounds;
		lastProviderId = providerId;

		try {
			instance.setFrame(frame.x, frame.y, frame.width, frame.height);
		} catch {}

		try {
			const detail: {
				providerId: QuotaProviderId | null;
				mainWindowVisible?: boolean;
			} = { providerId };
			if (typeof input.mainWindowVisible === "boolean") {
				detail.mainWindowVisible = input.mainWindowVisible;
			}
			const detailJson = JSON.stringify(detail);
			instance.webview?.executeJavascript?.(
				`window.dispatchEvent(new CustomEvent("coding-tokens:popover-open", { detail: ${detailJson} }));`,
			);
		} catch {}

		visible = true;
		lastShownAt = nowMs;
		try {
			instance.show();
			instance.activate();
		} catch {}
	};

	const resize = (height: number) => {
		if (disposed || !Number.isFinite(height)) return;
		const { primaryDisplay, displays } = readDisplays();
		const computed = computePopoverFrame({
			trayBounds: lastTrayBounds,
			width: currentFrame.width,
			height,
			primaryDisplay,
			displays,
			isMac,
		});
		if (
			computed.height === currentFrame.height &&
			computed.y === currentFrame.y &&
			computed.x === currentFrame.x
		) {
			return;
		}
		currentFrame = computed;
		if (win && visible) {
			try {
				win.setFrame(
					currentFrame.x,
					currentFrame.y,
					currentFrame.width,
					currentFrame.height,
				);
			} catch {}
		}
	};

	const hide = () => {
		if (!visible) return;
		hideWindow();
	};

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		visible = false;
		const current = win;
		win = null;
		if (current) {
			try {
				current.close();
			} catch {}
		}
	};

	return {
		toggle,
		resize,
		hide,
		isVisible: () => visible,
		dispose,
	};
}
