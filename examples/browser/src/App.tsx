import { AlertTriangle } from "lucide-preact";
import { useState } from "preact/hooks";
import { Sidebar } from "./components/layout/Sidebar";
import { Topbar } from "./components/layout/Topbar";
import { ModalHost } from "./components/ui/Dialog";
import { OperationBar } from "./components/ui/OperationBar";
import { ReselectDialog } from "./components/ui/ReselectDialog";
import { SplashScreen } from "./components/ui/SplashScreen";
import { ToastStack } from "./components/ui/ToastStack";
import { useI18n } from "./i18n";
import { activeTab, isTransportSupported, usesWebUsb } from "./state/workbench";
import { AdvancedView } from "./views/AdvancedView";
import { ConsoleView } from "./views/ConsoleView";
import { FilesView } from "./views/FilesView";
import { FirmwareView } from "./views/FirmwareView";
import { OverviewView } from "./views/OverviewView";
import { ScreenView } from "./views/ScreenView";

export function App() {
  const { t } = useI18n();
  const [showSplash, setShowSplash] = useState(true);
  const tab = activeTab.value;
  const supported = isTransportSupported.value;
  const linux = typeof navigator !== "undefined" && /Linux/i.test(navigator.userAgent);

  return (
    <div class="h-full flex overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      {showSplash && <SplashScreen onComplete={() => setShowSplash(false)} />}
      <Sidebar />

      <div class="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        <Topbar />

        <main class="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-10 py-6 sm:py-8 pb-24">
          {!supported && (
            <div
              id="support"
              role="status"
              class="mb-6 max-w-5xl rounded-xl px-4 py-3 bg-amber-500/10 border border-amber-500/30 text-amber-900 dark:text-amber-200 text-sm flex items-start gap-2.5"
            >
              <AlertTriangle class="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <span>
                {t("support.unsupported")}
                {usesWebUsb.value && (
                  <>
                    <br />
                    {t("support.webusbHint")}
                    {linux && (
                      <>
                        <br />
                        <span id="linux-udev-help">{t("support.linuxUdev")}</span>
                      </>
                    )}
                  </>
                )}
              </span>
            </div>
          )}

          {tab === "overview" && <OverviewView />}

          {/* Keep ScreenView mounted so canvas frames survive tab switching */}
          <div class={tab === "screen" ? "block" : "hidden"}>
            <ScreenView />
          </div>

          {tab === "console" && <ConsoleView />}
          {tab === "files" && <FilesView />}
          {tab === "firmware" && <FirmwareView />}
          {tab === "advanced" && <AdvancedView />}
        </main>
      </div>

      <OperationBar />
      <ToastStack />
      <ModalHost />
      <ReselectDialog />
    </div>
  );
}
