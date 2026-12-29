/** Base SDK error carrying a structured machine-readable `code`. */
export class IrisError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}
/** Raised when an incoming frame, response, or manifest violates protocol rules. */
export class ProtocolError extends IrisError {
  constructor(message: string) {
    super("PROTOCOL", message);
  }
}
/** Raised when the connected device returns a non-zero error code. */
export class DeviceError extends IrisError {
  constructor(
    public readonly deviceCode: number,
    message = "Device rejected the request",
  ) {
    super("DEVICE", `${message} (0x${(deviceCode >>> 0).toString(16)})`);
  }
}
/** Raised when a mutating request may have completed on the device; inspect status before retrying. */
export class OutcomeUnknownError extends IrisError {
  constructor(message: string, cause?: unknown) {
    super("OUTCOME_UNKNOWN", message, { cause });
  }
}
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ProtocolError(message);
}
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Operation aborted", "AbortError");
}
export function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
