import { Mutex } from "../async";
import { bundleData, type IrisFwBundle } from "../bundle/model";
import { CHIP_TARGETS } from "../bundle/firmware";
import type { IrisClient } from "../client";
import { check, IrisError, OutcomeUnknownError, throwIfAborted } from "../errors";
import type { UpdateOptions } from "../services/system-update";
import {
  acceptBoot,
  bundleTarget,
  validateBundleInventory,
  validateCompatibility,
  validateDuration,
  versionAtLeast,
  withinDeadline,
  type Compatibility,
  type Inventory,
  type Reconnect,
} from "./acceptance";
export { validateCompatibility, type Compatibility, type Reconnect } from "./acceptance";
/** Options for `UpdateWorkflow.install()`. */
export interface InstallOptions extends UpdateOptions {
  compatibility?: Compatibility;
  reconnect?: Reconnect;
  healthTimeoutMs?: number;
  onStage?: (stage: string) => void;
  recoveryVersionSatisfies?: (actual: string, minimum: string) => boolean;
}
/** End-to-end `.irisfw` installation workflow covering Recovery entry, transfer, reboot, and acceptance. */
export class UpdateWorkflow {
  private operation = new Mutex();
  constructor(readonly client: IrisClient) {}
  /** Installs an inspected `.irisfw` bundle and verifies new boot, `HEALTHY`, firmware identity, and inventory. */
  install(bundle: IrisFwBundle, options: InstallOptions = {}) {
    return this.operation.run(async () => {
      bundleData(bundle);
      throwIfAborted(options.signal);
      if (options.healthTimeoutMs !== undefined) validateDuration(options.healthTimeoutMs);
      let device = this.client.device;
      const initial = device.session("any").info!;
      check(initial.firmwareRole === 1 || initial.firmwareRole === 2, "Unknown firmware role");
      const chipTarget = CHIP_TARGETS[bundle.chipId];
      check(
        chipTarget && (!options.compatibility?.chipTarget || options.compatibility.chipTarget === chipTarget),
        "Artifact target mismatch",
      );
      const expected = validateCompatibility(initial, { ...options.compatibility, chipTarget });
      const target = bundleTarget(bundle);
      if (target.firmware)
        check(
          target.firmware.elfSha256.length === 64 && !/^0+$/.test(target.firmware.elfSha256),
          "Update acceptance requires a complete ELF SHA-256",
        );
      const reconnect = options.reconnect ?? (opts => this.client.reconnect(opts));
      if (initial.firmwareRole !== 2) {
        options.onStage?.("entering-recovery");
        try {
          await device.control.rpc(0x7fff, 2, undefined, { signal: options.signal, deadlineMs: 2000 });
        } catch (error) {
          if (!(error instanceof OutcomeUnknownError)) throw error;
        }
        device = await withinDeadline(30000, options.signal, (signal, remaining) =>
          reconnect({ previousBootId: initial.bootId, data: true, timeoutMs: remaining(), signal }),
        );
      }
      const writer = device.session("any").info!;
      check(writer.deviceId === initial.deviceId && writer.firmwareRole === 2, "Recovery identity/role mismatch");
      validateCompatibility(writer, expected);
      if (bundle.minimumRecoveryVersion)
        check(
          (options.recoveryVersionSatisfies ?? versionAtLeast)(writer.appVersion, bundle.minimumRecoveryVersion),
          "Recovery version is too old or not comparable",
        );
      const before = await device.systemUpdate.inventory({ signal: options.signal });
      if (target.role === 2)
        check(before.partitionTableSha256 === bundle.targetLayoutSha256, "Recovery update requires the current layout");
      options.onStage?.("transferring");
      const receipt = await device.systemUpdate.transfer(bundle, options);
      if (options.signal?.aborted)
        throw new OutcomeUnknownError(
          "Update may already be committed; cancellation cannot undo Flash writes",
          options.signal.reason,
        );
      if (receipt.completion !== "unknown" && device.connected) {
        try {
          await device.control.restart(250, { signal: options.signal });
        } catch (error) {
          if (!(error instanceof OutcomeUnknownError) && !(error instanceof IrisError && error.code === "DISCONNECTED"))
            throw error;
        }
      }
      options.onStage?.("waiting-device");
      let inventory!: Inventory;
      const result = await acceptBoot({
        ...target,
        deviceId: initial.deviceId,
        previousBootId: writer.bootId,
        compatibility: expected,
        reconnect,
        timeoutMs: options.healthTimeoutMs ?? writer.healthTimeoutMs,
        signal: options.signal,
        inspect: async (device, _, signal, remaining) => {
          inventory = await device.systemUpdate.inventory({ signal, timeoutMs: remaining() });
          validateBundleInventory(bundle, inventory);
          check(
            inventory.lastOperationId === receipt.operationId && inventory.lastResult === 0,
            "Update inventory does not prove this installation",
          );
        },
      });
      options.onStage?.("verified");
      return { ...receipt, verified: true as const, info: result.info, inventory };
    }, options.signal);
  }
}
