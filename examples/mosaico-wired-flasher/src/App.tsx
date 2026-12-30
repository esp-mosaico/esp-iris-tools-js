import { FolderOpen, Globe, Loader2, Upload } from "lucide-preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  detectHostPlatform,
  inspectWiredPackageFile,
  inspectWiredPackageFolder,
  type HostPlatform,
  type PreparedIdeaPackage,
} from "@esp-iris-tools/mosaico-wired-flasher";
import { ProjectIcon } from "./components/ProjectIcon";
import { WiredInstallModal } from "./components/WiredInstallModal";
import { useI18n } from "./i18n";
import { formatPackageError } from "./lib/format-error";

function resolveHostPlatform(): HostPlatform {
  if (typeof window !== "undefined") {
    const param = new URLSearchParams(window.location.search).get("os")?.toLowerCase();
    if (param === "windows" || param === "macos" || param === "linux") {
      return param;
    }
  }
  return detectHostPlatform();
}

export function App() {
  const { locale, locales, setLocale, t } = useI18n();
  const hostPlatform = useMemo(() => resolveHostPlatform(), []);

  const [pkg, setPkg] = useState<PreparedIdeaPackage | null>(null);
  const [pkgError, setPkgError] = useState<unknown>(null);
  const [parsing, setParsing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute("webkitdirectory", "");
      folderInputRef.current.setAttribute("directory", "");
    }
  }, []);

  const handleFile = useCallback(async (file: File) => {
    setParsing(true);
    setPkgError(null);
    try {
      const prepared = await inspectWiredPackageFile(file);
      setPkg(prepared);
      setModalOpen(true);
    } catch (err) {
      setPkg(null);
      setPkgError(err);
    } finally {
      setParsing(false);
    }
  }, []);

  const handleFolderFiles = useCallback(async (files: FileList) => {
    if (files.length === 0) return;
    setParsing(true);
    setPkgError(null);
    try {
      const prepared = await inspectWiredPackageFolder(files);
      setPkg(prepared);
      setModalOpen(true);
    } catch (err) {
      setPkg(null);
      setPkgError(err);
    } finally {
      setParsing(false);
    }
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent) => {
      event.preventDefault();
      setDragging(false);
      const file = event.dataTransfer?.files?.[0];
      if (file) {
        void handleFile(file);
      }
    },
    [handleFile],
  );

  const pkgDisplayName = pkg ? (pkg.localizedNames?.[locale] ?? pkg.name) : "";
  const formattedPkgError = pkgError ? formatPackageError(pkgError, t) : null;

  return (
    <div class="min-h-full flex items-center justify-center p-6">
      <div class="w-full max-w-[480px] bg-white rounded-2xl border border-[#EAECEF] shadow-sm p-6">
        <div class="flex items-center justify-between mb-5">
          <h1 class="text-[18px] font-semibold text-[#1A1A1A]">{t("app.heading")}</h1>

          <div
            class="inline-flex items-center gap-1 rounded-lg border border-[#EAECEF] bg-[#FAFAFA] p-0.5"
            role="group"
            aria-label={t("app.language")}
          >
            <Globe class="w-3.5 h-3.5 text-[#8C8C8C] ml-1.5 mr-0.5 shrink-0" aria-hidden="true" />
            {locales.map(item => (
              <button
                key={item.code}
                type="button"
                onClick={() => setLocale(item.code)}
                class={`px-2 py-1 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                  locale === item.code ? "bg-white text-[#1A1A1A] shadow-xs" : "text-[#666666] hover:text-[#1A1A1A]"
                }`}
              >
                {item.shortLabel}
              </button>
            ))}
          </div>
        </div>

        {/* Hidden file & folder inputs */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".irisfw,.zip"
          class="hidden"
          onChange={event => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            if (file) {
              void handleFile(file);
            }
            input.value = "";
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          class="hidden"
          onChange={event => {
            const input = event.currentTarget;
            if (input.files && input.files.length > 0) {
              void handleFolderFiles(input.files);
            }
            input.value = "";
          }}
        />

        {/* Dropzone */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={event => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={event => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          class={`rounded-xl border-2 border-dashed p-8 text-center transition-colors cursor-pointer ${
            dragging ? "border-[#FF4D00] bg-[#FFF5F0]" : "border-[#D9DCE0] bg-[#FAFAFA] hover:border-[#FF4D00]/60"
          }`}
        >
          {parsing ? (
            <div class="flex flex-col items-center gap-2 text-[#666666]">
              <Loader2 class="w-6 h-6 animate-spin text-[#FF4D00]" />
              <span class="text-[13px]">{t("app.parsing")}</span>
            </div>
          ) : (
            <div class="flex flex-col items-center gap-2">
              <Upload class="w-6 h-6 text-[#FF4D00]" />
              <div class="text-[14px] font-medium text-[#1A1A1A]">{t("app.dropTitle")}</div>
              <div class="text-[12px] text-[#8C8C8C]">{t("app.dropSubtitle")}</div>
            </div>
          )}
        </div>

        <div class="mt-3 flex items-center justify-end">
          <button
            type="button"
            disabled={parsing}
            onClick={() => folderInputRef.current?.click()}
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D9DCE0] bg-white hover:bg-[#F7F8FA] text-[12.5px] text-[#4A4A4A] transition-colors cursor-pointer disabled:opacity-50"
          >
            <FolderOpen class="w-3.5 h-3.5" />
            <span>{t("app.selectFolder")}</span>
          </button>
        </div>

        {formattedPkgError && (
          <div class="mt-4 rounded-xl bg-[#FEF2F2] border border-[#FECACA] px-3.5 py-2.5 text-[12.5px] text-[#B91C1C]">
            {formattedPkgError}
          </div>
        )}

        {pkg && (
          <div class="mt-5 rounded-xl bg-[#F7F8FA] px-4 py-3.5 flex items-center justify-between gap-3">
            <div class="flex items-center gap-3 min-w-0">
              <ProjectIcon iconBytes={pkg.iconBytes} name={pkgDisplayName} size="sm" />
              <div class="min-w-0">
                <div class="text-[14px] font-semibold text-[#1A1A1A] truncate">{pkgDisplayName}</div>
                {pkg.author && (
                  <div class="text-[12px] text-[#8C8C8C] truncate">{t("app.byAuthor", { author: pkg.author })}</div>
                )}
                <div class="text-[14px] font-bold text-[#FF4D00] tabular-nums">{pkg.ideaCode}</div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setModalOpen(true)}
              class="shrink-0 h-[38px] px-4 rounded-xl bg-[#FF4D00] hover:bg-[#E64500] text-white text-[13px] font-medium transition-colors cursor-pointer"
            >
              {t("app.openInstall")}
            </button>
          </div>
        )}
      </div>

      {modalOpen && pkg && (
        <WiredInstallModal pkg={pkg} hostPlatform={hostPlatform} onClose={() => setModalOpen(false)} />
      )}
    </div>
  );
}
