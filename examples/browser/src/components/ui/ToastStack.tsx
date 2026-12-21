import { AlertTriangle, CheckCircle2, X, XCircle } from "lucide-preact";
import { useI18n } from "../../i18n";
import { dismissToast, toasts } from "../../state/workbench";

const TONE_CLASSES = {
  info: "border-emerald-300/80 bg-white text-slate-800 dark:border-emerald-800 dark:bg-slate-900 dark:text-slate-100",
  warn: "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/80 dark:text-amber-100",
  error:
    "border-rose-300 bg-rose-50 text-rose-950 dark:border-rose-800 dark:bg-rose-950/80 dark:text-rose-100",
} as const;

export function ToastStack() {
  const { t } = useI18n();
  const items = toasts.value;
  if (items.length === 0) return null;

  return (
    <div
      id="toast-stack"
      aria-live="polite"
      class="fixed top-16 right-4 z-40 w-[min(420px,calc(100vw-2rem))] flex flex-col gap-2 pointer-events-none"
    >
      {items.map((item, idx) => {
        const isLatest = idx === items.length - 1;
        return (
          <div
            key={item.id}
            role="status"
            data-toast-tone={item.tone}
            class={`pointer-events-auto flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl border shadow-lg text-sm ${TONE_CLASSES[item.tone]}`}
          >
            {item.tone === "info" && (
              <CheckCircle2 class="w-4 h-4 mt-0.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            )}
            {item.tone === "warn" && (
              <AlertTriangle class="w-4 h-4 mt-0.5 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
            {item.tone === "error" && (
              <XCircle class="w-4 h-4 mt-0.5 text-rose-600 dark:text-rose-400 shrink-0" />
            )}
            <span
              id={isLatest ? "operation" : undefined}
              class="flex-1 min-w-0 leading-snug break-words"
            >
              {item.resolveText(t)}
            </span>
            <button
              type="button"
              aria-label={t("common.close")}
              onClick={() => dismissToast(item.id)}
              class="p-0.5 rounded-md opacity-60 hover:opacity-100 transition-opacity cursor-pointer"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
