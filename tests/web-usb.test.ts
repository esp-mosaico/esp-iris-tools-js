import { afterEach, expect, it, vi } from "vitest";
import { IrisClient, IRIS_USB_FILTER, WebUSBTransport } from "../src";
import type {
  USBConnectionEventLike,
  USBControlTransferParameters,
  USBDeviceFilter,
  USBDeviceLike,
  USBProvider,
} from "../src";
import { Channel, ControlType as C } from "../src/protocol/constants";
import { MockDevice } from "./helpers/device";

const cdc = { alternateSetting: 0, interfaceClass: 2, interfaceSubclass: 2, interfaceProtocol: 1, endpoints: [] };
const vendor = {
  alternateSetting: 1,
  interfaceClass: 0xff,
  interfaceSubclass: 0,
  interfaceProtocol: 0,
  endpoints: [
    { endpointNumber: 7, direction: "in", type: "bulk", packetSize: 64 },
    { endpointNumber: 6, direction: "out", type: "bulk", packetSize: 64 },
  ],
} as const;
const configuration = {
  configurationValue: 2,
  interfaces: [
    { interfaceNumber: 0, alternate: cdc, alternates: [cdc] },
    { interfaceNumber: 4, alternate: cdc, alternates: [cdc, vendor] },
  ],
};

class USBDevice implements USBDeviceLike {
  vendorId = 0x303a;
  productId = 0x4002;
  serialNumber = "010203040506";
  productName = "ESP-Iris";
  opened = false;
  configuration: USBDeviceLike["configuration"] = null;
  configurations = [configuration];
  opens = 0;
  closes = 0;
  claims: number[] = [];
  releases: number[] = [];
  alternates: number[][] = [];
  control: number[] = [];
  statuses = [1];
  partialWrite = false;
  beforeOpen?: () => Promise<void>;
  beforeSelectConfiguration?: () => Promise<void>;
  beforeClaimInterface?: () => Promise<void>;
  beforeSelectAlternate?: () => Promise<void>;
  beforeStatus?: () => Promise<void>;
  constructor(readonly device = new MockDevice("data")) {}
  async open() {
    this.opens++;
    await this.beforeOpen?.();
    this.opened = true;
  }
  async close() {
    this.closes++;
    this.opened = false;
    await this.device.close();
  }
  async selectConfiguration(value: number) {
    expect(value).toBe(2);
    await this.beforeSelectConfiguration?.();
    this.configuration = configuration;
  }
  async claimInterface(value: number) {
    await this.beforeClaimInterface?.();
    this.claims.push(value);
  }
  async releaseInterface(value: number) {
    this.releases.push(value);
  }
  async selectAlternateInterface(value: number, alternate: number) {
    await this.beforeSelectAlternate?.();
    this.alternates.push([value, alternate]);
  }
  checkControl(setup: USBControlTransferParameters) {
    expect(setup).toEqual({
      requestType: "vendor",
      recipient: "interface",
      value: 0,
      index: 4,
      request: setup.request,
    });
    this.control.push(setup.request);
  }
  async controlTransferIn(setup: USBControlTransferParameters, length: number) {
    this.checkControl(setup);
    expect(setup.request).toBe(0x41);
    expect(length).toBe(1);
    await this.beforeStatus?.();
    return { status: "ok" as const, data: new DataView(Uint8Array.of(0, this.statuses.shift() ?? 1, 0).buffer, 1, 1) };
  }
  async controlTransferOut(setup: USBControlTransferParameters, data?: BufferSource) {
    this.checkControl(setup);
    expect(data?.byteLength ?? 0).toBe(0);
    return { status: "ok" as const, bytesWritten: 0 };
  }
  async transferIn(endpoint: number, length: number) {
    expect(endpoint).toBe(7);
    expect(length).toBe(64);
    const bytes = await this.device.read();
    if (!bytes) throw new DOMException("Disconnected", "NetworkError");
    const buffer = new Uint8Array(bytes.length + 4);
    buffer.set(bytes, 2);
    return { status: "ok" as const, data: new DataView(buffer.buffer, 2, bytes.length) };
  }
  async transferOut(endpoint: number, data: BufferSource) {
    expect(endpoint).toBe(6);
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    if (!this.partialWrite) await this.device.write(bytes);
    return { status: "ok" as const, bytesWritten: this.partialWrite ? bytes.length - 1 : bytes.length };
  }
}
class USB implements USBProvider {
  authorized: USBDevice[] = [];
  requests: USBDeviceFilter[][] = [];
  listeners = new Set<(event: USBConnectionEventLike) => void>();
  async requestDevice(options: { filters: USBDeviceFilter[] }) {
    this.requests.push(options.filters);
    return this.authorized[0]!;
  }
  async getDevices() {
    return this.authorized;
  }
  addEventListener(_type: "disconnect", listener: (event: USBConnectionEventLike) => void) {
    this.listeners.add(listener);
  }
  removeEventListener(_type: "disconnect", listener: (event: USBConnectionEventLike) => void) {
    this.listeners.delete(listener);
  }
  disconnect(device: USBDevice) {
    this.authorized = this.authorized.filter(d => d !== device);
    for (const listener of this.listeners) listener({ device });
  }
}

const clients: IrisClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close()));
  vi.useRealTimers();
});
function makeClient(usb: USB) {
  const client = new IrisClient({ usb });
  clients.push(client);
  return client;
}

it("claims the vendor alternate and negotiates a pending session before bulk IO", async () => {
  const device = new USBDevice();
  device.statuses = [3, 3, 1];
  const transport = await WebUSBTransport.open(device);
  try {
    expect(device.claims).toEqual([4]);
    expect(device.alternates).toEqual([[4, 1]]);
    expect(device.control).toEqual([0x40, 0x41, 0x41, 0x41]);
    expect((await transport.read())?.length).toBe(17);
    device.partialWrite = true;
    await expect(transport.write(Uint8Array.of(1, 2))).rejects.toThrow("Incomplete USB bulk write");
  } finally {
    await transport.close();
  }
  expect(device.control.at(-1)).toBe(0x42);
  expect(device.releases).toEqual([4]);
  expect(device.closes).toBe(1);
});
it("does not send CLOSE for a busy session or open a device without the bulk pair", async () => {
  const busy = new USBDevice();
  busy.statuses = [2];
  await expect(WebUSBTransport.open(busy)).rejects.toMatchObject({ code: "BUSY" });
  expect(busy.control).toEqual([0x40, 0x41]);
  expect(busy.releases).toEqual([4]);
  expect(busy.closes).toBe(1);
  const unsupported = new USBDevice();
  unsupported.configurations = [];
  await expect(WebUSBTransport.open(unsupported)).rejects.toMatchObject({ code: "UNSUPPORTED" });
  expect(unsupported.opens).toBe(0);
});
it("cancels a pending STATUS and releases the claimed interface", async () => {
  const device = new USBDevice(),
    usb = new USB(),
    abort = new AbortController();
  let started!: () => void;
  const statusStarted = new Promise<void>(resolve => {
    started = resolve;
  });
  device.beforeStatus = () => {
    started();
    return new Promise(() => {});
  };
  const opening = WebUSBTransport.open(device, { usb, signal: abort.signal });
  const result = expect(opening).rejects.toMatchObject({ name: "AbortError" });
  await statusStarted;
  abort.abort();
  await result;
  expect(device.control).toEqual([0x40, 0x41, 0x42]);
  expect(device.closes).toBe(1);
  expect(usb.listeners.size).toBe(0);
});
it("interrupts a pending read on disconnect and skips session controls in echo mode", async () => {
  const device = new USBDevice(new MockDevice("control")),
    usb = new USB();
  const transport = await WebUSBTransport.open(device, { usb, sessionControls: false });
  const read = transport.read();
  usb.disconnect(device);
  await expect(read).resolves.toBeNull();
  await transport.close();
  expect(device.control).toEqual([]);
  expect(usb.listeners.size).toBe(0);
  expect(device.closes).toBe(1);
});
it("uses a single data link for RPC and files, and sends keepalive PINGs", async () => {
  vi.useFakeTimers();
  const usb = new USB(),
    device = new USBDevice();
  usb.authorized = [device];
  const client = makeClient(usb);
  expect(client.transport).toBe("webusb");
  expect(await client.getDevices()).toEqual([device]);
  expect(await client.requestDevice()).toBe(device);
  expect(usb.requests).toEqual([[IRIS_USB_FILTER]]);
  const connected = await client.connectUSB(device);
  expect(connected.hasLink("control")).toBe(false);
  expect(connected.hasLink("data")).toBe(true);
  expect((await connected.control.status()).role).toBe("data");
  expect(await connected.control.rpc(1, 2, Uint8Array.of(3))).toEqual(Uint8Array.of(3));
  const data = Uint8Array.from([1, 2, 3, 4]);
  await connected.files.write("nand", "file.bin", data);
  expect(device.device.files.get("nand/file.bin")).toEqual(data);
  await vi.advanceTimersByTimeAsync(4100);
  const pings = () => device.device.frames.filter(f => f.channel === Channel.CONTROL && f.type === C.PING).length;
  expect(pings()).toBe(2);
  await client.close();
  await vi.advanceTimersByTimeAsync(4000);
  expect(pings()).toBe(2);
  expect(device.control.at(-1)).toBe(0x42);
  expect(usb.listeners.size).toBe(0);
});
it("reconnects data:false to the authorized same device after a reboot, checking HELLO before owner binding", async () => {
  const usb = new USB(),
    client = makeClient(usb),
    old = new USBDevice();
  usb.authorized = [old];
  await client.connectUSB(old);
  const boot = client.device.info!.bootId;
  usb.disconnect(old);
  await client.device.close();
  const unrelated = new USBDevice();
  unrelated.serialNumber = "other";
  const sameBoot = new USBDevice(),
    wrong = new USBDevice(),
    next = new USBDevice();
  wrong.device.deviceId[15] = 99;
  wrong.device.bootId++;
  next.device.bootId++;
  usb.authorized = [unrelated, sameBoot, wrong, next];
  await client.reconnect({ previousBootId: boot, data: false, timeoutMs: 1000 });
  expect(client.device.info!.bootId).toBe(boot + 1n);
  expect(client.device.hasLink("data")).toBe(true);
  expect(unrelated.opens).toBe(0);
  expect(sameBoot.device.owner).toBeUndefined();
  expect(wrong.device.owner).toBeUndefined();
  expect(next.device.owner).toBeDefined();
  expect(usb.requests).toHaveLength(0);
});
it("cancels a device selection and never opens its late result", async () => {
  const usb = new USB(),
    client = makeClient(usb),
    abort = new AbortController(),
    late = new USBDevice();
  let selected!: (device: USBDeviceLike) => void;
  const reconnect = client.reconnect({
    signal: abort.signal,
    timeoutMs: 1000,
    onDeviceSelection: request => {
      expect(request.role).toBe("data");
      return new Promise(resolve => {
        selected = resolve;
      });
    },
  });
  const result = expect(reconnect).rejects.toMatchObject({ name: "AbortError" });
  while (!selected) await new Promise(resolve => setTimeout(resolve, 0));
  abort.abort();
  await result;
  selected(late);
  await Promise.resolve();
  expect(late.opens).toBe(0);
});
it("ends opening USB devices when the client closes", async () => {
  const usb = new USB(),
    client = makeClient(usb),
    device = new USBDevice();
  let started!: () => void;
  const statusStarted = new Promise<void>(resolve => {
    started = resolve;
  });
  device.beforeStatus = () => {
    started();
    return new Promise(() => {});
  };
  const opening = client.connectUSB(device);
  const result = expect(opening).rejects.toMatchObject({ code: "DISCONNECTED" });
  await statusStarted;
  await client.close();
  await result;
  expect(device.closes).toBe(1);
  expect(usb.listeners.size).toBe(0);
});

it("uses the WebUSB selection callback after the remembered device is unavailable", async () => {
  const usb = new USB(),
    client = makeClient(usb),
    old = new USBDevice();
  usb.authorized = [old];
  await client.connectUSB(old);
  const boot = client.device.info!.bootId;
  usb.disconnect(old);
  await client.device.close();
  const wrong = new USBDevice(),
    next = new USBDevice();
  wrong.serialNumber = "other";
  wrong.device.deviceId[15] = 99;
  wrong.device.bootId++;
  next.device.bootId++;
  let selections = 0;
  await client.reconnect({
    previousBootId: boot,
    data: true,
    timeoutMs: 2000,
    selectionDelayMs: 0,
    onDeviceSelection: async request => {
      expect(request.role).toBe("data");
      expect(request.previousBootId).toBe(boot);
      expect(request.deviceId).toBe(client.device.info!.deviceId);
      return selections++ === 0 ? wrong : next;
    },
  });
  expect(selections).toBe(2);
  expect(wrong.device.owner).toBeUndefined();
  expect(next.device.owner).toBeDefined();
});
it("keeps WebUSB as the default when both providers are supplied", async () => {
  const usb = new USB(),
    getPorts = vi.fn(async () => []),
    serial = { getPorts, requestPort: vi.fn() };
  const client = new IrisClient({ usb, serial });
  clients.push(client);
  expect(client.transport).toBe("webusb");
  await expect(client.reconnect({ timeoutMs: 100 })).rejects.toMatchObject({ code: "SELECTION_REQUIRED" });
  expect(getPorts).not.toHaveBeenCalled();
});

it("times out a hung device.open() and closes the device if it resolves late", async () => {
  const device = new USBDevice();
  let finishOpen!: () => void;
  device.beforeOpen = () =>
    new Promise<void>(resolve => {
      finishOpen = resolve;
    });
  await expect(WebUSBTransport.open(device, { timeoutMs: 25 })).rejects.toMatchObject({ code: "TIMEOUT" });
  expect(device.closes).toBe(0);
  finishOpen();
  await vi.waitFor(() => expect(device.closes).toBe(1));
  expect(device.opened).toBe(false);
});

it("aborts hung setup steps on signal/disconnect and cleans up late claimInterface()", async () => {
  for (const step of ["beforeSelectConfiguration", "beforeSelectAlternate"] as const) {
    const device = new USBDevice(),
      usb = new USB(),
      abort = new AbortController();
    let started!: () => void;
    const waitStarted = new Promise<void>(resolve => {
      started = resolve;
    });
    device[step] = () => {
      started();
      return new Promise(() => {});
    };
    const opening = WebUSBTransport.open(device, { usb, signal: abort.signal });
    const rejected = expect(opening).rejects.toMatchObject({ name: "AbortError" });
    await waitStarted;
    abort.abort();
    await rejected;
    expect(device.closes).toBe(1);
    expect(usb.listeners.size).toBe(0);
  }

  const device = new USBDevice(),
    usb = new USB();
  let started!: () => void, finishClaim!: () => void;
  const claimStarted = new Promise<void>(resolve => {
    started = resolve;
  });
  device.beforeClaimInterface = () => {
    started();
    return new Promise<void>(resolve => {
      finishClaim = resolve;
    });
  };
  const opening = WebUSBTransport.open(device, { usb });
  const rejected = expect(opening).rejects.toMatchObject({ code: "DISCONNECTED" });
  await claimStarted;
  usb.disconnect(device);
  await rejected;
  finishClaim();
  await Promise.resolve();
  expect(device.releases).toEqual([]);

  const device2 = new USBDevice(),
    abort = new AbortController();
  let started2!: () => void, finishClaim2!: () => void;
  const claimStarted2 = new Promise<void>(resolve => {
    started2 = resolve;
  });
  device2.beforeClaimInterface = () => {
    started2();
    return new Promise<void>(resolve => {
      finishClaim2 = resolve;
    });
  };
  const opening2 = WebUSBTransport.open(device2, { signal: abort.signal });
  const rejected2 = expect(opening2).rejects.toMatchObject({ name: "AbortError" });
  await claimStarted2;
  abort.abort();
  await rejected2;
  expect(device2.closes).toBe(1);
  finishClaim2();
  await vi.waitFor(() => expect(device2.releases).toEqual([4]));
  expect(device2.closes).toBe(1);
  expect(device2.opened).toBe(false);
});

it("unblocks client.close() promptly when connectUSB() hangs in device.open()", async () => {
  const usb = new USB(),
    client = makeClient(usb),
    device = new USBDevice();
  let started!: () => void, finishOpen!: () => void;
  const openStarted = new Promise<void>(resolve => {
    started = resolve;
  });
  device.beforeOpen = () => {
    started();
    return new Promise<void>(resolve => {
      finishOpen = resolve;
    });
  };
  const connecting = client.connectUSB(device);
  const rejected = expect(connecting).rejects.toMatchObject({ code: "DISCONNECTED" });
  await openStarted;
  await client.close();
  await rejected;
  finishOpen();
  await vi.waitFor(() => expect(device.closes).toBe(1));
});
