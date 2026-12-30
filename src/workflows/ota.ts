import { Mutex } from "../async";
import { CHIP_TARGETS, inspectFirmware } from "../bundle/firmware";
import type { IrisClient } from "../client";
import { check, IrisError, OutcomeUnknownError, throwIfAborted } from "../errors";
import { Capability } from "../protocol/constants";
import type { OtaOptions } from "../services/ota";
import {
  acceptBoot,
  validateCompatibility,
  validateDuration,
  withinDeadline,
  type Compatibility,
  type Reconnect,
} from "./acceptance";

/** Options for `OtaWorkflow.install()`. */
export interface OtaInstallOptions extends OtaOptions {
  executionMode?: "application" | "recovery";
  compatibility?: Compatibility;
  reconnect?: Reconnect;
  healthTimeoutMs?: number;
  onStage?: (stage: string) => void;
}
/** End-to-end single-image application OTA workflow with post-reboot identity and health verification. */
export class OtaWorkflow {
  private operation = new Mutex();
  constructor(readonly client: IrisClient) {}
  /** Installs a single ESP application `.bin` image and verifies new boot, `HEALTHY`, and crash state. */
  install(source: Blob | Uint8Array, options: OtaInstallOptions = {}) {
    return this.operation.run(async () => {
      throwIfAborted(options.signal);
      check((source instanceof Blob ? source.size : source.length) <= 16 * 1024 * 1024, "OTA image exceeds 16 MiB");
      const image = source instanceof Blob ? new Uint8Array(await source.arrayBuffer()) : source.slice();
      const firmware = inspectFirmware(image);
      check(
        firmware.elfSha256.length === 64 && !/^0+$/.test(firmware.elfSha256),
        "OTA acceptance requires a complete ELF SHA-256",
      );
      let device = this.client.device;
      const before = device.session("any").info!;
      if (options.healthTimeoutMs !== undefined) validateDuration(options.healthTimeoutMs);
      check(before.firmwareRole === 1 || before.firmwareRole === 2, "Unknown firmware role");
      check(
        !options.compatibility?.chipTarget || options.compatibility.chipTarget === CHIP_TARGETS[firmware.chipId],
        "Artifact target mismatch",
      );
      const expected = validateCompatibility(before, {
        ...options.compatibility,
        chipTarget: CHIP_TARGETS[firmware.chipId],
      });
      if (before.capabilities & Capability.OTA_PROJECT_NAME_MATCH)
        check(before.projectName === firmware.projectName, "OTA project mismatch");
      const reconnect = options.reconnect ?? (opts => this.client.reconnect(opts));
      const execution = options.executionMode ?? "recovery";
      check(execution === "application" || execution === "recovery", "Invalid OTA execution mode");
      if (execution === "recovery" && before.firmwareRole !== 2) {
        options.onStage?.("entering-recovery");
        try {
          await device.control.rpc(0x7fff, 2, undefined, { signal: options.signal, deadlineMs: 2000 });
        } catch (error) {
          if (!(error instanceof OutcomeUnknownError)) throw error;
        }
        device = await withinDeadline(30000, options.signal, (signal, remaining) =>
          reconnect({ previousBootId: before.bootId, data: true, timeoutMs: remaining(), signal }),
        );
      }
      const writer = device.session("any").info!;
      check(writer.deviceId === before.deviceId, "Writer device changed");
      if (execution === "recovery") check(writer.firmwareRole === 2, "Expected Recovery writer");
      validateCompatibility(writer, expected);
      options.onStage?.("transferring");
      const receipt = await device.ota.transfer(image, options);
      if (options.signal?.aborted)
        throw new OutcomeUnknownError(
          "OTA may already be committed; cancellation cannot undo Flash writes",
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
      const result = await acceptBoot({
        deviceId: before.deviceId,
        previousBootId: writer.bootId,
        role: 1,
        firmware,
        compatibility: expected,
        reconnect,
        timeoutMs: options.healthTimeoutMs ?? writer.healthTimeoutMs,
        signal: options.signal,
      });
      options.onStage?.("verified");
      return { ...receipt, verified: true as const, info: result.info };
    }, options.signal);
  }
}
