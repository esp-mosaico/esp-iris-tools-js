import { afterEach, expect, it, vi } from "vitest";
import { IrisClient } from "../src/client";
import { Capability, Channel, ControlType as C, FileType as F, MediaType as M } from "../src/protocol/constants";
import { Reader, utf8, Writer } from "../src/protocol/bytes";
import { crc32 } from "../src/protocol/frame";
import { encodeRecord } from "../src/protocol/console";
import { MockDevice } from "./helpers/device";

const clients: IrisClient[] = [];
function client() {
  const c = new IrisClient({ handshakeTimeoutMs: 1000 });
  clients.push(c);
  return c;
}
function switchable() {
  const p = new MockDevice("control");
  p.caps |= Capability.CONSOLE_DATA_SWITCH;
  return p;
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close()));
  vi.useRealTimers();
});

it("automatically enters binary for file operations, preserves the control session, and exits manually", async () => {
  const c = client(),
    port = switchable(),
    modes: string[] = [],
    output: Uint8Array[] = [];
  c.device.on("wireModeChanged", mode => modes.push(mode));
  c.device.on("raw", value => output.push(value.bytes));
  await c.attachTransport(port, "control");
  const device = c.device,
    session = device.session("control"),
    info = session.info,
    owner = port.owner;
  expect(device.hasLink("data")).toBe(false);
  expect(device.canUseData(Capability.FILE)).toBe(true);
  expect(device.wireMode).toBe("console");
  expect((await device.files.volumes()).volumes[0]!.id).toBe("nand");
  expect(device.wireMode).toBe("binary");
  expect(device.session("data")).toBe(session);
  expect(session.role).toBe("control");
  expect(device.info).toBe(info);
  const consoleBytes = output.length;
  const content = Uint8Array.from({ length: 1500 }, (_, i) => i % 255);
  await device.files.write("nand", "sample", content);
  expect(new Uint8Array(await (await device.files.readBlob("nand", "sample")).arrayBuffer())).toEqual(content);
  expect(output).toHaveLength(consoleBytes);
  await expect(device.control.consoleWrite("help")).rejects.toMatchObject({ code: "BUSY" });
  await device.exitDataMode();
  expect(device.wireMode).toBe("console");
  expect(device.hasLink("data")).toBe(false);
  await device.control.consoleWrite("help");
  expect(await device.control.ping(utf8.encode("hello"))).toEqual(utf8.encode("hello"));
  expect(modes).toEqual(["entering-data", "binary", "exiting-data", "console"]);
  expect(port.owner).toEqual(owner);
  const controls = port.frames.filter(f => f.channel === Channel.CONTROL && f.type !== C.HELLO_ACK);
  expect(controls.map(f => f.sequence)).toEqual(controls.map((_, i) => i + controls[0]!.sequence));
  expect(controls.every(f => f.sessionId === info!.sessionId)).toBe(true);
  expect(controls.filter(f => f.type === C.SWITCH_DATA || f.type === C.SWITCH_CONSOLE)).toHaveLength(2);
  const enter = port.frames.findIndex(f => f.type === C.SWITCH_DATA);
  const exit = port.frames.findIndex(f => f.type === C.SWITCH_CONSOLE);
  expect(port.frames[enter + 1]!.type).toBe(C.PING);
  expect(port.frames[exit + 1]!.type).toBe(C.PING);
  expect(port.writes).toContainEqual(encodeRecord(port.frames[enter]!));
  expect(port.frames.filter(f => f.type === C.HELLO_ACK)).toHaveLength(2);
});

it("prefers a dedicated data link and checks capabilities before switching", async () => {
  const c = client(),
    port = switchable(),
    data = new MockDevice("data");
  port.caps &= ~Capability.FILE;
  await c.attachTransport(port, "control");
  expect(c.device.canUseData(Capability.FILE)).toBe(false);
  await expect(c.device.files.volumes()).rejects.toMatchObject({ code: "DATA_UNAVAILABLE" });
  expect(port.frames.some(f => f.type === C.SWITCH_DATA)).toBe(false);
  await c.attachTransport(data, "data");
  expect((await c.device.files.volumes()).volumes[0]!.id).toBe("nand");
  expect(c.device.wireMode).toBe("console");
  expect(data.frames.some(f => f.channel === Channel.FILE && f.type === F.VOLUMES_REQUEST)).toBe(true);
});

it("coalesces concurrent entry and pauses output through acknowledgement and confirmation", async () => {
  const c = client(),
    port = switchable();
  await c.attachTransport(port, "control");
  let ack!: () => void, pong!: () => void;
  port.onRequest = async f => {
    if (f.channel === Channel.CONTROL && f.type === C.SWITCH_DATA)
      await new Promise<void>(r => {
        ack = r;
      });
    if (f.channel === Channel.CONTROL && f.type === C.PING)
      await new Promise<void>(r => {
        pong = r;
      });
    return false;
  };
  const a = c.device.files.volumes();
  const b = c.device.files.volumes();
  await vi.waitFor(() => expect(ack).toBeTypeOf("function"));
  const status = c.device.control.status();
  const credit = c.device.session("control").credit(Channel.SCREEN, 1);
  expect(port.frames.at(-1)?.type).toBe(C.SWITCH_DATA);
  await expect(c.device.exitDataMode()).rejects.toMatchObject({ code: "BUSY" });
  ack();
  await vi.waitFor(() => expect(pong).toBeTypeOf("function"));
  expect(port.frames.at(-1)?.type).toBe(C.PING);
  expect(port.frames.filter(f => f.type === C.SWITCH_DATA)).toHaveLength(1);
  pong();
  await Promise.all([a, b, status, credit]);
  expect(port.frames.filter(f => f.channel === Channel.FILE && f.type === F.VOLUMES_REQUEST)).toHaveLength(2);
  expect(c.device.wireMode).toBe("binary");
});

it("keeps the encoding reserved throughout a yielded iterator and during cleanup", async () => {
  const c = client(),
    port = switchable();
  port.files.set("nand/sample", new Uint8Array(2000).fill(1));
  await c.attachTransport(port, "control");
  const parts = c.device.files.read("nand", "sample");
  expect((await parts.next()).value).toHaveLength(1000);
  await expect(c.device.exitDataMode()).rejects.toMatchObject({ code: "BUSY" });
  await parts.return(undefined);
  expect(port.frames.at(-1)?.type).toBe(F.CLOSE);
  await c.device.exitDataMode();
  expect(c.device.wireMode).toBe("console");
});

it("retains the console screenshot path until data is explicitly required", async () => {
  const c = client(),
    port = switchable(),
    picture = new Uint8Array(1200).fill(9);
  const desc = new Writer().u16(0).u16(0).u16(20).u16(30).u32(40).u16(1).u16(0).finish();
  const chunkSizes: number[] = [];
  port.onRequest = (f, d) => {
    if (f.channel !== Channel.SCREEN) return false;
    if (f.type === M.OPEN) d.reply(f, M.OPENED, new Writer().bytes(desc).u32(picture.length).finish(), 3);
    if (f.type === M.READ) {
      const r = new Reader(f.payload),
        offset = r.u32(),
        max = r.u16(),
        chunk = picture.subarray(offset, offset + max);
      chunkSizes.push(max);
      const final = offset + chunk.length === picture.length;
      d.emit({
        channel: Channel.SCREEN,
        type: M.DATA,
        streamId: 3,
        requestId: f.requestId,
        flags: final ? 16 : 0,
        payload: new Writer()
          .u32(offset)
          .u32(picture.length)
          .bytes(chunk)
          .bytes(final ? new Writer().u32(crc32(picture)).finish() : new Uint8Array())
          .finish(),
      });
    }
    if (f.type === M.CLOSE) d.reply(f, M.CLOSE);
    return true;
  };
  await c.attachTransport(port, "control");
  expect((await c.device.media.screenshot()).bytes).toEqual(picture);
  expect(chunkSizes).toEqual([768, 432]);
  expect(c.device.wireMode).toBe("console");
  chunkSizes.length = 0;
  expect((await c.device.media.screenshot({}, { path: "data" })).bytes).toEqual(picture);
  expect(chunkSizes).toEqual([1200]);
  expect(c.device.wireMode).toBe("binary");
});

for (const failure of ["ack", "pong"] as const)
  it(`closes rather than replaying when the switch ${failure} is lost`, async () => {
    const c = client(),
      port = switchable();
    await c.attachTransport(port, "control");
    port.drop = f => f.type === (failure === "ack" ? C.SWITCH_DATA_ACK : C.PONG);
    await expect(c.device.files.volumes({ timeoutMs: 50 })).rejects.toThrow();
    expect(port.closed).toBe(true);
    expect(c.device.connected).toBe(false);
    expect(port.frames.filter(f => f.type === C.SWITCH_DATA)).toHaveLength(1);
    expect(port.frames.some(f => f.channel === Channel.FILE)).toBe(false);
  });

it("retains the old encoding on an explicit switch refusal", async () => {
  const c = client(),
    port = switchable();
  await c.attachTransport(port, "control");
  port.onRequest = (f, d) => {
    if (f.channel !== Channel.CONTROL || f.type !== C.SWITCH_DATA) return false;
    d.reply(f, C.ERROR, new Writer().u32(0x103).u8(Channel.CONTROL).u8(C.SWITCH_DATA).u16(0).finish());
    return true;
  };
  await expect(c.device.files.volumes()).rejects.toMatchObject({ code: "DEVICE" });
  expect(c.device.wireMode).toBe("console");
  expect(await c.device.control.ping()).toEqual(new Uint8Array());
  expect(port.closed).toBe(false);
});

it("sends periodic binary keepalives on CDC0 and stops them on exit", async () => {
  const c = client(),
    port = switchable();
  await c.attachTransport(port, "control");
  vi.useFakeTimers();
  await c.device.enterDataMode();
  const countPings = () => port.frames.filter(f => f.channel === Channel.CONTROL && f.type === C.PING).length;
  expect(countPings()).toBe(1);
  await vi.advanceTimersByTimeAsync(4100);
  expect(countPings()).toBe(3);
  await c.device.exitDataMode();
  const after = countPings();
  await vi.advanceTimersByTimeAsync(4100);
  expect(countPings()).toBe(after);
});
