import { check } from "../errors";
import { concat, equal, uint, utf8, view, Writer } from "./bytes";
import { HEADER_SIZE, MAX_PAYLOAD, MAX_WIRE_FRAME, VERSION } from "./constants";
export interface Frame {
  channel: number;
  type: number;
  flags: number;
  sessionId: number;
  requestId: number;
  streamId: number;
  sequence: number;
  payload: Uint8Array;
}
export type FrameInput = Pick<Frame, "channel" | "type"> & Partial<Omit<Frame, "channel" | "type">>;
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function cobsEncode(data: Uint8Array): Uint8Array {
  const out: number[] = [0];
  let offset = 0,
    code = 1;
  for (const b of data) {
    if (!b) {
      out[offset] = code;
      offset = out.length;
      out.push(0);
      code = 1;
    } else {
      out.push(b);
      if (++code === 255) {
        out[offset] = code;
        offset = out.length;
        out.push(0);
        code = 1;
      }
    }
  }
  out[offset] = code;
  return Uint8Array.from(out);
}
export function cobsDecode(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let offset = 0;
  while (offset < data.length) {
    const code = data[offset++]!;
    check(code > 0 && offset + code - 1 <= data.length, "Invalid COBS block");
    for (let i = 1; i < code; i++) {
      const byte = data[offset++]!;
      check(byte !== 0, "Zero in COBS block");
      out.push(byte);
    }
    if (code !== 255 && offset < data.length) out.push(0);
  }
  return Uint8Array.from(out);
}
export function encodeFrame(f: FrameInput): Uint8Array {
  const payload = f.payload ?? new Uint8Array();
  check(payload.length <= MAX_PAYLOAD && f.channel <= 9, "Frame exceeds protocol limits");
  const plain = new Writer()
    .bytes(utf8.encode("IRIS"))
    .u8(VERSION)
    .u8(HEADER_SIZE)
    .u8(f.channel)
    .u8(f.type)
    .u16(f.flags ?? 0)
    .u16(0)
    .u32(f.sessionId ?? 0)
    .u32(f.requestId ?? 0)
    .u32(f.streamId ?? 0)
    .u32(f.sequence ?? 0)
    .u32(payload.length)
    .bytes(payload)
    .finish();
  const wire = concat(cobsEncode(new Writer().bytes(plain).u32(crc32(plain)).finish()), Uint8Array.of(0));
  check(wire.length <= MAX_WIRE_FRAME, "Encoded frame too large");
  return wire;
}
/** Decode a COBS frame without the terminating zero. */
export function decodeFrame(encoded: Uint8Array): Frame {
  check(encoded.length > 0 && encoded.length < MAX_WIRE_FRAME, "Invalid frame size");
  const b = cobsDecode(encoded);
  check(b.length >= 36, "Short frame");
  const d = view(b);
  check(equal(b.subarray(0, 4), utf8.encode("IRIS")) && b[4] === VERSION && b[5] === HEADER_SIZE, "Unsupported header");
  check(d.getUint16(10, true) === 0 && b[6]! <= 9, "Invalid reserved field or channel");
  const length = d.getUint32(28, true);
  check(length <= MAX_PAYLOAD && b.length === 36 + length, "Invalid payload size");
  check(crc32(b.subarray(0, -4)) === d.getUint32(b.length - 4, true), "CRC32 mismatch");
  return {
    channel: b[6]!,
    type: b[7]!,
    flags: d.getUint16(8, true),
    sessionId: d.getUint32(12, true),
    requestId: d.getUint32(16, true),
    streamId: d.getUint32(20, true),
    sequence: d.getUint32(24, true),
    payload: b.slice(32, -4),
  };
}
export class FrameDecoder {
  invalidFrames = 0;
  private bytes: number[] = [];
  private discarding = false;
  feed(data: Uint8Array): Frame[] {
    const frames: Frame[] = [];
    for (const b of data) {
      if (b === 0) {
        if (!this.discarding && this.bytes.length) {
          try {
            frames.push(decodeFrame(Uint8Array.from(this.bytes)));
          } catch {
            this.invalidFrames++;
          }
        }
        this.bytes = [];
        this.discarding = false;
      } else if (!this.discarding) {
        if (this.bytes.length >= MAX_WIRE_FRAME - 1) {
          this.invalidFrames++;
          this.discarding = true;
          this.bytes = [];
        } else this.bytes.push(b);
      }
    }
    return frames;
  }
}
export function advances(next: number, previous: number): boolean {
  uint(next);
  uint(previous);
  const delta = (next - previous) >>> 0;
  return delta > 0 && delta < 0x80000000;
}
