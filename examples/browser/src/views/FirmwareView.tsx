import {
  Check,
  CheckCircle2,
  Copy,
  FileArchive,
  KeyRound,
  PlugZap,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-preact";
import { useState } from "preact/hooks";
import { CHIP_TARGETS } from "esp-iris-tools/bundle";
import { useI18n } from "../i18n";
import {
  componentKindLabel,
  describeError,
  formatBytes,
  stageLabel,
  toJson,
} from "../lib/format";
import {
  availableInstallMethods,
  clearFirmwarePublicKey,
  connectSelectedPort,
  deviceSnapshot,
  firmwareInspectError,
  firmwareResult,
  getInstallMethodBlocker,
  inspectFirmwareFiles,
  installMethod,
  installStages,
  isBusy,
  preparedFirmware,
  selectedFirmwareFile,
  selectedPublicKeyFile,
  startFirmwareInstall,
  type InstallMethod,
} from "../state/workbench";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";

const METHOD_META: Record<
  InstallMethod,
  { titleKey: string; descKey: string; recommended?: boolean }
> = {
  online: {
    titleKey: "firmware.methodOnlineTitle",
    descKey: "firmware.methodOnlineDesc",
    recommended: true,
  },
  nand: {
    titleKey: "firmware.methodNandTitle",
    descKey: "firmware.methodNandDesc",
  },
  recovery: {
    titleKey: "firmware.methodRecoveryTitle",
    descKey: "firmware.methodRecoveryDesc",
    recommended: true,
  },
  application: {
    titleKey: "firmware.methodAppTitle",
    descKey: "firmware.methodAppDesc",
  },
};

export function FirmwareView() {
  const { t } = useI18n();
  const { online, data } = deviceSnapshot.value;
  const busy = isBusy.value;
  const fwFile = selectedFirmwareFile.value;
  const keyFile = selectedPublicKeyFile.value;
  const prepared = preparedFirmware.value;
  const inspectErr = firmwareInspectError.value;
  const selectedMethod = installMethod.value;
  const stages = installStages.value;
  const result = firmwareResult.value;

  const [dragTarget, setDragTarget] = useState<"fw" | "key" | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);

  const methods = availableInstallMethods(prepared);
  const blocker = getInstallMethodBlocker(prepared, selectedMethod, t);
  const canInstall = !busy && !!prepared && online && data && !blocker;

  const installHint = !prepared
    ? t("firmware.hintSelectFile")
    : !online
      ? t("firmware.hintConnectDevice")
      : !data
        ? t("firmware.hintNeedData")
        : blocker ?? (busy ? "" : t("firmware.hintReady"));

  const currentStep = result?.kind === "success" ? 3 : prepared ? 3 : fwFile ? 2 : 1;

  const copyHash = (hash: string) => {
    void navigator.clipboard?.writeText(hash).then(() => {
      setCopiedSha(true);
      setTimeout(() => setCopiedSha(false), 1500);
    });
  };

  return (
    <section id="panel-firmware" class="flex flex-col gap-5 max-w-5xl">
      {/* Header & step indicator */}
      <div class="workbench-card rounded-2xl p-5 flex flex-col gap-5">
        <div class="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <h3 class="text-base font-semibold text-slate-900 dark:text-slate-100">
              {t("firmware.title")}
            </h3>
            <p class="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
              {t("firmware.subtitle")}
            </p>
          </div>
          <ol class="flex items-center gap-1.5 text-xs shrink-0 flex-wrap">
            {[
              { step: 1, label: t("firmware.step1") },
              { step: 2, label: t("firmware.step2") },
              { step: 3, label: t("firmware.step3") },
            ].map(item => (
              <li
                key={item.step}
                class={`px-2.5 py-1 rounded-full font-medium border ${
                  currentStep >= item.step
                    ? "bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/50 dark:text-teal-200 dark:border-teal-800"
                    : "bg-[var(--surface-muted)] text-[var(--text-muted)] border-[var(--border)]"
                }`}
              >
                {item.label}
              </li>
            ))}
          </ol>
        </div>

        {/* Step 1: File pickers with drag-and-drop */}
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <label
            class={`md:col-span-2 flex items-start gap-3.5 p-4 rounded-xl border-2 border-dashed transition-colors cursor-pointer ${
              dragTarget === "fw"
                ? "border-teal-500 bg-teal-50/70 dark:bg-teal-950/40"
                : "border-[var(--border-strong)] bg-[var(--surface-muted)] hover:border-teal-600/70 hover:bg-teal-50/30 dark:hover:bg-teal-950/20"
            } ${busy ? "opacity-50 pointer-events-none" : ""}`}
            onDragOver={event => {
              event.preventDefault();
              setDragTarget("fw");
            }}
            onDragLeave={() => setDragTarget(null)}
            onDrop={event => {
              event.preventDefault();
              setDragTarget(null);
              const file = event.dataTransfer?.files?.[0];
              if (file) void inspectFirmwareFiles(file, keyFile);
            }}
          >
            <div class="w-10 h-10 rounded-xl bg-teal-100/80 dark:bg-teal-950/70 text-teal-700 dark:text-teal-300 grid place-items-center shrink-0">
              <FileArchive class="w-5 h-5" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {t("firmware.dropFirmwareTitle")}
              </div>
              <div id="firmware-name" class="text-xs text-[var(--text-muted)] mt-0.5 break-all">
                {fwFile
                  ? `${fwFile.name} · ${formatBytes(fwFile.size)}`
                  : t("firmware.dropFirmwareHint")}
              </div>
            </div>
            <input
              id="firmware-file"
              type="file"
              accept=".irisfw,.bin"
              disabled={busy}
              onChange={event => {
                const file = (event.target as HTMLInputElement).files?.[0] ?? null;
                void inspectFirmwareFiles(file, keyFile);
              }}
              class="sr-only"
            />
          </label>

          <div class="flex flex-col gap-2">
            <label
              class={`flex-1 flex items-start gap-3 p-4 rounded-xl border-2 border-dashed transition-colors cursor-pointer ${
                dragTarget === "key"
                  ? "border-teal-500 bg-teal-50/70 dark:bg-teal-950/40"
                  : "border-[var(--border-strong)] bg-[var(--surface-muted)] hover:border-teal-600/70"
              } ${busy ? "opacity-50 pointer-events-none" : ""}`}
              onDragOver={event => {
                event.preventDefault();
                setDragTarget("key");
              }}
              onDragLeave={() => setDragTarget(null)}
              onDrop={event => {
                event.preventDefault();
                setDragTarget(null);
                const file = event.dataTransfer?.files?.[0];
                if (file) void inspectFirmwareFiles(fwFile, file);
              }}
            >
              <div class="w-9 h-9 rounded-xl bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300 grid place-items-center shrink-0">
                <KeyRound class="w-4 h-4" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {t("firmware.dropKeyTitle")}
                </div>
                <div id="key-name" class="text-xs text-[var(--text-muted)] mt-0.5 break-all">
                  {keyFile ? keyFile.name : t("firmware.dropKeyHint")}
                </div>
              </div>
              <input
                id="public-key"
                type="file"
                accept=".pem"
                disabled={busy}
                onChange={event => {
                  const file = (event.target as HTMLInputElement).files?.[0] ?? null;
                  void inspectFirmwareFiles(fwFile, file);
                }}
                class="sr-only"
              />
            </label>

            {keyFile && (
              <Button
                id="clear-key"
                variant="ghost"
                size="sm"
                class="self-end"
                disabled={busy}
                onClick={clearFirmwarePublicKey}
              >
                <X class="w-3.5 h-3.5" />
                {t("firmware.clearKey")}
              </Button>
            )}
          </div>
        </div>

        {/* Step 2: Preflight Summary */}
        {inspectErr !== null && (
          <div
            id="firmware-summary"
            class="rounded-xl p-4 border border-rose-300 bg-rose-50 dark:border-rose-800 dark:bg-rose-950/35 flex items-start gap-3"
          >
            <XCircle class="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            <div class="min-w-0 space-y-1">
              <h4 class="text-sm font-semibold text-rose-800 dark:text-rose-200">
                {t("firmware.preflightFailed")}
              </h4>
              <p class="text-xs text-rose-700 dark:text-rose-300 leading-relaxed break-words">
                {describeError(inspectErr, t).text}
              </p>
            </div>
          </div>
        )}

        {prepared && (
          <div
            id="firmware-summary"
            class="rounded-xl p-4 border border-emerald-300/80 bg-emerald-50/50 dark:border-emerald-800/80 dark:bg-emerald-950/20 flex flex-col gap-4"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <CheckCircle2 class="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <h4 class="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                  {prepared.kind === "bundle"
                    ? t("firmware.bundlePassed")
                    : t("firmware.imagePassed")}
                </h4>
              </div>
              {prepared.kind === "bundle" && (
                <Badge tone={prepared.bundle.signatureVerified ? "success" : "warn"}>
                  {prepared.bundle.signatureVerified ? (
                    <ShieldCheck class="w-3.5 h-3.5" />
                  ) : (
                    <ShieldAlert class="w-3.5 h-3.5" />
                  )}
                  {prepared.bundle.signatureVerified
                    ? t("firmware.sigVerified")
                    : t("firmware.sigUnsigned")}
                </Badge>
              )}
            </div>

            {prepared.kind === "bundle" ? (
              <>
                <dl class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3 text-xs">
                  <div>
                    <dt class="text-[var(--text-muted)]">{t("firmware.fieldType")}</dt>
                    <dd class="font-medium mt-0.5">{t("firmware.fieldBundleType")}</dd>
                  </div>
                  <div>
                    <dt class="text-[var(--text-muted)]">{t("firmware.fieldRelease")}</dt>
                    <dd class="font-medium mt-0.5">
                      {prepared.bundle.release ?? t("firmware.fieldUnlabeled")}
                    </dd>
                  </div>
                  <div>
                    <dt class="text-[var(--text-muted)]">{t("firmware.fieldTarget")}</dt>
                    <dd class="font-medium mt-0.5">
                      {t("firmware.fieldFlash", {
                        chip: CHIP_TARGETS[prepared.bundle.chipId] ?? String(prepared.bundle.chipId),
                        size: formatBytes(prepared.bundle.flashSize),
                      })}
                    </dd>
                  </div>
                  {prepared.bundle.minimumRecoveryVersion && (
                    <div>
                      <dt class="text-[var(--text-muted)]">{t("firmware.fieldMinRecovery")}</dt>
                      <dd class="font-mono mt-0.5">{prepared.bundle.minimumRecoveryVersion}</dd>
                    </div>
                  )}
                  <div class="sm:col-span-2 lg:col-span-3">
                    <dt class="text-[var(--text-muted)]">{t("firmware.fieldManifestSha")}</dt>
                    <dd class="mt-0.5 flex items-center gap-2">
                      <span class="font-mono text-[11px] break-all">
                        {prepared.bundle.manifestSha256}
                      </span>
                      <button
                        type="button"
                        aria-label={t("common.copy")}
                        onClick={() => copyHash(prepared.bundle.manifestSha256)}
                        class="p-1 rounded text-[var(--text-muted)] hover:text-teal-700 dark:hover:text-teal-300 shrink-0 cursor-pointer"
                      >
                        {copiedSha ? (
                          <Check class="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Copy class="w-3.5 h-3.5" />
                        )}
                      </button>
                    </dd>
                  </div>
                </dl>

                <div class="overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--surface)]">
                  <table class="w-full text-xs border-collapse">
                    <thead>
                      <tr class="bg-[var(--surface-muted)] border-b border-[var(--border)] text-left text-[var(--text-muted)]">
                        <th class="py-2 px-3">{t("firmware.compKind")}</th>
                        <th class="py-2 px-3">{t("firmware.compFile")}</th>
                        <th class="py-2 px-3">{t("firmware.compOffset")}</th>
                        <th class="py-2 px-3">{t("firmware.compSize")}</th>
                        <th class="py-2 px-3">{t("firmware.compFirmware")}</th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-[var(--border)]">
                      {prepared.bundle.components.map(c => (
                        <tr key={`${c.kind}-${c.filename}`}>
                          <td class="py-2 px-3 font-medium">{componentKindLabel(c.kind, t)}</td>
                          <td class="py-2 px-3 font-mono">{c.filename}</td>
                          <td class="py-2 px-3 font-mono">0x{c.targetOffset.toString(16)}</td>
                          <td class="py-2 px-3 font-mono">{formatBytes(c.size)}</td>
                          <td class="py-2 px-3">
                            {c.firmware
                              ? `${c.firmware.projectName} ${c.firmware.version}`
                              : t("common.dash")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <dl class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3 text-xs">
                <div>
                  <dt class="text-[var(--text-muted)]">{t("firmware.fieldType")}</dt>
                  <dd class="font-medium mt-0.5">{t("firmware.fieldImageType")}</dd>
                </div>
                <div>
                  <dt class="text-[var(--text-muted)]">{t("firmware.fieldProject")}</dt>
                  <dd class="font-medium mt-0.5">{prepared.image.projectName}</dd>
                </div>
                <div>
                  <dt class="text-[var(--text-muted)]">{t("firmware.fieldVersion")}</dt>
                  <dd class="font-mono mt-0.5">{prepared.image.version}</dd>
                </div>
                <div>
                  <dt class="text-[var(--text-muted)]">{t("firmware.fieldTarget")}</dt>
                  <dd class="font-medium mt-0.5">
                    {CHIP_TARGETS[prepared.image.chipId] ?? String(prepared.image.chipId)}
                  </dd>
                </div>
                <div>
                  <dt class="text-[var(--text-muted)]">{t("firmware.fieldSize")}</dt>
                  <dd class="font-mono mt-0.5">{formatBytes(prepared.file.size)}</dd>
                </div>
                <div class="sm:col-span-2 lg:col-span-3">
                  <dt class="text-[var(--text-muted)]">{t("firmware.fieldElfSha")}</dt>
                  <dd class="font-mono text-[11px] mt-0.5 break-all">
                    {prepared.image.elfSha256.length === 64 && !/^0+$/.test(prepared.image.elfSha256)
                      ? prepared.image.elfSha256
                      : t("firmware.elfShaMissing")}
                  </dd>
                </div>
              </dl>
            )}
          </div>
        )}

        {/* Step 3: Method selection & Install */}
        {prepared && methods.length > 0 && (
          <fieldset id="install-methods" class="flex flex-col gap-2.5 border-0 p-0 m-0">
            <legend class="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-1">
              {t("firmware.methodsTitle")}
            </legend>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              {methods.map(method => {
                const meta = METHOD_META[method];
                const checked = selectedMethod === method;
                const methodBlock = getInstallMethodBlocker(prepared, method, t);
                return (
                  <label
                    key={method}
                    class={`flex items-start gap-3 p-3.5 rounded-xl border transition-colors cursor-pointer ${
                      checked
                        ? "border-teal-600 bg-teal-50/70 dark:border-teal-400 dark:bg-teal-950/35"
                        : "border-[var(--border)] bg-[var(--surface-muted)] hover:border-teal-600/40"
                    } ${busy ? "opacity-60 cursor-not-allowed" : ""}`}
                  >
                    <input
                      type="radio"
                      name="install-method"
                      value={method}
                      checked={checked}
                      disabled={busy}
                      onChange={() => (installMethod.value = method)}
                      class="mt-1 accent-teal-600"
                    />
                    <span class="flex flex-col gap-1 min-w-0">
                      <span class="flex items-center gap-2 flex-wrap">
                        <strong class="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {t(meta.titleKey)}
                        </strong>
                        {meta.recommended && (
                          <Badge tone="accent">{t("common.recommended")}</Badge>
                        )}
                      </span>
                      <small class="text-xs text-[var(--text-muted)] leading-relaxed">
                        {t(meta.descKey)}
                      </small>
                      {methodBlock && (
                        <small class="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
                          {methodBlock}
                        </small>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        {/* Action row */}
        <div class="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border)]">
          <div class="flex flex-wrap items-center gap-3">
            <Button
              id="install"
              variant="primary"
              disabled={!canInstall}
              onClick={() => void startFirmwareInstall()}
            >
              <Rocket class="w-4 h-4" />
              {t("firmware.installButton")}
            </Button>

            {prepared && (!online || !data) && (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={connectSelectedPort}
              >
                <PlugZap class="w-3.5 h-3.5" />
                {!online ? t("common.connect") : t("connection.connectData")}
              </Button>
            )}
          </div>

          <span id="install-hint" class="text-xs text-[var(--text-muted)]">
            {installHint}
          </span>
        </div>

        {/* Stage timeline during / after install */}
        {stages.length > 0 && (
          <div class="flex flex-wrap items-center gap-1.5">
            {stages.map((stage, index) => {
              const isLast = index === stages.length - 1;
              return (
                <Badge
                  key={`${stage}-${index}`}
                  tone={stage === "verified" ? "success" : isLast && busy ? "accent" : "neutral"}
                  dot={isLast && busy}
                  pulse={isLast && busy}
                >
                  {stageLabel(stage, t)}
                </Badge>
              );
            })}
          </div>
        )}

        {/* Install result */}
        {result && (
          <div
            id="install-result"
            class={`rounded-xl p-4 border flex flex-col gap-2.5 ${
              result.kind === "success"
                ? "border-emerald-300 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/30"
                : "border-rose-300 bg-rose-50 dark:border-rose-800 dark:bg-rose-950/35"
            }`}
          >
            {result.kind === "success" ? (
              <>
                <div class="flex items-center gap-2">
                  <CheckCircle2 class="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                  <h4 class="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                    {t("firmware.resultSuccessTitle")}
                  </h4>
                </div>
                <p class="text-xs text-emerald-900/90 dark:text-emerald-200/90">
                  {t("firmware.resultSuccessBody", {
                    project: result.outcome.info.projectName,
                    version: result.outcome.info.appVersion,
                  })}
                </p>
                <details class="pt-1">
                  <summary class="text-xs font-medium text-emerald-800 dark:text-emerald-300 cursor-pointer select-none">
                    {t("firmware.resultDetails")}
                  </summary>
                  <pre class="mt-2 p-3 rounded-lg bg-[var(--surface)] border border-[var(--border)] text-[11px] font-mono overflow-auto max-h-64 whitespace-pre-wrap break-all">
                    {toJson(result.outcome)}
                  </pre>
                </details>
              </>
            ) : (
              <>
                <div class="flex items-center gap-2">
                  <XCircle class="w-5 h-5 text-rose-600 dark:text-rose-400" />
                  <h4 class="text-sm font-semibold text-rose-900 dark:text-rose-200">
                    {t("firmware.resultFailedTitle")}
                  </h4>
                </div>
                <p class="text-xs text-rose-800 dark:text-rose-300 leading-relaxed break-words">
                  {describeError(result.error, t).text}
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
