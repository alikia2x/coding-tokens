import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type { DetailItem, LinkedSessionSummary } from "@shared/types";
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
const { ChatMarkdown } = await import("~/components/markdown/chat-markdown");
const { SessionUsagePanel } = await import("~/components/session-usage-panel");
const { InspectorSidebar } = await import(
	"~/components/sessions/inspector-sidebar"
);
const { TurnWorkGroup } = await import("~/components/work-group");
const { HarnessesPage } = await import("~/pages/harnesses");
const { ModelsPage } = await import("~/pages/models");
const { ProjectsPage } = await import("~/pages/projects");
const { SessionDetailPage } = await import("~/pages/session-detail");
const { TooltipProvider } = await import("~/components/ui/tooltip");
const { RangeProvider } = await import("~/lib/range");
const { SettingsProvider } = await import("~/lib/settings");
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

const zeroTotals = {
	sessions: 1,
	messages: 2,
	requests: 1,
	inputTokens: 100,
	outputTokens: 50,
	cacheReadTokens: 0,
	cacheWriteTokens: 0,
	reasoningTokens: 0,
	costUsd: 0.25,
	estimatedRequests: 0,
	unpricedRequests: 0,
};

describe("Inspector Subagent & File Navigation Suite", () => {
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

	test("store manages inspectedHistory stack, cap, backInspector, and harnessesPage.sort", () => {
		const store = useAppStore.getState();
		expect(store.harnessesPage.sort).toEqual({
			key: "cost",
			direction: "desc",
		});
		store.setHarnessesSort({ key: "tokens", direction: "asc" });
		expect(useAppStore.getState().harnessesPage.sort).toEqual({
			key: "tokens",
			direction: "asc",
		});

		store.openInspector({
			kind: "file",
			id: "file:a.ts",
			path: "a.ts",
		});
		expect(useAppStore.getState().sessionWorkspace.inspectedHistory).toEqual(
			[],
		);

		// Push 22 distinct items with pushHistory: true -> capped at 20
		for (let i = 1; i <= 22; i += 1) {
			useAppStore.getState().openInspector(
				{
					kind: "file",
					id: `file:f-${i}.ts`,
					path: `f-${i}.ts`,
				},
				"structured",
				{ pushHistory: true },
			);
		}
		const stateAfter = useAppStore.getState().sessionWorkspace;
		expect(stateAfter.inspectedTarget?.id).toBe("file:f-22.ts");
		expect(stateAfter.inspectedHistory).toHaveLength(20);
		expect(stateAfter.inspectedHistory[0]?.id).toBe("file:f-2.ts");

		useAppStore.getState().backInspector();
		expect(useAppStore.getState().sessionWorkspace.inspectedTarget?.id).toBe(
			"file:f-21.ts",
		);
		expect(
			useAppStore.getState().sessionWorkspace.inspectedHistory,
		).toHaveLength(19);

		useAppStore.getState().clearInspectorHistory();
		expect(useAppStore.getState().sessionWorkspace.inspectedHistory).toEqual(
			[],
		);
	});

	test("InspectorSidebar hides WrapText and CopyButton on empty & subagent views, shows them on file view, and supports drill-down + Back", async () => {
		const childSession: LinkedSessionSummary = {
			key: "codex:sub-1",
			harness: "codex",
			sessionId: "sub-1",
			title: "Subagent: Code Reviewer",
			isSubagent: true,
			isReview: false,
			subagentRole: "reviewer",
			startedAt: 1000,
			lastActivityAt: 2000,
			totals: zeroTotals,
			hasTranscript: true,
		};

		let scrolledToLineElement = false;
		const origScrollIntoView = Element.prototype.scrollIntoView;
		Element.prototype.scrollIntoView = function (this: Element) {
			if (this.getAttribute("data-line-number") === "2") {
				scrolledToLineElement = true;
			}
		};

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/sessions/codex/sub-1")) {
				return new Response(
					JSON.stringify({
						summary: {
							...childSession,
							cwd: "/repo",
							projectName: "repo",
							models: ["gpt-5"],
							durationMs: 1000,
						},
						stats: {
							turns: 1,
							toolCalls: 0,
							commandCalls: 0,
							readCalls: 0,
							writeCalls: 0,
							otherCalls: 0,
							models: [],
						},
						level: "agent_full",
						items: [
							{
								id: "sub-msg-1",
								order: 1,
								turnId: "t1",
								role: "assistant",
								kind: "message",
								phase: "final",
								text: "Checked [app.ts](src/app.ts#L2-L3)",
								name: null,
								inputText: null,
								outputText: null,
								toolCallId: null,
								category: null,
								status: null,
								timestamp: 1500,
								truncated: false,
							},
						],
						turns: [
							{
								id: "t1",
								index: 0,
								startedAt: 1000,
								endedAt: 2000,
								requests: 1,
								totals: zeroTotals,
								models: ["gpt-5"],
							},
						],
						totalItems: 1,
						truncated: false,
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/files/preview")) {
				return new Response(
					JSON.stringify({
						path: "src/app.ts",
						resolvedPath: "/repo/src/app.ts",
						content: "const line1 = 1;\nconst line2 = 2;\nconst line3 = 3;\n",
						truncated: false,
						lineCount: 3,
						sizeBytes: 51,
						binary: false,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		try {
			useAppStore.setState((state) => ({
				sessionWorkspace: {
					...state.sessionWorkspace,
					inspectorOpen: true,
					inspectedTarget: null,
					inspectedHistory: [],
				},
			}));

			const queryClient = createClient();
			root.render(
				React.createElement(
					QueryClientProvider,
					{ client: queryClient },
					React.createElement(
						MemoryRouter,
						null,
						React.createElement(
							TooltipProvider,
							null,
							React.createElement(InspectorSidebar, {
								sessionCwd: "/repo",
								harness: "codex",
								childSessions: [childSession],
							}),
						),
					),
				),
			);
			await sleep(40);

			const inspector = container.querySelector(
				"aside[aria-label='Inspector']",
			) as HTMLElement | null;
			expect(inspector).not.toBeNull();
			// Empty state: NO WrapText, NO CopyButton, and DOES show subagents list
			expect(
				inspector?.querySelector("button[aria-label='Wrap lines']"),
			).toBeNull();
			expect(inspector?.querySelector("button[aria-label='Copy']")).toBeNull();
			expect(inspector?.textContent).toContain("Subagents in this session");

			const subagentRow = Array.from(
				inspector?.querySelectorAll("button") ?? [],
			).find((b) => b.textContent?.includes("Code Reviewer"));
			expect(subagentRow).toBeDefined();
			click(subagentRow);
			await sleep(50);

			// Subagent view: NO WrapText, NO CopyButton, shows Open in main view link
			expect(
				inspector?.querySelector("button[aria-label='Wrap lines']"),
			).toBeNull();
			expect(inspector?.querySelector("button[aria-label='Copy']")).toBeNull();
			expect(inspector?.textContent).toContain("Open in main view");

			// Click file link inside subagent transcript -> drills into InspectorFileView + pushes history
			const fileLink = Array.from(inspector?.querySelectorAll("a") ?? []).find(
				(a) => a.textContent?.includes("app.ts"),
			);
			expect(fileLink).toBeDefined();
			click(fileLink);
			await sleep(60);

			expect(
				useAppStore.getState().sessionWorkspace.inspectedTarget?.kind,
			).toBe("file");
			expect(
				useAppStore.getState().sessionWorkspace.inspectedHistory,
			).toHaveLength(1);
			expect(
				inspector?.querySelector("button[aria-label='Wrap lines']"),
			).not.toBeNull();
			expect(
				inspector?.querySelector("button[aria-label='Copy']"),
			).not.toBeNull();
			expect(inspector?.textContent).toContain("Reveal in Finder");
			expect(inspector?.textContent).toContain("const line2 = 2;");
			expect(scrolledToLineElement).toBe(true);

			// Back button returns to subagent view
			const backBtn = inspector?.querySelector(
				"button[aria-label='Back']",
			) as HTMLButtonElement | null;
			expect(backBtn).not.toBeNull();
			click(backBtn);
			await sleep(30);
			expect(
				useAppStore.getState().sessionWorkspace.inspectedTarget?.kind,
			).toBe("subagent");
			expect(
				useAppStore.getState().sessionWorkspace.inspectedHistory,
			).toHaveLength(0);
		} finally {
			Element.prototype.scrollIntoView = origScrollIntoView;
		}
	});

	test("ChatMarkdown intercepts conversation:// and file links while keeping http(s) external", async () => {
		const childSession: LinkedSessionSummary = {
			key: "codex:sub-2",
			harness: "codex",
			sessionId: "sub-2",
			title: "Subagent: Explorer",
			isSubagent: true,
			isReview: false,
			startedAt: 1000,
			lastActivityAt: 2000,
			totals: zeroTotals,
			hasTranscript: true,
		};

		root.render(
			React.createElement(ChatMarkdown, {
				content:
					"See [file](./src/main.ts#L10-L20), [pkg](package.json:10), [win](C:\\repo\\src\\main.ts:42), [uri](file:///repo/README.md#L5), [agent](conversation://sub-2), and [docs](https://example.com).",
				sessionCwd: "/repo",
				childSessions: [childSession],
				harness: "codex",
			}),
		);
		await sleep(20);

		const links = Array.from(container.querySelectorAll("a"));
		const fileAnchor = links.find((a) => a.textContent === "file");
		const pkgAnchor = links.find((a) => a.textContent === "pkg");
		const winAnchor = links.find((a) => a.textContent === "win");
		const uriAnchor = links.find((a) => a.textContent === "uri");
		const agentAnchor = links.find((a) => a.textContent === "agent");
		const docsAnchor = links.find((a) => a.textContent === "docs");

		expect(docsAnchor?.getAttribute("target")).toBe("_blank");

		click(fileAnchor);
		await sleep(10);
		expect(
			useAppStore.getState().sessionWorkspace.inspectedTarget,
		).toMatchObject({
			kind: "file",
			path: "./src/main.ts",
			cwd: "/repo",
			lineStart: 10,
			lineEnd: 20,
		});

		click(pkgAnchor);
		await sleep(10);
		expect(
			useAppStore.getState().sessionWorkspace.inspectedTarget,
		).toMatchObject({
			kind: "file",
			path: "package.json",
			cwd: "/repo",
			lineStart: 10,
		});

		click(winAnchor);
		await sleep(10);
		expect(
			useAppStore.getState().sessionWorkspace.inspectedTarget,
		).toMatchObject({
			kind: "file",
			path: "C:\\repo\\src\\main.ts",
			cwd: "/repo",
			lineStart: 42,
		});

		click(uriAnchor);
		await sleep(10);
		expect(
			useAppStore.getState().sessionWorkspace.inspectedTarget,
		).toMatchObject({
			kind: "file",
			path: "/repo/README.md",
			cwd: "/repo",
			lineStart: 5,
		});

		click(agentAnchor);
		await sleep(10);
		expect(
			useAppStore.getState().sessionWorkspace.inspectedTarget,
		).toMatchObject({
			kind: "subagent",
			id: "subagent:sub-2",
		});
	});

	test("SubagentsPopover and WorkToolStep open subagents directly in InspectorSidebar", async () => {
		const parentSession = {
			key: "codex:parent-1",
			harness: "codex" as const,
			sessionId: "parent-1",
			title: "Parent Task",
			cwd: "/repo",
			projectName: "repo",
			models: ["gpt-5"],
			startedAt: 1000,
			lastActivityAt: 5000,
			durationMs: 4000,
			totals: zeroTotals,
			isSubagent: false,
			isReview: false,
			hasTranscript: true,
		};
		const childSession: LinkedSessionSummary = {
			key: "codex:sub-88",
			harness: "codex",
			sessionId: "sub-88",
			title: "Subagent: Helper Worker",
			isSubagent: true,
			isReview: false,
			subagentRole: "helper",
			startedAt: 2000,
			lastActivityAt: 3000,
			totals: zeroTotals,
			hasTranscript: true,
		};

		const items: DetailItem[] = [
			{
				id: "call-sub-1",
				order: 1,
				turnId: "t1",
				role: "tool",
				kind: "tool_call",
				phase: "intermediate",
				text: null,
				name: "invoke_subagent",
				inputText: '{"Role":"helper"}',
				outputText: "done",
				toolCallId: "tc-sub-1",
				category: "other",
				status: null,
				operations: [
					{
						verb: "subagent",
						rawName: "invoke_subagent",
						target: "helper",
						detailKind: "subagent",
						subagent: {
							sessionId: "sub-88",
							harness: "codex",
							role: "helper",
							title: "Helper Worker",
						},
					},
				],
				timestamp: 2000,
				durationMs: 100,
				truncated: false,
			},
		];

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/sessions/codex/parent-1")) {
				return new Response(
					JSON.stringify({
						summary: parentSession,
						stats: {
							turns: 1,
							toolCalls: 1,
							commandCalls: 0,
							readCalls: 0,
							writeCalls: 0,
							otherCalls: 1,
							models: [],
						},
						level: "agent_full",
						items,
						turns: [
							{
								id: "t1",
								index: 0,
								startedAt: 1000,
								endedAt: 5000,
								requests: 1,
								totals: zeroTotals,
								models: ["gpt-5"],
							},
						],
						childSessions: [childSession],
						totalItems: 1,
						truncated: false,
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/sessions/codex/sub-88")) {
				return new Response(
					JSON.stringify({
						summary: {
							...childSession,
							cwd: "/repo",
							projectName: "repo",
							models: ["gpt-5"],
							durationMs: 1000,
						},
						stats: {
							turns: 0,
							toolCalls: 0,
							commandCalls: 0,
							readCalls: 0,
							writeCalls: 0,
							otherCalls: 0,
							models: [],
						},
						level: "agent_full",
						items: [],
						turns: [],
						totalItems: 0,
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
						sessions: [parentSession],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), { status: 200 });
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
						{ initialEntries: ["/sessions/codex/parent-1"] },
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

		// 1. SubagentsPopover uses button (no <a> Link) to open Inspector
		const subagentsBtn = container.querySelector(
			"button[aria-label='Subagents']",
		);
		expect(subagentsBtn).not.toBeNull();
		click(subagentsBtn);
		await sleep(30);

		const popoverBtn = Array.from(
			document.body.querySelectorAll("button"),
		).find((b) => b.textContent?.includes("Helper Worker"));
		expect(popoverBtn).toBeDefined();
		click(popoverBtn);
		await sleep(30);

		expect(useAppStore.getState().sessionWorkspace.inspectorOpen).toBe(true);
		expect(
			useAppStore.getState().sessionWorkspace.inspectedTarget,
		).toMatchObject({
			kind: "subagent",
			id: "subagent:sub-88",
		});

		// 2. WorkToolStep's "Open subagent" button opens Inspector
		useAppStore.getState().resetInspectorTarget();
		useAppStore.getState().closeInspector();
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
							sessionCwd: "/repo",
							childSessions: [childSession],
						}),
					),
				),
			),
		);
		await sleep(20);

		const workToggle = container.querySelector("button[aria-expanded]");
		click(workToggle);
		await sleep(20);

		const openSubagentBtn = Array.from(
			container.querySelectorAll("button"),
		).find((b) => b.textContent?.includes("Open subagent"));
		expect(openSubagentBtn).toBeDefined();
		click(openSubagentBtn);
		await sleep(20);

		expect(useAppStore.getState().sessionWorkspace.inspectorOpen).toBe(true);
		expect(
			useAppStore.getState().sessionWorkspace.inspectedTarget,
		).toMatchObject({
			kind: "subagent",
			id: "subagent:sub-88",
		});
	});

	test("ModelsPage, ProjectsPage, and HarnessesPage support desktop column sorting, hide SortControl on desktop, and SessionUsagePanel has no grey metric mini-card boxes", async () => {
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/models")) {
				return new Response(
					JSON.stringify({
						totals: zeroTotals,
						rows: [
							{
								model: "claude-sonnet-4",
								provider: "Anthropic",
								harnesses: ["claude"],
								totals: { ...zeroTotals, costUsd: 10, requests: 2 },
								cacheReadShare: 0.4,
								costPerMillionTokens: 5.0,
								lastActivityAt: 2000,
								sparkline: [1, 2],
							},
							{
								model: "gpt-5",
								provider: "OpenAI",
								harnesses: ["codex"],
								totals: { ...zeroTotals, costUsd: 25, requests: 8 },
								cacheReadShare: 0.8,
								costPerMillionTokens: 2.5,
								lastActivityAt: 3000,
								sparkline: [2, 3],
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/projects")) {
				return new Response(
					JSON.stringify({
						totals: zeroTotals,
						rows: [
							{
								name: "alpha",
								cwd: "/code/alpha",
								harnesses: ["codex"],
								models: ["gpt-5"],
								totals: { ...zeroTotals, costUsd: 15, sessions: 3 },
								lastActivityAt: 2000,
								sparkline: [1, 2],
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/api/harnesses")) {
				return new Response(
					JSON.stringify({
						totals: { ...zeroTotals, costUsd: 30 },
						rows: [
							{
								harness: "codex",
								label: "Codex",
								available: true,
								paths: ["/Users/dev/.codex"],
								warnings: [],
								costShare: 0.7,
								totals: { ...zeroTotals, costUsd: 21, sessions: 5 },
								topModels: [{ model: "gpt-5", tokens: 150, costUsd: 21 }],
							},
							{
								harness: "claude",
								label: "Claude Code",
								available: true,
								paths: ["/Users/dev/.claude"],
								warnings: [],
								costShare: 0.3,
								totals: { ...zeroTotals, costUsd: 9, sessions: 2 },
								topModels: [
									{ model: "claude-sonnet-4", tokens: 100, costUsd: 9 },
								],
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), { status: 200 });
		}) as typeof fetch;

		const queryClient = createClient();
		const renderPage = (element: React.ReactElement) =>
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
								React.createElement(RangeProvider, null, element),
							),
						),
					),
				),
			);

		// 1. ModelsPage: single-line column headers, xl:hidden SortControl, clickable header sort
		renderPage(React.createElement(ModelsPage));
		await sleep(50);
		const modelSortTrigger = container.querySelector(
			"button[aria-label='Sort by']",
		);
		expect(modelSortTrigger?.closest(".xl\\:hidden")).not.toBeNull();
		const requestsHeaderBtn = Array.from(
			container.querySelectorAll("button"),
		).find((b) => b.textContent === "Requests");
		expect(requestsHeaderBtn).toBeDefined();
		click(requestsHeaderBtn);
		await sleep(20);
		expect(useAppStore.getState().modelsPage.sort).toEqual({
			key: "requests",
			direction: "desc",
		});

		// 2. ProjectsPage: xl:hidden SortControl and clickable Last header
		renderPage(React.createElement(ProjectsPage));
		await sleep(50);
		const projectSortTrigger = container.querySelector(
			"button[aria-label='Sort by']",
		);
		expect(projectSortTrigger?.closest(".xl\\:hidden")).not.toBeNull();
		const lastHeaderBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent === "Last",
		);
		expect(lastHeaderBtn).toBeDefined();
		click(lastHeaderBtn);
		await sleep(20);
		expect(useAppStore.getState().projectsPage.sort).toEqual({
			key: "recent",
			direction: "desc",
		});

		// 3. HarnessesPage: lg:hidden SortControl, zero duplicate row links in header row, header sort works
		renderPage(React.createElement(HarnessesPage));
		await sleep(50);
		const harnessSortTrigger = container.querySelector(
			"button[aria-label='Sort by']",
		);
		expect(harnessSortTrigger?.closest(".lg\\:hidden")).not.toBeNull();
		const costShareHeaderBtn = Array.from(
			container.querySelectorAll("button"),
		).find((b) => b.textContent === "Cost share");
		expect(costShareHeaderBtn).toBeDefined();
		click(costShareHeaderBtn);
		await sleep(20);
		expect(useAppStore.getState().harnessesPage.sort).toEqual({
			key: "costShare",
			direction: "desc",
		});

		// 4. SessionUsagePanel: zero bg-surface/* mini-card boxes inside metrics/summary/models
		renderPage(
			React.createElement(SessionUsagePanel, {
				summary: {
					key: "codex:u-1",
					harness: "codex",
					sessionId: "u-1",
					title: "Usage test",
					cwd: "/repo",
					projectName: "repo",
					models: ["gpt-5"],
					startedAt: 1000,
					lastActivityAt: 2000,
					durationMs: (12 * 60 + 34) * 60_000,
					totals: { ...zeroTotals, costUsd: 1749.16, requests: 12 },
					isSubagent: false,
					isReview: false,
					hasTranscript: true,
				},
				stats: {
					turns: 1,
					toolCalls: 4,
					commandCalls: 2,
					readCalls: 2,
					writeCalls: 0,
					otherCalls: 0,
					models: [
						{
							model: "gpt-5",
							totals: { ...zeroTotals, costUsd: 1749.16, requests: 12 },
						},
					],
				},
				turns: [],
			}),
		);
		await sleep(40);
		expect(container.textContent).toContain("12h 34m");
		expect(container.querySelector("[class*='bg-surface/']")).toBeNull();
	});

	test("SessionTurn renders structured user quotes and opens file inspector on click", async () => {
		const { SessionTurn } = await import("~/components/session-turn");
		root.render(
			React.createElement(SessionTurn, {
				turn: {
					id: "1",
					index: 0,
					startedAt: 1_780_000_000_000,
					endedAt: 1_780_000_010_000,
					requests: 0,
					totals: zeroTotals,
					models: [],
				},
				harness: "opencode",
				sessionCwd: "/repo",
				items: [
					{
						id: "u-quote-1",
						order: 0,
						turnId: "1",
						role: "user",
						kind: "message",
						phase: "unknown",
						text: "fallback",
						segments: [
							{
								type: "quote",
								quote: {
									kind: "review",
									filePath: "docs/README.md",
									startLine: 15,
									endLine: 18,
									text: "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7",
									comment: "Tighten this section",
								},
							},
							{
								type: "quote",
								quote: {
									kind: "quote",
									text: "Earlier answer snippet",
									comment: "Why?",
								},
							},
							{ type: "text", text: "Overall update please" },
						],
						name: null,
						inputText: null,
						outputText: null,
						toolCallId: null,
						category: null,
						status: null,
						timestamp: 1_780_000_000_000,
						truncated: false,
					},
				],
			}),
		);
		await sleep(30);

		expect(container.textContent).toContain("docs/README.md");
		expect(container.textContent).toContain("L15-18");
		expect(container.textContent).toContain("Tighten this section");
		expect(container.textContent).toContain("Earlier answer snippet");
		expect(container.textContent).toContain("Overall update please");

		const showMoreBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.includes("Show full quote"),
		);
		expect(showMoreBtn).toBeDefined();
		click(showMoreBtn);
		await sleep(10);
		expect(container.textContent).toContain("Collapse quote");

		const fileBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent === "docs/README.md",
		);
		expect(fileBtn).toBeDefined();
		click(fileBtn);
		await sleep(10);
		expect(
			useAppStore.getState().sessionWorkspace.inspectedTarget,
		).toMatchObject({
			kind: "file",
			path: "docs/README.md",
			cwd: "/repo",
			lineStart: 15,
			lineEnd: 18,
		});
	});
});
