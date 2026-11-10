import { bundleData, type IrisFwBundle } from "../../bundle/model";
import type { IrisClient } from "../../client";
import { check, OutcomeUnknownError } from "../../errors";
import { hex, Reader, utf8 } from "../../protocol/bytes";
import { FileServiceError } from "../../services/files";
import { FileStatus } from "../../protocol/constants";
import type { RequestOptions } from "../../session/session";
import { UpdateWorkflow, validateCompatibility, type Compatibility, type InstallOptions, type Reconnect } from "../../workflows/update";
import { NandInstallWorkflow, nandManifestPath, type NandInstallOptions } from "./nand";
import { validateDuration, withinDeadline } from "../../workflows/acceptance";
export { NandInstallWorkflow, type NandInstallOptions } from "./nand";
export const MOSAICO_COMPATIBILITY: Readonly<Compatibility> = {
  chipTarget: "esp32s31", productContract: "esp-mosaico/v2", boardId: "esp-mosaico", layoutId: "mosaico-retained-test-2m-v2", recoveryAbi: 2,
};
export class MosaicoClient {
  private workflow: UpdateWorkflow;
  private nandWorkflow: NandInstallWorkflow;
  constructor(readonly client: IrisClient, readonly compatibility: Compatibility = MOSAICO_COMPATIBILITY) {
    this.workflow = new UpdateWorkflow(client); this.nandWorkflow = new NandInstallWorkflow(client, compatibility);
  }
  private validate(recovery = false): void {
    const info = this.client.device.session("control").info!; validateCompatibility(info, this.compatibility);
    if (recovery) check(info.firmwareRole === 2, "This operation requires Vibe Mode/Recovery");
  }
  install(bundle: IrisFwBundle, options: InstallOptions = {}) {
    this.validate(); return this.workflow.install(bundle, { ...options, compatibility: { ...this.compatibility, ...options.compatibility } });
  }
  async enterRecovery(options: { signal?: AbortSignal; reconnect?: Reconnect } = {}) {
    this.validate(); const before = this.client.device.info!; if (before.firmwareRole === 2) return this.client.device;
    try { await this.client.device.control.rpc(0x7fff, 2, undefined, { signal: options.signal, deadlineMs: 2000 }); }
    catch (error) { if (!(error instanceof OutcomeUnknownError)) throw error; }
    const reconnect = options.reconnect ?? (opts => this.client.reconnect(opts));
    const device = await withinDeadline(30000, options.signal, (signal, remaining) => reconnect({ previousBootId: before.bootId, data: false, timeoutMs: remaining(), signal }));
    check(device.info?.deviceId === before.deviceId && device.info.bootId !== before.bootId && device.info.firmwareRole === 2, "Recovery transition not verified");
    validateCompatibility(device.info, this.compatibility); return device;
  }
  async runApplication(options: RequestOptions = {}) {
    this.validate(true); const payload = await this.client.device.control.rpc(0x1202, 8, undefined, options), r = new Reader(payload);
    const address = r.u32(), elfSha256 = hex(r.take(32)); r.end(); return { accepted: true as const, address, elfSha256 };
  }
  /** Only starts the device-owned task; a successful RPC is not installation evidence. */
  async installFromNand(manifestPath: string, options: RequestOptions = {}) {
    this.validate(true); nandManifestPath(manifestPath);
    const response = await this.client.device.control.rpc(0x1201, 2, utf8.encode(manifestPath), { ...options, deadlineMs: 5000 });
    check(response.length === 0, "Unexpected NAND installation response"); return { accepted: true as const, manifestPath };
  }
  installFromNandAndVerify(manifestPath: string, bundle: IrisFwBundle, options: NandInstallOptions = {}) {
    return this.nandWorkflow.install(manifestPath, bundle, options);
  }
  async installViaNand(bundle: IrisFwBundle, options: NandInstallOptions = {}) {
    validateDuration(options.timeoutMs ?? 180000);
    check(options.pollIntervalMs === undefined || Number.isFinite(options.pollIntervalMs) && options.pollIntervalMs >= 1, "Invalid NAND poll interval");
    const staged = await this.stageBundle(bundle, { signal: options.signal });
    return this.installFromNandAndVerify(staged.manifestPath, bundle, options);
  }
  /** Writes components first and publishes manifest last. Does not start installation. */
  async stageBundle(bundle: IrisFwBundle, options: RequestOptions = {}): Promise<{ manifestPath: string }> {
    this.validate(true); const data = bundleData(bundle), base = `system-update/${bundle.manifestSha256}`;
    check(!bundle.signatureVerified, "Current NAND backend does not verify signed archives; use the online signed-update path with a compatible backend");
    const mkdir = async (path: string) => {
      try { await this.client.device.files.mkdir("nand", path, options); }
      catch (error) { if (!(error instanceof FileServiceError) || error.status !== FileStatus.EXISTS) throw error; }
    };
    await mkdir("system-update"); await mkdir(base);
    for (const c of bundle.components) {
      const segments = c.filename.split("/"); let directory = base;
      for (const segment of segments.slice(0, -1)) { directory += `/${segment}`; await mkdir(directory); }
      await this.client.device.files.write("nand", `${base}/${c.filename}`, data.components.get(c.id)!, { ...options, overwrite: true });
    }
    await this.client.device.files.write("nand", `${base}/manifest.json`, data.manifest, { ...options, overwrite: true });
    return { manifestPath: `/nand/${base}/manifest.json` };
  }
}
