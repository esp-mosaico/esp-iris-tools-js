import { computed, signal } from "@preact/signals";
import {
  Capability,
  Channel,
  IrisClient,
  IrisError,
  OtaWorkflow,
  TlvTag,
  UpdateWorkflow,
  type DeviceInfo,
  type FileMetadata,
  type IrisDevice,
  type PortSelectionRequest,
  type DeviceSelectionRequest,
  type SerialPortLike,
  type SessionRoute,
} from "esp-iris-tools";
import {
  inspectFirmware,
  inspectIrisFw,
  type FirmwareImage,
  type IrisFwBundle,
} from "esp-iris-tools/bundle";
import {
  inspectIdeaRelease,
  isIdeaBundleCompatible,
  MosaicoClient,
  type IdeaReleasePackage,
} from "esp-iris-tools/mosaico";
import { hex, unhex } from "esp-iris-tools/protocol";
import {
  drawImageFrame,
  MediaAudioPlayer,
  MediaFormat,
  type ImageFrame,
} from "esp-iris-tools/media";
import { t, type TranslateFn } from "../i18n";
import { describeError, formatBytes, formatClock, stageLabel } from "../lib/format";
import {
  parseIdeaReleaseFiles,
  parseIdeaReleaseKeys,
  parseIdeaReleaseZip,
} from "../lib/idea-release";

export type NavTab = "overview" | "screen" | "console" | "files" | "firmware" | "advanced";
export type DeviceStatus = Awaited<ReturnType<IrisDevice["control"]["status"]>>;
export type FileEntry = FileMetadata & { name: string };
export type PreparedFirmware =
  | { kind: "bundle"; file: File; bundle: IrisFwBundle }
  | { kind: "image"; file: File; image: FirmwareImage }
  | {
      kind: "idea-release";
      label: string;
      size: number;
      pkg: IdeaReleasePackage;
      source: { kind: "zip"; file: File } | { kind: "folder"; files: File[] };
    };
export type InstallMethod = "online" | "nand" | "ideas" | "idea-release" | "recovery" | "application";

export interface ToastItem {
  id: number;
  tone: "info" | "warn" | "error";
  resolveText: (translate: TranslateFn) => string;
}

export interface ActiveOperation {
  resolveLabel: (translate: TranslateFn) => string;
  bytes?: number;
  total?: number;
  cancellable: boolean;
}

export interface ReselectState {
  role: "control" | "data";
  deviceId?: string;
  reason?: unknown;
  picking: boolean;
  onChoose: () => void;
  onCancel: () => void;
}

export type ModalState =
  | {
      kind: "confirm";
      title: string;
      message: string;
      confirmLabel: string;
      tone: "primary" | "danger";
      resolve: (confirmed: boolean) => void;
    }
  | {
      kind: "prompt";
      title: string;
      message: string;
      placeholder: string;
      initialValue: string;
      confirmLabel: string;
      resolve: (value: string | null) => void;
    };

export interface MediaStatusInfo {
  kind: "idle" | "starting" | "snapshot" | "mirror" | "stopped";
  width?: number;
  height?: number;
  frameId?: number;
  dropped?: number;
  timestamp?: Date;
}

export type FirmwareInstallResult =
  | {
      kind: "success";
      outcome: { verified: true; info: DeviceStatus };
      method: InstallMethod;
      installedNor?: boolean;
      ideaCode?: string;
    }
  | { kind: "error"; error: unknown };

export interface RpcHistoryItem {
  id: number;
  service: string;
  method: string;
  payload: string;
  response: string;
  timestamp: Date;
}

export interface FilesState {
  stale: boolean;
  loadFailed: boolean;
  volume: string;
  dir: string;
  entries: FileEntry[];
  truncated: boolean;
  volumes: string[];
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- Core client and reactive state -------------------------------------------------------

let client: IrisClient;
let activeController: AbortController | undefined;
let dataWanted = false;
let toastSeq = 1;
let rpcSeq = 1;
let videoAbort: AbortController | undefined;
let audioAbort: AbortController | undefined;
let videoTask: Promise<void> | undefined;
let audioTask: Promise<void> | undefined;
let audioPlayer: MediaAudioPlayer | undefined;
let screenCanvas: HTMLCanvasElement | null = null;
let lastFrame: ImageFrame | undefined;

export const activeTab = signal<NavTab>("overview");
export const mobileNavOpen = signal(false);
export const deviceRevision = signal(0);
export const wireMode = computed(() => {
  void deviceRevision.value;
  return client.device.wireMode;
});
export const deviceStatus = signal<DeviceStatus | undefined>(undefined);
export const operation = signal<ActiveOperation | null>(null);
export const toasts = signal<ToastItem[]>([]);
export const modal = signal<ModalState | null>(null);
export const reselect = signal<ReselectState | null>(null);

export const videoStreaming = signal(false);
export const audioPlaying = signal(false);
export const hasFrame = signal(false);
export const mediaStatus = signal<MediaStatusInfo>({ kind: "idle" });

export const consoleLogs = signal("");
export const consoleHistory = signal<string[]>([]);

export const filesState = signal<FilesState>({
  stale: true,
  loadFailed: false,
  volume: "",
  dir: "",
  entries: [],
  truncated: false,
  volumes: [],
});

export const selectedFirmwareFile = signal<File | null>(null);
export const selectedIdeaReleaseFolder = signal<File[] | null>(null);
export const selectedPublicKeyFile = signal<File | null>(null);
export const preparedFirmware = signal<PreparedFirmware | null>(null);
export const firmwareInspectError = signal<unknown>(null);
export const installMethod = signal<InstallMethod>("online");
export const saveIdeaToNor = signal(false);
export const installStages = signal<string[]>([]);
export const firmwareResult = signal<FirmwareInstallResult | null>(null);

export const rpcService = signal("0x1201");
export const rpcMethod = signal("2");
export const rpcPayload = signal("");
export const rpcResult = signal<string | null>(null);
export const rpcHistory = signal<RpcHistoryItem[]>([]);

export const isBusy = computed(() => operation.value !== null);

export const isTransportSupported = computed(
  () => typeof navigator !== "undefined" && window.isSecureContext && (transportMode.value === "webusb"
    ? !!(navigator as Navigator & { usb?: unknown }).usb
    : "serial" in navigator),
);
export const transportMode = signal<"webusb" | "webserial">("webusb");
export const usesWebUsb = computed(() => transportMode.value === "webusb");
export const isWebSerialSupported = computed(
  () => typeof navigator !== "undefined" && "serial" in navigator && window.isSecureContext,
);

export const deviceSnapshot = computed(() => {
  void deviceRevision.value;
  const d = client.device;
  const info: DeviceInfo | undefined = d.info;
  const online = d.connected;
  const control = d.hasLink("control");
  const data = d.hasLink("data");
  const dataAvailable = d.canUseData();
  const isMosaico = info?.productContract === "esp-mosaico/v2";
  const status = deviceStatus.value;
  const currentStatus = info && status?.bootId === info.bootId ? status : undefined;
  const capabilities = info
    ? Object.entries(Capability)
        .filter(([, bit]) => d.supports(bit))
        .map(([name]) => name)
    : [];
  return {
    device: d,
    info,
    online,
    control,
    data,
    dataAvailable,
    isMosaico,
    currentStatus,
    capabilities,
  };
});

export function supports(capability: bigint, route: SessionRoute = "any"): boolean {
  void deviceRevision.value;
  if (route === "data") return client.device.canUseData(capability);
  return client.device.supports(capability, route);
}

function bumpDevice() {
  deviceRevision.value += 1;
}

function appendLog(text: string) {
  consoleLogs.value = (consoleLogs.value + text).slice(-65536);
}

function createClient(): IrisClient {
  const current = new IrisClient({ transport: transportMode.value,
    onDeviceSelection: request => requestReselection(request, () => client.requestDevice()),
    onPortSelection: request => requestReselection(request, () => client.requestPort()),
  });
  const decoder = new TextDecoder();
  current.device.on("console", bytes => {
    if (client === current) appendLog(decoder.decode(bytes, { stream: true }));
  });
  current.device.on("frame", frame => {
    if (client !== current || frame.channel !== Channel.LOG || frame.type !== 1 || frame.payload.length < 16) return;
    const length = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength).getUint16(14, true);
    if (length > frame.payload.length - 16) return;
    appendLog(decoder.decode(frame.payload.subarray(16, 16 + length), { stream: true }));
  });
  current.device.on("connection", event => {
    if (client !== current) return;
    if (event.connected && (event.role === "data" || current.device.canUseData(Capability.FILE))) {
      filesState.value = { ...filesState.value, stale: true, loadFailed: false };
    }
    bumpDevice();
  });
  current.device.on("wireModeChanged", () => {
    if (client === current) bumpDevice();
  });
  return current;
}

client = createClient();

// ---- Toasts, modals, and operation lock ---------------------------------------------------

export function pushToast(
  resolveText: (translate: TranslateFn) => string,
  tone: "info" | "warn" | "error" = "info",
) {
  const id = toastSeq++;
  toasts.value = [...toasts.value.slice(-3), { id, tone, resolveText }];
  if (tone === "info") {
    setTimeout(() => dismissToast(id), 5000);
  }
}

export function pushErrorToast(error: unknown) {
  if (usesWebUsb.value && error instanceof DOMException && error.name === "NotFoundError") {
    pushToast(translate => translate("support.usbCancelled"));
    return;
  }
  if (usesWebUsb.value && error instanceof IrisError &&
      (error.code === "PORT_OPEN" || error.code === "UNSUPPORTED")) {
    const linux = error.code === "PORT_OPEN" && /Linux/i.test(navigator.userAgent);
    pushToast(translate => translate("support.webusbHint") +
      (linux ? " " + translate("support.linuxUdev") : ""), "error");
    return;
  }
  const tone = describeError(error, t, transportMode.value).tone;
  pushToast(translate => describeError(error, translate, transportMode.value).text, tone);
}

export function dismissToast(id: number) {
  toasts.value = toasts.value.filter(item => item.id !== id);
}

export function confirmDialog(options: {
  title: string;
  message: string;
  confirmLabel?: string;
  tone?: "primary" | "danger";
}): Promise<boolean> {
  return new Promise(resolve => {
    modal.value = {
      kind: "confirm",
      title: options.title,
      message: options.message,
      confirmLabel: options.confirmLabel ?? t("common.confirm"),
      tone: options.tone ?? "primary",
      resolve: confirmed => {
        modal.value = null;
        resolve(confirmed);
      },
    };
  });
}

export function promptDialog(options: {
  title: string;
  message: string;
  placeholder?: string;
  initialValue?: string;
  confirmLabel?: string;
}): Promise<string | null> {
  return new Promise(resolve => {
    modal.value = {
      kind: "prompt",
      title: options.title,
      message: options.message,
      placeholder: options.placeholder ?? "",
      initialValue: options.initialValue ?? "",
      confirmLabel: options.confirmLabel ?? t("common.confirm"),
      resolve: value => {
        modal.value = null;
        resolve(value);
      },
    };
  });
}

export function cancelOperation() {
  activeController?.abort();
}

function setProgress(
  resolveLabel: (translate: TranslateFn) => string,
  bytes?: number,
  total?: number,
) {
  if (!activeController || !operation.value) return;
  operation.value = {
    ...operation.value,
    resolveLabel,
    bytes,
    total,
  };
}

async function runOperation(
  resolveLabel: (translate: TranslateFn) => string,
  work: (signal: AbortSignal) => Promise<((translate: TranslateFn) => string) | void>,
  options: { cancellable?: boolean } = {},
): Promise<boolean> {
  if (activeController) return false;
  const current = (activeController = new AbortController());
  operation.value = {
    resolveLabel,
    cancellable: options.cancellable ?? false,
  };
  try {
    const successNotice = await work(current.signal);
    if (successNotice) pushToast(successNotice, "info");
    return true;
  } catch (error) {
    pushErrorToast(error);
    return false;
  } finally {
    if (activeController === current) {
      activeController = undefined;
      operation.value = null;
    }
    bumpDevice();
  }
}

// ---- Connection management ----------------------------------------------------------------

async function refreshDeviceStatusInternal(signal: AbortSignal) {
  if (client.device.connected && client.device.supports(Capability.STATUS)) {
    deviceStatus.value = await client.device.control.status({ signal });
  }
}

/** Start the picker synchronously inside the click handler. */
export function connectSelectedPort() {
  if (activeController) return;
  if (!isTransportSupported.value) {
    pushToast(translate => translate("support.unsupported"), "warn");
    return;
  }
  const mode = transportMode.value;
  if (mode === "webusb") {
    const selection = client.requestDevice();
    selection.catch(() => {});
    void runOperation(translate => translate("connection.connecting"), async signal => {
      await client.connectUSB(await selection, signal);
      return finishConnect(signal);
    }).then(ok => { if (ok) loadFilesIfVisible(); });
    return;
  }
  const selection = client.requestPort();
  selection.catch(() => {});
  void runOperation(
    translate => translate("connection.connecting"),
    async signal => {
      await client.connect(await selection, "auto", signal);
      return finishConnect(signal);
    },
  ).then(ok => {
    if (ok) loadFilesIfVisible();
  });
}

async function finishConnect(signal: AbortSignal) {
  dataWanted = client.device.hasLink("data");
  await refreshDeviceStatusInternal(signal);
  const hasCtrl = client.device.hasLink("control");
  const hasData = client.device.hasLink("data");
  return (translate: TranslateFn) => hasCtrl && hasData
    ? translate("connection.connectedBothNotice")
    : hasData
      ? translate(transportMode.value === "webusb" ? "connection.connectedUsbDataNotice" : "connection.connectedDataNotice")
      : translate("connection.connectedControlNotice");
}

export function reconnectDevice() {
  void runOperation(
    translate => translate("connection.reconnecting"),
    async signal => {
      await client.reconnect({ signal, data: dataWanted, timeoutMs: 15000 });
      await refreshDeviceStatusInternal(signal);
      return translate => translate("connection.reconnectedNotice");
    },
    { cancellable: true },
  ).then(ok => {
    if (ok) loadFilesIfVisible();
  });
}

export function refreshDeviceStatus() {
  void runOperation(
    translate => translate("connection.refreshingStatus"),
    refreshDeviceStatusInternal,
  );
}

export async function disconnectDevice() {
  if (activeController) {
    const confirmed = await confirmDialog({
      title: t("connection.disconnectConfirmTitle"),
      message: t("connection.disconnectConfirmBody"),
      confirmLabel: t("common.disconnect"),
      tone: "danger",
    });
    if (!confirmed) return;
  }
  const old = client;
  client = createClient();
  activeController?.abort();
  deviceStatus.value = undefined;
  dataWanted = false;
  filesState.value = {
    stale: true,
    loadFailed: false,
    volume: "",
    dir: "",
    entries: [],
    truncated: false,
    volumes: [],
  };
  await stopMedia();
  await old.close();
  if (activeTab.value !== "firmware") {
    activeTab.value = "overview";
  }
  bumpDevice();
  pushToast(translate => translate("connection.disconnectedNotice"), "info");
}

function requestReselection<T>(request: PortSelectionRequest | DeviceSelectionRequest, pick: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      reselect.value = null;
      request.signal.removeEventListener("abort", aborted);
    };
    const finish = (port?: T, error?: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (port) resolve(port);
      else reject(error ?? new DOMException("Port selection cancelled", "AbortError"));
    };
    const aborted = () => finish(undefined, request.signal.reason);
    if (request.signal.aborted) {
      aborted();
      return;
    }
    request.signal.addEventListener("abort", aborted, { once: true });

    const onChoose = () => {
      if (!reselect.value) return;
      reselect.value = { ...reselect.value, picking: true };
      pick().then(
        port => finish(port),
        error => {
          // Closing the browser port picker does not abandon the installation.
          if (error instanceof DOMException && error.name === "NotFoundError") {
            if (reselect.value) reselect.value = { ...reselect.value, picking: false };
            return;
          }
          finish(undefined, error);
        },
      );
    };

    reselect.value = {
      role: request.role,
      deviceId: request.deviceId,
      reason: request.reason,
      picking: false,
      onChoose,
      onCancel: () => finish(),
    };
  });
}

export function setTransportMode(mode: "webusb" | "webserial") {
  if (activeController || client.device.connected) return;
  transportMode.value = mode;
  client = createClient();
  bumpDevice();
}

// ---- Navigation ---------------------------------------------------------------------------

export function selectTab(tab: NavTab) {
  activeTab.value = tab;
  mobileNavOpen.value = false;
  if (tab === "files") loadFilesIfVisible();
}

// ---- Screen and Audio ---------------------------------------------------------------------

export function registerScreenCanvas(canvas: HTMLCanvasElement | null) {
  screenCanvas = canvas;
  if (canvas && lastFrame) {
    void drawImageFrame(canvas, lastFrame);
  }
}

async function renderFrame(frame: ImageFrame) {
  lastFrame = frame;
  hasFrame.value = true;
  if (screenCanvas) {
    await drawImageFrame(screenCanvas, frame);
  }
}

export async function stopVideo() {
  videoAbort?.abort();
  await videoTask;
}

export async function stopAudio() {
  audioAbort?.abort();
  await audioPlayer?.close();
  await audioTask;
}

export async function stopMedia() {
  await Promise.all([stopVideo(), stopAudio()]);
}

export function captureScreenshot() {
  void runOperation(
    translate => translate("screen.capturing"),
    async signal => {
      const snapshot = await client.device.media.screenshot({}, { signal });
      await renderFrame(snapshot);
      mediaStatus.value = {
        kind: "snapshot",
        width: snapshot.description.width,
        height: snapshot.description.height,
        timestamp: new Date(),
      };
    },
  );
}

export function toggleScreenMirror() {
  if (videoTask) {
    void stopVideo();
    return;
  }
  const abort = (videoAbort = new AbortController());
  videoStreaming.value = true;
  mediaStatus.value = { kind: "starting" };
  videoTask = (async () => {
    try {
      for await (const frame of client.device.media.frames(
        Channel.SCREEN,
        {},
        { signal: abort.signal },
      )) {
        await renderFrame(frame);
        mediaStatus.value = {
          kind: "mirror",
          frameId: frame.frameId,
          width: frame.description.width,
          height: frame.description.height,
          dropped: frame.dropped,
        };
      }
    } catch (error) {
      if (!abort.signal.aborted) pushErrorToast(error);
    } finally {
      videoTask = undefined;
      videoAbort = undefined;
      videoStreaming.value = false;
      mediaStatus.value = { kind: "stopped" };
      bumpDevice();
    }
  })();
}

export function toggleDeviceAudio() {
  if (audioTask) {
    void stopAudio();
    return;
  }
  const abort = (audioAbort = new AbortController());
  const current = (audioPlayer = new MediaAudioPlayer());
  const started = current.start(); // Resume AudioContext synchronously in user gesture.
  audioPlaying.value = true;
  audioTask = (async () => {
    try {
      await started;
      for await (const chunk of client.device.media.mirror(
        Channel.AUDIO,
        { width: 16000, height: 1, stride: 2, format: MediaFormat.PCM_S16LE },
        { signal: abort.signal },
      )) {
        await current.write(chunk, abort.signal);
      }
    } catch (error) {
      if (!abort.signal.aborted) pushErrorToast(error);
    } finally {
      await current.close();
      audioTask = undefined;
      audioAbort = undefined;
      if (audioPlayer === current) audioPlayer = undefined;
      audioPlaying.value = false;
      bumpDevice();
    }
  })();
}

export function saveScreenPng() {
  screenCanvas?.toBlob(blob => {
    if (blob) saveBlob(blob, `screen-${Date.now()}.png`);
  }, "image/png");
}

export function formatMediaStatusText(translate: TranslateFn): string {
  const s = mediaStatus.value;
  switch (s.kind) {
    case "idle":
      return "";
    case "starting":
      return translate("screen.startingMirror");
    case "stopped":
      return translate("screen.mirrorStopped");
    case "snapshot":
      return translate("screen.snapshotStatus", {
        width: s.width ?? 0,
        height: s.height ?? 0,
        time: s.timestamp ? formatClock(s.timestamp) : "",
      });
    case "mirror": {
      const base = translate("screen.mirrorStatus", {
        frameId: s.frameId ?? 0,
        width: s.width ?? 0,
        height: s.height ?? 0,
      });
      return s.dropped ? base + translate("screen.mirrorDropped", { dropped: s.dropped }) : base;
    }
  }
}

// ---- Console ------------------------------------------------------------------------------

export async function sendConsoleCommand(line: string): Promise<boolean> {
  const trimmed = line.trim();
  if (!trimmed) return false;
  try {
    await client.device.control.consoleWrite(line);
    appendLog(`> ${line}\n`);
    const prev = consoleHistory.value;
    if (prev[0] !== line) {
      consoleHistory.value = [line, ...prev.slice(0, 49)];
    }
    return true;
  } catch (error) {
    pushErrorToast(error);
    return false;
  }
}

export async function enterDataMode(): Promise<void> {
  if (operation.value) return;
  try {
    await client.device.enterDataMode();
  } catch (error) {
    pushErrorToast(error);
  }
}

export async function exitDataMode(): Promise<void> {
  if (operation.value) return;
  try {
    await client.device.exitDataMode();
  } catch (error) {
    pushErrorToast(error);
  }
}

export function clearConsoleLogs() {
  consoleLogs.value = "";
}

export function exportConsoleLogs() {
  const blob = new Blob([consoleLogs.value], { type: "text/plain;charset=utf-8" });
  saveBlob(blob, `iris-console-${Date.now()}.log`);
}

// ---- Files --------------------------------------------------------------------------------

const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

async function loadDirectoryInternal(signal: AbortSignal) {
  const state = filesState.value;
  const entries: FileEntry[] = [];
  let truncated = false;
  for await (const entry of client.device.files.list(state.volume, state.dir, { signal })) {
    entries.push(entry);
    if (entries.length >= 1000) {
      truncated = true;
      break;
    }
  }
  entries.sort((a, b) =>
    a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1,
  );
  filesState.value = {
    ...filesState.value,
    entries,
    truncated,
  };
}

export function loadFilesIfVisible() {
  if (
    activeTab.value !== "files" ||
    !filesState.value.stale ||
    !client.device.canUseData(Capability.FILE)
  ) {
    return;
  }
  void runOperation(
    translate => translate("files.loadingList"),
    async signal => {
      filesState.value = { ...filesState.value, loadFailed: false };
      try {
        const { volumes } = await client.device.files.volumes({ signal });
        const volumeIds = volumes.map(v => v.id);
        const volume = volumeIds[0] ?? "";
        filesState.value = {
          ...filesState.value,
          volumes: volumeIds,
          volume,
          dir: "",
          entries: [],
          truncated: false,
        };
        if (volume) await loadDirectoryInternal(signal);
        filesState.value = { ...filesState.value, stale: false, loadFailed: false };
      } catch (error) {
        filesState.value = { ...filesState.value, stale: true, loadFailed: true };
        throw error;
      }
    },
  );
}

export function selectFileVolume(volume: string) {
  filesState.value = {
    ...filesState.value,
    volume,
    dir: "",
    entries: [],
    truncated: false,
  };
  void runOperation(translate => translate("files.loadingDir"), loadDirectoryInternal);
}

export function openFileDirectory(dir: string) {
  const previous = filesState.value.dir;
  filesState.value = { ...filesState.value, dir };
  void runOperation(translate => translate("files.loadingDir"), loadDirectoryInternal).then(ok => {
    if (!ok) {
      filesState.value = { ...filesState.value, dir: previous };
    }
  });
}

export function refreshFiles() {
  if (filesState.value.stale) {
    loadFilesIfVisible();
    return;
  }
  void runOperation(translate => translate("files.loadingDir"), loadDirectoryInternal);
}

export async function createFolder() {
  const state = filesState.value;
  const currentPath = `${state.volume}:/${state.dir}`;
  const raw = await promptDialog({
    title: t("files.mkdirTitle"),
    message: t("files.mkdirMessage", { path: currentPath }),
    placeholder: t("files.mkdirPlaceholder"),
    confirmLabel: t("files.mkdir"),
  });
  const name = raw?.trim();
  if (!name) return;
  if (name.includes("/") || name === "." || name === "..") {
    pushToast(translate => translate("files.mkdirInvalid"), "error");
    return;
  }
  void runOperation(
    translate => translate("files.mkdirWorking", { name }),
    async signal => {
      await client.device.files.mkdir(state.volume, joinPath(state.dir, name), { signal });
      await loadDirectoryInternal(signal);
      return translate => translate("files.mkdirDone", { name });
    },
  );
}

export async function uploadDeviceFile(file: File) {
  const state = filesState.value;
  const path = joinPath(state.dir, file.name);
  const existing = state.entries.find(entry => entry.name === file.name);
  if (existing?.kind === "directory") {
    pushToast(translate => translate("files.conflictDirectory", { name: file.name }), "error");
    return;
  }
  if (existing) {
    const confirmed = await confirmDialog({
      title: t("files.overwriteTitle"),
      message: t("files.overwriteBody", { path }),
      confirmLabel: t("common.confirm"),
    });
    if (!confirmed) return;
  }
  void runOperation(
    translate => translate("files.uploading", { name: file.name }),
    async signal => {
      await client.device.files.write(state.volume, path, file, {
        signal,
        overwrite: !!existing,
        ifMatch: existing?.etag,
        onProgress: p =>
          setProgress(
            translate => translate("files.uploadingProgress", { name: file.name }),
            Number(p.bytes),
            Number(p.total),
          ),
      });
      await loadDirectoryInternal(signal);
      return translate =>
        translate("files.uploaded", { path, size: formatBytes(file.size) });
    },
    { cancellable: true },
  );
}

export function downloadDeviceFile(entry: FileEntry) {
  const state = filesState.value;
  const path = joinPath(state.dir, entry.name);
  void runOperation(
    translate => translate("files.downloading", { name: entry.name }),
    async signal => {
      const parts: Uint8Array<ArrayBuffer>[] = [];
      for await (const chunk of client.device.files.read(state.volume, path, {
        signal,
        onProgress: p =>
          setProgress(
            translate => translate("files.downloadingProgress", { name: entry.name }),
            Number(p.bytes),
            Number(p.total),
          ),
      })) {
        parts.push(chunk.slice());
      }
      const blob = new Blob(parts);
      saveBlob(blob, entry.name);
      return translate =>
        translate("files.downloaded", { name: entry.name, size: formatBytes(blob.size) });
    },
    { cancellable: true },
  );
}

export async function renameDeviceEntry(entry: FileEntry) {
  const state = filesState.value;
  const raw = await promptDialog({
    title: t("files.renameTitle"),
    message: t("files.renameMessage", { name: entry.name }),
    placeholder: t("files.renamePlaceholder"),
    initialValue: entry.name,
    confirmLabel: t("common.rename"),
  });
  const nextName = raw?.trim();
  if (!nextName || nextName === entry.name) return;
  if (nextName.includes("/") || nextName === "." || nextName === "..") {
    pushToast(translate => translate("files.renameInvalid"), "error");
    return;
  }
  const source = joinPath(state.dir, entry.name);
  const destination = joinPath(state.dir, nextName);
  void runOperation(
    translate => translate("files.renameWorking", { from: entry.name, to: nextName }),
    async signal => {
      await client.device.files.rename(state.volume, source, destination, { signal });
      await loadDirectoryInternal(signal);
      return translate => translate("files.renameDone", { to: nextName });
    },
  );
}

export async function deleteDeviceEntry(entry: FileEntry) {
  const state = filesState.value;
  const path = joinPath(state.dir, entry.name);
  const confirmed = await confirmDialog({
    title: t("files.deleteTitle"),
    message:
      entry.kind === "directory"
        ? t("files.deleteDirBody", { path })
        : t("files.deleteFileBody", { path }),
    confirmLabel: t("common.delete"),
    tone: "danger",
  });
  if (!confirmed) return;
  void runOperation(
    translate => translate("files.deleting", { name: entry.name }),
    async signal => {
      await client.device.files.delete(state.volume, path, { signal });
      await loadDirectoryInternal(signal);
      return translate => translate("files.deleted", { path });
    },
  );
}

// ---- Firmware Update ----------------------------------------------------------------------

export function availableInstallMethods(prepared: PreparedFirmware | null): InstallMethod[] {
  if (!prepared) return [];
  if (prepared.kind === "idea-release") return ["idea-release"];
  return prepared.kind === "bundle" ? ["online", "nand", "ideas"] : ["recovery", "application"];
}

export function getInstallMethodBlocker(
  prepared: PreparedFirmware | null,
  method: InstallMethod,
  translate: TranslateFn = t,
): string | undefined {
  if (!prepared) return undefined;
  const d = client.device;
  const isMosaico = d.info?.productContract === "esp-mosaico/v2";
  if (method === "idea-release" && prepared.kind === "idea-release") {
    if (d.info && !isMosaico) return translate("firmware.blockerNandMosaico");
    if (d.connected && d.info?.firmwareRole !== 2) return translate("firmware.blockerNandRole");
    if (!d.canUseData(Capability.FILE)) return translate("firmware.blockerNoFileService");
    if (!d.supports(Capability.RPC)) return translate("firmware.blockerNoRpc");
  } else if ((method === "nand" || method === "ideas") && prepared.kind === "bundle") {
    if (prepared.bundle.signatureVerified) return translate("firmware.blockerNandSigned");
    if (method === "ideas" && !isIdeaBundleCompatible(prepared.bundle))
      return translate("firmware.blockerIdeaBundle");
    if (d.info && !isMosaico) return translate("firmware.blockerNandMosaico");
    if (d.connected && d.info?.firmwareRole !== 2) return translate("firmware.blockerNandRole");
    if (!d.canUseData(Capability.FILE)) {
      return translate("firmware.blockerNoFileService");
    }
  } else if (d.canUseData()) {
    const enterRecovery =
      d.info?.firmwareRole !== 2 && (prepared.kind === "bundle" || method === "recovery");
    if (enterRecovery && !d.supports(Capability.RPC)) {
      return translate("firmware.blockerNoRpc");
    }
    if (
      !enterRecovery &&
      !d.canUseData(prepared.kind === "bundle" ? Capability.SYSTEM_UPDATE : Capability.OTA)
    ) {
      return translate("firmware.blockerNoUpdateCap");
    }
  }
  return undefined;
}

export async function inspectFirmwareFiles(
  fwFile: File | null = selectedFirmwareFile.value,
  keyFile: File | null = selectedPublicKeyFile.value,
) {
  if (!fwFile && selectedIdeaReleaseFolder.value) {
    await inspectIdeaReleaseFolder(selectedIdeaReleaseFolder.value, keyFile);
    return;
  }
  selectedFirmwareFile.value = fwFile;
  if (fwFile) selectedIdeaReleaseFolder.value = null;
  selectedPublicKeyFile.value = keyFile;
  preparedFirmware.value = null;
  saveIdeaToNor.value = false;
  firmwareInspectError.value = null;
  firmwareResult.value = null;
  installStages.value = [];
  if (!fwFile) return;

  await runOperation(
    translate => translate("firmware.inspecting"),
    async signal => {
      try {
        let next: PreparedFirmware;
        if (/\.bin$/i.test(fwFile.name)) {
          if (fwFile.size > 16 * 1024 * 1024) {
            throw new Error(t("firmware.imageTooLarge"));
          }
          next = {
            kind: "image",
            file: fwFile,
            image: inspectFirmware(new Uint8Array(await fwFile.arrayBuffer())),
          };
        } else if (/\.zip$/i.test(fwFile.name)) {
          const input = await parseIdeaReleaseZip(new Uint8Array(await fwFile.arrayBuffer()), signal);
          const trustedPublicKeys = keyFile ? await parseIdeaReleaseKeys(keyFile, input.signature) : undefined;
          const pkg = await inspectIdeaRelease(input, trustedPublicKeys ? { trustedPublicKeys } : {});
          next = {
            kind: "idea-release",
            label: fwFile.name,
            size: fwFile.size,
            pkg,
            source: { kind: "zip", file: fwFile },
          };
        } else {
          next = {
            kind: "bundle",
            file: fwFile,
            bundle: await inspectIrisFw(fwFile, {
              signal,
              trustedPublicKey: keyFile ? await keyFile.text() : undefined,
            }),
          };
        }
        preparedFirmware.value = next;
        const methods = availableInstallMethods(next);
        if (!methods.includes(installMethod.value)) {
          installMethod.value = methods[0]!;
        }
      } catch (error) {
        firmwareInspectError.value = error;
      }
    },
  );
}

export async function inspectIdeaReleaseFolder(
  fileList: FileList | File[],
  keyFile: File | null = selectedPublicKeyFile.value,
) {
  const files = Array.from(fileList);
  if (!files.length) return;
  selectedFirmwareFile.value = null;
  selectedIdeaReleaseFolder.value = files;
  selectedPublicKeyFile.value = keyFile;
  preparedFirmware.value = null;
  saveIdeaToNor.value = false;
  firmwareInspectError.value = null;
  firmwareResult.value = null;
  installStages.value = [];

  await runOperation(
    translate => translate("firmware.inspecting"),
    async signal => {
      try {
        const input = await parseIdeaReleaseFiles(files, signal);
        const trustedPublicKeys = keyFile ? await parseIdeaReleaseKeys(keyFile, input.signature) : undefined;
        const pkg = await inspectIdeaRelease(input, trustedPublicKeys ? { trustedPublicKeys } : {});
        const firstRel = files[0]?.webkitRelativePath;
        const folderName = firstRel && firstRel.includes("/") ? firstRel.split("/")[0]! : "IDEA release";
        const next: PreparedFirmware = {
          kind: "idea-release",
          label: folderName,
          size: files.reduce((sum, f) => sum + f.size, 0),
          pkg,
          source: { kind: "folder", files },
        };
        preparedFirmware.value = next;
        installMethod.value = "idea-release";
      } catch (error) {
        firmwareInspectError.value = error;
      }
    },
  );
}

export function clearFirmwarePublicKey() {
  if (selectedIdeaReleaseFolder.value && !selectedFirmwareFile.value) {
    void inspectIdeaReleaseFolder(selectedIdeaReleaseFolder.value, null);
    return;
  }
  void inspectFirmwareFiles(selectedFirmwareFile.value, null);
}

export async function startFirmwareInstall() {
  const target = preparedFirmware.value;
  const info = client.device.info;
  if (!target || !info) return;
  const method = installMethod.value;
  const installNor = saveIdeaToNor.value;
  const targetLabel = target.kind === "idea-release" ? target.label : target.file.name;

  const methodTitleKey: Record<InstallMethod, string> = {
    online: "firmware.methodOnlineTitle",
    nand: "firmware.methodNandTitle",
    ideas: "firmware.methodIdeasTitle",
    "idea-release": "firmware.methodIdeaReleaseTitle",
    recovery: "firmware.methodRecoveryTitle",
    application: "firmware.methodAppTitle",
  };

  const confirmMessage =
    target.kind === "idea-release"
      ? t(installNor ? "firmware.confirmIdeaReleaseNorBody" : "firmware.confirmIdeaReleaseBody", {
          file: targetLabel,
          code: target.pkg.code,
        })
      : method === "ideas"
        ? t(installNor ? "firmware.confirmIdeaNorBody" : "firmware.confirmIdeaBody", { file: targetLabel })
        : t("firmware.confirmBody", { file: targetLabel, method: t(methodTitleKey[method]) });

  const confirmLabel =
    target.kind === "idea-release"
      ? t("firmware.importIdeaReleaseButton")
      : t(method === "ideas" ? "firmware.saveIdeaButton" : "firmware.installButton");

  const confirmed = await confirmDialog({
    title: t("firmware.confirmTitle", { target: info.projectName || info.deviceId }),
    message: confirmMessage,
    confirmLabel,
  });
  if (!confirmed) return;

  firmwareResult.value = null;
  installStages.value = [];

  void runOperation(
    translate => translate("firmware.installing"),
    async signal => {
      await stopMedia();
      const recordStage = (stage: string) => {
        if (!installStages.value.includes(stage)) {
          installStages.value = [...installStages.value, stage];
        }
      };
      const onStage = (stage: string) => {
        recordStage(stage);
        setProgress(translate => stageLabel(stage, translate));
      };
      const onProgress = (p: { stage: string; bytes: number; total: number }) => {
        recordStage(p.stage);
        setProgress(translate => stageLabel(p.stage, translate), p.bytes, p.total);
      };

      try {
        let outcome: { verified: true; info: DeviceStatus };
        const isMosaico = info.productContract === "esp-mosaico/v2";
        if (target.kind === "image") {
          outcome = await new OtaWorkflow(client).install(target.file, {
            signal,
            executionMode: method === "application" ? "application" : "recovery",
            onStage,
            onProgress,
          });
        } else if (target.kind === "idea-release") {
          outcome = await new MosaicoClient(client).importIdeaRelease(target.pkg, {
            signal,
            installNor,
            onStage,
            onProgress,
          });
        } else if (method === "ideas") {
          outcome = await new MosaicoClient(client).saveToIdeas(target.bundle, {
            signal, installNor, onStage, onProgress,
          });
        } else if (method === "nand") {
          onStage("staging");
          outcome = await new MosaicoClient(client).installViaNand(target.bundle, {
            signal,
            onStage,
            onProgress,
          });
        } else {
          outcome = await (
            isMosaico ? new MosaicoClient(client) : new UpdateWorkflow(client)
          ).install(target.bundle, { signal, onStage, onProgress });
        }
        recordStage("verified");
        deviceStatus.value = outcome.info;
        const ideaCode = target.kind === "idea-release" ? target.pkg.code : undefined;
        firmwareResult.value = {
          kind: "success",
          outcome,
          method,
          installedNor: (method === "ideas" || method === "idea-release") && installNor,
          ideaCode,
        };
        return translate =>
          method === "idea-release"
            ? translate("firmware.resultIdeaReleaseNotice", { code: ideaCode ?? "" })
            : translate(method === "ideas" ? "firmware.resultIdeasNotice" : "firmware.resultSuccessNotice");
      } catch (error) {
        firmwareResult.value = { kind: "error", error };
        throw error;
      }
    },
    { cancellable: true },
  );
}

// ---- Advanced RPC -------------------------------------------------------------------------

export function invokeRpc() {
  const serviceText = rpcService.value.trim();
  const methodText = rpcMethod.value.trim();
  const payloadText = rpcPayload.value;

  void runOperation(
    translate => translate("advanced.calling"),
    async signal => {
      const service = Number(serviceText);
      const method = Number(methodText);
      if (
        !Number.isInteger(service) ||
        service < 1 ||
        service > 0xffff ||
        !Number.isInteger(method) ||
        method < 1 ||
        method > 0xffff
      ) {
        throw new Error(t("advanced.invalidIds"));
      }
      const cleaned = payloadText.replace(/\s/g, "");
      if (!/^(?:[0-9a-f]{2})*$/i.test(cleaned)) {
        throw new Error(t("advanced.invalidPayload"));
      }
      const response = await client.device.control.rpc(service, method, unhex(cleaned), { signal });
      const formatted = response.length ? hex(response) : "";
      rpcResult.value = formatted;
      rpcHistory.value = [
        {
          id: rpcSeq++,
          service: serviceText,
          method: methodText,
          payload: payloadText.trim(),
          response: formatted,
          timestamp: new Date(),
        },
        ...rpcHistory.value.slice(0, 9),
      ];
    },
  );
}

export function getDeviceStatusFieldPresence(status: DeviceStatus | undefined, tag: number) {
  return !!status?.fields.has(tag);
}

export const StatusTags = TlvTag;

// Clean up open serial links and media streams on tab unload.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    activeController?.abort();
    void stopMedia();
    void client.close();
  });
}
