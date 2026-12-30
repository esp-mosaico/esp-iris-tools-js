import { describe, expect, it } from "vitest";
import vectors from "./fixtures/golden_vectors.json";
import {
  advances,
  concat,
  ConsoleDecoder,
  crc32,
  decodeFrame,
  decodeRecord,
  encodeFrame,
  encodeRecord,
  FrameDecoder,
  hex,
  unhex,
  utf8,
} from "../src/protocol";
describe("ESP-Iris reference vectors", () => {
  for (const v of vectors.vectors)
    it(v.name, () => {
      const f = {
        channel: v.frame.channel,
        type: v.frame.type,
        flags: v.frame.flags,
        sessionId: v.frame.session_id,
        requestId: v.frame.request_id,
        streamId: v.frame.stream_id,
        sequence: v.frame.sequence,
        payload: unhex(v.payload_hex),
      };
      expect(hex(encodeFrame(f))).toBe(v.wire_hex);
      expect(decodeFrame(unhex(v.wire_hex).subarray(0, -1))).toEqual(f);
      if (v.console_line !== undefined) {
        const request = v.console_line.startsWith("iris @");
        expect(new TextDecoder().decode(encodeRecord(f, request))).toBe(v.console_line);
        expect(decodeRecord(utf8.encode(v.console_line), request)).toEqual(f);
      }
    });
  it("resynchronizes after oversized noise and bad CRC", () => {
    const d = new FrameDecoder(),
      good = encodeFrame({ channel: 0, type: 3, payload: utf8.encode("ping") });
    const corrupt = good.slice();
    corrupt[corrupt.length - 3]! ^= 3;
    const bytes = concat(new Uint8Array(5000).fill(1), Uint8Array.of(0), corrupt, good);
    const frames = [];
    for (const b of bytes) frames.push(...d.feed(Uint8Array.of(b)));
    expect(frames).toHaveLength(1);
    expect(d.invalidFrames).toBe(2);
  });
  it("preserves logs and invalid machine-looking records", () => {
    const d = new ConsoleDecoder();
    const data = concat(
      utf8.encode("boot\r\n@iris/0.2 invalid\n"),
      encodeRecord({ channel: 0, type: 3 }, false),
      utf8.encode("tail"),
    );
    const out = d.feed(data);
    expect(out).toHaveLength(3);
    expect(out[0]).toEqual(utf8.encode("boot\r\n"));
    expect(out[1]).toEqual(utf8.encode("@iris/0.2 invalid\n"));
    expect(d.finish()).toEqual(utf8.encode("tail"));
  });
  it("uses IEEE CRC and serial arithmetic", () => {
    expect(crc32(utf8.encode("123456789"))).toBe(0xcbf43926);
    expect(advances(0, 0xffffffff)).toBe(true);
    expect(advances(1, 1)).toBe(false);
    expect(advances(0, 1)).toBe(false);
  });
});
