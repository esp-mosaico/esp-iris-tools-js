import { check } from "../errors";
import { Reader, text, Writer } from "./bytes";
export type TlvFields = ReadonlyMap<number, Uint8Array>;
export function encodeTlv(fields: Iterable<readonly [number, Uint8Array]>): Uint8Array {
  const w = new Writer();
  for (const [tag, bytes] of fields) w.u8(tag).u16(bytes.length).bytes(bytes);
  return w.finish();
}
export function decodeTlv(data: Uint8Array): TlvFields {
  const r = new Reader(data),
    out = new Map<number, Uint8Array>();
  while (r.offset < data.length) {
    const tag = r.u8(),
      n = r.u16();
    out.set(tag, r.take(n).slice());
  }
  return out;
}
export function tlvNumber(fields: TlvFields, tag: number, size: 1 | 2 | 4, fallback = 0): number {
  const b = fields.get(tag);
  if (!b) return fallback;
  check(b.length === size, `Invalid TLV ${tag} length`);
  const r = new Reader(b);
  return size === 1 ? r.u8() : size === 2 ? r.u16() : r.u32();
}
export function tlvBigInt(fields: TlvFields, tag: number, fallback = 0n): bigint {
  const b = fields.get(tag);
  if (!b) return fallback;
  check(b.length === 8, `Invalid TLV ${tag} length`);
  return new Reader(b).u64();
}
export function tlvText(fields: TlvFields, tag: number): string {
  const b = fields.get(tag);
  return b ? text.decode(b) : "";
}
