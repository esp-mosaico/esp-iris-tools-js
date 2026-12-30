import { expect, it } from "vitest";
import { MediaFrameAssembler, MediaFormat } from "../src/media/frames";
import { rawImageToRgba, encodedImageInfo } from "../src/media/images";
import { decodePcm16 } from "../src/media/audio";
import type { MediaChunk, MediaDescription } from "../src/services/media";
import { IrisClient } from "../src/client";
import { Channel, ControlType, MediaType } from "../src/protocol/constants";
import { Writer } from "../src/protocol/bytes";
import { MockDevice } from "./helpers/device";
const full: MediaDescription = { x: 4, y: 10, width: 2, height: 4, stride: 4, format: 1, quality: 0 };
function tile(y: number, sequence: number, frameId = 1, dropped = 0): MediaChunk {
  return {
    streamId: 99,
    frameId,
    sequence,
    dropped,
    monotonicUs: BigInt(sequence),
    flags: 0,
    description: { ...full, y, height: 2 },
    frameDescription: full,
    bytes: new Uint8Array(8).fill(y),
  };
}
it("assembles complete scanline frames without mixing replaced or missing tiles", () => {
  const a = new MediaFrameAssembler();
  expect(a.push(tile(10, 1))).toBeUndefined();
  expect(a.push(tile(12, 3))).toBeUndefined(); // Lost one wire frame.
  expect(a.push(tile(10, 4, 2))).toBeUndefined();
  expect(a.push(tile(12, 5, 2, 1))).toBeUndefined(); // Device reports loss within this frame.
  expect(a.push(tile(10, 6, 3, 1))).toBeUndefined();
  const frame = a.push(tile(12, 7, 3, 1))!;
  expect(frame.description).toEqual(full);
  expect([...frame.bytes]).toEqual([...new Uint8Array(8).fill(10), ...new Uint8Array(8).fill(12)]);
  expect(a.discardedFrames).toBe(2);
  expect(a.push(tile(12, 7, 3, 1))).toBeUndefined(); // Duplicate/stale input is ignored.
});
it("rejects inconsistent geometry and enforces an allocation budget", () => {
  const a = new MediaFrameAssembler(8);
  expect(() => a.push(tile(10, 1))).toThrow("dimensions");
  const b = new MediaFrameAssembler();
  b.push(tile(10, 1));
  expect(() => b.push({ ...tile(12, 2), description: { ...tile(12, 2).description, width: 3 } })).toThrow("Tile");
});
it("expands little-endian RGB565 and padded RGB888 rows to exact RGBA pixels", () => {
  const frame = { description: { ...full, x: 0, y: 0, width: 2, height: 1 }, bytes: Uint8Array.of(0, 0xf8, 0x1f, 0) };
  expect([...rawImageToRgba(frame).pixels]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
  expect([
    ...rawImageToRgba({
      description: { ...frame.description, format: 2, stride: 8 },
      bytes: Uint8Array.of(1, 2, 3, 4, 5, 6, 99, 99),
    }).pixels,
  ]).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
});
it("rejects invalid/compressed image dimensions before browser decode", () => {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const d = new DataView(bytes.buffer);
  d.setUint32(8, 13);
  d.setUint32(12, 0x49484452);
  d.setUint32(16, 20000);
  d.setUint32(20, 20000);
  expect(() => encodedImageInfo({ description: { ...full, format: MediaFormat.PNG }, bytes })).toThrow("budget");
  expect(() => encodedImageInfo({ description: { ...full, format: MediaFormat.JPEG }, bytes })).toThrow("JPEG");
});
it("decodes signed interleaved PCM and rejects partial sample frames", () => {
  const chunk = {
    description: { ...full, width: 16000, height: 2, stride: 4, format: MediaFormat.PCM_S16LE },
    bytes: Uint8Array.of(0, 128, 255, 127, 0, 0, 0, 64),
  };
  const audio = decodePcm16(chunk);
  expect(audio.sampleRate).toBe(16000);
  expect(audio.frames).toBe(2);
  expect([...audio.samples[0]!]).toEqual([-1, 0]);
  expect(audio.samples[1]![1]).toBe(0.5);
  expect(() => decodePcm16({ ...chunk, bytes: Uint8Array.of(0) })).toThrow("complete");
});
it("sends stream-bound credits and assembles frames from the negotiated full geometry", async () => {
  const c = new IrisClient(),
    d = new MockDevice("data");
  let stream = 0;
  d.onRequest = (f, port) => {
    if (f.channel === 3 && f.type === MediaType.MIRROR_START) {
      stream = 99;
      port.reply(
        f,
        MediaType.MIRROR_STATE,
        new Writer().u16(4).u16(10).u16(2).u16(4).u32(4).u16(1).u16(0).finish(),
        stream,
      );
      return true;
    }
    if (f.channel === 0 && f.type === ControlType.CREDIT && f.payload[0] === 3) {
      expect(f.streamId).toBe(stream);
      for (const y of [10, 12])
        port.emit({
          channel: 3,
          type: MediaType.DATA,
          streamId: stream,
          payload: new Writer()
            .u64(1n)
            .u32(1)
            .u32(0)
            .u16(0)
            .u16(8)
            .u16(4)
            .u16(y)
            .u16(2)
            .u16(2)
            .u32(4)
            .u16(1)
            .u16(0)
            .bytes(new Uint8Array(8))
            .finish(),
        });
      return true;
    }
    if (f.channel === 3 && f.type === MediaType.MIRROR_STOP) {
      expect(f.streamId).toBe(stream);
      port.reply(f, MediaType.MIRROR_STATE);
      return true;
    }
    return false;
  };
  try {
    await c.attachTransport(d, "data");
    for await (const frame of c.device.media.frames(Channel.SCREEN)) {
      expect(frame.bytes.length).toBe(16);
      expect(frame.description.height).toBe(4);
      break;
    }
    expect(d.frames.some(f => f.channel === 3 && f.type === MediaType.MIRROR_STOP)).toBe(true);
  } finally {
    await c.close();
  }
});
