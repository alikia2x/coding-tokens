import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type { DetailItem, ModelReportRow } from "@shared/types";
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
	"HTMLDetailsElement",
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
	globalThis.HTMLDetailsElement =
		win.HTMLDetailsElement as unknown as typeof HTMLDetailsElement;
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
const { ToolChain } = await import("~/components/tool-chain");
const { SessionTurn } = await import("~/components/session-turn");
const { SessionUsagePanel } = await import("~/components/session-usage-panel");
const { SessionDetailPage } = await import("~/pages/session-detail");
const { useAppStore } = await import("~/lib/store");
const { ModelPricingDialog } = await import(
	"~/components/pricing/model-pricing-dialog"
);
const { CommandSearch, CommandSearchDialog } = await import(
	"~/components/command-search"
);
const { DetailLevelControl } = await import(
	"~/components/detail-level-control"
);
const { Sparkline } = await import("~/components/charts/sparkline");
const { TooltipProvider } = await import("~/components/ui/tooltip");
const { RangeProvider } = await import("~/lib/range");
const { SettingsProvider } = await import("~/lib/settings");
const { ThemeProvider } = await import("~/lib/theme");
const { SettingsPage } = await import("~/pages/settings");
const { AppRail } = await import("~/components/app-rail");
const { BatchExportDialog } = await import(
	"~/components/sessions/batch-export-dialog"
);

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

describe("UI Component Regressions Suite", () => {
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

	test("ToolChain lazy-mounts rows and preserves expand/collapse state across parent re-renders", async () => {
		const items: DetailItem[] = [
			{
				id: "tool-1",
				order: 1,
				turnId: "t1",
				role: "tool",
				kind: "tool_call",
				phase: "intermediate",
				text: null,
				name: "read_file",
				inputText: '{"path":"README.md"}',
				outputText: null,
				toolCallId: "tc-1",
				category: "read",
				status: null,
				operations: [
					{
						verb: "read",
						rawName: "read_file",
						target: "README.md",
						detailKind: "file_read",
						filePath: "README.md",
						lineRange: "L1-20",
					},
				],
				timestamp: 1000,
				durationMs: null,
				truncated: false,
			},
		];

		const queryClient = createClient();
		let triggerRerender: (() => void) | null = null;

		function ParentWrapper() {
			const [tick, setTick] = React.useState(0);
			triggerRerender = () => setTick((n) => n + 1);
			return React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					SettingsProvider,
					null,
					React.createElement(
						MemoryRouter,
						null,
						React.createElement("div", { "data-tick": String(tick) }),
						React.createElement(ToolChain, {
							items: [...items],
							level: "agent_full",
						}),
					),
				),
			);
		}

		root.render(React.createElement(ParentWrapper));
		await sleep(40);

		const toggleBtn = container.querySelector(
			"button[aria-expanded]",
		) as HTMLButtonElement | null;
		expect(toggleBtn).not.toBeNull();
		// Collapsed by default even for agent_full; child row is NOT in DOM
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(container.textContent).not.toContain("README.md");

		// Manually expand ToolChain
		click(toggleBtn);
		await sleep(30);
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(container.textContent).toContain("README.md");
		expect(container.textContent).toContain("L1-20");

		// Re-render parent with fresh items array
		(triggerRerender as (() => void) | null)?.();
		await sleep(40);

		expect(
			(container.querySelector("div[data-tick]") as HTMLElement | null)?.dataset
				.tick,
		).toBe("1");
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(container.textContent).toContain("README.md");

		// Now manually collapse it and re-render again
		click(toggleBtn);
		await sleep(30);
		(triggerRerender as (() => void) | null)?.();
		await sleep(40);
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(container.textContent).not.toContain("README.md");
	});

	test("ModelPricingDialog preserves unsaved user edits during background data refetches", async () => {
		const makeRow = (costUsd: number): ModelReportRow => ({
			model: "custom-model-1",
			provider: "custom",
			harnesses: ["codex"],
			lastActivityAt: 1000,
			costPerMillionTokens: null,
			cacheReadShare: 0,
			sparkline: [costUsd],
			totals: {
				sessions: 1,
				messages: 2,
				requests: 1,
				inputTokens: 1000,
				outputTokens: 500,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				reasoningTokens: 0,
				costUsd,
				estimatedRequests: 0,
				unpricedRequests: 1,
			},
			pricing: {
				source: "unpriced",
				matchedCatalogId: null,
				matchedCatalogName: null,
				effectiveRates: null,
				catalogRates: null,
				customRule: null,
				rawModelIds: ["custom-model-1"],
				estimatedRequests: 0,
				recordedRequests: 0,
				unpricedRequests: 1,
			},
		});

		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ items: [] }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			})) as unknown as typeof fetch;

		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});

		let updateRow: ((next: ModelReportRow) => void) | null = null;

		function DialogHost() {
			const [row, setRow] = React.useState<ModelReportRow>(() => makeRow(0));
			updateRow = setRow;
			return React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					SettingsProvider,
					null,
					React.createElement(ModelPricingDialog, {
						open: true,
						onOpenChange: () => {},
						row,
					}),
				),
			);
		}

		root.render(React.createElement(DialogHost));
		await sleep(50);

		// Switch from "Auto" to "Custom rates" mode
		const customModeBtn = Array.from(
			document.body.querySelectorAll("button"),
		).find((b) => b.textContent?.includes("Custom"));
		expect(customModeBtn).toBeDefined();
		click(customModeBtn);
		await sleep(30);

		const inputRateEl = document.body.querySelector(
			"#rate-input",
		) as HTMLInputElement | null;
		expect(inputRateEl).not.toBeNull();
		if (!inputRateEl) throw new Error("Expected #rate-input");
		setInputValue(inputRateEl, "42.5");
		await sleep(20);
		expect(inputRateEl.value).toBe("42.5");

		// Simulate background query refetch supplying a new row object reference
		(updateRow as ((next: ModelReportRow) => void) | null)?.(makeRow(1.25));
		await sleep(40);

		const inputRateAfter = document.body.querySelector(
			"#rate-input",
		) as HTMLInputElement | null;
		expect(inputRateAfter?.value).toBe("42.5");
	});

	test("CommandSearch clears query and composing state when closed via Escape", async () => {
		const searchRequests: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/search")) {
				searchRequests.push(url);
				return new Response(
					JSON.stringify({
						sessions: [],
						projects: [],
						models: [],
						harnesses: [],
					}),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				);
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as typeof fetch;

		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});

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
							React.createElement(
								TooltipProvider,
								null,
								React.createElement(
									React.Fragment,
									null,
									React.createElement(CommandSearch),
									React.createElement(CommandSearchDialog),
								),
							),
						),
					),
				),
			),
		);
		await sleep(40);

		// Open CommandSearch
		const trigger = container.querySelector("button");
		expect(trigger).not.toBeNull();
		click(trigger);
		await sleep(50);

		const input = document.body.querySelector(
			"input",
		) as HTMLInputElement | null;
		expect(input).not.toBeNull();
		if (!input) throw new Error("Expected command search input");

		// Start IME composition and enter a query
		input.dispatchEvent(
			new win.CompositionEvent("compositionstart") as unknown as Event,
		);
		setInputValue(input, "draft-ime");
		await sleep(20);
		expect(input.value).toBe("draft-ime");

		// Close dialog with Escape key
		input.dispatchEvent(
			new win.KeyboardEvent("keydown", {
				key: "Escape",
				bubbles: true,
				cancelable: true,
			}) as unknown as Event,
		);
		await sleep(50);

		// Dialog should be closed
		expect(document.body.querySelector("[role='dialog']")).toBeNull();

		// Reopen CommandSearch: query must be cleared and composing must be reset to false
		click(trigger);
		await sleep(50);

		const reopenedInput = document.body.querySelector(
			"input",
		) as HTMLInputElement | null;
		expect(reopenedInput).not.toBeNull();
		expect(reopenedInput?.value).toBe("");

		if (!reopenedInput) throw new Error("Expected reopened input");
		setInputValue(reopenedInput, "alpha");
		await sleep(420);

		expect(searchRequests.some((u) => u.includes("q=alpha"))).toBe(true);
	});

	test("DetailLevelControl displays committed level and does not close popover on Arrow-key stepping", async () => {
		const queryClient = createClient();
		const changes: string[] = [];

		function ControlHost() {
			const [level, setLevel] = React.useState<
				| "user_only"
				| "chat_compact"
				| "chat"
				| "chat_tools"
				| "agent"
				| "agent_full"
			>("chat");
			return React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					SettingsProvider,
					null,
					React.createElement(DetailLevelControl, {
						level,
						onChange: (next) => {
							changes.push(next);
							setLevel(next);
						},
					}),
				),
			);
		}

		root.render(React.createElement(ControlHost));
		await sleep(40);

		const trigger = container.querySelector("button");
		expect(trigger).not.toBeNull();
		expect(trigger?.textContent).toContain("Chat");

		// Open popover
		click(trigger);
		await sleep(50);

		const sliderThumb = document.body.querySelector(
			"[role='slider']",
		) as HTMLElement | null;
		expect(sliderThumb).not.toBeNull();
		expect(sliderThumb?.getAttribute("aria-valuenow")).toBe("2");

		// Step right with ArrowRight key: slider commits new level via onValueCommit,
		// but popover must stay open!
		sliderThumb?.dispatchEvent(
			new win.KeyboardEvent("keydown", {
				key: "ArrowRight",
				bubbles: true,
				cancelable: true,
			}) as unknown as Event,
		);
		await sleep(50);

		// Popover still mounted (slider still in document)
		const sliderAfter = document.body.querySelector(
			"[role='slider']",
		) as HTMLElement | null;
		expect(sliderAfter).not.toBeNull();
		expect(changes).toEqual(["chat_tools"]);
		expect(trigger?.textContent).toContain("Tools");
	});

	test("Sparkline scales sub-dollar cost values without clamping max to 1", async () => {
		const queryClient = createClient();
		root.render(
			React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					SettingsProvider,
					null,
					React.createElement(Sparkline, {
						values: [0.01, 0.05, 0.02],
					}),
				),
			),
		);
		await sleep(30);

		const linePath = container.querySelector('path[fill="none"]');
		expect(linePath).not.toBeNull();
		expect(linePath?.getAttribute("d")).toBe(
			"M 0,18 C 24,18 24,2 48,2 C 72,2 72,14 96,14",
		);
	});

	test("ToolChain renders structured diff/subagent link and lazy-mounts Raw I/O", async () => {
		const items: DetailItem[] = [
			{
				id: "edit-call",
				order: 1,
				turnId: "t1",
				role: "tool",
				kind: "tool_call",
				phase: "intermediate",
				text: null,
				name: "edit_file",
				inputText:
					'{"file_path":"src/app.ts","old_string":"a","new_string":"b\\nc"}',
				outputText: null,
				toolCallId: "tc-edit",
				category: "write",
				status: null,
				operations: [
					{
						verb: "edit",
						rawName: "edit_file",
						target: "src/app.ts",
						detailKind: "file_edit",
						filePath: "src/app.ts",
						diff: {
							added: 2,
							removed: 1,
							targetPreview: "const x = 1;",
							replacementPreview: "const x = 2;\nconst y = 3;",
						},
					},
				],
				timestamp: 1000,
				durationMs: 120,
				truncated: false,
			},
			{
				id: "spawn-call",
				order: 2,
				turnId: "t1",
				role: "tool",
				kind: "tool_call",
				phase: "intermediate",
				text: null,
				name: "spawn_agent",
				inputText: '{"Role":"Researcher"}',
				outputText: null,
				toolCallId: "tc-spawn",
				category: "other",
				status: null,
				operations: [
					{
						verb: "subagent",
						rawName: "spawn_agent",
						target: "Researcher",
						detailKind: "subagent",
						subagent: {
							sessionId: "sub-123",
							harness: "codex",
							role: "Researcher",
							prompt: "Investigate auth flow",
						},
					},
				],
				timestamp: 1100,
				durationMs: 50,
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
						React.createElement(ToolChain, {
							items,
							harness: "codex",
							showRawIo: false,
						}),
					),
				),
			),
		);
		await sleep(40);

		// Expand ToolChain
		click(container.querySelector("button[aria-expanded]"));
		await sleep(30);

		// Diff counts and clickable subagent link visible on row
		expect(container.textContent).toContain("+2");
		expect(container.textContent).toContain("-1");
		const subLink = container.querySelector(
			'a[href="/sessions/codex/sub-123"]',
		) as HTMLAnchorElement | null;
		expect(subLink).not.toBeNull();

		// Raw JSON not yet mounted
		expect(container.textContent).not.toContain('"old_string"');
		expect(container.textContent).not.toContain("const x = 2;");

		// Expand first ToolRow (edit_file)
		const rowButtons = Array.from(
			container.querySelectorAll("button[aria-expanded='false']"),
		);
		expect(rowButtons.length).toBeGreaterThan(0);
		click(rowButtons[0]);
		await sleep(30);

		// Structured diff preview mounted, Raw I/O still NOT mounted
		expect(container.textContent).toContain("const x = 2;");
		expect(container.textContent).not.toContain('"old_string"');

		// Toggle per-row Raw I/O
		const rawBtn = Array.from(container.querySelectorAll("button")).find((b) =>
			b.textContent?.includes("Raw I/O"),
		);
		expect(rawBtn).toBeDefined();
		click(rawBtn);
		await sleep(30);
		expect(container.textContent).toContain('"old_string"');
	});

	test("SessionTurn lazy-mounts reasoning and system blocks on demand", async () => {
		const items: DetailItem[] = [
			{
				id: "sys-1",
				order: 1,
				turnId: "t1",
				role: "system",
				kind: "message",
				phase: "intermediate",
				text: "SECRET_SYSTEM_PROMPT",
				name: null,
				inputText: null,
				outputText: null,
				toolCallId: null,
				category: null,
				status: null,
				timestamp: 1000,
				durationMs: null,
				truncated: false,
			},
			{
				id: "reason-1",
				order: 2,
				turnId: "t1",
				role: "assistant",
				kind: "reasoning",
				phase: "intermediate",
				text: "DEEP_THINKING_CONTENT",
				name: null,
				inputText: null,
				outputText: null,
				toolCallId: null,
				category: null,
				status: null,
				timestamp: 1001,
				durationMs: 2500,
				truncated: false,
			},
			{
				id: "msg-1",
				order: 3,
				turnId: "t1",
				role: "assistant",
				kind: "message",
				phase: "final",
				text: "Final answer",
				name: null,
				inputText: null,
				outputText: null,
				toolCallId: null,
				category: null,
				status: null,
				timestamp: 1002,
				durationMs: null,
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
						React.createElement(SessionTurn, {
							turn: {
								id: "t1",
								index: 0,
								startedAt: 1000,
								endedAt: 4000,
								requests: 1,
								totals: {
									sessions: 1,
									messages: 1,
									requests: 1,
									inputTokens: 100,
									outputTokens: 50,
									cacheReadTokens: 0,
									cacheWriteTokens: 0,
									reasoningTokens: 20,
									costUsd: 0.01,
									estimatedRequests: 0,
									unpricedRequests: 0,
								},
								models: ["gpt-5"],
							},
							items,
						}),
					),
				),
			),
		);
		await sleep(40);

		// Reasoning renders as Thought for 2.5s, NOT Other; bodies are NOT in DOM
		expect(container.textContent).toContain("Thought for 2.5s");
		expect(container.textContent).toContain("Final answer");
		expect(container.textContent).not.toContain("DEEP_THINKING_CONTENT");
		expect(container.textContent).not.toContain("SECRET_SYSTEM_PROMPT");

		// Expand reasoning
		const thoughtBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.includes("Thought for 2.5s"),
		);
		expect(thoughtBtn).toBeDefined();
		click(thoughtBtn);
		await sleep(30);
		expect(container.textContent).toContain("DEEP_THINKING_CONTENT");
	});

	test("SessionUsagePanel displays subagent breakdown when subagentTotals and combinedTotals are present", async () => {
		const makeTotals = (cost: number, input: number, reqs: number) => ({
			sessions: 1,
			messages: 2,
			requests: reqs,
			inputTokens: input,
			outputTokens: 100,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			reasoningTokens: 0,
			costUsd: cost,
			estimatedRequests: 0,
			unpricedRequests: 0,
		});
		const mainTotals = makeTotals(1.25, 1000, 3);
		const subTotals = makeTotals(0.75, 500, 2);
		const combinedTotals = makeTotals(2.0, 1500, 5);

		const queryClient = createClient();
		root.render(
			React.createElement(
				QueryClientProvider,
				{ client: queryClient },
				React.createElement(
					SettingsProvider,
					null,
					React.createElement(SessionUsagePanel, {
						summary: {
							key: "codex:main-1",
							harness: "codex",
							sessionId: "main-1",
							title: "Main",
							cwd: "/repo",
							projectName: "repo",
							models: ["gpt-5"],
							startedAt: 1000,
							lastActivityAt: 2000,
							durationMs: 1000,
							totals: mainTotals,
							isSubagent: false,
							isReview: false,
							hasTranscript: true,
						},
						stats: {
							turns: 1,
							toolCalls: 2,
							commandCalls: 1,
							readCalls: 1,
							writeCalls: 0,
							otherCalls: 0,
							models: [{ model: "gpt-5", totals: mainTotals }],
						},
						turns: [],
						subagentTotals: subTotals,
						combinedTotals,
						subagentCount: 2,
					}),
				),
			),
		);
		await sleep(40);

		expect(container.textContent).toContain("Subagent usage breakdown");
		expect(container.textContent).toContain("Main session");
		expect(container.textContent).toContain("Combined total");
		expect(container.textContent).toContain("$2.00");
		expect(container.textContent).toContain("$0.75");
	});

	test("SessionDetailPage filters client-side with zero extra fetches and shows header subagent UX", async () => {
		useAppStore.getState().resetAll();
		const detailRequests: string[] = [];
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
				detailRequests.push(url);
				return new Response(
					JSON.stringify({
						summary: {
							key: "codex:s-1",
							harness: "codex",
							sessionId: "s-1",
							title: "Parent Session",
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
								id: "u1",
								order: 1,
								turnId: "t1",
								role: "user",
								kind: "message",
								phase: "unknown",
								text: "Hello",
								name: null,
								inputText: null,
								outputText: null,
								toolCallId: null,
								category: null,
								status: null,
								timestamp: 1000,
								truncated: false,
							},
							{
								id: "a-interim",
								order: 2,
								turnId: "t1",
								role: "assistant",
								kind: "message",
								phase: "intermediate",
								text: "INTERIM_REPLY_TEXT",
								name: null,
								inputText: null,
								outputText: null,
								toolCallId: null,
								category: null,
								status: null,
								timestamp: 2000,
								truncated: false,
							},
							{
								id: "r1",
								order: 3,
								turnId: "t1",
								role: "assistant",
								kind: "reasoning",
								phase: "intermediate",
								text: "Reasoning trace",
								name: null,
								inputText: null,
								outputText: null,
								toolCallId: null,
								category: null,
								status: null,
								timestamp: 2500,
								durationMs: 1200,
								truncated: false,
							},
							{
								id: "tc1",
								order: 4,
								turnId: "t1",
								role: "tool",
								kind: "tool_call",
								phase: "intermediate",
								text: null,
								name: "read_file",
								inputText: '{"path":"a.ts"}',
								outputText: null,
								toolCallId: "call-1",
								category: "read",
								status: null,
								operations: [
									{
										verb: "read",
										rawName: "read_file",
										target: "a.ts",
										detailKind: "file_read",
									},
								],
								timestamp: 3000,
								truncated: false,
							},
							{
								id: "a-final",
								order: 5,
								turnId: "t1",
								role: "assistant",
								kind: "message",
								phase: "final",
								text: "FINAL_REPLY_TEXT",
								name: null,
								inputText: null,
								outputText: null,
								toolCallId: null,
								category: null,
								status: null,
								timestamp: 4000,
								truncated: false,
							},
						],
						turns: [
							{
								id: "t1",
								index: 0,
								startedAt: 1000,
								endedAt: 4000,
								requests: 1,
								totals: makeTotals(0.5),
								models: ["gpt-5"],
							},
						],
						totalItems: 5,
						truncated: false,
						warnings: [],
						childSessions: [
							{
								key: "codex:sub-1",
								harness: "codex",
								sessionId: "sub-1",
								title: "Child Explorer",
								isSubagent: true,
								isReview: false,
								subagentRole: "explorer",
								startedAt: 2000,
								lastActivityAt: 3000,
								totals: makeTotals(0.1),
								hasTranscript: true,
							},
						],
						subagentTotals: makeTotals(0.1),
						combinedTotals: makeTotals(0.6),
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

		expect(detailRequests.length).toBe(1);
		expect(detailRequests[0]).toContain("level=agent_full");

		// Child session card is NOT rendered inline above turns; header Subagents popover button IS rendered
		expect(container.textContent).not.toContain("Child Explorer");
		expect(container.textContent).toContain("INTERIM_REPLY_TEXT");
		expect(container.textContent).toContain("FINAL_REPLY_TEXT");

		// Open Display Preferences popover and toggle Interim replies off -> client-side instant filter, zero extra fetches
		const displayBtn = container.querySelector("button[aria-label='Display']");
		expect(displayBtn).not.toBeNull();
		click(displayBtn);
		await sleep(40);

		const interimSwitch = document.body.querySelector(
			"[role='switch'][aria-label='Interim replies']",
		);
		expect(interimSwitch).not.toBeNull();
		click(interimSwitch);
		await sleep(30);
		expect(container.textContent).not.toContain("INTERIM_REPLY_TEXT");
		expect(container.textContent).toContain("FINAL_REPLY_TEXT");
		expect(detailRequests.length).toBe(1);

		// Close Display popover, then open Usage Summary popover in header
		click(displayBtn);
		await sleep(30);
		const usageBtn = container.querySelector(
			"button[aria-label='Usage summary']",
		);
		expect(usageBtn).not.toBeNull();
		click(usageBtn);
		await sleep(40);
		expect(document.body.textContent).toContain("Subagent usage breakdown");
		expect(document.body.textContent).toContain("$0.60");

		// Open Subagents popover in header
		const subagentsBtn = container.querySelector(
			"button[aria-label='Subagents']",
		);
		expect(subagentsBtn).not.toBeNull();
		click(subagentsBtn);
		await sleep(40);
		expect(document.body.textContent).toContain("Child Explorer");
	});

	test("SettingsPage updates section and AppRail show ready update and trigger restart apply", async () => {
		const updateCalls: string[] = [];
		const updateState = {
			supported: true,
			channel: "stable",
			currentVersion: "0.8.0",
			latestVersion: "0.9.0",
			stage: "ready" as const,
			message: "Update bundle downloaded and prepared",
			error: null,
			progress: 100,
			bytesDownloaded: 1024,
			totalBytes: 1024,
			checkedAt: Date.now(),
			releaseUrl: "https://github.com/alikia2x/coding-tokens/releases/latest",
		};
		const statusPayload = {
			ready: true,
			indexing: false,
			phase: "Ready",
			progress: { completed: 1, total: 1, unit: "harnesses" as const },
			indexedAt: Date.now(),
			durationMs: 10,
			error: null,
			appVersion: "0.8.0",
			desktopPlatform: "darwin",
			update: updateState,
			totals: { sessions: 0, records: 0 },
			harnesses: [],
			warnings: [],
		};

		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/status")) {
				return new Response(JSON.stringify(statusPayload), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/settings")) {
				return new Response(
					JSON.stringify({
						theme: "system",
						locale: "en",
						defaultRange: "30d",
						defaultDetailLevel: "chat",
						includeInternal: false,
						exploreMode: "time",
						exploreMetric: "cost",
						exploreDimension: "model",
						exploreBucket: "auto",
						exploreBreakdown: "harness",
						exploreChart: "line",
						autoRefreshMinutes: 0,
						overviewModelsMetric: "cost",
						overviewShareDimension: "project",
						batchExportOrganization: "flat",
						batchExportPathTemplate: "{harness}/{date}/{title}-{id}.md",
						batchExportIncludeTimestamps: true,
						batchExportIncludeTokenStats: false,
						batchExportAsZip: false,
						singleExportIncludeTimestamps: true,
						singleExportIncludeTokenStats: false,
						autoUpdateMode: "auto",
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
							cachePath: "/tmp/pricing.json",
							autoFetch: true,
							cacheTtlHours: 24,
							fetchedAt: Date.now(),
							expiresAt: Date.now() + 86_400_000,
							modelCount: 10,
							providerCount: 2,
							lastError: null,
							fetching: false,
							history: [],
							summary: {
								activeModels: 0,
								customModels: 0,
								catalogModels: 0,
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
			if (url.includes("/api/update/apply") && init?.method === "POST") {
				updateCalls.push("apply");
				return new Response(
					JSON.stringify({ ...updateState, stage: "applying" }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as unknown as typeof fetch;

		if (!window.matchMedia) {
			window.matchMedia = (() => ({
				matches: false,
				media: "",
				onchange: null,
				addListener: () => {},
				removeListener: () => {},
				addEventListener: () => {},
				removeEventListener: () => {},
				dispatchEvent: () => false,
			})) as unknown as typeof window.matchMedia;
		}
		const client = createClient();
		root.render(
			React.createElement(
				QueryClientProvider,
				{ client },
				React.createElement(
					ThemeProvider,
					null,
					React.createElement(
						TooltipProvider,
						null,
						React.createElement(
							SettingsProvider,
							null,
							React.createElement(
								MemoryRouter,
								{ initialEntries: ["/settings?section=updates"] },
								React.createElement(
									RangeProvider,
									null,
									React.createElement(
										"div",
										null,
										React.createElement(AppRail, {
											status: statusPayload,
											expanded: true,
										}),
										React.createElement(
											Routes,
											null,
											React.createElement(Route, {
												path: "/settings",
												element: React.createElement(SettingsPage),
											}),
										),
									),
								),
							),
						),
					),
				),
			),
		);
		await sleep(80);

		expect(container.textContent).toContain("v0.8.0");
		expect(container.textContent).toContain("v0.9.0 ready");

		const restartBtn = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.includes("Restart to update"),
		);
		expect(restartBtn).toBeDefined();
		click(restartBtn);
		await sleep(40);
		expect(updateCalls).toEqual(["apply"]);
	});

	test("SettingsPage displays real GET import-codexbar error and protects Clear with inline two-step confirmation", async () => {
		const statusPayload = {
			ready: true,
			indexing: false,
			phase: "Ready",
			progress: { completed: 1, total: 1, unit: "harnesses" as const },
			indexedAt: Date.now(),
			durationMs: 10,
			error: null,
			appVersion: "0.8.0",
			desktopPlatform: "darwin",
			totals: { sessions: 0, records: 0 },
			harnesses: [],
			warnings: [],
		};
		let codexBarImportStatusMode: "error" | "populated" | "cleared" = "error";
		let deleteCalls = 0;

		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/api/status")) {
				return new Response(JSON.stringify(statusPayload), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.includes("/api/settings")) {
				return new Response(
					JSON.stringify({
						theme: "system",
						locale: "en",
						defaultRange: "30d",
						defaultDetailLevel: "chat",
						includeInternal: false,
						exploreMode: "time",
						exploreMetric: "cost",
						exploreDimension: "model",
						exploreBucket: "auto",
						exploreBreakdown: "harness",
						exploreChart: "line",
						autoRefreshMinutes: 0,
						overviewModelsMetric: "cost",
						overviewShareDimension: "project",
						batchExportOrganization: "flat",
						batchExportPathTemplate: "{harness}/{date}/{title}-{id}.md",
						batchExportIncludeTimestamps: true,
						batchExportIncludeTokenStats: false,
						batchExportAsZip: false,
						singleExportIncludeTimestamps: true,
						singleExportIncludeTokenStats: false,
						autoUpdateMode: "auto",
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
							cachePath: "/tmp/pricing.json",
							autoFetch: true,
							cacheTtlHours: 24,
							fetchedAt: Date.now(),
							expiresAt: Date.now() + 86_400_000,
							modelCount: 10,
							providerCount: 2,
							lastError: null,
							fetching: false,
							history: [],
							summary: {
								activeModels: 0,
								customModels: 0,
								catalogModels: 0,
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
			if (url.includes("/api/quotas/import-codexbar")) {
				if (init?.method === "DELETE") {
					deleteCalls += 1;
					codexBarImportStatusMode = "cleared";
					return new Response(
						JSON.stringify({ deletedPoints: 12, clearedProviders: 2 }),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (codexBarImportStatusMode === "error") {
					return new Response(JSON.stringify({ error: "SQLite store busy" }), {
						status: 500,
						headers: { "Content-Type": "application/json" },
					});
				}
				if (codexBarImportStatusMode === "populated") {
					return new Response(
						JSON.stringify({
							totalPoints: 12,
							providerCount: 2,
							providers: ["codex", "claude"],
							earliestAt: 1000,
							latestAt: 2000,
							importedAt: 3000,
							logicVersion: 1,
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(
					JSON.stringify({
						totalPoints: 0,
						providerCount: 0,
						providers: [],
						earliestAt: null,
						latestAt: null,
						importedAt: null,
						logicVersion: 1,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as unknown as typeof fetch;

		if (!window.matchMedia) {
			window.matchMedia = (() => ({
				matches: false,
				media: "",
				onchange: null,
				addListener: () => {},
				removeListener: () => {},
				addEventListener: () => {},
				removeEventListener: () => {},
				dispatchEvent: () => false,
			})) as unknown as typeof window.matchMedia;
		}

		const client = createClient();
		root.render(
			React.createElement(
				QueryClientProvider,
				{ client },
				React.createElement(
					ThemeProvider,
					null,
					React.createElement(
						TooltipProvider,
						null,
						React.createElement(
							SettingsProvider,
							null,
							React.createElement(
								MemoryRouter,
								{ initialEntries: ["/settings?section=sync"] },
								React.createElement(
									RangeProvider,
									null,
									React.createElement(
										Routes,
										null,
										React.createElement(Route, {
											path: "/settings",
											element: React.createElement(SettingsPage),
										}),
									),
								),
							),
						),
					),
				),
			),
		);
		await sleep(80);

		expect(container.textContent).toContain("SQLite store busy");
		expect(container.textContent).not.toContain(
			"Could not import local CodexBar history",
		);

		codexBarImportStatusMode = "populated";
		await client.invalidateQueries({ queryKey: ["codexbarImportStatus"] });
		await sleep(80);

		const findButton = (text: string) =>
			Array.from(container.querySelectorAll("button")).find(
				(btn) => btn.textContent?.trim() === text,
			);

		// Step 1: clicking Clear once asks to confirm without calling DELETE
		click(findButton("Clear"));
		await sleep(30);
		expect(deleteCalls).toBe(0);
		expect(findButton("Cancel")).toBeDefined();
		expect(findButton("Confirm clear")).toBeDefined();

		// Cancel resets
		click(findButton("Cancel"));
		await sleep(30);
		expect(deleteCalls).toBe(0);
		expect(findButton("Confirm clear")).toBeUndefined();
		expect(findButton("Clear")).toBeDefined();

		// Escape resets
		click(findButton("Clear"));
		await sleep(30);
		expect(findButton("Confirm clear")).toBeDefined();
		window.dispatchEvent(
			new win.KeyboardEvent("keydown", {
				key: "Escape",
				bubbles: true,
			}) as unknown as Event,
		);
		await sleep(30);
		expect(deleteCalls).toBe(0);
		expect(findButton("Confirm clear")).toBeUndefined();

		// Blur resets
		click(findButton("Clear"));
		await sleep(30);
		const confirmGroup = container.querySelector("fieldset");
		expect(confirmGroup).not.toBeNull();
		const cancelBtn = findButton("Cancel");
		expect(cancelBtn).toBeDefined();
		cancelBtn?.dispatchEvent(
			new win.FocusEvent("focusout", {
				bubbles: true,
				relatedTarget: null,
			}) as unknown as Event,
		);
		await sleep(30);
		expect(deleteCalls).toBe(0);
		expect(findButton("Confirm clear")).toBeUndefined();

		// Confirm deletes
		click(findButton("Clear"));
		await sleep(30);
		click(findButton("Confirm clear"));
		await sleep(80);
		expect(deleteCalls).toBe(1);
		expect(container.textContent).toContain("Cleared 12 data points");
	});

	test("BatchExportDialog clarifies exported files vs sessions when includeSubagents is enabled", async () => {
		const renderDialog = async (options: {
			includeSubagents: boolean;
			sessionKeys: string[];
			filesWritten: number;
		}) => {
			globalThis.fetch = (async (input: RequestInfo | URL) => {
				const url = typeof input === "string" ? input : input.toString();
				if (url.includes("/api/settings")) {
					return new Response(
						JSON.stringify({
							theme: "system",
							locale: "en",
							defaultRange: "30d",
							defaultDetailLevel: "chat",
							includeInternal: false,
							exploreMode: "time",
							exploreMetric: "cost",
							exploreDimension: "model",
							exploreBucket: "auto",
							exploreBreakdown: "harness",
							exploreChart: "line",
							autoRefreshMinutes: 0,
							overviewModelsMetric: "cost",
							overviewShareDimension: "project",
							batchExportOrganization: "flat",
							batchExportPathTemplate: "{harness}/{date}/{title}-{id}.md",
							batchExportIncludeTimestamps: true,
							batchExportIncludeTokenStats: false,
							batchExportIncludeSubagents: options.includeSubagents,
							batchExportAsZip: false,
							singleExportIncludeTimestamps: true,
							singleExportIncludeTokenStats: false,
							autoUpdateMode: "auto",
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (url.includes("/api/dialog/directory")) {
					return new Response(
						JSON.stringify({
							supported: true,
							path: "/tmp/coding-tokens-exports",
							cancelled: false,
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (url.includes("/api/sessions/export")) {
					return new Response(
						JSON.stringify({
							directory: "/tmp/coding-tokens-exports",
							outputPath: "/tmp/coding-tokens-exports/export-subagents",
							filename: "export-subagents",
							bytes: 512,
							filesWritten: options.filesWritten,
							skippedCount: 0,
							warnings: [],
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(JSON.stringify({}), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}) as unknown as typeof fetch;

			const client = createClient();
			client.setQueryData(["settings"], {
				theme: "system",
				locale: "en",
				defaultRange: "30d",
				defaultDetailLevel: "chat",
				includeInternal: false,
				exploreMode: "time",
				exploreMetric: "cost",
				exploreDimension: "model",
				exploreBucket: "auto",
				exploreBreakdown: "harness",
				exploreChart: "line",
				autoRefreshMinutes: 0,
				overviewModelsMetric: "cost",
				overviewShareDimension: "project",
				batchExportOrganization: "flat",
				batchExportPathTemplate: "{harness}/{date}/{title}-{id}.md",
				batchExportIncludeTimestamps: true,
				batchExportIncludeTokenStats: false,
				batchExportIncludeSubagents: options.includeSubagents,
				batchExportAsZip: false,
				singleExportIncludeTimestamps: true,
				singleExportIncludeTokenStats: false,
				autoUpdateMode: "auto",
			});
			root.render(
				React.createElement(
					QueryClientProvider,
					{ client },
					React.createElement(
						SettingsProvider,
						null,
						React.createElement(BatchExportDialog, {
							open: true,
							sessionKeys: options.sessionKeys,
							defaultDetailLevel: "chat",
							onOpenChange: () => {},
						}),
					),
				),
			);
			await sleep(60);

			const startBtn = Array.from(
				document.body.querySelectorAll("button"),
			).find((btn) =>
				btn.textContent?.includes(
					`Export ${options.sessionKeys.length} session`,
				),
			);
			expect(startBtn).toBeDefined();
			click(startBtn);
			await sleep(60);
			return document.body.textContent ?? "";
		};

		const withSubagentFiles = await renderDialog({
			includeSubagents: true,
			sessionKeys: ["claude:s1", "claude:s2"],
			filesWritten: 5,
		});
		expect(withSubagentFiles).toContain(
			"Exported 5 files, including subagents",
		);
		expect(withSubagentFiles).not.toContain("Exported 5 sessions");

		root.unmount();
		await sleep(10);
		document.body.innerHTML = "";
		container = document.createElement("div");
		document.body.appendChild(container);
		root = ReactDOM.createRoot(container);

		const withSubagentsEnabledNoExtras = await renderDialog({
			includeSubagents: true,
			sessionKeys: ["claude:s1", "claude:s2"],
			filesWritten: 2,
		});
		expect(withSubagentsEnabledNoExtras).toContain("Exported 2 files");
		expect(withSubagentsEnabledNoExtras).not.toContain("Exported 2 sessions");

		root.unmount();
		await sleep(10);
		document.body.innerHTML = "";
		container = document.createElement("div");
		document.body.appendChild(container);
		root = ReactDOM.createRoot(container);

		const withoutSubagents = await renderDialog({
			includeSubagents: false,
			sessionKeys: ["claude:s1", "claude:s2"],
			filesWritten: 2,
		});
		expect(withoutSubagents).toContain("Exported 2 sessions");
	});
});
