import { Usb } from "lucide-preact";
import { useEffect, useRef } from "preact/hooks";
import { useI18n } from "../../i18n";
import { describeError } from "../../lib/format";
import { reselect, usesWebUsb } from "../../state/workbench";
import { Button } from "./Button";

export function ReselectDialog() {
  const { t } = useI18n();
  const state = reselect.value;
  const chooseRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (state) {
      setTimeout(() => chooseRef.current?.focus(), 0);
    }
  }, [state !== null]);

  if (!state) return null;

  const roleLabel =
    state.role === "control" ? t("connection.controlPort") : t("connection.dataPort");
  const reasonParts = [
    state.deviceId ? t("reselect.deviceId", { id: state.deviceId }) : "",
    state.reason !== undefined
      ? t("reselect.lastAttempt", { reason: describeError(state.reason, t).text })
      : "",
  ].filter(Boolean);

  return (
    <div
      id="reselect-panel"
      class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reselect-title"
        class="workbench-card w-full max-w-lg rounded-2xl p-6 shadow-2xl flex flex-col gap-4"
      >
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
            <Usb class="w-5 h-5" />
          </div>
          <h2 id="reselect-title" class="text-base font-semibold text-slate-900 dark:text-slate-100">
            {t(usesWebUsb.value ? "reselect.usbTitle" : "reselect.title")}
          </h2>
        </div>

        <p id="reselect-message" class="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
          {usesWebUsb.value ? t("reselect.usbMessage") : t("reselect.message", { role: roleLabel })}
        </p>

        {reasonParts.length > 0 && (
          <p
            id="reselect-reason"
            class="text-xs font-mono text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-900/70 rounded-lg px-3 py-2 break-all"
          >
            {reasonParts.join(" · ")}
          </p>
        )}

        <div class="flex items-center justify-end gap-2.5 pt-2">
          <Button id="reselect-cancel" variant="secondary" onClick={state.onCancel}>
            {t("common.cancel")}
          </Button>
          <Button
            id="reselect"
            ref={chooseRef as never}
            variant="primary"
            disabled={state.picking}
            onClick={state.onChoose}
          >
            {t(usesWebUsb.value ? "connection.connectAny" : "reselect.choosePort")}
          </Button>
        </div>
      </div>
    </div>
  );
}
