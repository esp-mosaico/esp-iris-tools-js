import { Inflate } from "fflate";
import { check, hasControlChars, throwIfAborted } from "../errors";
import { crc32 } from "../protocol/frame";
import { view } from "../protocol/bytes";
export const MAX_BUNDLE = 32 * 1024 * 1024;
export const MAX_COMPONENT = 16 * 1024 * 1024;
export function safeMember(name: string): string {
  check(
    name.length > 0 &&
      name.length <= 128 &&
      !name.includes("/") &&
      !name.includes("\\") &&
      !name.includes(":") &&
      !hasControlChars(name) &&
      name.split("/").every(p => p !== "" && p !== "." && p !== ".."),
    "Unsafe archive member name",
  );
  return name;
}
interface Member {
  name: string;
  start: number;
  compressed: number;
  size: number;
  method: number;
  crc: number;
}
export async function unzipBounded(bytes: Uint8Array, signal?: AbortSignal): Promise<Map<string, Uint8Array>> {
  check(bytes.length >= 22 && bytes.length <= MAX_BUNDLE, "Invalid archive size");
  const d = view(bytes);
  let end = bytes.length - 22;
  while (
    end >= Math.max(0, bytes.length - 65557) &&
    (d.getUint32(end, true) !== 0x06054b50 || end + 22 + d.getUint16(end + 20, true) !== bytes.length)
  )
    end--;
  check(end >= Math.max(0, bytes.length - 65557), "Missing ZIP directory");
  check(d.getUint16(end + 4, true) === 0 && d.getUint16(end + 6, true) === 0, "Multi-disk ZIP unsupported");
  const count = d.getUint16(end + 10, true),
    dirSize = d.getUint32(end + 12, true),
    dir = d.getUint32(end + 16, true);
  check(
    count > 0 && count <= 16 && d.getUint16(end + 8, true) === count && dir + dirSize === end,
    "Invalid ZIP member bounds",
  );
  let pos = dir,
    total = 0;
  const entries: Member[] = [],
    names = new Set<string>();
  const ranges: [number, number][] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let n = 0; n < count; n++) {
    check(pos + 46 <= end && d.getUint32(pos, true) === 0x02014b50, "Invalid ZIP central entry");
    const flags = d.getUint16(pos + 8, true),
      method = d.getUint16(pos + 10, true),
      crc = d.getUint32(pos + 16, true);
    const compressed = d.getUint32(pos + 20, true),
      size = d.getUint32(pos + 24, true),
      nameSize = d.getUint16(pos + 28, true);
    const extra = d.getUint16(pos + 30, true),
      comment = d.getUint16(pos + 32, true),
      local = d.getUint32(pos + 42, true);
    check(
      !(flags & ~0x080e) && !(flags & 1) && (method === 0 || method === 8) && d.getUint16(pos + 34, true) === 0,
      "Unsupported ZIP encoding",
    );
    check(((d.getUint32(pos + 38, true) >>> 16) & 0xf000) !== 0xa000, "ZIP symlinks unsupported");
    check(pos + 46 + nameSize + extra + comment <= end, "Truncated ZIP entry");
    const name = safeMember(decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameSize)));
    check(!names.has(name), "Duplicate archive member");
    names.add(name);
    total += size;
    check(size <= MAX_COMPONENT && total <= MAX_BUNDLE, "Archive expansion exceeds limits");
    check(
      local + 30 <= dir &&
        d.getUint32(local, true) === 0x04034b50 &&
        d.getUint16(local + 6, true) === flags &&
        d.getUint16(local + 8, true) === method,
      "Invalid ZIP local entry",
    );
    const localNameSize = d.getUint16(local + 26, true),
      start = local + 30 + localNameSize + d.getUint16(local + 28, true);
    check(
      start + compressed <= dir && decoder.decode(bytes.subarray(local + 30, local + 30 + localNameSize)) === name,
      "ZIP local entry mismatch",
    );
    if (!(flags & 8))
      check(
        d.getUint32(local + 14, true) === crc &&
          d.getUint32(local + 18, true) === compressed &&
          d.getUint32(local + 22, true) === size,
        "ZIP local sizes mismatch",
      );
    ranges.push([local, start + compressed]);
    entries.push({ name, start, compressed, size, method, crc });
    pos += 46 + nameSize + extra + comment;
  }
  check(pos === end, "ZIP directory size mismatch");
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) check(ranges[i]![0] >= ranges[i - 1]![1], "Overlapping ZIP members");
  const output = new Map<string, Uint8Array>();
  for (const e of entries) {
    throwIfAborted(signal);
    const raw = bytes.subarray(e.start, e.start + e.compressed);
    let result: Uint8Array;
    if (e.method === 0) {
      check(raw.length === e.size, "Stored ZIP size mismatch");
      result = raw.slice();
    } else {
      result = new Uint8Array(e.size);
      let written = 0;
      const inflater = new Inflate(chunk => {
        check(written + chunk.length <= e.size, "ZIP exceeds declared size");
        result.set(chunk, written);
        written += chunk.length;
      });
      for (let offset = 0; offset < raw.length; offset += 1024) {
        throwIfAborted(signal);
        inflater.push(raw.subarray(offset, offset + 1024), offset + 1024 >= raw.length);
        if (offset % 65536 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      check(written === e.size, "ZIP expanded size mismatch");
    }
    check(crc32(result) === e.crc, "ZIP CRC mismatch");
    output.set(e.name, result);
  }
  return output;
}
