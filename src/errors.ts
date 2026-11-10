export class IrisError extends Error {
  constructor(public readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options); this.name = new.target.name;
  }
}
export class ProtocolError extends IrisError {
  constructor(message: string) { super("PROTOCOL", message); }
}
export class DeviceError extends IrisError {
  constructor(public readonly deviceCode: number, message = "Device rejected the request") {
    super("DEVICE", `${message} (0x${(deviceCode >>> 0).toString(16)})`);
  }
}
export class OutcomeUnknownError extends IrisError {
  constructor(message: string, cause?: unknown) { super("OUTCOME_UNKNOWN", message, { cause }); }
}
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ProtocolError(message);
}
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Operation aborted", "AbortError");
}
