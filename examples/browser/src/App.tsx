import { AlertTriangle } from "lucide-preact";
import { Sidebar } from "./components/layout/Sidebar";
import { Topbar } from "./components/layout/Topbar";
import { ModalHost } from "./components/ui/Dialog";
import { OperationBar } from "./components/ui/OperationBar";
import { ReselectDialog } from "./components/ui/ReselectDialog";
import { ToastStack } from "./components/ui/ToastStack";
import { useI18n } from "./i18n";
import { activeTab, isSerialSupported } from "./state/workbench";
import { AdvancedView } from "./views/AdvancedView";
import { ConsoleView } from "./views/ConsoleView";
import { FilesView } from "./views/FilesView";
import { FirmwareView } from "./views/FirmwareView";
import { OverviewView } from "./views/OverviewView";
import { ScreenView } from "./views/ScreenView";

export function App() {
  const { t } = useI18n();
  const tab = activeTab.value;
  const supported = isSerialSupported.value;

  return (
    <div class="h-full flex overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <Sidebar />

      <div class="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        <Topbar />

        <main class="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-8 py-6 pb-28">
          {!supported && (
            <div
              id="support"
              role="status"
              class="mb-5 max-w-5xl rounded-xl px-4 py-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs sm:text-sm flex items-start gap-2.5"
            >
              <AlertTriangle class="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <span>{t("support.unsupported")}</span>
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
