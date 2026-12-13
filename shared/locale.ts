import type { AppLocale } from "./types";

export const SUPPORTED_LOCALE_CODES: readonly AppLocale[] = [
	"en",
	"zh-CN",
	"zh-TW",
	"ja",
	"ko",
	"es",
	"fr",
	"de",
] as const;

const SUPPORTED_LOCALE_SET = new Set<string>(SUPPORTED_LOCALE_CODES);

export function isSupportedLocale(value: string): value is AppLocale {
	return SUPPORTED_LOCALE_SET.has(value);
}

export function normalizeAppLocale(raw?: string | null): AppLocale {
	if (!raw) return "en";
	if (isSupportedLocale(raw)) return raw;
	const lower = raw.toLowerCase();
	if (
		lower.startsWith("zh-tw") ||
		lower.startsWith("zh-hk") ||
		lower.startsWith("zh-mo") ||
		lower.includes("hant")
	) {
		return "zh-TW";
	}
	if (lower.startsWith("zh")) return "zh-CN";
	if (lower.startsWith("ja")) return "ja";
	if (lower.startsWith("ko")) return "ko";
	if (lower.startsWith("es")) return "es";
	if (lower.startsWith("fr")) return "fr";
	if (lower.startsWith("de")) return "de";
	return "en";
}
