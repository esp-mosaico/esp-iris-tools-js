import { ArrowDownToLine, Copy, Download, Send, Trash2 } from "lucide-preact";
import { Capability } from "esp-iris-tools";
import { useEffect, useRef, useState } from "preact/hooks";
import { useI18n } from "../i18n";
import {
  clearConsoleLogs,
  consoleHistory,
  consoleLogs,
  deviceSnapshot,
  audioPlaying,
  videoStreaming,
  enterDataMode,
  exitDataMode,
  isBusy,
  exportConsoleLogs,
  pushToast,
  sendConsoleCommand,
  usesWebUsb,
  wireMode,
} from "../state/workbench";
import { Button } from "../components/ui/Button";
import { LinkGate } from "../components/ui/LinkGate";

export function ConsoleView() {
  const { t } = useI18n();
  const { online, control } = deviceSnapshot.value;
  const usbLogsOnly = usesWebUsb.value && deviceSnapshot.value.data && !control;
  const mode = wireMode.value;
  const transition = mode === "entering-data" || mode === "exiting-data";
  const canSwitch =
    !usesWebUsb.value && control && deviceSnapshot.value.device.supports(Capability.CONSOLE_DATA_SWITCH, "control");
  const logs = consoleLogs.value;
  const history = consoleHistory.value;

  const [autoScroll, setAutoScroll] = useState(true);
  const [command, setCommand] = useState("");
  const [historyIndex, setHistoryIndex] = useState(-1);
  const logsRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const node = logsRef.current;
    if (autoScroll && node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [logs, autoScroll]);

  const handleSubmit = async (event: Event) => {
    event.preventDefault();
    if (!command.trim()) return;
    const ok = await sendConsoleCommand(command);
    if (ok) {
      setCommand("");
      setHistoryIndex(-1);
    }
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowUp") {
      if (history.length === 0) return;
      event.preventDefault();
      const next = Math.min(historyIndex + 1, history.length - 1);
      setHistoryIndex(next);
      setCommand(history[next] ?? "");
    } else if (event.key === "ArrowDown") {
      if (historyIndex < 0) return;
      event.preventDefault();
      const next = historyIndex - 1;
      setHistoryIndex(next);
      setCommand(next >= 0 ? (history[next] ?? "") : "");
    }
  };

  const copyLogs = () => {
    if (!logs) return;
    void navigator.clipboard?.writeText(logs).then(() => {
      pushToast(translate => translate("console.logsCopied"), "info");
    });
  };

  return (
    <section id="panel-console" class="flex flex-col gap-4 max-w-5xl">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p class="text-sm text-[var(--text-secondary)]">
          {t(usesWebUsb.value ? "console.usbSubtitle" : "console.subtitle")}
        </p>
        <div class="flex flex-wrap items-center gap-2 shrink-0">
          <Button variant={autoScroll ? "primary" : "secondary"} size="sm" onClick={() => setAutoScroll(prev => !prev)}>
            <ArrowDownToLine class="w-3.5 h-3.5" />
            {t("console.autoScroll")}
          </Button>
          <Button variant="secondary" size="sm" disabled={!logs} onClick={copyLogs}>
            <Copy class="w-3.5 h-3.5" />
            {t("console.copyLogs")}
          </Button>
          <Button variant="secondary" size="sm" disabled={!logs} onClick={exportConsoleLogs}>
            <Download class="w-3.5 h-3.5" />
            {t("console.exportLogs")}
          </Button>
          <Button id="clear-logs" variant="secondary" size="sm" onClick={clearConsoleLogs}>
            <Trash2 class="w-3.5 h-3.5" />
            {t("console.clearLogs")}
          </Button>
        </div>
      </div>

      {!online ? <LinkGate require="any" /> : !control && !usbLogsOnly ? <LinkGate require="control" /> : null}

      {canSwitch && (
        <div class="flex items-center gap-3 text-sm text-[var(--text-secondary)]">
          <span>{t(`console.wireMode.${mode ?? "console"}`)}</span>
          {mode === "binary" || mode === "exiting-data" ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={isBusy.value || transition || videoStreaming.value || audioPlaying.value}
              onClick={exitDataMode}
            >
              {transition ? t("console.wireMode.exiting-data") : t("console.exitDataMode")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled={isBusy.value || transition || deviceSnapshot.value.data}
              onClick={enterDataMode}
            >
              {transition ? t("console.wireMode.entering-data") : t("console.enterDataMode")}
            </Button>
          )}
        </div>
      )}

      <div class="workbench-surface rounded-xl overflow-hidden flex flex-col">
        <pre
          id="logs"
          ref={logsRef}
          aria-label={t("console.logsLabel")}
          aria-live="off"
          class="h-[460px] m-0 p-4 overflow-auto bg-[#101418] text-slate-200 font-mono text-[13px] leading-relaxed whitespace-pre-wrap break-words"
        >
          {logs || <span class="text-slate-500">{t("console.emptyLogs")}</span>}
        </pre>

        <form
          id="command-form"
          class="p-3 bg-[var(--surface)] border-t border-[var(--border)] flex items-center gap-2.5"
          onSubmit={handleSubmit}
        >
          <input
            id="command"
            type="text"
            value={command}
            disabled={!control || mode === "binary" || transition}
            autocomplete="off"
            aria-label={t("console.commandLabel")}
            placeholder={
              !control
                ? t("console.placeholderOffline")
                : mode === "binary"
                  ? t("console.placeholderBinary")
                  : t("console.placeholderOnline")
            }
            onInput={event => {
              setCommand((event.target as HTMLInputElement).value);
              setHistoryIndex(-1);
            }}
            onKeyDown={handleKeyDown}
            class="flex-1 min-w-0 h-9 px-3 rounded-lg font-mono text-sm bg-[var(--surface-muted)] border border-[var(--border-strong)] text-[var(--text)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          />
          <Button
            id="send-command"
            type="submit"
            variant="primary"
            disabled={!control || mode === "binary" || transition}
          >
            <Send class="w-3.5 h-3.5" />
            {t("common.send")}
          </Button>
        </form>
      </div>
    </section>
  );
}
