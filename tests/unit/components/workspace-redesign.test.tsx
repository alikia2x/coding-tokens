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
const { formatCalmTarget, formatCompactSubagentTitle, formatDisplayPath } =
	await import("~/components/tool-renderers");
const { TurnWorkGroup } = await import("~/components/work-group");
const { TurnMinimap } = await import("~/components/turn-minimap");
const { SessionList } = await import("~/components/sessions/session-list");
const { SessionRoleBadge } = await import("~/components/session-role-badge");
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
		const leftRail = container.querySelector("aside[aria-label='Sessions']");
		expect(leftRail).not.toBeNull();
		expect(leftRail?.getAttribute("aria-hidden")).toBe("false");
		// Right Inspector is closed by default (smoothly collapsed to 0px)
		const initialInspector = container.querySelector(
			"aside[aria-label='Inspector']",
		);
		expect(initialInspector?.getAttribute("aria-hidden")).toBe("true");
		expect(initialInspector?.getAttribute("style")).toContain("0px");

		// Collapse Left SessionRail (from inside SessionRail header)
		const collapseBtn = container.querySelector(
			"button[aria-label='Hide session list']",
		);
		expect(collapseBtn).not.toBeNull();
		click(collapseBtn);
		await sleep(20);
		expect(leftRail?.getAttribute("aria-hidden")).toBe("true");
		expect(leftRail?.getAttribute("style")).toContain("0px");
		expect(
			container.querySelector("button[aria-label='Show session list']"),
		).not.toBeNull();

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
		expect(
			inspector?.querySelector("button[aria-label='Expand width']"),
		).toBeNull();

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

		const syncTab = Array.from(container.querySelectorAll("nav button")).find(
			(button) => button.textContent?.includes("Live tracking & sync"),
		);
		expect(syncTab).toBeDefined();
		click(syncTab);
		await sleep(30);

		const liveSwitch = container.querySelector(
			"button[aria-label='Live session tracking']",
		);
		expect(liveSwitch).not.toBeNull();
		click(liveSwitch);
		await sleep(40);
		expect(savedPatches.some((p) => p.liveTrackingEnabled === false)).toBe(
			true,
		);

		const workspaceTab = Array.from(
			container.querySelectorAll("nav button"),
		).find((button) => button.textContent?.includes("Workspace"));
		expect(workspaceTab).toBeDefined();
		click(workspaceTab);
		await sleep(30);

		const sidebarSwitch = container.querySelector(
			"button[aria-label='Open session list sidebar']",
		);
		expect(sidebarSwitch).not.toBeNull();
		click(sidebarSwitch);
		await sleep(40);
		expect(
			savedPatches.some((p) => p.defaultSessionSidebarOpen === false),
		).toBe(true);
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
		expect(formatCalmTarget('{"focus":"Completing Stage 3"}')).toBe(
			"Completing Stage 3",
		);
		expect(formatCalmTarget("`bun run typecheck`")).toBe("bun run typecheck");
	});

	test("TurnWorkGroup hides sub-second latency on timeline rows and splits two-tone file paths", async () => {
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
							items: [
								{
									id: "tool-fast",
									order: 1,
									turnId: "t1",
									role: "assistant",
									kind: "tool_call",
									phase: "intermediate",
									text: null,
									name: "read_file",
									inputText: null,
									outputText: null,
									toolCallId: "tc-1",
									category: "read",
									status: null,
									truncated: false,
									operations: [
										{
											verb: "read",
											rawName: "read_file",
											target: "app/components/sessions/session-rail.tsx",
										},
									],
									timestamp: 1_700_000_000_000,
									durationMs: 12,
								},
								{
									id: "tool-slow",
									order: 2,
									turnId: "t1",
									role: "assistant",
									kind: "tool_call",
									phase: "intermediate",
									text: null,
									name: "run_command",
									inputText: null,
									outputText: null,
									toolCallId: "tc-2",
									category: "command",
									status: null,
									truncated: false,
									operations: [
										{
											verb: "command",
											rawName: "run_command",
											target: "bun run build",
										},
									],
									timestamp: 1_700_000_002_000,
									durationMs: 1450,
								},
							],
						}),
					),
				),
			),
		);
		await sleep(30);
		const toggle = container.querySelector("button[aria-expanded]");
		expect(toggle).not.toBeNull();
		click(toggle);
		await sleep(30);
		const text = container.textContent ?? "";
		expect(text).not.toContain("12ms");
		expect(text).toContain("1.45s");
		expect(text).toContain("app/components/sessions/");
		expect(text).toContain("session-rail.tsx");
	});

	test("TurnMinimap opens hover preview popover and shifts sliding turn window cleanly on jump", async () => {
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

		const turns = Array.from({ length: 60 }, (_, i) => ({
			id: `turn-${i}`,
			index: i,
			startedAt: 1_700_000_000_000 + i * 60_000,
			endedAt: 1_700_000_030_000 + i * 60_000,
			requests: 1,
			totals: makeTotals(0.05),
			models: ["gpt-5"],
		}));

		const items: DetailItem[] = turns.flatMap((turn, i) => [
			{
				id: `u-${i}`,
				order: i * 2 + 1,
				turnId: turn.id,
				role: "user" as const,
				kind: "message" as const,
				phase: "unknown" as const,
				text: `User prompt number ${i}`,
				name: null,
				inputText: null,
				outputText: null,
				toolCallId: null,
				category: null,
				status: null,
				timestamp: turn.startedAt,
				truncated: false,
			},
			{
				id: `a-${i}`,
				order: i * 2 + 2,
				turnId: turn.id,
				role: "assistant" as const,
				kind: "message" as const,
				phase: "final" as const,
				text: `Assistant reply number ${i}`,
				name: null,
				inputText: null,
				outputText: null,
				toolCallId: null,
				category: null,
				status: null,
				timestamp: turn.endedAt,
				truncated: false,
			},
		]);

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/sessions/codex/long-1")) {
				return new Response(
					JSON.stringify({
						summary: {
							key: "codex:long-1",
							harness: "codex",
							sessionId: "long-1",
							title: "Long Multi-Turn Session",
							cwd: "/repo",
							projectName: "repo",
							models: ["gpt-5"],
							startedAt: 1_700_000_000_000,
							lastActivityAt: 1_700_001_500_000,
							durationMs: 1_500_000,
							totals: makeTotals(1.25),
							isSubagent: false,
							isReview: false,
							hasTranscript: true,
						},
						stats: {
							turns: turns.length,
							toolCalls: 0,
							commandCalls: 0,
							readCalls: 0,
							writeCalls: 0,
							otherCalls: 0,
							models: [{ model: "gpt-5", totals: makeTotals(1.25) }],
						},
						level: "agent_full",
						items,
						turns,
						totalItems: items.length,
						truncated: false,
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/sessions")) {
				return new Response(
					JSON.stringify({ indexedAt: 5000, warnings: [], sessions: [] }),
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
						{ initialEntries: ["/sessions/codex/long-1"] },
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

		// Initially only first 8 turns are mounted (0..7)
		expect(container.querySelector("[data-turn-index='0']")).not.toBeNull();
		expect(container.querySelector("[data-turn-index='7']")).not.toBeNull();
		expect(container.querySelector("[data-turn-index='30']")).toBeNull();

		// Active group (0..11) is auto-expanded into individual dots; remaining groups are capsules
		const minimapNav = container.querySelector(
			"nav[aria-label='Jump to turn']",
		);
		expect(minimapNav).not.toBeNull();
		expect(
			minimapNav?.querySelector("button[data-minimap-dot='0']"),
		).not.toBeNull();
		expect(
			minimapNav?.querySelector("button[data-minimap-dot='11']"),
		).not.toBeNull();
		expect(
			minimapNav?.querySelector("button[data-minimap-dot='25']"),
		).toBeNull();

		// Hover group capsule 2 (turns 25-36) to reveal group turn list without session title
		const group2Capsule = minimapNav?.querySelector(
			"button[data-minimap-group='2']",
		);
		expect(group2Capsule).not.toBeNull();
		group2Capsule?.dispatchEvent(
			new win.MouseEvent("mouseover", { bubbles: true }) as unknown as Event,
		);
		await sleep(30);

		expect(minimapNav?.textContent).not.toContain("Long Multi-Turn Session");
		expect(minimapNav?.textContent).toContain("Turns 25 - 36");
		expect(minimapNav?.textContent).toContain("User prompt number 30");
		expect(minimapNav?.textContent).not.toContain("User prompt number 0");

		// Click turn 30 in the popover -> shifts sliding window around turn 30
		const turn30Btn = minimapNav?.querySelector(
			"button[data-minimap-pos='30']",
		);
		expect(turn30Btn).not.toBeNull();
		click(turn30Btn);
		await sleep(40);

		expect(container.querySelector("[data-turn-index='30']")).not.toBeNull();
		expect(container.querySelector("[data-turn-index='25']")).not.toBeNull();
		expect(container.querySelector("[data-turn-index='0']")).toBeNull();
		// No manual Load earlier turns button (bidirectional auto-load sentinel instead)
		expect(container.textContent).not.toContain("Load earlier turns");

		// Clicking collapsed group 4 capsule expands group 4 into individual dots
		const group4Capsule = minimapNav?.querySelector(
			"button[data-minimap-group='4']",
		);
		expect(group4Capsule).not.toBeNull();
		click(group4Capsule);
		await sleep(30);
		expect(
			minimapNav?.querySelector("button[data-minimap-dot='48']"),
		).not.toBeNull();
		expect(
			minimapNav?.querySelector("button[data-minimap-group='4']"),
		).toBeNull();
	});

	test("TurnMinimap renders ungrouped dots within capacity and shows scroll arrows only on track overflow", async () => {
		const entries = Array.from({ length: 20 }, (_, i) => ({
			id: `e-${i}`,
			index: i,
			startedAt: 1_700_000_000_000 + i * 60_000,
			promptText: `Prompt ${i}`,
		}));

		root.render(
			React.createElement(TurnMinimap, {
				entries,
				activeTurnIndex: 2,
				onSelectTurn: () => {},
			}),
		);
		await sleep(30);

		const minimapNav = container.querySelector(
			"nav[aria-label='Jump to turn']",
		);
		expect(minimapNav).not.toBeNull();
		// 20 entries fits within default capacity -> all individual dots, zero capsules
		expect(
			minimapNav?.querySelectorAll("button[data-minimap-dot]").length,
		).toBe(20);
		expect(
			minimapNav?.querySelectorAll("button[data-minimap-group]").length,
		).toBe(0);
		// Non-overflowing track renders NO scroll arrows at all
		expect(
			minimapNav?.querySelector("button[aria-label='Previous step']"),
		).toBeNull();
		expect(
			minimapNav?.querySelector("button[aria-label='Next step']"),
		).toBeNull();

		// Hovering individual dot 5 opens compact turn preview without session title
		const dot5 = minimapNav?.querySelector("button[data-minimap-dot='5']");
		expect(dot5).not.toBeNull();
		dot5?.dispatchEvent(
			new win.MouseEvent("mouseover", { bubbles: true }) as unknown as Event,
		);
		await sleep(20);
		expect(minimapNav?.textContent).toContain("Turn 6");
		expect(minimapNav?.textContent).toContain("Prompt 5");

		// Simulate overflowing track -> arrows appear strictly for scrollable directions
		const track = minimapNav?.querySelector("div.overflow-y-auto") as
			| (HTMLDivElement & { scrollBy?: (opts: unknown) => void })
			| null;
		expect(track).not.toBeNull();
		if (track) {
			Object.defineProperty(track, "scrollHeight", {
				value: 600,
				configurable: true,
			});
			Object.defineProperty(track, "clientHeight", {
				value: 240,
				configurable: true,
			});
			Object.defineProperty(track, "scrollTop", {
				value: 0,
				writable: true,
				configurable: true,
			});
			track.dispatchEvent(new win.Event("scroll") as unknown as Event);
			await sleep(20);
			expect(
				minimapNav?.querySelector("button[aria-label='Previous step']"),
			).toBeNull();
			expect(
				minimapNav?.querySelector("button[aria-label='Next step']"),
			).not.toBeNull();

			track.scrollTop = 100;
			track.dispatchEvent(new win.Event("scroll") as unknown as Event);
			await sleep(20);
			expect(
				minimapNav?.querySelector("button[aria-label='Previous step']"),
			).not.toBeNull();
			expect(
				minimapNav?.querySelector("button[aria-label='Next step']"),
			).not.toBeNull();
		}
	});

	test("TurnMinimap anchors hover/focus previews dynamically to target Y, updates on scroll, clamps bounds, and bridges group hover", async () => {
		const entries = Array.from({ length: 60 }, (_, i) => ({
			id: `e-${i}`,
			index: i,
			startedAt: 1_700_000_000_000 + i * 60_000,
			promptText: `Prompt ${i}`,
		}));

		const origGetBCR = win.HTMLElement.prototype.getBoundingClientRect;
		const makeRect = (top: number, height: number) =>
			new win.DOMRect(0, top, 20, height);

		let trackScrollTop = 0;
		let popoverHeight = 100;
		const navRect = makeRect(40, 500); // [40, 540]
		const wrapperRect = makeRect(40, 500);

		win.HTMLElement.prototype.getBoundingClientRect = function (
			this: HTMLElement,
		) {
			if (this.tagName === "NAV") return navRect;
			if (
				this.tagName === "DIV" &&
				this.parentElement?.tagName === "NAV" &&
				this.classList.contains("relative")
			) {
				return wrapperRect;
			}
			if (this.tagName === "SECTION") {
				return makeRect(0, popoverHeight);
			}
			const dotAttr = this.getAttribute("data-minimap-dot");
			if (dotAttr !== null) {
				const pos = Number(dotAttr);
				// dot 0 sits near top edge (top: 42 -> center 47), later dots move down
				return makeRect(42 + pos * 24 - trackScrollTop, 10);
			}
			const groupAttr = this.getAttribute("data-minimap-group");
			if (groupAttr !== null) {
				const idx = Number(groupAttr);
				return makeRect(320 + idx * 36 - trackScrollTop, 16);
			}
			return origGetBCR.call(this);
		} as typeof origGetBCR;

		try {
			root.render(
				React.createElement(TurnMinimap, {
					entries,
					activeTurnIndex: 2,
					onSelectTurn: () => {},
				}),
			);
			await sleep(30);

			const minimapNav = container.querySelector(
				"nav[aria-label='Jump to turn']",
			);
			expect(minimapNav).not.toBeNull();

			// 1. Hovering dot 4 (center = 42 + 4*24 + 5 = 143, relative to wrapper top 40 => 103px)
			const dot4 = minimapNav?.querySelector("button[data-minimap-dot='4']");
			expect(dot4).not.toBeNull();
			dot4?.dispatchEvent(
				new win.MouseEvent("mouseover", { bubbles: true }) as unknown as Event,
			);
			await sleep(20);

			let popover = minimapNav?.querySelector("section") as HTMLElement | null;
			expect(popover).not.toBeNull();
			expect(popover?.className).not.toContain("top-1/2");
			expect(popover?.style.top).toBe("103px");

			// 2. Focusing dot 10 moves preview to dot 10's Y (center = 42 + 240 + 5 = 287 => 247px)
			const dot10 = minimapNav?.querySelector("button[data-minimap-dot='10']");
			expect(dot10).not.toBeNull();
			dot10?.dispatchEvent(
				new win.FocusEvent("focusin", { bubbles: true }) as unknown as Event,
			);
			await sleep(20);

			popover = minimapNav?.querySelector("section") as HTMLElement | null;
			expect(popover?.style.top).toBe("247px");

			// 3. Scrolling track by 60px shifts focused dot 10 up by 60px => 187px
			const track = minimapNav?.querySelector(
				"div.overflow-y-auto",
			) as HTMLDivElement | null;
			expect(track).not.toBeNull();
			trackScrollTop = 60;
			track?.dispatchEvent(new win.Event("scroll") as unknown as Event);
			await sleep(20);

			popover = minimapNav?.querySelector("section") as HTMLElement | null;
			expect(popover?.style.top).toBe("187px");

			// 4. Top dot clamping: dot 0 center = 47 (< nav.top 40 + halfHeight 50 = 90)
			// Clamped center = 90 => 90 - 40 = 50px (so top edge stays at nav.top = 40)
			trackScrollTop = 0;
			const dot0 = minimapNav?.querySelector("button[data-minimap-dot='0']");
			dot0?.dispatchEvent(
				new win.MouseEvent("mouseover", { bubbles: true }) as unknown as Event,
			);
			await sleep(20);

			popover = minimapNav?.querySelector("section") as HTMLElement | null;
			expect(popover?.style.top).toBe("50px");

			// 5. Group capsule preview anchors dynamically, clamps at bottom, and keeps open via hover bridge
			popoverHeight = 260;
			const group4 = minimapNav?.querySelector(
				"button[data-minimap-group='4']",
			);
			expect(group4).not.toBeNull();
			// group 4 center = 320 + 4*36 + 8 = 472; nav.bottom 540 - halfHeight 130 = 410 => clamped 410 - 40 = 370px
			group4?.dispatchEvent(
				new win.MouseEvent("mouseover", { bubbles: true }) as unknown as Event,
			);
			await sleep(20);

			popover = minimapNav?.querySelector("section") as HTMLElement | null;
			expect(popover).not.toBeNull();
			expect(popover?.className).toContain("left-7");
			expect(popover?.className).not.toContain("top-1/2");
			expect(popover?.style.top).toBe("370px");

			const bridge = popover?.querySelector("[data-minimap-bridge='true']");
			expect(bridge).not.toBeNull();

			// Leaving nav triggers 140ms close timer, cancelled immediately by entering the hover bridge
			minimapNav?.dispatchEvent(
				new win.MouseEvent("mouseout", { bubbles: true }) as unknown as Event,
			);
			bridge?.dispatchEvent(
				new win.MouseEvent("mouseover", { bubbles: true }) as unknown as Event,
			);
			await sleep(180);
			expect(minimapNav?.querySelector("section")).not.toBeNull();
		} finally {
			win.HTMLElement.prototype.getBoundingClientRect = origGetBCR;
		}
	});

	test("SessionRoleBadge renders a single non-redundant badge and omits when title matches role", async () => {
		root.render(
			React.createElement(
				"div",
				null,
				React.createElement(SessionRoleBadge, {
					isReview: false,
					isSubagent: true,
					subagentRole: "Monorepo Architect Writer",
					title: "Monorepo Architect Writer",
				}),
				React.createElement(SessionRoleBadge, {
					isReview: false,
					isSubagent: true,
					subagentRole: "verifier",
					title: "Verify build and tests",
				}),
			),
		);
		await sleep(20);
		expect(container.textContent).not.toContain("Monorepo Architect Writer");
		expect(container.textContent).toContain("verifier");
		expect(container.textContent).not.toContain("Subagent");
	});

	test("SessionList does not auto-inject or expand subagents when includeInternal is false", async () => {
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

		const parentSession = {
			key: "codex:p-1",
			harness: "codex" as const,
			sessionId: "p-1",
			title: "Parent Architecture Task",
			cwd: "/repo",
			projectName: "repo",
			models: ["gpt-5"],
			startedAt: 1000,
			lastActivityAt: 5000,
			durationMs: 4000,
			totals: makeTotals(1.2),
			isSubagent: false,
			isReview: false,
			hasTranscript: true,
		};
		const childSession = {
			key: "codex:sub-99",
			harness: "codex" as const,
			sessionId: "sub-99",
			parentSessionId: "p-1",
			title: "Subagent: Swarm Worker (verifier)",
			cwd: "/repo",
			projectName: "repo",
			models: ["gpt-5"],
			startedAt: 2000,
			lastActivityAt: 4000,
			durationMs: 2000,
			totals: makeTotals(0.3),
			isSubagent: true,
			isReview: false,
			subagentRole: "verifier",
			hasTranscript: true,
		};

		// First verify SessionList does not inject or auto-expand subagents when includeInternal is false
		const queryClient = createClient();
		const childrenMap = new Map([["codex:p-1", [childSession]]]);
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
						React.createElement(SessionList, {
							loading: false,
							filtered: [parentSession],
							groups: null,
							expandedGroups: new Set<string>(),
							forceExpand: false,
							snippets: {},
							terms: [],
							hasFilters: false,
							includeInternal: false,
							childrenByParentKey: childrenMap,
							onToggleGroup: () => {},
							onClearFilters: () => {},
						}),
					),
				),
			),
		);
		await sleep(30);
		expect(container.textContent).toContain("Parent Architecture Task");
		expect(container.textContent).not.toContain("Swarm Worker");
		expect(
			container.querySelector("button[aria-label='Subagents']"),
		).toBeNull();
	});

	test("SessionRail supports 1:1 drag resize without subagents and InspectorSidebar toggles wrapLines cleanly", async () => {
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

		const parentSession = {
			key: "codex:p-1",
			harness: "codex" as const,
			sessionId: "p-1",
			title: "Parent Architecture Task",
			cwd: "/repo",
			projectName: "repo",
			models: ["gpt-5"],
			startedAt: 1000,
			lastActivityAt: 5000,
			durationMs: 4000,
			totals: makeTotals(1.2),
			isSubagent: false,
			isReview: false,
			hasTranscript: true,
		};
		const childSession = {
			key: "codex:sub-99",
			harness: "codex" as const,
			sessionId: "sub-99",
			parentSessionId: "p-1",
			title: "Subagent: Swarm Worker (verifier)",
			cwd: "/repo",
			projectName: "repo",
			models: ["gpt-5"],
			startedAt: 2000,
			lastActivityAt: 4000,
			durationMs: 2000,
			totals: makeTotals(0.3),
			isSubagent: true,
			isReview: false,
			subagentRole: "verifier",
			hasTranscript: true,
		};

		const queryClient = createClient();

		// Test SessionRail + InspectorSidebar drag resize + WrapText toggle
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/sessions/codex/p-1")) {
				return new Response(
					JSON.stringify({
						summary: parentSession,
						stats: {
							turns: 1,
							toolCalls: 1,
							commandCalls: 0,
							readCalls: 1,
							writeCalls: 0,
							otherCalls: 0,
							models: [{ model: "gpt-5", totals: makeTotals(1.2) }],
						},
						level: "agent_full",
						items: [
							{
								id: "tc-wrap",
								order: 1,
								turnId: "t1",
								role: "tool",
								kind: "tool_call",
								phase: "intermediate",
								text: null,
								name: "read_file",
								inputText: '{"path":"src/long.ts"}',
								outputText: `1: const veryLongLine = "${"x".repeat(120)}";`,
								toolCallId: "call-wrap",
								category: "read",
								status: null,
								operations: [
									{
										verb: "read",
										rawName: "read_file",
										target: "src/long.ts",
										detailKind: "file_read",
										filePath: "src/long.ts",
										contentPreview: `1: const veryLongLine = "${"x".repeat(120)}";`,
									},
								],
								timestamp: 2000,
								durationMs: 41,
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
								totals: makeTotals(1.2),
								models: ["gpt-5"],
							},
						],
						childSessions: [
							{
								key: "codex:sub-99",
								harness: "codex",
								sessionId: "sub-99",
								title: "Subagent: Swarm Worker (verifier)",
								isSubagent: true,
								isReview: false,
								subagentRole: "verifier",
								startedAt: 2000,
								lastActivityAt: 4000,
								totals: makeTotals(0.3),
								hasTranscript: true,
							},
						],
						totalItems: 1,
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
						sessions: [parentSession, childSession],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as typeof fetch;

		root.render(
			React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					SettingsProvider,
					null,
					React.createElement(
						MemoryRouter,
						{ initialEntries: ["/sessions/codex/p-1"] },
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

		const leftRail = container.querySelector(
			"aside[aria-label='Sessions']",
		) as HTMLElement | null;
		expect(leftRail).not.toBeNull();
		expect(leftRail?.getAttribute("style")).toContain("260px");
		// Subagents are NOT auto-injected or expanded inside SessionRail
		expect(leftRail?.textContent).not.toContain("Swarm Worker");

		// Drag-resize SessionRail handle
		const railHandle = leftRail?.querySelector(
			"hr[aria-orientation='vertical']",
		);
		expect(railHandle).not.toBeNull();
		railHandle?.dispatchEvent(
			new win.PointerEvent("pointerdown", {
				bubbles: true,
				clientX: 260,
				pointerId: 1,
			}) as unknown as Event,
		);
		await sleep(10);
		expect(leftRail?.className).toContain("transition-none");
		window.dispatchEvent(
			new win.PointerEvent("pointermove", {
				bubbles: true,
				clientX: 340,
				pointerId: 1,
			}) as unknown as Event,
		);
		await sleep(10);
		expect(useAppStore.getState().sessionWorkspace.leftSidebarWidth).toBe(340);
		expect(leftRail?.getAttribute("style")).toContain("340px");
		window.dispatchEvent(
			new win.PointerEvent("pointerup", {
				bubbles: true,
				pointerId: 1,
			}) as unknown as Event,
		);
		await sleep(10);

		// Expand TurnWorkGroup, then open InspectorSidebar via the read_file tool row
		const workToggle = Array.from(
			container.querySelectorAll("button[aria-expanded]"),
		).find((b) => b.textContent?.includes("Read files"));
		expect(workToggle).toBeDefined();
		click(workToggle);
		await sleep(30);

		const readBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("src/long.ts"),
		);
		expect(readBtn).toBeDefined();
		click(readBtn);
		await sleep(40);

		const inspector = container.querySelector(
			"aside[aria-label='Inspector']",
		) as HTMLElement | null;
		expect(inspector).not.toBeNull();
		// Decluttered header: no latency badge "41ms" or "1 / 1" counter clutter
		expect(inspector?.textContent).not.toContain("41ms");
		expect(inspector?.textContent).not.toContain("1 / 1");

		// Structured tab has crisp active token class
		const structuredTab = Array.from(
			inspector?.querySelectorAll("button") ?? [],
		).find((b) => b.textContent?.trim() === "Structured");
		expect(structuredTab?.className).toContain("bg-tab-active");

		// Wrap lines toggle switches CodeViewer between wrapped and unwrapped
		const wrapBtn = inspector?.querySelector(
			"button[aria-label='Wrap lines']",
		) as HTMLButtonElement | null;
		expect(wrapBtn).not.toBeNull();
		expect(wrapBtn?.getAttribute("aria-pressed")).toBe("true");
		expect(inspector?.innerHTML).toContain("whitespace-pre-wrap");

		click(wrapBtn);
		await sleep(20);
		expect(wrapBtn?.getAttribute("aria-pressed")).toBe("false");
		expect(inspector?.innerHTML).not.toContain("whitespace-pre-wrap");

		// Drag-resize InspectorSidebar handle
		const inspectorHandle = inspector?.querySelector(
			"hr[aria-orientation='vertical']",
		);
		expect(inspectorHandle).not.toBeNull();
		inspectorHandle?.dispatchEvent(
			new win.PointerEvent("pointerdown", {
				bubbles: true,
				clientX: 900,
				pointerId: 2,
			}) as unknown as Event,
		);
		await sleep(10);
		expect(inspector?.className).toContain("transition-none");
		window.dispatchEvent(
			new win.PointerEvent("pointermove", {
				bubbles: true,
				clientX: 780,
				pointerId: 2,
			}) as unknown as Event,
		);
		await sleep(10);
		expect(useAppStore.getState().sessionWorkspace.inspectorWidth).toBe(560);
		expect(inspector?.getAttribute("style")).toContain("560px");
		window.dispatchEvent(
			new win.PointerEvent("pointerup", {
				bubbles: true,
				pointerId: 2,
			}) as unknown as Event,
		);
	});
});
