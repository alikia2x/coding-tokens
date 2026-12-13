import { normalizeAppLocale } from "@shared/locale";
import type { AppLocale } from "@shared/types";
import { de } from "./locales/de";
import { en, type TranslationKey } from "./locales/en";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { ja } from "./locales/ja";
import { ko } from "./locales/ko";
import { zhCN } from "./locales/zh-CN";
import { zhTW } from "./locales/zh-TW";

export type { TranslationKey };

export const LOCALE_RESOURCES: Record<
	AppLocale,
	Record<TranslationKey, string>
> = {
	en,
	"zh-CN": zhCN,
	"zh-TW": zhTW,
	ja,
	ko,
	es,
	fr,
	de,
};

export function createLocaleTranslator(
	locale?: string | null,
): (key: TranslationKey, args?: Record<string, unknown>) => string {
	const dict = LOCALE_RESOURCES[normalizeAppLocale(locale)];
	return (key, args) =>
		dict[key].replace(/{{(\w+)}}/g, (_, name: string) =>
			String(args?.[name] ?? ""),
		);
}
