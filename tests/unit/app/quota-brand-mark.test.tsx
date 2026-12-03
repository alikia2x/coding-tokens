import { describe, expect, test } from "bun:test";
import { QUOTA_PROVIDER_IDS, type QuotaProviderId } from "@shared/types";
import { renderToStaticMarkup } from "react-dom/server";
import {
	PROVIDER_BRAND_ICONS,
	QuotaBrandMark,
} from "~/components/quota-brand-mark";

const FULL_COLOR_PROVIDERS = new Set<QuotaProviderId>([
	"gemini",
	"kimi",
	"minimax",
	"mimo",
	"alibaba",
	"volcengine",
]);

const DARK_MODE_INVISIBLE_PAINT =
	/(?:fill|stroke)="(?:#000(?:000)?|black|#111(?:111)?|#1a1a18|#211e1e)"/i;
const RAW_TEMPLATE_WHITE_PAINT = /(?:fill|stroke)="(?:white|#ffffff)"/i;

describe("QuotaBrandMark", () => {
	test("registers a dedicated SVG icon for every quota provider", () => {
		expect(QUOTA_PROVIDER_IDS.length).toBe(29);

		const registeredKeys = Object.keys(PROVIDER_BRAND_ICONS);
		expect(registeredKeys.length).toBe(QUOTA_PROVIDER_IDS.length);

		for (const providerId of QUOTA_PROVIDER_IDS) {
			expect(typeof PROVIDER_BRAND_ICONS[providerId]).toBe("function");
		}

		// Every provider should have its own distinct brand icon component.
		const uniqueComponents = new Set(Object.values(PROVIDER_BRAND_ICONS));
		expect(uniqueComponents.size).toBe(QUOTA_PROVIDER_IDS.length);
	});

	test("renders bare inline SVG brand marks with dark-mode-safe paints for all 29 providers", () => {
		for (const providerId of QUOTA_PROVIDER_IDS) {
			const html = renderToStaticMarkup(
				<QuotaBrandMark providerId={providerId} />,
			);

			expect(html.startsWith("<svg")).toBe(true);
			expect(html.endsWith("</svg>")).toBe(true);
			expect(html).not.toContain("<span");
			expect(html).not.toContain("rounded-full");
			expect(html).toContain('aria-hidden="true"');
			expect(html).toMatch(/viewBox="[^"]+"/);
			expect(html).toContain("size-4");
			expect(html).toContain("shrink-0");
			expect(html).toMatch(/<(?:path|rect|circle)\b/);

			// No invisible black-on-dark fills/strokes or raw template white fills.
			expect(html).not.toMatch(DARK_MODE_INVISIBLE_PAINT);
			expect(html).not.toMatch(RAW_TEMPLATE_WHITE_PAINT);

			if (FULL_COLOR_PROVIDERS.has(providerId)) {
				expect(html).not.toContain("text-foreground");
			} else {
				expect(html).toContain("text-foreground");
				expect(html).toContain("currentColor");
			}
		}
	});

	test("forwards custom className without wrapping the SVG", () => {
		const html = renderToStaticMarkup(
			<QuotaBrandMark providerId="cursor" className="mt-0.5 size-5" />,
		);

		expect(html.startsWith("<svg")).toBe(true);
		expect(html).toContain("mt-0.5");
		expect(html).toContain("size-5");
	});

	test("scopes SVG defs and clipPath IDs uniquely across multiple instances", () => {
		for (const providerId of ["openrouter", "gemini", "minimax"] as const) {
			const html = renderToStaticMarkup(
				<>
					<QuotaBrandMark providerId={providerId} />
					<QuotaBrandMark providerId={providerId} />
				</>,
			);

			const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(
				(match) => match[1],
			);
			expect(ids.length).toBeGreaterThanOrEqual(2);
			expect(new Set(ids).size).toBe(ids.length);
		}
	});
});
