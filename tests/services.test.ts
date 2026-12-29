import { afterEach, expect, it } from "vitest";
import { IrisClient } from "../src/client";
import {
  Channel,
  ControlType as C,
  MediaType as M,
  OtaType as O,
  CrashType as D,
  TlvTag as T,
} from "../src/protocol/constants";
import { Reader, Writer, utf8 } from "../src/protocol/bytes";
import { crc32 } from "../src/protocol/frame";
import { encodeTlv } from "../src/protocol/tlv";
import { MosaicoClient } from "../src/extensions/mosaico";
import { inspectIrisFw } from "../src/bundle";
import { MockDevice } from "./helpers/device";
import { bundleFixture } from "./helpers/bundle";
const clients: IrisClient[] = [];
async function setup() {
  const c = new IrisClient();
  clients.push(c);
  const control = new MockDevice("control"),
    data = new MockDevice("data");
  await c.attachTransport(control, "control");
  await c.attachTransport(data, "data");
  return { c, control, data };
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close()));
});
const description = () => new Writer().u16(0).u16(0).u16(2).u16(1).u32(4).u16(1).u16(0).finish();
it("assembles screenshots with final CRC and releases the remote object", async () => {
  const { c, control } = await setup(),
    bytes = Uint8Array.of(1, 2, 3, 4);
  control.onRequest = (f, d) => {
    if (f.channel !== Channel.SCREEN) return false;
    if (f.type === M.OPEN) d.reply(f, M.OPENED, new Writer().bytes(description()).u32(bytes.length).finish(), 99);
    if (f.type === M.READ)
      d.emit({
        channel: f.channel,
        type: M.DATA,
        requestId: f.requestId,
        streamId: 99,
        flags: 16,
        payload: new Writer().u32(0).u32(bytes.length).bytes(bytes).u32(crc32(bytes)).finish(),
      });
    if (f.type === M.CLOSE) d.reply(f, M.CLOSE);
    return true;
  };
  expect((await c.device.media.screenshot({}, { path: "control" })).bytes).toEqual(bytes);
  expect(control.frames.some(f => f.channel === 3 && f.type === M.CLOSE)).toBe(true);
});
it("streams media within a credit budget and stops on consumer return", async () => {
  const { c, data } = await setup();
  data.onRequest = (f, d) => {
    if (f.channel === 3 && f.type === M.MIRROR_START) {
      d.reply(f, M.MIRROR_STATE, description(), 99);
      return true;
    }
    if (f.channel === 0 && f.type === C.CREDIT && f.payload[0] === 3) {
      d.emit({
        channel: 3,
        type: M.DATA,
        streamId: 99,
        payload: new Writer()
          .u64(1n)
          .u32(1)
          .u32(0)
          .u16(3)
          .u16(4)
          .bytes(description())
          .bytes(Uint8Array.of(1, 2, 3, 4))
          .finish(),
      });
      return true;
    }
    if (f.channel === 3 && f.type === M.MIRROR_STOP) {
      d.reply(f, M.MIRROR_STATE, description());
      return true;
    }
    return false;
  };
  for await (const chunk of c.device.media.mirror()) {
    expect(chunk.frameId).toBe(1);
    expect(chunk.bytes).toEqual(Uint8Array.of(1, 2, 3, 4));
    break;
  }
  expect(data.frames.some(f => f.type === M.MIRROR_STOP && f.channel === 3)).toBe(true);
});
it("performs sequential OTA and distinguishes transfer receipt from boot verification", async () => {
  const { c, data } = await setup();
  const { image } = bundleFixture();
  let offset = 0;
  data.onRequest = (f, d) => {
    if (f.channel !== Channel.OTA) return false;
    if (f.type === O.BEGIN)
      d.reply(
        f,
        O.BEGIN_RESPONSE,
        new Writer().u32(1).u32(image.length).u16(64).u8(5).bytes(utf8.encode("ota_0")).finish(),
      );
    if (f.type === O.DATA) {
      const r = new Reader(f.payload);
      expect(r.u32()).toBe(offset);
      offset += f.payload.length - 4;
      d.reply(f, O.DATA_RESPONSE, new Writer().u32(offset).u16(500).u16(0).finish());
    }
    if (f.type === O.END) d.reply(f, O.END_RESPONSE, new Writer().u32(1).u32(0).finish());
    return true;
  };
  const result = await c.device.ota.transfer(image);
  expect(result.completion).toBe("end-response");
  expect(offset).toBe(image.length);
  expect(result).not.toHaveProperty("verified");
});
it("reads bounded coredump ranges and retains diagnostics metadata", async () => {
  const { c, control } = await setup();
  const content = utf8.encode("core dump");
  control.onRequest = (f, d) => {
    if (f.channel !== Channel.CRASH) return false;
    if (f.type === D.METADATA_REQUEST)
      d.reply(
        f,
        D.METADATA_RESPONSE,
        encodeTlv([
          [T.CORE_DUMP_PRESENT, Uint8Array.of(1)],
          [T.CORE_DUMP_VALID, Uint8Array.of(1)],
          [T.CORE_DUMP_SIZE, new Writer().u32(content.length).finish()],
          [T.CORE_DUMP_CHUNK_MAX, new Writer().u32(4).finish()],
        ]),
      );
    if (f.type === D.READ_REQUEST) {
      const r = new Reader(f.payload),
        offset = r.u32(),
        n = r.u16();
      d.reply(
        f,
        D.READ_RESPONSE,
        new Writer()
          .u32(offset)
          .u32(content.length)
          .bytes(content.subarray(offset, offset + n))
          .finish(),
      );
    }
    return true;
  };
  const bytes: number[] = [];
  for await (const part of c.device.crash.read()) bytes.push(...part);
  expect(Uint8Array.from(bytes)).toEqual(content);
});
it("stages a NAND bundle with manifest last and keeps start acceptance separate", async () => {
  const { c, control, data } = await setup(),
    mosaico = new MosaicoClient(c),
    bundle = await inspectIrisFw(bundleFixture().archive);
  const staged = await mosaico.stageBundle(bundle);
  const names = [...data.files.keys()];
  expect(names.at(-1)).toBe(`nand/system-update/${bundle.manifestSha256}/manifest.json`);
  expect(names.some(n => n.endsWith("/app.bin"))).toBe(true);
  control.onRequest = (f, d) => {
    if (f.channel !== 0 || f.type !== C.REQUEST) return false;
    const r = new Reader(f.payload);
    expect(r.u16()).toBe(0x1201);
    expect(r.u16()).toBe(2);
    d.reply(f, C.RESPONSE, new Writer().u16(0x1201).u16(2).u32(0).u16(0).u16(0).finish());
    return true;
  };
  expect(await mosaico.installFromNand(staged.manifestPath)).toEqual({
    accepted: true,
    manifestPath: staged.manifestPath,
  });
});
it("reads IDEA diagnostics and opens the download page through local RPC", async () => {
  const { c, control } = await setup(),
    mosaico = new MosaicoClient(c);
  const status = {
    revision: 2,
    busy: true,
    terminal: false,
    failed: false,
    cancelled: false,
    command: 1,
    terminal_command: 0,
    error: 0,
    error_name: "ESP_OK",
    phase: 2,
    received: 100,
    total: 200,
    files_verified: 1,
    file_count: 2,
    preview_ready: true,
    preview_id: 3,
    preview_state: 1,
    preview_code: "123456",
  };
  let response = utf8.encode(JSON.stringify(status));
  const methods: number[] = [];
  control.onRequest = (f, d) => {
    if (f.channel !== 0 || f.type !== C.REQUEST) return false;
    const r = new Reader(f.payload);
    expect(r.u16()).toBe(0x1202);
    const method = r.u16();
    methods.push(method);
    r.u32();
    expect(r.u16()).toBe(0);
    r.u16();
    r.end();
    const body = method === 9 ? response : new Uint8Array();
    d.reply(f, C.RESPONSE, new Writer().u16(0x1202).u16(method).u32(0).u16(body.length).u16(0).bytes(body).finish());
    return true;
  };
  expect(await mosaico.ideaStatus()).toEqual(status);
  await mosaico.openIdeaDownload();
  expect(methods).toEqual([9, 10]);
  response = utf8.encode(JSON.stringify({ ...status, total: Number.MAX_SAFE_INTEGER + 1 }));
  await expect(mosaico.ideaStatus()).rejects.toMatchObject({ code: "PROTOCOL" });
  response = utf8.encode("not json");
  await expect(mosaico.ideaStatus()).rejects.toMatchObject({ code: "PROTOCOL" });
});
it("surfaces older firmware's IDEA RPC rejection", async () => {
  const { c, control } = await setup(),
    mosaico = new MosaicoClient(c);
  control.onRequest = (f, d) => {
    if (f.channel !== 0 || f.type !== C.REQUEST) return false;
    const r = new Reader(f.payload),
      service = r.u16(),
      method = r.u16();
    d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0x106).u16(0).u16(0).finish());
    return true;
  };
  await expect(mosaico.ideaStatus()).rejects.toMatchObject({ code: "DEVICE", deviceCode: 0x106 });
  await expect(mosaico.openIdeaDownload()).rejects.toMatchObject({ code: "DEVICE", deviceCode: 0x106 });
});
