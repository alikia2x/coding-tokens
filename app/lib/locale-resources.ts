import type { AppLocale } from "@shared/types";
import { de } from "./locales/de";
import { en, type TranslationKey } from "./locales/en";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { ja } from "./locales/ja";
import { ko } from "./locales/ko";
import { zhCN } from "./locales/zh-CN";
import { zhTW } from "./locales/zh-TW";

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
