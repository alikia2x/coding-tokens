import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type { DetailItem, StatusPayload } from "@shared/types";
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
const { MemoryRouter, Route, Routes } = await import("react-router");
const { QueryClient, QueryClientProvider } = await import(
	"@tanstack/react-query"
);
const { stripLineNumberPrefixes, parseSearchMatchesFallback } = await import(
	"~/components/code/code-utils"
);
const { CodeViewer } = await import("~/components/code/code-viewer");
const { DiffViewer } = await import("~/components/code/diff-viewer");
const { formatCompactSubagentTitle, formatDisplayPath } = await import(
	"~/components/tool-renderers"
);
const { TurnWorkGroup } = await import("~/components/work-group");
const { SessionsPage } = await import("~/pages/sessions");
const { SessionDetailPage } = await import("~/pages/session-detail");
const { SettingsPage } = await import("~/pages/settings");
const { RefreshButton } = await import("~/components/refresh-button");
const { TooltipProvider } = await import("~/components/ui/tooltip");
const { RangeProvider } = await import("~/lib/range");
const { SettingsProvider } = await import("~/lib/settings");
const { ThemeProvider } = await import("~/lib/theme");
const { useAppStore } = await import("~/lib/store");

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

describe("Workspace Redesign UI Suite", () => {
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

	test("stripLineNumberPrefixes removes wrapper headers and numbered prefixes cleanly", () => {
		const raw = [
			"File Path: /repo/src/app.ts",
			"Showing lines 42 to 44:",
			"42: const a = 1;",
			"43: const b = 2;",
			"44: export { a, b };",
		].join("\n");
		const parsed = stripLineNumberPrefixes(raw);
		expect(parsed.strippedPrefixes).toBe(true);
		expect(parsed.startLine).toBe(42);
		expect(parsed.code).toBe("const a = 1;\nconst b = 2;\nexport { a, b };");
	});

	test("parseSearchMatchesFallback parses ripgrep and OpenCode grouped search matches", () => {
		const rg = "src/a.ts:12: const x = 1;\nsrc/b.ts:9: export const y = 2;";
		expect(parseSearchMatchesFallback(rg)).toEqual([
			{ filePath: "src/a.ts", line: 12, text: " const x = 1;" },
			{ filePath: "src/b.ts", line: 9, text: " export const y = 2;" },
		]);

		const opencode = "/repo/src/c.ts:\n  Line 7: function run() {}";
		expect(parseSearchMatchesFallback(opencode)).toEqual([
			{ filePath: "/repo/src/c.ts", line: 7, text: "function run() {}" },
		]);
	});

	test("CodeViewer and DiffViewer render syntax-highlighted lines, gutters, and split/unified toggle", async () => {
		const queryClient = createClient();
		root.render(
			React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					SettingsProvider,
					null,
					React.createElement(
						"div",
						null,
						React.createElement(CodeViewer, {
							code: "10: const greeting = 'hello';\n11: console.log(greeting);",
							filePath: "src/greet.ts",
							showHeader: true,
						}),
						React.createElement(DiffViewer, {
							filePath: "src/greet.ts",
							diff: {
								added: 1,
								removed: 1,
								targetPreview: "const greeting = 'hello';",
								replacementPreview: "const greeting = 'world';",
							},
						}),
					),
				),
			),
		);
		await sleep(40);

		expect(container.textContent).toContain("src/greet.ts");
		expect(container.textContent).toContain("typescript");
		expect(container.textContent).toContain("const greeting = 'hello';");
		expect(container.textContent).not.toContain("10: const");

		const splitBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.includes("Split"),
		);
		expect(splitBtn).toBeDefined();
		click(splitBtn);
		await sleep(20);
		expect(container.textContent).toContain("const greeting = 'world';");
	});

	test("TurnWorkGroup collapses consecutive reasoning and tools under one node and expands inside bounded scroll", async () => {
		const items: DetailItem[] = [
			{
				id: "r1",
				order: 1,
				turnId: "t1",
				role: "assistant",
				kind: "reasoning",
				phase: "intermediate",
				text: "Checking package layout",
				name: null,
				inputText: null,
				outputText: null,
				toolCallId: null,
				category: null,
				status: null,
				timestamp: 1000,
				durationMs: 1200,
				truncated: false,
			},
			{
				id: "tc1",
				order: 2,
				turnId: "t1",
				role: "tool",
				kind: "tool_call",
				phase: "intermediate",
				text: null,
				name: "read_file",
				inputText: '{"path":"package.json"}',
				outputText: null,
				toolCallId: "c1",
				category: "read",
				status: null,
				operations: [
					{
						verb: "read",
						rawName: "read_file",
						target: "package.json",
						detailKind: "file_read",
						filePath: "package.json",
						contentPreview: '{"name":"coding-tokens"}',
					},
				],
				timestamp: 2500,
				durationMs: 300,
				truncated: false,
			},
		];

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
						null,
						React.createElement(TurnWorkGroup, {
							items,
							harness: "codex",
						}),
					),
				),
			),
		);
		await sleep(40);

		const toggle = container.querySelector("button[aria-expanded]");
		expect(toggle).not.toBeNull();
		expect(toggle?.getAttribute("aria-expanded")).toBe("false");
		expect(toggle?.textContent).toContain("Worked for 1.5s");
		expect(toggle?.textContent).toContain("2 steps");
		expect(container.textContent).not.toContain("package.json");

		click(toggle);
		await sleep(30);
		expect(toggle?.getAttribute("aria-expanded")).toBe("true");
		expect(container.querySelector("[data-work-group-scroll]")).not.toBeNull();
		expect(container.textContent).toContain("package.json");
		expect(container.textContent).toContain("Thought for 1.2s");
	});

	test("SessionDetailPage renders 3-pane workspace with collapsible Left Rail and Right Inspector", async () => {
		const makeTotals = (cost: number) => ({
			sessions: 1,
			messages: 2,
			requests: 1,
			inputTokens: 100,
			outputTokens: 50,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			reasoningTokens: 0,
			costUsd: cost,
			estimatedRequests: 0,
			unpricedRequests: 0,
		});

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/sessions/codex/s-1")) {
				return new Response(
					JSON.stringify({
						summary: {
							key: "codex:s-1",
							harness: "codex",
							sessionId: "s-1",
							title: "Master Detail Session",
							cwd: "/repo",
							projectName: "repo",
							models: ["gpt-5"],
							startedAt: 1000,
							lastActivityAt: 5000,
							durationMs: 4000,
							totals: makeTotals(0.5),
							isSubagent: false,
							isReview: false,
							hasTranscript: true,
							isLive: true,
						},
						stats: {
							turns: 1,
							toolCalls: 1,
							commandCalls: 0,
							readCalls: 1,
							writeCalls: 0,
							otherCalls: 0,
							models: [{ model: "gpt-5", totals: makeTotals(0.5) }],
						},
						level: "agent_full",
						items: [
							{
								id: "r1",
								order: 1,
								turnId: "t1",
								role: "assistant",
								kind: "reasoning",
								phase: "intermediate",
								text: "Inspecting file",
								name: null,
								inputText: null,
								outputText: null,
								toolCallId: null,
								category: null,
								status: null,
								timestamp: 1000,
								durationMs: 1000,
								truncated: false,
							},
							{
								id: "tc1",
								order: 2,
								turnId: "t1",
								role: "tool",
								kind: "tool_call",
								phase: "intermediate",
								text: null,
								name: "read_file",
								inputText: '{"path":"src/index.ts"}',
								outputText: "1: export const ok = true;",
								toolCallId: "call-1",
								category: "read",
								status: null,
								operations: [
									{
										verb: "read",
										rawName: "read_file",
										target: "src/index.ts",
										detailKind: "file_read",
										filePath: "src/index.ts",
										contentPreview: "1: export const ok = true;",
									},
								],
								timestamp: 2000,
								durationMs: 200,
								truncated: false,
							},
							{
								id: "a1",
								order: 3,
								turnId: "t1",
								role: "assistant",
								kind: "message",
								phase: "final",
								text: "All verified.",
								name: null,
								inputText: null,
								outputText: null,
								toolCallId: null,
								category: null,
								status: null,
								timestamp: 3000,
								truncated: false,
							},
						],
						turns: [
							{
								id: "t1",
								index: 0,
								startedAt: 1000,
								endedAt: 3000,
								requests: 1,
								totals: makeTotals(0.5),
								models: ["gpt-5"],
							},
						],
						totalItems: 3,
						truncated: false,
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/sessions")) {
				return new Response(
					JSON.stringify({
						indexedAt: 5000,
						warnings: [],
						sessions: [
							{
								key: "codex:s-1",
								harness: "codex",
								sessionId: "s-1",
								title: "Master Detail Session",
								cwd: "/repo",
								projectName: "repo",
								models: ["gpt-5"],
								startedAt: 1000,
								lastActivityAt: 5000,
								durationMs: 4000,
								totals: makeTotals(0.5),
								isSubagent: false,
								isReview: false,
								hasTranscript: true,
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/pricing")) {
				return new Response(
					JSON.stringify({
						status: {
							state: "fresh",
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
								activeModels: 0,
								customModels: 0,
								catalogModels: 10,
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
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/status")) {
				return new Response(
					JSON.stringify({
						ready: true,
						indexing: false,
						phase: "Ready",
						progress: { completed: 5, total: 5 },
						indexedAt: 1000,
						durationMs: 10,
						error: null,
						totals: { sessions: 0, records: 0 },
						harnesses: [],
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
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
					SettingsProvider,
					null,
					React.createElement(
						MemoryRouter,
						{ initialEntries: ["/sessions/codex/s-1"] },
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
		);
		await sleep(80);

		// Left SessionRail is visible by default
		expect(
			container.querySelector("aside[aria-label='Sessions']"),
		).not.toBeNull();
		// Right Inspector is closed by default
		expect(container.querySelector("aside[aria-label='Inspector']")).toBeNull();

		// Collapse Left SessionRail
		const collapseBtn = container.querySelector(
			"button[aria-label='Hide session list']",
		);
		expect(collapseBtn).not.toBeNull();
		click(collapseBtn);
		await sleep(20);
		expect(container.querySelector("aside[aria-label='Sessions']")).toBeNull();

		// Expand WorkGroup and click tool step -> opens Right Inspector Sidebar
		const workToggle = Array.from(
			container.querySelectorAll("button[aria-expanded]"),
		).find((b) => b.textContent?.includes("Worked for"));
		expect(workToggle).toBeDefined();
		click(workToggle);
		await sleep(30);

		const readBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("src/index.ts"),
		);
		expect(readBtn).toBeDefined();
		click(readBtn);
		await sleep(40);

		const inspector = container.querySelector("aside[aria-label='Inspector']");
		expect(inspector).not.toBeNull();
		expect(inspector?.textContent).toContain("export const ok = true;");

		// Expand width toggle switches inspector width cleanly
		const expandWidthBtn = inspector?.querySelector(
			"button[aria-label='Expand width']",
		) as HTMLButtonElement | null;
		expect(expandWidthBtn).not.toBeNull();
		click(expandWidthBtn);
		await sleep(20);
		expect(inspector?.getAttribute("style")).toContain("700px");
		const defaultWidthBtn = inspector?.querySelector(
			"button[aria-label='Default width']",
		) as HTMLButtonElement | null;
		expect(defaultWidthBtn).not.toBeNull();
		click(defaultWidthBtn);
		await sleep(20);
		expect(inspector?.getAttribute("style")).toContain("440px");

		// Previous step button navigates back to the reasoning item
		const prevStepBtn = inspector?.querySelector(
			"button[aria-label='Previous step']",
		) as HTMLButtonElement | null;
		expect(prevStepBtn).not.toBeNull();
		expect(prevStepBtn?.disabled).toBe(false);
		click(prevStepBtn);
		await sleep(30);
		expect(inspector?.textContent).toContain("Inspecting file");

		// Next step button navigates forward again to the file read tool
		const nextStepBtn = inspector?.querySelector(
			"button[aria-label='Next step']",
		) as HTMLButtonElement | null;
		expect(nextStepBtn).not.toBeNull();
		expect(nextStepBtn?.disabled).toBe(false);
		click(nextStepBtn);
		await sleep(30);
		expect(inspector?.textContent).toContain("export const ok = true;");
	});

	test("SettingsPage renders redesigned sections and persists live/workspace preferences", async () => {
		const savedPatches: Array<Record<string, unknown>> = [];
		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/settings") && init?.method === "PUT") {
				const body = JSON.parse(String(init.body ?? "{}")) as Record<
					string,
					unknown
				>;
				savedPatches.push(body);
				return new Response(JSON.stringify(body), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/pricing")) {
				return new Response(
					JSON.stringify({
						status: {
							state: "fresh",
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
								activeModels: 0,
								customModels: 0,
								catalogModels: 10,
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
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/status")) {
				return new Response(
					JSON.stringify({
						ready: true,
						indexing: false,
						phase: "Ready",
						progress: { completed: 5, total: 5 },
						indexedAt: 1000,
						durationMs: 10,
						error: null,
						totals: { sessions: 0, records: 0 },
						harnesses: [],
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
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
								null,
								React.createElement(SettingsPage),
							),
						),
					),
				),
			),
		);
		await sleep(60);

		expect(container.textContent).toContain("Workspace");
		expect(container.textContent).toContain("Display defaults");
		expect(container.textContent).toContain("Live tracking & sync");
		expect(container.textContent).toContain("Explore & pricing");

		const liveSwitch = container.querySelector(
			"button[aria-label='Live session tracking']",
		);
		expect(liveSwitch).not.toBeNull();
		click(liveSwitch);
		await sleep(40);
		expect(savedPatches.some((p) => p.liveTrackingEnabled === false)).toBe(
			true,
		);
	});

	test("RefreshButton shows circular SVG progress while indexing and calls cancel when cancellable", async () => {
		let cancelled = false;
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/refresh/cancel")) {
				cancelled = true;
				return new Response(JSON.stringify({ cancelled: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/pricing")) {
				return new Response(
					JSON.stringify({
						status: {
							state: "fresh",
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
								activeModels: 0,
								customModels: 0,
								catalogModels: 10,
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
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/status")) {
				return new Response(
					JSON.stringify({
						ready: true,
						indexing: false,
						phase: "Ready",
						progress: { completed: 5, total: 5 },
						indexedAt: 1000,
						durationMs: 10,
						error: null,
						totals: { sessions: 0, records: 0 },
						harnesses: [],
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as typeof fetch;

		const status: StatusPayload = {
			ready: true,
			indexing: true,
			phase: "Loading codex",
			progress: {
				completed: 12,
				total: 40,
				unit: "sessions",
				activeHarness: "codex",
			},
			syncState: "syncing",
			canCancel: true,
			indexedAt: 1000,
			durationMs: null,
			error: null,
			totals: { sessions: 10, records: 20 },
			harnesses: [],
			warnings: [],
		};

		const queryClient = createClient();
		root.render(
			React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					TooltipProvider,
					null,
					React.createElement(RefreshButton, { status }),
				),
			),
		);
		await sleep(30);

		const btn = container.querySelector("button[aria-label='Cancel sync']");
		expect(btn).not.toBeNull();
		expect(btn?.querySelector("svg circle")).not.toBeNull();
		click(btn);
		await sleep(30);
		expect(cancelled).toBe(true);
	});

	test("SessionsPage renders borderless explorer with harness pills and group toggle", async () => {
		const makeTotals = (cost: number, reqs: number) => ({
			sessions: 1,
			messages: 2,
			requests: reqs,
			inputTokens: 1000,
			outputTokens: 500,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			reasoningTokens: 0,
			costUsd: cost,
			estimatedRequests: 0,
			unpricedRequests: 0,
		});

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/sessions")) {
				return new Response(
					JSON.stringify({
						indexedAt: 5000,
						warnings: [],
						sessions: [
							{
								key: "codex:s-1",
								harness: "codex",
								sessionId: "s-1",
								title: "Codex Refactor",
								cwd: "/repo-a",
								projectName: "repo-a",
								models: ["gpt-5"],
								startedAt: 1000,
								lastActivityAt: 5000,
								durationMs: 4000,
								totals: makeTotals(0.45, 2),
								isSubagent: false,
								isReview: false,
								hasTranscript: true,
								isLive: true,
							},
							{
								key: "opencode:s-2",
								harness: "opencode",
								sessionId: "s-2",
								title: "OpenCode Investigation",
								cwd: "/repo-b",
								projectName: "repo-b",
								models: ["claude-sonnet-4"],
								startedAt: 2000,
								lastActivityAt: 4000,
								durationMs: 2000,
								totals: makeTotals(0.15, 1),
								isSubagent: false,
								isReview: false,
								hasTranscript: true,
								isLive: false,
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/status")) {
				return new Response(
					JSON.stringify({
						ready: true,
						indexing: false,
						phase: "Ready",
						progress: { completed: 5, total: 5 },
						indexedAt: 5000,
						durationMs: 10,
						error: null,
						totals: { sessions: 2, records: 3 },
						harnesses: [
							{
								harness: "codex",
								available: true,
								sessions: 1,
								records: 2,
								sourcePaths: [],
								warnings: [],
							},
							{
								harness: "opencode",
								available: true,
								sessions: 1,
								records: 1,
								sourcePaths: [],
								warnings: [],
							},
						],
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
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
					SettingsProvider,
					null,
					React.createElement(
						MemoryRouter,
						{ initialEntries: ["/sessions"] },
						React.createElement(
							RangeProvider,
							null,
							React.createElement(SessionsPage),
						),
					),
				),
			),
		);
		await sleep(80);

		expect(container.textContent).toContain("Codex Refactor");
		expect(container.textContent).toContain("repo-a");
		expect(container.textContent).toContain("repo-b");

		// Click OpenCode quick-filter pill -> filters to OpenCode only
		const opencodePill = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.includes("OpenCode"),
		);
		expect(opencodePill).toBeDefined();
		click(opencodePill);
		await sleep(40);
		expect(container.textContent).toContain("OpenCode Investigation");
		expect(container.textContent).not.toContain("Codex Refactor");
	});

	test("formatDisplayPath strips redundant cwd prefix even when input is tilde-compressed", () => {
		expect(
			formatDisplayPath(
				"/Users/alikia/Code/coding-tokens/app/components/time-range-picker.tsx",
				"/Users/alikia/Code/coding-tokens",
			),
		).toBe("app/components/time-range-picker.tsx");
		expect(
			formatDisplayPath(
				"~/Code/coding-tokens/src/providers/antigravity/discovery.ts",
				"/Users/alikia/Code/coding-tokens",
			),
		).toBe("src/providers/antigravity/discovery.ts");
		expect(
			formatDisplayPath(
				"/Users/alikia/other-repo/file.ts",
				"/Users/alikia/Code/coding-tokens",
			),
		).toBe("~/other-repo/file.ts");
		expect(
			formatCompactSubagentTitle(
				"Subagent: Swarm Worker (verifier)",
				"verifier",
			),
		).toBe("Swarm Worker (verifier)");
		expect(formatCompactSubagentTitle("Subagent: explorer", "explorer")).toBe(
			"explorer",
		);
	});
});
