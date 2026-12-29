import { afterEach, expect, it } from "vitest";
import { IrisClient } from "../src/client";
import { Capability } from "../src/protocol/constants";
import type { SerialPortLike } from "../src/transport/types";
import { MockDevice } from "./helpers/device";
class Port implements SerialPortLike {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  unavailable = false;
  opens = 0;
  constructor(readonly device: MockDevice) {}
  getInfo() {
    return { usbVendorId: 0x303a, usbProductId: 0x4002 };
  }
  async open() {
    this.opens++;
    if (this.unavailable) throw new DOMException("Gone", "NetworkError");
    this.readable = new ReadableStream({
      pull: async c => {
        const b = await this.device.read();
        try {
          if (b) c.enqueue(b);
          else c.close();
        } catch {
          /* cancelled */
        }
      },
      cancel: () => this.device.close(),
    });
    this.writable = new WritableStream({ write: bytes => this.device.write(bytes), abort: () => this.device.close() });
  }
  async setSignals() {}
  async close() {}
}
const clients: IrisClient[] = [];
async function disconnected() {
  const client = new IrisClient({ handshakeTimeoutMs: 100 });
  clients.push(client);
  const old = new Port(new MockDevice("control"));
  await client.connect(old, "control");
  const boot = client.device.info!.bootId;
  await client.device.close();
  old.unavailable = true;
  return { client, old, boot };
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close()));
});
it("reselects a re-enumerated port and checks identity before its owner handshake", async () => {
  const { client, boot } = await disconnected();
  const wrong = new MockDevice("control");
  wrong.deviceId[15] = 99;
  wrong.bootId++;
  const right = new MockDevice("control");
  right.bootId++;
  let selections = 0;
  await client.reconnect({
    previousBootId: boot,
    timeoutMs: 2000,
    selectionDelayMs: 0,
    onPortSelection: async request => {
      expect(request.role).toBe("control");
      expect(request.deviceId).toBe(client.device.info!.deviceId);
      return new Port(selections++ ? right : wrong);
    },
  });
  expect(selections).toBe(2);
  expect(wrong.owner).toBeUndefined();
  expect(wrong.closed).toBe(true);
  expect(right.owner).toBeDefined();
});
it("cancels a pending selection without opening a late result", async () => {
  const { client, boot } = await disconnected();
  const abort = new AbortController();
  const late = new Port(new MockDevice("control"));
  let selected!: (port: SerialPortLike) => void;
  const pending = client.reconnect({
    previousBootId: boot,
    signal: abort.signal,
    selectionDelayMs: 0,
    timeoutMs: 1000,
    onPortSelection: () =>
      new Promise(resolve => {
        selected = resolve;
      }),
  });
  const outcome = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  while (!selected) await new Promise(r => setTimeout(r, 10));
  abort.abort();
  await outcome;
  selected(late);
  await new Promise(r => setTimeout(r, 10));
  expect(late.opens).toBe(0);
});
it("client.close ends pending reconnection and the selection callback receives cancellation", async () => {
  const { client } = await disconnected();
  let requestSignal: AbortSignal | undefined;
  const pending = client.reconnect({
    selectionDelayMs: 0,
    onPortSelection: request => {
      requestSignal = request.signal;
      return new Promise(() => {});
    },
  });
  const rejected = expect(pending).rejects.toMatchObject({ code: "DISCONNECTED" });
  while (!requestSignal) await new Promise(r => setTimeout(r, 10));
  await client.close();
  await rejected;
  expect(requestSignal.aborted).toBe(true);
});
it("bounds user selection by the overall reconnect deadline", async () => {
  const client = new IrisClient();
  clients.push(client);
  let signal: AbortSignal | undefined;
  await expect(
    client.reconnect({
      timeoutMs: 20,
      onPortSelection: request => {
        signal = request.signal;
        return new Promise(() => {});
      },
    }),
  ).rejects.toMatchObject({ code: "RECONNECT_TIMEOUT" });
  expect(signal?.aborted).toBe(true);
});
it("remembers an automatically detected data port and reconnects without requesting control", async () => {
  const client = new IrisClient();
  clients.push(client);
  const old = new Port(new MockDevice("data"));
  await client.connect(old);
  const boot = client.device.info!.bootId;
  await client.device.close();
  old.unavailable = true;
  const next = new MockDevice("data");
  next.bootId++;
  await client.reconnect({
    previousBootId: boot,
    timeoutMs: 2000,
    selectionDelayMs: 0,
    onPortSelection: async request => {
      expect(request.role).toBe("data");
      return new Port(next);
    },
  });
  expect(client.device.connected).toBe(true);
  expect(client.device.hasLink("control")).toBe(false);
  expect((await client.device.control.status()).role).toBe("data");
});
it("reconnect({ data: true }) accepts an existing data link without selecting control", async () => {
  const client = new IrisClient();
  clients.push(client);
  await client.connect(new Port(new MockDevice("data")));
  await expect(
    client.reconnect({
      data: true,
      timeoutMs: 100,
      onPortSelection: async () => {
        throw new Error("Unexpected selection");
      },
    }),
  ).resolves.toBe(client.device);
});
it("keeps both remembered roles when auto-detecting data after control", async () => {
  const client = new IrisClient();
  clients.push(client);
  const control = new Port(new MockDevice("control")),
    data = new Port(new MockDevice("data"));
  await client.connect(control);
  await client.connect(data);
  await client.connect(data);
  expect(data.opens).toBe(1);
  await client.device.close();
  control.unavailable = data.unavailable = true;
  const next = new MockDevice("control");
  next.bootId++;
  await client.reconnect({
    timeoutMs: 2000,
    selectionDelayMs: 0,
    onPortSelection: async request => {
      expect(request.role).toBe("control");
      return new Port(next);
    },
  });
  expect(client.device.hasLink("control")).toBe(true);
});

it("reconnects a switched CDC0 for data work without selecting a second port", async () => {
  const { client, boot } = await disconnected();
  const next = new MockDevice("control");
  next.bootId++;
  next.caps |= Capability.CONSOLE_DATA_SWITCH;
  const selected: string[] = [];
  await client.reconnect({
    previousBootId: boot,
    data: true,
    timeoutMs: 2000,
    selectionDelayMs: 0,
    onPortSelection: async request => {
      selected.push(request.role);
      return new Port(next);
    },
  });
  expect(selected).toEqual(["control"]);
  expect(client.device.hasLink("control")).toBe(true);
  expect(client.device.hasLink("data")).toBe(false);
  expect(client.device.wireMode).toBe("binary");
  expect((await client.device.files.volumes()).volumes[0]!.id).toBe("nand");
});
