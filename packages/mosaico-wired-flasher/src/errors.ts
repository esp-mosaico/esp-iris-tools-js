import { DeviceError, FileServiceError, FileStatus } from "esp-iris-tools";

/**
 * Structured error codes emitted by `@esp-iris-tools/mosaico-wired-flasher`.
 * Unmapped transport/device errors are passed through directly without wrapping.
 */
export type WiredFlasherErrorCode =
  /** Web Serial API is unavailable or blocked outside a secure context. */
  | "UNSUPPORTED_BROWSER"
  /** User dismissed the browser serial port selection dialog. */
  | "USER_CANCELLED"
  /** Vibe Mode console link (CDC0) lacks `CONSOLE_DATA_SWITCH` (requires Vibe Mode >= 0.6.0). */
  | "CONSOLE_DATA_UNSUPPORTED"
  /** Vibe Mode lacks USB IDEA import RPC (`0x1202/12`) or `import_release` capability (requires Vibe Mode >= 0.6.0). */
  | "IDEA_IMPORT_UNSUPPORTED"
  /** Vibe Mode did not respond on the selected serial port. */
  | "PROBE_FAILED"
  /** Package format, flash layout, or compatibility was rejected locally or by the device (`0x7a02`). */
  | "INCOMPATIBLE_PACKAGE"
  /** Device NAND flash storage is full (`FileStatus.NO_SPACE` / `FACTORY_IDEAS_ERR_STORAGE_FULL` `0x7a01`). */
  | "STORAGE_FULL"
  /** Device Ideas library reached maximum capacity (`FACTORY_IDEAS_ERR_LIBRARY_FULL` `0x7a05`). */
  | "LIBRARY_FULL"
  /** Device NAND storage I/O failed (`FileStatus.IO` / `FACTORY_IDEAS_ERR_STORAGE_IO` `0x7a03`). */
  | "STORAGE_IO_ERROR"
  /** Device rejected file integrity/SHA-256 verification (`FileStatus.HASH_MISMATCH` / `FACTORY_IDEAS_ERR_HASH` `0x7a04`). */
  | "HASH_MISMATCH"
  /** Device rejected signed IDEA release signature (`FACTORY_IDEAS_ERR_SIGNATURE` `0x7a07`). */
  | "SIGNATURE_INVALID"
  /** Device is busy with another operation (`FileStatus.BUSY` / `ESP_ERR_INVALID_STATE` `0x103`). */
  | "DEVICE_BUSY"
  /** Session precondition failed (e.g. install invoked without an active connection). */
  | "FLASH_FAILED";

/**
 * Fine-grained machine-readable reasons for `INCOMPATIBLE_PACKAGE` errors,
 * allowing callers and UIs to localize failure diagnostics without parsing error messages.
 */
export type IncompatiblePackageReason =
  | "invalid-manifest-hash"
  | "invalid-archive"
  | "missing-manifest"
  | "missing-signature"
  | "invalid-manifest-json"
  | "unsupported-schema"
  | "incompatible-bundle"
  | "invalid-folder-entries"
  | "invalid-folder-path"
  | "folder-too-large"
  | "missing-prepared-artifact"
  | "device-rejected";

export interface WiredFlasherErrorOptions {
  cause?: unknown;
  reason?: IncompatiblePackageReason;
  details?: Readonly<Record<string, string | number>>;
}

const FACTORY_IDEAS_ERR_STORAGE_FULL = 0x7a01;
const FACTORY_IDEAS_ERR_NO_COMPATIBLE_RELEASE = 0x7a02;
const FACTORY_IDEAS_ERR_STORAGE_IO = 0x7a03;
const FACTORY_IDEAS_ERR_HASH = 0x7a04;
const FACTORY_IDEAS_ERR_LIBRARY_FULL = 0x7a05;
const FACTORY_IDEAS_ERR_SIGNATURE = 0x7a07;
const ESP_ERR_INVALID_STATE = 0x103;

export class WiredFlasherError extends Error {
  readonly code: WiredFlasherErrorCode;
  readonly reason?: IncompatiblePackageReason;
  readonly details?: Readonly<Record<string, string | number>>;
  override readonly cause?: unknown;

  constructor(code: WiredFlasherErrorCode, message: string, options?: WiredFlasherErrorOptions) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "WiredFlasherError";
    this.code = code;
    this.reason = options?.reason;
    this.details = options?.details;
    this.cause = options?.cause;
  }
}

/**
 * Maps known ESP-Iris file/device error codes into structured `WiredFlasherError` enums.
 * Returns `null` for unmapped errors so callers can pass them through unchanged.
 */
export function mapInstallError(error: unknown): WiredFlasherError | null {
  if (error instanceof WiredFlasherError) return error;

  if (error instanceof FileServiceError) {
    switch (error.status) {
      case FileStatus.NO_SPACE:
        return new WiredFlasherError("STORAGE_FULL", error.message, { cause: error });
      case FileStatus.IO:
        return new WiredFlasherError("STORAGE_IO_ERROR", error.message, { cause: error });
      case FileStatus.HASH_MISMATCH:
        return new WiredFlasherError("HASH_MISMATCH", error.message, { cause: error });
      case FileStatus.BUSY:
        return new WiredFlasherError("DEVICE_BUSY", error.message, { cause: error });
      default:
        return null;
    }
  }

  if (error instanceof DeviceError) {
    switch (error.deviceCode >>> 0) {
      case FACTORY_IDEAS_ERR_STORAGE_FULL:
        return new WiredFlasherError("STORAGE_FULL", error.message, { cause: error });
      case FACTORY_IDEAS_ERR_NO_COMPATIBLE_RELEASE:
        return new WiredFlasherError("INCOMPATIBLE_PACKAGE", error.message, {
          cause: error,
          reason: "device-rejected",
        });
      case FACTORY_IDEAS_ERR_STORAGE_IO:
        return new WiredFlasherError("STORAGE_IO_ERROR", error.message, { cause: error });
      case FACTORY_IDEAS_ERR_HASH:
        return new WiredFlasherError("HASH_MISMATCH", error.message, { cause: error });
      case FACTORY_IDEAS_ERR_LIBRARY_FULL:
        return new WiredFlasherError("LIBRARY_FULL", error.message, { cause: error });
      case FACTORY_IDEAS_ERR_SIGNATURE:
        return new WiredFlasherError("SIGNATURE_INVALID", error.message, { cause: error });
      case ESP_ERR_INVALID_STATE:
        return new WiredFlasherError("DEVICE_BUSY", error.message, { cause: error });
      default:
        return null;
    }
  }

  return null;
}

export interface WiredFlashLogEntry {
  readonly timestamp: number;
  readonly level: "info" | "warn" | "error";
  readonly source: "session" | "iris";
  readonly message: string;
}

export type WiredFlashLogFn = (entry: WiredFlashLogEntry) => void;

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
  }
}
