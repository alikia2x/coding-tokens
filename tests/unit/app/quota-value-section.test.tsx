import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type {
	QuotaModelCapacityEstimate,
	QuotaPoolValueSummary,
	QuotaProviderValueReport,
	QuotaValueCycleRow,
	QuotaWindowCapacityEstimate,
} from "@shared/types";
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
const { QueryClient, QueryClientProvider } = await import(
	"@tanstack/react-query"
);
const { renderToStaticMarkup } = await import("react-dom/server");
const { I18nextProvider } = await import("react-i18next");
const { MemoryRouter } = await import("react-router");
const { buildPoolModelCapacityRows, formatQuotaUsd } = await import(
	"~/components/quota-format"
);
const {
	CycleLedgerSection,
	ModelBreakdownSection,
	ProviderValueDetail,
	QuotaValueSection,
} = await import("~/components/quota-value-section");
const { TooltipProvider } = await import("~/components/ui/tooltip");
const { default: i18n } = await import("~/lib/i18n");
const { useAppStore } = await import("~/lib/store");

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function click(element: Element | null | undefined) {
	if (!element) throw new Error("Element not found for click");
	element.dispatchEvent(
		new win.MouseEvent("mousedown", {
			bubbles: true,
			cancelable: true,
			button: 0,
		}) as unknown as Event,
	);
	element.dispatchEvent(
		new win.MouseEvent("click", {
			bubbles: true,
			cancelable: true,
			button: 0,
		}) as unknown as Event,
	);
}

function makeDist(median: number) {
	return {
		sampleCount: 4,
		mean: median,
		median,
		p25: median * 0.9,
		p75: median * 1.1,
		min: median * 0.8,
		max: median * 1.2,
	};
}

function makeModelEst(
	overrides: Partial<QuotaModelCapacityEstimate>,
): QuotaModelCapacityEstimate {
	return {
		model: "claude-opus-4-6",
		isOther: false,
		sampleCount: 4,
		pureSampleCount: 2,
		totalUsageUsd: 30,
		totalTokens: 20_000_000,
		totalRequests: 1_100,
		periodMixShare: 0.65,
		estimatedCapacityUsd: 11.2,
		estimatedCapacityTokens: 48_320_000,
		estimatedCapacityRequests: 2_240,
		pureMedianUsd: 11.2,
		pureP25Usd: 10.1,
		pureP75Usd: 12.4,
		pureUsdDistribution: null,
		...overrides,
	};
}

function makeWindowEst(
	overrides: Partial<QuotaWindowCapacityEstimate>,
): QuotaWindowCapacityEstimate {
	return {
		windowId: "five_hour",
		windowLabel: "5-hour session",
		windowMinutes: 300,
		cadence: "five_hour",
		poolKey: "default",
		poolLabel: "Default",
		isSubWindow: false,
		hasUsageData: true,
		hasExplicitLimit: false,
		sampleCount: 5,
		totalDeltaPercent: 250,
		estimatedCapacityUsd: 11.2,
		effectiveCapacityUsd: 11.2,
		effectiveMultiplier: 12.4,
		diagnostics: null,
		models: [
			makeModelEst({ model: "claude-opus-4-6" }),
			makeModelEst({
				model: "claude-sonnet-4-6",
				periodMixShare: 0.35,
				estimatedCapacityUsd: 14.8,
			}),
		],
		usdDistribution: makeDist(11.2),
		tokensDistribution: makeDist(48_320_000),
		requestsDistribution: makeDist(2_240),
		sessionsDistribution: makeDist(18),
		latestObservationAt: 1_750_000_000_000,
		impliedMonthlyUsd: null,
		...overrides,
	};
}

describe("QuotaValueSection progressive disclosure", () => {
	test("renders calm summary strip by default, collapses heavy tables, and gates cycle ledger fetch", () => {
		const pool: QuotaPoolValueSummary = {
			poolKey: "default",
			poolLabel: "Default",
			hasUsageData: true,
			sampleCount: 8,
			bindingCadence: "weekly",
			bindingWindowId: "weekly",
			estimatedMonthlyCapacityUsd: 239.4,
			planMultiplier: 11.97,
			periodUsageUsd: 69.2,
			periodTokens: 313_450_000,
			periodRequests: 2_240,
			windows: [
				makeWindowEst({
					windowId: "five_hour",
					cadence: "five_hour",
					estimatedCapacityUsd: 11.2,
					effectiveCapacityUsd: 11.2,
					tokensDistribution: makeDist(48_320_000),
					requestsDistribution: makeDist(2_240),
				}),
				makeWindowEst({
					windowId: "weekly",
					windowLabel: "Weekly",
					windowMinutes: 10_080,
					cadence: "weekly",
					estimatedCapacityUsd: 55.8,
					effectiveCapacityUsd: 55.8,
					impliedMonthlyUsd: 239.4,
					tokensDistribution: makeDist(313_450_000),
					requestsDistribution: makeDist(12_400),
				}),
			],
		};

		const report: QuotaProviderValueReport = {
			providerId: "claude",
			accountKey: "acct-a",
			displayName: "Claude",
			harnessId: "claude",
			planName: "Pro",
			monthlyPriceUsd: 20,
			priceSource: "plan_default",
			inferredMonthlyPriceUsd: 20,
			estimatedMonthlyCapacityUsd: 239.4,
			planMultiplier: 11.97,
			bindingCadence: "weekly",
			actualPeriodDays: 30,
			actualUsageUsd: 69.2,
			actualTokens: 313_450_000,
			actualRequests: 2_240,
			actualSessions: 25,
			realizedMultiplier: 3.46,
			utilizationRatio: 0.29,
			totalObservations: 8,
			confidence: "high",
			windows: pool.windows,
			pools: [pool],
			history: [],
			weeklyModelSeries: [],
			weeklyNormalizedHistory: [],
		};

		const breakdown = buildPoolModelCapacityRows(pool, 20);
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		const prevLang = i18n.language;
		void i18n.changeLanguage("zh-CN");
		try {
			const tZh = i18n.getFixedT("zh-CN");
			expect(
				tZh("quotas.value.monthlyEquivalent", {
					amount: formatQuotaUsd(239.4),
				}),
			).toBe("估算 $239/月");
			expect(
				tZh("quotas.value.actualUsageShort", {
					amount: formatQuotaUsd(69.2),
					days: 30,
				}),
			).toBe("近 30 天 $69");

			const html = renderToStaticMarkup(
				<QueryClientProvider client={queryClient}>
					<I18nextProvider i18n={i18n}>
						<TooltipProvider>
							<ProviderValueDetail report={report} />
						</TooltipProvider>
					</I18nextProvider>
				</QueryClientProvider>,
			);

			expect(html).toContain("$11");
			expect(html).toContain("$56");
			expect(html).toContain("48M");
			expect(html).toContain("313M");
			expect(html).toContain("2.2k");
			expect(html).toContain("12k");
			expect(html).not.toContain('role="tablist"');
			expect(html).toContain("按模型拆解");
			expect(html).toContain("2 个模型");
			expect(html).toContain("消耗关联明细");
			expect(html).toContain('aria-expanded="false"');
			expect(html).not.toContain("claude-opus-4-6");
			expect(html).not.toContain("推算满额容量");

			const ledgerQueries = queryClient
				.getQueryCache()
				.findAll({ queryKey: ["quotaValueCycles"] });
			expect(ledgerQueries).toHaveLength(1);
			expect(
				(ledgerQueries[0]?.options as { enabled?: boolean } | undefined)
					?.enabled,
			).toBe(false);

			const expandedModelsHtml = renderToStaticMarkup(
				<QueryClientProvider client={queryClient}>
					<I18nextProvider i18n={i18n}>
						<TooltipProvider>
							<ModelBreakdownSection breakdown={breakdown} defaultOpen />
						</TooltipProvider>
					</I18nextProvider>
				</QueryClientProvider>,
			);
			expect(expandedModelsHtml).toContain('aria-expanded="true"');
			expect(expandedModelsHtml).toContain("claude-opus-4-6");
			expect(expandedModelsHtml).toContain("claude-sonnet-4-6");

			const openQueryClient = new QueryClient({
				defaultOptions: { queries: { retry: false } },
			});
			const expandedLedgerHtml = renderToStaticMarkup(
				<QueryClientProvider client={openQueryClient}>
					<I18nextProvider i18n={i18n}>
						<TooltipProvider>
							<CycleLedgerSection report={report} pools={[pool]} defaultOpen />
						</TooltipProvider>
					</I18nextProvider>
				</QueryClientProvider>,
			);
			expect(expandedLedgerHtml).toContain('aria-expanded="true"');
			expect(expandedLedgerHtml).toContain("全部周期");
			const openLedgerQueries = openQueryClient
				.getQueryCache()
				.findAll({ queryKey: ["quotaValueCycles"] });
			expect(openLedgerQueries).toHaveLength(1);
			expect(
				(openLedgerQueries[0]?.options as { enabled?: boolean } | undefined)
					?.enabled,
			).toBe(true);

			// Multi-pool reports show pool tabs, and empty pools render clean empty state.
			const emptyPool: QuotaPoolValueSummary = {
				poolKey: "3p",
				poolLabel: "Claude/GPT",
				hasUsageData: false,
				sampleCount: 0,
				bindingCadence: null,
				bindingWindowId: null,
				estimatedMonthlyCapacityUsd: null,
				planMultiplier: null,
				periodUsageUsd: 0,
				periodTokens: 0,
				periodRequests: 0,
				windows: [],
			};
			const emptyMultiPoolHtml = renderToStaticMarkup(
				<QueryClientProvider client={queryClient}>
					<I18nextProvider i18n={i18n}>
						<TooltipProvider>
							<ProviderValueDetail
								report={{
									...report,
									pools: [emptyPool, pool],
									windows: pool.windows,
								}}
							/>
						</TooltipProvider>
					</I18nextProvider>
				</QueryClientProvider>,
			);
			expect(emptyMultiPoolHtml).toContain('role="tablist"');
			expect(emptyMultiPoolHtml).toContain("额度池尚无本地模型用量关联记录");
			expect(emptyMultiPoolHtml).not.toContain("按模型拆解");
		} finally {
			void i18n.changeLanguage(prevLang);
		}
	});
});

describe("QuotaValueSection store persistence across unmount/remount", () => {
	let container: HTMLDivElement;
	let root: Root;
	const originalFetch = globalThis.fetch;

	beforeAll(() => {
		applyHappyDomGlobals();
		void i18n.changeLanguage("en");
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
	});

	afterEach(async () => {
		root.unmount();
		await sleep(20);
		container.remove();
		document.body.innerHTML = "";
		globalThis.fetch = originalFetch;
		useAppStore.getState().resetAll();
	});

	function buildPersistenceReports(): {
		reports: QuotaProviderValueReport[];
		cyclesByAccount: Record<string, QuotaValueCycleRow[]>;
	} {
		const week1 = Date.UTC(2026, 6, 6);
		const week2 = Date.UTC(2026, 6, 13);
		const poolDefault: QuotaPoolValueSummary = {
			poolKey: "default",
			poolLabel: "Default",
			hasUsageData: true,
			sampleCount: 4,
			bindingCadence: "weekly",
			bindingWindowId: "weekly",
			estimatedMonthlyCapacityUsd: 180,
			planMultiplier: 9,
			periodUsageUsd: 40,
			periodTokens: 100_000_000,
			periodRequests: 800,
			windows: [
				makeWindowEst({
					windowId: "five_hour",
					cadence: "five_hour",
					poolKey: "default",
					estimatedCapacityUsd: 12,
					effectiveCapacityUsd: 12,
				}),
				makeWindowEst({
					windowId: "weekly",
					cadence: "weekly",
					poolKey: "default",
					estimatedCapacityUsd: 45,
					effectiveCapacityUsd: 45,
					impliedMonthlyUsd: 180,
				}),
			],
		};
		const poolSpark: QuotaPoolValueSummary = {
			poolKey: "spark",
			poolLabel: "Spark",
			hasUsageData: true,
			sampleCount: 5,
			bindingCadence: "five_hour",
			bindingWindowId: "five_hour",
			estimatedMonthlyCapacityUsd: 260,
			planMultiplier: 13,
			periodUsageUsd: 55,
			periodTokens: 160_000_000,
			periodRequests: 1_200,
			windows: [
				makeWindowEst({
					windowId: "five_hour",
					cadence: "five_hour",
					poolKey: "spark",
					estimatedCapacityUsd: 18,
					effectiveCapacityUsd: 18,
				}),
				makeWindowEst({
					windowId: "weekly",
					cadence: "weekly",
					poolKey: "spark",
					estimatedCapacityUsd: 62,
					effectiveCapacityUsd: 62,
					impliedMonthlyUsd: 260,
				}),
			],
		};

		const codexReport: QuotaProviderValueReport = {
			providerId: "codex",
			accountKey: "acct-codex",
			displayName: "Codex",
			harnessId: "codex",
			planName: "Plus",
			monthlyPriceUsd: 20,
			priceSource: "plan_default",
			inferredMonthlyPriceUsd: 20,
			estimatedMonthlyCapacityUsd: 260,
			planMultiplier: 13,
			bindingCadence: "weekly",
			actualPeriodDays: 30,
			actualUsageUsd: 95,
			actualTokens: 260_000_000,
			actualRequests: 2_000,
			actualSessions: 18,
			realizedMultiplier: 4.75,
			utilizationRatio: 0.36,
			totalObservations: 9,
			confidence: "high",
			windows: [...poolDefault.windows, ...poolSpark.windows],
			pools: [poolDefault, poolSpark],
			history: [],
			weeklyNormalizedHistory: [
				{
					weekStartMs: week1,
					poolKey: "spark",
					windowId: "five_hour",
					windowLabel: "5-hour",
					cadence: "five_hour",
					sampleCount: 2,
					usageUsd: 20,
					deltaPercent: 100,
					rawCapacityUsd: 18,
					normalizedCapacityIndex: 1.0,
					normalizedCapacityUsd: 18,
					normalizedMonthlyUsd: 250,
					normalizedPlanMultiplier: 12.5,
					dominantModel: "claude-opus-4-6",
				},
				{
					weekStartMs: week2,
					poolKey: "spark",
					windowId: "five_hour",
					windowLabel: "5-hour",
					cadence: "five_hour",
					sampleCount: 3,
					usageUsd: 35,
					deltaPercent: 150,
					rawCapacityUsd: 20,
					normalizedCapacityIndex: 1.1,
					normalizedCapacityUsd: 20,
					normalizedMonthlyUsd: 270,
					normalizedPlanMultiplier: 13.5,
					dominantModel: "claude-sonnet-4-6",
				},
			],
			weeklyModelSeries: [
				{
					weekStartMs: week1,
					poolKey: "spark",
					windowId: "five_hour",
					windowLabel: "5-hour",
					cadence: "five_hour",
					model: "claude-opus-4-6",
					sampleCount: 2,
					usageUsd: 14,
					attributedDeltaPercent: 75,
					impliedCapacityUsd: 16,
					impliedMonthlyUsd: 240,
					impliedPlanMultiplier: 12,
				},
				{
					weekStartMs: week2,
					poolKey: "spark",
					windowId: "five_hour",
					windowLabel: "5-hour",
					cadence: "five_hour",
					model: "claude-opus-4-6",
					sampleCount: 2,
					usageUsd: 18,
					attributedDeltaPercent: 90,
					impliedCapacityUsd: 18,
					impliedMonthlyUsd: 260,
					impliedPlanMultiplier: 13,
				},
				{
					weekStartMs: week1,
					poolKey: "spark",
					windowId: "five_hour",
					windowLabel: "5-hour",
					cadence: "five_hour",
					model: "claude-sonnet-4-6",
					sampleCount: 2,
					usageUsd: 8,
					attributedDeltaPercent: 36,
					impliedCapacityUsd: 22,
					impliedMonthlyUsd: 300,
					impliedPlanMultiplier: 15,
				},
				{
					weekStartMs: week2,
					poolKey: "spark",
					windowId: "five_hour",
					windowLabel: "5-hour",
					cadence: "five_hour",
					model: "claude-sonnet-4-6",
					sampleCount: 3,
					usageUsd: 12,
					attributedDeltaPercent: 50,
					impliedCapacityUsd: 24,
					impliedMonthlyUsd: 320,
					impliedPlanMultiplier: 16,
				},
				{
					weekStartMs: week1,
					poolKey: "spark",
					windowId: "weekly",
					windowLabel: "Weekly",
					cadence: "weekly",
					model: "claude-opus-4-6",
					sampleCount: 2,
					usageUsd: 14,
					attributedDeltaPercent: 25,
					impliedCapacityUsd: 55,
					impliedMonthlyUsd: 235,
					impliedPlanMultiplier: 11.75,
				},
				{
					weekStartMs: week2,
					poolKey: "spark",
					windowId: "weekly",
					windowLabel: "Weekly",
					cadence: "weekly",
					model: "claude-opus-4-6",
					sampleCount: 2,
					usageUsd: 18,
					attributedDeltaPercent: 30,
					impliedCapacityUsd: 60,
					impliedMonthlyUsd: 257,
					impliedPlanMultiplier: 12.85,
				},
			],
		};

		const claudeReport: QuotaProviderValueReport = {
			...codexReport,
			providerId: "claude",
			accountKey: "acct-claude",
			displayName: "Claude",
			harnessId: "claude",
			pools: [poolDefault],
			windows: poolDefault.windows,
		};

		const cycleRow: QuotaValueCycleRow = {
			providerId: "codex",
			displayName: "Codex",
			harnessId: "codex",
			accountKey: "acct-codex",
			poolKey: "spark",
			poolLabel: "Spark",
			isSubWindow: false,
			windowId: "five_hour",
			windowLabel: "5-hour",
			windowMinutes: 300,
			windowType: "five_hour",
			cycleStartMs: week1,
			cycleEndMs: week1 + 5 * 3_600_000,
			resetsAt: week1 + 5 * 3_600_000,
			startPercent: 100,
			endPercent: 40,
			deltaPercent: 60,
			usageUsd: 11.4,
			tokens: 24_000_000,
			requests: 140,
			sessions: 2,
			dominantModel: "claude-opus-4-6",
			impliedCapacityUsd: 19,
			impliedCapacityTokens: 40_000_000,
			impliedCapacityRequests: 233,
			impliedCapacitySessions: 3,
			isClean: true,
			pricedRecordRatio: 1,
			models: [
				{
					model: "claude-opus-4-6",
					usageUsd: 11.4,
					tokens: 24_000_000,
					requests: 140,
				},
			],
		};

		return {
			reports: [claudeReport, codexReport],
			cyclesByAccount: { "acct-codex": [cycleRow] },
		};
	}

	test("preserves period, provider, pool, trend controls, expanded breakdown, ledger filters, and expanded row across unmount/remount", async () => {
		const { reports, cyclesByAccount } = buildPersistenceReports();
		const requestedPeriods: number[] = [];

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = new URL(
				typeof input === "string" ? input : input.toString(),
				"http://localhost",
			);
			if (url.pathname === "/api/quotas/value") {
				const periodDays = Number(url.searchParams.get("periodDays") ?? 30);
				requestedPeriods.push(periodDays);
				return new Response(
					JSON.stringify({
						generatedAt: Date.now(),
						periodDays,
						historyDays: 90,
						providers: reports,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.pathname === "/api/quotas/value/cycles") {
				const accountKey = url.searchParams.get("accountKey") ?? "";
				const windowType = url.searchParams.get("windowType");
				const allRows = cyclesByAccount[accountKey] ?? [];
				const filtered = windowType
					? allRows.filter((row) => row.windowType === windowType)
					: allRows;
				return new Response(
					JSON.stringify({
						generatedAt: Date.now(),
						total: filtered.length,
						limit: 20,
						offset: 0,
						cycles: filtered,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.pathname === "/api/quotas/value/cycles/sessions") {
				return new Response(
					JSON.stringify({
						generatedAt: Date.now(),
						sessions: [
							{
								key: "codex:sess-ledger-1",
								harness: "codex",
								sessionId: "sess-ledger-1",
								title: "Investigate cycle ledger persistence",
								tokens: 24_000_000,
								usageUsd: 11.4,
								requests: 140,
								models: [
									{
										model: "claude-opus-4-6",
										usageUsd: 11.4,
										tokens: 24_000_000,
										requests: 140,
									},
								],
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({}), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as unknown as typeof fetch;

		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});

		const renderSection = () => {
			root.render(
				React.createElement(
					MemoryRouter,
					null,
					React.createElement(
						QueryClientProvider,
						{ client: queryClient },
						React.createElement(
							I18nextProvider,
							{ i18n },
							React.createElement(
								TooltipProvider,
								null,
								React.createElement(QuotaValueSection),
							),
						),
					),
				),
			);
		};

		renderSection();
		await sleep(60);

		// 1. Switch period to 90d
		const btn90d = Array.from(
			container.querySelectorAll("[role='radio']"),
		).find((el) => el.textContent?.includes("90d"));
		click(btn90d);
		await sleep(60);
		expect(requestedPeriods).toContain(90);

		// 2. Select Codex provider card
		const codexCardBtn = Array.from(container.querySelectorAll("button")).find(
			(btn) => btn.textContent?.includes("Codex"),
		);
		click(codexCardBtn);
		await sleep(40);

		// 3. Switch pool tab to Spark
		const sparkTab = Array.from(
			container.querySelectorAll("[role='tab']"),
		).find((el) => el.textContent?.includes("Spark"));
		click(sparkTab);
		await sleep(40);

		// 4. Switch trend chart to "By Model ($)", switch cadence to "Weekly", toggle a model pill
		const byModelBtn = Array.from(
			container.querySelectorAll("[role='radio']"),
		).find((el) => el.textContent?.includes("By Model"));
		click(byModelBtn);
		await sleep(40);

		const weeklyBtn = Array.from(
			container.querySelectorAll("[role='radio']"),
		).find((el) => el.textContent?.trim() === "Weekly");
		click(weeklyBtn);
		await sleep(40);

		// Switch back to 5h so both model pills appear, then deselect Sonnet
		const fiveHourBtn = Array.from(
			container.querySelectorAll("[role='radio']"),
		).find((el) => el.textContent?.trim() === "5h");
		click(fiveHourBtn);
		await sleep(30);

		const sonnetPill = Array.from(container.querySelectorAll("button")).find(
			(btn) =>
				btn.getAttribute("aria-pressed") === "true" &&
				btn.textContent?.includes("claude-sonnet-4-6"),
		);
		click(sonnetPill);
		await sleep(30);
		expect(sonnetPill?.getAttribute("aria-pressed")).toBe("false");

		// 5. Expand Model Breakdown
		const modelBreakdownBtn = Array.from(
			container.querySelectorAll("button[aria-expanded]"),
		).find((btn) => btn.textContent?.includes("Model Breakdown"));
		click(modelBreakdownBtn);
		await sleep(30);
		expect(modelBreakdownBtn?.getAttribute("aria-expanded")).toBe("true");

		// 6. Expand Usage & Quota Ledger, apply cadence filter (5h), and expand cycle row
		const ledgerBtn = Array.from(
			container.querySelectorAll("button[aria-expanded]"),
		).find((btn) => btn.textContent?.includes("Usage & Quota Ledger"));
		click(ledgerBtn);
		await sleep(60);

		const ledgerCadenceButtons = Array.from(
			container.querySelectorAll("[role='radio']"),
		).filter((el) => el.textContent?.trim() === "5h");
		const ledger5hBtn = ledgerCadenceButtons[ledgerCadenceButtons.length - 1];
		click(ledger5hBtn);
		await sleep(50);

		const cycleRowToggle = Array.from(
			container.querySelectorAll("tbody button[aria-expanded]"),
		)[0];
		click(cycleRowToggle);
		await sleep(60);
		expect(container.textContent).toContain(
			"Investigate cycle ledger persistence",
		);

		// 7. Unmount completely (simulating clicking session link to /sessions/codex/sess-ledger-1) and remount
		root.unmount();
		await sleep(30);
		root = ReactDOM.createRoot(container);
		renderSection();
		await sleep(70);

		// Verify all state survived unmount/remount
		const remounted90d = Array.from(
			container.querySelectorAll("[role='radio']"),
		).find((el) => el.textContent?.includes("90d"));
		expect(remounted90d?.getAttribute("data-state")).toBe("on");

		const remountedSpark = Array.from(
			container.querySelectorAll("[role='tab']"),
		).find((el) => el.textContent?.includes("Spark"));
		expect(remountedSpark?.getAttribute("data-state")).toBe("active");

		const remountedByModel = Array.from(
			container.querySelectorAll("[role='radio']"),
		).find((el) => el.textContent?.includes("By Model"));
		expect(remountedByModel?.getAttribute("data-state")).toBe("on");

		const remountedSonnetPill = Array.from(
			container.querySelectorAll("button"),
		).find(
			(btn) =>
				btn.hasAttribute("aria-pressed") &&
				btn.textContent?.includes("claude-sonnet-4-6"),
		);
		expect(remountedSonnetPill?.getAttribute("aria-pressed")).toBe("false");

		const remountedBreakdown = Array.from(
			container.querySelectorAll("button[aria-expanded]"),
		).find((btn) => btn.textContent?.includes("Model Breakdown"));
		expect(remountedBreakdown?.getAttribute("aria-expanded")).toBe("true");

		const remountedLedger = Array.from(
			container.querySelectorAll("button[aria-expanded]"),
		).find((btn) => btn.textContent?.includes("Usage & Quota Ledger"));
		expect(remountedLedger?.getAttribute("aria-expanded")).toBe("true");
		expect(container.textContent).toContain(
			"Investigate cycle ledger persistence",
		);

		const state = useAppStore.getState();
		expect(state.quotasPage.valuePeriodDays).toBe(90);
		expect(state.quotasPage.selectedValueKey).toBe("codex:acct-codex");
		expect(state.quotasPage.selectedPoolByAccount["codex:acct-codex"]).toBe(
			"spark",
		);
		expect(state.quotasPage.cycleLedgerByAccount["codex:acct-codex"]).toEqual({
			isOpen: true,
			poolFilter: "all",
			cadenceFilter: "five_hour",
			modelFilter: "all",
			offset: 0,
			expandedKey: "acct-codex:five_hour:1783296000000:1783314000000",
		});

		// Verify resetAll() clears quotasPage state including query
		state.setQuotasQuery("codex");
		expect(useAppStore.getState().quotasPage.query).toBe("codex");
		useAppStore.getState().resetAll();
		expect(useAppStore.getState().quotasPage.query).toBe("");
		expect(useAppStore.getState().quotasPage.valuePeriodDays).toBe(30);
		expect(useAppStore.getState().quotasPage.selectedValueKey).toBeNull();
		expect(useAppStore.getState().quotasPage.selectedPoolByAccount).toEqual({});
		expect(useAppStore.getState().quotasPage.trendByPool).toEqual({});
		expect(useAppStore.getState().quotasPage.modelBreakdownOpenByPool).toEqual(
			{},
		);
		expect(useAppStore.getState().quotasPage.cycleLedgerByAccount).toEqual({});
	});
});
