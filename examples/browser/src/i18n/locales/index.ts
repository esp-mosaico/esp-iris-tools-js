import { en, type TranslationSchema } from "./en";
import { zhCN } from "./zh-CN";

export interface LocaleDefinition {
  /** BCP-47 locale identifier stored in i18next and localStorage. */
  readonly code: string;
  /** Human-readable name shown in the language switcher in its native script. */
  readonly nativeLabel: string;
  /** Matching language prefixes used when resolving navigator.language. */
  readonly matchPrefixes: readonly string[];
  /** Translation dictionary for the `translation` namespace. */
  readonly translation: TranslationSchema;
}

/**
 * Central locale registry.
 * To add a new language:
 * 1. Add a new file under `src/i18n/locales/<locale>.ts` with `satisfies TranslationSchema`.
 * 2. Append an entry to `SUPPORTED_LOCALES` below.
 */
export const SUPPORTED_LOCALES = [
  {
    code: "zh-CN",
    nativeLabel: "简体中文",
    matchPrefixes: ["zh"],
    translation: zhCN,
  },
  {
    code: "en",
    nativeLabel: "English",
    matchPrefixes: ["en"],
    translation: en,
  },
] as const satisfies readonly LocaleDefinition[];

export type LocaleCode = (typeof SUPPORTED_LOCALES)[number]["code"];

export const DEFAULT_LOCALE: LocaleCode = "zh-CN";
export const FALLBACK_LOCALE: LocaleCode = "en";
