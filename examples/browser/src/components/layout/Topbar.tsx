import { Globe, Menu, Monitor, Moon, Sun, Unplug } from "lucide-preact";
import { useI18n } from "../../i18n";
import type { LocaleCode } from "../../i18n/locales";
import { cycleTheme, themeSignal } from "../../state/theme";
import {
  activeTab,
  deviceSnapshot,
  disconnectDevice,
  mobileNavOpen,
  type NavTab,
} from "../../state/workbench";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";

const TAB_TITLE_KEYS: Record<NavTab, string> = {
  overview: "nav.overview",
  screen: "nav.screen",
  console: "nav.console",
  files: "nav.files",
  firmware: "nav.firmware",
  advanced: "nav.advanced",
};

export function Topbar() {
  const { locale, locales, setLocale, t } = useI18n();
  const { info, online, control, data } = deviceSnapshot.value;
  const theme = themeSignal.value;
  const currentTab = activeTab.value;

  const summaryTone = online ? "success" : info ? "warn" : "neutral";
  const summaryLabel = online
    ? control && data
      ? t("connection.connectedBoth")
      : data
        ? t("connection.connectedDataOnly")
        : t("connection.connectedControlOnly")
    : info
      ? t("connection.offline")
      : t("connection.disconnected");

  const ThemeIcon = theme === "light" ? Sun : theme === "dark" ? Moon : Monitor;
  const themeTitle = `${t("theme.label")}: ${t(`theme.${theme}`)}`;

  return (
    <header class="h-14 px-4 sm:px-6 workbench-card border-x-0 border-t-0 flex items-center justify-between gap-3 shrink-0 sticky top-0 z-20">
      <div class="flex items-center gap-3 min-w-0">
        <button
          type="button"
          aria-label={t("common.menu")}
          onClick={() => (mobileNavOpen.value = true)}
          class="lg:hidden p-2 -ml-1 rounded-lg text-[var(--text-muted)] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          <Menu class="w-5 h-5" />
        </button>
        <h2 class="text-sm sm:text-base font-semibold truncate text-slate-900 dark:text-slate-100">
          {t(TAB_TITLE_KEYS[currentTab])}
        </h2>
      </div>

      <div class="flex items-center gap-2 shrink-0">
        <Badge id="link-summary" tone={summaryTone} dot pulse={online}>
          {summaryLabel}
        </Badge>

        {info && (
          <Button
            id="topbar-disconnect"
            variant="ghost"
            size="sm"
            class="hidden sm:inline-flex"
            onClick={() => void disconnectDevice()}
          >
            <Unplug class="w-3.5 h-3.5" />
            {t("common.disconnect")}
          </Button>
        )}

        {/* Theme switcher */}
        <button
          id="theme-toggle"
          type="button"
          title={themeTitle}
          aria-label={themeTitle}
          onClick={cycleTheme}
          class="h-8 w-8 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)] hover:text-slate-900 dark:hover:text-white hover:border-teal-600/50 grid place-items-center transition-colors cursor-pointer"
        >
          <ThemeIcon class="w-4 h-4" />
        </button>

        {/* Extensible locale selector */}
        <label class="relative inline-flex items-center h-8 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-2 gap-1.5 text-xs text-[var(--text-muted)] hover:border-teal-600/50 transition-colors">
          <Globe class="w-3.5 h-3.5 shrink-0" />
          <select
            id="locale-select"
            aria-label={t("common.language")}
            value={locale}
            onChange={event => setLocale((event.target as HTMLSelectElement).value as LocaleCode)}
            class="bg-transparent text-xs font-medium text-slate-800 dark:text-slate-200 pr-1 outline-none cursor-pointer"
          >
            {locales.map(item => (
              <option
                key={item.code}
                value={item.code}
                class="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100"
              >
                {item.nativeLabel}
              </option>
            ))}
          </select>
        </label>
      </div>
    </header>
  );
}
