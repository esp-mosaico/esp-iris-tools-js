import { IrisError } from "../errors";
import type { ByteTransport, SerialPortLike, SerialProvider } from "./types";
/** Returns `navigator.serial` or throws `IrisError("UNSUPPORTED")` outside secure/supported browsers. */
export function browserSerial(): SerialProvider {
  if (typeof navigator === "undefined" || !("serial" in navigator))
    throw new IrisError("UNSUPPORTED", "Web Serial requires a supported browser and secure context");
  return navigator.serial as SerialProvider;
}
/** Options for opening a `WebSerialTransport`. */
export interface SerialOpenOptions {
  baudRate?: number;
  bufferSize?: number;
  /** CDC needs DTR. Use preserve for UART/JTAG with board-specific reset wiring. */
  signals?: "cdc" | "preserve";
  label?: string;
}
/** `ByteTransport` wrapping a browser Web Serial port. */
export class WebSerialTransport implements ByteTransport {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private closing?: Promise<void>;
  readonly label: string;
  private constructor(
    readonly port: SerialPortLike,
    options: SerialOpenOptions,
  ) {
    if (!port.readable || !port.writable) throw new IrisError("PORT_CLOSED", "Serial streams unavailable");
    this.reader = port.readable.getReader();
    this.writer = port.writable.getWriter();
    this.label = options.label ?? "Web Serial";
  }
  /** Opens the serial port with configured baud rate and DTR/RTS signal handling. */
  static async open(port: SerialPortLike, options: SerialOpenOptions = {}): Promise<WebSerialTransport> {
    try {
      await port.open({
        baudRate: options.baudRate ?? 115200,
        bufferSize: options.bufferSize ?? 65536,
        flowControl: "none",
      });
    } catch (cause) {
      throw new IrisError("PORT_OPEN", "Unable to open port; check permission and other applications", { cause });
    }
    try {
      // A single steady signal setting, never an esptool reset sequence.
      if (options.signals !== "preserve") await port.setSignals({ dataTerminalReady: true, requestToSend: false });
      return new WebSerialTransport(port, options);
    } catch (cause) {
      await port.close().catch(() => {});
      throw cause;
    }
  }
  async read(): Promise<Uint8Array | null> {
    if (this.closing) return null;
    const { done, value } = await this.reader.read();
    return done ? null : value;
  }
  async write(bytes: Uint8Array): Promise<void> {
    if (this.closing) throw new IrisError("DISCONNECTED", "Serial port is closing");
    await this.writer.write(bytes);
  }
  close(): Promise<void> {
    return (this.closing ??= (async () => {
      await Promise.allSettled([this.reader.cancel(), this.writer.abort()]);
      this.reader.releaseLock();
      this.writer.releaseLock();
      await this.port.close();
    })());
  }
}
