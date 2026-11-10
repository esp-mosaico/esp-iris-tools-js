import { afterEach, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { IrisClient } from "../src/client";
import { Channel, FileType as F } from "../src/protocol/constants";
import { hex, utf8, view } from "../src/protocol/bytes";
import { MockDevice } from "./helpers/device";
const clients: IrisClient[] = [];
async function setup() { const c = new IrisClient(); clients.push(c); const data = new MockDevice("data"); await c.attachTransport(new MockDevice("control"), "control"); await c.attachTransport(data, "data"); return { c, data, files: c.device.files }; }
afterEach(async () => { await Promise.all(clients.splice(0).map(c => c.close())); });
it("writes bounded chunks and commits the whole-file SHA, then downloads a range", async () => {
  const { files, data } = await setup(); const bytes = Uint8Array.from({ length: 3251 }, (_, n) => n % 256), progress: bigint[] = [];
  expect((await files.volumes()).volumes[0]!.id).toBe("nand");
  const result = await files.write("nand", "ideas/a.bin", new Blob([bytes]), { onProgress: p => progress.push(p.bytes) });
  expect(result.sha256).toBe(hex(sha256(bytes))); expect(data.committedHash).toEqual(sha256(bytes)); expect(data.files.get("nand/ideas/a.bin")).toEqual(bytes);
  expect(progress).toEqual([1000n, 2000n, 3000n, 3251n]);
  const parts: number[] = []; for await (const chunk of files.read("nand", "ideas/a.bin", { offset: 999n, length: 1500n })) parts.push(...chunk);
  expect(Uint8Array.from(parts)).toEqual(bytes.subarray(999, 2499));
  expect(data.frames.filter(f => f.type === F.CLOSE && f.channel === Channel.FILE)).toHaveLength(1);
});
it("recovers a lost write receipt by status without sending duplicate bytes", async () => {
  const { files, data } = await setup(); let dropped = false;
  data.drop = f => { if (f.channel === Channel.FILE && f.type === F.WRITE_ACK && !dropped) { dropped = true; return true; } return false; };
  await files.write("nand", "a", utf8.encode("data"), { timeoutMs: 5 });
  expect(data.frames.filter(f => f.type === F.WRITE)).toHaveLength(1); expect(data.frames.some(f => f.type === F.WRITE_STATUS)).toBe(true);
});
it("recovers a committed write without replaying COMMIT", async () => {
  const { files, data } = await setup(); data.drop = f => f.channel === Channel.FILE && f.type === F.COMMIT_RESPONSE;
  const result = await files.write("nand", "a", utf8.encode("done"), { timeoutMs: 5 });
  expect(result.size).toBe(4n); expect(data.frames.filter(f => f.type === F.COMMIT)).toHaveLength(1);
});
it("aborts failed uploads and refuses path traversal before any request", async () => {
  const { files, data } = await setup();
  await expect(files.write("nand", "../bad", utf8.encode("x"))).rejects.toThrow("path");
  expect(data.frames.some(f => f.type === F.WRITE_OPEN && f.channel === Channel.FILE)).toBe(false);
  async function* short() { yield Uint8Array.of(1); }
  await expect(files.write("nand", "a", short(), { totalSize: 2n })).rejects.toThrow("shorter");
  expect(data.frames.some(f => f.type === F.ABORT)).toBe(true);
});
it("closes a read stream when the consumer stops early", async () => {
  const { files, data } = await setup(); data.files.set("nand/a", new Uint8Array(5000));
  for await (const _ of files.read("nand", "a")) break;
  expect(data.frames.some(f => f.type === F.CLOSE)).toBe(true);
});
it("rejects a mismatched file offset instead of returning corrupted data", async () => {
  const { files, data } = await setup(); data.files.set("nand/a", Uint8Array.of(42));
  data.corrupt = f => { if (f.channel === Channel.FILE && f.type === F.DATA) { const p = f.payload.slice(); view(p).setBigUint64(4, 1n, true); return { ...f, payload: p }; } return f; };
  await expect(files.readBlob("nand", "a")).rejects.toThrow("offset");
});
