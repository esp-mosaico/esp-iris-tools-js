import {
  Camera,
  Download,
  Maximize2,
  Play,
  Square,
  Volume2,
  VolumeX,
} from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Capability } from "esp-iris-tools";
import { useI18n } from "../i18n";
import {
  audioPlaying,
  captureScreenshot,
  deviceSnapshot,
  formatMediaStatusText,
  hasFrame,
  isBusy,
  registerScreenCanvas,
  saveScreenPng,
  supports,
  toggleDeviceAudio,
  toggleScreenMirror,
  videoStreaming,
} from "../state/workbench";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { LinkGate } from "../components/ui/LinkGate";

export function ScreenView() {
  const { t } = useI18n();
  const { online, data } = deviceSnapshot.value;
  const busy = isBusy.value;
  const streaming = videoStreaming.value;
  const playing = audioPlaying.value;
  const frameReady = hasFrame.value;
  const statusText = formatMediaStatusText(t);

  const [scaleMode, setScaleMode] = useState<"fit" | "actual">("fit");
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    registerScreenCanvas(canvasRef.current);
    return () => registerScreenCanvas(null);
  }, []);

  const canScreenshot = !busy && !streaming && online && supports(Capability.SCREEN);
  const canMirror = streaming || (!busy && supports(Capability.SCREEN | Capability.MIRROR, "data"));
  const canAudio = playing || (!busy && supports(Capability.AUDIO | Capability.MIRROR, "data"));

  return (
    <section id="panel-screen" class="flex flex-col gap-4 max-w-5xl">
      <div class="workbench-card rounded-2xl p-5 flex flex-col gap-4">
        <div class="flex flex-col md:flex-row md:items-start justify-between gap-4">
          <div>
            <div class="flex items-center gap-2">
              <h3 class="text-base font-semibold text-slate-900 dark:text-slate-100">
                {t("screen.title")}
              </h3>
              {streaming && (
                <Badge tone="success" dot pulse>
                  {t("screen.liveBadge")}
                </Badge>
              )}
              {playing && (
                <Badge tone="accent" dot pulse>
                  {t("screen.audioBadge")}
                </Badge>
              )}
            </div>
            <p class="text-xs text-[var(--text-muted)] mt-1">{t("screen.subtitle")}</p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <Button
              id="screenshot"
              variant="primary"
              size="sm"
              disabled={!canScreenshot}
              onClick={captureScreenshot}
            >
              <Camera class="w-3.5 h-3.5" />
              {t("screen.screenshot")}
            </Button>

            <Button
              id="mirror"
              variant={streaming ? "danger" : "secondary"}
              size="sm"
              disabled={!canMirror}
              onClick={toggleScreenMirror}
            >
              {streaming ? <Square class="w-3.5 h-3.5" /> : <Play class="w-3.5 h-3.5" />}
              {streaming ? t("screen.stopMirror") : t("screen.startMirror")}
            </Button>

            <Button
              id="audio"
              variant={playing ? "danger" : "secondary"}
              size="sm"
              disabled={!canAudio}
              onClick={toggleDeviceAudio}
            >
              {playing ? <VolumeX class="w-3.5 h-3.5" /> : <Volume2 class="w-3.5 h-3.5" />}
              {playing ? t("screen.stopAudio") : t("screen.startAudio")}
            </Button>

            <Button
              id="save-png"
              variant="secondary"
              size="sm"
              disabled={!frameReady}
              onClick={saveScreenPng}
            >
              <Download class="w-3.5 h-3.5" />
              {t("screen.savePng")}
            </Button>

            <div class="inline-flex rounded-lg border border-[var(--border)] overflow-hidden">
              <button
                type="button"
                onClick={() => setScaleMode("fit")}
                class={`h-8 px-2.5 text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors ${
                  scaleMode === "fit"
                    ? "bg-teal-50 text-teal-800 dark:bg-teal-950/70 dark:text-teal-200"
                    : "bg-transparent text-[var(--text-muted)] hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                <Maximize2 class="w-3 h-3" />
                {t("screen.fitMode")}
              </button>
              <button
                type="button"
                onClick={() => setScaleMode("actual")}
                class={`h-8 px-2.5 text-xs font-medium border-l border-[var(--border)] cursor-pointer transition-colors ${
                  scaleMode === "actual"
                    ? "bg-teal-50 text-teal-800 dark:bg-teal-950/70 dark:text-teal-200"
                    : "bg-transparent text-[var(--text-muted)] hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                {t("screen.actualMode")}
              </button>
            </div>
          </div>
        </div>

        {!online ? (
          <LinkGate require="any" compact />
        ) : !data ? (
          <LinkGate require="data" compact />
        ) : null}

        {/* Screen stage */}
        <div class="relative min-h-80 p-4 rounded-xl bg-[#0e171c] border border-slate-800 grid place-items-center overflow-auto">
          <canvas
            id="screen"
            ref={canvasRef}
            width={320}
            height={180}
            aria-label={t("screen.canvasLabel")}
            class={`pixelated rounded shadow-lg ${
              scaleMode === "fit" ? "max-w-full max-h-[60vh] h-auto w-auto" : "max-w-none"
            } ${frameReady ? "" : "invisible"}`}
          />
          {!frameReady && (
            <p
              id="screen-placeholder"
              class="absolute text-sm text-slate-400 text-center px-6 select-none"
            >
              {t("screen.placeholder")}
            </p>
          )}
        </div>

        {/* Status bar */}
        <div class="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          <p id="media-status" role="status" class="font-mono">
            {statusText || t("screen.idleBadge")}
          </p>
        </div>
      </div>
    </section>
  );
}
