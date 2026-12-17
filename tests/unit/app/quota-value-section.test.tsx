import { describe, expect, test } from "bun:test";
import type {
	QuotaModelCapacityEstimate,
	QuotaPoolValueSummary,
	QuotaProviderValueReport,
	QuotaWindowCapacityEstimate,
} from "@shared/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import {
	buildPoolModelCapacityRows,
	formatQuotaUsd,
} from "~/components/quota-format";
import {
	CycleLedgerSection,
	ModelBreakdownSection,
	ProviderValueDetail,
} from "~/components/quota-value-section";
import { TooltipProvider } from "~/components/ui/tooltip";
import i18n from "~/lib/i18n";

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
