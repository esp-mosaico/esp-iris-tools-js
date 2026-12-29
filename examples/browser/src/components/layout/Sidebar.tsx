import {
  Activity,
  Check,
  Copy,
  DownloadCloud,
  FolderOpen,
  Globe,
  Monitor,
  Moon,
  PlugZap,
  RefreshCw,
  Sun,
  Terminal,
  Unplug,
  Usb,
  Wrench,
  X,
} from "lucide-preact";
import { useState } from "preact/hooks";
import { Capability } from "esp-iris-tools";
import { useI18n } from "../../i18n";
import type { LocaleCode } from "../../i18n/locales";
import { firmwareModeLabel } from "../../lib/format";
import { cycleTheme, themeSignal } from "../../state/theme";
import {
  activeTab,
  connectSelectedPort,
  deviceSnapshot,
  disconnectDevice,
  isBusy,
  mobileNavOpen,
  reconnectDevice,
  refreshDeviceStatus,
  selectTab,
  supports,
  type NavTab,
  usesWebUsb,
} from "../../state/workbench";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";

interface NavItemConfig {
  id: NavTab;
  labelKey: string;
  icon: typeof Activity;
}

const NAV_ITEMS: NavItemConfig[] = [
  { id: "overview", labelKey: "nav.overview", icon: Activity },
  { id: "screen", labelKey: "nav.screen", icon: Monitor },
  { id: "console", labelKey: "nav.console", icon: Terminal },
  { id: "files", labelKey: "nav.files", icon: FolderOpen },
  { id: "firmware", labelKey: "nav.firmware", icon: DownloadCloud },
  { id: "advanced", labelKey: "nav.advanced", icon: Wrench },
];

export function Sidebar() {
  const { locale, locales, setLocale, t } = useI18n();
  const { info, online, control, data, device } = deviceSnapshot.value;
  const busy = isBusy.value;
  const currentTab = activeTab.value;
  const isOpen = mobileNavOpen.value;
  const theme = themeSignal.value;
  const [copiedId, setCopiedId] = useState(false);

  const showAddOtherLink = !usesWebUsb.value && online && !(control && data) && (data || !!info?.dataAvailable);
  const binaryMode = device.wireMode === "binary" || device.wireMode === "entering-data" || device.wireMode === "exiting-data";
  const canRefresh = !busy && online && supports(Capability.STATUS);
  const ThemeIcon = theme === "light" ? Sun : theme === "dark" ? Moon : Monitor;

  const metaLine = info
    ? [
        info.appVersion ? t("connection.versionPrefix", { version: info.appVersion }) : "",
        firmwareModeLabel(info, t),
        info.chipTarget,
        info.boardId,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  const copyDeviceId = () => {
    if (!info) return;
    void navigator.clipboard?.writeText(info.deviceId).then(() => {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1500);
    });
  };

  const sidebarContent = (
    <aside class="w-64 h-full bg-[var(--surface)] border-r border-[var(--border)] flex flex-col shrink-0">
      {/* Brand header — pure typography, no invented box mark */}
      <div class="h-14 px-5 border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
        <div class="flex items-baseline gap-2 min-w-0">
          <span class="text-[15px] font-semibold tracking-tight text-[var(--text)] truncate">
            {t("app.brand")}
          </span>
          <span class="text-[11px] font-mono text-[var(--text-muted)] shrink-0">0.3</span>
        </div>
        <button
          type="button"
          aria-label={t("common.close")}
          onClick={() => (mobileNavOpen.value = false)}
          class="lg:hidden p-1.5 -mr-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-muted)] cursor-pointer"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      {/* Connected device panel, or persistent secondary connect button when disconnected */}
      {info ? (
        <div id="device-card" class="px-4 py-3.5 border-b border-[var(--border)] flex flex-col gap-2.5">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div
                id="device-name"
                class="text-sm font-semibold truncate text-[var(--text)]"
              >
                {info.projectName || t("connection.deviceFallbackName")}
              </div>
              <div
                id="device-meta"
                class="text-xs text-[var(--text-muted)] leading-snug mt-0.5 break-words"
              >
                {metaLine}
              </div>
            </div>
            <div class="flex items-center gap-0.5 shrink-0">
              <button
                id="refresh"
                type="button"
                title={t("common.refresh")}
                aria-label={t("common.refresh")}
                disabled={!canRefresh}
                onClick={refreshDeviceStatus}
                class="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
              >
                <RefreshCw class="w-3.5 h-3.5" />
              </button>
              <button
                id="disconnect"
                type="button"
                title={t("common.disconnect")}
                aria-label={t("common.disconnect")}
                onClick={() => void disconnectDevice()}
                class="p-1.5 rounded-md text-[var(--text-muted)] hover:text-rose-600 hover:bg-[var(--surface-muted)] dark:hover:text-rose-400 cursor-pointer transition-colors"
              >
                <Unplug class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div class="flex items-center justify-between gap-1.5 px-2 py-1 rounded-md bg-[var(--surface-muted)]">
            <span
              id="device-id"
              class="text-[11px] font-mono text-[var(--text-muted)] truncate"
              title={info.deviceId}
            >
              {info.deviceId}
            </span>
            <button
              type="button"
              aria-label={t("connection.copyId")}
              onClick={copyDeviceId}
              class="p-0.5 text-[var(--text-muted)] hover:text-[var(--text)] shrink-0 cursor-pointer"
            >
              {copiedId ? <Check class="w-3 h-3 text-emerald-600" /> : <Copy class="w-3 h-3" />}
            </button>
          </div>

          <div class="flex flex-col gap-1.5 pt-0.5 text-xs">
            {(!usesWebUsb.value || control) && (
              <div class="flex items-center justify-between gap-2">
                <span class="text-[var(--text-muted)]">{t("connection.controlPort")}</span>
                <Badge id="control-link" tone={control ? "success" : "neutral"} dot>
                  {control ? t("connection.online") : t("connection.notConnected")}
                </Badge>
              </div>
            )}
            {(info.dataAvailable || data) && (
              <div class="flex items-center justify-between gap-2">
                <span class="text-[var(--text-muted)]">{t("connection.dataPort")}</span>
                <Badge id="data-link" tone={data ? "success" : "neutral"} dot>
                  {data ? t("connection.online") : t("connection.notConnected")}
                </Badge>
              </div>
            )}
          </div>

          {showAddOtherLink && (
            <div id="data-step" class="pt-1">
              <Button
                id="data"
                variant="secondary"
                size="sm"
                class="w-full"
                disabled={busy || (control && binaryMode)}
                onClick={connectSelectedPort}
              >
                <PlugZap class="w-3.5 h-3.5" />
                {control ? t("connection.connectData") : t("connection.connectControl")}
              </Button>
            </div>
          )}

          {!online && !busy && (
            <div id="offline" class="pt-1">
              <Button
                id="reconnect"
                variant="primary"
                size="sm"
                class="w-full"
                onClick={reconnectDevice}
              >
                <RefreshCw class="w-3.5 h-3.5" />
                {t("common.reconnect")}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div class="px-4 py-3 border-b border-[var(--border)]">
          <Button
            id="sidebar-connect"
            variant="secondary"
            size="sm"
            class="w-full"
            disabled={busy}
            onClick={connectSelectedPort}
          >
            <Usb class="w-3.5 h-3.5" />
            {t(usesWebUsb.value ? "connection.connectAny" : "common.connect")}
          </Button>
        </div>
      )}

      {/* Navigation */}
      <nav
        role="tablist"
        aria-orientation="vertical"
        aria-label={t("app.brand")}
        class="flex-1 overflow-y-auto px-3 py-3 flex flex-col gap-0.5"
      >
        {NAV_ITEMS.map(item => {
          const Icon = item.icon;
          const selected = currentTab === item.id;
          return (
            <button
              key={item.id}
              id={`tab-${item.id}`}
              role="tab"
              type="button"
              aria-selected={selected}
              aria-controls={`panel-${item.id}`}
              onClick={() => selectTab(item.id)}
              class={`relative w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors cursor-pointer text-left ${
                selected
                  ? "bg-[var(--surface-muted)] text-[var(--text)] font-medium"
                  : "text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]/70 hover:text-[var(--text)]"
              }`}
            >
              {selected && (
                <span class="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-[var(--accent)]" />
              )}
              <Icon
                class={`w-4 h-4 shrink-0 ${
                  selected ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                }`}
              />
              <span class="truncate">{t(item.labelKey)}</span>
            </button>
          );
        })}
      </nav>

      {/* Mobile drawer controls (theme & language) so mobile topbar stays uncluttered */}
      <div class="sm:hidden px-4 py-3 border-t border-[var(--border)] flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={cycleTheme}
          class="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-[var(--border)] text-xs text-[var(--text-secondary)] cursor-pointer"
        >
          <ThemeIcon class="w-3.5 h-3.5" />
          <span>{t(`theme.${theme}`)}</span>
        </button>
        <label class="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-[var(--border)] text-xs text-[var(--text-secondary)]">
          <Globe class="w-3.5 h-3.5 shrink-0" />
          <select
            aria-label={t("common.language")}
            value={locale}
            onChange={event => setLocale((event.target as HTMLSelectElement).value as LocaleCode)}
            class="bg-transparent text-xs font-medium text-[var(--text)] outline-none cursor-pointer"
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

      {/* Quiet single-line footer */}
      <div class="px-5 py-3 border-t border-[var(--border)] text-[11px] text-[var(--text-muted)]">
        {usesWebUsb.value ? "WebUSB" : "Web Serial"} · ESP-Iris 0.3
      </div>
    </aside>
  );

  return (
    <>
      <div class="hidden lg:block h-full shrink-0">{sidebarContent}</div>

      {isOpen && (
        <div
          class="lg:hidden fixed inset-0 z-40 flex bg-slate-950/45 backdrop-blur-xs"
          onClick={event => {
            if (event.target === event.currentTarget) mobileNavOpen.value = false;
          }}
        >
          {sidebarContent}
        </div>
      )}
    </>
  );
}
