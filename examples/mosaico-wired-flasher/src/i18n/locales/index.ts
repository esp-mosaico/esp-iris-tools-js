import { en, type TranslationSchema } from "./en";
import { zhCN } from "./zh-CN";

export interface LocaleDefinition {
  readonly code: LocaleCode;
  readonly label: string;
  readonly shortLabel: string;
  readonly matchPrefixes: readonly string[];
  readonly translation: TranslationSchema;
}

export const SUPPORTED_LOCALES = [
  {
    code: "zh-CN",
    label: "简体中文",
    shortLabel: "中文",
    matchPrefixes: ["zh"],
    translation: zhCN,
  },
  {
    code: "en",
    label: "English",
    shortLabel: "EN",
    matchPrefixes: ["en"],
    translation: en,
  },
] as const;

export type LocaleCode = (typeof SUPPORTED_LOCALES)[number]["code"];

export const DEFAULT_LOCALE: LocaleCode = "zh-CN";
export const FALLBACK_LOCALE: LocaleCode = "en";
