import type { ComponentChildren, ComponentProps } from "preact";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends Omit<ComponentProps<"button">, "size"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  children?: ComponentChildren;
}

const VARIANT_STYLES: Record<ButtonVariant, string> = {
  primary:
    "bg-[var(--accent)] text-white border-transparent hover:bg-[var(--accent-hover)] dark:text-slate-950 font-medium shadow-xs",
  secondary:
    "bg-[var(--surface)] text-[var(--text)] border-[var(--border-strong)] hover:border-[var(--text-muted)] hover:bg-[var(--surface-muted)]",
  ghost:
    "bg-transparent text-[var(--text-secondary)] border-transparent hover:bg-[var(--surface-muted)] hover:text-[var(--text)]",
  danger:
    "bg-[var(--surface)] text-rose-700 border-rose-300/80 hover:bg-rose-50 hover:border-rose-400 dark:text-rose-300 dark:border-rose-800/80 dark:hover:bg-rose-950/50",
};

const SIZE_STYLES: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-[13px] gap-1.5 rounded-lg",
  md: "h-9 px-3.5 text-sm gap-2 rounded-lg",
  lg: "h-10 px-4 text-sm font-medium gap-2 rounded-lg",
};

export function Button({
  variant = "secondary",
  size = "md",
  class: className = "",
  type = "button",
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      class={`inline-flex items-center justify-center font-medium border transition-colors whitespace-nowrap cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-45 disabled:cursor-not-allowed ${VARIANT_STYLES[variant]} ${SIZE_STYLES[size]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
