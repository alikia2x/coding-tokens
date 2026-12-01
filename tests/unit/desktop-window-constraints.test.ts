import { afterEach, describe, expect, test } from "bun:test";
import {
	applyMacOSWindowMinSize,
	attachWindowMinSizeGuard,
	computeClampedWindowSize,
	DEFAULT_MIN_WINDOW_SIZE,
	type MinSizeGuardWindow,
	type WindowSize,
} from "../../desktop/window-constraints";

const originalPlatform = process.platform;

function setMockPlatform(platform: NodeJS.Platform) {
	Object.defineProperty(process, "platform", {
		value: platform,
		configurable: true,
	});
}

afterEach(() => {
	setMockPlatform(originalPlatform);
});

function createMockWindow(options?: {
	ptr?: number | bigint | null;
	initialSize?: WindowSize;
	emitOnSetSize?: boolean;
	echoUndersizedOnSetSize?: WindowSize;
	throwOnGetSize?: boolean;
}) {
	let currentSize: WindowSize = options?.initialSize ?? {
		width: 1360,
		height: 900,
	};
	const listeners = new Map<string, Array<(event: unknown) => void>>();
	const setSizeCalls: WindowSize[] = [];

	const emit = (name: string, event: unknown) => {
		for (const handler of listeners.get(name) ?? []) {
			handler(event);
		}
	};

	const win: MinSizeGuardWindow = {
		ptr: options?.ptr ?? null,
		on: (name, handler) => {
			const existing = listeners.get(name) ?? [];
			existing.push(handler);
			listeners.set(name, existing);
		},
		setSize: (width, height) => {
			setSizeCalls.push({ width, height });
			currentSize = { width, height };
			if (options?.echoUndersizedOnSetSize) {
				emit("resize", { data: options.echoUndersizedOnSetSize });
				return;
			}
			if (options?.emitOnSetSize) {
				emit("resize", { data: { width, height } });
			}
		},
		getSize: () => {
			if (options?.throwOnGetSize) {
				throw new Error("window not ready");
			}
			return currentSize;
		},
	};

	return {
		win,
		emit,
		setSizeCalls,
		getCurrentSize: () => currentSize,
	};
}

describe("computeClampedWindowSize", () => {
	test("returns null when dimensions already satisfy default minimum size", () => {
		expect(DEFAULT_MIN_WINDOW_SIZE).toEqual({ width: 920, height: 620 });
		expect(computeClampedWindowSize(920, 620)).toBeNull();
		expect(computeClampedWindowSize(1360, 900)).toBeNull();
	});

	test("clamps undersized width, height, or both while preserving larger dimension", () => {
		expect(computeClampedWindowSize(800, 700)).toEqual({
			width: 920,
			height: 700,
		});
		expect(computeClampedWindowSize(1200, 500)).toEqual({
			width: 1200,
			height: 620,
		});
		expect(computeClampedWindowSize(640, 480)).toEqual({
			width: 920,
			height: 620,
		});
		expect(
			computeClampedWindowSize(400, 300, { width: 500, height: 400 }),
		).toEqual({ width: 500, height: 400 });
	});

	test("returns null for non-finite sizes", () => {
		expect(computeClampedWindowSize(Number.NaN, 500)).toBeNull();
		expect(computeClampedWindowSize(500, Number.POSITIVE_INFINITY)).toBeNull();
	});
});

describe("applyMacOSWindowMinSize", () => {
	test("returns false for zero, nullish, or invalid pointers", () => {
		expect(applyMacOSWindowMinSize(0)).toBe(false);
		expect(applyMacOSWindowMinSize(0n)).toBe(false);
		expect(applyMacOSWindowMinSize(Number.NaN)).toBe(false);
	});

	test("returns false cleanly on non-macOS platforms", () => {
		setMockPlatform("linux");
		expect(applyMacOSWindowMinSize(0x1234)).toBe(false);

		setMockPlatform("win32");
		expect(applyMacOSWindowMinSize(0x1234n)).toBe(false);
	});

	test("returns false for negative or non-finite minimum sizes", () => {
		expect(applyMacOSWindowMinSize(0x1234, { width: -1, height: 620 })).toBe(
			false,
		);
		expect(
			applyMacOSWindowMinSize(0x1234, { width: 920, height: Number.NaN }),
		).toBe(false);
	});
});

describe("attachWindowMinSizeGuard", () => {
	test("handles missing ptr and non-macOS fallback cleanly", () => {
		const missingPtrWindow = createMockWindow({ ptr: null });
		expect(attachWindowMinSizeGuard(missingPtrWindow.win)).toBe(false);
		expect(missingPtrWindow.setSizeCalls).toEqual([]);

		setMockPlatform("linux");
		const nonMacWindow = createMockWindow({ ptr: 0x1000 });
		expect(attachWindowMinSizeGuard(nonMacWindow.win)).toBe(false);
	});

	test("clamps undersized initial getSize and ignores getSize errors", () => {
		const undersized = createMockWindow({
			initialSize: { width: 700, height: 500 },
		});
		attachWindowMinSizeGuard(undersized.win);
		expect(undersized.setSizeCalls).toEqual([{ width: 920, height: 620 }]);
		expect(undersized.getCurrentSize()).toEqual({ width: 920, height: 620 });

		const throwing = createMockWindow({ throwOnGetSize: true });
		expect(() => attachWindowMinSizeGuard(throwing.win)).not.toThrow();
		expect(throwing.setSizeCalls).toEqual([]);
	});

	test("never drops rapid shrink bursts below 920 x 620 and always converges", () => {
		const mock = createMockWindow({ emitOnSetSize: true });
		attachWindowMinSizeGuard(mock.win, DEFAULT_MIN_WINDOW_SIZE);

		const burst: WindowSize[] = [
			{ width: 900, height: 650 },
			{ width: 850, height: 615 },
			{ width: 800, height: 580 },
			{ width: 740, height: 540 },
			{ width: 680, height: 490 },
			{ width: 600, height: 420 },
		];

		for (const size of burst) {
			mock.emit("resize", { data: size });
		}

		expect(mock.setSizeCalls).toEqual([
			{ width: 920, height: 650 },
			{ width: 920, height: 620 },
			{ width: 920, height: 620 },
			{ width: 920, height: 620 },
			{ width: 920, height: 620 },
			{ width: 920, height: 620 },
		]);
		expect(mock.getCurrentSize().width).toBeGreaterThanOrEqual(920);
		expect(mock.getCurrentSize().height).toBeGreaterThanOrEqual(620);
	});

	test("suppresses immediate re-entrant echo of the same clamped target without blocking subsequent shrinks", () => {
		const mock = createMockWindow({
			echoUndersizedOnSetSize: { width: 700, height: 500 },
		});
		attachWindowMinSizeGuard(mock.win, DEFAULT_MIN_WINDOW_SIZE);

		mock.emit("resize", { data: { width: 800, height: 600 } });
		mock.emit("resize", { data: { width: 750, height: 550 } });

		expect(mock.setSizeCalls).toEqual([
			{ width: 920, height: 620 },
			{ width: 920, height: 620 },
		]);
		expect(mock.getCurrentSize()).toEqual({ width: 920, height: 620 });
	});

	test("ignores malformed events and valid sizes >= minimum", () => {
		const mock = createMockWindow();
		attachWindowMinSizeGuard(mock.win, DEFAULT_MIN_WINDOW_SIZE);

		mock.emit("resize", undefined);
		mock.emit("resize", {});
		mock.emit("resize", { data: { width: "920", height: 620 } });
		mock.emit("resize", { data: { width: 920, height: 620 } });
		mock.emit("resize", { data: { width: 1440, height: 960 } });

		expect(mock.setSizeCalls).toEqual([]);
	});
});
