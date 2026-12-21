import {
  AlertTriangle,
  Cpu,
  DownloadCloud,
  Info,
  MemoryStick,
  PlugZap,
  RefreshCw,
  Timer,
  Usb,
} from "lucide-preact";
import { Capability } from "esp-iris-tools";
import { useI18n } from "../i18n";
import {
  firmwareModeLabel,
  formatBytes,
  formatUptime,
  lifecycleLabel,
  toJson,
} from "../lib/format";
import {
  connectSelectedPort,
  deviceSnapshot,
  getDeviceStatusFieldPresence,
  isBusy,
  reconnectDevice,
  refreshDeviceStatus,
  selectTab,
  StatusTags,
  supports,
} from "../state/workbench";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";

function calcUsedRatio(free: number, total: number): number | null {
  if (!total || total <= 0) return null;
  const used = Math.max(0, total - free);
  return Math.min(100, Math.round((used / total) * 100));
}

export function OverviewView() {
  const { t } = useI18n();
  const { info, online, control, data, currentStatus, capabilities } = deviceSnapshot.value;
  const busy = isBusy.value;

  if (!info) {
    return (
      <section id="connect-card" class="max-w-3xl mx-auto flex flex-col gap-6">
        <div class="workbench-card rounded-2xl p-6 sm:p-8 flex flex-col gap-6">
          <div class="flex flex-col gap-3">
            <div>
              <Badge tone="accent" dot>
                {t("overview.heroBadge")}
              </Badge>
            </div>
            <h1 class="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {t("overview.heroTitle")}
            </h1>
            <p class="text-sm sm:text-base text-[var(--text-muted)] leading-relaxed max-w-2xl">
              {t("overview.heroLead")}
            </p>
          </div>

          <ol class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <li class="workbench-subtle rounded-xl p-4 flex items-start gap-3">
              <span class="w-7 h-7 rounded-full bg-teal-100 dark:bg-teal-950/70 text-teal-800 dark:text-teal-300 font-bold text-xs grid place-items-center shrink-0 mt-0.5">
                1
              </span>
              <div class="space-y-1">
                <div class="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {t("overview.step1Title")}
                </div>
                <p class="text-xs text-[var(--text-muted)] leading-relaxed">
                  {t("overview.step1Body")}
                </p>
              </div>
            </li>
            <li class="workbench-subtle rounded-xl p-4 flex items-start gap-3">
              <span class="w-7 h-7 rounded-full bg-teal-100 dark:bg-teal-950/70 text-teal-800 dark:text-teal-300 font-bold text-xs grid place-items-center shrink-0 mt-0.5">
                2
              </span>
              <div class="space-y-1">
                <div class="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {t("overview.step2Title")}
                </div>
                <p class="text-xs text-[var(--text-muted)] leading-relaxed">
                  {t("overview.step2Body")}
                </p>
              </div>
            </li>
          </ol>

          <div class="flex flex-wrap items-center gap-3 pt-1">
            <Button
              id="connect"
              variant="primary"
              size="lg"
              disabled={busy}
              onClick={connectSelectedPort}
            >
              <Usb class="w-4 h-4" />
              {t("common.connect")}
            </Button>
            <Button
              variant="secondary"
              size="lg"
              onClick={() => selectTab("firmware")}
            >
              <DownloadCloud class="w-4 h-4" />
              {t("common.offlineCheckFirmware")}
            </Button>
          </div>

          <p class="text-xs text-[var(--text-muted)] flex items-start gap-2 pt-2 border-t border-[var(--border)]">
            <Info class="w-4 h-4 shrink-0 mt-0.5 text-teal-600 dark:text-teal-400" />
            <span>{t("overview.hint")}</span>
          </p>
        </div>
      </section>
    );
  }

  const hasUptime = getDeviceStatusFieldPresence(currentStatus, StatusTags.UPTIME_US);
  const hasInternal = getDeviceStatusFieldPresence(currentStatus, StatusTags.TOTAL_INTERNAL);
  const hasSpiram = getDeviceStatusFieldPresence(currentStatus, StatusTags.TOTAL_SPIRAM);
  const hasLifecycle = getDeviceStatusFieldPresence(currentStatus, StatusTags.LIFECYCLE_STATE);

  const internalRatio =
    currentStatus && hasInternal
      ? calcUsedRatio(currentStatus.freeInternal, currentStatus.totalInternal)
      : null;
  const spiramRatio =
    currentStatus && hasSpiram
      ? calcUsedRatio(currentStatus.freeSpiram, currentStatus.totalSpiram)
      : null;

  const showAddOtherLink = online && !(control && data) && (data || info.dataAvailable);
  const showControlOnly = control && !data && !info.dataAvailable;
  const canRefresh = !busy && online && supports(Capability.STATUS);

  const { fields: _fields, ...hello } = info;
  const handshakeJson = toJson({ ...hello, capabilities: capabilities.join(" · ") });

  return (
    <section class="flex flex-col gap-5 max-w-5xl">
      {/* Contextual banners */}
      {!online && !busy && (
        <div class="rounded-xl p-4 bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex items-start gap-3">
            <AlertTriangle class="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div class="text-sm font-semibold text-amber-950 dark:text-amber-100">
                {t("connection.offlineBannerTitle")}
              </div>
              <p class="text-xs text-amber-800 dark:text-amber-200/80 mt-0.5">
                {t("connection.offlineBannerBody")}
              </p>
            </div>
          </div>
          <Button variant="primary" size="sm" onClick={reconnectDevice}>
            <RefreshCw class="w-3.5 h-3.5" />
            {t("common.reconnect")}
          </Button>
        </div>
      )}

      {showAddOtherLink && (
        <div class="rounded-xl p-4 bg-teal-50/80 dark:bg-teal-950/35 border border-teal-200 dark:border-teal-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex items-start gap-3">
            <PlugZap class="w-5 h-5 text-teal-700 dark:text-teal-300 shrink-0 mt-0.5" />
            <div>
              <div class="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {control
                  ? t("connection.remainingDataTitle")
                  : t("connection.remainingControlTitle")}
              </div>
              <p class="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                {control
                  ? t("connection.remainingDataHint")
                  : t("connection.remainingControlHint")}
              </p>
            </div>
          </div>
          <Button variant="primary" size="sm" disabled={busy} onClick={connectSelectedPort}>
            {control ? t("connection.connectData") : t("connection.connectControl")}
          </Button>
        </div>
      )}

      {showControlOnly && (
        <div class="workbench-subtle rounded-xl px-4 py-3 text-xs text-[var(--text-muted)] flex items-center gap-2.5">
          <Info class="w-4 h-4 shrink-0 text-teal-600 dark:text-teal-400" />
          <span>{t("connection.controlOnlyHint")}</span>
        </div>
      )}

      {/* Telemetry metrics */}
      <div class="workbench-card rounded-2xl p-5 flex flex-col gap-4">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {t("overview.metricsTitle")}
            </h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">
              {[
                info.projectName || t("connection.deviceFallbackName"),
                info.appVersion ? t("connection.versionPrefix", { version: info.appVersion }) : "",
                firmwareModeLabel(info, t),
                info.chipTarget,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={!canRefresh}
            onClick={refreshDeviceStatus}
          >
            <RefreshCw class="w-3.5 h-3.5" />
            {t("common.refresh")}
          </Button>
        </div>

        <dl class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
          <div class="workbench-subtle rounded-xl p-3.5 flex flex-col gap-2">
            <dt class="text-xs text-[var(--text-muted)] flex items-center gap-1.5">
              <Timer class="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              {t("overview.uptime")}
            </dt>
            <dd id="metric-uptime" class="text-base font-semibold font-mono">
              {currentStatus && hasUptime
                ? formatUptime(currentStatus.uptimeUs, t)
                : t("common.dash")}
            </dd>
          </div>

          <div class="workbench-subtle rounded-xl p-3.5 flex flex-col gap-2">
            <dt class="text-xs text-[var(--text-muted)] flex items-center gap-1.5">
              <MemoryStick class="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              {t("overview.internalMem")}
            </dt>
            <dd id="metric-internal" class="text-sm font-semibold font-mono">
              {currentStatus && hasInternal
                ? currentStatus.totalInternal
                  ? t("overview.memoryUsage", {
                      free: formatBytes(currentStatus.freeInternal),
                      total: formatBytes(currentStatus.totalInternal),
                    })
                  : t("common.none")
                : t("common.dash")}
            </dd>
            {internalRatio !== null && (
              <div class="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  class="h-full bg-teal-600 dark:bg-teal-400 transition-all"
                  style={{ width: `${internalRatio}%` }}
                />
              </div>
            )}
          </div>

          <div class="workbench-subtle rounded-xl p-3.5 flex flex-col gap-2">
            <dt class="text-xs text-[var(--text-muted)] flex items-center gap-1.5">
              <MemoryStick class="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              {t("overview.psram")}
            </dt>
            <dd id="metric-spiram" class="text-sm font-semibold font-mono">
              {currentStatus && hasSpiram
                ? currentStatus.totalSpiram
                  ? t("overview.memoryUsage", {
                      free: formatBytes(currentStatus.freeSpiram),
                      total: formatBytes(currentStatus.totalSpiram),
                    })
                  : t("common.none")
                : t("common.dash")}
            </dd>
            {spiramRatio !== null && (
              <div class="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  class="h-full bg-teal-600 dark:bg-teal-400 transition-all"
                  style={{ width: `${spiramRatio}%` }}
                />
              </div>
            )}
          </div>

          <div class="workbench-subtle rounded-xl p-3.5 flex flex-col gap-2">
            <dt class="text-xs text-[var(--text-muted)] flex items-center gap-1.5">
              <Cpu class="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              {t("overview.lifecycle")}
            </dt>
            <dd id="metric-lifecycle" class="text-base font-semibold">
              {currentStatus && hasLifecycle
                ? lifecycleLabel(currentStatus.lifecycleState, t)
                : t("common.dash")}
            </dd>
          </div>
        </dl>
      </div>

      {/* Advertised capabilities */}
      <div class="workbench-card rounded-2xl p-5 flex flex-col gap-3.5">
        <h3 class="text-sm font-semibold text-slate-900 dark:text-slate-100">
          {t("overview.capabilitiesTitle")}
        </h3>
        {capabilities.length > 0 ? (
          <div class="flex flex-wrap gap-2">
            {capabilities.map(cap => (
              <Badge key={cap} tone="accent" class="font-mono text-[11px]">
                {cap}
              </Badge>
            ))}
          </div>
        ) : (
          <p class="text-xs text-[var(--text-muted)]">{t("overview.noCapabilities")}</p>
        )}

        <details class="pt-2 border-t border-[var(--border)]">
          <summary class="text-xs font-medium text-[var(--text-muted)] hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer select-none">
            {t("overview.handshakeJson")}
          </summary>
          <pre class="mt-2.5 p-3.5 rounded-xl bg-slate-100 dark:bg-slate-950/70 border border-[var(--border)] text-xs font-mono overflow-auto max-h-64 whitespace-pre-wrap break-all">
            {handshakeJson}
          </pre>
        </details>
      </div>
    </section>
  );
}
