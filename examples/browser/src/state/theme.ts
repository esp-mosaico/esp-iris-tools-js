import { signal } from "@preact/signals";

export type ThemeMode = "light" | "dark" | "system";

const STORAGE_KEY = "iris.theme";

function loadInitialTheme(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
  } catch {
    // ignore storage access errors
  }
  return "system";
}

export const themeSignal = signal<ThemeMode>(loadInitialTheme());

function resolveDark(mode: ThemeMode): boolean {
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyTheme(mode: ThemeMode = themeSignal.value) {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", resolveDark(mode));
}

export function setTheme(mode: ThemeMode) {
  themeSignal.value = mode;
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // ignore storage access errors
  }
  applyTheme(mode);
}

export function cycleTheme() {
  const order: ThemeMode[] = ["light", "dark", "system"];
  const next = order[(order.indexOf(themeSignal.value) + 1) % order.length] ?? "system";
  setTheme(next);
}

applyTheme();

if (typeof window !== "undefined") {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (themeSignal.value === "system") applyTheme("system");
  });
}
