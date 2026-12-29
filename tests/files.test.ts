import { afterEach, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { IrisClient } from "../src/client";
import { FileServiceError } from "../src/services/files";
import { Channel, FileStatus, FileType as F } from "../src/protocol/constants";
import { hex, utf8, view, Writer } from "../src/protocol/bytes";
import { MockDevice } from "./helpers/device";
const clients: IrisClient[] = [];
async function setup() {
  const c = new IrisClient();
  clients.push(c);
  const data = new MockDevice("data");
  await c.attachTransport(new MockDevice("control"), "control");
  await c.attachTransport(data, "data");
  return { c, data, files: c.device.files };
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close()));
});
it("writes bounded chunks and commits the whole-file SHA, then downloads a range", async () => {
  const { files, data } = await setup();
  const bytes = Uint8Array.from({ length: 3251 }, (_, n) => n % 256),
    progress: bigint[] = [];
  expect((await files.volumes()).volumes[0]!.id).toBe("nand");
  const result = await files.write("nand", "ideas/a.bin", new Blob([bytes]), {
    onProgress: p => progress.push(p.bytes),
  });
  expect(result.sha256).toBe(hex(sha256(bytes)));
  expect(data.committedHash).toEqual(sha256(bytes));
  expect(data.files.get("nand/ideas/a.bin")).toEqual(bytes);
  expect(progress).toEqual([1000n, 2000n, 3000n, 3251n]);
  const parts: number[] = [];
  for await (const chunk of files.read("nand", "ideas/a.bin", { offset: 999n, length: 1500n })) parts.push(...chunk);
  expect(Uint8Array.from(parts)).toEqual(bytes.subarray(999, 2499));
  expect(data.frames.filter(f => f.type === F.CLOSE && f.channel === Channel.FILE)).toHaveLength(1);
});
it("recovers a lost write receipt by status without sending duplicate bytes", async () => {
  const { files, data } = await setup();
  let dropped = false;
  data.drop = f => {
    if (f.channel === Channel.FILE && f.type === F.WRITE_ACK && !dropped) {
      dropped = true;
      return true;
    }
    return false;
  };
  await files.write("nand", "a", utf8.encode("data"), { timeoutMs: 5 });
  expect(data.frames.filter(f => f.type === F.WRITE)).toHaveLength(1);
  expect(data.frames.some(f => f.type === F.WRITE_STATUS)).toBe(true);
});
it("recovers a committed write without replaying COMMIT", async () => {
  const { files, data } = await setup();
  data.drop = f => f.channel === Channel.FILE && f.type === F.COMMIT_RESPONSE;
  const result = await files.write("nand", "a", utf8.encode("done"), { timeoutMs: 5 });
  expect(result.size).toBe(4n);
  expect(data.frames.filter(f => f.type === F.COMMIT)).toHaveLength(1);
});
it("aborts failed uploads and refuses path traversal before any request", async () => {
  const { files, data } = await setup();
  await expect(files.write("nand", "../bad", utf8.encode("x"))).rejects.toThrow("path");
  expect(data.frames.some(f => f.type === F.WRITE_OPEN && f.channel === Channel.FILE)).toBe(false);
  async function* short() {
    yield Uint8Array.of(1);
  }
  await expect(files.write("nand", "a", short(), { totalSize: 2n })).rejects.toThrow("shorter");
  expect(data.frames.some(f => f.type === F.ABORT)).toBe(true);
});
it("closes a read stream when the consumer stops early", async () => {
  const { files, data } = await setup();
  data.files.set("nand/a", new Uint8Array(5000));
  for await (const _ of files.read("nand", "a")) break;
  expect(data.frames.some(f => f.type === F.CLOSE)).toBe(true);
});
it("rejects a mismatched file offset instead of returning corrupted data", async () => {
  const { files, data } = await setup();
  data.files.set("nand/a", Uint8Array.of(42));
  data.corrupt = f => {
    if (f.channel === Channel.FILE && f.type === F.DATA) {
      const p = f.payload.slice();
      view(p).setBigUint64(4, 1n, true);
      return { ...f, payload: p };
    }
    return f;
  };
  await expect(files.readBlob("nand", "a")).rejects.toThrow("offset");
});

it("retries transient FileStatus.BUSY on pre-open and read-only operations", async () => {
  const { files, data } = await setup();
  const responseTypes = new Map<number, number>([
    [F.VOLUMES_REQUEST, F.VOLUMES_RESPONSE],
    [F.MKDIR, F.MKDIR_RESPONSE],
    [F.WRITE_OPEN, F.WRITE_OPENED],
    [F.STAT_REQUEST, F.STAT_RESPONSE],
    [F.LIST_OPEN, F.LIST_OPENED],
    [F.READ_OPEN, F.READ_OPENED],
  ]);
  const busyCounts = new Map<number, number>();
  data.onRequest = (f, d) => {
    if (f.channel !== Channel.FILE) return false;
    const responseType = responseTypes.get(f.type);
    if (!responseType) return false;
    const seen = busyCounts.get(f.type) ?? 0;
    if (seen < 2) {
      busyCounts.set(f.type, seen + 1);
      d.reply(f, responseType, new Writer().u32(FileStatus.BUSY).finish());
      return true;
    }
    return false;
  };
  expect((await files.volumes()).volumes[0]!.id).toBe("nand");
  await files.mkdir("nand", "dir");
  await files.write("nand", "dir/a.txt", utf8.encode("ok"));
  expect((await files.stat("nand", "dir/a.txt")).size).toBe(2n);
  const entries: string[] = [];
  for await (const entry of files.list("nand", "dir")) entries.push(entry.name);
  expect(entries).toEqual(["a.txt"]);
  expect(
    new TextDecoder().decode(new Uint8Array(await (await files.readBlob("nand", "dir/a.txt")).arrayBuffer())),
  ).toBe("ok");
  for (const type of responseTypes.keys()) expect(busyCounts.get(type)).toBe(2);
});

it("bounds persistent FileStatus.BUSY by timeout and respects AbortSignal", async () => {
  const { files, data } = await setup();
  let calls = 0;
  data.onRequest = (f, d) => {
    if (f.channel === Channel.FILE && f.type === F.VOLUMES_REQUEST) {
      calls++;
      d.reply(f, F.VOLUMES_RESPONSE, new Writer().u32(FileStatus.BUSY).finish());
      return true;
    }
    return false;
  };
  await expect(files.volumes({ timeoutMs: 80 })).rejects.toSatisfy(
    error => error instanceof FileServiceError && error.status === FileStatus.BUSY,
  );
  expect(calls).toBeGreaterThanOrEqual(1);
  expect(calls).toBeLessThanOrEqual(4);

  const abort = new AbortController();
  calls = 0;
  data.onRequest = (f, d) => {
    if (f.channel === Channel.FILE && f.type === F.STAT_REQUEST) {
      calls++;
      d.reply(f, F.STAT_RESPONSE, new Writer().u32(FileStatus.BUSY).finish());
      setTimeout(() => abort.abort(), 5);
      return true;
    }
    return false;
  };
  await expect(files.stat("nand", "a", { signal: abort.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toBe(1);
});
