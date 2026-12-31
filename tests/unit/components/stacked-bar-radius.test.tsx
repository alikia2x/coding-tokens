import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type { ExplorePayload, UsageBucket } from "@shared/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GlobalWindow } from "happy-dom";

const DOM_KEYS = [
	"Event",
	"CustomEvent",
	"MouseEvent",
	"PointerEvent",
	"FocusEvent",
	"KeyboardEvent",
	"UIEvent",
	"InputEvent",
	"CompositionEvent",
	"window",
	"document",
	"navigator",
	"localStorage",
	"HTMLElement",
	"SVGElement",
	"HTMLButtonElement",
	"HTMLInputElement",
	"HTMLFormElement",
	"HTMLAnchorElement",
	"Element",
	"Node",
	"NodeFilter",
	"DocumentFragment",
	"getComputedStyle",
	"ResizeObserver",
	"MutationObserver",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"CSS",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
for (const key of DOM_KEYS) {
	savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
}

const win = new GlobalWindow({ url: "http://localhost/" });
const resizeObserverStub = class {
	private callback: ResizeObserverCallback;
	constructor(callback: ResizeObserverCallback) {
		this.callback = callback;
	}
	observe(target: Element) {
		this.callback(
			[
				{
					target,
					contentRect: {
						width: 640,
						height: 320,
						top: 0,
						left: 0,
						right: 640,
						bottom: 320,
						x: 0,
						y: 0,
						toJSON: () => ({}),
					},
					borderBoxSize: [],
					contentBoxSize: [],
					devicePixelContentBoxSize: [],
				} as unknown as ResizeObserverEntry,
			],
			this as unknown as ResizeObserver,
		);
	}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;

const rafStub = ((cb: FrameRequestCallback) =>
	setTimeout(cb, 0)) as unknown as typeof requestAnimationFrame;
const cafStub = ((id: number) =>
	clearTimeout(id)) as unknown as typeof cancelAnimationFrame;

function applyHappyDomGlobals() {
	globalThis.Event = win.Event as unknown as typeof Event;
	globalThis.CustomEvent = win.CustomEvent as unknown as typeof CustomEvent;
	globalThis.MouseEvent = win.MouseEvent as unknown as typeof MouseEvent;
	globalThis.PointerEvent = win.PointerEvent as unknown as typeof PointerEvent;
	globalThis.FocusEvent = win.FocusEvent as unknown as typeof FocusEvent;
	globalThis.KeyboardEvent =
		win.KeyboardEvent as unknown as typeof KeyboardEvent;
	globalThis.UIEvent = win.UIEvent as unknown as typeof UIEvent;
	globalThis.InputEvent = win.InputEvent as unknown as typeof InputEvent;
	globalThis.CompositionEvent =
		win.CompositionEvent as unknown as typeof CompositionEvent;
	globalThis.window = win as unknown as Window & typeof globalThis;
	globalThis.document = win.document as unknown as Document;
	globalThis.navigator = win.navigator as unknown as Navigator;
	globalThis.localStorage = win.localStorage as unknown as Storage;
	globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
	globalThis.SVGElement = win.SVGElement as unknown as typeof SVGElement;
	globalThis.HTMLButtonElement =
		win.HTMLButtonElement as unknown as typeof HTMLButtonElement;
	globalThis.HTMLInputElement =
		win.HTMLInputElement as unknown as typeof HTMLInputElement;
	globalThis.HTMLFormElement =
		win.HTMLFormElement as unknown as typeof HTMLFormElement;
	globalThis.HTMLAnchorElement =
		win.HTMLAnchorElement as unknown as typeof HTMLAnchorElement;
	globalThis.Element = win.Element as unknown as typeof Element;
	globalThis.Node = win.Node as unknown as typeof Node;
	globalThis.NodeFilter = win.NodeFilter as unknown as typeof NodeFilter;
	globalThis.DocumentFragment =
		win.DocumentFragment as unknown as typeof DocumentFragment;
	(
		globalThis as unknown as {
			getComputedStyle: typeof win.getComputedStyle;
		}
	).getComputedStyle = win.getComputedStyle.bind(win);
	globalThis.ResizeObserver = resizeObserverStub;
	globalThis.MutationObserver =
		win.MutationObserver as unknown as typeof MutationObserver;
	globalThis.requestAnimationFrame = rafStub;
	globalThis.cancelAnimationFrame = cafStub;
	globalThis.CSS =
		(win as unknown as { CSS?: typeof CSS }).CSS ?? ({} as typeof CSS);
	(
		win.HTMLElement.prototype as unknown as {
			getBoundingClientRect: () => DOMRect;
		}
	).getBoundingClientRect = () =>
		({
			width: 640,
			height: 320,
			top: 0,
			left: 0,
			right: 640,
			bottom: 320,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		}) as DOMRect;
}

function restoreHappyDomGlobals() {
	for (const key of DOM_KEYS) {
		const desc = savedDescriptors.get(key);
		if (desc) {
			Object.defineProperty(globalThis, key, desc);
		} else {
			Reflect.deleteProperty(globalThis, key);
		}
	}
}

applyHappyDomGlobals();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router");
const { UsageChart } = await import("~/components/charts/usage-chart");
const { Sparkline } = await import("~/components/charts/sparkline");
const { tokenColors } = await import("~/lib/chart-colors");
const { ExplorePage } = await import("~/pages/explore");
const { SettingsProvider } = await import("~/lib/settings");
const { RangeProvider } = await import("~/lib/range");
const { TooltipProvider } = await import("~/components/ui/tooltip");
const { useAppStore } = await import("~/lib/store");
const { I18nextProvider } = await import("react-i18next");
const { default: i18n } = await import("~/lib/i18n");

const originalFetch = globalThis.fetch;

async function flush(ticks = 6): Promise<void> {
	for (let i = 0; i < ticks; i += 1) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

function countArcs(d: string | null): number {
	if (!d) return 0;
	return (d.match(/A\s+[\d.]+,[\d.]+/g) ?? []).length;
}

function emptyTotals() {
	return {
		inputTokens: 0,
		outputTokens: 0,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		reasoningTokens: 0,
		costUsd: 0,
		requests: 0,
		sessions: 0,
		messages: 0,
		estimatedRequests: 0,
		unpricedRequests: 0,
	};
}

describe("Stacked bar chart corner radius and stack ordering", () => {
	let container: HTMLDivElement;
	let root: ReturnType<typeof createRoot>;

	beforeAll(() => {
		applyHappyDomGlobals();
	});

	beforeEach(() => {
		applyHappyDomGlobals();
		container = document.createElement("div");
		container.style.width = "640px";
		container.style.height = "320px";
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		root.unmount();
		await flush(2);
		container.remove();
		globalThis.fetch = originalFetch;
	});

	afterAll(() => {
		restoreHappyDomGlobals();
	});

	test("UsageChart clips every non-empty token stack with rounded top corners and flat internal seams", async () => {
		const buckets: UsageBucket[] = [
			{
				key: "2026-12-04",
				label: "Dec 4",
				start: Date.UTC(2026, 11, 4),
				end: Date.UTC(2026, 11, 5),
				totals: {
					...emptyTotals(),
					inputTokens: 5000,
					outputTokens: 0,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					requests: 2,
				},
			},
			{
				key: "2026-12-05",
				label: "Dec 5",
				start: Date.UTC(2026, 11, 5),
				end: Date.UTC(2026, 11, 6),
				totals: emptyTotals(),
			},
			{
				key: "2026-12-06",
				label: "Dec 6",
				start: Date.UTC(2026, 11, 6),
				end: Date.UTC(2026, 11, 7),
				totals: {
					...emptyTotals(),
					inputTokens: 4000,
					outputTokens: 2500,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					requests: 3,
				},
			},
			{
				key: "2026-12-07",
				label: "Dec 7",
				start: Date.UTC(2026, 11, 7),
				end: Date.UTC(2026, 11, 8),
				totals: {
					...emptyTotals(),
					inputTokens: 3000,
					outputTokens: 2000,
					cacheReadTokens: 1500,
					cacheWriteTokens: 80,
					requests: 4,
				},
			},
		];

		root.render(
			React.createElement(
				I18nextProvider,
				{ i18n },
				React.createElement(UsageChart, {
					buckets,
					metric: "tokens",
					onMetricChange: () => {},
					unit: "day",
				}),
			),
		);
		await flush(8);

		const clipPaths = Array.from(
			container.querySelectorAll(
				'clipPath[id^="recharts-bar-stack-clip-path-"]',
			),
		);
		expect(clipPaths.length).toBe(3);

		for (const clipPath of clipPaths) {
			const clipShape = clipPath.querySelector("path");
			expect(clipShape).not.toBeNull();
			// Exactly 2 top corner arcs (top-left and top-right), square bottom corners.
			expect(countArcs(clipShape?.getAttribute("d") ?? null)).toBe(2);
		}

		const clipIds = new Set(clipPaths.map((node) => node.getAttribute("id")));
		const barLayers = Array.from(
			container.querySelectorAll(".recharts-bar-rectangle"),
		);
		expect(barLayers.length).toBeGreaterThanOrEqual(7);

		for (const layer of barLayers) {
			const clipAttr = layer.getAttribute("clip-path") ?? "";
			const match = clipAttr.match(/^url\(#(.+)\)$/);
			expect(match).not.toBeNull();
			expect(clipIds.has(match?.[1] ?? "")).toBe(true);

			// Individual bar segments must stay square so internal seams never notch.
			const segmentPath = layer.querySelector("path");
			expect(segmentPath).not.toBeNull();
			expect(countArcs(segmentPath?.getAttribute("d") ?? null)).toBe(0);
		}

		// No SVG gradients: token series bars use flat solid fills directly.
		expect(container.querySelectorAll("linearGradient").length).toBe(0);
		const expectedTokenFills = new Set([
			tokenColors.input,
			tokenColors.output,
			tokenColors.cacheRead,
			tokenColors.cacheWrite,
		]);
		const renderedFills = new Set<string>();
		for (const layer of barLayers) {
			const fill = layer.querySelector("path")?.getAttribute("fill") ?? "";
			expect(fill.startsWith("url(")).toBe(false);
			expect(expectedTokenFills.has(fill)).toBe(true);
			renderedFills.add(fill);
		}
		expect(renderedFills).toEqual(expectedTokenFills);
	});

	test("UsageChart in cost mode renders flat solid bars with rounded tops and zero gradients", async () => {
		const buckets: UsageBucket[] = [
			{
				key: "2026-12-04",
				label: "Dec 4",
				start: Date.UTC(2026, 11, 4),
				end: Date.UTC(2026, 11, 5),
				totals: { ...emptyTotals(), costUsd: 1.25, requests: 2 },
			},
			{
				key: "2026-12-05",
				label: "Dec 5",
				start: Date.UTC(2026, 11, 5),
				end: Date.UTC(2026, 11, 6),
				totals: { ...emptyTotals(), costUsd: 3.5, requests: 4 },
			},
		];

		root.render(
			React.createElement(
				I18nextProvider,
				{ i18n },
				React.createElement(UsageChart, {
					buckets,
					metric: "cost",
					onMetricChange: () => {},
					unit: "day",
				}),
			),
		);
		await flush(8);

		expect(container.querySelectorAll("linearGradient").length).toBe(0);
		const barLayers = Array.from(
			container.querySelectorAll(".recharts-bar-rectangle"),
		);
		expect(barLayers.length).toBe(2);

		for (const layer of barLayers) {
			const path = layer.querySelector("path");
			expect(path).not.toBeNull();
			expect(path?.getAttribute("fill")).toBe("var(--chart-1)");
			expect(countArcs(path?.getAttribute("d") ?? null)).toBe(2);
		}
	});

	test("Sparkline renders a clean line without SVG linearGradient fills", async () => {
		root.render(
			React.createElement(
				I18nextProvider,
				{ i18n },
				React.createElement(Sparkline, {
					values: [1, 4, 2, 5],
				}),
			),
		);
		await flush(4);

		expect(container.querySelectorAll("linearGradient").length).toBe(0);
		expect(container.querySelectorAll("defs").length).toBe(0);
		const paths = Array.from(container.querySelectorAll("path"));
		expect(paths.length).toBe(1);
		expect(paths[0]?.getAttribute("fill")).toBe("none");
		expect(paths[0]?.getAttribute("stroke")).toBe("var(--chart-1)");
	});

	test("ExplorePage stacked bar chart rounds every column top consistently and preserves series stack order across dynamic series updates", async () => {
		const starts = [
			Date.UTC(2026, 11, 4),
			Date.UTC(2026, 11, 5),
			Date.UTC(2026, 11, 6),
		];
		const xLabels = ["2026-12-04", "2026-12-05", "2026-12-06"] as const;
		const makePoints = (values: readonly [number, number, number]) =>
			xLabels.map((label, index) => ({
				key: label,
				label,
				value: values[index] ?? 0,
			}));

		const firstExplore: ExplorePayload = {
			from: starts[0] ?? null,
			until: Date.UTC(2026, 11, 7),
			mode: "time",
			metric: "tokens",
			dimension: "model",
			bucket: "day",
			breakdown: "model",
			xLabels: [...xLabels],
			starts,
			totals: { ...emptyTotals(), inputTokens: 15000, requests: 6 },
			rows: [],
			series: [
				{
					key: "model-alpha",
					label: "Model Alpha",
					totals: { ...emptyTotals(), inputTokens: 9000, requests: 3 },
					points: makePoints([4000, 3000, 2000]),
				},
				{
					key: "__other",
					label: "Other",
					totals: { ...emptyTotals(), inputTokens: 2000, requests: 2 },
					points: makePoints([0, 0, 2000]),
				},
			],
		};

		const secondExplore: ExplorePayload = {
			...firstExplore,
			series: [
				{
					key: "model-beta",
					label: "Model Beta",
					totals: { ...emptyTotals(), inputTokens: 8000, requests: 3 },
					points: makePoints([3000, 2500, 2500]),
				},
				{
					key: "model-gamma",
					label: "Model Gamma",
					totals: { ...emptyTotals(), inputTokens: 5000, requests: 2 },
					points: makePoints([0, 2500, 2500]),
				},
				{
					key: "__other",
					label: "Other",
					totals: { ...emptyTotals(), inputTokens: 1500, requests: 1 },
					points: makePoints([0, 0, 1500]),
				},
			],
		};

		let currentExplore = firstExplore;
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			const json = (body: unknown) =>
				new Response(JSON.stringify(body), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			if (url.includes("/api/explore")) return json(currentExplore);
			if (url.includes("/api/settings")) {
				return json({
					exploreMode: "time",
					exploreMetric: "tokens",
					exploreDimension: "model",
					exploreBreakdown: "model",
					exploreChart: "bar",
				});
			}
			if (url.includes("/api/status")) {
				return json({
					harnesses: [],
					totalSessions: 0,
					totalRecords: 0,
					indexedAt: Date.now(),
				});
			}
			if (url.includes("/api/projects")) return json({ rows: [] });
			if (url.includes("/api/models")) return json({ rows: [] });
			return json({});
		}) as unknown as typeof fetch;

		useAppStore.getState().resetExploreState();
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});

		const tree = React.createElement(
			I18nextProvider,
			{ i18n },
			React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					SettingsProvider,
					null,
					React.createElement(
						TooltipProvider,
						null,
						React.createElement(
							MemoryRouter,
							{
								initialEntries: [
									"/explore?mode=time&metric=tokens&breakdown=model&chart=bar&bucket=day",
								],
							},
							React.createElement(
								RangeProvider,
								null,
								React.createElement(ExplorePage),
							),
						),
					),
				),
			),
		);

		root.render(tree);
		await flush(10);

		const initialClipPaths = Array.from(
			container.querySelectorAll(
				'clipPath[id^="recharts-bar-stack-clip-path-"]',
			),
		);
		expect(initialClipPaths.length).toBe(3);
		for (const clipPath of initialClipPaths) {
			expect(
				countArcs(clipPath.querySelector("path")?.getAttribute("d") ?? null),
			).toBe(2);
		}

		// Replace earlier series while keeping "__other" — "__other" must remain at
		// the top of the stack instead of drifting to the bottom in Recharts state.
		currentExplore = secondExplore;
		await queryClient.invalidateQueries({ queryKey: ["explore"] });
		await flush(12);

		const updatedClipPaths = Array.from(
			container.querySelectorAll(
				'clipPath[id^="recharts-bar-stack-clip-path-"]',
			),
		);
		expect(updatedClipPaths.length).toBe(3);
		for (const clipPath of updatedClipPaths) {
			expect(
				countArcs(clipPath.querySelector("path")?.getAttribute("d") ?? null),
			).toBe(2);
		}

		const barLayers = Array.from(
			container.querySelectorAll(".recharts-bar-rectangle"),
		);
		for (const layer of barLayers) {
			const segmentPath = layer.querySelector("path");
			expect(countArcs(segmentPath?.getAttribute("d") ?? null)).toBe(0);
		}

		// Inspect the 3rd column (index 2), where all three series are non-zero:
		// Model Beta (bottom) -> Model Gamma (middle) -> Other (top, smallest SVG y).
		const thirdColPaths = barLayers
			.filter((layer) =>
				(layer.getAttribute("clip-path") ?? "").endsWith("-2)"),
			)
			.map((layer) => {
				const path = layer.querySelector("path");
				return {
					name: path?.getAttribute("name") ?? "",
					y: Number(path?.getAttribute("y") ?? Number.NaN),
				};
			});
		expect(thirdColPaths.length).toBe(3);
		const byName = new Map(thirdColPaths.map((entry) => [entry.name, entry.y]));
		const otherY = byName.get("Other");
		const gammaY = byName.get("Model Gamma");
		const betaY = byName.get("Model Beta");
		expect(otherY).toBeDefined();
		expect(gammaY).toBeDefined();
		expect(betaY).toBeDefined();
		if (otherY === undefined || gammaY === undefined || betaY === undefined) {
			throw new Error("Expected all three stacked series to render");
		}
		expect(otherY).toBeLessThan(gammaY);
		expect(gammaY).toBeLessThan(betaY);
	});
});
