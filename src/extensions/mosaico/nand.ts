import { sha256 } from "@noble/hashes/sha2.js";
import { delay, Mutex } from "../../async";
import { CHIP_TARGETS } from "../../bundle/firmware";
import { bundleData, type IrisFwBundle } from "../../bundle/model";
import type { IrisClient } from "../../client";
import { check, DeviceError, hasControlChars, OutcomeUnknownError, throwIfAborted } from "../../errors";
import { equal, hex, utf8 } from "../../protocol/bytes";
import {
  acceptBoot,
  bundleTarget,
  validateBundleInventory,
  validateCompatibility,
  validateDuration,
  withinDeadline,
  type Compatibility,
  type Inventory,
  type Reconnect,
} from "../../workflows/acceptance";
import { recoveryVersionSatisfies } from "./version";

/** Cumulative byte progress for NAND staging, verification, and IDEA copy phases. */
export interface NandProgress {
  stage: "staging" | "checking-nand" | "saving-idea";
  bytes: number;
  total: number;
}
/** Options for NAND installation and verification workflows. */
export interface NandInstallOptions {
  onProgress?: (progress: NandProgress) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  pollIntervalMs?: number;
  reconnect?: Reconnect;
  onStage?: (stage: "checking-nand" | "starting" | "waiting-commit" | "waiting-device" | "verified") => void;
  onInventory?: (inventory: Inventory) => void;
}
export function nandManifestPath(path: string): string {
  check(
    path.startsWith("/nand/") &&
      utf8.encode(path).length < 256 &&
      !path.includes("\\") &&
      !hasControlChars(path) &&
      path
        .slice(6)
        .split("/")
        .every(p => p && p !== "." && p !== ".."),
    "Expected a manifest file below /nand",
  );
  return path.slice(6);
}

/** Validate the exact staged bytes before asking the device to consume them. */
export async function verifyStagedBundle(
  client: IrisClient,
  manifestPath: string,
  bundle: IrisFwBundle,
  options: NandInstallOptions = {},
): Promise<void> {
  const data = bundleData(bundle),
    relative = nandManifestPath(manifestPath),
    device = client.device;
  options.onStage?.("checking-nand");
  // Validate the files that the device will actually read, not only the host's bundle.
  const total = data.manifest.length + bundle.components.reduce((n, c) => n + c.size, 0);
  let checked = 0;
  options.onProgress?.({ stage: "checking-nand", bytes: 0, total });
  const manifest = new Uint8Array(
    await (await device.files.readBlob("nand", relative, { signal: options.signal, maxBytes: 3072 })).arrayBuffer(),
  );
  check(equal(manifest, data.manifest), "NAND manifest differs from the inspected bundle");
  checked += manifest.length;
  options.onProgress?.({ stage: "checking-nand", bytes: checked, total });
  const directory = relative.includes("/") ? relative.slice(0, relative.lastIndexOf("/") + 1) : "";
  for (const component of bundle.components) {
    const digest = sha256.create();
    let size = 0;
    for await (const bytes of device.files.read("nand", directory + component.filename, { signal: options.signal })) {
      size += bytes.length;
      check(size <= component.size, "NAND component exceeds manifest size");
      digest.update(bytes);
      options.onProgress?.({ stage: "checking-nand", bytes: checked + size, total });
    }
    check(
      size === component.size && hex(digest.digest()) === component.sha256,
      "NAND component differs from the inspected bundle",
    );
    checked += size;
  }
}

/** NAND does not expose the live writer status or its generated operation ID via RPC. */
/** NAND-staged `.irisfw` installation workflow with readback verification and post-reboot inventory checks. */
export class NandInstallWorkflow {
  private operation = new Mutex();
  constructor(
    readonly client: IrisClient,
    readonly compatibility: Compatibility,
  ) {}
  install(manifestPath: string, bundle: IrisFwBundle, options: NandInstallOptions = {}) {
    return this.operation.run(async () => {
      bundleData(bundle);
      nandManifestPath(manifestPath);
      validateDuration(options.timeoutMs ?? 180000);
      check(!bundle.signatureVerified, "NAND installation does not carry a signature to the backend");
      const device = this.client.device,
        writerSession = device.session("any"),
        writer = writerSession.info!;
      check(writer.firmwareRole === 2, "NAND installation requires Vibe Mode/Recovery");
      check(
        !this.compatibility.chipTarget || this.compatibility.chipTarget === CHIP_TARGETS[bundle.chipId],
        "Artifact target mismatch",
      );
      const expected = validateCompatibility(writer, {
        ...this.compatibility,
        chipTarget: CHIP_TARGETS[bundle.chipId],
      });
      if (bundle.minimumRecoveryVersion)
        check(
          recoveryVersionSatisfies(writer.appVersion, bundle.minimumRecoveryVersion),
          "Recovery version is too old or not comparable",
        );
      const target = bundleTarget(bundle);
      if (target.firmware)
        check(
          target.firmware.elfSha256.length === 64 && !/^0+$/.test(target.firmware.elfSha256),
          "NAND acceptance requires a complete ELF SHA-256",
        );
      const pollMs = options.pollIntervalMs ?? 1000;
      check(Number.isFinite(pollMs) && pollMs >= 1, "Invalid NAND poll interval");
      await verifyStagedBundle(this.client, manifestPath, bundle, options);
      const before = await device.systemUpdate.inventory({ signal: options.signal });
      if (target.role === 2)
        check(before.partitionTableSha256 === bundle.targetLayoutSha256, "Recovery update requires the current layout");
      throwIfAborted(options.signal);
      check(
        writerSession.state === "ready" && device.session(writerSession.role) === writerSession,
        "Writer rebooted during NAND preflight",
      );
      options.onStage?.("starting");
      try {
        const response = await device.control.rpc(0x1201, 2, utf8.encode(manifestPath), {
          signal: options.signal,
          deadlineMs: 5000,
        });
        check(response.length === 0, "Unexpected NAND start response");
      } catch (error) {
        if (!(error instanceof OutcomeUnknownError)) throw error;
        // Observe only: the device may have accepted the task before the response was lost.
      }
      try {
        return await withinDeadline(options.timeoutMs ?? 180000, options.signal, async (signal, remaining) => {
          options.onStage?.("waiting-commit");
          let observedOperationId: string | undefined;
          while (writerSession.state === "ready" && device.info?.bootId === writer.bootId) {
            let current: Inventory | undefined;
            try {
              current = await device.systemUpdate.inventory({ signal, timeoutMs: Math.min(5000, remaining()) });
            } catch {
              throwIfAborted(signal);
              if (writerSession.state !== "ready") break;
              // Inventory can be temporarily unavailable during Flash work. Do not replay start.
            }
            if (current) {
              options.onInventory?.(current);
              if (
                current.lastOperationId &&
                !/^0+$/.test(current.lastOperationId) &&
                current.lastOperationId !== before.lastOperationId
              ) {
                if (current.lastResult !== 0) throw new DeviceError(current.lastResult, "NAND installation failed");
                observedOperationId = current.lastOperationId;
                break;
              }
            }
            await delay(Math.min(pollMs, remaining()), signal);
          }
          options.onStage?.("waiting-device");
          let inventory!: Inventory;
          const reconnect = options.reconnect ?? (opts => this.client.reconnect(opts));
          const result = await acceptBoot({
            ...target,
            deviceId: writer.deviceId,
            previousBootId: writer.bootId,
            compatibility: expected,
            reconnect,
            timeoutMs: remaining(),
            signal,
            inspect: async (connected, _, signal, remaining) => {
              inventory = await connected.systemUpdate.inventory({ signal, timeoutMs: remaining() });
              check(
                inventory.lastOperationId &&
                  !/^0+$/.test(inventory.lastOperationId) &&
                  inventory.lastOperationId !== before.lastOperationId &&
                  inventory.lastResult === 0,
                "No new successful NAND commit record",
              );
              if (observedOperationId)
                check(inventory.lastOperationId === observedOperationId, "NAND commit record changed across reboot");
              validateBundleInventory(bundle, inventory);
            },
          });
          options.onStage?.("verified");
          return {
            verified: true as const,
            info: result.info,
            inventory,
            operationId: inventory.lastOperationId!,
            evidence: observedOperationId
              ? ("observed-commit-and-target" as const)
              : ("new-commit-and-target" as const),
          };
        });
      } catch (cause) {
        if (cause instanceof DeviceError) throw cause;
        throw new OutcomeUnknownError(
          "NAND task may still be running; do not submit it again without reconciliation",
          cause,
        );
      }
    }, options.signal);
  }
}
