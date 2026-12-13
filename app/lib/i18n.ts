import { isSupportedLocale, normalizeAppLocale } from "@shared/locale";
import type { AppLocale } from "@shared/types";
import i18n from "i18next";
import { initReactI18next, useTranslation } from "react-i18next";
import { setFormatLocale } from "./format";
import { LOCALE_RESOURCES } from "./locale-resources";
import type { TranslationKey } from "./locales/en";

export type { TranslationKey };
export { isSupportedLocale, LOCALE_RESOURCES, normalizeAppLocale };

export const SUPPORTED_LOCALES: ReadonlyArray<{
	code: AppLocale;
	label: string;
}> = [
	{ code: "en", label: "English" },
	{ code: "zh-CN", label: "简体中文" },
	{ code: "zh-TW", label: "繁體中文" },
	{ code: "ja", label: "日本語" },
	{ code: "ko", label: "한국어" },
	{ code: "es", label: "Español" },
	{ code: "fr", label: "Français" },
	{ code: "de", label: "Deutsch" },
];

const detect = (): AppLocale => {
	try {
		const stored = localStorage.getItem("coding-tokens-locale");
		if (stored && isSupportedLocale(stored)) return stored;
	} catch {}
	if (typeof navigator !== "undefined") {
		return normalizeAppLocale(navigator.language);
	}
	return "en";
};

const resources = Object.fromEntries(
	Object.entries(LOCALE_RESOURCES).map(([code, translation]) => [
		code,
		{ translation },
	]),
);

const initialLocale = detect();

void i18n.use(initReactI18next).init({
	resources,
	lng: initialLocale,
	fallbackLng: "en",
	keySeparator: false,
	nsSeparator: false,
	interpolation: { escapeValue: false },
	returnNull: false,
});

function syncFormatLocale(locale: AppLocale): void {
	const fixedT = i18n.getFixedT(locale);
	setFormatLocale(locale, {
		all: fixedT("range.all"),
		fromDate: (date) => fixedT("range.fromDate", { date }),
		untilDate: (date) => fixedT("range.untilDate", { date }),
		justNow: fixedT("common.justNow"),
	});
}

export function setAppLocale(locale: AppLocale): void {
	const resolved = normalizeAppLocale(locale);
	void i18n.changeLanguage(resolved);
	try {
		localStorage.setItem("coding-tokens-locale", resolved);
	} catch {}
	syncFormatLocale(resolved);
	if (typeof document !== "undefined") {
		document.documentElement.lang = resolved;
	}
}

syncFormatLocale(normalizeAppLocale(i18n.language));

export default i18n;

export function useT(): (
	key: TranslationKey,
	options?: Record<string, unknown>,
) => string {
	const { t } = useTranslation();
	return t as unknown as (
		key: TranslationKey,
		options?: Record<string, unknown>,
	) => string;
}
