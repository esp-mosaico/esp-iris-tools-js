import { abortable, delay, withSignal } from "../async";
import { check, IrisError, throwIfAborted } from "../errors";
import type {
  ByteTransport,
  USBConnectionEventLike,
  USBControlTransferParameters,
  USBDeviceLike,
  USBProvider,
} from "./types";

/** Default WebUSB filter matching ESP-Iris vendor bulk interfaces (`303a:4002`, class `ff/00/00`). */
export const IRIS_USB_FILTER = {
  vendorId: 0x303a,
  productId: 0x4002,
  classCode: 0xff,
  subclassCode: 0,
  protocolCode: 0,
};
/** Returns `navigator.usb` or throws `IrisError("UNSUPPORTED")` outside secure/supported browsers. */
export function browserUSB(): USBProvider {
  const usb = typeof navigator === "undefined" ? undefined : (navigator as { usb?: USBProvider }).usb;
  if (!usb) throw new IrisError("UNSUPPORTED", "WebUSB requires a supported browser and secure context");
  return usb;
}
/** Options for opening an ESP-Iris vendor bulk `WebUSBTransport`. */
export interface USBOpenOptions {
  /** Disable only for a raw vendor bulk endpoint, e.g. the firmware echo test. */
  sessionControls?: boolean;
  timeoutMs?: number;
  readSize?: number;
  label?: string;
  signal?: AbortSignal;
  usb?: USBProvider;
}

function findInterface(device: USBDeviceLike) {
  const configurations = device.configuration
    ? [device.configuration, ...device.configurations]
    : device.configurations;
  for (const configuration of configurations) {
    for (const iface of configuration.interfaces) {
      for (const alternate of iface.alternates) {
        if (alternate.interfaceClass !== 0xff || alternate.interfaceSubclass !== 0 || alternate.interfaceProtocol !== 0)
          continue;
        const input = alternate.endpoints.find(ep => ep.type === "bulk" && ep.direction === "in");
        const output = alternate.endpoints.find(ep => ep.type === "bulk" && ep.direction === "out");
        if (input && output) return { configuration, iface, alternate, input, output };
      }
    }
  }
  throw new IrisError("UNSUPPORTED", "No ESP-Iris vendor bulk interface found");
}

/** `ByteTransport` backed by a WebUSB vendor bulk interface and Iris USB session controls. */
export class WebUSBTransport implements ByteTransport {
  readonly label: string;
  private readonly stopped = new AbortController();
  private readonly endpoint: ReturnType<typeof findInterface>;
  private readonly readSize: number;
  private claimed = false;
  private opened = false;
  private sessionOpened = false;
  private disconnected = false;
  private initializing = true;
  private cleanup: Promise<void> = Promise.resolve();
  private closing?: Promise<void>;
  private constructor(
    readonly device: USBDeviceLike,
    private readonly options: USBOpenOptions,
  ) {
    this.endpoint = findInterface(device);
    this.readSize = options.readSize ?? this.endpoint.input.packetSize;
    check(Number.isSafeInteger(this.readSize) && this.readSize > 0, "Invalid USB read size");
    this.label = options.label ?? device.productName ?? "WebUSB";
  }
  private onDisconnect = (event: USBConnectionEventLike) => {
    if (event.device !== this.device) return;
    this.disconnected = true;
    if (this.initializing) this.stopped.abort(new IrisError("DISCONNECTED", "USB device disconnected"));
    else void this.close().catch(() => {});
  };
  private setup(request: number): USBControlTransferParameters {
    return {
      requestType: "vendor",
      recipient: "interface",
      request,
      value: 0,
      index: this.endpoint.iface.interfaceNumber,
    };
  }
  private async sessionControl(request: number, signal?: AbortSignal, timeoutMs = 1000): Promise<void> {
    throwIfAborted(signal);
    const result = await abortable(this.device.controlTransferOut(this.setup(request)), timeoutMs, signal);
    check(result.status === "ok" && result.bytesWritten === 0, "USB session control request failed");
  }
  private cleanupDevice(): Promise<void> {
    return (this.cleanup = this.cleanup.then(async () => {
      if (this.disconnected) return;
      if (this.claimed) {
        this.claimed = false;
        await abortable(this.device.releaseInterface(this.endpoint.iface.interfaceNumber), 1000).catch(() => {});
      }
      if (this.device.opened) {
        await abortable(this.device.close(), 1000).catch(() => {});
      }
    }));
  }
  private runSetupStep(
    operation: Promise<void>,
    signal: AbortSignal,
    isCancelled: () => boolean,
    onSuccess?: () => void,
  ): Promise<void> {
    void operation.then(
      () => {
        onSuccess?.();
        if (isCancelled()) return this.cleanupDevice();
      },
      () => {},
    );
    return withSignal(operation, signal);
  }
  /** Claims the vendor bulk interface, performs USB session open/status polling, and returns a transport. */
  static async open(device: USBDeviceLike, options: USBOpenOptions = {}): Promise<WebUSBTransport> {
    if (device.opened) throw new IrisError("BUSY", "USB device is already open");
    throwIfAborted(options.signal);
    const transport = new WebUSBTransport(device, options);
    const timeoutMs = options.timeoutMs ?? 5000;
    check(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 0x7fffffff, "Invalid USB open timeout");
    const scope = new AbortController();
    const cancel = () => scope.abort(options.signal?.reason);
    const disconnect = () => scope.abort(transport.stopped.signal.reason);
    options.signal?.addEventListener("abort", cancel, { once: true });
    transport.stopped.signal.addEventListener("abort", disconnect, { once: true });
    const timer = setTimeout(
      () => scope.abort(new IrisError("TIMEOUT", "USB session did not become ready")),
      timeoutMs,
    );
    const signal = scope.signal;
    let cancelled = false;
    const isCancelled = () => cancelled;
    try {
      options.usb?.addEventListener?.("disconnect", transport.onDisconnect);
      await transport.runSetupStep(device.open(), signal, isCancelled, () => {
        transport.opened = true;
      });
      throwIfAborted(signal);
      const { configuration, iface, alternate } = transport.endpoint;
      if (device.configuration?.configurationValue !== configuration.configurationValue) {
        await transport.runSetupStep(device.selectConfiguration(configuration.configurationValue), signal, isCancelled);
        throwIfAborted(signal);
      }
      await transport.runSetupStep(device.claimInterface(iface.interfaceNumber), signal, isCancelled, () => {
        transport.claimed = true;
      });
      throwIfAborted(signal);
      const active = device.configuration?.interfaces.find(item => item.interfaceNumber === iface.interfaceNumber);
      if (active?.alternate.alternateSetting !== alternate.alternateSetting) {
        await transport.runSetupStep(
          device.selectAlternateInterface(iface.interfaceNumber, alternate.alternateSetting),
          signal,
          isCancelled,
        );
        throwIfAborted(signal);
      }
      if (options.sessionControls !== false) {
        // OPEN can remain pending while the device retires a previous link.
        transport.sessionOpened = true;
        await transport.sessionControl(0x40, signal, timeoutMs);
        while (true) {
          throwIfAborted(signal);
          const status = await abortable(device.controlTransferIn(transport.setup(0x41), 1), timeoutMs, signal);
          check(status.status === "ok" && status.data?.byteLength === 1, "Invalid USB session status");
          const state = status.data.getUint8(0);
          if (state === 1) break;
          if (state === 2) {
            transport.sessionOpened = false;
            throw new IrisError("BUSY", "ESP-Iris data link is in use");
          }
          check(state === 0 || state === 3, "Unknown USB session status");
          await delay(50, signal);
        }
      }
      throwIfAborted(signal);
      transport.initializing = false;
      return transport;
    } catch (cause) {
      cancelled = true;
      transport.stopped.signal.removeEventListener("abort", disconnect);
      const aborted = signal.aborted,
        reason = signal.reason;
      await transport.close().catch(() => {});
      if (aborted) throw reason;
      if (cause instanceof IrisError) throw cause;
      throw new IrisError("PORT_OPEN", "Unable to open USB device; check permission and other applications", { cause });
    } finally {
      options.signal?.removeEventListener("abort", cancel);
      transport.stopped.signal.removeEventListener("abort", disconnect);
      clearTimeout(timer);
    }
  }
  /** Reads the next bulk IN packet, or `null` once closed/disconnected. */
  async read(): Promise<Uint8Array | null> {
    if (this.stopped.signal.aborted) return null;
    try {
      const result = await withSignal(
        this.device.transferIn(this.endpoint.input.endpointNumber, this.readSize),
        this.stopped.signal,
      );
      check(result.status === "ok" && result.data, "USB bulk read failed");
      return new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength).slice();
    } catch (cause) {
      if (this.stopped.signal.aborted) return null;
      throw new IrisError("DISCONNECTED", "USB bulk read failed", { cause });
    }
  }
  /** Writes a byte buffer over the bulk OUT endpoint. */
  async write(bytes: Uint8Array): Promise<void> {
    throwIfAborted(this.stopped.signal);
    const result = await withSignal(
      this.device.transferOut(this.endpoint.output.endpointNumber, bytes.slice()),
      this.stopped.signal,
    );
    check(result.status === "ok" && result.bytesWritten === bytes.length, "Incomplete USB bulk write");
  }
  /** Releases the USB session, interface, and device handle. */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.options.usb?.removeEventListener?.("disconnect", this.onDisconnect);
    this.stopped.abort(new IrisError("DISCONNECTED", "USB device closed"));
    const previous = this.cleanup;
    this.closing = (async () => {
      await previous;
      if (!this.opened) return;
      if (this.sessionOpened && !this.disconnected) await this.sessionControl(0x42).catch(() => {});
      if (this.claimed && !this.disconnected) {
        this.claimed = false;
        await abortable(this.device.releaseInterface(this.endpoint.iface.interfaceNumber), 1000).catch(() => {});
      }
      if (this.device.opened) {
        try {
          await abortable(this.device.close(), 1000);
        } catch (error) {
          if (!this.disconnected) throw error;
        }
      }
    })();
    this.cleanup = this.closing.catch(() => {});
    return this.closing;
  }
}
