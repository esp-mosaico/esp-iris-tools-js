import { delay, Mutex } from "../../async";
import { bundleData, type IrisFwBundle } from "../../bundle/model";
import type { IrisClient } from "../../client";
import { check, DeviceError, IrisError, OutcomeUnknownError, ProtocolError, throwIfAborted } from "../../errors";
import { hex, Reader, utf8 } from "../../protocol/bytes";
import { FileServiceError } from "../../services/files";
import { FileStatus } from "../../protocol/constants";
import type { IrisSession, RequestOptions } from "../../session/session";
import {
  UpdateWorkflow,
  validateCompatibility,
  type Compatibility,
  type InstallOptions,
  type Reconnect,
} from "../../workflows/update";
import { NandInstallWorkflow, nandManifestPath, type NandInstallOptions, type NandProgress } from "./nand";
import { validateDuration, withinDeadline } from "../../workflows/acceptance";
import { recoveryVersionSatisfies } from "./version";
import { ideaReleaseData, type IdeaReleasePackage } from "./idea-release";
export { NandInstallWorkflow, type NandInstallOptions, type NandProgress } from "./nand";
export {
  inspectIdeaRelease,
  type IdeaReleaseFile,
  type IdeaReleasePackage,
  type IdeaReleaseSignature,
  type InspectIdeaReleaseInput,
  type InspectIdeaReleaseOptions,
} from "./idea-release";
/** True for the unsigned package shape accepted by the device's IDEA importer. */
export function isIdeaBundleCompatible(bundle: IrisFwBundle): boolean {
  return (
    !bundle.signatureVerified &&
    bundle.chipId === 32 &&
    !!bundle.release &&
    bundle.components.length >= 2 &&
    bundle.components.length <= 8 &&
    bundle.components[0]?.kind === "partition_table" &&
    bundle.components[0].targetOffset === 0x8000 &&
    bundle.components.filter(c => c.kind === "application" && c.targetOffset === 0x210000).length === 1 &&
    bundle.components.filter(c => c.kind === "application").length === 1 &&
    bundle.components
      .slice(1)
      .every(c => c.kind === "application" || (c.kind === "data" && c.targetOffset >= 0x210000)) &&
    bundle.components.every(
      c =>
        c.flags === 0 &&
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(c.filename) &&
        c.filename.toLowerCase() !== "manifest.json",
    )
  );
}
/** Options for `MosaicoClient.saveToIdeas()`. */
export interface IdeaImportOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  pollIntervalMs?: number;
  installNor?: boolean;
  name?: string;
  onProgress?: (progress: NandProgress) => void;
  onStage?: (stage: "staging" | "checking-nand" | "saving-idea" | "verified") => void;
}
/** Options for `MosaicoClient.importIdeaRelease()`. */
export interface IdeaReleaseImportOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  pollIntervalMs?: number;
  installNor?: boolean;
  onProgress?: (progress: NandProgress) => void;
  onStage?: (stage: "staging" | "checking-nand" | "saving-idea" | "verified") => void;
}
/** IDEA importer status and capability snapshot returned by `ideaStatus()` and `ideaImportStatus()`. */
export interface IdeaStatus {
  revision: number;
  busy: boolean;
  terminal: boolean;
  failed: boolean;
  cancelled: boolean;
  command: number;
  terminal_command: number;
  error: number;
  error_name: string;
  phase: number;
  received: number;
  total: number;
  files_verified: number;
  file_count: number;
  preview_ready: boolean;
  preview_id: number;
  preview_state: number;
  preview_code: string;
  flash_size?: number;
  import_release?: boolean;
  release_key_ids?: string[];
}
function parseIdeaStatus(payload: Uint8Array): IdeaStatus {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
  } catch {
    throw new ProtocolError("Invalid IDEA status JSON");
  }
  check(value && typeof value === "object" && !Array.isArray(value), "Invalid IDEA status");
  const status = value as Record<string, unknown>;
  for (const key of ["busy", "terminal", "failed", "cancelled", "preview_ready"])
    check(typeof status[key] === "boolean", `Invalid IDEA status ${key}`);
  for (const key of [
    "revision",
    "command",
    "terminal_command",
    "error",
    "phase",
    "received",
    "total",
    "files_verified",
    "file_count",
    "preview_id",
    "preview_state",
  ]) {
    check(
      typeof status[key] === "number" &&
        Number.isSafeInteger(status[key]) &&
        (key === "error" || (status[key] as number) >= 0),
      `Invalid IDEA status ${key}`,
    );
  }
  for (const key of ["error_name", "preview_code"])
    check(typeof status[key] === "string", `Invalid IDEA status ${key}`);
  if (status.flash_size !== undefined)
    check(
      typeof status.flash_size === "number" && Number.isSafeInteger(status.flash_size) && status.flash_size > 0,
      "Invalid IDEA status flash_size",
    );
  if (status.import_release !== undefined)
    check(typeof status.import_release === "boolean", "Invalid IDEA status import_release");
  if (status.release_key_ids !== undefined)
    check(
      Array.isArray(status.release_key_ids) && status.release_key_ids.every(k => typeof k === "string"),
      "Invalid IDEA status release_key_ids",
    );
  return status as unknown as IdeaStatus;
}
/** Default compatibility contract for ESP-Mosaico / Vibe Mode devices. */
export const MOSAICO_COMPATIBILITY: Readonly<Compatibility> = {
  chipTarget: "esp32s31",
  productContract: "esp-mosaico/v2",
  boardId: "esp-mosaico",
  layoutId: "mosaico-retained-test-2m-v2",
  recoveryAbi: 2,
};
/** Product-specific client for Mosaico / Vibe Mode Recovery, NAND installs, and IDEA library imports. */
export class MosaicoClient {
  private workflow: UpdateWorkflow;
  private nandWorkflow: NandInstallWorkflow;
  private ideaImport = new Mutex();
  constructor(
    readonly client: IrisClient,
    readonly compatibility: Compatibility = MOSAICO_COMPATIBILITY,
  ) {
    this.workflow = new UpdateWorkflow(client);
    this.nandWorkflow = new NandInstallWorkflow(client, compatibility);
  }
  private validate(recovery = false): void {
    const info = this.client.device.session("any").info!;
    validateCompatibility(info, this.compatibility);
    if (recovery) check(info.firmwareRole === 2, "This operation requires Vibe Mode/Recovery");
  }
  /** Installs an inspected `.irisfw` bundle using Mosaico Recovery compatibility and version rules. */
  install(bundle: IrisFwBundle, options: InstallOptions = {}) {
    this.validate();
    return this.workflow.install(bundle, {
      ...options,
      recoveryVersionSatisfies: options.recoveryVersionSatisfies ?? recoveryVersionSatisfies,
      compatibility: { ...this.compatibility, ...options.compatibility },
    });
  }
  /** Transitions the device into Vibe Mode / Recovery and verifies the rebooted session. */
  async enterRecovery(options: { signal?: AbortSignal; reconnect?: Reconnect } = {}) {
    this.validate();
    const before = this.client.device.info!;
    if (before.firmwareRole === 2) return this.client.device;
    try {
      await this.client.device.control.rpc(0x7fff, 2, undefined, { signal: options.signal, deadlineMs: 2000 });
    } catch (error) {
      if (!(error instanceof OutcomeUnknownError)) throw error;
    }
    const reconnect = options.reconnect ?? (opts => this.client.reconnect(opts));
    const device = await withinDeadline(30000, options.signal, (signal, remaining) =>
      reconnect({ previousBootId: before.bootId, data: false, timeoutMs: remaining(), signal }),
    );
    check(
      device.info?.deviceId === before.deviceId &&
        device.info.bootId !== before.bootId &&
        device.info.firmwareRole === 2,
      "Recovery transition not verified",
    );
    validateCompatibility(device.info, this.compatibility);
    return device;
  }
  /** Requires a local control session (CDC0 / UART / JTAG) on Vibe Mode v0.6.0; WebUSB data-only links return ESP_ERR_NOT_ALLOWED (0x10d). */
  async runApplication(options: RequestOptions = {}) {
    this.validate(true);
    const payload = await this.client.device.control.rpc(0x1202, 8, undefined, options),
      r = new Reader(payload);
    const address = r.u32(),
      elfSha256 = hex(r.take(32));
    r.end();
    return { accepted: true as const, address, elfSha256 };
  }
  /** Queries IDEA import status and capabilities (0x1202/12); allowed on WebUSB and other data sessions. */
  async ideaImportStatus(options: RequestOptions & { deadlineMs?: number } = {}): Promise<IdeaStatus> {
    this.validate(true);
    return parseIdeaStatus(await this.client.device.control.rpc(0x1202, 12, undefined, options));
  }
  /** Queries IDEA status via 0x1202/9 when a control link is connected, or 0x1202/12 on data-only (e.g. WebUSB) sessions. */
  async ideaStatus(options: RequestOptions & { deadlineMs?: number } = {}): Promise<IdeaStatus> {
    this.validate(true);
    if (!this.client.device.hasLink("control")) return this.ideaImportStatus(options);
    return parseIdeaStatus(await this.client.device.control.rpc(0x1202, 9, undefined, options));
  }
  /** Opens the IDEA download page on the device; requires a local control session on Vibe Mode v0.6.0 and is unsupported on older firmware. */
  async openIdeaDownload(options: RequestOptions = {}): Promise<void> {
    this.validate(true);
    const response = await this.client.device.control.rpc(0x1202, 10, undefined, options);
    check(response.length === 0, "Unexpected IDEA download response");
  }
  /** Only starts the device-owned task; a successful RPC is not installation evidence. */
  async installFromNand(manifestPath: string, options: RequestOptions = {}) {
    this.validate(true);
    nandManifestPath(manifestPath);
    const response = await this.client.device.control.rpc(0x1201, 2, utf8.encode(manifestPath), {
      ...options,
      deadlineMs: 5000,
    });
    check(response.length === 0, "Unexpected NAND installation response");
    return { accepted: true as const, manifestPath };
  }
  /** Verifies staged NAND files against `bundle`, starts installation, and verifies post-reboot state. */
  installFromNandAndVerify(manifestPath: string, bundle: IrisFwBundle, options: NandInstallOptions = {}) {
    return this.nandWorkflow.install(manifestPath, bundle, options);
  }
  /** Stages an unsigned `.irisfw` bundle to NAND, launches installation, and verifies post-reboot state. */
  async installViaNand(bundle: IrisFwBundle, options: NandInstallOptions = {}) {
    validateDuration(options.timeoutMs ?? 180000);
    check(
      options.pollIntervalMs === undefined || (Number.isFinite(options.pollIntervalMs) && options.pollIntervalMs >= 1),
      "Invalid NAND poll interval",
    );
    const staged = await this.stageBundle(bundle, { signal: options.signal, onProgress: options.onProgress });
    return this.installFromNandAndVerify(staged.manifestPath, bundle, options);
  }
  private createStager(total: number, options: RequestOptions & { onProgress?: (progress: NandProgress) => void }) {
    const mkdir = async (path: string) => {
      try {
        await this.client.device.files.mkdir("nand", path, options);
      } catch (error) {
        if (!(error instanceof FileServiceError) || error.status !== FileStatus.EXISTS) throw error;
      }
    };
    let written = 0;
    options.onProgress?.({ stage: "staging", bytes: 0, total });
    const write = async (path: string, content: Uint8Array) => {
      await this.client.device.files.write("nand", path, content, {
        ...options,
        overwrite: true,
        onProgress: p => options.onProgress?.({ stage: "staging", bytes: written + Number(p.bytes), total }),
      });
      written += content.length;
    };
    return { mkdir, write };
  }
  private async submitAndAwaitImport(
    session: { writer: IrisSession; deviceId: string; bootId: bigint },
    request: Record<string, unknown>,
    options: {
      signal?: AbortSignal;
      timeoutMs: number;
      poll: number;
      onStage?: (stage: "checking-nand" | "saving-idea" | "verified") => void;
      onProgress?: (progress: NandProgress) => void;
    },
  ) {
    const device = this.client.device,
      { writer, deviceId, bootId } = session;
    throwIfAborted(options.signal);
    check(
      writer.state === "ready" &&
        device.info?.deviceId === deviceId &&
        device.info.bootId === bootId &&
        device.session(writer.role) === writer,
      "Device session changed while staging IDEA",
    );
    const payload = utf8.encode(JSON.stringify(request));
    let revision: number;
    try {
      const r = new Reader(await device.control.rpc(0x1202, 11, payload, { signal: options.signal, deadlineMs: 5000 }));
      revision = r.u32();
      r.end();
    } catch (error) {
      // ESP-Iris checks deadline_ms after the handler returns, so ESP_ERR_TIMEOUT (0x107)
      // does not guarantee the import or NOR install failed to enqueue.
      if (error instanceof DeviceError && error.deviceCode !== 0x107) throw error;
      throw new OutcomeUnknownError("IDEA import may have started; check device status before retrying", error);
    }
    let terminalError: DeviceError | undefined;
    try {
      return await withinDeadline(options.timeoutMs, options.signal, async (signal, remaining) => {
        let stage: "saving-idea" | "checking-nand" = "saving-idea";
        options.onStage?.(stage);
        while (true) {
          check(
            writer.state === "ready" && device.info?.deviceId === deviceId && device.info.bootId === bootId,
            "Device rebooted during IDEA import",
          );
          let status: IdeaStatus;
          try {
            status = parseIdeaStatus(
              await device.control.rpc(0x1202, 12, undefined, { signal, timeoutMs: Math.min(5000, remaining()) }),
            );
          } catch (cause) {
            throwIfAborted(signal);
            if (
              (cause instanceof DeviceError && cause.deviceCode === 0x107) ||
              (cause instanceof IrisError && cause.code === "TIMEOUT")
            ) {
              // factory_ideas_diagnostics() returns ESP_ERR_TIMEOUT (0x107) on lock contention; keep observing.
              await delay(Math.min(options.poll, remaining()), signal);
              continue;
            }
            throw cause;
          }
          if (status.busy && status.command === 18 && status.revision === revision) {
            if (status.phase === 1) {
              if (stage !== "saving-idea") {
                stage = "saving-idea";
                options.onStage?.(stage);
              }
              if (status.total)
                options.onProgress?.({ stage: "saving-idea", bytes: status.received, total: status.total });
            } else if (status.phase === 2) {
              if (stage !== "checking-nand") {
                stage = "checking-nand";
                options.onStage?.(stage);
              }
              if (status.total)
                options.onProgress?.({ stage: "checking-nand", bytes: status.received, total: status.total });
            }
          } else if (status.terminal && status.terminal_command === 18 && status.revision === (revision + 1) >>> 0) {
            if (status.failed || status.cancelled) {
              terminalError = new DeviceError(status.error, "IDEA import failed");
              throw terminalError;
            }
            const info = await device.control.status({ signal, timeoutMs: remaining() });
            options.onStage?.("verified");
            return info;
          } else throw new Error("IDEA import status was replaced or does not match the accepted operation");
          await delay(Math.min(options.poll, remaining()), signal);
        }
      });
    } catch (cause) {
      if (terminalError && cause === terminalError) throw terminalError;
      throw new OutcomeUnknownError("IDEA import may have completed; check device status before retrying", cause);
    }
  }
  /** Save the bundle in Vibe Mode's Idea library. NOR installation is opt-in. */
  saveToIdeas(bundle: IrisFwBundle, options: IdeaImportOptions = {}) {
    return this.ideaImport.run(async () => {
      this.validate(true);
      bundleData(bundle);
      const device = this.client.device,
        writer = device.session("any");
      const session = { writer, deviceId: writer.info!.deviceId, bootId: writer.info!.bootId };
      const timeoutMs = options.timeoutMs ?? 180000;
      validateDuration(timeoutMs);
      const poll = options.pollIntervalMs ?? 500;
      check(Number.isFinite(poll) && poll >= 1, "Invalid IDEA poll interval");
      check(isIdeaBundleCompatible(bundle), "Bundle is not compatible with the Vibe Mode IDEA library");
      if (bundle.minimumRecoveryVersion)
        check(
          recoveryVersionSatisfies(writer.info!.appVersion, bundle.minimumRecoveryVersion),
          "Recovery version is too old or not comparable",
        );
      const application = bundle.components.find(c => c.kind === "application")?.firmware;
      check(application && application.projectName, "IDEA import requires an application image");
      const name = options.name ?? application.projectName;
      check(/^[ -~]{1,32}$/.test(name), "IDEA name must contain 1-32 printable ASCII characters");
      // Probe the status method before uploading on older Recovery firmware.
      await this.ideaImportStatus({ signal: options.signal, deadlineMs: 2000 });
      options.onStage?.("staging");
      await this.stageBundle(bundle, { signal: options.signal, onProgress: options.onProgress });
      const info = await this.submitAndAwaitImport(
        session,
        { manifest_sha256: bundle.manifestSha256, install_nor: !!options.installNor, name },
        { signal: options.signal, timeoutMs, poll, onStage: options.onStage, onProgress: options.onProgress },
      );
      return { verified: true as const, imported: true as const, installedNor: !!options.installNor, info };
    }, options.signal);
  }
  /** Stage a signed mosaico-ideas/device-release/1 package to NAND without starting import. */
  async stageIdeaRelease(
    pkg: IdeaReleasePackage,
    options: RequestOptions & { onProgress?: (progress: NandProgress) => void } = {},
  ): Promise<{ manifestPath: string; releaseManifestPath: string }> {
    this.validate(true);
    const data = ideaReleaseData(pkg),
      base = `system-update/${pkg.firmwareManifestSha256}`;
    let total = data.firmwareManifest.length + data.signature.length + data.rootManifest.length;
    for (const bytes of data.files.values()) total += bytes.length;
    const { mkdir, write } = this.createStager(total, options);
    await mkdir("system-update");
    await mkdir(base);
    await mkdir(`${base}/.idea`);
    await mkdir(`${base}/.idea/device`);
    await mkdir(`${base}/.idea/device/zh-CN`);
    await mkdir(`${base}/.idea/device/en`);
    for (const c of pkg.components) await write(`${base}/${c.filename}`, data.files.get(`firmware/${c.filename}`)!);
    await write(`${base}/manifest.json`, data.firmwareManifest);
    for (const f of pkg.displayFiles) await write(`${base}/.idea/${f.path}`, data.files.get(f.path)!);
    await write(`${base}/.idea/manifest.sig`, data.signature);
    await write(`${base}/.idea/manifest.json`, data.rootManifest);
    return { manifestPath: `/nand/${base}/manifest.json`, releaseManifestPath: `/nand/${base}/.idea/manifest.json` };
  }
  /** Import a signed mosaico-ideas/device-release/1 package with its 6-digit IDEA ID. */
  importIdeaRelease(pkg: IdeaReleasePackage, options: IdeaReleaseImportOptions = {}) {
    return this.ideaImport.run(async () => {
      this.validate(true);
      ideaReleaseData(pkg);
      const device = this.client.device,
        writer = device.session("any");
      const session = { writer, deviceId: writer.info!.deviceId, bootId: writer.info!.bootId };
      const timeoutMs = options.timeoutMs ?? 180000;
      validateDuration(timeoutMs);
      const poll = options.pollIntervalMs ?? 500;
      check(Number.isFinite(poll) && poll >= 1, "Invalid IDEA poll interval");
      if (pkg.minimumRecoveryVersion)
        check(
          recoveryVersionSatisfies(writer.info!.appVersion, pkg.minimumRecoveryVersion),
          "Recovery version is too old or not comparable",
        );
      const probe = await this.ideaImportStatus({ signal: options.signal, deadlineMs: 2000 });
      check(probe.import_release === true, "Device firmware does not support signed IDEA release import");
      if (probe.flash_size !== undefined)
        check(probe.flash_size === pkg.flashSize, "IDEA flash size does not match device");
      if (probe.release_key_ids !== undefined)
        check(
          probe.release_key_ids.includes(pkg.signature.keyId),
          "Device does not trust the IDEA release signing key",
        );
      options.onStage?.("staging");
      await this.stageIdeaRelease(pkg, { signal: options.signal, onProgress: options.onProgress });
      const info = await this.submitAndAwaitImport(
        session,
        {
          manifest_sha256: pkg.firmwareManifestSha256,
          install_nor: !!options.installNor,
          signed_release: true,
          code: pkg.code,
        },
        { signal: options.signal, timeoutMs, poll, onStage: options.onStage, onProgress: options.onProgress },
      );
      return {
        verified: true as const,
        imported: true as const,
        code: pkg.code,
        releaseId: pkg.releaseId,
        installedNor: !!options.installNor,
        info,
      };
    }, options.signal);
  }
  /** Writes components first and publishes manifest last. Does not start installation. */
  async stageBundle(
    bundle: IrisFwBundle,
    options: RequestOptions & { onProgress?: (progress: NandProgress) => void } = {},
  ): Promise<{ manifestPath: string }> {
    this.validate(true);
    const data = bundleData(bundle),
      base = `system-update/${bundle.manifestSha256}`;
    check(
      !bundle.signatureVerified,
      "Current NAND backend does not verify signed archives; use the online signed-update path with a compatible backend",
    );
    const total = data.manifest.length + bundle.components.reduce((n, c) => n + c.size, 0);
    const { mkdir, write } = this.createStager(total, options);
    await mkdir("system-update");
    await mkdir(base);
    for (const c of bundle.components) {
      const segments = c.filename.split("/");
      let directory = base;
      for (const segment of segments.slice(0, -1)) {
        directory += `/${segment}`;
        await mkdir(directory);
      }
      await write(`${base}/${c.filename}`, data.components.get(c.id)!);
    }
    await write(`${base}/manifest.json`, data.manifest);
    return { manifestPath: `/nand/${base}/manifest.json` };
  }
}
