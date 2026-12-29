import { Cable, ShieldAlert, Usb } from "lucide-preact";
import { useI18n } from "../../i18n";
import { connectSelectedPort, deviceSnapshot, isBusy, usesWebUsb } from "../../state/workbench";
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
}: LinkGateProps) {
  const { t } = useI18n();
  const { info, online, control, dataAvailable } = deviceSnapshot.value;
  const busy = isBusy.value;

  let title = "";
  let body = "";
  let actionLabel: string | null = null;
  let icon: "usb" | "cable" | "alert" = "usb";

  if (!online) {
    title = t("gate.needConnectionTitle");
    body = t(usesWebUsb.value ? "gate.needConnectionUsbBody" : "gate.needConnectionBody");
    actionLabel = t(usesWebUsb.value ? "connection.connectAny" : "common.connect");
    icon = "usb";
  } else if (requirement === "data" && !dataAvailable) {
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

  return (
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl workbench-subtle">
      <div class="flex items-start gap-2.5 min-w-0">
        {icon === "alert" ? (
          <ShieldAlert class="w-4 h-4 mt-0.5 text-amber-600 dark:text-amber-400 shrink-0" />
        ) : icon === "cable" ? (
          <Cable class="w-4 h-4 mt-0.5 text-[var(--accent)] shrink-0" />
        ) : (
          <Usb class="w-4 h-4 mt-0.5 text-[var(--accent)] shrink-0" />
        )}
        <div class="min-w-0">
          <div class="text-sm font-medium text-[var(--text)]">{title}</div>
          <div class="text-[13px] text-[var(--text-muted)] mt-0.5">{body}</div>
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
