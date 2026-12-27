export const DEFAULT_PAGE_ZOOM = 1;
export const MIN_PAGE_ZOOM = 0.5;
export const MAX_PAGE_ZOOM = 3;

export const PAGE_ZOOM_LEVELS = [
	0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.33, 1.5, 1.75, 2, 2.5, 3,
] as const;

export type PageZoomAction = "in" | "out" | "reset" | "set";

export function clampPageZoom(value: number): number {
	if (!Number.isFinite(value)) return DEFAULT_PAGE_ZOOM;
	const clamped = Math.min(MAX_PAGE_ZOOM, Math.max(MIN_PAGE_ZOOM, value));
	return Math.round(clamped * 100) / 100;
}

export function stepPageZoom(
	current: number,
	action: PageZoomAction,
	target?: number,
): number {
	if (action === "reset") return DEFAULT_PAGE_ZOOM;
	if (action === "set") {
		return clampPageZoom(target ?? current);
	}
	const base = clampPageZoom(current);
	const epsilon = 0.005;
	if (action === "in") {
		for (const level of PAGE_ZOOM_LEVELS) {
			if (level > base + epsilon) return level;
		}
		return MAX_PAGE_ZOOM;
	}
	for (let i = PAGE_ZOOM_LEVELS.length - 1; i >= 0; i--) {
		const level = PAGE_ZOOM_LEVELS[i];
		if (level !== undefined && level < base - epsilon) return level;
	}
	return MIN_PAGE_ZOOM;
}
