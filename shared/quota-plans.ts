import type { QuotaProviderId, QuotaValuePriceSource } from "./types";

interface PlanPriceRule {
	match: RegExp;
	monthlyPriceUsd: number;
}

const PLAN_PRICE_RULES: Partial<Record<QuotaProviderId, PlanPriceRule[]>> = {
	claude: [
		{ match: /\bmax[\s_-]*20x\b/i, monthlyPriceUsd: 200 },
		{ match: /\bmax[\s_-]*5x\b/i, monthlyPriceUsd: 100 },
		{ match: /\bmax\b/i, monthlyPriceUsd: 100 },
		{ match: /\bteam\b/i, monthlyPriceUsd: 30 },
		{ match: /\bpro\b/i, monthlyPriceUsd: 20 },
		{ match: /(?:^|[\s_-])free(?:$|[\s_-])/i, monthlyPriceUsd: 0 },
	],
	codex: [
		{ match: /\bpro\b/i, monthlyPriceUsd: 200 },
		{ match: /\bteam\b|\bbusiness\b/i, monthlyPriceUsd: 30 },
		{ match: /\bplus\b/i, monthlyPriceUsd: 20 },
		{ match: /(?:^|[\s_-])free(?:$|[\s_-])/i, monthlyPriceUsd: 0 },
	],
	gemini: [
		{ match: /\bultra\b/i, monthlyPriceUsd: 250 },
		{ match: /\bpro\b/i, monthlyPriceUsd: 20 },
		{ match: /(?:^|[\s_-])free(?:$|[\s_-])/i, monthlyPriceUsd: 0 },
	],
	antigravity: [
		{ match: /\bultra\b/i, monthlyPriceUsd: 250 },
		{ match: /\bpro\b/i, monthlyPriceUsd: 20 },
		{ match: /(?:^|[\s_-])free(?:$|[\s_-])/i, monthlyPriceUsd: 0 },
	],
	cursor: [
		{ match: /\bultra\b/i, monthlyPriceUsd: 200 },
		{ match: /\bpro[\s_-]*(\+|plus)\b/i, monthlyPriceUsd: 60 },
		{ match: /\bbusiness\b|\bteam\b/i, monthlyPriceUsd: 40 },
		{ match: /\bpro\b/i, monthlyPriceUsd: 20 },
		{ match: /(?:^|[\s_-])(hobby|free)(?:$|[\s_-])/i, monthlyPriceUsd: 0 },
	],
	copilot: [
		{ match: /\bpro[\s_-]*(\+|plus)\b/i, monthlyPriceUsd: 39 },
		{ match: /\benterprise\b/i, monthlyPriceUsd: 39 },
		{ match: /\bbusiness\b/i, monthlyPriceUsd: 19 },
		{ match: /\bindividual\b|\bpro\b/i, monthlyPriceUsd: 10 },
		{ match: /(?:^|[\s_-])free(?:$|[\s_-])/i, monthlyPriceUsd: 0 },
	],
	windsurf: [
		{ match: /\bteam/i, monthlyPriceUsd: 30 },
		{ match: /\bpro\b/i, monthlyPriceUsd: 15 },
		{ match: /(?:^|[\s_-])free(?:$|[\s_-])/i, monthlyPriceUsd: 0 },
	],
	kiro: [
		{ match: /\bpower\b/i, monthlyPriceUsd: 200 },
		{ match: /\bpro[\s_-]*(\+|plus)\b/i, monthlyPriceUsd: 40 },
		{ match: /\bpro\b/i, monthlyPriceUsd: 20 },
		{ match: /(?:^|[\s_-])free(?:$|[\s_-])/i, monthlyPriceUsd: 0 },
	],
	zed: [
		{ match: /(?:^|[\s_-])pro(?:$|[\s_-])/i, monthlyPriceUsd: 20 },
		{ match: /(?:^|[\s_-])free(?:$|[\s_-])/i, monthlyPriceUsd: 0 },
	],
	kimi: [
		{ match: /\bvivace\b/i, monthlyPriceUsd: 199 },
		{ match: /\ballegro\b/i, monthlyPriceUsd: 99 },
		{ match: /\ballegretto\b/i, monthlyPriceUsd: 39 },
		{ match: /\bmoderato\b/i, monthlyPriceUsd: 19 },
		{ match: /(?:^|[\s_-])free(?:$|[\s_-])/i, monthlyPriceUsd: 0 },
	],
	"opencode-go": [{ match: /\bgo\b|\bpro\b/i, monthlyPriceUsd: 10 }],
	commandcode: [
		{ match: /\b(ultra|max[\s_-]*20x)\b/i, monthlyPriceUsd: 200 },
		{ match: /\bmax\b/i, monthlyPriceUsd: 100 },
		{ match: /\bpro\b/i, monthlyPriceUsd: 20 },
		{ match: /\bgoat\b/i, monthlyPriceUsd: 10 },
		{ match: /\bgo\b/i, monthlyPriceUsd: 1 },
		{ match: /(?:^|[\s_-])free(?:$|[\s_-])/i, monthlyPriceUsd: 0 },
	],
};

export function inferPlanMonthlyPriceUsd(
	providerId: QuotaProviderId,
	planName: string | null | undefined,
): number | null {
	if (!planName?.trim()) {
		return null;
	}
	const rules = PLAN_PRICE_RULES[providerId];
	if (!rules) {
		return null;
	}
	const normalized = planName.trim();
	for (const rule of rules) {
		if (rule.match.test(normalized)) {
			return rule.monthlyPriceUsd;
		}
	}
	return null;
}

export function resolveSubscriptionMonthlyPrice(
	providerId: QuotaProviderId,
	planName: string | null | undefined,
	userOverrideUsd: number | null | undefined,
): {
	monthlyPriceUsd: number | null;
	priceSource: QuotaValuePriceSource;
	inferredMonthlyPriceUsd: number | null;
} {
	const inferred = inferPlanMonthlyPriceUsd(providerId, planName);
	if (
		typeof userOverrideUsd === "number" &&
		Number.isFinite(userOverrideUsd) &&
		userOverrideUsd >= 0
	) {
		return {
			monthlyPriceUsd: Math.round(userOverrideUsd * 100) / 100,
			priceSource: "user",
			inferredMonthlyPriceUsd: inferred,
		};
	}
	if (inferred !== null) {
		return {
			monthlyPriceUsd: inferred,
			priceSource: "plan_default",
			inferredMonthlyPriceUsd: inferred,
		};
	}
	return {
		monthlyPriceUsd: null,
		priceSource: "none",
		inferredMonthlyPriceUsd: null,
	};
}
