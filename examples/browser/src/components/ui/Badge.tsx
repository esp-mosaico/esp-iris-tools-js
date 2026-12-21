import type { ComponentChildren } from "preact";

export type BadgeTone = "neutral" | "success" | "warn" | "danger" | "accent";

const TONE_STYLES: Record<BadgeTone, string> = {
  neutral:
    "bg-[var(--surface-muted)] text-[var(--text-secondary)] border-[var(--border)]",
  success:
    "bg-emerald-500/10 text-emerald-800 border-emerald-500/25 dark:text-emerald-300 dark:border-emerald-400/25",
  warn: "bg-amber-500/10 text-amber-800 border-amber-500/25 dark:text-amber-300 dark:border-amber-400/25",
  danger:
    "bg-rose-500/10 text-rose-800 border-rose-500/25 dark:text-rose-300 dark:border-rose-400/25",
  accent:
    "bg-[var(--accent-soft)] text-[var(--accent)] border-transparent",
};

const DOT_STYLES: Record<BadgeTone, string> = {
  neutral: "bg-slate-400 dark:bg-slate-500",
  success: "bg-emerald-600 dark:bg-emerald-400",
  warn: "bg-amber-500 dark:bg-amber-400",
  danger: "bg-rose-600 dark:bg-rose-400",
  accent: "bg-[var(--accent)]",
};

export interface BadgeProps {
  id?: string;
  tone?: BadgeTone;
  dot?: boolean;
  /** Kept for API compatibility; static dot avoids restless pulsing chrome. */
  pulse?: boolean;
  class?: string;
  children: ComponentChildren;
}

export function Badge({
  id,
  tone = "neutral",
  dot = false,
  class: className = "",
  children,
}: BadgeProps) {
  return (
    <span
      id={id}
      class={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-medium border ${TONE_STYLES[tone]} ${className}`}
    >
      {dot && <span class={`inline-block rounded-full h-1.5 w-1.5 shrink-0 ${DOT_STYLES[tone]}`} />}
      {children}
    </span>
  );
}
