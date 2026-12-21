import {
  ChevronRight,
  Download,
  File as FileIcon,
  Folder,
  FolderPlus,
  HardDrive,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from "lucide-preact";
import { useState } from "preact/hooks";
import { Capability } from "esp-iris-tools";
import { useI18n } from "../i18n";
import { formatBytes, formatTime } from "../lib/format";
import {
  createFolder,
  deleteDeviceEntry,
  deviceSnapshot,
  downloadDeviceFile,
  filesState,
  isBusy,
  openFileDirectory,
  refreshFiles,
  renameDeviceEntry,
  selectFileVolume,
  supports,
  uploadDeviceFile,
} from "../state/workbench";
import { Button } from "../components/ui/Button";
import { LinkGate } from "../components/ui/LinkGate";

export function FilesView() {
  const { locale, t } = useI18n();
  const { online, data } = deviceSnapshot.value;
  const busy = isBusy.value;
  const state = filesState.value;

  const [filterText, setFilterText] = useState("");
  const [dragging, setDragging] = useState(false);

  const hasFileService = data && supports(Capability.FILE, "data");
  const ready = hasFileService && !state.stale;
  const controlsDisabled = busy || !ready || !state.volume;

  const filteredEntries = ready
    ? state.entries.filter(entry =>
        filterText.trim()
          ? entry.name.toLowerCase().includes(filterText.trim().toLowerCase())
          : true,
      )
    : [];

  const parts = state.dir ? state.dir.split("/") : [];

  let emptyMessage = "";
  if (!online) emptyMessage = t("files.emptyConnect");
  else if (!data) emptyMessage = t("files.emptyNeedData");
  else if (!hasFileService) emptyMessage = t("files.emptyUnsupported");
  else if (state.stale) emptyMessage = t("files.emptyPreparing");
  else if (!state.volume) emptyMessage = t("files.emptyNoVolume");
  else if (state.truncated) emptyMessage = t("files.emptyTruncated");
  else if (state.entries.length === 0) emptyMessage = t("files.emptyDir");
  else if (filteredEntries.length === 0) emptyMessage = t("files.emptyNoMatch");

  const handleFileInput = (event: Event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) void uploadDeviceFile(file);
  };

  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (controlsDisabled) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) void uploadDeviceFile(file);
  };

  return (
    <section id="panel-files" class="flex flex-col gap-4 max-w-5xl">
      <div class="workbench-card rounded-2xl p-5 flex flex-col gap-4">
        {/* Header and toolbar */}
        <div class="flex flex-col md:flex-row md:items-start justify-between gap-4">
          <div>
            <h3 class="text-base font-semibold text-slate-900 dark:text-slate-100">
              {t("files.title")}
            </h3>
            <p class="text-xs text-[var(--text-muted)] mt-1">{t("files.subtitle")}</p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <label class="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]">
              <HardDrive class="w-3.5 h-3.5 shrink-0" />
              <span>{t("files.volume")}</span>
              <select
                id="volume"
                aria-label={t("files.volume")}
                value={state.volume}
                disabled={controlsDisabled}
                onChange={event => selectFileVolume((event.target as HTMLSelectElement).value)}
                class="bg-transparent text-xs font-mono font-medium text-slate-900 dark:text-slate-100 outline-none disabled:opacity-50"
              >
                {state.volumes.map(id => (
                  <option
                    key={id}
                    value={id}
                    class="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {id}
                  </option>
                ))}
              </select>
            </label>

            <Button
              id="refresh-files"
              variant="secondary"
              size="sm"
              disabled={controlsDisabled}
              onClick={refreshFiles}
            >
              <RefreshCw class="w-3.5 h-3.5" />
              {t("common.refresh")}
            </Button>

            <Button
              id="mkdir"
              variant="secondary"
              size="sm"
              disabled={controlsDisabled}
              onClick={() => void createFolder()}
            >
              <FolderPlus class="w-3.5 h-3.5" />
              {t("files.mkdir")}
            </Button>

            <label
              id="upload-button"
              class={`inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium border transition-colors cursor-pointer select-none ${
                controlsDisabled
                  ? "opacity-45 cursor-not-allowed bg-teal-700 text-white border-teal-700 dark:bg-teal-500 dark:text-slate-950 dark:border-teal-500"
                  : "bg-teal-700 text-white border-teal-700 hover:bg-teal-800 dark:bg-teal-500 dark:text-slate-950 dark:border-teal-500 dark:hover:bg-teal-400 shadow-xs"
              }`}
            >
              <Upload class="w-3.5 h-3.5" />
              <span>{t("files.upload")}</span>
              <input
                id="upload-file"
                type="file"
                disabled={controlsDisabled}
                onChange={handleFileInput}
                class="sr-only"
              />
            </label>
          </div>
        </div>

        {/* Inline capability gate */}
        {!online ? (
          <LinkGate require="any" compact />
        ) : !data ? (
          <LinkGate require="data" compact />
        ) : !hasFileService ? (
          <LinkGate require="data" capabilityName="FILE" capabilityMissing compact />
        ) : null}

        {/* Breadcrumb and filter */}
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
          <nav
            id="breadcrumb"
            aria-label={t("files.volume")}
            class="flex-1 flex flex-wrap items-center gap-1 px-3 py-1.5 rounded-lg workbench-subtle font-mono text-xs min-h-9"
          >
            <button
              type="button"
              disabled={busy || !ready}
              onClick={() => openFileDirectory("")}
              class="px-1.5 py-0.5 rounded text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/60 disabled:opacity-50 cursor-pointer"
            >
              {state.volume || t("files.volume")}:/
            </button>
            {parts.map((part, index) => (
              <span key={`${part}-${index}`} class="inline-flex items-center gap-1">
                <ChevronRight class="w-3 h-3 text-[var(--text-muted)]" />
                <button
                  type="button"
                  disabled={busy || !ready}
                  onClick={() => openFileDirectory(parts.slice(0, index + 1).join("/"))}
                  class="px-1.5 py-0.5 rounded text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/60 disabled:opacity-50 cursor-pointer"
                >
                  {part}
                </button>
              </span>
            ))}
          </nav>

          <div class="relative sm:w-56">
            <Search class="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={filterText}
              disabled={!ready}
              placeholder={t("files.filterPlaceholder")}
              onInput={event => setFilterText((event.target as HTMLInputElement).value)}
              class="w-full h-9 pl-8 pr-3 rounded-lg text-xs bg-white dark:bg-slate-900 border border-[var(--border)] text-slate-900 dark:text-slate-100 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-teal-500"
            />
          </div>
        </div>

        {/* File table with drag-and-drop overlay */}
        <div
          class={`relative rounded-xl border transition-colors overflow-hidden ${
            dragging
              ? "border-teal-500 bg-teal-50/40 dark:bg-teal-950/30"
              : "border-[var(--border)]"
          }`}
          onDragOver={event => {
            if (controlsDisabled) return;
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={event => {
            if (event.currentTarget === event.target) setDragging(false);
          }}
          onDrop={handleDrop}
        >
          {dragging && (
            <div class="absolute inset-0 z-10 bg-teal-50/90 dark:bg-teal-950/85 backdrop-blur-xs flex flex-col items-center justify-center gap-2 pointer-events-none">
              <Upload class="w-7 h-7 text-teal-700 dark:text-teal-300" />
              <p class="text-sm font-medium text-teal-900 dark:text-teal-100">
                {t("files.dropHint")}
              </p>
            </div>
          )}

          <div class="overflow-x-auto">
            <table id="file-table" class="w-full text-sm border-collapse">
              <thead>
                <tr class="bg-[var(--surface-muted)] border-b border-[var(--border)] text-left text-xs font-semibold text-[var(--text-muted)]">
                  <th class="py-2.5 px-3.5">{t("files.colName")}</th>
                  <th class="py-2.5 px-3.5 w-28">{t("files.colSize")}</th>
                  <th class="py-2.5 px-3.5 w-44">{t("files.colModified")}</th>
                  <th class="py-2.5 px-3.5 w-48 text-right">{t("files.colActions")}</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-[var(--border)]">
                {filteredEntries.map(entry => {
                  const isDir = entry.kind === "directory";
                  const fullPath = state.dir ? `${state.dir}/${entry.name}` : entry.name;
                  return (
                    <tr
                      key={fullPath}
                      class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td class="py-2.5 px-3.5">
                        <div class="flex items-center gap-2.5 min-w-0">
                          {isDir ? (
                            <Folder class="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                          ) : (
                            <FileIcon class="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
                          )}
                          {isDir ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openFileDirectory(fullPath)}
                              class="font-medium text-teal-700 dark:text-teal-300 hover:underline truncate cursor-pointer disabled:opacity-50"
                            >
                              {entry.name}
                            </button>
                          ) : (
                            <span class="truncate text-slate-900 dark:text-slate-100">
                              {entry.name}
                            </span>
                          )}
                        </div>
                      </td>
                      <td class="py-2.5 px-3.5 font-mono text-xs text-[var(--text-muted)]">
                        {isDir ? t("common.dash") : formatBytes(entry.size)}
                      </td>
                      <td class="py-2.5 px-3.5 font-mono text-xs text-[var(--text-muted)]">
                        {formatTime(entry.mtimeSeconds, locale)}
                      </td>
                      <td class="py-2.5 px-3.5 text-right">
                        <div class="inline-flex items-center justify-end gap-1.5">
                          {!isDir && (
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={busy}
                              onClick={() => downloadDeviceFile(entry)}
                            >
                              <Download class="w-3.5 h-3.5" />
                              {t("common.download")}
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            title={t("common.rename")}
                            aria-label={t("common.rename")}
                            disabled={busy}
                            onClick={() => void renameDeviceEntry(entry)}
                          >
                            <Pencil class="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={busy}
                            onClick={() => void deleteDeviceEntry(entry)}
                          >
                            <Trash2 class="w-3.5 h-3.5" />
                            {t("common.delete")}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {(filteredEntries.length === 0 || state.truncated) && (
            <p id="files-empty" class="py-8 px-4 text-center text-xs text-[var(--text-muted)]">
              {emptyMessage}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
