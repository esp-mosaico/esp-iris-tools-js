import {
  AlertTriangle,
  DownloadCloud,
  PlugZap,
  RefreshCw,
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
  setTransportMode,
  transportMode,
  isWebSerialSupported,
  usesWebUsb,
} from "../state/workbench";
import { Button } from "../components/ui/Button";

function calcUsedRatio(free: number, total: number): number | null {
  if (!total || total <= 0) return null;
  const used = Math.max(0, total - free);
  return Math.min(100, Math.round((used / total) * 100));
}

export function OverviewView() {
  const { t } = useI18n();
  const { info, online, control, data, dataAvailable, device, currentStatus, capabilities } = deviceSnapshot.value;
  const busy = isBusy.value;

  if (!info) {
    return (
      <section id="connect-card" class="max-w-4xl flex flex-col gap-10">
        {/* Direct workbench opening — no eyebrow pill, no nested card */}
        <div class="flex flex-col gap-5 pt-2 sm:pt-4">
          <div class="space-y-3 max-w-2xl">
            <h1 class="text-2xl sm:text-[32px] font-semibold tracking-[-0.025em] leading-[1.2] text-[var(--text)]">
              {t("overview.heroTitle")}
            </h1>
            <p class="text-[15px] text-[var(--text-secondary)] leading-relaxed">
              {t(usesWebUsb.value ? "overview.usbHeroLead" : "overview.heroLead")}
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-3 pt-1">
            <label class="sr-only" for="transport-mode">{t("connection.transport")}</label>
            <select id="transport-mode" class="h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--text)]" value={transportMode.value} disabled={busy || !!info} onChange={event => setTransportMode((event.currentTarget as HTMLSelectElement).value as "webusb" | "webserial")}>
              <option value="webusb">WebUSB</option>
              <option value="webserial" disabled={!isWebSerialSupported.value}>Web Serial</option>
            </select>
            <Button
              id="connect"
              variant="primary"
              size="lg"
              disabled={busy}
              onClick={connectSelectedPort}
            >
              <Usb class="w-4 h-4" />
              {t(usesWebUsb.value ? "connection.connectAny" : "common.connect")}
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
        </div>

        {/* Open two-column workflow facts separated by a quiet hairline */}
        <div class="border-t border-[var(--border)] pt-7 grid grid-cols-1 md:grid-cols-2 gap-8">
          <div class="space-y-1.5">
            <h3 class="text-sm font-semibold text-[var(--text)]">
              {t(usesWebUsb.value ? "overview.usbStep1Title" : "overview.step1Title")}
            </h3>
            <p class="text-sm text-[var(--text-secondary)] leading-relaxed">
              {t(usesWebUsb.value ? "overview.usbStep1Body" : "overview.step1Body")}
            </p>
          </div>
          <div class="space-y-1.5">
            <h3 class="text-sm font-semibold text-[var(--text)]">
              {t(usesWebUsb.value ? "overview.usbStep2Title" : "overview.step2Title")}
            </h3>
            <p class="text-sm text-[var(--text-secondary)] leading-relaxed">
              {t(usesWebUsb.value ? "overview.usbStep2Body" : "overview.step2Body")}
            </p>
          </div>
        </div>

        <div class="border-t border-[var(--border)] pt-5">
          <p class="text-[13px] text-[var(--text-muted)] leading-relaxed max-w-2xl">
            {t(usesWebUsb.value ? "overview.usbHint" : "overview.hint")}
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

  const showAddOtherLink = !usesWebUsb.value && online && !(control && data) && (data || info.dataAvailable);
  const switchableCdc0 = !usesWebUsb.value && control && !data && device.supports(Capability.CONSOLE_DATA_SWITCH, "control");
  const binaryMode = device.wireMode === "binary" || device.wireMode === "entering-data" || device.wireMode === "exiting-data";
  const showControlOnly = control && !dataAvailable;
  const canRefresh = !busy && online && supports(Capability.STATUS);

  const { fields: _fields, ...hello } = info;
  const handshakeJson = toJson({ ...hello, capabilities: capabilities.join(" · ") });

  return (
    <section class="flex flex-col gap-6 max-w-5xl">
      {/* Contextual action banners */}
      {!online && !busy && (
        <div class="rounded-xl px-4 py-3.5 bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex items-start gap-2.5">
            <AlertTriangle class="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div class="text-sm font-medium text-[var(--text)]">
                {t("connection.offlineBannerTitle")}
              </div>
              <p class="text-[13px] text-[var(--text-secondary)] mt-0.5">
                {t(usesWebUsb.value ? "connection.offlineBannerUsbBody" : "connection.offlineBannerBody")}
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
        <div class="rounded-xl px-4 py-3.5 workbench-surface flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex items-start gap-2.5">
            <PlugZap class="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
            <div>
              <div class="text-sm font-medium text-[var(--text)]">
                {control
                  ? t(switchableCdc0 ? "connection.remainingDataSwitchableTitle" : "connection.remainingDataTitle")
                  : t("connection.remainingControlTitle")}
              </div>
              <p class="text-[13px] text-[var(--text-muted)] mt-0.5">
                {control
                  ? t(switchableCdc0 ? "connection.remainingDataSwitchableHint" : "connection.remainingDataHint")
                  : t("connection.remainingControlHint")}
              </p>
            </div>
          </div>
          <Button variant="primary" size="sm" disabled={busy || (control && binaryMode)} onClick={connectSelectedPort}>
            {control ? t("connection.connectData") : t("connection.connectControl")}
          </Button>
        </div>
      )}

      {showControlOnly && (
        <p class="text-[13px] text-[var(--text-muted)]">{t("connection.controlOnlyHint")}</p>
      )}

      {/* Device telemetry header */}
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 class="text-xl font-semibold tracking-tight text-[var(--text)]">
            {info.projectName || t("connection.deviceFallbackName")}
          </h1>
          <p class="text-[13px] text-[var(--text-muted)] mt-0.5">
            {[
              info.appVersion ? t("connection.versionPrefix", { version: info.appVersion }) : "",
              firmwareModeLabel(info, t),
              info.chipTarget,
              info.boardId,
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

      {/* Unified 4-column telemetry bar (single surface, hairlines only) */}
      <dl class="workbench-surface rounded-xl grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[var(--border)] overflow-hidden">
        <div class="p-4 flex flex-col gap-1.5">
          <dt class="text-xs text-[var(--text-muted)]">{t("overview.uptime")}</dt>
          <dd id="metric-uptime" class="text-lg font-semibold font-mono tabular-nums text-[var(--text)]">
            {currentStatus && hasUptime
              ? formatUptime(currentStatus.uptimeUs, t)
              : t("common.dash")}
          </dd>
        </div>

        <div class="p-4 flex flex-col gap-2">
          <dt class="text-xs text-[var(--text-muted)]">{t("overview.internalMem")}</dt>
          <dd id="metric-internal" class="text-[15px] font-semibold font-mono tabular-nums text-[var(--text)]">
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
            <div class="h-1 rounded-full bg-[var(--surface-muted)] overflow-hidden">
              <div
                class="h-full bg-[var(--accent)]"
                style={{ width: `${internalRatio}%` }}
              />
            </div>
          )}
        </div>

        <div class="p-4 flex flex-col gap-2">
          <dt class="text-xs text-[var(--text-muted)]">{t("overview.psram")}</dt>
          <dd id="metric-spiram" class="text-[15px] font-semibold font-mono tabular-nums text-[var(--text)]">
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
            <div class="h-1 rounded-full bg-[var(--surface-muted)] overflow-hidden">
              <div
                class="h-full bg-[var(--accent)]"
                style={{ width: `${spiramRatio}%` }}
              />
            </div>
          )}
        </div>

        <div class="p-4 flex flex-col gap-1.5">
          <dt class="text-xs text-[var(--text-muted)]">{t("overview.lifecycle")}</dt>
          <dd id="metric-lifecycle" class="text-lg font-semibold text-[var(--text)]">
            {currentStatus && hasLifecycle
              ? lifecycleLabel(currentStatus.lifecycleState, t)
              : t("common.dash")}
          </dd>
        </div>
      </dl>

      {/* Capabilities & raw handshake */}
      <div class="border-t border-[var(--border)] pt-5 flex flex-col gap-4">
        <div class="space-y-2.5">
          <h3 class="text-xs font-medium text-[var(--text-muted)]">
            {t("overview.capabilitiesTitle")}
          </h3>
          {capabilities.length > 0 ? (
            <div class="flex flex-wrap gap-1.5">
              {capabilities.map(cap => (
                <span
                  key={cap}
                  class="px-2 py-0.5 rounded-md bg-[var(--surface)] border border-[var(--border)] font-mono text-xs text-[var(--text-secondary)]"
                >
                  {cap}
                </span>
              ))}
            </div>
          ) : (
            <p class="text-[13px] text-[var(--text-muted)]">{t("overview.noCapabilities")}</p>
          )}
        </div>

        <details>
          <summary class="text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer select-none">
            {t("overview.handshakeJson")}
          </summary>
          <pre class="mt-3 p-4 rounded-xl workbench-surface text-xs font-mono overflow-auto max-h-64 whitespace-pre-wrap break-all">
            {handshakeJson}
          </pre>
        </details>
      </div>
    </section>
  );
}
