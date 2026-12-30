import { afterEach, expect, it } from "vitest";
import { IrisClient } from "../src/client";
import { Capability, Channel, ControlType as C, OtaType as O, SystemUpdateType as U } from "../src/protocol/constants";
import { utf8, Writer, unhex } from "../src/protocol/bytes";
import { inspectIrisFw } from "../src/bundle";
import { MosaicoClient } from "../src/extensions/mosaico";
import { MockDevice } from "./helpers/device";
import { bundleFixture } from "./helpers/bundle";

const clients: IrisClient[] = [];
function client(timeout = 1000) {
  const c = new IrisClient({ handshakeTimeoutMs: timeout });
  clients.push(c);
  return c;
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close()));
});

for (const first of ["data", "control"] as const)
  it(`identifies ${first} first and enables each link's functions independently`, async () => {
    const c = client(),
      ports = { control: new MockDevice("control"), data: new MockDevice("data") };
    const console: Uint8Array[] = [];
    c.device.on("console", bytes => console.push(bytes));
    if (first === "control") ports.control.push(utf8.encode("early log\n"));
    await c.attachTransport(ports[first]);
    expect(c.device.connected).toBe(true);
    expect(c.device.hasLink(first)).toBe(true);
    expect((await c.device.control.status()).role).toBe(first);
    expect(await c.device.control.rpc(1, 1, utf8.encode("hello"))).toEqual(utf8.encode("hello"));
    if (first === "data") {
      expect(() => c.device.control.consoleWrite("help")).toThrow("control link unavailable");
      expect((await c.device.files.volumes()).volumes[0]!.id).toBe("nand");
    } else {
      expect(console[0]).toEqual(utf8.encode("early log\n"));
      await c.device.control.consoleWrite("help");
      await expect(c.device.files.volumes()).rejects.toMatchObject({ code: "DATA_UNAVAILABLE" });
    }
    const second = first === "data" ? "control" : "data";
    await c.attachTransport(ports[second]);
    expect(ports.control.owner).toEqual(ports.data.owner);
    expect((await c.device.control.status()).role).toBe("control");
    expect(c.device.session("data").role).toBe("data");
    await c.device.detach("control");
    expect(c.device.connected).toBe(true);
    expect((await c.device.control.status()).role).toBe("data");
    await c.device.detach("data");
    expect(c.device.connected).toBe(false);
    expect(c.device.supports(Capability.STATUS)).toBe(false);
    await expect(c.device.control.status()).rejects.toMatchObject({ code: "DISCONNECTED" });
  });

it("routes by the capabilities of each live link and does not replay failed RPCs", async () => {
  const c = client(),
    control = new MockDevice("control"),
    data = new MockDevice("data");
  control.caps &= ~Capability.RPC;
  await c.attachTransport(control, "control");
  await c.attachTransport(data, "data");
  expect(c.device.supports(Capability.RPC, "control")).toBe(false);
  expect(c.device.supports(Capability.RPC)).toBe(true);
  await c.device.control.rpc(1, 1);
  expect(control.frames.some(f => f.type === C.REQUEST)).toBe(false);
  expect(data.frames.filter(f => f.type === C.REQUEST)).toHaveLength(1);
  data.drop = f => f.channel === 0 && f.type === C.RESPONSE;
  await expect(c.device.control.rpc(1, 2, undefined, { timeoutMs: 10 })).rejects.toMatchObject({
    code: "OUTCOME_UNKNOWN",
  });
  expect(data.frames.filter(f => f.type === C.REQUEST)).toHaveLength(2);
  expect(control.frames.some(f => f.type === C.REQUEST)).toBe(false);
  await c.device.detach("data");
  expect(c.device.supports(Capability.RPC)).toBe(false);
  await expect(c.device.control.rpc(1, 3)).rejects.toMatchObject({ code: "NOT_SUPPORTED" });
});

it("can inspect update status through control without a data link", async () => {
  const c = client(),
    control = new MockDevice("control");
  control.onRequest = (f, d) => {
    if (f.channel === Channel.OTA && f.type === O.STATUS) {
      d.reply(f, O.STATUS, new Writer().u32(1).u32(100).u32(50).u16(500).u8(1).u8(0).u32(0).finish());
      return true;
    }
    return false;
  };
  await c.attachTransport(control, "control");
  expect((await c.device.ota.status()).received).toBe(50);
  expect((await c.device.systemUpdate.status()).phase).toBe(0);
});

for (const mismatch of ["boot", "device", "session"] as const)
  it(`rejects a mismatched ${mismatch} before binding a control link after data`, async () => {
    const c = client(),
      data = new MockDevice("data"),
      control = new MockDevice("control");
    await c.attachTransport(data, "data");
    if (mismatch === "boot") control.bootId++;
    if (mismatch === "device") control.deviceId[15] = 99;
    if (mismatch === "session") control.sessionId = data.sessionId;
    await expect(c.attachTransport(control)).rejects.toThrow();
    expect(control.owner).toBeUndefined();
    expect(control.closed).toBe(true);
    expect(c.device.hasLink("data")).toBe(true);
  });

it("identifies a late data HELLO even after sending a console discovery probe", async () => {
  const c = client(),
    data = new MockDevice("data"),
    read = data.read.bind(data);
  let first = true;
  data.read = async () => {
    if (first) {
      first = false;
      await new Promise(r => setTimeout(r, 350));
    }
    return read();
  };
  await c.attachTransport(data);
  expect(c.device.hasLink("data")).toBe(true);
  expect(data.writes.some(bytes => bytes.length === 1 && bytes[0] === 0)).toBe(true);
  expect(await c.device.control.ping(utf8.encode("ok"))).toEqual(utf8.encode("ok"));
});

it("closes unidentified ports on timeout or cancellation", async () => {
  for (const cancel of [false, true]) {
    const c = client(20),
      data = new MockDevice("data"),
      abort = new AbortController();
    data.drop = f => f.type === C.HELLO;
    const pending = c.attachTransport(data, "auto", abort.signal);
    const result = expect(pending).rejects.toMatchObject(cancel ? { name: "AbortError" } : { code: "TIMEOUT" });
    if (cancel) abort.abort();
    await result;
    expect(data.closed).toBe(true);
    expect(data.owner).toBeUndefined();
  }
});

for (const failure of [undefined, "wrong-version", "no-health", "wrong-operation"] as const)
  it(`installs irisfw using only data and checks post-boot evidence: ${failure ?? "success"}`, async () => {
    const c = client(),
      data = new MockDevice("data"),
      bundle = await inspectIrisFw(bundleFixture().archive);
    const inventory = (id: Uint8Array) =>
      new Writer()
        .u32(7)
        .u32(5)
        .bytes(new Uint8Array(32))
        .bytes(unhex(bundle.targetLayoutSha256))
        .bytes(id)
        .u32(0)
        .finish();
    data.onRequest = (f, d) => {
      if (f.channel === Channel.SYSTEM_UPDATE && f.type === U.INVENTORY) {
        d.reply(f, U.INVENTORY_RESPONSE, inventory(new Uint8Array(16)));
        return true;
      }
      if (f.channel === 0 && f.type === C.RESTART) {
        d.reply(f, C.RESTART, new Writer().u32(250).finish());
        return true;
      }
      return false;
    };
    await c.attachTransport(data);
    const progress: number[] = [];
    const install = new MosaicoClient(c).install(bundle, {
      healthTimeoutMs: 100,
      onProgress: p => {
        if (p.stage === "transferring") progress.push(p.bytes);
      },
      reconnect: async ({ previousBootId }) => {
        await c.device.close();
        const next = new MockDevice("data");
        next.bootId = previousBootId + 1n;
        next.firmwareRole = 1;
        next.appVersion = failure === "wrong-version" ? "bad" : "1.2.3";
        if (failure === "no-health") next.drop = f => f.channel === 2 && f.type === 3;
        next.onRequest = (f, d) => {
          if (f.channel === Channel.SYSTEM_UPDATE && f.type === U.INVENTORY) {
            d.reply(
              f,
              U.INVENTORY_RESPONSE,
              inventory(failure === "wrong-operation" ? new Uint8Array(16).fill(0xff) : data.operationId),
            );
            return true;
          }
          return false;
        };
        await c.attachTransport(next);
        return c.device;
      },
    });
    if (failure) await expect(install).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
    else expect((await install).verified).toBe(true);
    expect(progress.at(-1)).toBe(256);
    expect(data.frames.filter(f => f.channel === 9 && f.type === U.COMMIT)).toHaveLength(1);
    expect(c.device.hasLink("control")).toBe(false);
  });

it("enters Recovery from a data-only application and verifies the subsequent installation", async () => {
  const c = client(),
    application = new MockDevice("data"),
    bundle = await inspectIrisFw(bundleFixture().archive);
  application.firmwareRole = 1;
  await c.attachTransport(application);
  let writer: MockDevice | undefined,
    boots = 0;
  const stages: string[] = [];
  const result = await new MosaicoClient(c).install(bundle, {
    onStage: stage => stages.push(stage),
    reconnect: async ({ previousBootId, data }) => {
      await c.device.close();
      const next = new MockDevice("data");
      next.bootId = previousBootId + 1n;
      next.firmwareRole = ++boots === 1 ? 2 : 1;
      expect(data).toBe(boots === 1);
      if (boots === 1) writer = next;
      else next.appVersion = "1.2.3";
      next.onRequest = (f, d) => {
        if (f.channel === 9 && f.type === U.INVENTORY) {
          d.reply(
            f,
            U.INVENTORY_RESPONSE,
            new Writer()
              .u32(7)
              .u32(5)
              .bytes(new Uint8Array(32))
              .bytes(unhex(bundle.targetLayoutSha256))
              .bytes(writer!.operationId)
              .u32(0)
              .finish(),
          );
          return true;
        }
        if (f.channel === 0 && f.type === C.RESTART) {
          d.reply(f, C.RESTART, new Writer().u32(250).finish());
          return true;
        }
        return false;
      };
      await c.attachTransport(next);
      return c.device;
    },
  });
  expect(result.verified).toBe(true);
  expect(boots).toBe(2);
  expect(stages).toContain("entering-recovery");
  expect(stages.at(-1)).toBe("verified");
  expect(application.frames.filter(f => f.channel === 0 && f.type === C.REQUEST)).toHaveLength(1);
  expect(c.device.hasLink("control")).toBe(false);
});
