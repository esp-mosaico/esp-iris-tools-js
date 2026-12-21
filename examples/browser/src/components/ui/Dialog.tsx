import { useEffect, useRef, useState } from "preact/hooks";
import { useI18n } from "../../i18n";
import { modal } from "../../state/workbench";
import { Button } from "./Button";

export function ModalHost() {
  const { t } = useI18n();
  const current = modal.value;
  const [inputValue, setInputValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!current) return;
    if (current.kind === "prompt") {
      setInputValue(current.initialValue);
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
    } else {
      setTimeout(() => confirmRef.current?.focus(), 0);
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (current.kind === "confirm") current.resolve(false);
        else current.resolve(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [current]);

  if (!current) return null;

  if (current.kind === "confirm") {
    return (
      <div
        id="app-modal"
        class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/55 backdrop-blur-xs"
        onClick={event => {
          if (event.target === event.currentTarget) current.resolve(false);
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-title"
          class="workbench-card w-full max-w-md rounded-2xl p-6 shadow-2xl flex flex-col gap-4"
        >
          <h2 id="modal-title" class="text-base font-semibold text-slate-900 dark:text-slate-100">
            {current.title}
          </h2>
          <p class="text-sm text-slate-600 dark:text-slate-300 whitespace-pre-line leading-relaxed">
            {current.message}
          </p>
          <div class="flex items-center justify-end gap-2.5 pt-2">
            <Button
              id="modal-cancel"
              variant="secondary"
              onClick={() => current.resolve(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              id="modal-confirm"
              ref={confirmRef as never}
              variant={current.tone === "danger" ? "danger" : "primary"}
              onClick={() => current.resolve(true)}
            >
              {current.confirmLabel}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      id="app-modal"
      class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/55 backdrop-blur-xs"
      onClick={event => {
        if (event.target === event.currentTarget) current.resolve(null);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        class="workbench-card w-full max-w-md rounded-2xl p-6 shadow-2xl"
      >
        <form
          class="flex flex-col gap-4"
          onSubmit={event => {
            event.preventDefault();
            current.resolve(inputValue);
          }}
        >
          <h2 id="modal-title" class="text-base font-semibold text-slate-900 dark:text-slate-100">
            {current.title}
          </h2>
          <p class="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{current.message}</p>
          <input
            id="modal-input"
            ref={inputRef}
            type="text"
            value={inputValue}
            placeholder={current.placeholder}
            onInput={event => setInputValue((event.target as HTMLInputElement).value)}
            class="w-full h-10 px-3 rounded-lg text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-teal-500"
          />
          <div class="flex items-center justify-end gap-2.5 pt-2">
            <Button id="modal-cancel" variant="secondary" onClick={() => current.resolve(null)}>
              {t("common.cancel")}
            </Button>
            <Button id="modal-confirm" type="submit" variant="primary">
              {current.confirmLabel}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
