import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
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
	globalThis.localStorage = win.localStorage as unknown as Storage;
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
const { MemoryRouter, Route, Routes, useNavigate } = await import(
	"react-router"
);
const { QueryClient, QueryClientProvider } = await import(
	"@tanstack/react-query"
);
const { I18nextProvider } = await import("react-i18next");
const { TooltipProvider } = await import("~/components/ui/tooltip");
const { SettingsProvider } = await import("~/lib/settings");
const { RangeProvider } = await import("~/lib/range");
const { default: i18n } = await import("~/lib/i18n");
const { api } = await import("~/lib/api");
const { LOCALE_RESOURCES } = await import("~/lib/locale-resources");
const { useAppStore } = await import("~/lib/store");
const { BatchExportDialog } = await import(
	"~/components/sessions/batch-export-dialog"
);
const { SessionDetailPage } = await import("~/pages/session-detail");
const {
	SessionExportPopover,
	clampTurnRange,
	computeTurnRangePresets,
	countSubagentsInTurnRange,
	filterExportTurnOptions,
	resolveExportTurnBounds,
} = await import("~/components/sessions/session-export-popover");
type ExportSubagentWindow =
	import("~/components/sessions/session-export-popover").ExportSubagentWindow;
type ExportTurnOption =
	import("~/components/sessions/session-export-popover").ExportTurnOption;
type SingleExportOptions =
	import("~/components/sessions/session-export-popover").SingleExportOptions;
type SingleExportProgress =
	import("~/components/sessions/session-export-popover").SingleExportProgress;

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

function makeTurnOptions(count: number): ExportTurnOption[] {
	const baseTs = Date.UTC(2026, 6, 10, 9, 0, 0);
	return Array.from({ length: count }, (_, idx) => {
		const turnNumber = idx + 1;
		return {
			turnNumber,
			startedAt: baseTs + idx * 120_000,
			promptText:
				turnNumber === 14
					? "Refactor auth token refresh middleware"
					: `Prompt message for turn ${turnNumber}`,
		};
	});
}

describe("SessionExportPopover turn-range logic", () => {
	test("clampTurnRange normalizes bounds, invalid numbers, and inverted intervals", () => {
		expect(clampTurnRange(-3, 50, 20)).toEqual([1, 20]);
		expect(clampTurnRange(15, 6, 20)).toEqual([6, 15]);
		expect(clampTurnRange(Number.NaN, 12, 20)).toEqual([1, 12]);
		expect(clampTurnRange(4.8, 9.2, 20)).toEqual([4, 9]);
	});

	test("computeTurnRangePresets shows only contextually valid presets", () => {
		expect(computeTurnRangePresets(1, 1)).toEqual([]);
		expect(computeTurnRangePresets(8, 1)).toEqual([
			{ id: "fromCurrent", start: 1, end: 8 },
		]);
		expect(computeTurnRangePresets(8, 8)).toEqual([
			{ id: "upToCurrent", start: 1, end: 8 },
		]);
		expect(computeTurnRangePresets(25, 12)).toEqual([
			{ id: "upToCurrent", start: 1, end: 12 },
			{ id: "fromCurrent", start: 12, end: 25 },
			{ id: "last10", start: 16, end: 25 },
		]);
	});

	test("filterExportTurnOptions matches keywords and turn numbers with exact number prioritized", () => {
		const options = makeTurnOptions(30);
		const byKeyword = filterExportTurnOptions(
			options,
			"auth token",
			(n) => `Turn ${n}`,
		);
		expect(byKeyword.map((o) => o.turnNumber)).toEqual([14]);

		const byNumber = filterExportTurnOptions(options, "5", (n) => `Turn ${n}`);
		expect(byNumber.map((o) => o.turnNumber)).toEqual([5, 15, 25]);

		const byHash = filterExportTurnOptions(options, "#14", (n) => `Turn ${n}`);
		expect(byHash.map((o) => o.turnNumber)).toEqual([14]);
	});

	test("resolveExportTurnBounds omits bounds for All or full 1..totalTurns range", () => {
		expect(resolveExportTurnBounds("all", 3, 10, 20)).toEqual({});
		expect(resolveExportTurnBounds("custom", 1, 20, 20)).toEqual({});
		expect(resolveExportTurnBounds("custom", 1, 1, 1)).toEqual({});
		expect(resolveExportTurnBounds("custom", 4, 15, 20)).toEqual({
			turnStart: 4,
			turnEnd: 15,
		});
	});
});

describe("SessionExportPopover UI & API integration", () => {
	let container: HTMLDivElement;
	let root: Root;
	const originalFetch = globalThis.fetch;

	beforeAll(() => {
		applyHappyDomGlobals();
		i18n.changeLanguage("en");
	});

	afterAll(async () => {
		await sleep(30);
		restoreHappyDomGlobals();
		await win.close();
	});

	beforeEach(() => {
		applyHappyDomGlobals();
		useAppStore.getState().resetAll();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = ReactDOM.createRoot(container);
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url === "/api/settings") {
				return new Response(
					JSON.stringify({
						defaultDetailLevel: "chat",
						singleExportDetailLevel: "chat",
						singleExportIncludeTimestamps: true,
						singleExportIncludeTokenStats: false,
						singleExportIncludeReasoning: false,
						singleExportIncludeSubagents: false,
						singleExportScopeSubagentsToRange: true,
						batchExportDetailLevel: "chat",
						batchExportIncludeTimestamps: true,
						batchExportIncludeTokenStats: false,
						batchExportIncludeReasoning: false,
						batchExportIncludeSubagents: false,
						batchExportAsZip: false,
						batchExportOrganization: "flat",
						batchExportPathTemplate: "{harness}/{year}/{month}/{title}-{id}.md",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as unknown as typeof fetch;
	});

	afterEach(async () => {
		root.unmount();
		await sleep(20);
		container.remove();
		document.body.innerHTML = "";
		globalThis.fetch = originalFetch;
		useAppStore.getState().resetAll();
	});

	function renderPopover(props: {
		sessionKey?: string;
		exporting?: boolean;
		exportProgress?: SingleExportProgress | null;
		iconOnly?: boolean;
		subagentCount?: number;
		subagents?: ExportSubagentWindow[];
		turnOptions?: ExportTurnOption[];
		currentTurn?: number;
		onExport: (options: SingleExportOptions) => void;
		onCancelExport?: () => void;
	}) {
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		root.render(
			React.createElement(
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
							React.createElement(SessionExportPopover, {
								sessionKey: props.sessionKey,
								defaultDetailLevel: "chat",
								exporting: props.exporting ?? false,
								exportProgress: props.exportProgress,
								iconOnly: props.iconOnly,
								subagentCount: props.subagentCount,
								subagents: props.subagents,
								turnOptions: props.turnOptions,
								currentTurn: props.currentTurn,
								onExport: props.onExport,
								onCancelExport: props.onCancelExport,
							}),
						),
					),
				),
			),
		);
	}

	test("hides range toggle when session has <= 1 turn", async () => {
		const exports: SingleExportOptions[] = [];
		renderPopover({
			turnOptions: makeTurnOptions(1),
			currentTurn: 1,
			onExport: (opts) => exports.push(opts),
		});
		await sleep(40);

		click(container.querySelector("button"));
		await sleep(50);

		expect(
			document.body.querySelector("[data-testid='export-range-summary']"),
		).toBeNull();

		const submitBtn = document.body.querySelector(
			"[data-testid='export-submit-button']",
		);
		click(submitBtn);
		await sleep(30);

		expect(exports).toEqual([
			{
				level: "chat",
				includeTimestamps: true,
				includeTokenStats: false,
				includeReasoning: false,
				includeAgentMessages: false,
				includeSubagents: false,
			},
		]);
	});

	test("defaults to All mode, switches to Custom, applies presets, clamps slider, and forwards partial range", async () => {
		const exports: SingleExportOptions[] = [];
		renderPopover({
			turnOptions: makeTurnOptions(25),
			currentTurn: 12,
			onExport: (opts) => exports.push(opts),
		});
		await sleep(40);

		click(container.querySelector("button"));
		await sleep(50);

		const summary = document.body.querySelector(
			"[data-testid='export-range-summary']",
		);
		expect(summary?.textContent).toContain("25 turns");
		expect(
			document.body.querySelector("[data-testid='export-range-start-card']"),
		).toBeNull();

		// Switch to Custom
		const customBtn = Array.from(
			document.body.querySelectorAll("[role='radio']"),
		).find((el) => el.textContent?.includes("Custom"));
		click(customBtn);
		await sleep(40);

		expect(summary?.textContent).toContain("25 turns selected");

		// Full range 1..25 omits turnStart/turnEnd if exported immediately
		const submitFullBtn = document.body.querySelector(
			"[data-testid='export-submit-button']",
		);
		click(submitFullBtn);
		await sleep(30);
		expect(exports[0]).not.toHaveProperty("turnStart");
		expect(exports[0]).not.toHaveProperty("turnEnd");

		// Reopen, switch to Custom, click "Up to current" (1..12)
		click(container.querySelector("button"));
		await sleep(50);
		click(
			Array.from(document.body.querySelectorAll("[role='radio']")).find((el) =>
				el.textContent?.includes("Custom"),
			),
		);
		await sleep(40);

		const upToCurrentBtn = Array.from(
			document.body.querySelectorAll("button"),
		).find((btn) => btn.textContent?.includes("Up to current"));
		click(upToCurrentBtn);
		await sleep(30);

		expect(
			document.body.querySelector("[data-testid='export-range-summary']")
				?.textContent,
		).toContain("12 turns selected");
		expect(
			document.body.querySelector("[data-testid='export-range-end-card']")
				?.textContent,
		).toContain("Turn 12");

		// Click "Last 10 turns" (16..25)
		const last10Btn = Array.from(document.body.querySelectorAll("button")).find(
			(btn) => btn.textContent?.includes("Last 10 turns"),
		);
		click(last10Btn);
		await sleep(30);
		expect(
			document.body.querySelector("[data-testid='export-range-summary']")
				?.textContent,
		).toContain("10 turns selected");
		expect(
			document.body.querySelector("[data-testid='export-range-start-card']")
				?.textContent,
		).toContain("Turn 16");

		// Dual-thumb slider keyboard stepping: index 0 is detail level, index 1 & 2 are range thumbs
		const sliders = document.body.querySelectorAll("[role='slider']");
		expect(sliders.length).toBe(3);
		const startThumb = sliders[1] as HTMLElement;
		const endThumb = sliders[2] as HTMLElement;
		expect(startThumb.getAttribute("aria-valuenow")).toBe("16");
		expect(endThumb.getAttribute("aria-valuenow")).toBe("25");

		startThumb.dispatchEvent(
			new win.KeyboardEvent("keydown", {
				key: "ArrowRight",
				bubbles: true,
				cancelable: true,
			}) as unknown as Event,
		);
		await sleep(30);
		expect(startThumb.getAttribute("aria-valuenow")).toBe("17");

		const exportBtn = document.body.querySelector(
			"[data-testid='export-submit-button']",
		);
		click(exportBtn);
		await sleep(30);

		expect(exports[1]).toMatchObject({
			turnStart: 17,
			turnEnd: 25,
		});
	});

	test("searchable boundary pickers filter by keyword/turn number and preserve start <= end", async () => {
		const exports: SingleExportOptions[] = [];
		renderPopover({
			turnOptions: makeTurnOptions(120),
			currentTurn: 60,
			onExport: (opts) => exports.push(opts),
		});
		await sleep(40);

		click(container.querySelector("button"));
		await sleep(50);
		click(
			Array.from(document.body.querySelectorAll("[role='radio']")).find((el) =>
				el.textContent?.includes("Custom"),
			),
		);
		await sleep(40);

		// Open Start picker and filter by keyword "auth token" -> Turn 14
		click(
			document.body.querySelector("[data-testid='export-range-start-card']"),
		);
		await sleep(30);
		const searchInput = document.body.querySelector(
			"[data-testid='export-turn-picker'] input",
		) as HTMLInputElement | null;
		expect(searchInput).not.toBeNull();
		if (!searchInput) throw new Error("Expected turn search input");

		setInputValue(searchInput, "auth token");
		await sleep(20);
		const filteredOptions =
			document.body.querySelectorAll("[data-turn-option]");
		expect(filteredOptions.length).toBe(1);
		expect(filteredOptions[0]?.getAttribute("data-turn-option")).toBe("14");

		click(filteredOptions[0]);
		await sleep(30);
		expect(
			document.body.querySelector("[data-testid='export-turn-picker']"),
		).toBeNull();
		expect(
			document.body.querySelector("[data-testid='export-range-start-card']")
				?.textContent,
		).toContain("Refactor auth token refresh middleware");

		// Open End picker, press Escape -> closes picker only (popover stays open)
		click(document.body.querySelector("[data-testid='export-range-end-card']"));
		await sleep(30);
		const endSearchInput = document.body.querySelector(
			"[data-testid='export-turn-picker'] input",
		) as HTMLInputElement | null;
		expect(endSearchInput).not.toBeNull();
		endSearchInput?.dispatchEvent(
			new win.KeyboardEvent("keydown", {
				key: "Escape",
				bubbles: true,
				cancelable: true,
			}) as unknown as Event,
		);
		await sleep(30);
		expect(
			document.body.querySelector("[data-testid='export-turn-picker']"),
		).toBeNull();
		expect(
			document.body.querySelector("[data-testid='export-range-end-card']"),
		).not.toBeNull();

		// Reopen End picker and pick Turn 10 (< current Start 14) -> clamps Start to 10
		click(document.body.querySelector("[data-testid='export-range-end-card']"));
		await sleep(30);
		const endSearchInput2 = document.body.querySelector(
			"[data-testid='export-turn-picker'] input",
		) as HTMLInputElement;
		setInputValue(endSearchInput2, "#10");
		await sleep(20);
		click(document.body.querySelector("[data-turn-option='10']"));
		await sleep(30);

		expect(
			document.body.querySelector("[data-testid='export-range-start-card']")
				?.textContent,
		).toContain("Turn 10");
		expect(
			document.body.querySelector("[data-testid='export-range-end-card']")
				?.textContent,
		).toContain("Turn 10");
		expect(
			document.body.querySelector("[data-testid='export-range-summary']")
				?.textContent,
		).toContain("1 turn selected");

		click(document.body.querySelector("[data-testid='export-submit-button']"));
		await sleep(30);
		expect(exports[0]).toMatchObject({
			turnStart: 10,
			turnEnd: 10,
		});
	});

	test("api.exportSession, downloadSessionMarkdown, exportSessionsBatch, and exportSessionsBatchStream forward includeReasoning and turn bounds", async () => {
		const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
		const origCreateObjectUrl = URL.createObjectURL;
		const origRevokeObjectUrl = URL.revokeObjectURL;
		URL.createObjectURL = () => "blob:mock";
		URL.revokeObjectURL = () => {};

		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			requests.push({ url, body });
			if (body.download) {
				return new Response("# Markdown", {
					status: 200,
					headers: {
						"Content-Disposition": 'attachment; filename="session.md"',
					},
				});
			}
			if (url === "/api/sessions/export") {
				return new Response(
					JSON.stringify({
						directory: "/tmp/out",
						outputPath: "/tmp/out",
						filename: "out",
						filesWritten: 1,
						skippedCount: 0,
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(
				JSON.stringify({
					path: "/tmp/session.md",
					filename: "session.md",
					bytes: 10,
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		}) as unknown as typeof fetch;

		try {
			await api.exportSession("claude", "s-1", "chat", "/tmp/out", {
				includeTimestamps: true,
				includeReasoning: true,
				includeSubagents: true,
				scopeSubagentsToRange: false,
				turnStart: 5,
				turnEnd: 18,
			});
			await api.exportSession("claude", "s-1", "chat", "/tmp/out", {
				includeTimestamps: true,
			});
			await api.downloadSessionMarkdown("claude", "s-1", "agent", {
				includeTokenStats: true,
				includeReasoning: false,
				includeSubagents: true,
				scopeSubagentsToRange: true,
				turnStart: 2,
				turnEnd: 9,
			});
			await api.exportSessionsBatch({
				keys: ["claude:s-1"],
				level: "chat",
				includeReasoning: true,
				directory: "/tmp/out",
			});
			await api.exportSessionsBatchStream({
				keys: ["claude:s-1"],
				level: "chat",
				includeTimestamps: true,
				includeTokenStats: false,
				includeReasoning: true,
				includeSubagents: false,
				directory: "/tmp/out",
			});

			expect(requests[0]?.url).toBe("/api/sessions/claude/s-1/export");
			expect(requests[0]?.body).toEqual({
				level: "chat",
				directory: "/tmp/out",
				includeTimestamps: true,
				includeReasoning: true,
				includeSubagents: true,
				scopeSubagentsToRange: false,
				turnStart: 5,
				turnEnd: 18,
			});
			expect(requests[1]?.body).not.toHaveProperty("turnStart");
			expect(requests[1]?.body).not.toHaveProperty("turnEnd");
			expect(requests[1]?.body).not.toHaveProperty("scopeSubagentsToRange");
			expect(requests[1]?.body).not.toHaveProperty("includeReasoning");
			expect(requests[2]?.body).toEqual({
				level: "agent",
				download: true,
				includeTokenStats: true,
				includeReasoning: false,
				includeSubagents: true,
				scopeSubagentsToRange: true,
				turnStart: 2,
				turnEnd: 9,
			});
			expect(requests[3]?.url).toBe("/api/sessions/export");
			expect(requests[3]?.body).toEqual({
				keys: ["claude:s-1"],
				level: "chat",
				includeReasoning: true,
				directory: "/tmp/out",
			});
			expect(requests[4]?.url).toBe("/api/sessions/export");
			expect(requests[4]?.body).toMatchObject({
				keys: ["claude:s-1"],
				level: "chat",
				includeTimestamps: true,
				includeTokenStats: false,
				includeReasoning: true,
				includeSubagents: false,
				directory: "/tmp/out",
				stream: true,
			});
		} finally {
			URL.createObjectURL = origCreateObjectUrl;
			URL.revokeObjectURL = origRevokeObjectUrl;
		}
	});

	test("preserves custom range across close/reopen, custom -> all -> custom, unmount/remount, and loading transitions", async () => {
		const exports: SingleExportOptions[] = [];
		const turns = makeTurnOptions(25);

		// 1. Mount while detail is still loading (turnOptions = []), then arrive with 10 turns
		renderPopover({
			sessionKey: "claude:s-loading",
			turnOptions: [],
			onExport: (opts) => exports.push(opts),
		});
		await sleep(40);
		renderPopover({
			sessionKey: "claude:s-loading",
			turnOptions: makeTurnOptions(10),
			currentTurn: 5,
			onExport: (opts) => exports.push(opts),
		});
		await sleep(30);

		click(container.querySelector("button"));
		await sleep(50);
		click(
			Array.from(document.body.querySelectorAll("[role='radio']")).find((el) =>
				el.textContent?.includes("Custom"),
			),
		);
		await sleep(30);
		expect(
			document.body.querySelector("[data-testid='export-range-summary']")
				?.textContent,
		).toContain("10 turns selected");
		expect(
			document.body.querySelector("[data-testid='export-range-end-card']")
				?.textContent,
		).toContain("Turn 10");

		// 2. Now mount session "claude:s-persist" with 25 turns, select "Up to current" (1..12)
		renderPopover({
			sessionKey: "claude:s-persist",
			turnOptions: turns,
			currentTurn: 12,
			onExport: (opts) => exports.push(opts),
		});
		await sleep(40);
		click(
			Array.from(document.body.querySelectorAll("[role='radio']")).find((el) =>
				el.textContent?.includes("Custom"),
			),
		);
		await sleep(30);
		click(
			Array.from(document.body.querySelectorAll("button")).find((btn) =>
				btn.textContent?.includes("Up to current"),
			),
		);
		await sleep(30);
		expect(
			document.body.querySelector("[data-testid='export-range-summary']")
				?.textContent,
		).toContain("12 turns selected");

		// Close popover and reopen -> custom range 1..12 must be preserved
		click(container.querySelector("button"));
		await sleep(40);
		click(container.querySelector("button"));
		await sleep(50);
		expect(
			document.body.querySelector("[data-testid='export-range-summary']")
				?.textContent,
		).toContain("12 turns selected");
		expect(
			document.body.querySelector("[data-testid='export-range-end-card']")
				?.textContent,
		).toContain("Turn 12");

		// Toggle Custom -> All -> Custom -> bounds 1..12 must still be preserved
		click(
			Array.from(document.body.querySelectorAll("[role='radio']")).find((el) =>
				el.textContent?.includes("All"),
			),
		);
		await sleep(30);
		expect(
			document.body.querySelector("[data-testid='export-range-summary']")
				?.textContent,
		).toContain("25 turns");
		click(
			Array.from(document.body.querySelectorAll("[role='radio']")).find((el) =>
				el.textContent?.includes("Custom"),
			),
		);
		await sleep(30);
		expect(
			document.body.querySelector("[data-testid='export-range-summary']")
				?.textContent,
		).toContain("12 turns selected");
		expect(
			document.body.querySelector("[data-testid='export-range-end-card']")
				?.textContent,
		).toContain("Turn 12");

		// Unmount and remount with same sessionKey -> bounds 1..12 preserved
		root.unmount();
		await sleep(20);
		root = ReactDOM.createRoot(container);
		renderPopover({
			sessionKey: "claude:s-persist",
			turnOptions: turns,
			currentTurn: 12,
			onExport: (opts) => exports.push(opts),
		});
		await sleep(40);
		click(container.querySelector("button"));
		await sleep(50);
		expect(
			document.body.querySelector("[data-testid='export-range-summary']")
				?.textContent,
		).toContain("12 turns selected");
		expect(
			document.body.querySelector("[data-testid='export-range-end-card']")
				?.textContent,
		).toContain("Turn 12");

		click(document.body.querySelector("[data-testid='export-submit-button']"));
		await sleep(30);
		expect(exports[0]).toMatchObject({ turnStart: 1, turnEnd: 12 });

		// resetAll clears exportRanges
		useAppStore.getState().resetAll();
		expect(useAppStore.getState().sessionDetail.exportRanges).toEqual({});
	});

	test("keeps popover width, scroll container, and toggle layout invariant when switching between All and Custom", async () => {
		renderPopover({
			turnOptions: makeTurnOptions(15),
			currentTurn: 6,
			onExport: () => {},
		});
		await sleep(40);

		click(container.querySelector("button"));
		await sleep(50);

		const popover = document.body.querySelector(
			"[data-slot='popover-content']",
		);
		const scrollArea = popover?.querySelector("[data-slot='scroll-area']");
		const toggleGroup = popover?.querySelector("[data-slot='toggle-group']");
		expect(popover).not.toBeNull();
		expect(scrollArea).not.toBeNull();
		expect(toggleGroup).not.toBeNull();

		const allPopoverClass = popover?.className ?? "";
		const allScrollClass = scrollArea?.className ?? "";
		expect(allPopoverClass).toContain("w-96");
		expect(allScrollClass).toContain("[scrollbar-gutter:stable]");
		expect(toggleGroup?.className ?? "").toContain("shrink-0");

		const customBtn = Array.from(
			document.body.querySelectorAll("[role='radio']"),
		).find((el) => el.textContent?.includes("Custom"));
		click(customBtn);
		await sleep(40);

		expect(popover?.className).toBe(allPopoverClass);
		expect(scrollArea?.className).toBe(allScrollClass);

		// Opening the inline turn picker must also keep popover width classes unchanged
		click(
			document.body.querySelector("[data-testid='export-range-start-card']"),
		);
		await sleep(40);
		expect(popover?.className).toBe(allPopoverClass);

		// Switching back to All keeps identical popover and scroll classes
		const allBtn = Array.from(
			document.body.querySelectorAll("[role='radio']"),
		).find((el) => el.textContent?.includes("All"));
		click(allBtn);
		await sleep(40);
		expect(popover?.className).toBe(allPopoverClass);
		expect(scrollArea?.className).toBe(allScrollClass);
	});

	test("scopeSubagentsToRange shows live matched count, persists setting, and forwards option when active", async () => {
		const exports: SingleExportOptions[] = [];
		const settingsPatches: Array<Record<string, unknown>> = [];
		let settingsState = {
			defaultDetailLevel: "chat",
			singleExportDetailLevel: "chat",
			singleExportIncludeTimestamps: true,
			singleExportIncludeTokenStats: false,
			singleExportIncludeSubagents: true,
			singleExportScopeSubagentsToRange: true,
		};

		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url === "/api/settings") {
				if (init?.method === "PUT" && init.body) {
					const patch = JSON.parse(String(init.body)) as Record<
						string,
						unknown
					>;
					settingsPatches.push(patch);
					settingsState = { ...settingsState, ...patch };
				}
				return new Response(JSON.stringify(settingsState), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as unknown as typeof fetch;

		const baseTs = Date.UTC(2026, 6, 10, 9, 0, 0);
		const turns: ExportTurnOption[] = Array.from({ length: 6 }, (_, idx) => {
			const startMs = baseTs + idx * 600_000;
			return {
				turnNumber: idx + 1,
				startedAt: startMs,
				startMs,
				endMs: startMs + 300_000,
				promptText: `Turn ${idx + 1} prompt`,
			};
		});
		const subagents: ExportSubagentWindow[] = [
			{ startedAt: baseTs + 650_000, endedAt: baseTs + 700_000 }, // overlaps turn 2
			{ startedAt: baseTs + 1_250_000, endedAt: baseTs + 1_300_000 }, // overlaps turn 3
			{ startedAt: baseTs + 2_450_000, endedAt: baseTs + 2_500_000 }, // overlaps turn 5
			{ startedAt: baseTs + 3_050_000, endedAt: baseTs + 3_100_000 }, // overlaps turn 6
		];
		expect(countSubagentsInTurnRange(turns, 2, 3, subagents)).toBe(2);

		renderPopover({
			sessionKey: "claude:s-subagents",
			subagentCount: subagents.length,
			subagents,
			turnOptions: turns,
			currentTurn: 3,
			onExport: (opts) => exports.push(opts),
		});
		await sleep(50);

		click(container.querySelector("button"));
		await sleep(50);

		// Hidden in "All" mode
		expect(
			document.body.querySelector("#single-export-scope-subagents"),
		).toBeNull();

		// Switch to Custom and choose "Up to current" (turns 1..3 -> 2 matched subagents)
		click(
			Array.from(document.body.querySelectorAll("[role='radio']")).find((el) =>
				el.textContent?.includes("Custom"),
			),
		);
		await sleep(30);
		click(
			Array.from(document.body.querySelectorAll("button")).find((btn) =>
				btn.textContent?.includes("Up to current"),
			),
		);
		await sleep(30);

		const scopeSwitch = document.body.querySelector(
			"#single-export-scope-subagents",
		);
		expect(scopeSwitch).not.toBeNull();
		expect(scopeSwitch?.getAttribute("aria-checked")).toBe("true");
		expect(
			document.body.querySelector(
				"[data-testid='export-subagents-in-range-count']",
			)?.textContent,
		).toBe("2 / 4 in range");

		// Switch to "From current" (turns 3..6 -> 3 matched subagents)
		click(
			Array.from(document.body.querySelectorAll("button")).find((btn) =>
				btn.textContent?.includes("From current"),
			),
		);
		await sleep(30);
		expect(
			document.body.querySelector(
				"[data-testid='export-subagents-in-range-count']",
			)?.textContent,
		).toBe("3 / 4 in range");

		// Export with scopeSubagentsToRange = true
		click(document.body.querySelector("[data-testid='export-submit-button']"));
		await sleep(30);
		expect(exports[0]).toMatchObject({
			includeSubagents: true,
			scopeSubagentsToRange: true,
			turnStart: 3,
			turnEnd: 6,
		});

		// Reopen, toggle scopeSubagentsToRange OFF -> persists setting and exports false
		click(container.querySelector("button"));
		await sleep(50);
		click(document.body.querySelector("#single-export-scope-subagents"));
		await sleep(40);
		expect(settingsPatches).toContainEqual({
			singleExportScopeSubagentsToRange: false,
		});

		click(document.body.querySelector("[data-testid='export-submit-button']"));
		await sleep(30);
		expect(exports[1]).toMatchObject({
			includeSubagents: true,
			scopeSubagentsToRange: false,
			turnStart: 3,
			turnEnd: 6,
		});
	});

	test("single-session includeReasoning toggle persists setting and forwards option on export", async () => {
		const exports: SingleExportOptions[] = [];
		const settingsPatches: Array<Record<string, unknown>> = [];
		let settingsState = {
			defaultDetailLevel: "chat",
			singleExportDetailLevel: "chat",
			singleExportIncludeTimestamps: true,
			singleExportIncludeTokenStats: false,
			singleExportIncludeReasoning: false,
			singleExportIncludeSubagents: false,
			singleExportScopeSubagentsToRange: true,
		};

		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url === "/api/settings") {
				if (init?.method === "PUT" && init.body) {
					const patch = JSON.parse(String(init.body)) as Record<
						string,
						unknown
					>;
					settingsPatches.push(patch);
					settingsState = { ...settingsState, ...patch };
				}
				return new Response(JSON.stringify(settingsState), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as unknown as typeof fetch;

		renderPopover({
			sessionKey: "claude:s-reasoning",
			turnOptions: makeTurnOptions(2),
			onExport: (opts) => exports.push(opts),
		});
		await sleep(40);

		click(container.querySelector("button"));
		await sleep(50);

		const reasoningSwitch = document.body.querySelector(
			"#single-export-reasoning",
		);
		expect(reasoningSwitch).not.toBeNull();
		expect(reasoningSwitch?.getAttribute("aria-checked")).toBe("false");

		click(reasoningSwitch);
		await sleep(40);
		expect(settingsPatches).toContainEqual({
			singleExportIncludeReasoning: true,
		});
		expect(reasoningSwitch?.getAttribute("aria-checked")).toBe("true");

		click(document.body.querySelector("[data-testid='export-submit-button']"));
		await sleep(30);
		expect(exports[0]).toMatchObject({ includeReasoning: true });
	});

	test("BatchExportDialog includeReasoning toggle persists setting and forwards option to stream API", async () => {
		const settingsPatches: Array<Record<string, unknown>> = [];
		const exportRequests: Array<Record<string, unknown>> = [];
		let settingsState = {
			defaultDetailLevel: "chat",
			batchExportDetailLevel: "chat",
			batchExportIncludeTimestamps: true,
			batchExportIncludeTokenStats: false,
			batchExportIncludeReasoning: false,
			batchExportIncludeSubagents: false,
			batchExportAsZip: false,
			batchExportOrganization: "flat",
			batchExportPathTemplate: "{harness}/{year}/{month}/{title}-{id}.md",
		};

		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url === "/api/settings") {
				if (init?.method === "PUT" && init.body) {
					const patch = JSON.parse(String(init.body)) as Record<
						string,
						unknown
					>;
					settingsPatches.push(patch);
					settingsState = { ...settingsState, ...patch };
				}
				return new Response(JSON.stringify(settingsState), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url === "/api/dialog/directory") {
				return new Response(
					JSON.stringify({
						supported: true,
						path: "/tmp/batch-out",
						cancelled: false,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url === "/api/sessions/export") {
				exportRequests.push(JSON.parse(String(init?.body ?? "{}")));
				return new Response(
					JSON.stringify({
						directory: "/tmp/batch-out",
						outputPath: "/tmp/batch-out",
						filename: "batch-out",
						filesWritten: 1,
						skippedCount: 0,
						warnings: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as unknown as typeof fetch;

		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		root.render(
			React.createElement(
				I18nextProvider,
				{ i18n },
				React.createElement(
					QueryClientProvider,
					{ client: queryClient },
					React.createElement(
						SettingsProvider,
						null,
						React.createElement(BatchExportDialog, {
							open: true,
							sessionKeys: ["claude:s-1"],
							defaultDetailLevel: "chat",
							onOpenChange: () => {},
						}),
					),
				),
			),
		);
		await sleep(50);

		const reasoningSwitch = document.body.querySelector(
			"#batch-export-reasoning",
		);
		expect(reasoningSwitch).not.toBeNull();
		expect(reasoningSwitch?.getAttribute("aria-checked")).toBe("false");

		click(reasoningSwitch);
		await sleep(40);
		expect(settingsPatches).toContainEqual({
			batchExportIncludeReasoning: true,
		});
		expect(reasoningSwitch?.getAttribute("aria-checked")).toBe("true");

		const startBtn = Array.from(document.body.querySelectorAll("button")).find(
			(btn) => btn.textContent?.includes("Export"),
		);
		click(startBtn);
		await sleep(60);

		expect(exportRequests.length).toBe(1);
		expect(exportRequests[0]).toMatchObject({
			keys: ["claude:s-1"],
			level: "chat",
			includeTimestamps: true,
			includeTokenStats: false,
			includeReasoning: true,
			includeSubagents: false,
			directory: "/tmp/batch-out",
			stream: true,
		});
	});

	test("new export range translations across all 8 locales avoid forbidden separator characters", () => {
		const newKeys = [
			"sessions.exportIncludeReasoning",
			"sessions.exportIncludeAgentMessages",
			"tool.action.agentMessage",
			"session.agentMessage",
			"sessions.exportRange",
			"sessions.exportRangeCustom",
			"sessions.exportPresetUpToCurrent",
			"sessions.exportPresetFromCurrent",
			"sessions.exportPresetLast10",
			"sessions.exportRangeStart",
			"sessions.exportRangeEnd",
			"sessions.exportSelectedTurns",
			"sessions.exportSelectedTurns_one",
			"sessions.exportSelectedTurns_other",
			"sessions.exportSearchTurns",
			"sessions.exportScopeSubagentsToRange",
			"sessions.exportSubagentsInRange",
		] as const;

		for (const [locale, dict] of Object.entries(LOCALE_RESOURCES)) {
			for (const key of newKeys) {
				const value = dict[key];
				expect(value, `${locale}:${key} missing`).toBeTruthy();
				expect(value).not.toMatch(/[·;；|•]/u);
			}
		}
	});

	test("api.exportSessionStream streams progress, handles directory and browser downloads, and propagates stream errors", async () => {
		const origCreateObjectUrl = URL.createObjectURL;
		const origRevokeObjectUrl = URL.revokeObjectURL;
		const downloaded: Array<{ blob: Blob; filename: string }> = [];
		let lastBlob: Blob | null = null;
		URL.createObjectURL = (obj: Blob | MediaSource) => {
			lastBlob = obj as Blob;
			return "blob:stream-mock";
		};
		URL.revokeObjectURL = () => {};
		const origAnchorClick = win.HTMLAnchorElement.prototype.click;
		win.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
			if (lastBlob) {
				downloaded.push({ blob: lastBlob, filename: this.download });
			}
		};

		const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
		const encoder = new TextEncoder();

		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			requests.push({ url, body });

			if (body.turnStart === 99) {
				const stream = new ReadableStream({
					start(controller) {
						controller.enqueue(
							encoder.encode(
								`${JSON.stringify({ type: "error", error: "No messages in the selected turn range at this detail level" })}\n`,
							),
						);
						controller.close();
					},
				});
				return new Response(stream, {
					status: 200,
					headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
				});
			}

			if (body.download) {
				const zipBase64 = Buffer.from("PK\x03\x04fake-zip").toString("base64");
				const stream = new ReadableStream({
					start(controller) {
						controller.enqueue(
							encoder.encode(
								`${JSON.stringify({ type: "progress", completed: 1, total: 2, currentTitle: "Parent" })}\n`,
							),
						);
						controller.enqueue(
							encoder.encode(
								`${JSON.stringify({
									type: "done",
									result: {
										path: "parent.zip",
										filename: "parent.zip",
										bytes: 12,
										filesWritten: 2,
										subagentCount: 1,
									},
									fileBase64: zipBase64,
									filename: "parent.zip",
									contentType: "application/zip",
								})}\n`,
							),
						);
						controller.close();
					},
				});
				return new Response(stream, {
					status: 200,
					headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
				});
			}

			const stream = new ReadableStream({
				start(controller) {
					controller.enqueue(
						encoder.encode(
							`${JSON.stringify({ type: "progress", completed: 0, total: 3, currentTitle: "Parent" })}\n`,
						),
					);
					controller.enqueue(
						encoder.encode(
							`${JSON.stringify({ type: "progress", completed: 2, total: 3, currentTitle: "Explorer" })}\n`,
						),
					);
					controller.enqueue(
						encoder.encode(
							`${JSON.stringify({
								type: "done",
								result: {
									path: "/tmp/out/parent.md",
									filename: "parent.md",
									bytes: 256,
									filesWritten: 3,
									subagentCount: 2,
								},
							})}\n`,
						),
					);
					controller.close();
				},
			});
			return new Response(stream, {
				status: 200,
				headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
			});
		}) as unknown as typeof fetch;

		try {
			const progressLog: SingleExportProgress[] = [];
			const diskResult = await api.exportSessionStream(
				"claude",
				"s-stream",
				"chat",
				{
					directory: "/tmp/out",
					includeSubagents: true,
					scopeSubagentsToRange: true,
					turnStart: 1,
					turnEnd: 4,
					onProgress: (p) => progressLog.push(p),
				},
			);
			expect(diskResult).toEqual({
				path: "/tmp/out/parent.md",
				filename: "parent.md",
				bytes: 256,
				filesWritten: 3,
				subagentCount: 2,
			});
			expect(progressLog).toEqual([
				{ completed: 0, total: 3, currentTitle: "Parent" },
				{ completed: 2, total: 3, currentTitle: "Explorer" },
			]);
			expect(requests[0]?.body).toMatchObject({
				level: "chat",
				directory: "/tmp/out",
				includeSubagents: true,
				scopeSubagentsToRange: true,
				turnStart: 1,
				turnEnd: 4,
				stream: true,
			});

			const downloadResult = await api.exportSessionStream(
				"claude",
				"s-stream",
				"chat",
				{
					includeSubagents: true,
					download: true,
				},
			);
			expect(downloadResult.filename).toBe("parent.zip");
			expect(downloaded.length).toBe(1);
			expect(downloaded[0]?.filename).toBe("parent.zip");
			expect(downloaded[0]?.blob.type).toBe("application/zip");

			await expect(
				api.exportSessionStream("claude", "s-stream", "chat", {
					turnStart: 99,
					turnEnd: 100,
				}),
			).rejects.toThrow(
				"No messages in the selected turn range at this detail level",
			);
		} finally {
			URL.createObjectURL = origCreateObjectUrl;
			URL.revokeObjectURL = origRevokeObjectUrl;
			win.HTMLAnchorElement.prototype.click = origAnchorClick;
		}
	});

	test("SessionExportPopover shows spinning clickable trigger, progress bar, and cancel action while exporting", async () => {
		let cancelled = 0;
		renderPopover({
			sessionKey: "claude:s-exporting",
			exporting: true,
			exportProgress: { completed: 2, total: 5, currentTitle: "Explorer" },
			iconOnly: true,
			turnOptions: makeTurnOptions(10),
			currentTurn: 4,
			onExport: () => {},
			onCancelExport: () => {
				cancelled += 1;
			},
		});
		await sleep(40);

		const trigger = container.querySelector("button") as HTMLButtonElement;
		expect(trigger).not.toBeNull();
		expect(trigger.disabled).toBe(false);
		expect(trigger.getAttribute("data-exporting")).toBe("true");
		expect(trigger.querySelector(".animate-spin")).not.toBeNull();

		// Clicking the spinning trigger opens the popover with progress and Cancel button
		click(trigger);
		await sleep(50);

		const popover = document.body.querySelector(
			"[data-slot='popover-content']",
		);
		expect(popover?.className).toContain("w-96");
		const progressBlock = document.body.querySelector(
			"[data-testid='single-export-progress']",
		);
		expect(progressBlock).not.toBeNull();
		expect(progressBlock?.textContent).toContain("Explorer");
		expect(progressBlock?.textContent).toContain("2 / 5 (40%)");

		const submitBtn = document.body.querySelector(
			"[data-testid='export-submit-button']",
		) as HTMLButtonElement | null;
		expect(submitBtn?.disabled).toBe(true);

		const cancelBtn = document.body.querySelector(
			"[data-testid='export-cancel-button']",
		);
		expect(cancelBtn).not.toBeNull();
		click(cancelBtn);
		await sleep(20);
		expect(cancelled).toBe(1);
	});

	test("SessionDetailPage shows progress pill, aborts stream cleanly on Cancel, and guards against mid-export session switches", async () => {
		const encoder = new TextEncoder();
		const state: {
			streamController: ReadableStreamDefaultController<Uint8Array> | null;
			activeSignal: AbortSignal | null;
			navigateTo: ((to: string) => void) | null;
		} = {
			streamController: null,
			activeSignal: null,
			navigateTo: null,
		};
		const revealCalls: string[] = [];

		const makeSessionPayload = (id: string, title: string) => ({
			summary: {
				key: `claude:${id}`,
				harness: "claude",
				sessionId: id,
				title,
				cwd: "/workspace/demo",
				projectName: "demo",
				models: ["claude-sonnet-4"],
				startedAt: Date.UTC(2026, 6, 10, 9, 0, 0),
				lastActivityAt: Date.UTC(2026, 6, 10, 9, 5, 0),
				durationMs: 300_000,
				totals: {
					sessions: 1,
					messages: 2,
					requests: 1,
					inputTokens: 100,
					outputTokens: 50,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
					reasoningTokens: 0,
					costUsd: 0.01,
					estimatedRequests: 0,
					unpricedRequests: 0,
				},
				isSubagent: false,
				isReview: false,
				hasTranscript: true,
			},
			stats: {
				turns: 1,
				userMessages: 1,
				assistantMessages: 1,
				toolCalls: 0,
				toolErrors: 0,
				reasoningBlocks: 0,
				models: [],
				tools: [],
			},
			level: "agent_full",
			items: [
				{
					id: `${id}-u1`,
					order: 0,
					turnId: "t1",
					role: "user",
					kind: "message",
					phase: "unknown",
					text: `Prompt for ${title}`,
					name: null,
					inputText: null,
					outputText: null,
					toolCallId: null,
					category: null,
					status: null,
					timestamp: Date.UTC(2026, 6, 10, 9, 0, 0),
					truncated: false,
				},
				{
					id: `${id}-a1`,
					order: 1,
					turnId: "t1",
					role: "assistant",
					kind: "message",
					phase: "final",
					text: `Answer for ${title}`,
					name: null,
					inputText: null,
					outputText: null,
					toolCallId: null,
					category: null,
					status: null,
					timestamp: Date.UTC(2026, 6, 10, 9, 0, 5),
					truncated: false,
				},
			],
			turns: [
				{
					id: "t1",
					index: 0,
					startedAt: Date.UTC(2026, 6, 10, 9, 0, 0),
					endedAt: Date.UTC(2026, 6, 10, 9, 0, 5),
					requests: 1,
					totals: {
						sessions: 1,
						messages: 2,
						requests: 1,
						inputTokens: 100,
						outputTokens: 50,
						cacheReadTokens: 0,
						cacheWriteTokens: 0,
						reasoningTokens: 0,
						costUsd: 0.01,
						estimatedRequests: 0,
						unpricedRequests: 0,
					},
					models: ["claude-sonnet-4"],
				},
			],
			totalItems: 2,
			truncated: false,
			warnings: [],
			childSessions: [],
		});

		globalThis.fetch = (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url === "/api/settings") {
				return new Response(
					JSON.stringify({
						defaultDetailLevel: "chat",
						singleExportDetailLevel: "chat",
						singleExportIncludeTimestamps: true,
						singleExportIncludeTokenStats: false,
						singleExportIncludeReasoning: false,
						singleExportIncludeSubagents: false,
						singleExportScopeSubagentsToRange: true,
						liveTrackingEnabled: false,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.startsWith("/api/sessions/claude/sess-a/export")) {
				state.activeSignal = init?.signal ?? null;
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						state.streamController = controller;
						controller.enqueue(
							encoder.encode(
								`${JSON.stringify({ type: "progress", completed: 1, total: 3, currentTitle: "Session A" })}\n`,
							),
						);
						init?.signal?.addEventListener(
							"abort",
							() => {
								try {
									controller.error(new DOMException("Aborted", "AbortError"));
								} catch {}
							},
							{ once: true },
						);
					},
				});
				return new Response(stream, {
					status: 200,
					headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
				});
			}
			if (url.startsWith("/api/sessions/claude/sess-a")) {
				return new Response(
					JSON.stringify(makeSessionPayload("sess-a", "Session A")),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.startsWith("/api/sessions/claude/sess-b")) {
				return new Response(
					JSON.stringify(makeSessionPayload("sess-b", "Session B")),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url === "/api/dialog/directory") {
				return new Response(
					JSON.stringify({
						supported: true,
						path: "/tmp/exports",
						cancelled: false,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url === "/api/dialog/reveal") {
				const body = init?.body
					? (JSON.parse(String(init.body)) as { path?: string })
					: {};
				if (body.path) revealCalls.push(body.path);
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.startsWith("/api/sessions")) {
				return new Response(
					JSON.stringify({ sessions: [], indexedAt: null, warnings: [] }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as unknown as typeof fetch;

		function NavBridge() {
			const navigate = useNavigate();
			state.navigateTo = (to: string) => {
				void navigate(to);
			};
			return null;
		}

		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		root.render(
			React.createElement(
				I18nextProvider,
				{ i18n },
				React.createElement(
					QueryClientProvider,
					{ client: queryClient },
					React.createElement(
						SettingsProvider,
						null,
						React.createElement(
							MemoryRouter,
							{ initialEntries: ["/sessions/claude/sess-a"] },
							React.createElement(
								RangeProvider,
								null,
								React.createElement(NavBridge),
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
		await sleep(80);

		// 1. Start export on Session A -> spinning trigger + status pill with progress appear
		const exportTrigger = document.body.querySelector(
			"button[aria-label='Export']",
		);
		expect(exportTrigger).not.toBeNull();
		click(exportTrigger);
		await sleep(50);
		click(document.body.querySelector("[data-testid='export-submit-button']"));
		await sleep(80);

		const pill = document.body.querySelector(
			"[data-testid='session-export-status-pill']",
		);
		expect(pill).not.toBeNull();
		expect(pill?.textContent).toContain("Exporting");
		expect(pill?.textContent).toContain("1 / 3");
		expect(pill?.textContent).toContain("Session A");
		const spinningTrigger = document.body.querySelector(
			"button[data-exporting='true']",
		) as HTMLButtonElement | null;
		expect(spinningTrigger).not.toBeNull();
		expect(spinningTrigger?.disabled).toBe(false);

		// 2. Click Cancel on the pill -> aborts fetch signal, clears UI, shows NO error dialog
		click(
			document.body.querySelector("[data-testid='session-export-pill-cancel']"),
		);
		await sleep(50);
		expect(state.activeSignal?.aborted).toBe(true);
		expect(
			document.body.querySelector("[data-testid='session-export-status-pill']"),
		).toBeNull();
		expect(document.body.textContent).not.toContain("Export failed");

		// 3. Start export on Session A again, then switch to Session B mid-export
		state.streamController = null;
		click(document.body.querySelector("button[aria-label='Export']"));
		await sleep(50);
		click(document.body.querySelector("[data-testid='export-submit-button']"));
		await sleep(80);
		expect(
			document.body.querySelector("[data-testid='session-export-status-pill']"),
		).not.toBeNull();

		state.navigateTo?.("/sessions/claude/sess-b");
		await sleep(80);

		// Session B must NOT show Session A's progress pill or spinning icon
		expect(
			document.body.querySelector("[data-testid='session-export-status-pill']"),
		).toBeNull();
		expect(
			document.body.querySelector("button[data-exporting='true']"),
		).toBeNull();

		// When Session A's in-flight export now resolves, Session B must NOT show a stale result dialog or revealPath
		const getController = () => state.streamController;
		const ctrl = getController();
		expect(ctrl).not.toBeNull();
		ctrl?.enqueue(
			encoder.encode(
				`${JSON.stringify({
					type: "done",
					result: {
						path: "/tmp/exports/session-a.md",
						filename: "session-a.md",
						bytes: 120,
						filesWritten: 1,
						subagentCount: 0,
					},
				})}\n`,
			),
		);
		ctrl?.close();
		await sleep(80);

		expect(revealCalls).toEqual([]);
		expect(document.body.textContent).not.toContain(
			"/tmp/exports/session-a.md",
		);
		expect(document.body.textContent).not.toContain("Saved to");
	});
});
