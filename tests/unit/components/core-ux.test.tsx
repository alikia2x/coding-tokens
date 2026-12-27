import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type { StatusPayload } from "@shared/types";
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
	"Element",
	"HTMLElement",
	"HTMLButtonElement",
	"HTMLInputElement",
	"Node",
	"NodeFilter",
	"DocumentFragment",
	"window",
	"document",
	"navigator",
	"localStorage",
	"getComputedStyle",
	"ResizeObserver",
	"MutationObserver",
	"requestAnimationFrame",
	"cancelAnimationFrame",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
for (const key of DOM_KEYS) {
	savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
}

const win = new GlobalWindow({ url: "http://localhost/" });
const resizeObserverStub = class {
	observe() {}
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
	globalThis.Element = win.Element as unknown as typeof Element;
	globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
	globalThis.HTMLButtonElement =
		win.HTMLButtonElement as unknown as typeof HTMLButtonElement;
	globalThis.HTMLInputElement =
		win.HTMLInputElement as unknown as typeof HTMLInputElement;
	globalThis.Node = win.Node as unknown as typeof Node;
	globalThis.NodeFilter = win.NodeFilter as unknown as typeof NodeFilter;
	globalThis.DocumentFragment =
		win.DocumentFragment as unknown as typeof DocumentFragment;
	globalThis.window = win as unknown as Window & typeof globalThis;
	globalThis.document = win.document as unknown as Document;
	globalThis.navigator = win.navigator as unknown as Navigator;
	globalThis.localStorage = win.localStorage as unknown as Storage;
	Object.defineProperty(globalThis.navigator, "language", {
		value: "en-US",
		configurable: true,
	});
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
const ReactDOM = await import("react-dom/client");
type Root = import("react-dom/client").Root;
const { BrowserRouter, MemoryRouter, useNavigate } = await import(
	"react-router"
);
const { QueryClient, QueryClientProvider } = await import(
	"@tanstack/react-query"
);
const { AppShell } = await import("~/components/app-shell");
const { useAppShortcuts } = await import("~/lib/use-app-shortcuts");
const { ScrollArea } = await import("~/components/ui/scroll-area");
type ScrollAreaHandle = import("~/components/ui/scroll-area").ScrollAreaHandle;
const { TopModels } = await import("~/components/charts/top-models");
const { TooltipProvider } = await import("~/components/ui/tooltip");
const { RangeProvider } = await import("~/lib/range");
const { SettingsProvider } = await import("~/lib/settings");
const { ThemeProvider } = await import("~/lib/theme");

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function click(element: Element | null | undefined) {
	if (!element) throw new Error("Element not found for click");
	element.dispatchEvent(
		new win.MouseEvent("click", {
			bubbles: true,
			cancelable: true,
		}) as unknown as Event,
	);
}

function dblclick(element: Element | null | undefined) {
	if (!element) throw new Error("Element not found for dblclick");
	element.dispatchEvent(
		new win.MouseEvent("dblclick", {
			bubbles: true,
			cancelable: true,
			button: 0,
		}) as unknown as Event,
	);
}

function makeStatus(desktopPlatform?: string): StatusPayload {
	return {
		ready: true,
		indexing: false,
		phase: "Ready",
		progress: { completed: 5, total: 5 },
		indexedAt: 1000,
		durationMs: 10,
		error: null,
		desktopPlatform,
		totals: { sessions: 0, records: 0 },
		harnesses: [],
		warnings: [],
	};
}

describe("Core UX infrastructure regressions", () => {
	let container: HTMLDivElement;
	let root: Root;
	const originalFetch = globalThis.fetch;

	beforeAll(() => {
		applyHappyDomGlobals();
	});

	afterAll(async () => {
		await sleep(30);
		restoreHappyDomGlobals();
		await win.close();
	});

	beforeEach(() => {
		win.localStorage.clear();
		document.body.innerHTML = "";
		container = document.createElement("div");
		document.body.appendChild(container);
		root = ReactDOM.createRoot(container);
	});

	afterEach(async () => {
		root.unmount();
		await sleep(10);
		document.body.innerHTML = "";
		globalThis.fetch = originalFetch;
	});

	function createClient() {
		return new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
	}

	test("AppShell renders unified full-width header, fixed AppRail toggle, sheet frame, and titlebar double-click maximize", async () => {
		const maximizeCalls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/window/toggle-maximize")) {
				maximizeCalls.push(url);
				return new Response(JSON.stringify({ ok: true, supported: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as typeof fetch;

		const queryClient = createClient();
		root.render(
			React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					ThemeProvider,
					null,
					React.createElement(
						SettingsProvider,
						null,
						React.createElement(
							TooltipProvider,
							null,
							React.createElement(
								MemoryRouter,
								{ initialEntries: ["/"] },
								React.createElement(
									RangeProvider,
									null,
									React.createElement(AppShell, {
										status: makeStatus("darwin"),
										children: React.createElement("div", null, "Page body"),
									}),
								),
							),
						),
					),
				),
			),
		);
		await sleep(50);

		const rail = container.querySelector("aside[aria-label='Primary']");
		const header = container.querySelector("header");
		const frame = container.querySelector("[data-app-frame]");
		const sheet = container.querySelector("[data-app-sheet]");
		const headerToggle = header?.querySelector(
			"button[aria-label='Toggle navigation']",
		);

		expect(rail?.className).toContain("w-[192px]");
		expect(rail?.className).not.toContain("border-r");
		expect(header?.className).toContain("h-[40px]");
		expect(header?.className).toContain("bg-rail");
		expect(header?.className).toContain("pl-[86px]");
		expect(header?.className).toContain("electrobun-webkit-app-region-drag");
		expect(headerToggle).not.toBeNull();
		expect(headerToggle?.getAttribute("aria-expanded")).toBe("true");
		expect(
			rail?.querySelector("button[aria-label='Toggle navigation']"),
		).toBeNull();
		expect(frame?.className).toContain("md:pl-0");
		expect(sheet?.className).toContain("md:rounded-xl");
		expect(sheet?.className).toContain("md:border");

		// Double-clicking header drag region triggers toggle-maximize
		dblclick(header);
		await sleep(20);
		expect(maximizeCalls.length).toBe(1);

		// Double-clicking empty space inside #app-topbar-left also triggers toggle-maximize and allows drag
		const topbarLeft = header?.querySelector("#app-topbar-left");
		expect(topbarLeft?.className).not.toContain("no-drag");
		dblclick(topbarLeft);
		await sleep(20);
		expect(maximizeCalls.length).toBe(2);

		// Non-interactive container gaps inside #app-topbar-right are draggable and double-click maximize
		const topbarRight = header?.querySelector("#app-topbar-right");
		expect(topbarRight?.className).not.toContain("no-drag");
		dblclick(topbarRight);
		await sleep(20);
		expect(maximizeCalls.length).toBe(3);

		// Rapid second click with minor jitter triggers toggle-maximize once and suppresses duplicate dblclick
		let bubbledSecondMouseDown = false;
		const onDocMouseDown = (ev: Event) => {
			if ((ev as MouseEvent).detail === 2) bubbledSecondMouseDown = true;
		};
		document.addEventListener("mousedown", onDocMouseDown);
		topbarLeft?.dispatchEvent(
			new win.MouseEvent("mousedown", {
				bubbles: true,
				cancelable: true,
				button: 0,
				detail: 1,
				screenX: 200,
				screenY: 20,
			}) as unknown as Event,
		);
		topbarLeft?.dispatchEvent(
			new win.MouseEvent("mouseup", {
				bubbles: true,
				cancelable: true,
				button: 0,
				detail: 1,
				screenX: 201,
				screenY: 21,
			}) as unknown as Event,
		);
		topbarLeft?.dispatchEvent(
			new win.MouseEvent("mousedown", {
				bubbles: true,
				cancelable: true,
				button: 0,
				detail: 2,
				screenX: 202,
				screenY: 20,
			}) as unknown as Event,
		);
		topbarLeft?.dispatchEvent(
			new win.MouseEvent("mouseup", {
				bubbles: true,
				cancelable: true,
				button: 0,
				detail: 2,
				screenX: 202,
				screenY: 20,
			}) as unknown as Event,
		);
		dblclick(topbarLeft);
		document.removeEventListener("mousedown", onDocMouseDown);
		await sleep(20);
		expect(bubbledSecondMouseDown).toBe(false);
		expect(maximizeCalls.length).toBe(4);

		// Double-clicking the fixed toggle button or range picker trigger does NOT trigger toggle-maximize
		dblclick(headerToggle);
		dblclick(header?.querySelector("[data-range-picker]"));
		await sleep(20);
		expect(maximizeCalls.length).toBe(4);

		// Clicking fixed header toggle collapses rail cleanly and adds balanced left frame inset
		click(headerToggle);
		await sleep(30);

		expect(rail?.className).toContain("w-0");
		expect(rail?.className).toContain("opacity-0");
		expect(header?.className).toContain("pl-[86px]");
		expect(headerToggle?.getAttribute("aria-expanded")).toBe("false");
		expect(frame?.className).toContain("md:pl-2");
		expect(sheet?.className).toContain("md:rounded-xl");

		// Clicking fixed header toggle expands rail back
		click(headerToggle);
		await sleep(30);
		expect(rail?.className).toContain("w-[192px]");
		expect(headerToggle?.getAttribute("aria-expanded")).toBe("true");
		expect(frame?.className).toContain("md:pl-0");
	});

	test("AppShell renders global Back/Forward buttons synced with browser history", async () => {
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			})) as unknown as typeof fetch;

		win.history.replaceState({ idx: 0 }, "", "/");
		let navFn: ((to: string) => void) | null = null;
		function NavProbe() {
			const navigate = useNavigate();
			useAppShortcuts();
			navFn = (to: string) => navigate(to);
			return React.createElement("div", null, "Probe");
		}

		const queryClient = createClient();
		root.render(
			React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					ThemeProvider,
					null,
					React.createElement(
						SettingsProvider,
						null,
						React.createElement(
							TooltipProvider,
							null,
							React.createElement(
								BrowserRouter,
								null,
								React.createElement(
									RangeProvider,
									null,
									React.createElement(AppShell, {
										status: makeStatus("darwin"),
										children: React.createElement(NavProbe),
									}),
								),
							),
						),
					),
				),
			),
		);
		await sleep(50);

		const backBtn = container.querySelector(
			"button[aria-label='Back']",
		) as HTMLButtonElement | null;
		const forwardBtn = container.querySelector(
			"button[aria-label='Forward']",
		) as HTMLButtonElement | null;
		expect(backBtn?.disabled).toBe(true);
		expect(forwardBtn?.disabled).toBe(true);

		(navFn as ((to: string) => void) | null)?.("/projects");
		await sleep(40);
		expect(win.location.pathname).toBe("/projects");
		expect(backBtn?.disabled).toBe(false);
		expect(forwardBtn?.disabled).toBe(true);

		click(backBtn);
		await sleep(50);
		expect(win.location.pathname).toBe("/");
		expect(backBtn?.disabled).toBe(true);
		expect(forwardBtn?.disabled).toBe(false);

		click(forwardBtn);
		await sleep(50);
		expect(win.location.pathname).toBe("/projects");
		expect(backBtn?.disabled).toBe(false);
		expect(forwardBtn?.disabled).toBe(true);

		// Keyboard shortcuts: Cmd+[ navigates back, Alt+ArrowRight navigates forward
		win.dispatchEvent(
			new win.KeyboardEvent("keydown", {
				key: "[",
				metaKey: true,
				bubbles: true,
				cancelable: true,
			}),
		);
		await sleep(50);
		expect(win.location.pathname).toBe("/");
		expect(backBtn?.disabled).toBe(true);
		expect(forwardBtn?.disabled).toBe(false);

		win.dispatchEvent(
			new win.KeyboardEvent("keydown", {
				key: "ArrowRight",
				altKey: true,
				bubbles: true,
				cancelable: true,
			}),
		);
		await sleep(50);
		expect(win.location.pathname).toBe("/projects");
		expect(backBtn?.disabled).toBe(false);
		expect(forwardBtn?.disabled).toBe(true);
	});

	test("AppShell defaults AppRail to collapsed w-0 on detail route and restores on click", async () => {
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			})) as unknown as typeof fetch;

		const queryClient = createClient();
		root.render(
			React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					ThemeProvider,
					null,
					React.createElement(
						SettingsProvider,
						null,
						React.createElement(
							TooltipProvider,
							null,
							React.createElement(
								MemoryRouter,
								{ initialEntries: ["/sessions/codex/s-1"] },
								React.createElement(
									RangeProvider,
									null,
									React.createElement(AppShell, {
										status: makeStatus("darwin"),
										children: React.createElement("div", null, "Detail body"),
									}),
								),
							),
						),
					),
				),
			),
		);
		await sleep(50);

		const rail = container.querySelector("aside[aria-label='Primary']");
		const header = container.querySelector("header");
		const frame = container.querySelector("[data-app-frame]");
		expect(rail?.className).toContain("w-0");
		expect(header?.className).toContain("pl-[86px]");
		expect(frame?.className).toContain("md:pl-2");

		const headerToggle = header?.querySelector(
			"button[aria-label='Toggle navigation']",
		);
		expect(headerToggle).not.toBeNull();
		expect(headerToggle?.getAttribute("aria-expanded")).toBe("false");
		click(headerToggle);
		await sleep(30);
		expect(rail?.className).toContain("w-[192px]");
		expect(headerToggle?.getAttribute("aria-expanded")).toBe("true");
		expect(frame?.className).toContain("md:pl-0");
	});

	test("ScrollArea renders synchronous native overflow container with viewport handle", async () => {
		const handleRef: { current: ScrollAreaHandle | null } = { current: null };

		root.render(
			React.createElement(
				ScrollArea,
				{
					ref: handleRef,
					overflow: "y",
					className: "max-h-40",
					contentClassName: "p-2",
				},
				React.createElement("div", null, "Scrollable content"),
			),
		);
		await sleep(20);

		const el = container.querySelector("[data-slot='scroll-area']");
		expect(el).not.toBeNull();
		expect(el?.className).toContain("overflow-x-hidden");
		expect(el?.className).toContain("overflow-y-auto");
		expect(el?.className).toContain("max-h-40");
		expect(handleRef.current?.getViewport()).toBe(el as HTMLElement);
		expect(handleRef.current?.getElement()).toBe(el as HTMLElement);
	});

	test("TopModels omits model brand icon SVGs", async () => {
		const queryClient = createClient();
		root.render(
			React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					SettingsProvider,
					null,
					React.createElement(
						MemoryRouter,
						{ initialEntries: ["/"] },
						React.createElement(
							RangeProvider,
							null,
							React.createElement(TopModels, {
								rows: [
									{
										key: "gpt-5",
										label: "gpt-5",
										totals: {
											sessions: 1,
											messages: 2,
											requests: 3,
											inputTokens: 1000,
											outputTokens: 500,
											cacheReadTokens: 0,
											cacheWriteTokens: 0,
											reasoningTokens: 0,
											costUsd: 1.5,
											estimatedRequests: 0,
											unpricedRequests: 0,
										},
									},
								],
							}),
						),
					),
				),
			),
		);
		await sleep(30);

		expect(container.textContent).toContain("gpt-5");
		expect(container.querySelectorAll("svg").length).toBe(0);
	});
});
