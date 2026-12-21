import { Loader2, X } from "lucide-preact";
import { useI18n } from "../../i18n";
import { formatBytes } from "../../lib/format";
import { cancelOperation, operation } from "../../state/workbench";
import { Button } from "./Button";

export function OperationBar() {
  const { t } = useI18n();
  const active = operation.value;
  if (!active) return null;

  const label = active.resolveLabel(t);
  const hasProgress = active.total !== undefined && active.total > 0;
  const percent = hasProgress
    ? Math.min(100, Math.round(((active.bytes ?? 0) / active.total!) * 100))
    : 0;

  return (
    <div
      id="activity"
      role="status"
      aria-live="polite"
      class="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-[min(640px,calc(100vw-2rem))] workbench-card rounded-xl px-4 py-3 shadow-xl border-teal-500/40 dark:border-teal-400/40 flex items-center gap-3"
    >
      <Loader2 class="w-4 h-4 text-teal-600 dark:text-teal-400 animate-spin shrink-0" />
      <div class="flex-1 min-w-0 flex flex-col gap-1.5">
        <div class="flex items-center justify-between gap-2 text-sm">
          <span id="operation-busy" class="truncate font-medium text-slate-900 dark:text-slate-100">
            {label}
          </span>
          {hasProgress && (
            <span class="text-xs font-mono text-slate-500 dark:text-slate-400 shrink-0">
              {formatBytes(active.bytes)} / {formatBytes(active.total)} ({percent}%)
            </span>
          )}
        </div>
        {hasProgress && (
          <div class="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              class="h-full bg-teal-600 dark:bg-teal-400 transition-all duration-150"
              style={{ width: `${percent}%` }}
            />
          </div>
        )}
      </div>
      {active.cancellable && (
        <Button id="cancel" variant="secondary" size="sm" onClick={cancelOperation}>
          <X class="w-3.5 h-3.5" />
          {t("common.cancel")}
        </Button>
      )}
    </div>
  );
}
