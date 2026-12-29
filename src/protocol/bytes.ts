import { check } from "../errors";
export const utf8 = new TextEncoder();
export const text = new TextDecoder();
export function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}
export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}
export function unhex(value: string): Uint8Array {
  check(/^(?:[0-9a-f]{2})*$/i.test(value), "Invalid hex bytes");
  return Uint8Array.from(value.match(/../g) ?? [], s => parseInt(s, 16));
}
export function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
export function uint(value: number, bits = 32): number {
  check(Number.isInteger(value) && value >= 0 && value < 2 ** bits, `Value does not fit u${bits}`);
  return value;
}
export class Writer {
  private parts: Uint8Array[] = [];
  bytes(value: Uint8Array): this {
    this.parts.push(value);
    return this;
  }
  u8(value: number): this {
    return this.bytes(Uint8Array.of(uint(value, 8)));
  }
  u16(value: number): this {
    const b = new Uint8Array(2);
    view(b).setUint16(0, uint(value, 16), true);
    return this.bytes(b);
  }
  u32(value: number): this {
    const b = new Uint8Array(4);
    view(b).setUint32(0, uint(value), true);
    return this.bytes(b);
  }
  u64(value: bigint): this {
    check(value >= 0n && value <= 0xffffffffffffffffn, "Value does not fit u64");
    const b = new Uint8Array(8);
    view(b).setBigUint64(0, value, true);
    return this.bytes(b);
  }
  finish(): Uint8Array {
    return concat(...this.parts);
  }
}
export class Reader {
  offset = 0;
  constructor(readonly data: Uint8Array) {}
  take(size: number): Uint8Array {
    check(Number.isInteger(size) && size >= 0 && this.offset + size <= this.data.length, "Truncated payload");
    const out = this.data.subarray(this.offset, this.offset + size);
    this.offset += size;
    return out;
  }
  u8(): number {
    return this.take(1)[0]!;
  }
  u16(): number {
    return view(this.take(2)).getUint16(0, true);
  }
  u32(): number {
    return view(this.take(4)).getUint32(0, true);
  }
  i32(): number {
    return view(this.take(4)).getInt32(0, true);
  }
  u64(): bigint {
    return view(this.take(8)).getBigUint64(0, true);
  }
  end(): void {
    check(this.offset === this.data.length, "Unexpected trailing payload");
  }
}
