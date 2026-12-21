import { Check, Copy, History, Send } from "lucide-preact";
import { useState } from "preact/hooks";
import { Capability } from "esp-iris-tools";
import { useI18n } from "../i18n";
import { formatClock, toJson } from "../lib/format";
import {
  deviceSnapshot,
  invokeRpc,
  isBusy,
  rpcHistory,
  rpcMethod,
  rpcPayload,
  rpcResult,
  rpcService,
  supports,
} from "../state/workbench";
import { Button } from "../components/ui/Button";
import { LinkGate } from "../components/ui/LinkGate";

export function AdvancedView() {
  const { locale, t } = useI18n();
  const { info, online, capabilities } = deviceSnapshot.value;
  const busy = isBusy.value;
  const service = rpcService.value;
  const method = rpcMethod.value;
  const payload = rpcPayload.value;
  const result = rpcResult.value;
  const history = rpcHistory.value;

  const [copiedRpc, setCopiedRpc] = useState(false);
  const [copiedInfo, setCopiedInfo] = useState(false);

  const canRpc = !busy && online && supports(Capability.RPC);

  const handshakeText = info
    ? (() => {
        const { fields: _fields, ...hello } = info;
        return toJson({ ...hello, capabilities: capabilities.join(" · ") });
      })()
    : t("advanced.handshakeEmpty");

  const handleSubmit = (event: Event) => {
    event.preventDefault();
    invokeRpc();
  };

  const copyText = (value: string, setter: (v: boolean) => void) => {
    void navigator.clipboard?.writeText(value).then(() => {
      setter(true);
      setTimeout(() => setter(false), 1500);
    });
  };

  return (
    <section id="panel-advanced" class="flex flex-col gap-5 max-w-5xl">
      {/* RPC caller */}
      <div class="workbench-card rounded-2xl p-5 flex flex-col gap-4">
        <div>
          <h3 class="text-base font-semibold text-slate-900 dark:text-slate-100">
            {t("advanced.rpcTitle")}
          </h3>
          <p class="text-xs text-[var(--text-muted)] mt-1">{t("advanced.rpcSubtitle")}</p>
        </div>

        {!online ? (
          <LinkGate require="any" compact />
        ) : !supports(Capability.RPC) ? (
          <LinkGate require="any" capabilityName="RPC" capabilityMissing compact />
        ) : null}

        <form
          id="rpc-form"
          class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end"
          onSubmit={handleSubmit}
        >
          <label class="lg:col-span-3 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            <span>{t("advanced.serviceId")}</span>
            <input
              id="service"
              type="text"
              autocomplete="off"
              value={service}
              onInput={event => (rpcService.value = (event.target as HTMLInputElement).value)}
              class="h-9 px-3 rounded-lg font-mono text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-teal-500"
            />
          </label>

          <label class="lg:col-span-2 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            <span>{t("advanced.methodId")}</span>
            <input
              id="method"
              type="text"
              autocomplete="off"
              value={method}
              onInput={event => (rpcMethod.value = (event.target as HTMLInputElement).value)}
              class="h-9 px-3 rounded-lg font-mono text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-teal-500"
            />
          </label>

          <label class="sm:col-span-2 lg:col-span-5 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            <span>{t("advanced.payloadHex")}</span>
            <input
              id="payload"
              type="text"
              autocomplete="off"
              value={payload}
              placeholder={t("advanced.payloadPlaceholder")}
              onInput={event => (rpcPayload.value = (event.target as HTMLInputElement).value)}
              class="h-9 px-3 rounded-lg font-mono text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-teal-500"
            />
          </label>

          <div class="sm:col-span-2 lg:col-span-2">
            <Button id="rpc" type="submit" variant="primary" class="w-full" disabled={!canRpc}>
              <Send class="w-3.5 h-3.5" />
              {t("advanced.callButton")}
            </Button>
          </div>
        </form>

        {result !== null && (
          <div class="flex flex-col gap-1.5">
            <div class="flex items-center justify-between text-xs text-[var(--text-muted)]">
              <span>{t("advanced.responseTitle")}</span>
              {result && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => copyText(result, setCopiedRpc)}
                >
                  {copiedRpc ? (
                    <Check class="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy class="w-3.5 h-3.5" />
                  )}
                  {copiedRpc ? t("common.copied") : t("common.copy")}
                </Button>
              )}
            </div>
            <pre
              id="rpc-result"
              class="m-0 p-3.5 rounded-xl workbench-subtle font-mono text-xs overflow-auto max-h-60 whitespace-pre-wrap break-all"
            >
              {result || t("advanced.emptyResponse")}
            </pre>
          </div>
        )}

        {history.length > 0 && (
          <div class="pt-3 border-t border-[var(--border)] flex flex-col gap-2">
            <div class="flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
              <History class="w-3.5 h-3.5" />
              <span>{t("advanced.recentCalls")}</span>
            </div>
            <div class="flex flex-wrap gap-2">
              {history.map(item => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    rpcService.value = item.service;
                    rpcMethod.value = item.method;
                    rpcPayload.value = item.payload;
                  }}
                  class="px-2.5 py-1 rounded-lg workbench-subtle hover:border-teal-500 text-xs font-mono flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <span>
                    {item.service}:{item.method}
                  </span>
                  {item.payload && (
                    <span class="text-[var(--text-muted)] truncate max-w-28">{item.payload}</span>
                  )}
                  <span class="text-[10px] text-[var(--text-muted)]">
                    {formatClock(item.timestamp, locale)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Handshake info */}
      <div class="workbench-card rounded-2xl p-5 flex flex-col gap-3">
        <div class="flex items-center justify-between gap-2">
          <h3 class="text-base font-semibold text-slate-900 dark:text-slate-100">
            {t("advanced.handshakeTitle")}
          </h3>
          {info && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => copyText(handshakeText, setCopiedInfo)}
            >
              {copiedInfo ? (
                <Check class="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy class="w-3.5 h-3.5" />
              )}
              {copiedInfo ? t("common.copied") : t("common.copy")}
            </Button>
          )}
        </div>
        <pre
          id="device-info"
          class="m-0 p-4 rounded-xl workbench-subtle font-mono text-xs overflow-auto max-h-80 whitespace-pre-wrap break-all"
        >
          {handshakeText}
        </pre>
      </div>
    </section>
  );
}
