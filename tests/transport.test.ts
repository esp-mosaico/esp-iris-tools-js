import { expect, it } from "vitest";
import { WebSerialTransport } from "../src/transport/web-serial";
import { IrisClient } from "../src/client";
import type { SerialPortLike } from "../src/transport/types";
import { MockDevice } from "./helpers/device";
export class MockSerialPort implements SerialPortLike {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  signals: object[] = [];
  opens = 0;
  closes = 0;
  constructor(readonly device: MockDevice) {}
  getInfo() {
    return { usbVendorId: 0x303a, usbProductId: 0x4002 };
  }
  async open() {
    this.opens++;
    this.readable = new ReadableStream({
      pull: async controller => {
        const bytes = await this.device.read();
        try {
          if (bytes) controller.enqueue(bytes);
          else controller.close();
        } catch {
          /* Stream cancelled. */
        }
      },
      cancel: () => this.device.close(),
    });
    this.writable = new WritableStream({ write: b => this.device.write(b), abort: () => this.device.close() });
  }
  async setSignals(signals: object) {
    this.signals.push(signals);
  }
  async close() {
    expect(this.readable?.locked).toBe(false);
    expect(this.writable?.locked).toBe(false);
    this.closes++;
  }
}
it("opens CDC with steady signals and releases stream locks on close", async () => {
  const port = new MockSerialPort(new MockDevice("control"));
  const transport = await WebSerialTransport.open(port);
  const read = transport.read();
  await transport.close();
  expect(await read).toBeNull();
  expect(port.signals).toEqual([{ dataTerminalReady: true, requestToSend: false }]);
  expect(port.closes).toBe(1);
  await transport.close();
  expect(port.closes).toBe(1);
});
it("leaves UART/JTAG signals alone when requested", async () => {
  const port = new MockSerialPort(new MockDevice("control"));
  const t = await WebSerialTransport.open(port, { signals: "preserve" });
  await t.close();
  expect(port.signals).toEqual([]);
});
it("connects through browser streams, keeps authorization separate and rejects double use", async () => {
  const port = new MockSerialPort(new MockDevice("control")),
    client = new IrisClient();
  try {
    await client.connect(port, "control");
    expect(client.device.connected).toBe(true);
    await expect(client.connect(port, "data")).rejects.toThrow("both");
  } finally {
    await client.close();
  }
});
