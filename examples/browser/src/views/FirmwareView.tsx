import {
  Check,
  CheckCircle2,
  Copy,
  FileArchive,
  FolderOpen,
  KeyRound,
  PlugZap,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-preact";
import { useRef, useState } from "preact/hooks";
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
  usesWebUsb,
  deviceSnapshot,
  firmwareInspectError,
  firmwareResult,
  getInstallMethodBlocker,
  inspectFirmwareFiles,
  inspectIdeaReleaseFolder,
  installMethod,
  installStages,
  saveIdeaToNor,
  isBusy,
  preparedFirmware,
  selectedFirmwareFile,
  selectedIdeaReleaseFolder,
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
  ideas: {
    titleKey: "firmware.methodIdeasTitle",
    descKey: "firmware.methodIdeasDesc",
  },
  "idea-release": {
    titleKey: "firmware.methodIdeaReleaseTitle",
    descKey: "firmware.methodIdeaReleaseDesc",
    recommended: true,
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
  const { online, dataAvailable } = deviceSnapshot.value;
  const busy = isBusy.value;
  const fwFile = selectedFirmwareFile.value;
  const folderFiles = selectedIdeaReleaseFolder.value;
  const keyFile = selectedPublicKeyFile.value;
  const prepared = preparedFirmware.value;
  const inspectErr = firmwareInspectError.value;
  const selectedMethod = installMethod.value;
  const stages = installStages.value;
  const result = firmwareResult.value;

  const [dragTarget, setDragTarget] = useState<"fw" | "key" | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const methods = availableInstallMethods(prepared);
  const blocker = getInstallMethodBlocker(prepared, selectedMethod, t);
  const canInstall = !busy && !!prepared && online && dataAvailable && !blocker;

  const installHint = !prepared
    ? t("firmware.hintSelectFile")
    : !online
      ? t("firmware.hintConnectDevice")
      : !dataAvailable
        ? t("firmware.hintNeedData")
        : blocker ??
          (busy
            ? ""
            : t(
                selectedMethod === "idea-release"
                  ? "firmware.hintIdeaRelease"
                  : selectedMethod === "ideas"
                    ? "firmware.hintIdeas"
                    : "firmware.hintReady",
              ));

  const folderLabel = folderFiles?.length
    ? (() => {
        const first = folderFiles[0]!.webkitRelativePath;
        const name = first && first.includes("/") ? first.split("/")[0]! : "IDEA release";
        return t("firmware.folderSelected", { name, count: folderFiles.length });
      })()
    : null;

  const copyHash = (hash: string) => {
    void navigator.clipboard?.writeText(hash).then(() => {
      setCopiedSha(true);
      setTimeout(() => setCopiedSha(false), 1500);
    });
  };

  return (
    <section id="panel-firmware" class="flex flex-col gap-6 max-w-5xl">
      <p class="text-sm text-[var(--text-secondary)] max-w-2xl leading-relaxed">
        {t("firmware.subtitle")}
      </p>

      {/* Step 1: Package & optional public key */}
      <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div class="md:col-span-2 flex flex-col gap-2">
          <label
            class={`flex-1 flex items-start gap-3.5 p-5 rounded-xl border border-dashed transition-colors cursor-pointer bg-[var(--surface)] ${
              dragTarget === "fw"
                ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                : "border-[var(--border-strong)] hover:border-[var(--accent)]"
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
            <FileArchive class="w-5 h-5 text-[var(--accent)] shrink-0 mt-0.5" />
            <div class="min-w-0 flex-1">
              <div class="text-sm font-medium text-[var(--text)]">
                {t("firmware.dropFirmwareTitle")}
              </div>
              <div id="firmware-name" class="text-[13px] text-[var(--text-muted)] mt-1 break-all">
                {fwFile
                  ? `${fwFile.name} · ${formatBytes(fwFile.size)}`
                  : folderLabel ?? t("firmware.dropFirmwareHint")}
              </div>
            </div>
            <input
              id="firmware-file"
              type="file"
              accept=".irisfw,.bin,.zip"
              disabled={busy}
              onChange={event => {
                const file = (event.target as HTMLInputElement).files?.[0] ?? null;
                void inspectFirmwareFiles(file, keyFile);
              }}
              class="sr-only"
            />
          </label>

          <div class="flex items-center justify-end">
            <Button
              id="idea-release-folder-btn"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => folderInputRef.current?.click()}
            >
              <FolderOpen class="w-3.5 h-3.5" />
              {t("firmware.selectIdeaFolder")}
            </Button>
            <input
              id="idea-release-folder"
              ref={folderInputRef}
              type="file"
              multiple
              {...({ webkitdirectory: "" } as Record<string, unknown>)}
              disabled={busy}
              onChange={event => {
                const input = event.target as HTMLInputElement;
                if (input.files?.length) void inspectIdeaReleaseFolder(input.files, keyFile);
                input.value = "";
              }}
              class="sr-only"
            />
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <label
            class={`flex-1 flex items-start gap-3 p-5 rounded-xl border border-dashed transition-colors cursor-pointer bg-[var(--surface)] ${
              dragTarget === "key"
                ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                : "border-[var(--border-strong)] hover:border-[var(--accent)]"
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
            <KeyRound class="w-4 h-4 text-[var(--text-muted)] shrink-0 mt-0.5" />
            <div class="min-w-0 flex-1">
              <div class="text-sm font-medium text-[var(--text)]">
                {t("firmware.dropKeyTitle")}
              </div>
              <div id="key-name" class="text-[13px] text-[var(--text-muted)] mt-1 break-all">
                {keyFile ? keyFile.name : t("firmware.dropKeyHint")}
              </div>
            </div>
            <input
              id="public-key"
              type="file"
              accept=".pem,.json"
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

      {/* Step 2: Preflight inspection result */}
      {inspectErr !== null && (
        <div
          id="firmware-summary"
          class="rounded-xl p-4 border border-rose-500/35 bg-rose-500/8 flex items-start gap-3"
        >
          <XCircle class="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
          <div class="min-w-0 space-y-1">
            <h4 class="text-sm font-semibold text-rose-800 dark:text-rose-200">
              {t("firmware.preflightFailed")}
            </h4>
            <p class="text-[13px] text-rose-700 dark:text-rose-300 leading-relaxed break-words">
              {describeError(inspectErr, t, usesWebUsb.value ? "webusb" : "webserial").text}
            </p>
          </div>
        </div>
      )}

      {prepared && (
        <div
          id="firmware-summary"
          class="workbench-surface rounded-xl overflow-hidden flex flex-col"
        >
          <div class="px-5 py-3.5 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <CheckCircle2 class="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <h4 class="text-sm font-semibold text-[var(--text)]">
                {prepared.kind === "bundle"
                  ? t("firmware.bundlePassed")
                  : prepared.kind === "idea-release"
                    ? t("firmware.ideaReleasePassed")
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
            {prepared.kind === "idea-release" && (
              <Badge tone={prepared.pkg.signatureVerified ? "success" : "neutral"}>
                {prepared.pkg.signatureVerified ? (
                  <ShieldCheck class="w-3.5 h-3.5" />
                ) : (
                  <ShieldAlert class="w-3.5 h-3.5" />
                )}
                {prepared.pkg.signatureVerified
                  ? t("firmware.sigVerifiedP384")
                  : t("firmware.sigDeviceVerify")}
              </Badge>
            )}
          </div>

          <div class="p-5 flex flex-col gap-5">
            {prepared.kind === "bundle" ? (
              <>
                <dl class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3.5 text-[13px]">
                  <div>
                    <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldType")}</dt>
                    <dd class="font-medium mt-0.5 text-[var(--text)]">
                      {t("firmware.fieldBundleType")}
                    </dd>
                  </div>
                  <div>
                    <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldRelease")}</dt>
                    <dd class="font-medium mt-0.5 text-[var(--text)]">
                      {prepared.bundle.release ?? t("firmware.fieldUnlabeled")}
                    </dd>
                  </div>
                  <div>
                    <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldTarget")}</dt>
                    <dd class="font-medium mt-0.5 text-[var(--text)]">
                      {t("firmware.fieldFlash", {
                        chip: CHIP_TARGETS[prepared.bundle.chipId] ?? String(prepared.bundle.chipId),
                        size: formatBytes(prepared.bundle.flashSize),
                      })}
                    </dd>
                  </div>
                  {prepared.bundle.minimumRecoveryVersion && (
                    <div>
                      <dt class="text-xs text-[var(--text-muted)]">
                        {t("firmware.fieldMinRecovery")}
                      </dt>
                      <dd class="font-mono mt-0.5 text-[var(--text)]">
                        {prepared.bundle.minimumRecoveryVersion}
                      </dd>
                    </div>
                  )}
                  <div class="sm:col-span-2 lg:col-span-3">
                    <dt class="text-xs text-[var(--text-muted)]">
                      {t("firmware.fieldManifestSha")}
                    </dt>
                    <dd class="mt-0.5 flex items-center gap-2">
                      <span class="font-mono text-xs break-all text-[var(--text-secondary)]">
                        {prepared.bundle.manifestSha256}
                      </span>
                      <button
                        type="button"
                        aria-label={t("common.copy")}
                        onClick={() => copyHash(prepared.bundle.manifestSha256)}
                        class="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] shrink-0 cursor-pointer"
                      >
                        {copiedSha ? (
                          <Check class="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy class="w-3.5 h-3.5" />
                        )}
                      </button>
                    </dd>
                  </div>
                </dl>

                <div class="overflow-x-auto border-t border-[var(--border)] -mx-5 px-5 pt-4">
                  <table class="w-full text-[13px] border-collapse">
                    <thead>
                      <tr class="border-b border-[var(--border)] text-left text-xs font-medium text-[var(--text-muted)]">
                        <th class="py-2 pr-4">{t("firmware.compKind")}</th>
                        <th class="py-2 pr-4">{t("firmware.compFile")}</th>
                        <th class="py-2 pr-4">{t("firmware.compOffset")}</th>
                        <th class="py-2 pr-4">{t("firmware.compSize")}</th>
                        <th class="py-2">{t("firmware.compFirmware")}</th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-[var(--border)]">
                      {prepared.bundle.components.map(c => (
                        <tr key={`${c.kind}-${c.filename}`}>
                          <td class="py-2.5 pr-4 font-medium">{componentKindLabel(c.kind, t)}</td>
                          <td class="py-2.5 pr-4 font-mono text-xs">{c.filename}</td>
                          <td class="py-2.5 pr-4 font-mono text-xs">
                            0x{c.targetOffset.toString(16)}
                          </td>
                          <td class="py-2.5 pr-4 font-mono tabular-nums text-xs">
                            {formatBytes(c.size)}
                          </td>
                          <td class="py-2.5 text-[var(--text-secondary)]">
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
            ) : prepared.kind === "idea-release" ? (
              <>
                <dl class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3.5 text-[13px]">
                  <div>
                    <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldType")}</dt>
                    <dd class="font-medium mt-0.5 text-[var(--text)]">
                      {t("firmware.fieldIdeaReleaseType")}
                    </dd>
                  </div>
                  <div>
                    <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldIdeaCode")}</dt>
                    <dd class="font-mono font-semibold mt-0.5 text-[var(--text)]">
                      {prepared.pkg.code}
                    </dd>
                  </div>
                  <div>
                    <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldRelease")}</dt>
                    <dd class="font-medium mt-0.5 text-[var(--text)]">
                      {prepared.pkg.release}
                    </dd>
                  </div>
                  <div>
                    <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldTarget")}</dt>
                    <dd class="font-medium mt-0.5 text-[var(--text)]">
                      {t("firmware.fieldFlash", {
                        chip: CHIP_TARGETS[prepared.pkg.chipId] ?? String(prepared.pkg.chipId),
                        size: formatBytes(prepared.pkg.flashSize),
                      })}
                    </dd>
                  </div>
                  <div>
                    <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldIdeaAppId")}</dt>
                    <dd class="font-mono text-xs mt-0.5 break-all text-[var(--text)]">
                      {prepared.pkg.applicationId}
                    </dd>
                  </div>
                  <div>
                    <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldSigningKey")}</dt>
                    <dd class="font-mono text-xs mt-0.5 break-all text-[var(--text)]">
                      {prepared.pkg.signature.keyId}
                    </dd>
                  </div>
                  {prepared.pkg.author && (
                    <div>
                      <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldAuthor")}</dt>
                      <dd class="font-medium mt-0.5 text-[var(--text)]">
                        {prepared.pkg.author}
                      </dd>
                    </div>
                  )}
                  {prepared.pkg.minimumRecoveryVersion && (
                    <div>
                      <dt class="text-xs text-[var(--text-muted)]">
                        {t("firmware.fieldMinRecovery")}
                      </dt>
                      <dd class="font-mono mt-0.5 text-[var(--text)]">
                        {prepared.pkg.minimumRecoveryVersion}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldDisplayAssets")}</dt>
                    <dd class="font-medium mt-0.5 text-[var(--text)]">
                      {t("firmware.displayAssetsCount", { count: prepared.pkg.displayFiles.length })}
                    </dd>
                  </div>
                  <div class="sm:col-span-2 lg:col-span-3">
                    <dt class="text-xs text-[var(--text-muted)]">
                      {t("firmware.fieldManifestSha")}
                    </dt>
                    <dd class="mt-0.5 flex items-center gap-2">
                      <span class="font-mono text-xs break-all text-[var(--text-secondary)]">
                        {prepared.pkg.firmwareManifestSha256}
                      </span>
                      <button
                        type="button"
                        aria-label={t("common.copy")}
                        onClick={() => copyHash(prepared.pkg.firmwareManifestSha256)}
                        class="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] shrink-0 cursor-pointer"
                      >
                        {copiedSha ? (
                          <Check class="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy class="w-3.5 h-3.5" />
                        )}
                      </button>
                    </dd>
                  </div>
                </dl>

                <div class="overflow-x-auto border-t border-[var(--border)] -mx-5 px-5 pt-4">
                  <table class="w-full text-[13px] border-collapse">
                    <thead>
                      <tr class="border-b border-[var(--border)] text-left text-xs font-medium text-[var(--text-muted)]">
                        <th class="py-2 pr-4">{t("firmware.compKind")}</th>
                        <th class="py-2 pr-4">{t("firmware.compFile")}</th>
                        <th class="py-2 pr-4">{t("firmware.compOffset")}</th>
                        <th class="py-2 pr-4">{t("firmware.compSize")}</th>
                        <th class="py-2">{t("firmware.compFirmware")}</th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-[var(--border)]">
                      {prepared.pkg.components.map(c => (
                        <tr key={`${c.kind}-${c.filename}`}>
                          <td class="py-2.5 pr-4 font-medium">{componentKindLabel(c.kind, t)}</td>
                          <td class="py-2.5 pr-4 font-mono text-xs">{c.filename}</td>
                          <td class="py-2.5 pr-4 font-mono text-xs">
                            0x{c.targetOffset.toString(16)}
                          </td>
                          <td class="py-2.5 pr-4 font-mono tabular-nums text-xs">
                            {formatBytes(c.size)}
                          </td>
                          <td class="py-2.5 text-[var(--text-secondary)]">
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
              <dl class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3.5 text-[13px]">
                <div>
                  <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldType")}</dt>
                  <dd class="font-medium mt-0.5">{t("firmware.fieldImageType")}</dd>
                </div>
                <div>
                  <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldProject")}</dt>
                  <dd class="font-medium mt-0.5">{prepared.image.projectName}</dd>
                </div>
                <div>
                  <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldVersion")}</dt>
                  <dd class="font-mono mt-0.5">{prepared.image.version}</dd>
                </div>
                <div>
                  <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldTarget")}</dt>
                  <dd class="font-medium mt-0.5">
                    {CHIP_TARGETS[prepared.image.chipId] ?? String(prepared.image.chipId)}
                  </dd>
                </div>
                <div>
                  <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldSize")}</dt>
                  <dd class="font-mono tabular-nums mt-0.5">{formatBytes(prepared.file.size)}</dd>
                </div>
                <div class="sm:col-span-2 lg:col-span-3">
                  <dt class="text-xs text-[var(--text-muted)]">{t("firmware.fieldElfSha")}</dt>
                  <dd class="font-mono text-xs mt-0.5 break-all text-[var(--text-secondary)]">
                    {prepared.image.elfSha256.length === 64 && !/^0+$/.test(prepared.image.elfSha256)
                      ? prepared.image.elfSha256
                      : t("firmware.elfShaMissing")}
                  </dd>
                </div>
              </dl>
            )}
          </div>
        </div>
      )}

      {/* Step 3: Method choice */}
      {prepared && methods.length > 0 && (
        <fieldset id="install-methods" class="flex flex-col gap-3 border-0 p-0 m-0">
          <legend class="text-sm font-semibold text-[var(--text)] mb-1">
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
                  class={`flex items-start gap-3 p-4 rounded-xl border transition-colors cursor-pointer bg-[var(--surface)] ${
                    checked
                      ? "border-[var(--accent)] ring-1 ring-[var(--accent)]/25"
                      : "border-[var(--border)] hover:border-[var(--border-strong)]"
                  } ${busy ? "opacity-60 cursor-not-allowed" : ""}`}
                >
                  <input
                    type="radio"
                    name="install-method"
                    value={method}
                    checked={checked}
                    disabled={busy}
                    onChange={() => {
                      if (installMethod.value !== method) saveIdeaToNor.value = false;
                      installMethod.value = method;
                    }}
                    class="mt-1 accent-[var(--accent)]"
                  />
                  <span class="flex flex-col gap-1 min-w-0">
                    <span class="flex items-center gap-2 flex-wrap">
                      <strong class="text-sm font-medium text-[var(--text)]">
                        {t(meta.titleKey)}
                      </strong>
                      {meta.recommended && (
                        <span class="text-[11px] font-medium text-[var(--accent)]">
                          {t("common.recommended")}
                        </span>
                      )}
                    </span>
                    <small class="text-[13px] text-[var(--text-secondary)] leading-relaxed">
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
          {(selectedMethod === "ideas" || selectedMethod === "idea-release") && (
            <label class="flex items-start gap-3 text-sm text-[var(--text-secondary)] cursor-pointer">
              <input type="checkbox" class="mt-1 accent-[var(--accent)]" disabled={busy}
                checked={saveIdeaToNor.value} onChange={event => (saveIdeaToNor.value = event.currentTarget.checked)} />
              <span>{t("firmware.ideaInstallNor")}</span>
            </label>
          )}
        </fieldset>
      )}

      {/* Action footer */}
      <div class="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[var(--border)]">
        <div class="flex flex-wrap items-center gap-2.5">
          <Button
            id="install"
            variant="primary"
            size="lg"
            disabled={!canInstall}
            onClick={() => void startFirmwareInstall()}
          >
            <Rocket class="w-4 h-4" />
            {t(
              selectedMethod === "idea-release"
                ? "firmware.importIdeaReleaseButton"
                : selectedMethod === "ideas"
                  ? "firmware.saveIdeaButton"
                  : "firmware.installButton",
            )}
          </Button>

          {prepared && (!online || !dataAvailable) && (
            <Button
              variant="secondary"
              size="lg"
              disabled={busy}
              onClick={connectSelectedPort}
            >
              <PlugZap class="w-4 h-4" />
              {!online ? t(usesWebUsb.value ? "connection.connectAny" : "common.connect") : t("connection.connectData")}
            </Button>
          )}
        </div>

        <span id="install-hint" class="text-[13px] text-[var(--text-muted)]">
          {installHint}
        </span>
      </div>

      {/* Stage progress trail */}
      {stages.length > 0 && (
        <div class="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
          {stages.map((stage, index) => (
            <Badge
              key={`${stage}-${index}`}
              tone={
                stage === "verified"
                  ? "success"
                  : index === stages.length - 1 && busy
                    ? "accent"
                    : "neutral"
              }
            >
              {stageLabel(stage, t)}
            </Badge>
          ))}
        </div>
      )}

      {/* Outcome */}
      {result && (
        <div
          id="install-result"
          class={`rounded-xl p-4 border flex flex-col gap-2.5 ${
            result.kind === "success"
              ? "border-emerald-500/35 bg-emerald-500/8"
              : "border-rose-500/35 bg-rose-500/8"
          }`}
        >
          {result.kind === "success" ? (
            <>
              <div class="flex items-center gap-2">
                <CheckCircle2 class="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <h4 class="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                  {t(
                    result.method === "idea-release"
                      ? "firmware.resultIdeaReleaseTitle"
                      : result.method === "ideas"
                        ? "firmware.resultIdeasTitle"
                        : "firmware.resultSuccessTitle",
                  )}
                </h4>
              </div>
              <p class="text-[13px] text-[var(--text-secondary)]">
                {result.method === "idea-release"
                  ? t(
                      result.installedNor
                        ? "firmware.resultIdeaReleaseNorBody"
                        : "firmware.resultIdeaReleaseBody",
                      { code: result.ideaCode ?? "" },
                    )
                  : result.method === "ideas"
                    ? t(result.installedNor ? "firmware.resultIdeasNorBody" : "firmware.resultIdeasBody")
                    : t("firmware.resultSuccessBody", {
                        project: result.outcome.info.projectName,
                        version: result.outcome.info.appVersion,
                      })}
              </p>
              <details class="pt-1">
                <summary class="text-xs font-medium text-[var(--text-secondary)] cursor-pointer select-none">
                  {t("firmware.resultDetails")}
                </summary>
                <pre class="mt-2 p-3 rounded-lg workbench-surface text-xs font-mono overflow-auto max-h-64 whitespace-pre-wrap break-all">
                  {toJson(result.outcome)}
                </pre>
              </details>
            </>
          ) : (
            <>
              <div class="flex items-center gap-2">
                <XCircle class="w-4 h-4 text-rose-600 dark:text-rose-400" />
                <h4 class="text-sm font-semibold text-rose-900 dark:text-rose-200">
                  {t("firmware.resultFailedTitle")}
                </h4>
              </div>
              <p class="text-[13px] text-rose-800 dark:text-rose-300 leading-relaxed break-words">
                {describeError(result.error, t, usesWebUsb.value ? "webusb" : "webserial").text}
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
