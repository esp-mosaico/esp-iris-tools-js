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
    "bg-teal-700 text-white border-teal-700 hover:bg-teal-800 dark:bg-teal-500 dark:text-slate-950 dark:border-teal-500 dark:hover:bg-teal-400 shadow-xs",
  secondary:
    "bg-white text-slate-800 border-slate-300 hover:border-teal-600 hover:text-teal-700 dark:bg-slate-800/80 dark:text-slate-100 dark:border-slate-700 dark:hover:border-teal-400 dark:hover:text-teal-300",
  ghost:
    "bg-transparent text-slate-600 border-transparent hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white",
  danger:
    "bg-white text-rose-700 border-rose-300 hover:bg-rose-50 hover:border-rose-400 dark:bg-rose-950/30 dark:text-rose-300 dark:border-rose-800 dark:hover:bg-rose-950/60",
};

const SIZE_STYLES: Record<ButtonSize, string> = {
  sm: "h-8 px-2.5 text-xs gap-1.5 rounded-lg",
  md: "h-9 px-3.5 text-sm gap-2 rounded-lg",
  lg: "h-11 px-5 text-sm font-semibold gap-2 rounded-xl",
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
      class={`inline-flex items-center justify-center font-medium border transition-colors whitespace-nowrap cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500 disabled:opacity-45 disabled:cursor-not-allowed ${VARIANT_STYLES[variant]} ${SIZE_STYLES[size]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
