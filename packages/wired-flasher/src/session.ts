import {
  DeviceError,
  IrisClient,
  IrisError,
  type DeviceInfo,
  type LinkRole,
  type SerialOpenOptions,
  type SerialPortLike,
  type SerialProvider,
} from "esp-iris-tools";
import type { IrisFwBundle } from "esp-iris-tools/bundle";
import {
  MosaicoClient,
  type IdeaImportOptions,
  type IdeaReleaseImportOptions,
  type IdeaReleasePackage,
  type IdeaStatus,
  type NandProgress,
} from "esp-iris-tools/mosaico";
import { describeSerialPort, isVibeTinyUsbPort, SERIAL_FILTERS } from "./constants";
import {
  isAbortError,
  mapInstallError,
  throwIfAborted,
  WiredFlasherError,
  type WiredFlashLogEntry,
  type WiredFlashLogFn,
} from "./errors";
import type { PreparedIdeaPackage } from "./package";

export type VibeChannel = "data" | "console";

export interface ProbeResult {
  readonly vibeChannel: VibeChannel;
  readonly deviceLabel: string;
  readonly portLabel: string;
  readonly firmwareVersion?: string;
}

export interface InstallProgress {
  readonly stage: string;
  readonly percent: number;
  readonly label: string;
  readonly bytesWritten?: number;
  readonly bytesTotal?: number;
}

export interface InstallResult {
  readonly ideaCode: string;
  readonly installedNor: false;
  readonly vibeChannel: VibeChannel;
}

export interface MosaicoInstallerLike {
  ideaImportStatus?: (options?: {
    signal?: AbortSignal;
    deadlineMs?: number;
  }) => Promise<Pick<IdeaStatus, "import_release" | "flash_size" | "release_key_ids">>;
  saveToIdeas(
    bundle: IrisFwBundle,
    options?: IdeaImportOptions,
  ): Promise<{ verified: true; imported: true; installedNor: boolean }>;
  importIdeaRelease(
    pkg: IdeaReleasePackage,
    options?: IdeaReleaseImportOptions,
  ): Promise<{ verified: true; imported: true; code: string; releaseId: string; installedNor: boolean }>;
}

export interface IrisClientLike {
  readonly device: {
    readonly info?: Pick<DeviceInfo, "firmwareRole" | "appVersion" | "projectName" | "chipTarget">;
    hasLink(role: LinkRole): boolean;
    canUseData(capability?: bigint): boolean;
  };
  connect(port: SerialPortLike, role?: LinkRole | "auto", signal?: AbortSignal): Promise<IrisClientLike["device"]>;
  close(): Promise<void>;
  ideaImportStatus?: MosaicoInstallerLike["ideaImportStatus"];
  saveToIdeas?: MosaicoInstallerLike["saveToIdeas"];
  importIdeaRelease?: MosaicoInstallerLike["importIdeaRelease"];
}

export interface WiredFlashSessionOptions {
  onLog?: WiredFlashLogFn;
  mirrorToConsole?: boolean;
  vibeHandshakeTimeoutMs?: number;
  serial?: SerialProvider;
  createIrisClient?: (options: { handshakeTimeoutMs: number; serialOptions: SerialOpenOptions }) => IrisClientLike;
  createMosaicoClient?: (client: IrisClientLike) => MosaicoInstallerLike;
}

export interface ProbeOptions {
  signal?: AbortSignal;
  requireSignedRelease?: boolean;
}

export interface InstallSessionOptions {
  signal?: AbortSignal;
  onProgress?: (progress: InstallProgress) => void;
}

const DEFAULT_VIBE_HANDSHAKE_TIMEOUT_MS = 2500;
const VIBE_MODE_FIRMWARE_ROLE = 2;
const ESP_ERR_NOT_FOUND = 0x105;
const ESP_ERR_NOT_SUPPORTED = 0x106;
const VIBE_UPGRADE_MESSAGE = "请升级 Vibe Mode 至 0.6.0 或更高版本以使用此功能";

function defaultCreateIrisClient(options: {
  handshakeTimeoutMs: number;
  serialOptions: SerialOpenOptions;
}): IrisClientLike {
  return new IrisClient({
    transport: "webserial",
    handshakeTimeoutMs: options.handshakeTimeoutMs,
    serialOptions: options.serialOptions,
  });
}

async function ensurePortClosed(port: SerialPortLike | null): Promise<void> {
  if (!port) return;
  if (port.readable || port.writable) {
    try {
      await port.close();
    } catch {
      // Ignore already-closed or detached port errors.
    }
  }
}

function mapVibeProgress(
  stage: "staging" | "saving-idea" | "checking-nand" | "verified",
  progress?: NandProgress,
): InstallProgress {
  const ratio = progress && progress.total > 0 ? Math.max(0, Math.min(1, progress.bytes / progress.total)) : 0;
  if (stage === "staging") {
    return {
      stage,
      label: "正在传输应用…",
      percent: ratio * 70,
      bytesWritten: progress?.bytes,
      bytesTotal: progress?.total,
    };
  }
  if (stage === "saving-idea") {
    return {
      stage,
      label: "正在保存应用…",
      percent: 70 + ratio * 20,
      bytesWritten: progress?.bytes,
      bytesTotal: progress?.total,
    };
  }
  if (stage === "checking-nand") {
    return {
      stage,
      label: "正在校验文件…",
      percent: 90 + ratio * 8,
      bytesWritten: progress?.bytes,
      bytesTotal: progress?.total,
    };
  }
  return {
    stage: "verified",
    label: "烧录完成",
    percent: 100,
  };
}

export class WiredFlashSession {
  private readonly options: WiredFlashSessionOptions;
  private irisClient: IrisClientLike | null = null;
  private activePort: SerialPortLike | null = null;
  private lastProbe: ProbeResult | null = null;

  constructor(options: WiredFlashSessionOptions = {}) {
    this.options = options;
  }

  get connected(): boolean {
    return this.irisClient !== null && this.lastProbe !== null;
  }

  get probeResult(): ProbeResult | null {
    return this.lastProbe;
  }

  get port(): SerialPortLike | null {
    return this.activePort;
  }

  private emitLog(entry: WiredFlashLogEntry): void {
    if (this.options.mirrorToConsole !== false) {
      const formatted = `[wired-flasher:${entry.source}] ${entry.message}`;
      if (entry.level === "error") console.error(formatted);
      else if (entry.level === "warn") console.warn(formatted);
      else console.info(formatted);
    }
    this.options.onLog?.(entry);
  }

  private log(level: WiredFlashLogEntry["level"], source: WiredFlashLogEntry["source"], message: string): void {
    this.emitLog({ timestamp: Date.now(), level, source, message });
  }

  async requestPort(): Promise<SerialPort> {
    const serial =
      this.options.serial ??
      (typeof navigator !== "undefined" && "serial" in navigator
        ? (navigator.serial as unknown as SerialProvider)
        : undefined);

    if (!serial || typeof serial.requestPort !== "function") {
      throw new WiredFlasherError(
        "UNSUPPORTED_BROWSER",
        "当前浏览器不支持 Web Serial API，请使用桌面版 Chrome 或 Edge 并通过 HTTPS 访问",
      );
    }

    try {
      const port = await serial.requestPort({ filters: [...SERIAL_FILTERS] });
      this.log("info", "session", `Selected serial port: ${describeSerialPort(port)}`);
      return port as unknown as SerialPort;
    } catch (error) {
      if (
        (error instanceof DOMException && error.name === "NotFoundError") ||
        (error && typeof error === "object" && (error as { name?: string }).name === "NotFoundError")
      ) {
        throw new WiredFlasherError("USER_CANCELLED", "已取消选择串口设备", error);
      }
      if (error instanceof WiredFlasherError) throw error;
      throw new WiredFlasherError(
        "PROBE_FAILED",
        `选择串口失败: ${error instanceof Error ? error.message : String(error)}`,
        error,
      );
    }
  }

  private resolveMosaicoInstaller(client: IrisClientLike): MosaicoInstallerLike {
    if (this.options.createMosaicoClient) {
      return this.options.createMosaicoClient(client);
    }
    if (typeof client.saveToIdeas === "function" && typeof client.importIdeaRelease === "function") {
      return {
        ideaImportStatus: client.ideaImportStatus ? o => client.ideaImportStatus!(o) : undefined,
        saveToIdeas: (b, o) => client.saveToIdeas!(b, o),
        importIdeaRelease: (r, o) => client.importIdeaRelease!(r, o),
      };
    }
    return new MosaicoClient(client as unknown as IrisClient);
  }

  private async verifyVibeIdeaImportSupport(
    client: IrisClientLike,
    port: SerialPortLike,
    options: ProbeOptions,
  ): Promise<void> {
    const mosaico = this.resolveMosaicoInstaller(client);
    if (typeof mosaico.ideaImportStatus !== "function") {
      return;
    }

    try {
      const status = await mosaico.ideaImportStatus({ signal: options.signal, deadlineMs: 2000 });
      if (options.requireSignedRelease && status.import_release !== true) {
        this.log(
          "warn",
          "iris",
          `Vibe Mode reports import_release=${String(status.import_release)}; signed IDEA release import unsupported`,
        );
        await client.close().catch(() => {});
        await ensurePortClosed(port);
        throw new WiredFlasherError("IDEA_IMPORT_UNSUPPORTED", VIBE_UPGRADE_MESSAGE);
      }
    } catch (error) {
      if (error instanceof WiredFlasherError) throw error;
      if (isAbortError(error) || options.signal?.aborted) {
        await client.close().catch(() => {});
        await ensurePortClosed(port);
        throw error;
      }
      if (
        (error instanceof DeviceError &&
          (error.deviceCode === ESP_ERR_NOT_FOUND || error.deviceCode === ESP_ERR_NOT_SUPPORTED)) ||
        (error instanceof IrisError && error.code === "NOT_SUPPORTED")
      ) {
        this.log("warn", "iris", `Vibe Mode IDEA import RPC 0x1202/12 unavailable (${error.message}); disconnecting`);
        await client.close().catch(() => {});
        await ensurePortClosed(port);
        throw new WiredFlasherError("IDEA_IMPORT_UNSUPPORTED", VIBE_UPGRADE_MESSAGE, error);
      }
      this.log(
        "warn",
        "iris",
        `IDEA import status probe returned non-fatal error (${error instanceof Error ? error.message : String(error)}); continuing`,
      );
    }
  }

  async probeAndConnect(port: SerialPortLike, options: ProbeOptions = {}): Promise<ProbeResult> {
    await this.disconnect();
    throwIfAborted(options.signal);

    const portLabel = describeSerialPort(port);
    const signals = isVibeTinyUsbPort(port) ? "cdc" : "preserve";
    const handshakeTimeoutMs = this.options.vibeHandshakeTimeoutMs ?? DEFAULT_VIBE_HANDSHAKE_TIMEOUT_MS;
    const createIris = this.options.createIrisClient ?? defaultCreateIrisClient;
    const irisClient = createIris({
      handshakeTimeoutMs,
      serialOptions: { signals },
    });

    this.log(
      "info",
      "iris",
      `Connecting to Vibe Mode on ${portLabel} (signals=${signals}, timeout=${handshakeTimeoutMs}ms)`,
    );
    try {
      const device = await irisClient.connect(port, "auto", options.signal);
      if (device.info?.firmwareRole === VIBE_MODE_FIRMWARE_ROLE) {
        if (device.hasLink("data")) {
          await this.verifyVibeIdeaImportSupport(irisClient, port, options);
          this.irisClient = irisClient;
          this.activePort = port;
          this.lastProbe = {
            vibeChannel: "data",
            deviceLabel: "ESP-Mosaico",
            portLabel,
            firmwareVersion: device.info.appVersion,
          };
          this.log("info", "iris", `Connected to Vibe Mode v${device.info.appVersion ?? "unknown"} via data channel`);
          return this.lastProbe;
        }

        if (device.hasLink("control")) {
          if (device.canUseData()) {
            await this.verifyVibeIdeaImportSupport(irisClient, port, options);
            this.irisClient = irisClient;
            this.activePort = port;
            this.lastProbe = {
              vibeChannel: "console",
              deviceLabel: "ESP-Mosaico",
              portLabel,
              firmwareVersion: device.info.appVersion,
            };
            this.log(
              "info",
              "iris",
              `Connected to Vibe Mode v${device.info.appVersion ?? "unknown"} via console channel (CONSOLE_DATA_SWITCH supported)`,
            );
            return this.lastProbe;
          }

          this.log(
            "warn",
            "iris",
            `Connected to Vibe Mode v${device.info.appVersion ?? "unknown"} console channel without CONSOLE_DATA_SWITCH; disconnecting`,
          );
          await irisClient.close().catch(() => {});
          await ensurePortClosed(port);
          throw new WiredFlasherError("CONSOLE_DATA_UNSUPPORTED", VIBE_UPGRADE_MESSAGE);
        }
      }

      this.log(
        "warn",
        "iris",
        `Connected device is not Vibe Mode (firmwareRole=${String(device.info?.firmwareRole ?? "unknown")}); closing port`,
      );
      await irisClient.close().catch(() => {});
      await ensurePortClosed(port);
      throw new WiredFlasherError("PROBE_FAILED", "未检测到 Vibe Mode 设备");
    } catch (error) {
      if (error instanceof WiredFlasherError) throw error;
      await irisClient.close().catch(() => {});
      await ensurePortClosed(port);
      if (isAbortError(error) || options.signal?.aborted) throw error;
      this.log("error", "iris", `Vibe Mode probe failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new WiredFlasherError("PROBE_FAILED", "未检测到 Vibe Mode 设备", error);
    }
  }

  async install(pkg: PreparedIdeaPackage, options: InstallSessionOptions = {}): Promise<InstallResult> {
    throwIfAborted(options.signal);
    const client = this.irisClient;
    const probe = this.lastProbe;
    if (!client || !probe) {
      throw new WiredFlasherError("FLASH_FAILED", "尚未连接 Vibe Mode 设备");
    }

    const mosaico = this.resolveMosaicoInstaller(client);

    let currentStage: "staging" | "saving-idea" | "checking-nand" | "verified" = "staging";
    const reportStage = (stage: "staging" | "saving-idea" | "checking-nand" | "verified") => {
      currentStage = stage;
      this.log("info", "iris", `Vibe Mode install stage: ${stage}`);
      options.onProgress?.(mapVibeProgress(stage));
    };
    const reportProgress = (progress: NandProgress) => {
      const stage =
        progress.stage === "staging" || progress.stage === "saving-idea" || progress.stage === "checking-nand"
          ? progress.stage
          : currentStage;
      options.onProgress?.(mapVibeProgress(stage, progress));
    };

    this.log("info", "iris", `Installing ${pkg.name} (${pkg.ideaCode}) via Vibe Mode (installNor=false)`);
    options.onProgress?.(mapVibeProgress("staging"));

    try {
      if (pkg.kind === "idea-release") {
        if (!pkg.release) {
          throw new WiredFlasherError("INCOMPATIBLE_PACKAGE", "IDEA Release 包缺少已校验的发布对象");
        }
        await mosaico.importIdeaRelease(pkg.release, {
          installNor: false,
          signal: options.signal,
          onStage: reportStage,
          onProgress: reportProgress,
        });
      } else {
        if (!pkg.bundle) {
          throw new WiredFlasherError("INCOMPATIBLE_PACKAGE", ".irisfw 安装包缺少已校验的固件包对象");
        }
        await mosaico.saveToIdeas(pkg.bundle, {
          installNor: false,
          signal: options.signal,
          onStage: reportStage,
          onProgress: reportProgress,
        });
      }

      options.onProgress?.(mapVibeProgress("verified"));
      this.log("info", "iris", `Vibe Mode install completed for ${pkg.ideaCode}`);
      return {
        ideaCode: pkg.ideaCode,
        installedNor: false,
        vibeChannel: probe.vibeChannel,
      };
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw error;
      this.log("error", "iris", `Vibe Mode install failed: ${error instanceof Error ? error.message : String(error)}`);
      const mapped = mapInstallError(error);
      if (mapped) throw mapped;
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    const irisClient = this.irisClient;
    const port = this.activePort;

    this.irisClient = null;
    this.activePort = null;
    this.lastProbe = null;

    if (irisClient) {
      await irisClient.close().catch(() => {});
    }
    await ensurePortClosed(port);
  }
}
