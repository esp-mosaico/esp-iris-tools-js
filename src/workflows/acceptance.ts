import { abortable, delay } from "../async";
import type { IrisFwBundle, FirmwareImage } from "../bundle/model";
import type { IrisDevice } from "../device/device";
import { check, IrisError, OutcomeUnknownError, throwIfAborted } from "../errors";
import { TlvTag } from "../protocol/constants";
import { tlvNumber } from "../protocol/tlv";
import type { DeviceInfo } from "../session/info";

/** Expected hardware/product identity fields verified before and after updates. */
export interface Compatibility {
  productContract?: string;
  boardId?: string;
  layoutId?: string;
  recoveryAbi?: number;
  chipTarget?: string;
}
/** Custom reconnection hook used by update workflows across device reboots. */
export type Reconnect = (options: {
  previousBootId: bigint;
  data: boolean;
  timeoutMs: number;
  signal?: AbortSignal;
}) => Promise<IrisDevice>;
export type DeviceStatus = Awaited<ReturnType<IrisDevice["control"]["status"]>>;
export type Inventory = Awaited<ReturnType<IrisDevice["systemUpdate"]["inventory"]>>;
export function validateDuration(timeoutMs: number): number {
  check(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 0x7fffffff, "Invalid workflow timeout");
  return timeoutMs;
}

export function validateCompatibility(info: DeviceInfo, expected: Compatibility): Compatibility {
  const result = { ...expected };
  for (const key of ["productContract", "boardId", "layoutId", "recoveryAbi", "chipTarget"] as const) {
    if (expected[key] !== undefined) check(info[key] === expected[key], `Device ${key} mismatch`);
    const value = info[key];
    if (value !== "" && value !== 0) Object.assign(result, { [key]: value });
  }
  return result;
}

/** Enforce one budget across reconnect, health, and read-only acceptance requests. */
export async function withinDeadline<T>(
  timeoutMs: number,
  signal: AbortSignal | undefined,
  work: (signal: AbortSignal, remaining: () => number) => Promise<T>,
): Promise<T> {
  validateDuration(timeoutMs);
  throwIfAborted(signal);
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  const end = performance.now() + timeoutMs;
  const timer = setTimeout(() => controller.abort(new IrisError("TIMEOUT", "Workflow deadline exceeded")), timeoutMs);
  try {
    return await abortable(
      Promise.resolve().then(() => work(controller.signal, () => Math.max(1, end - performance.now()))),
      timeoutMs,
      controller.signal,
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    controller.abort(new DOMException("Workflow scope ended", "AbortError"));
  }
}

export function assertFirmwareIdentity(info: DeviceInfo, image: FirmwareImage): void {
  check(
    image.elfSha256.length === 64 && !/^0+$/.test(image.elfSha256),
    "Image needs a complete nonzero ELF SHA-256 for acceptance",
  );
  check(
    info.projectName === image.projectName && info.appVersion === image.version,
    "Installed firmware identity mismatch",
  );
  check(info.firmwareSha256 === image.elfSha256, "Installed firmware hash mismatch");
}

export function assertHealthyStatus(status: DeviceStatus): void {
  for (const [tag, size] of [
    [TlvTag.CRASH_COUNT, 4],
    [TlvTag.CRASH_LOOP_TRIGGERED, 1],
    [TlvTag.CRASH_RECOVERY_PENDING, 1],
    [TlvTag.CRASH_STATE_ERROR, 4],
  ] as const)
    check(tlvNumber(status.fields, tag, size) === 0, "Post-update crash state is not healthy");
}

export interface AcceptBootOptions {
  deviceId: string;
  previousBootId: bigint;
  role: number;
  compatibility: Compatibility;
  firmware?: FirmwareImage;
  reconnect: Reconnect;
  timeoutMs: number;
  signal?: AbortSignal;
  inspect?: (device: IrisDevice, status: DeviceStatus, signal: AbortSignal, remaining: () => number) => Promise<void>;
}
export async function acceptBoot(options: AcceptBootOptions): Promise<{ device: IrisDevice; info: DeviceStatus }> {
  try {
    return await withinDeadline(options.timeoutMs, options.signal, async (signal, remaining) => {
      const device = await options.reconnect({
        previousBootId: options.previousBootId,
        data: false,
        timeoutMs: remaining(),
        signal,
      });
      const session = device.session("any"),
        info = session.info!;
      check(
        info.deviceId === options.deviceId && info.bootId !== options.previousBootId,
        "Expected the same device with a new boot",
      );
      check(info.firmwareRole === options.role, "Unexpected firmware role after update");
      validateCompatibility(info, options.compatibility);
      if (options.firmware) assertFirmwareIdentity(info, options.firmware);
      while (session.healthyBootId !== info.bootId) {
        throwIfAborted(signal);
        check(
          device.hasLink(session.role) && device.session(session.role) === session,
          "Session changed while awaiting HEALTHY",
        );
        await delay(Math.min(100, remaining()), signal);
      }
      const before = await device.control.status({ signal, timeoutMs: remaining() });
      await options.inspect?.(device, before, signal, remaining);
      const after = await device.control.status({ signal, timeoutMs: remaining() });
      check(
        device.hasLink(session.role) &&
          device.session(session.role) === session &&
          before.bootId === info.bootId &&
          after.bootId === info.bootId,
        "Device changed during acceptance",
      );
      validateCompatibility(after, options.compatibility);
      assertHealthyStatus(after);
      if (options.firmware) assertFirmwareIdentity(after, options.firmware);
      return { device, info: after };
    });
  } catch (cause) {
    throw new OutcomeUnknownError(
      "Installation acceptance failed; inspect device state before submitting another installation",
      cause,
    );
  }
}

export function validateBundleInventory(bundle: IrisFwBundle, inventory: Inventory): void {
  check(inventory.partitionTableSha256 === bundle.targetLayoutSha256, "Installed partition-table hash mismatch");
  const bootloader = bundle.components.find(c => c.kind === "bootloader");
  if (bootloader) check(inventory.bootloaderSha256 === bootloader.sha256, "Installed bootloader hash mismatch");
}
export function bundleTarget(bundle: IrisFwBundle): { role: number; firmware?: FirmwareImage } {
  const recovery = bundle.components.find(c => c.kind === "recovery");
  return {
    role: recovery ? 2 : 1,
    firmware: (recovery ?? bundle.components.find(c => c.kind === "application"))?.firmware,
  };
}

interface SemVer {
  major: string;
  minor: string;
  patch: string;
  prerelease?: string[];
}

function parseSemVer(version: string): SemVer | undefined {
  const match =
    /^(?:v)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(
      version,
    );
  if (!match || match[0] !== version) return undefined;
  const prerelease = match[4]?.split(".");
  if (prerelease?.some(identifier => /^\d+$/.test(identifier) && identifier.length > 1 && identifier.startsWith("0")))
    return undefined;
  return { major: match[1]!, minor: match[2]!, patch: match[3]!, prerelease };
}

function compareNumericIdentifiers(a: string, b: string): number {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

function compareSemVerIdentifiers(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a),
    bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) return compareNumericIdentifiers(a, b);
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

function compareSemVer(a: SemVer, b: SemVer): number {
  for (const field of ["major", "minor", "patch"] as const) {
    const order = compareNumericIdentifiers(a[field], b[field]);
    if (order !== 0) return order;
  }
  const aPrerelease = a.prerelease,
    bPrerelease = b.prerelease;
  if (!aPrerelease || !bPrerelease) return aPrerelease ? -1 : bPrerelease ? 1 : 0;
  for (let i = 0; i < Math.min(aPrerelease.length, bPrerelease.length); i++) {
    const order = compareSemVerIdentifiers(aPrerelease[i]!, bPrerelease[i]!);
    if (order !== 0) return order;
  }
  return aPrerelease.length === bPrerelease.length ? 0 : aPrerelease.length < bPrerelease.length ? -1 : 1;
}

export function versionAtLeast(actual: string, required: string): boolean {
  const a = parseSemVer(actual),
    b = parseSemVer(required);
  return !!a && !!b && compareSemVer(a, b) >= 0;
}
