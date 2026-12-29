import { ProtocolError } from "esp-iris-tools";
import type { InspectIdeaReleaseInput } from "esp-iris-tools/mosaico";
import { crc32 } from "esp-iris-tools/protocol";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ProtocolError(message);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
  }
}

const MAX_IDEA_ZIP_BYTES = 32 * 1024 * 1024;
const MAX_IDEA_ENTRIES = 64;

interface ZipMember {
  name: string;
  start: number;
  compressed: number;
  size: number;
  method: number;
  crc: number;
  isDir: boolean;
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function normalizeArchivePath(raw: string): string {
  const cleaned = raw.replace(/\\/g, "/");
  check(
    cleaned.length > 0 &&
      cleaned.length <= 256 &&
      !cleaned.startsWith("/") &&
      !cleaned.includes(":") &&
      !hasControlChars(cleaned),
    "Unsafe archive member name",
  );
  const trimmed = cleaned.endsWith("/") ? cleaned.slice(0, -1) : cleaned;
  const segments = trimmed.split("/");
  check(
    segments.every(p => p !== "" && p !== "." && p !== ".."),
    "Unsafe archive member name",
  );
  return cleaned;
}

function stripCommonRoot(entries: Map<string, Uint8Array>): Map<string, Uint8Array> {
  if (entries.has("manifest.json") || entries.has("manifest.sig")) return entries;
  const keys = [...entries.keys()];
  if (!keys.length) return entries;
  const firstSlash = keys[0]!.indexOf("/");
  if (firstSlash <= 0) return entries;
  const prefix = keys[0]!.slice(0, firstSlash + 1);
  if (!keys.every(k => k.startsWith(prefix) && k.length > prefix.length)) return entries;
  const stripped = new Map<string, Uint8Array>();
  for (const [key, value] of entries) {
    stripped.set(key.slice(prefix.length), value);
  }
  return stripped;
}

function buildInput(rawEntries: Map<string, Uint8Array>): InspectIdeaReleaseInput {
  const files = stripCommonRoot(rawEntries);
  const manifest = files.get("manifest.json");
  const signature = files.get("manifest.sig");
  check(manifest, "IDEA release package missing manifest.json");
  check(signature, "IDEA release package missing manifest.sig");
  const rest = new Map<string, Uint8Array>();
  for (const [path, bytes] of files) {
    if (path !== "manifest.json" && path !== "manifest.sig") {
      rest.set(path, bytes);
    }
  }
  return { manifest, signature, files: rest };
}

async function inflateRaw(compressed: Uint8Array, expectedSize: number): Promise<Uint8Array> {
  check(typeof DecompressionStream !== "undefined", "Browser lacks DecompressionStream for compressed ZIP packages");
  const stream = new Blob([compressed.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const out = new Uint8Array(expectedSize);
  let offset = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    check(offset + value.length <= expectedSize, "ZIP exceeds declared size");
    out.set(value, offset);
    offset += value.length;
  }
  check(offset === expectedSize, "ZIP expanded size mismatch");
  return out;
}

export async function parseIdeaReleaseZip(bytes: Uint8Array, signal?: AbortSignal): Promise<InspectIdeaReleaseInput> {
  throwIfAborted(signal);
  check(bytes.length >= 22 && bytes.length <= MAX_IDEA_ZIP_BYTES, "Invalid archive size");
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const minEnd = Math.max(0, bytes.length - 65557);
  while (
    end >= minEnd &&
    (d.getUint32(end, true) !== 0x06054b50 || end + 22 + d.getUint16(end + 20, true) !== bytes.length)
  ) {
    end--;
  }
  check(end >= minEnd, "Missing ZIP directory");
  check(d.getUint16(end + 4, true) === 0 && d.getUint16(end + 6, true) === 0, "Multi-disk ZIP unsupported");
  const count = d.getUint16(end + 10, true);
  const dirSize = d.getUint32(end + 12, true);
  const dir = d.getUint32(end + 16, true);
  check(
    count > 0 && count <= MAX_IDEA_ENTRIES && d.getUint16(end + 8, true) === count && dir + dirSize === end,
    "Invalid ZIP member bounds",
  );

  let pos = dir;
  let total = 0;
  const entries: ZipMember[] = [];
  const names = new Set<string>();
  const ranges: [number, number][] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });

  for (let n = 0; n < count; n++) {
    check(pos + 46 <= end && d.getUint32(pos, true) === 0x02014b50, "Invalid ZIP central entry");
    const flags = d.getUint16(pos + 8, true);
    const method = d.getUint16(pos + 10, true);
    const crc = d.getUint32(pos + 16, true);
    const compressed = d.getUint32(pos + 20, true);
    const size = d.getUint32(pos + 24, true);
    const nameSize = d.getUint16(pos + 28, true);
    const extra = d.getUint16(pos + 30, true);
    const comment = d.getUint16(pos + 32, true);
    const local = d.getUint32(pos + 42, true);
    check(
      !(flags & ~0x080e) && !(flags & 1) && (method === 0 || method === 8) && d.getUint16(pos + 34, true) === 0,
      "Unsupported ZIP encoding",
    );
    check(((d.getUint32(pos + 38, true) >>> 16) & 0xf000) !== 0xa000, "ZIP symlinks unsupported");
    check(pos + 46 + nameSize + extra + comment <= end, "Truncated ZIP entry");

    const name = normalizeArchivePath(decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameSize)));
    check(!names.has(name), "Duplicate archive member");
    names.add(name);
    const isDir = name.endsWith("/");
    if (isDir) check(size === 0, "Invalid ZIP directory entry");
    total += size;
    check(total <= MAX_IDEA_ZIP_BYTES, "Archive expansion exceeds limits");

    check(
      local + 30 <= dir &&
        d.getUint32(local, true) === 0x04034b50 &&
        d.getUint16(local + 6, true) === flags &&
        d.getUint16(local + 8, true) === method,
      "Invalid ZIP local entry",
    );
    const localNameSize = d.getUint16(local + 26, true);
    const start = local + 30 + localNameSize + d.getUint16(local + 28, true);
    check(
      start + compressed <= dir &&
        decoder.decode(bytes.subarray(local + 30, local + 30 + localNameSize)).replace(/\\/g, "/") === name,
      "ZIP local entry mismatch",
    );
    if (!(flags & 8)) {
      check(
        d.getUint32(local + 14, true) === crc &&
          d.getUint32(local + 18, true) === compressed &&
          d.getUint32(local + 22, true) === size,
        "ZIP local sizes mismatch",
      );
    }
    ranges.push([local, start + compressed]);
    entries.push({ name, start, compressed, size, method, crc, isDir });
    pos += 46 + nameSize + extra + comment;
  }

  check(pos === end, "ZIP directory size mismatch");
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) {
    check(ranges[i]![0] >= ranges[i - 1]![1], "Overlapping ZIP members");
  }

  const rawFiles = new Map<string, Uint8Array>();
  for (const e of entries) {
    throwIfAborted(signal);
    if (e.isDir) continue;
    const raw = bytes.subarray(e.start, e.start + e.compressed);
    let result: Uint8Array;
    if (e.method === 0) {
      check(raw.length === e.size, "Stored ZIP size mismatch");
      result = raw.slice();
    } else {
      result = await inflateRaw(raw, e.size);
    }
    throwIfAborted(signal);
    check(crc32(result) === e.crc, "ZIP CRC mismatch");
    rawFiles.set(e.name, result);
  }

  return buildInput(rawFiles);
}

export async function parseIdeaReleaseFiles(
  fileList: FileList | File[],
  signal?: AbortSignal,
): Promise<InspectIdeaReleaseInput> {
  const files = Array.from(fileList);
  check(files.length > 0 && files.length <= MAX_IDEA_ENTRIES, "Invalid IDEA folder entry count");
  let total = 0;
  const rawFiles = new Map<string, Uint8Array>();
  for (const file of files) {
    throwIfAborted(signal);
    const rel = normalizeArchivePath(file.webkitRelativePath || file.name);
    check(!rel.endsWith("/") && !rawFiles.has(rel), "Duplicate or invalid IDEA file path");
    total += file.size;
    check(total <= MAX_IDEA_ZIP_BYTES, "IDEA folder exceeds 32 MiB limit");
    rawFiles.set(rel, new Uint8Array(await file.arrayBuffer()));
  }
  return buildInput(rawFiles);
}

export async function parseIdeaReleaseKeys(keyFile: File, signatureBytes: Uint8Array): Promise<Record<string, string>> {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(await keyFile.arrayBuffer())).trim();
  if (/\.json$/i.test(keyFile.name) || text.startsWith("{")) {
    const parsed = JSON.parse(text) as { schema?: unknown; keys?: unknown };
    check(
      parsed &&
        typeof parsed === "object" &&
        parsed.schema === "mosaico-ideas/release-keys/1" &&
        Array.isArray(parsed.keys),
      "Invalid IDEA release keys JSON",
    );
    const keys: Record<string, string> = {};
    for (const entry of parsed.keys as Record<string, unknown>[]) {
      check(
        entry &&
          typeof entry.key_id === "string" &&
          entry.algorithm === "ecdsa-p384-sha384" &&
          typeof entry.public_key === "string",
        "Invalid IDEA release key entry",
      );
      keys[entry.key_id] = entry.public_key;
    }
    check(Object.keys(keys).length > 0, "No IDEA release keys found");
    return keys;
  }
  const sig = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(signatureBytes)) as { key_id?: unknown };
  check(typeof sig.key_id === "string" && sig.key_id.length > 0, "Invalid IDEA signature key_id");
  return { [sig.key_id]: text };
}
