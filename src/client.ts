import { abortable, delay, Mutex } from "./async";
import { IrisDevice } from "./device/device";
import { check, IrisError, throwIfAborted } from "./errors";
import type { LinkRole } from "./session/info";
import { IrisSession } from "./session/session";
import type {
  ByteTransport,
  SerialPortLike,
  SerialProvider,
  USBDeviceFilter,
  USBDeviceLike,
  USBProvider,
} from "./transport/types";
import { browserUSB, IRIS_USB_FILTER, WebUSBTransport, type USBOpenOptions } from "./transport/web-usb";
import { browserSerial, WebSerialTransport, type SerialOpenOptions } from "./transport/web-serial";
/** Context passed to `onPortSelection` when manual serial port re-authorization is needed. */
export interface PortSelectionRequest {
  role: LinkRole;
  deviceId?: string;
  previousBootId?: bigint;
  reason: unknown;
  signal: AbortSignal;
}
/** Callback invoked to request a newly authorized serial port during reconnection. */
export type PortSelector = (request: PortSelectionRequest) => Promise<SerialPortLike>;
/** Context passed to `onDeviceSelection` when manual WebUSB device re-authorization is needed. */
export interface DeviceSelectionRequest extends PortSelectionRequest {
  role: "data";
}
/** Callback invoked to request a newly authorized USB device during reconnection. */
export type DeviceSelector = (request: DeviceSelectionRequest) => Promise<USBDeviceLike>;
/** Transport backend used by `IrisClient`. */
export type ClientTransport = "webusb" | "webserial";
/** Configuration options for constructing an `IrisClient`. */
export interface ClientOptions {
  transport?: ClientTransport;
  usb?: USBProvider;
  usbOptions?: Omit<USBOpenOptions, "usb" | "signal" | "sessionControls">;
  /** The application calls requestDevice() from a button's user gesture. */
  onDeviceSelection?: DeviceSelector;
  serial?: SerialProvider;
  serialOptions?: SerialOpenOptions;
  handshakeTimeoutMs?: number;
  /** The application renders a button; it must call requestPort() from that button's user gesture. */
  onPortSelection?: PortSelector;
}
/** Options controlling device/port reconnection behavior. */
export interface ReconnectOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  previousBootId?: bigint;
  data?: boolean;
  onPortSelection?: PortSelector;
  onDeviceSelection?: DeviceSelector;
  selectionDelayMs?: number;
}
/** High-level browser client managing device transport, handshakes, pairing, and reconnection. */
export class IrisClient {
  /** Bound logical device exposing control, file, update, media, OTA, and crash services. */
  readonly device = new IrisDevice();
  private readonly owner = crypto.getRandomValues(new Uint8Array(16));
  private ports = new Map<LinkRole, SerialPortLike>();
  private lifecycle = new Mutex();
  private generation = 0;
  private opening = new Set<IrisSession>();
  private openingUSB = new Set<AbortController>();
  private usbDevice?: USBDeviceLike;
  private connectedTransport?: ClientTransport;
  private reconnecting = new Set<AbortController>();
  private reconnection = new Mutex();
  constructor(readonly options: ClientOptions = {}) {}
  /** Active or configured transport mode (`"webusb"` by default). */
  get transport(): ClientTransport {
    return (
      this.connectedTransport ??
      this.options.transport ??
      (this.options.usb || this.options.onDeviceSelection || !(this.options.serial || this.options.onPortSelection)
        ? "webusb"
        : "webserial")
    );
  }
  /** Active WebUSB provider (defaults to `navigator.usb`). */
  get usb(): USBProvider {
    return this.options.usb ?? browserUSB();
  }
  /** Call directly from a user gesture. */
  requestDevice(filters: USBDeviceFilter[] = [IRIS_USB_FILTER]): Promise<USBDeviceLike> {
    return this.usb.requestDevice({ filters });
  }
  /** Enumerates previously authorized USB devices matching the provider. */
  getDevices(): Promise<USBDeviceLike[]> {
    return this.usb.getDevices();
  }
  /** WebUSB provides the binary data link, including control RPCs and updates. */
  connectUSB(device: USBDeviceLike, signal?: AbortSignal): Promise<IrisDevice> {
    return this.connectUSBSelected(device, signal);
  }
  private async connectUSBSelected(
    device: USBDeviceLike,
    signal?: AbortSignal,
    previousBootId?: bigint,
  ): Promise<IrisDevice> {
    const generation = this.generation;
    throwIfAborted(signal);
    const scope = new AbortController();
    this.openingUSB.add(scope);
    const cancel = () => scope.abort(signal?.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await this.lifecycle.run(async () => {
        const connectionSignal = scope.signal;
        check(generation === this.generation, "Connection cancelled");
        if (
          this.connectedTransport === "webusb" &&
          this.usbDevice === device &&
          this.device.hasLink("data") &&
          (previousBootId === undefined || this.device.info?.bootId !== previousBootId)
        )
          return this.device;
        await this.device.close();
        throwIfAborted(connectionSignal);
        const usb =
          this.options.usb ?? (typeof navigator !== "undefined" ? (navigator as { usb?: USBProvider }).usb : undefined);
        const transport = await WebUSBTransport.open(device, {
          ...this.options.usbOptions,
          usb,
          signal: connectionSignal,
        });
        try {
          throwIfAborted(connectionSignal);
          check(generation === this.generation, "Connection cancelled");
          const connected = await this.attachTransport(transport, "data", connectionSignal, generation, {
            previousBootId,
            keepaliveMs: 2000,
          });
          check(generation === this.generation && connected.hasLink("data"), "Connection cancelled");
          this.usbDevice = device;
          this.connectedTransport = "webusb";
          return connected;
        } catch (error) {
          await transport.close().catch(() => {});
          throw error;
        }
      }, scope.signal);
    } finally {
      signal?.removeEventListener("abort", cancel);
      this.openingUSB.delete(scope);
    }
  }
  /** Active Web Serial provider (defaults to `navigator.serial`). */
  get serial(): SerialProvider {
    return this.options.serial ?? browserSerial();
  }
  /** Call directly from a user gesture. No authorization dialog is opened by connect(). */
  requestPort(filters = [{ usbVendorId: 0x303a, usbProductId: 0x4002 }]): Promise<SerialPortLike> {
    return this.serial.requestPort({ filters });
  }
  /** Enumerates previously authorized serial ports matching the provider. */
  getPorts(): Promise<SerialPortLike[]> {
    return this.serial.getPorts();
  }
  /** Opens a Web Serial port, performs the Iris handshake, and attaches it to `device`. */
  connect(port: SerialPortLike, role: LinkRole | "auto" = "auto", signal?: AbortSignal): Promise<IrisDevice> {
    const generation = this.generation;
    return this.lifecycle.run(async () => {
      throwIfAborted(signal);
      check(generation === this.generation, "Connection cancelled");
      if (this.connectedTransport === "webusb") await this.device.close();
      for (const [otherRole, other] of this.ports) {
        check(other !== port || role === "auto" || otherRole === role, "A serial port cannot serve both Iris roles");
        if (role === "auto" && other === port && this.device.hasLink(otherRole)) return this.device;
        if (other === port && this.device.hasLink(otherRole)) await this.device.detach(otherRole);
      }
      if (role !== "auto" && this.device.hasLink(role)) await this.device.detach(role);
      const transport = await WebSerialTransport.open(port, this.options.serialOptions);
      try {
        throwIfAborted(signal);
        check(generation === this.generation, "Connection cancelled");
        const device = await this.attachTransport(transport, role, signal, generation);
        const connectedRole = (["control", "data"] as const).find(
          r => device.hasLink(r) && device.session(r).transport === transport,
        );
        check(generation === this.generation && connectedRole, "Connection cancelled");
        this.ports.set(connectedRole, port);
        this.connectedTransport = "webserial";
        return device;
      } catch (error) {
        await transport.close().catch(() => {});
        throw error;
      }
    }, signal);
  }
  /** Useful for embedding and deterministic testing; supplied transport ownership transfers to the client. */
  async attachTransport(
    transport: ByteTransport,
    role: LinkRole | "auto" = "auto",
    signal?: AbortSignal,
    generation = this.generation,
    constraints: { previousBootId?: bigint; keepaliveMs?: number } = {},
  ): Promise<IrisDevice> {
    const session = new IrisSession(transport, {
      role,
      ownerId: this.owner,
      timeoutMs: this.options.handshakeTimeoutMs,
      expectedDeviceId: this.device.info?.deviceId,
      keepaliveMs: constraints.keepaliveMs,
      validateHello: info => {
        check(
          constraints.previousBootId === undefined || info.bootId !== constraints.previousBootId,
          "Device has not rebooted",
        );
        const peerRole = info.role === "data" ? "control" : "data";
        if (!this.device.hasLink(peerRole)) return;
        const peer = this.device.session(peerRole).info!;
        check(info.bootId === peer.bootId, "Device boot mismatch");
        check(info.sessionId !== peer.sessionId, "Control/data sessions must be distinct");
      },
    });
    this.opening.add(session);
    const offs = [
      session.on("raw", value => this.device.emit("raw", value)),
      session.on("console", bytes => this.device.emit("console", bytes)),
    ];
    session.on("closed", () => offs.forEach(off => off()));
    try {
      check(generation === this.generation, "Connection cancelled");
      await session.connect(signal);
      check(generation === this.generation, "Connection cancelled");
      await this.device.attach(session);
      return this.device;
    } catch (error) {
      await session.close(error);
      throw error;
    } finally {
      this.opening.delete(session);
    }
  }
  /** Reopen remembered ports, then optionally ask the application for a newly selected port. */
  reconnect(options: ReconnectOptions = {}): Promise<IrisDevice> {
    const generation = this.generation;
    return this.reconnection.run(() => this.reconnectSelected(options, generation), options.signal);
  }
  private async reconnectSelected(options: ReconnectOptions, generation: number): Promise<IrisDevice> {
    check(generation === this.generation, "Reconnect cancelled");
    const timeoutMs = options.timeoutMs ?? 30000,
      selectionDelay = options.selectionDelayMs ?? 2000;
    check(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 0x7fffffff, "Invalid reconnect timeout");
    check(Number.isFinite(selectionDelay) && selectionDelay >= 0, "Invalid selection delay");
    throwIfAborted(options.signal);
    const scope = new AbortController();
    this.reconnecting.add(scope);
    const cancel = () => scope.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(
      () => scope.abort(new IrisError("RECONNECT_TIMEOUT", "Device did not reconnect within the allowed time")),
      timeoutMs,
    );
    const end = performance.now() + timeoutMs;
    const selector = options.onPortSelection ?? this.options.onPortSelection;
    const firstFailure = new Map<LinkRole, number>();
    const signal = scope.signal;
    let lastError: unknown;
    try {
      const transport =
        !this.connectedTransport &&
        this.options.transport === undefined &&
        !this.options.usb &&
        !this.options.onDeviceSelection &&
        options.onPortSelection &&
        !options.onDeviceSelection
          ? "webserial"
          : this.transport;
      if (transport === "webusb") return await this.reconnectUSB(options, signal, end, selectionDelay, generation);
      while (true) {
        throwIfAborted(signal);
        check(generation === this.generation, "Reconnect cancelled");
        if (
          this.device.connected &&
          options.previousBootId !== undefined &&
          this.device.info?.bootId === options.previousBootId
        ) {
          await delay(100, signal);
          continue;
        }
        let role: LinkRole | undefined;
        if (!this.device.connected) {
          role =
            this.ports.has("data") && (options.data || !this.ports.has("control"))
              ? "data"
              : this.ports.has("control") || !options.data
                ? "control"
                : "data";
        } else if (options.data && !this.device.hasLink("data")) {
          if (this.device.canUseData()) {
            await this.device.ensureDataSession(undefined, { signal, timeoutMs: Math.max(1, end - performance.now()) });
            return this.device;
          }
          role = "data";
        }
        if (!role) return this.device;
        let port = this.ports.get(role);
        try {
          const failedSince = firstFailure.get(role);
          if (!port || (selector && failedSince !== undefined && performance.now() - failedSince >= selectionDelay)) {
            if (!selector) throw new IrisError("SELECTION_REQUIRED", `Select the ${role} port`);
            port = await abortable(
              selector({
                role,
                deviceId: this.device.info?.deviceId,
                previousBootId: options.previousBootId,
                reason: lastError,
                signal,
              }),
              Math.max(1, end - performance.now()),
              signal,
            );
            throwIfAborted(signal);
          }
          await this.connect(port, role, signal);
          firstFailure.delete(role);
        } catch (error) {
          throwIfAborted(signal);
          if (error instanceof IrisError && error.code === "SELECTION_REQUIRED") throw error;
          if (error instanceof DOMException && (error.name === "NotFoundError" || error.name === "AbortError"))
            throw error;
          lastError = error;
          if (!firstFailure.has(role)) firstFailure.set(role, performance.now());
          await delay(250, signal);
        }
      }
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", cancel);
      this.reconnecting.delete(scope);
      scope.abort(new DOMException("Reconnect finished", "AbortError"));
    }
  }
  private async reconnectUSB(
    options: ReconnectOptions,
    signal: AbortSignal,
    end: number,
    selectionDelay: number,
    generation: number,
  ): Promise<IrisDevice> {
    const selector = options.onDeviceSelection ?? this.options.onDeviceSelection;
    const remembered = this.usbDevice;
    let firstFailure: number | undefined, lastError: unknown;
    while (true) {
      throwIfAborted(signal);
      check(generation === this.generation, "Reconnect cancelled");
      if (this.device.hasLink("data")) {
        if (options.previousBootId === undefined || this.device.info?.bootId !== options.previousBootId)
          return this.device;
        await delay(100, signal);
        continue;
      }
      try {
        const authorized = await abortable(this.getDevices(), Math.max(1, end - performance.now()), signal);
        const candidates = remembered
          ? authorized.filter(
              candidate =>
                candidate === remembered ||
                (!!remembered.serialNumber &&
                  candidate.serialNumber === remembered.serialNumber &&
                  candidate.vendorId === remembered.vendorId &&
                  candidate.productId === remembered.productId),
            )
          : [];
        for (const candidate of candidates) {
          try {
            return await this.connectUSBSelected(candidate, signal, options.previousBootId);
          } catch (error) {
            throwIfAborted(signal);
            lastError = error;
          }
        }
        const now = performance.now();
        firstFailure ??= now;
        if (!remembered || (selector && now - firstFailure >= selectionDelay)) {
          if (!selector) throw new IrisError("SELECTION_REQUIRED", "Select the USB device");
          const selected = await abortable(
            selector({
              role: "data",
              deviceId: this.device.info?.deviceId,
              previousBootId: options.previousBootId,
              reason: lastError,
              signal,
            }),
            Math.max(1, end - performance.now()),
            signal,
          );
          throwIfAborted(signal);
          return await this.connectUSBSelected(selected, signal, options.previousBootId);
        }
      } catch (error) {
        throwIfAborted(signal);
        if (error instanceof IrisError && ["SELECTION_REQUIRED", "UNSUPPORTED"].includes(error.code)) throw error;
        if (error instanceof DOMException && (error.name === "NotFoundError" || error.name === "AbortError"))
          throw error;
        lastError = error;
        firstFailure ??= performance.now();
      }
      await delay(250, signal);
    }
  }
  /** Closes all active links, cancels pending reconnections, and releases underlying transports. */
  async close(): Promise<void> {
    this.generation++;
    const pendingUSB = this.openingUSB.size > 0;
    for (const scope of this.openingUSB) scope.abort(new IrisError("DISCONNECTED", "Client closed"));
    for (const scope of this.reconnecting) scope.abort(new IrisError("DISCONNECTED", "Client closed"));
    await Promise.all([...this.opening].map(s => s.close()));
    await this.device.close();
    if (pendingUSB) await this.lifecycle.run(async () => {});
  }
}
