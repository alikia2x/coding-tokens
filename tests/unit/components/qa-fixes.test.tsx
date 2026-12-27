import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
	AppSettings,
	DetailItem,
	ExplorePayload,
	ModelReportPayload,
	OverviewPayload,
	StatusPayload,
} from "@shared/types";
import { DEFAULT_SETTINGS } from "@shared/types";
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
	"HTMLElement",
	"HTMLButtonElement",
	"HTMLInputElement",
	"HTMLFormElement",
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

const win = new GlobalWindow();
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
	globalThis.CompositionEvent =
		win.CompositionEvent as unknown as typeof CompositionEvent;
	globalThis.window = win as unknown as Window & typeof globalThis;
	globalThis.document = win.document as unknown as Document;
	globalThis.navigator = win.navigator as unknown as Navigator;
	Object.defineProperty(globalThis.navigator, "language", {
		value: "en-US",
		configurable: true,
	});
	globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
	globalThis.HTMLButtonElement =
		win.HTMLButtonElement as unknown as typeof HTMLButtonElement;
	globalThis.HTMLInputElement =
		win.HTMLInputElement as unknown as typeof HTMLInputElement;
	globalThis.HTMLFormElement =
		win.HTMLFormElement as unknown as typeof HTMLFormElement;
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
	Element.prototype.scrollIntoView = () => {};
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
const { MemoryRouter, Route, Routes, useLocation } = await import(
	"react-router"
);
const { QueryClient, QueryClientProvider } = await import(
	"@tanstack/react-query"
);
const { App } = await import("~/app");
const { AppShell } = await import("~/components/app-shell");
const { CodeViewer } = await import("~/components/code/code-viewer");
const { DiffViewer } = await import("~/components/code/diff-viewer");
const { KeyboardShortcutsDialog } = await import(
	"~/components/keyboard-shortcuts-dialog"
);
const { ChatMarkdown } = await import("~/components/markdown/chat-markdown");
const { TimeRangePicker } = await import("~/components/time-range-picker");
const { TooltipProvider } = await import("~/components/ui/tooltip");
const { RangeProvider } = await import("~/lib/range");
const { SettingsProvider } = await import("~/lib/settings");
const { useAppStore } = await import("~/lib/store");
const { ThemeProvider } = await import("~/lib/theme");
const { useAppShortcuts } = await import("~/lib/use-app-shortcuts");
const { ExplorePage } = await import("~/pages/explore");
const { ModelsPage } = await import("~/pages/models");
const { OverviewPage } = await import("~/pages/overview");
const { SessionDetailPage } = await import("~/pages/session-detail");
const { SettingsPage } = await import("~/pages/settings");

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

function setInputValue(input: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(
		win.HTMLInputElement.prototype,
		"value",
	)?.set;
	setter?.call(input, value);
	input.dispatchEvent(
		new win.Event("input", { bubbles: true }) as unknown as Event,
	);
}

function pressKey(
	target: EventTarget,
	key: string,
	options: { metaKey?: boolean; shiftKey?: boolean; ctrlKey?: boolean } = {},
) {
	target.dispatchEvent(
		new win.KeyboardEvent("keydown", {
			key,
			bubbles: true,
			cancelable: true,
			metaKey: options.metaKey ?? false,
			shiftKey: options.shiftKey ?? false,
			ctrlKey: options.ctrlKey ?? false,
		}) as unknown as Event,
	);
}

function makeStatus(overrides: Partial<StatusPayload> = {}): StatusPayload {
	return {
		ready: true,
		indexing: false,
		syncState: "idle",
		canCancel: false,
		phase: "Ready",
		progress: { completed: 5, total: 5 },
		indexedAt: 1000,
		durationMs: 10,
		error: null,
		totals: { sessions: 2, records: 4 },
		harnesses: [
			{
				harness: "codex",
				label: "Codex",
				available: true,
				sessions: 2,
				records: 4,
				paths: [],
				warnings: [],
			},
		],
		warnings: [],
		pricing: {
			state: "fresh",
			fetchedAt: 1000,
			modelCount: 10,
			lastError: null,
			fetching: false,
			unpricedModels: 0,
			customRuleCount: 0,
		},
		...overrides,
	};
}

function makePricingPayload() {
	return {
		status: {
			state: "fresh" as const,
			endpoint: "https://models.dev/api.json",
			cachePath: "",
			autoFetch: true,
			cacheTtlHours: 24,
			fetchedAt: 1000,
			expiresAt: 2000,
			modelCount: 10,
			providerCount: 2,
			lastError: null,
			fetching: false,
			history: [],
			summary: {
				activeModels: 1,
				customModels: 0,
				catalogModels: 1,
				recordedOnlyModels: 0,
				fallbackModels: 0,
				unpricedModels: 0,
				unpricedRequests: 0,
			},
		},
		settings: {
			autoFetch: true,
			endpoint: "https://models.dev/api.json",
			cacheTtlHours: 24,
			customRules: {},
		},
	};
}

function makeTotals(costUsd = 1.25) {
	return {
		inputTokens: 1000,
		outputTokens: 500,
		cacheReadTokens: 200,
		cacheWriteTokens: 0,
		reasoningTokens: 100,
		costUsd,
		requests: 4,
		sessions: 2,
		messages: 6,
		unpricedRequests: 0,
		estimatedRequests: 0,
	};
}

describe("QA Review Regression & Wiring Suite", () => {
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
		useAppStore.getState().resetAll();
		window.localStorage.clear();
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

	test("AppShell mounts CommandSearchDialog once, toggles cleanly with Cmd+K, and toggles nav with Cmd+B", async () => {
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/search")) {
				return new Response(
					JSON.stringify({
						sessions: [],
						projects: [],
						models: [],
						harnesses: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify(DEFAULT_SETTINGS), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as typeof fetch;

		function Host() {
			const shortcuts = useAppShortcuts();
			return React.createElement(AppShell, {
				status: makeStatus(),
				children: React.createElement(
					React.Fragment,
					null,
					React.createElement("div", null, "Body"),
					React.createElement(KeyboardShortcutsDialog, {
						open: shortcuts.helpOpen,
						onOpenChange: shortcuts.setHelpOpen,
					}),
				),
			});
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
								MemoryRouter,
								{ initialEntries: ["/settings"] },
								React.createElement(
									RangeProvider,
									null,
									React.createElement(Host),
								),
							),
						),
					),
				),
			),
		);
		await sleep(50);

		// Toggle nav with Cmd+B on /settings
		const aside = container.querySelector("aside[aria-label='Primary']");
		expect(aside).not.toBeNull();
		expect(aside?.getAttribute("aria-hidden")).toBe("false");
		pressKey(window, "b", { metaKey: true });
		await sleep(30);
		expect(aside?.getAttribute("aria-hidden")).toBe("true");
		pressKey(window, "b", { metaKey: true });
		await sleep(30);
		expect(aside?.getAttribute("aria-hidden")).toBe("false");

		// Open CommandSearchDialog via Cmd+K -> exactly 1 dialog mounted
		pressKey(window, "k", { metaKey: true });
		await sleep(50);
		expect(document.body.querySelectorAll("[role='dialog']").length).toBe(1);

		// Toggle closed via Cmd+K -> zero stranded dialogs or overlays
		pressKey(window, "k", { metaKey: true });
		await sleep(50);
		expect(document.body.querySelectorAll("[role='dialog']").length).toBe(0);
	});

	test("useAppShortcuts wires find, find-next, find-prev, escape, and turn navigation to SessionDetailPage", async () => {
		const makeMessage = (
			id: string,
			role: "user" | "assistant",
			order: number,
			timestamp: number,
			turnId: string,
			text: string,
		): DetailItem => ({
			id,
			kind: "message",
			role,
			phase: "final",
			order,
			timestamp,
			turnId,
			text,
			name: null,
			inputText: null,
			outputText: null,
			toolCallId: null,
			category: null,
			status: null,
			truncated: false,
		});
		const items: DetailItem[] = [
			makeMessage("u1", "user", 0, 1000, "t1", "Find needle one"),
			makeMessage("a1", "assistant", 1, 2000, "t1", "Found needle two"),
			makeMessage("u2", "user", 2, 3000, "t2", "Another needle three"),
		];

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/settings")) {
				return new Response(JSON.stringify(DEFAULT_SETTINGS), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/sessions/codex/s-find")) {
				return new Response(
					JSON.stringify({
						summary: {
							key: "codex:s-find",
							harness: "codex",
							sessionId: "s-find",
							title: "Find session",
							cwd: "/repo/app",
							projectName: "app",
							startedAt: 1000,
							lastActivityAt: 3000,
							models: ["gpt-5"],
							isSubagent: false,
							isReview: false,
							parentSessionId: null,
							parentKey: null,
							totals: makeTotals(),
						},
						stats: {
							models: {},
							tools: {},
							files: {},
							turnCount: 2,
							userMessages: 2,
							assistantMessages: 1,
							toolCalls: 0,
							reasoningBlocks: 0,
						},
						items,
						totalItems: items.length,
						turns: [
							{
								id: "t1",
								index: 0,
								startedAt: 1000,
								endedAt: 2000,
								requests: 2,
								models: ["gpt-5"],
								totals: makeTotals(0.6),
							},
							{
								id: "t2",
								index: 1,
								startedAt: 3000,
								endedAt: 3000,
								requests: 2,
								models: ["gpt-5"],
								totals: makeTotals(0.65),
							},
						],
						childSessions: [],
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/sessions?")) {
				return new Response(
					JSON.stringify({ from: null, until: null, sessions: [] }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify(makeStatus()), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as typeof fetch;

		function Host() {
			const shortcuts = useAppShortcuts();
			return React.createElement(
				React.Fragment,
				null,
				React.createElement(
					Routes,
					null,
					React.createElement(Route, {
						path: "/sessions/:harness/:sessionId",
						element: React.createElement(SessionDetailPage),
					}),
				),
				React.createElement(KeyboardShortcutsDialog, {
					open: shortcuts.helpOpen,
					onOpenChange: shortcuts.setHelpOpen,
				}),
			);
		}

		const queryClient = createClient();
		root.render(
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
							{ initialEntries: ["/sessions/codex/s-find"] },
							React.createElement(
								RangeProvider,
								null,
								React.createElement(Host),
							),
						),
					),
				),
			),
		);
		await sleep(80);

		// Cmd+F opens SessionFindBar
		pressKey(window, "f", { metaKey: true });
		await sleep(40);
		const findInput = document.body.querySelector(
			"[data-conversation-search]",
		) as HTMLInputElement | null;
		expect(findInput).not.toBeNull();
		if (!findInput) throw new Error("Expected find input");

		setInputValue(findInput, "needle");
		pressKey(findInput, "Enter");
		await sleep(40);

		const findBar = document.body.querySelector(
			"search[aria-label='Find in conversation']",
		);
		expect(findBar?.textContent).toContain("1 / 3");

		// Cmd+G steps to next match (2 / 3)
		pressKey(window, "g", { metaKey: true });
		await sleep(30);
		expect(findBar?.textContent).toContain("2 / 3");

		// Cmd+Shift+G steps back to previous match (1 / 3)
		pressKey(window, "g", { metaKey: true, shiftKey: true });
		await sleep(30);
		expect(findBar?.textContent).toContain("1 / 3");

		// Open help dialog with '?' -> Escape closes dialog WITHOUT closing find bar
		pressKey(document.body, "?");
		await sleep(40);
		expect(document.body.querySelector("[role='dialog']")).not.toBeNull();
		window.dispatchEvent(
			new win.Event("coding-tokens:escape") as unknown as Event,
		);
		await sleep(40);
		expect(document.body.querySelector("[role='dialog']")).toBeNull();
		expect(
			document.body.querySelector("search[aria-label='Find in conversation']"),
		).not.toBeNull();

		// Escape with no dialog open closes find bar
		pressKey(window, "Escape");
		await sleep(40);
		expect(
			document.body.querySelector("search[aria-label='Find in conversation']"),
		).toBeNull();
	});

	test("SettingsPage search, tab switching, sessionContentWidth, and Shortcuts tab work end-to-end", async () => {
		const savedPatches: Partial<AppSettings>[] = [];
		let currentSettings: AppSettings = { ...DEFAULT_SETTINGS };

		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/settings")) {
				if (init?.method === "PUT" && typeof init.body === "string") {
					const patch = JSON.parse(init.body) as Partial<AppSettings>;
					savedPatches.push(patch);
					currentSettings = { ...currentSettings, ...patch };
				}
				return new Response(JSON.stringify(currentSettings), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/pricing")) {
				return new Response(JSON.stringify(makePricingPayload()), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify(makeStatus()), {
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
								null,
								React.createElement(SettingsPage),
							),
						),
					),
				),
			),
		);
		await sleep(50);

		// Search filters across sections and Escape clears
		const searchInput = container.querySelector(
			"input[type='search']",
		) as HTMLInputElement | null;
		expect(searchInput).not.toBeNull();
		if (!searchInput) throw new Error("Expected settings search input");
		setInputValue(searchInput, "Conversation width");
		await sleep(30);
		expect(container.textContent).toContain("Conversation width");
		expect(container.textContent).not.toContain("Interface language");
		pressKey(searchInput, "Escape");
		await sleep(30);
		expect(searchInput.value).toBe("");

		// Workspace tab -> change sessionContentWidth to "wide"
		const workspaceTab = Array.from(
			container.querySelectorAll("nav button"),
		).find((b) => b.textContent?.includes("Workspace"));
		click(workspaceTab);
		await sleep(30);
		const wideBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Wide",
		);
		expect(wideBtn).toBeDefined();
		click(wideBtn);
		await sleep(40);
		expect(savedPatches.some((p) => p.sessionContentWidth === "wide")).toBe(
			true,
		);

		// Explore & pricing tab -> shows Mode/Metric/Chart and omits removed Interval/Auto setting
		const exploreTab = Array.from(
			container.querySelectorAll("nav button"),
		).find((b) => b.textContent?.includes("Explore & pricing"));
		click(exploreTab);
		await sleep(30);
		expect(container.textContent).toContain("Mode");
		expect(container.textContent).toContain("Metric");
		expect(container.textContent).not.toContain("Interval");
		expect(container.textContent).not.toContain("Auto (by range)");

		// Shortcuts tab -> renders shortcut groups
		const shortcutsTab = Array.from(
			container.querySelectorAll("nav button"),
		).find((b) => b.textContent?.includes("Shortcuts"));
		click(shortcutsTab);
		await sleep(30);
		expect(container.textContent).toContain("Command palette");
		expect(container.textContent).toContain("Next search match");
	});

	test("SessionDetailPage applies sessionContentWidth classes (wide and full)", async () => {
		for (const width of ["wide", "full"] as const) {
			useAppStore.getState().resetAll();
			const settings: AppSettings = {
				...DEFAULT_SETTINGS,
				sessionContentWidth: width,
			};
			globalThis.fetch = (async (input: RequestInfo | URL) => {
				const url = typeof input === "string" ? input : input.toString();
				if (url.includes("/api/settings")) {
					return new Response(JSON.stringify(settings), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}
				if (url.includes("/api/sessions/codex/s-width")) {
					return new Response(
						JSON.stringify({
							summary: {
								key: "codex:s-width",
								harness: "codex",
								sessionId: "s-width",
								title: "Width session",
								cwd: "/repo/app",
								projectName: "app",
								startedAt: 1000,
								lastActivityAt: 1000,
								models: ["gpt-5"],
								isSubagent: false,
								isReview: false,
								parentSessionId: null,
								parentKey: null,
								totals: makeTotals(),
							},
							stats: {
								models: {},
								tools: {},
								files: {},
								turnCount: 0,
								userMessages: 0,
								assistantMessages: 0,
								toolCalls: 0,
								reasoningBlocks: 0,
							},
							items: [],
							totalItems: 0,
							turns: [],
							childSessions: [],
							warnings: [],
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(
					JSON.stringify({ from: null, until: null, sessions: [] }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}) as typeof fetch;

			const queryClient = createClient();
			root.render(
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
								{ initialEntries: ["/sessions/codex/s-width"] },
								React.createElement(
									RangeProvider,
									null,
									React.createElement(
										Routes,
										null,
										React.createElement(Route, {
											path: "/sessions/:harness/:sessionId",
											element: React.createElement(SessionDetailPage),
										}),
									),
								),
							),
						),
					),
				),
			);
			await sleep(60);

			const expectedClass =
				width === "wide" ? "max-w-[980px]" : "max-w-[1280px]";
			expect(container.innerHTML).toContain(expectedClass);
			root.unmount();
			await sleep(10);
			root = ReactDOM.createRoot(container);
		}
	});

	test("ModelsPage hides Mapped badge and Pencil icon, and provides escape chip + EmptyState action when unpricedOnly matches 0 rows", async () => {
		let returnUnpriced = true;
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/settings")) {
				return new Response(JSON.stringify(DEFAULT_SETTINGS), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/pricing")) {
				return new Response(JSON.stringify(makePricingPayload()), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/models")) {
				const rows: ModelReportPayload["rows"] = [
					{
						model: "mapped-model",
						provider: "OpenAI",
						harnesses: ["codex"],
						totals: makeTotals(2.5),
						cacheReadShare: 0.1,
						costPerMillionTokens: 1.5,
						lastActivityAt: 1000,
						sparkline: [1, 2],
						pricing: {
							source: "custom_alias",
							matchedCatalogId: "openai/gpt-5",
							matchedCatalogName: "GPT-5",
							effectiveRates: {
								input: 1,
								output: 2,
								cacheRead: null,
								cacheWrite: null,
								reasoning: null,
							},
							catalogRates: null,
							customRule: {
								model: "mapped-model",
								mode: "alias",
								aliasTarget: "openai/gpt-5",
								mergeUsage: false,
								overrideRecorded: false,
								updatedAt: 1000,
							},
							rawModelIds: ["mapped-model"],
							recordedRequests: 0,
							estimatedRequests: 4,
							unpricedRequests: 0,
						},
					},
					...(returnUnpriced
						? [
								{
									model: "mystery-model",
									provider: null,
									harnesses: ["codex" as const],
									totals: { ...makeTotals(0), unpricedRequests: 4 },
									cacheReadShare: 0,
									costPerMillionTokens: null,
									lastActivityAt: 1000,
									sparkline: [1],
									pricing: {
										source: "unpriced" as const,
										matchedCatalogId: null,
										matchedCatalogName: null,
										effectiveRates: null,
										catalogRates: null,
										customRule: null,
										rawModelIds: ["mystery-model"],
										recordedRequests: 0,
										estimatedRequests: 0,
										unpricedRequests: 4,
									},
								},
							]
						: []),
				];
				return new Response(JSON.stringify({ from: null, until: null, rows }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify(makeStatus()), {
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
					SettingsProvider,
					null,
					React.createElement(
						TooltipProvider,
						null,
						React.createElement(
							MemoryRouter,
							null,
							React.createElement(
								RangeProvider,
								null,
								React.createElement(ModelsPage),
							),
						),
					),
				),
			),
		);
		await sleep(60);

		// No Mapped badge or Pencil icon in Models list
		expect(container.textContent).not.toContain("Mapped");
		expect(container.textContent).not.toContain("映射");
		expect(container.querySelector(".lucide-pencil")).toBeNull();

		// Turn on unpricedOnly filter
		const unpricedChip = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.includes("unpriced"),
		);
		expect(unpricedChip).toBeDefined();
		click(unpricedChip);
		await sleep(30);
		expect(container.textContent).toContain("mystery-model");
		expect(container.textContent).not.toContain("mapped-model");

		// Simulate changing range where there are 0 unpriced models
		returnUnpriced = false;
		await queryClient.invalidateQueries({ queryKey: ["models"] });
		await sleep(60);

		expect(container.textContent).toContain("No unpriced models");
		const resetBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Show all models",
		);
		expect(resetBtn).toBeDefined();
		click(resetBtn);
		await sleep(30);
		expect(useAppStore.getState().modelsPage.unpricedOnly).toBe(false);
		expect(container.textContent).toContain("mapped-model");
	});

	test("ExplorePage interval selector excludes Auto and auto-adjusts on range change even when legacy settings.exploreBucket is day", async () => {
		const exploreUrls: string[] = [];
		const legacySettings: AppSettings = {
			...DEFAULT_SETTINGS,
			exploreBucket: "day",
		};
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/explore")) {
				exploreUrls.push(url);
				const parsed = new URL(url, "http://localhost");
				const explicitBucket = parsed.searchParams.get("bucket");
				const fromParam = parsed.searchParams.get("from");
				const untilParam = parsed.searchParams.get("until");
				const spanMs =
					fromParam && untilParam
						? Number(untilParam) - Number(fromParam)
						: null;
				const autoBucket =
					explicitBucket === "hour" ||
					explicitBucket === "day" ||
					explicitBucket === "week" ||
					explicitBucket === "month"
						? explicitBucket
						: !fromParam && !untilParam
							? "month"
							: spanMs !== null && spanMs <= 2 * 24 * 60 * 60 * 1000
								? "hour"
								: "day";
				const payload: ExplorePayload = {
					from: fromParam ? Number(fromParam) : null,
					until: untilParam ? Number(untilParam) : null,
					mode: "time",
					metric: "cost",
					dimension: "model",
					bucket: autoBucket,
					breakdown: "harness",
					series: [],
					rows: [],
					totals: makeTotals(),
					xLabels: [],
					starts: [],
				};
				return new Response(JSON.stringify(payload), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/settings")) {
				return new Response(JSON.stringify(legacySettings), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/projects") || url.includes("/api/models")) {
				return new Response(
					JSON.stringify({ from: null, until: null, rows: [] }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify(makeStatus()), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as typeof fetch;

		let latestSearch = "";
		function LocationSpy() {
			const loc = useLocation();
			latestSearch = loc.search;
			return null;
		}

		const queryClient = createClient();
		root.render(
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
							{ initialEntries: ["/explore?range=30d&bucket=day"] },
							React.createElement(
								RangeProvider,
								null,
								React.createElement(LocationSpy),
								React.createElement(TimeRangePicker),
								React.createElement(ExplorePage),
							),
						),
					),
				),
			),
		);
		await sleep(60);

		expect(exploreUrls.some((u) => u.includes("bucket=day"))).toBe(true);

		const intervalTrigger = container.querySelector(
			"button[aria-label='Interval']",
		);
		expect(intervalTrigger).not.toBeNull();
		expect(intervalTrigger?.textContent).toContain("Day");

		// Open Interval Select and verify ONLY hour, day, week, month are present (no Auto)
		intervalTrigger?.dispatchEvent(
			new win.PointerEvent("pointerdown", {
				bubbles: true,
				cancelable: true,
				button: 0,
				ctrlKey: false,
				pointerType: "mouse",
			}) as unknown as Event,
		);
		await sleep(40);
		if (document.body.querySelectorAll("[role='option']").length === 0) {
			pressKey(intervalTrigger as EventTarget, "Enter");
			await sleep(40);
		}
		const options = Array.from(
			document.body.querySelectorAll("[role='option']"),
		);
		expect(options.map((el) => el.textContent?.trim())).toEqual([
			"Hour",
			"Day",
			"Week",
			"Month",
		]);
		expect(
			options.some((opt) => opt.textContent?.toLowerCase().includes("auto")),
		).toBe(false);

		// Pick "Week" manually -> mirrors ?bucket=week and requests bucket=week for current range
		const weekOption = options.find((el) => el.textContent?.trim() === "Week");
		expect(weekOption).toBeDefined();
		click(weekOption);
		await sleep(60);
		expect(latestSearch).toContain("bucket=week");
		expect(exploreUrls.at(-1)).toContain("bucket=week");
		expect(intervalTrigger?.textContent).toContain("Week");

		const countBeforeToday = exploreUrls.length;

		// Open TimeRangePicker and select "Today" -> must clear ?bucket=day, ignore legacy settings.exploreBucket="day", and show Hour
		const pickerTrigger = container.querySelector("[data-range-picker]");
		expect(pickerTrigger).not.toBeNull();
		click(pickerTrigger);
		await sleep(40);

		const presetToday = Array.from(
			document.body.querySelectorAll("button"),
		).find((b) => b.textContent?.trim() === "Today");
		expect(presetToday).toBeDefined();
		click(presetToday);
		await sleep(80);

		const urlsAfterToday = exploreUrls.slice(countBeforeToday);
		expect(urlsAfterToday.length).toBeGreaterThan(0);
		for (const url of urlsAfterToday) {
			expect(url).not.toContain("bucket=");
		}
		expect(latestSearch).toContain("range=today");
		expect(latestSearch).not.toContain("bucket=");
		expect(intervalTrigger?.textContent).toContain("Hour");

		const countBeforeAll = exploreUrls.length;

		// Switch range to "All time" -> must also request auto bucket (no bucket=) and update displayed interval to Month
		click(container.querySelector("[data-range-picker]"));
		await sleep(40);
		const presetAll = Array.from(document.body.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "All time",
		);
		expect(presetAll).toBeDefined();
		click(presetAll);
		await sleep(80);

		const urlsAfterAll = exploreUrls.slice(countBeforeAll);
		expect(urlsAfterAll.length).toBeGreaterThan(0);
		for (const url of urlsAfterAll) {
			expect(url).not.toContain("bucket=");
		}
		expect(latestSearch).toContain("range=all");
		expect(latestSearch).not.toContain("bucket=");
		expect(intervalTrigger?.textContent).toContain("Month");
	});

	test("OverviewPage keeps session count single-line and ContributionHeatmap cells have no resting border ring", async () => {
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/settings")) {
				return new Response(JSON.stringify(DEFAULT_SETTINGS), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/overview")) {
				const payload: OverviewPayload = {
					range: { from: null, until: null },
					indexedAt: 1000,
					bucketUnit: "day",
					totals: makeTotals(12.5),
					previous: null,
					warnings: [],
					buckets: [
						{
							key: "2026-12-01",
							label: "Dec 1",
							start: 1700000000000,
							end: 1700086400000,
							totals: makeTotals(12.5),
						},
					],
					harnesses: [
						{
							key: "codex",
							label: "Codex",
							totals: makeTotals(12.5),
						},
					],
					models: [],
					projects: [
						{
							name: "my-project",
							cwd: "/repo/my-project",
							harnesses: ["codex"],
							totals: { ...makeTotals(12.5), sessions: 347 },
							lastActivityAt: 1000,
						},
					],
					recentSessions: [],
				};
				return new Response(JSON.stringify(payload), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/heatmap")) {
				return new Response(
					JSON.stringify({
						days: [
							{
								date: "2026-12-01",
								start: 1700000000000,
								tokens: 1500,
								costUsd: 1.2,
								requests: 4,
								sessions: 2,
							},
						],
						maxTokens: 1500,
						totals: { tokens: 1500, costUsd: 1.2, requests: 4, sessions: 2 },
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify(makeStatus()), {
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
					SettingsProvider,
					null,
					React.createElement(
						TooltipProvider,
						null,
						React.createElement(
							MemoryRouter,
							null,
							React.createElement(
								RangeProvider,
								null,
								React.createElement(OverviewPage),
							),
						),
					),
				),
			),
		);
		await sleep(60);

		const sessionCountSpan = Array.from(
			container.querySelectorAll("span"),
		).find((el) => el.textContent?.includes("347 sessions"));
		expect(sessionCountSpan).toBeDefined();
		expect(sessionCountSpan?.className).toContain("whitespace-nowrap");
		expect(sessionCountSpan?.className).toContain("shrink-0");

		const heatmapCell = container.querySelector(
			"[role='img']",
		) as HTMLElement | null;
		expect(heatmapCell).not.toBeNull();
		const cellClasses = heatmapCell?.className.split(/\s+/) ?? [];
		expect(cellClasses).toContain("aspect-square");
		expect(cellClasses).not.toContain("ring-1");
		expect(cellClasses).not.toContain("border");

		const { heatmapCellColor } = await import(
			"../../../app/components/charts/heatmap"
		);
		expect(heatmapCellColor(0, 1500)).toBe("var(--heat-0)");
		expect(heatmapCellColor(375, 1500)).toBe(
			"color-mix(in oklab, var(--heat-4) 50%, var(--heat-0))",
		);
	});

	test("App does not show Backend connection interrupted banner on AbortError, only on real status failures", async () => {
		let statusMode: "ok" | "abort" | "fail" = "ok";
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/status")) {
				if (statusMode === "abort") {
					throw new DOMException("The operation was aborted.", "AbortError");
				}
				if (statusMode === "fail") {
					throw new Error("Connection refused");
				}
				return new Response(JSON.stringify(makeStatus()), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/settings")) {
				return new Response(JSON.stringify(DEFAULT_SETTINGS), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(
				JSON.stringify({
					from: null,
					until: null,
					indexedAt: 1000,
					bucketUnit: "day",
					totals: makeTotals(0),
					previous: null,
					buckets: [],
					harnesses: [],
					models: [],
					projects: [],
					recentSessions: [],
					days: [],
					maxTokens: 0,
					sessions: [],
					rows: [],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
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
							MemoryRouter,
							{ initialEntries: ["/"] },
							React.createElement(
								RangeProvider,
								null,
								React.createElement(App),
							),
						),
					),
				),
			),
		);
		await sleep(60);
		expect(container.textContent).not.toContain("Backend connection");

		// AbortError must not trigger connection lost banner
		statusMode = "abort";
		await queryClient.refetchQueries({ queryKey: ["status"] });
		await sleep(40);
		expect(container.textContent).not.toContain("Backend connection");

		// Real error triggers connection lost banner
		statusMode = "fail";
		await queryClient.refetchQueries({ queryKey: ["status"] });
		await sleep(40);
		expect(container.textContent).toContain("Backend connection interrupted");
	});

	test("base.css enforces unselectable UI chrome and charts by default with selectable form controls", () => {
		const baseCss = readFileSync(
			resolve(import.meta.dir, "../../../app/styles/base.css"),
			"utf8",
		);
		expect(baseCss).toMatch(
			/html,\s*body\s*\{[^}]*-webkit-user-select:\s*none;\s*user-select:\s*none;/u,
		);
		expect(baseCss).toMatch(
			/input,\s*textarea,\s*\[contenteditable="true"\],\s*\[contenteditable=""\]\s*\{[^}]*-webkit-user-select:\s*text;\s*user-select:\s*text;/u,
		);
		expect(baseCss).toContain(".recharts-wrapper");
		expect(baseCss).toContain(".recharts-surface");
		expect(baseCss).toMatch(
			/\.recharts-wrapper[\s\S]*\.recharts-surface[\s\S]*-webkit-user-select:\s*none;\s*user-select:\s*none;/u,
		);
	});

	test("ExplorePage keeps headings, filters, chart, legend, and column headers unselectable while data values carry select-text", async () => {
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/settings")) {
				return new Response(JSON.stringify(DEFAULT_SETTINGS), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/explore")) {
				const payload: ExplorePayload = {
					from: null,
					until: null,
					mode: "time",
					metric: "tokens",
					dimension: "harness",
					bucket: "day",
					breakdown: "harness",
					xLabels: ["2026-12-01"],
					starts: [1700000000000],
					totals: makeTotals(4.5),
					series: [
						{
							key: "codex",
							label: "Codex",
							totals: makeTotals(4.5),
							points: [{ label: "2026-12-01", value: 1700 }],
						},
					],
					rows: [],
				};
				return new Response(JSON.stringify(payload), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify(makeStatus()), {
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
					SettingsProvider,
					null,
					React.createElement(
						TooltipProvider,
						null,
						React.createElement(
							MemoryRouter,
							{ initialEntries: ["/explore?metric=tokens"] },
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
		await sleep(80);

		const hasSelectTextAncestor = (el: Element | null) =>
			Boolean(el?.closest(".select-text"));

		const pageHeading = Array.from(container.querySelectorAll("h1")).find(
			(el) => el.textContent?.trim() === "Explore",
		);
		expect(pageHeading).toBeDefined();
		expect(hasSelectTextAncestor(pageHeading ?? null)).toBe(false);

		const filtersLabel = Array.from(container.querySelectorAll("span")).find(
			(el) => el.textContent?.trim() === "Filters",
		);
		expect(filtersLabel).toBeDefined();
		expect(hasSelectTextAncestor(filtersLabel ?? null)).toBe(false);

		const chartHeading = Array.from(container.querySelectorAll("h2")).find(
			(el) => el.textContent?.trim() === "Tokens",
		);
		expect(chartHeading).toBeDefined();
		expect(hasSelectTextAncestor(chartHeading ?? null)).toBe(false);

		const colHeader = Array.from(container.querySelectorAll("span")).find(
			(el) => el.textContent?.trim() === "Series",
		);
		expect(colHeader).toBeDefined();
		expect(hasSelectTextAncestor(colHeader ?? null)).toBe(false);

		const costValue = Array.from(
			container.querySelectorAll(".select-text"),
		).find((el) => el.textContent?.includes("$4.50"));
		expect(costValue).toBeDefined();

		const seriesCellLabel = Array.from(
			container.querySelectorAll("a .select-text"),
		).find((el) => el.textContent?.trim() === "Codex");
		expect(seriesCellLabel).toBeDefined();
	});

	test("SessionDetailPage, ChatMarkdown, CodeViewer, and DiffViewer mark content select-text while keeping buttons and gutters unselectable", async () => {
		const items: DetailItem[] = [
			{
				id: "u1",
				turnId: "t1",
				order: 0,
				kind: "message",
				role: "user",
				phase: "unknown",
				timestamp: 1000,
				text: "Please check `src/main.ts`",
				name: null,
				inputText: null,
				outputText: null,
				toolCallId: null,
				category: null,
				status: null,
				truncated: false,
			},
			{
				id: "a1",
				turnId: "t1",
				order: 1,
				kind: "message",
				role: "assistant",
				phase: "final",
				timestamp: 2000,
				text: "Updated the implementation.",
				name: null,
				inputText: null,
				outputText: null,
				toolCallId: null,
				category: null,
				status: null,
				truncated: false,
			},
		];

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/settings")) {
				return new Response(JSON.stringify(DEFAULT_SETTINGS), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/sessions/codex/s-select")) {
				return new Response(
					JSON.stringify({
						summary: {
							key: "codex:s-select",
							harness: "codex",
							sessionId: "s-select",
							title: "Selectable session title",
							cwd: "/repo/app",
							projectName: "app",
							startedAt: 1000,
							lastActivityAt: 2000,
							models: ["gpt-5"],
							isSubagent: false,
							isReview: false,
							parentSessionId: null,
							parentKey: null,
							totals: makeTotals(1.0),
						},
						stats: {
							models: [],
							tools: {},
							files: {},
							turns: 1,
							userMessages: 1,
							assistantMessages: 1,
							toolCalls: 0,
							reasoningBlocks: 0,
							metrics: {
								avgTtftMs: null,
								p50TtftMs: null,
								tokensPerSecond: null,
								modelDurationMs: null,
								toolDurationMs: null,
								avgToolDurationMs: null,
							},
						},
						items,
						totalItems: items.length,
						turns: [
							{
								id: "t1",
								index: 0,
								startedAt: 1000,
								endedAt: 2000,
								requests: 1,
								models: ["gpt-5"],
								totals: makeTotals(1.0),
							},
						],
						childSessions: [],
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/sessions?")) {
				return new Response(
					JSON.stringify({ from: null, until: null, sessions: [] }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify(makeStatus()), {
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
					SettingsProvider,
					null,
					React.createElement(
						TooltipProvider,
						null,
						React.createElement(
							MemoryRouter,
							{ initialEntries: ["/sessions/codex/s-select"] },
							React.createElement(
								RangeProvider,
								null,
								React.createElement(
									Routes,
									null,
									React.createElement(Route, {
										path: "/sessions/:harness/:sessionId",
										element: React.createElement(SessionDetailPage),
									}),
								),
								React.createElement(ChatMarkdown, {
									content: "Hello **world**",
								}),
								React.createElement(CodeViewer, {
									code: "const x = 1;",
									language: "typescript",
									filePath: "src/main.ts",
									showHeader: true,
								}),
								React.createElement(DiffViewer, {
									diff: {
										added: 1,
										removed: 1,
										targetPreview: "const oldVal = 1;",
										replacementPreview: "const newVal = 2;",
									},
									filePath: "src/main.ts",
								}),
							),
						),
					),
				),
			),
		);
		await sleep(80);

		const titleEl = Array.from(container.querySelectorAll("h1")).find(
			(el) => el.textContent?.trim() === "Selectable session title",
		);
		expect(titleEl).toBeDefined();
		expect(titleEl?.className).toContain("select-none");
		expect(titleEl?.className).not.toContain("no-drag");

		const assistantMd = Array.from(
			container.querySelectorAll(".chat-markdown"),
		).find((el) => el.textContent?.includes("Updated the implementation."));
		expect(assistantMd).toBeDefined();
		expect(assistantMd?.className).toContain("select-text");

		const codePre = container.querySelector("pre.select-text");
		expect(codePre).not.toBeNull();
		const codeGutter = codePre?.querySelector("span.select-none");
		expect(codeGutter).not.toBeNull();
		const copyBtn = container.querySelector("button[aria-label='Copy']");
		expect(copyBtn?.className).toContain("select-none");

		const diffLine = Array.from(
			container.querySelectorAll("span.select-text"),
		).find((el) => el.textContent?.includes("newVal"));
		expect(diffLine).toBeDefined();
		const diffGutters = container.querySelectorAll("span.select-none");
		expect(diffGutters.length).toBeGreaterThan(0);
	});
});
