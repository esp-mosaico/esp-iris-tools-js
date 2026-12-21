import {
  Activity,
  Check,
  Copy,
  DownloadCloud,
  FolderOpen,
  Monitor,
  PlugZap,
  RefreshCw,
  Terminal,
  Unplug,
  Usb,
  Wrench,
  X,
} from "lucide-preact";
import { useState } from "preact/hooks";
import { Capability } from "esp-iris-tools";
import { useI18n } from "../../i18n";
import { firmwareModeLabel } from "../../lib/format";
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
} from "../../state/workbench";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";

interface NavItemConfig {
  id: NavTab;
  labelKey: string;
  icon: typeof Activity;
  badge?: "data" | "control" | "offline";
}

const NAV_ITEMS: NavItemConfig[] = [
  { id: "overview", labelKey: "nav.overview", icon: Activity },
  { id: "screen", labelKey: "nav.screen", icon: Monitor },
  { id: "console", labelKey: "nav.console", icon: Terminal, badge: "control" },
  { id: "files", labelKey: "nav.files", icon: FolderOpen, badge: "data" },
  { id: "firmware", labelKey: "nav.firmware", icon: DownloadCloud, badge: "offline" },
  { id: "advanced", labelKey: "nav.advanced", icon: Wrench },
];

export function Sidebar() {
  const { t } = useI18n();
  const { info, online, control, data } = deviceSnapshot.value;
  const busy = isBusy.value;
  const currentTab = activeTab.value;
  const isOpen = mobileNavOpen.value;
  const [copiedId, setCopiedId] = useState(false);

  const showAddOtherLink = online && !(control && data) && (data || !!info?.dataAvailable);
  const canRefresh = !busy && online && supports(Capability.STATUS);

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
    <aside class="w-72 h-full workbench-card border-y-0 border-l-0 flex flex-col shrink-0">
      {/* Brand header */}
      <div class="h-14 px-4 border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-8 h-8 rounded-lg border border-teal-600/70 dark:border-teal-400/70 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 font-mono text-xs font-extrabold grid place-items-center shrink-0">
            IR
          </span>
          <div class="min-w-0">
            <div class="text-sm font-bold tracking-tight truncate">{t("app.brand")}</div>
            <div class="text-[11px] text-[var(--text-muted)] truncate">{t("app.subtitle")}</div>
          </div>
        </div>
        <button
          type="button"
          aria-label={t("common.close")}
          onClick={() => (mobileNavOpen.value = false)}
          class="lg:hidden p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      {/* Compact Device & Dual-Link Status Card */}
      <div class="p-3.5 border-b border-[var(--border)]">
        {!info ? (
          <div class="workbench-subtle rounded-xl p-3.5 flex flex-col gap-3">
            <div class="flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <span class="w-2 h-2 rounded-full bg-slate-400 dark:bg-slate-600" />
              <span>{t("connection.disconnected")}</span>
            </div>
            <Button
              id="sidebar-connect"
              variant="primary"
              size="sm"
              class="w-full"
              disabled={busy}
              onClick={connectSelectedPort}
            >
              <Usb class="w-3.5 h-3.5" />
              {t("common.connect")}
            </Button>
          </div>
        ) : (
          <div id="device-card" class="workbench-subtle rounded-xl p-3 flex flex-col gap-2.5">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div
                  id="device-name"
                  class="text-sm font-semibold truncate text-slate-900 dark:text-slate-100"
                >
                  {info.projectName || t("connection.deviceFallbackName")}
                </div>
                <div
                  id="device-meta"
                  class="text-[11px] text-[var(--text-muted)] leading-snug mt-0.5 break-words"
                >
                  {metaLine}
                </div>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button
                  id="refresh"
                  type="button"
                  title={t("common.refresh")}
                  aria-label={t("common.refresh")}
                  disabled={!canRefresh}
                  onClick={refreshDeviceStatus}
                  class="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-teal-700 hover:bg-white dark:hover:text-teal-300 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
                >
                  <RefreshCw class="w-3.5 h-3.5" />
                </button>
                <button
                  id="disconnect"
                  type="button"
                  title={t("common.disconnect")}
                  aria-label={t("common.disconnect")}
                  onClick={() => void disconnectDevice()}
                  class="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-600 hover:bg-white dark:hover:text-rose-400 dark:hover:bg-slate-800 cursor-pointer transition-colors"
                >
                  <Unplug class="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Device ID with copy */}
            <div class="flex items-center justify-between gap-1.5 px-2 py-1 rounded-md bg-white/70 dark:bg-slate-900/60 border border-[var(--border)]">
              <span
                id="device-id"
                class="text-[10.5px] font-mono text-[var(--text-muted)] truncate"
                title={info.deviceId}
              >
                {info.deviceId}
              </span>
              <button
                type="button"
                aria-label={t("connection.copyId")}
                onClick={copyDeviceId}
                class="p-0.5 text-[var(--text-muted)] hover:text-teal-600 dark:hover:text-teal-400 shrink-0 cursor-pointer"
              >
                {copiedId ? <Check class="w-3 h-3 text-emerald-500" /> : <Copy class="w-3 h-3" />}
              </button>
            </div>

            {/* Dual-link status pills */}
            <div class="flex flex-col gap-1.5 pt-0.5">
              <div class="flex items-center justify-between gap-2 text-xs">
                <span class="text-[var(--text-muted)]">{t("connection.controlPort")}</span>
                <Badge id="control-link" tone={control ? "success" : "neutral"} dot>
                  {control ? t("connection.online") : t("connection.notConnected")}
                </Badge>
              </div>
              {(info.dataAvailable || data) && (
                <div class="flex items-center justify-between gap-2 text-xs">
                  <span class="text-[var(--text-muted)]">{t("connection.dataPort")}</span>
                  <Badge id="data-link" tone={data ? "success" : "neutral"} dot>
                    {data ? t("connection.online") : t("connection.notConnected")}
                  </Badge>
                </div>
              )}
            </div>

            {/* Inline action for secondary link or reconnect */}
            {showAddOtherLink && (
              <div id="data-step" class="pt-1">
                <Button
                  id="data"
                  variant="secondary"
                  size="sm"
                  class="w-full"
                  disabled={busy}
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
        )}
      </div>

      {/* Navigation items */}
      <nav
        role="tablist"
        aria-orientation="vertical"
        aria-label={t("app.brand")}
        class="flex-1 overflow-y-auto p-3 flex flex-col gap-1"
      >
        {NAV_ITEMS.map(item => {
          const Icon = item.icon;
          const selected = currentTab === item.id;
          let tagText: string | null = null;
          let tagTone =
            "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400";

          if (item.badge === "offline" && !online) {
            tagText = t("nav.offlineReady");
            tagTone =
              "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300";
          } else if (item.badge === "data" && online && !data) {
            tagText = t("nav.needsData");
            tagTone =
              "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300";
          } else if (item.badge === "control" && online && !control) {
            tagText = t("nav.needsControl");
            tagTone =
              "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300";
          }

          return (
            <button
              key={item.id}
              id={`tab-${item.id}`}
              role="tab"
              type="button"
              aria-selected={selected}
              aria-controls={`panel-${item.id}`}
              onClick={() => selectTab(item.id)}
              class={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer text-left ${
                selected
                  ? "bg-teal-50 text-teal-900 dark:bg-teal-950/60 dark:text-teal-200 ring-1 ring-teal-600/20 dark:ring-teal-400/25"
                  : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100"
              }`}
            >
              <span class="flex items-center gap-2.5 min-w-0">
                <Icon
                  class={`w-4 h-4 shrink-0 ${
                    selected
                      ? "text-teal-700 dark:text-teal-300"
                      : "text-slate-400 dark:text-slate-500"
                  }`}
                />
                <span class="truncate">{t(item.labelKey)}</span>
              </span>
              {tagText && (
                <span class={`text-[10px] font-medium px-1.5 py-0.5 rounded-md shrink-0 ${tagTone}`}>
                  {tagText}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Footer */}
      <div class="px-4 py-3 border-t border-[var(--border)] text-[11px] text-[var(--text-muted)]">
        {t("app.footer")}
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop fixed sidebar */}
      <div class="hidden lg:block h-full shrink-0">{sidebarContent}</div>

      {/* Mobile slide-over drawer */}
      {isOpen && (
        <div
          class="lg:hidden fixed inset-0 z-40 flex bg-slate-950/50 backdrop-blur-xs"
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
