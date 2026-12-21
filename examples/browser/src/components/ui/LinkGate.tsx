import { Cable, ShieldAlert, Usb } from "lucide-preact";
import { useI18n } from "../../i18n";
import { connectSelectedPort, deviceSnapshot, isBusy } from "../../state/workbench";
import { Button } from "./Button";

export interface LinkGateProps {
  require: "any" | "control" | "data";
  capabilityName?: string;
  capabilityMissing?: boolean;
  compact?: boolean;
}

export function LinkGate({
  require: requirement,
  capabilityName,
  capabilityMissing = false,
  compact = false,
}: LinkGateProps) {
  const { t } = useI18n();
  const { info, online, control, data } = deviceSnapshot.value;
  const busy = isBusy.value;

  let title = "";
  let body = "";
  let actionLabel: string | null = null;
  let icon: "usb" | "cable" | "alert" = "usb";

  if (!online) {
    title = t("gate.needConnectionTitle");
    body = t("gate.needConnectionBody");
    actionLabel = t("connection.connectAny");
    icon = "usb";
  } else if (requirement === "data" && !data) {
    title = t("gate.needDataTitle");
    if (info && !info.dataAvailable) {
      body = t("gate.needDataUnsupportedBody");
      icon = "alert";
    } else {
      body = t("gate.needDataBody");
      actionLabel = t("connection.connectData");
      icon = "cable";
    }
  } else if (requirement === "control" && !control) {
    title = t("gate.needControlTitle");
    body = t("gate.needControlBody");
    actionLabel = t("connection.connectControl");
    icon = "cable";
  } else if (capabilityMissing && capabilityName) {
    title = t("gate.needCapabilityTitle");
    body = t("gate.needCapabilityBody", { capability: capabilityName });
    icon = "alert";
  } else {
    return null;
  }

  if (compact) {
    return (
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-teal-50/80 dark:bg-teal-950/35 border border-teal-200 dark:border-teal-800/70">
        <div class="flex items-start gap-2.5 min-w-0">
          {icon === "alert" ? (
            <ShieldAlert class="w-4 h-4 mt-0.5 text-amber-600 dark:text-amber-400 shrink-0" />
          ) : (
            <Cable class="w-4 h-4 mt-0.5 text-teal-700 dark:text-teal-300 shrink-0" />
          )}
          <div class="min-w-0">
            <div class="text-sm font-medium text-slate-900 dark:text-slate-100">{title}</div>
            <div class="text-xs text-slate-600 dark:text-slate-300 mt-0.5">{body}</div>
          </div>
        </div>
        {actionLabel && (
          <Button variant="primary" size="sm" disabled={busy} onClick={connectSelectedPort}>
            {actionLabel}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div class="workbench-subtle rounded-2xl p-8 flex flex-col items-center text-center gap-3">
      <div class="w-11 h-11 rounded-2xl bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300 flex items-center justify-center">
        {icon === "alert" ? (
          <ShieldAlert class="w-5 h-5 text-amber-600 dark:text-amber-400" />
        ) : icon === "cable" ? (
          <Cable class="w-5 h-5" />
        ) : (
          <Usb class="w-5 h-5" />
        )}
      </div>
      <div class="space-y-1 max-w-md">
        <h3 class="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
        <p class="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">{body}</p>
      </div>
      {actionLabel && (
        <Button variant="primary" size="md" disabled={busy} onClick={connectSelectedPort}>
          {actionLabel}
        </Button>
      )}
    </div>
  );
}
