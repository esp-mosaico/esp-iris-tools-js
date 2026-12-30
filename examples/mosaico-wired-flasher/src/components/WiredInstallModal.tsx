import { AlertCircle, Check, ChevronRight, CircleCheck, ExternalLink, Plug, Wifi, X } from "lucide-preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import {
  WiredFlasherError,
  WiredFlashSession,
  type HostPlatform,
  type InstallProgress,
  type InstallStage,
  type PreparedIdeaPackage,
  type WiredFlashLogEntry,
} from "@esp-iris-tools/mosaico-wired-flasher";
import { useI18n } from "../i18n";
import { mapErrorState } from "../lib/format-error";
import { VibeModeGuideIllustration } from "./Illustrations";
import { ProjectIcon } from "./ProjectIcon";

type ModalStep = "connect" | "confirm" | "installing" | "done" | "error";
type UiInstallStage = "preparing" | InstallStage;

interface UiProgress {
  readonly stage: UiInstallStage;
  readonly percent: number;
}

interface RawErrorState {
  readonly error: unknown;
  readonly fallbackKey: "errors.connectFailed" | "errors.installFailed";
}

interface WiredInstallModalProps {
  pkg: PreparedIdeaPackage;
  hostPlatform: HostPlatform;
  onClose: () => void;
}

const MAX_LOG_ENTRIES = 500;

function formatLogTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function WiredInstallModal({ pkg, hostPlatform, onClose }: WiredInstallModalProps) {
  const { locale, t } = useI18n();
  const [step, setStep] = useState<ModalStep>("connect");
  const [probing, setProbing] = useState(false);
  const [progress, setProgress] = useState<UiProgress>({
    stage: "preparing",
    percent: 0,
  });
  const [rawError, setRawError] = useState<RawErrorState | null>(null);
  const [logs, setLogs] = useState<WiredFlashLogEntry[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [showManualUpdateDialog, setShowManualUpdateDialog] = useState(false);

  const logContainerRef = useRef<HTMLDivElement | null>(null);
  const sessionRef = useRef<WiredFlashSession | null>(null);

  if (!sessionRef.current) {
    sessionRef.current = new WiredFlashSession({
      mirrorToConsole: true,
      onLog: entry => {
        setLogs(prev => {
          const next = [...prev, entry];
          return next.length > MAX_LOG_ENTRIES ? next.slice(next.length - MAX_LOG_ENTRIES) : next;
        });
      },
    });
  }

  useEffect(() => {
    const session = sessionRef.current;
    return () => {
      if (session) {
        void session.disconnect();
      }
    };
  }, []);

  useEffect(() => {
    if (showLogs && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs, showLogs]);

  const handleClose = useCallback(async () => {
    if (step === "installing") return;
    try {
      await sessionRef.current?.disconnect();
    } catch {
      // Ignore disconnect errors on close
    }
    onClose();
  }, [onClose, step]);

  const handleSelectDevice = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || probing) return;

    let port: SerialPort;
    try {
      port = await session.requestPort();
    } catch (err) {
      if (err instanceof WiredFlasherError && err.code === "USER_CANCELLED") {
        return;
      }
      await session.disconnect().catch(() => {});
      setRawError({ error: err, fallbackKey: "errors.connectFailed" });
      setStep("error");
      return;
    }

    setProbing(true);
    try {
      await session.probeAndConnect(port, {
        requireSignedRelease: pkg.kind === "idea-release",
      });
      setRawError(null);
      setStep("confirm");
    } catch (err) {
      await session.disconnect().catch(() => {});
      setRawError({ error: err, fallbackKey: "errors.connectFailed" });
      setStep("error");
    } finally {
      setProbing(false);
    }
  }, [pkg.kind, probing]);

  const handleDisconnectAndReturn = useCallback(async () => {
    await sessionRef.current?.disconnect().catch(() => {});
    setRawError(null);
    setStep("connect");
  }, []);

  const handleStartInstall = useCallback(async () => {
    const session = sessionRef.current;
    if (!session) return;

    setRawError(null);
    setProgress({ stage: "preparing", percent: 0 });
    setStep("installing");

    try {
      await session.install(pkg, {
        onProgress: (next: InstallProgress) => {
          setProgress({ stage: next.stage, percent: next.percent });
        },
      });
      await session.disconnect().catch(() => {});
      setStep("done");
    } catch (err) {
      await session.disconnect().catch(() => {});
      setRawError({ error: err, fallbackKey: "errors.installFailed" });
      setStep("error");
    }
  }, [pkg]);

  const pkgDisplayName = pkg.localizedNames?.[locale] ?? pkg.name;
  const activeStepNumber = step === "connect" || step === "error" ? 1 : step === "done" ? 3 : 2;
  const clampedPercent = Math.max(0, Math.min(100, Math.round(progress.percent)));
  const errorState = rawError ? mapErrorState(rawError.error, t(rawError.fallbackKey), t) : null;

  const steps = [
    { number: 1, title: t("modal.step1Title"), subtitle: t("modal.step1Subtitle") },
    { number: 2, title: t("modal.step2Title"), subtitle: t("modal.step2Subtitle") },
    { number: 3, title: t("modal.step3Title"), subtitle: t("modal.step3Subtitle") },
  ] as const;

  return (
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t("modal.ariaLabel")}
    >
      <div class="w-full max-w-[960px] min-h-[580px] bg-white rounded-2xl shadow-2xl overflow-hidden flex flex-col">
        {/* Top Header Bar */}
        <div class="h-[56px] shrink-0 border-b border-[#EFEFEF] px-6 flex items-center justify-between bg-white">
          <div class="flex items-stretch h-full gap-7">
            <button
              type="button"
              disabled
              class="inline-flex items-center gap-2 text-[14px] font-medium text-[#8C8C8C] cursor-not-allowed select-none opacity-80"
            >
              <Wifi class="w-4 h-4" />
              <span>{t("modal.wirelessTab")}</span>
            </button>
            <button
              type="button"
              class="relative inline-flex items-center gap-2 text-[14px] font-medium text-[#FF4D00] cursor-default"
            >
              <Plug class="w-4 h-4" />
              <span>{t("modal.wiredTab")}</span>
              <span class="absolute left-0 right-0 bottom-0 h-[2.5px] rounded-full bg-[#FF4D00]" />
            </button>
          </div>

          <button
            type="button"
            disabled={step === "installing"}
            onClick={() => void handleClose()}
            aria-label={t("modal.close")}
            class="w-8 h-8 rounded-full bg-[#F5F5F7] hover:bg-[#EAECEF] disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center text-[#666666] transition-colors cursor-pointer"
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div class="flex flex-1 min-h-0">
          {/* Left Sidebar */}
          <aside class="w-[244px] shrink-0 bg-[#FAFAFA] border-r border-[#F0F0F0] p-6 flex flex-col">
            {/* Project Card */}
            <div class="flex items-center gap-3.5 mb-7">
              <ProjectIcon iconBytes={pkg.iconBytes} name={pkgDisplayName} size="sm" />
              <div class="min-w-0">
                <div class="text-[15px] font-semibold text-[#1A1A1A] leading-snug truncate" title={pkgDisplayName}>
                  {pkgDisplayName}
                </div>
                {pkg.author && (
                  <div class="text-[12px] text-[#8C8C8C] mt-0.5 truncate" title={pkg.author}>
                    {t("app.byAuthor", { author: pkg.author })}
                  </div>
                )}
                <div class="text-[16px] font-bold text-[#FF4D00] tracking-wide mt-0.5 tabular-nums">{pkg.ideaCode}</div>
              </div>
            </div>

            {/* 3-Step Vertical Stepper */}
            <nav class="flex flex-col gap-2" aria-label={t("modal.stepsAriaLabel")}>
              {steps.map(item => {
                const isCompleted = item.number < activeStepNumber;
                const isActive = item.number === activeStepNumber;

                return (
                  <div
                    key={item.number}
                    class={`flex items-center gap-3 rounded-xl px-3.5 py-3.5 transition-colors ${
                      isActive ? "bg-[#F0F1F4]" : ""
                    }`}
                  >
                    <div
                      class={`w-7 h-7 rounded-full flex items-center justify-center text-[13px] font-semibold shrink-0 ${
                        isActive ? "bg-[#333333] text-white" : "bg-[#EFEFF2] text-[#8C8C8C]"
                      }`}
                    >
                      {isCompleted ? <Check class="w-3.5 h-3.5 stroke-[2.5]" /> : item.number}
                    </div>
                    <div class="min-w-0">
                      <div
                        class={`text-[14px] font-medium leading-snug ${isActive ? "text-[#1A1A1A]" : "text-[#8C8C8C]"}`}
                      >
                        {item.title}
                      </div>
                      <div class={`text-[12px] mt-0.5 ${isActive ? "text-[#666666]" : "text-[#A0A4AB]"}`}>
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                );
              })}
            </nav>
          </aside>

          {/* Right Content Area */}
          <main class="flex-1 bg-white px-9 py-7 flex flex-col min-w-0">
            {/* Step 1: Connect */}
            {step === "connect" && (
              <div class="flex flex-col flex-1">
                <h2 class="text-[20px] font-semibold text-[#1A1A1A] leading-snug">{t("modal.connectHeading")}</h2>
                <p class="text-[13px] text-[#8C8C8C] mt-1.5">{t("modal.connectHint")}</p>

                <div class="mt-5 rounded-xl bg-[#F5F6F8] h-[220px] flex items-center justify-center overflow-hidden">
                  <VibeModeGuideIllustration />
                </div>

                <div class="mt-3.5">
                  <button
                    type="button"
                    disabled={probing}
                    onClick={() => setShowManualUpdateDialog(true)}
                    class="text-[13px] text-[#FF4D00] underline underline-offset-4 hover:text-[#E04300] disabled:opacity-50 cursor-pointer"
                  >
                    {t("modal.cannotEnterVibe")}
                  </button>
                </div>

                <h3 class="mt-auto pt-5 text-[18px] font-semibold text-[#1A1A1A]">{t("modal.selectDeviceHeading")}</h3>

                <div class="mt-3 flex items-center gap-4">
                  <div class="flex-1 bg-[#FFF8E6] rounded-xl px-4 py-3 flex items-center gap-3 min-h-[52px]">
                    <span
                      class="w-5 h-5 rounded-full bg-[#D99B26] text-white flex items-center justify-center text-[12px] font-bold shrink-0"
                      aria-hidden="true"
                    >
                      !
                    </span>
                    <div class="text-[12.5px] leading-relaxed text-[#4A4A4A]">
                      {hostPlatform === "windows" ? (
                        <>
                          {t("modal.windowsHintPrefix")}{" "}
                          <span class="text-[#E84C1C] font-semibold">{t("modal.windowsHintHighlight")}</span>
                        </>
                      ) : (
                        <>
                          {t("modal.unixHintPrefix")}{" "}
                          <span class="text-[#E84C1C] font-semibold">{t("modal.unixHintHighlight")}</span>
                          {t("modal.unixHintSuffix")}
                        </>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={probing}
                    onClick={() => void handleSelectDevice()}
                    class="shrink-0 min-w-[148px] h-[44px] px-6 rounded-xl bg-[#FF4D00] hover:bg-[#E64500] disabled:bg-[#FFAA80] text-white text-[14px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer disabled:cursor-not-allowed"
                  >
                    <span>{probing ? t("modal.connecting") : t("modal.selectDevice")}</span>
                    {!probing && <ChevronRight class="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            {/* Step 2: Confirm */}
            {step === "confirm" && (
              <div class="flex flex-col flex-1">
                <h2 class="text-[22px] font-semibold text-[#1A1A1A] leading-snug">{t("modal.confirmHeading")}</h2>
                <p class="text-[13px] text-[#8C8C8C] mt-1.5">{t("modal.confirmSubtitle", { name: pkgDisplayName })}</p>

                <div class="mt-6 rounded-2xl bg-[#F7F8FA] px-7 py-6 grid grid-cols-2 items-center">
                  <div class="flex items-center gap-4 pr-6 border-r border-[#E8EAED] min-w-0">
                    <ProjectIcon iconBytes={pkg.iconBytes} name={pkgDisplayName} size="md" />
                    <div class="min-w-0">
                      <div class="text-[17px] font-semibold text-[#1A1A1A] truncate" title={pkgDisplayName}>
                        {pkgDisplayName}
                      </div>
                      {pkg.author && (
                        <div class="text-[12.5px] text-[#8C8C8C] mt-0.5 truncate" title={pkg.author}>
                          {t("app.byAuthor", { author: pkg.author })}
                        </div>
                      )}
                      <div class="text-[17px] font-bold text-[#FF4D00] mt-1 tabular-nums">{pkg.ideaCode}</div>
                    </div>
                  </div>

                  <div class="pl-8 flex flex-col justify-center">
                    <div class="text-[12px] text-[#8C8C8C]">{t("modal.targetDevice")}</div>
                    <div class="text-[18px] font-semibold text-[#1A1A1A] mt-0.5">ESP-Mosaico</div>
                    <div class="flex items-center gap-1.5 mt-2 text-[12.5px] text-[#666666]">
                      <CircleCheck class="w-4 h-4 text-[#16B554]" />
                      <span>{t("modal.usbConnected")}</span>
                    </div>
                  </div>
                </div>

                <div class="mt-6 rounded-xl bg-[#FFF8E6] px-5 py-4 flex items-start gap-3">
                  <span
                    class="w-5 h-5 mt-0.5 rounded-full bg-[#D99B26] text-white flex items-center justify-center text-[12px] font-bold shrink-0"
                    aria-hidden="true"
                  >
                    !
                  </span>
                  <div class="text-[12.5px] leading-relaxed">
                    <div class="font-semibold text-[#4A3B18]">{t("modal.warningTitle")}</div>
                    <div class="text-[#6B5A32] mt-1">{t("modal.warningBody")}</div>
                  </div>
                </div>

                <div class="mt-auto pt-8 flex items-center justify-end gap-3.5">
                  <button
                    type="button"
                    onClick={() => void handleDisconnectAndReturn()}
                    class="h-[44px] min-w-[144px] px-6 rounded-xl border border-[#D9DCE0] bg-white hover:bg-[#F7F8FA] text-[#333333] text-[14px] font-medium transition-colors cursor-pointer"
                  >
                    {t("modal.disconnectAndBack")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStartInstall()}
                    class="h-[44px] min-w-[144px] px-6 rounded-xl bg-[#FF4D00] hover:bg-[#E64500] text-white text-[14px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  >
                    <span>{t("modal.startInstall")}</span>
                    <ChevronRight class="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {/* Step 2: Installing */}
            {step === "installing" && (
              <div class="flex flex-col flex-1">
                <h2 class="text-[22px] font-semibold text-[#1A1A1A] leading-snug">
                  {t("modal.installingHeading", { name: pkgDisplayName })}
                </h2>
                <p class="text-[13px] text-[#8C8C8C] mt-1.5">{t("modal.installingSubtitle")}</p>

                <div class="mt-14">
                  <div class="flex items-center justify-between mb-2.5">
                    <span class="text-[14px] text-[#333333]">{t(`progress.${progress.stage}`)}</span>
                    <span class="text-[14px] font-bold text-[#FF4D00] tabular-nums">{clampedPercent}%</span>
                  </div>

                  <div class="w-full h-3 rounded-full bg-[#E8EAED] overflow-hidden">
                    <div
                      class="h-full rounded-full bg-[#FF4D00] transition-all duration-200"
                      style={{ width: `${clampedPercent}%` }}
                    />
                  </div>

                  <div class="mt-3 flex items-center justify-between">
                    <span class="text-[12.5px] text-[#8C8C8C]">
                      {t("modal.targetDeviceLabel", { device: "ESP-Mosaico" })}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowLogs(prev => !prev)}
                      class="text-[12px] text-[#999999] hover:text-[#666666] cursor-pointer"
                    >
                      {showLogs ? t("modal.hideLogs") : t("modal.showLogs")}
                    </button>
                  </div>

                  {showLogs && (
                    <div
                      ref={logContainerRef}
                      class="mt-3 rounded-xl bg-[#181B20] text-[#D8DEE9] font-mono text-[11px] leading-relaxed p-3 max-h-[140px] overflow-y-auto"
                    >
                      {logs.length === 0 ? (
                        <div class="text-[#7D8590]">{t("modal.noLogs")}</div>
                      ) : (
                        logs.map((entry, idx) => (
                          <div
                            key={`${entry.timestamp}-${idx}`}
                            class={
                              entry.level === "error"
                                ? "text-[#F87171]"
                                : entry.level === "warn"
                                  ? "text-[#FBBF24]"
                                  : "text-[#D8DEE9]"
                            }
                          >
                            <span class="text-[#6B7280] mr-2">[{formatLogTime(entry.timestamp)}]</span>
                            <span>{entry.message}</span>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                <div class="mt-auto pt-8 flex items-center justify-end">
                  <button
                    type="button"
                    disabled
                    class="h-[44px] min-w-[164px] px-6 rounded-xl bg-[#FFAA80] text-white text-[14px] font-medium cursor-not-allowed"
                  >
                    {t("modal.installingButton")}
                  </button>
                </div>
              </div>
            )}

            {/* Step 3: Done */}
            {step === "done" && (
              <div class="flex flex-col flex-1">
                <div class="flex-1 flex items-center justify-center">
                  <div class="flex items-center gap-5">
                    <div class="w-16 h-16 rounded-full border-[4px] border-[#16B554] flex items-center justify-center text-[#16B554] shrink-0">
                      <Check class="w-9 h-9 stroke-[2.8]" />
                    </div>
                    <div>
                      <div class="text-[22px] font-semibold text-[#1A1A1A]">{t("modal.doneTitle")}</div>
                      <div class="text-[13.5px] text-[#8C8C8C] mt-1">
                        {t("modal.doneSubtitle", { name: pkgDisplayName })}
                      </div>
                    </div>
                  </div>
                </div>

                <div class="mt-auto pt-4 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => void handleClose()}
                    class="h-[44px] min-w-[144px] px-6 rounded-xl bg-[#FF4D00] hover:bg-[#E64500] text-white text-[14px] font-medium transition-colors cursor-pointer"
                  >
                    {t("modal.doneButton")}
                  </button>
                </div>
              </div>
            )}

            {/* Error View */}
            {step === "error" && errorState && (
              <div class="flex flex-col flex-1">
                <div class="flex-1 flex flex-col items-center justify-center text-center px-6">
                  <div class="w-14 h-14 rounded-full bg-[#FEF2F2] text-[#DC2626] flex items-center justify-center mb-4">
                    <AlertCircle class="w-8 h-8" />
                  </div>
                  <div class="text-[20px] font-semibold text-[#1A1A1A]">{errorState.title}</div>
                  <div class="text-[13.5px] text-[#666666] mt-2 max-w-[440px]">{errorState.message}</div>
                  {errorState.detail && (
                    <div class="mt-3 rounded-xl bg-[#F5F6F8] px-4 py-2.5 text-[13px] text-[#333333] max-w-[460px]">
                      {errorState.detail}
                    </div>
                  )}

                  {logs.length > 0 && (
                    <div class="mt-5 w-full max-w-[480px] text-left">
                      <div class="flex justify-center">
                        <button
                          type="button"
                          onClick={() => setShowLogs(prev => !prev)}
                          class="text-[12px] text-[#999999] hover:text-[#666666] cursor-pointer"
                        >
                          {showLogs ? t("modal.hideLogs") : t("modal.showLogs")}
                        </button>
                      </div>
                      {showLogs && (
                        <div
                          ref={logContainerRef}
                          class="mt-2.5 rounded-xl bg-[#181B20] text-[#D8DEE9] font-mono text-[11px] leading-relaxed p-3 max-h-[140px] overflow-y-auto"
                        >
                          {logs.map((entry, idx) => (
                            <div
                              key={`${entry.timestamp}-${idx}`}
                              class={
                                entry.level === "error"
                                  ? "text-[#F87171]"
                                  : entry.level === "warn"
                                    ? "text-[#FBBF24]"
                                    : "text-[#D8DEE9]"
                              }
                            >
                              <span class="text-[#6B7280] mr-2">[{formatLogTime(entry.timestamp)}]</span>
                              <span>{entry.message}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div class="mt-auto pt-4 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => void handleDisconnectAndReturn()}
                    class="h-[44px] min-w-[144px] px-6 rounded-xl bg-[#FF4D00] hover:bg-[#E64500] text-white text-[14px] font-medium transition-colors cursor-pointer"
                  >
                    {t("modal.backButton")}
                  </button>
                </div>
              </div>
            )}
          </main>
        </div>
      </div>

      {/* Manual Firmware Update Prompt Dialog */}
      {showManualUpdateDialog && (
        <div
          class="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={t("modal.manualUpdateAriaLabel")}
          onClick={event => {
            if (event.target === event.currentTarget) {
              setShowManualUpdateDialog(false);
            }
          }}
        >
          <div class="w-full max-w-[380px] rounded-2xl bg-white p-6 shadow-2xl">
            <div class="flex items-center justify-between">
              <div class="text-[16px] font-semibold text-[#1A1A1A]">{t("modal.manualUpdateTitle")}</div>
              <button
                type="button"
                onClick={() => setShowManualUpdateDialog(false)}
                aria-label={t("modal.close")}
                class="w-7 h-7 rounded-full bg-[#F5F5F7] hover:bg-[#EAECEF] flex items-center justify-center text-[#666666] cursor-pointer"
              >
                <X class="w-4 h-4" />
              </button>
            </div>
            <p class="mt-3 text-[14px] text-[#4A4A4A]">{t("modal.manualUpdateBody")}</p>
            <div class="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowManualUpdateDialog(false)}
                class="h-[38px] px-4 rounded-xl border border-[#D9DCE0] bg-white hover:bg-[#F7F8FA] text-[#333333] text-[13.5px] font-medium cursor-pointer"
              >
                {t("modal.close")}
              </button>
              <a
                href={t("modal.manualUpdateUrl")}
                target="_blank"
                rel="noopener noreferrer"
                class="h-[38px] px-4 rounded-xl bg-[#FF4D00] hover:bg-[#E64500] text-white text-[13.5px] font-medium inline-flex items-center gap-1.5"
              >
                <span>{t("modal.manualUpdateGo")}</span>
                <ExternalLink class="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
