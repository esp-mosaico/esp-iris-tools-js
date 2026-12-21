import type { ComponentChildren } from "preact";

export type BadgeTone = "neutral" | "success" | "warn" | "danger" | "accent";

const TONE_STYLES: Record<BadgeTone, string> = {
  neutral:
    "bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800/80 dark:text-slate-300 dark:border-slate-700",
  success:
    "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/70",
  warn: "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/70",
  danger:
    "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/70",
  accent:
    "bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/40 dark:text-teal-300 dark:border-teal-800/70",
};

const DOT_STYLES: Record<BadgeTone, string> = {
  neutral: "bg-slate-400 dark:bg-slate-500",
  success: "bg-emerald-500 dark:bg-emerald-400",
  warn: "bg-amber-500 dark:bg-amber-400",
  danger: "bg-rose-500 dark:bg-rose-400",
  accent: "bg-teal-600 dark:bg-teal-400",
};

export interface BadgeProps {
  id?: string;
  tone?: BadgeTone;
  dot?: boolean;
  pulse?: boolean;
  class?: string;
  children: ComponentChildren;
}

export function Badge({
  id,
  tone = "neutral",
  dot = false,
  pulse = false,
  class: className = "",
  children,
}: BadgeProps) {
  return (
    <span
      id={id}
      class={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${TONE_STYLES[tone]} ${className}`}
    >
      {dot && (
        <span class="relative flex h-2 w-2">
          {pulse && (
            <span
              class={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${DOT_STYLES[tone]}`}
            />
          )}
          <span class={`relative inline-flex rounded-full h-2 w-2 ${DOT_STYLES[tone]}`} />
        </span>
      )}
      {children}
    </span>
  );
}
