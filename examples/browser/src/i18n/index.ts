import { signal } from "@preact/signals";
import i18next from "i18next";
import {
  DEFAULT_LOCALE,
  FALLBACK_LOCALE,
  SUPPORTED_LOCALES,
  type LocaleCode,
} from "./locales";

const STORAGE_KEY = "iris.locale";

function matchSupportedLocale(raw: string | null | undefined): LocaleCode | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return undefined;
  const exact = SUPPORTED_LOCALES.find(l => l.code.toLowerCase() === normalized);
  if (exact) return exact.code;
  const byPrefix = SUPPORTED_LOCALES.find(l =>
    l.matchPrefixes.some(prefix => normalized === prefix || normalized.startsWith(`${prefix}-`)),
  );
  return byPrefix?.code;
}

function detectInitialLocale(): LocaleCode {
  try {
    const query = new URLSearchParams(window.location.search).get("lang");
    const fromQuery = matchSupportedLocale(query);
    if (fromQuery) return fromQuery;
  } catch {
    // ignore invalid URL
  }
  try {
    const stored = matchSupportedLocale(window.localStorage.getItem(STORAGE_KEY));
    if (stored) return stored;
  } catch {
    // ignore storage access errors
  }
  if (typeof navigator !== "undefined") {
    for (const candidate of navigator.languages ?? [navigator.language]) {
      const matched = matchSupportedLocale(candidate);
      if (matched) return matched;
    }
  }
  return DEFAULT_LOCALE;
}

const resources = Object.fromEntries(
  SUPPORTED_LOCALES.map(locale => [locale.code, { translation: locale.translation }]),
);

const initialLocale = detectInitialLocale();

void i18next.init({
  lng: initialLocale,
  fallbackLng: FALLBACK_LOCALE,
  resources,
  interpolation: { escapeValue: false },
  initAsync: false,
});

export const localeSignal = signal<LocaleCode>(initialLocale);

function syncDocumentMetadata(code: LocaleCode) {
  if (typeof document === "undefined") return;
  document.documentElement.lang = code;
  document.title = i18next.t("app.title");
}

syncDocumentMetadata(initialLocale);

export function setLocale(code: LocaleCode) {
  if (localeSignal.value === code) return;
  void i18next.changeLanguage(code);
  localeSignal.value = code;
  try {
    window.localStorage.setItem(STORAGE_KEY, code);
  } catch {
    // ignore storage errors
  }
  syncDocumentMetadata(code);
}

export type TranslateFn = (key: string, params?: Record<string, string | number>) => string;

export const t: TranslateFn = (key, params) => {
  // Touch localeSignal so Preact signals subscribers re-run automatically on language switches.
  void localeSignal.value;
  return (params ? i18next.t(key, params) : i18next.t(key)) as string;
};

export function useI18n() {
  const locale = localeSignal.value;
  return {
    locale,
    locales: SUPPORTED_LOCALES,
    setLocale,
    t,
  };
}
