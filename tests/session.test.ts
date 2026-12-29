import { afterEach, describe, expect, it } from "vitest";
import { IrisClient } from "../src/client";
import { ControlType as C } from "../src/protocol/constants";
import { utf8 } from "../src/protocol/bytes";
import { BOOT_ID, MockDevice } from "./helpers/device";
const clients: IrisClient[] = [];
function client() {
  const c = new IrisClient({ handshakeTimeoutMs: 100 });
  clients.push(c);
  return c;
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close()));
});
describe("session ownership and lifecycle", () => {
  it("negotiates a fresh session and retains uint64 identity", async () => {
    const c = client(),
      port = new MockDevice("control");
    await c.attachTransport(port, "control");
    expect(c.device.info!.bootId).toBe(BOOT_ID);
    expect(c.device.info!.sessionId).toBe(110);
    expect(port.frames.filter(f => f.type === C.HELLO_ACK).map(f => f.flags)).toEqual([32, 0]);
    expect(await c.device.control.ping(utf8.encode("hi"))).toEqual(utf8.encode("hi"));
  });
  it("pairs only same device/boot with a shared owner", async () => {
    const c = client(),
      ctrl = new MockDevice("control"),
      data = new MockDevice("data");
    await c.attachTransport(ctrl, "control");
    await c.attachTransport(data, "data");
    expect(ctrl.owner).toEqual(data.owner);
    await c.device.detach("data");
    expect(c.device.connected).toBe(true);
    const wrong = new MockDevice("data");
    wrong.bootId++;
    await expect(c.attachTransport(wrong, "data")).rejects.toThrow("boot mismatch");
    expect(wrong.closed).toBe(true);
  });
  it("rejects wrong roles and devices before claiming them", async () => {
    const c = client(),
      wrong = new MockDevice("data");
    await expect(c.attachTransport(wrong, "control")).rejects.toThrow();
    expect(wrong.frames.filter(f => f.type === C.HELLO_ACK)).toHaveLength(0);
    await c.attachTransport(new MockDevice("control"), "control");
    const other = new MockDevice("data");
    other.deviceId[15] = 99;
    await expect(c.attachTransport(other, "data")).rejects.toThrow("identity mismatch");
  });
  it("allows status while RPC runs and does not replay timed out mutations", async () => {
    const c = client(),
      port = new MockDevice("control");
    port.rpcDelay = 80;
    await c.attachTransport(port, "control");
    const rpc = c.device.control.rpc(1, 1, utf8.encode("rpc"));
    const status = await c.device.control.status();
    expect(status.uptimeUs).toBe(100000n);
    expect(await rpc).toEqual(utf8.encode("rpc"));
    port.drop = f => f.channel === 0 && f.type === C.RESPONSE;
    await expect(c.device.control.rpc(1, 2, undefined, { timeoutMs: 10 })).rejects.toMatchObject({
      code: "OUTCOME_UNKNOWN",
    });
    expect(port.frames.filter(f => f.type === C.REQUEST)).toHaveLength(2);
  });
  it("closing rejects pending and queued requests", async () => {
    const c = client(),
      port = new MockDevice("control");
    await c.attachTransport(port, "control");
    port.drop = f => f.type === C.RESPONSE;
    const a = c.device.control.rpc(1, 1),
      b = c.device.control.rpc(1, 2);
    const results = Promise.allSettled([a, b]);
    await new Promise(r => setTimeout(r, 5));
    await c.close();
    expect((await results).every(r => r.status === "rejected")).toBe(true);
    expect(port.frames.filter(f => f.type === C.REQUEST)).toHaveLength(1);
  });
  it("ignores stale-session and duplicate frames", async () => {
    const c = client(),
      port = new MockDevice("control");
    await c.attachTransport(port, "control");
    port.onRequest = f => {
      if (f.type !== C.PING) return false;
      port.emit({ ...f, type: C.PONG, sessionId: 10 });
      setTimeout(() => port.reply(f, C.PONG, f.payload), 10);
      return true;
    };
    expect(await c.device.control.ping(utf8.encode("fresh"))).toEqual(utf8.encode("fresh"));
  });
  it("keeps raw bytes available before handshake", async () => {
    const c = client(),
      port = new MockDevice("control"),
      chunks: Uint8Array[] = [];
    port.push(utf8.encode("boot log\n"));
    c.device.on("console", b => chunks.push(b));
    await c.attachTransport(port, "control");
    expect(chunks[0]).toEqual(utf8.encode("boot log\n"));
    await expect(c.device.control.consoleWrite("iris @abcd")).rejects.toThrow();
  });
});
it("cancels queued RPC immediately without allowing the next RPC to overtake", async () => {
  const c = client(),
    port = new MockDevice("control");
  port.rpcDelay = 100;
  await c.attachTransport(port, "control");
  const first = c.device.control.rpc(1, 1),
    abort = new AbortController(),
    second = c.device.control.rpc(1, 2, undefined, { signal: abort.signal });
  const cancelled = expect(second).rejects.toMatchObject({ name: "AbortError" });
  abort.abort();
  await cancelled;
  const third = c.device.control.rpc(1, 3);
  await new Promise(r => setTimeout(r, 5));
  expect(port.frames.filter(f => f.type === C.REQUEST)).toHaveLength(1);
  await first;
  await third;
  expect(port.frames.filter(f => f.type === C.REQUEST)).toHaveLength(2);
});
it("does not send requests with invalid deadlines and replays initial lifecycle events", async () => {
  const c = client(),
    port = new MockDevice("control"),
    events: number[] = [];
  c.device.on("event", event => events.push(event.frame.type));
  await c.attachTransport(port, "control");
  await new Promise(r => setTimeout(r, 0));
  expect(events).toContain(3);
  const before = port.frames.length;
  await expect(c.device.control.rpc(1, 1, undefined, { timeoutMs: -1 })).rejects.toThrow("timeout");
  expect(port.frames).toHaveLength(before);
});
