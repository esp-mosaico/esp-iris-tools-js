import { Inflate } from "fflate";
import { inspectIrisFw, type IrisFwBundle } from "esp-iris-tools/bundle";
import {
  inspectIdeaRelease,
  isIdeaBundleCompatible,
  type IdeaReleasePackage,
  type InspectIdeaReleaseInput,
  type InspectIdeaReleaseOptions,
} from "esp-iris-tools/mosaico";
import { crc32 } from "esp-iris-tools/protocol";
import {
  isAbortError,
  throwIfAborted,
  WiredFlasherError,
  type IncompatiblePackageReason,
  type WiredFlasherErrorOptions,
} from "./errors";

const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 64;

export interface PreparedIdeaPackage {
  readonly kind: "bare-irisfw" | "idea-release";
  readonly name: string;
  readonly localizedNames?: Readonly<Partial<Record<"zh-CN" | "en", string>>>;
  readonly author?: string;
  readonly ideaCode: string;
  readonly version: string;
  readonly flashSize: number;
  readonly minimumRecoveryVersion?: string;
  readonly iconBytes?: Uint8Array;
  readonly bundle?: IrisFwBundle;
  readonly release?: IdeaReleasePackage;
  readonly totalBytes: number;
  readonly sourceName: string;
}

export interface InspectWiredPackageOptions {
  signal?: AbortSignal;
  trustedPublicKeys?: InspectIdeaReleaseOptions["trustedPublicKeys"];
}

export function generateBareIdeaCode(manifestSha256: string): string {
  const normalized = manifestSha256.trim().toLowerCase();
  if (!/^[0-9a-f]{5,}$/.test(normalized)) {
    throw new WiredFlasherError("INCOMPATIBLE_PACKAGE", "Invalid manifest SHA-256 for bare IDEA code generation", {
      reason: "invalid-manifest-hash",
    });
  }
  return `d${normalized.slice(0, 5)}`;
}

function checkPackage(
  condition: unknown,
  message: string,
  reason: IncompatiblePackageReason = "invalid-archive",
  details?: WiredFlasherErrorOptions["details"],
): asserts condition {
  if (!condition) {
    throw new WiredFlasherError("INCOMPATIBLE_PACKAGE", message, { reason, details });
  }
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function normalizeArchivePath(raw: string, reason: IncompatiblePackageReason = "invalid-archive"): string {
  const cleaned = raw.replace(/\\/g, "/");
  checkPackage(
    cleaned.length > 0 &&
      cleaned.length <= 256 &&
      !cleaned.startsWith("/") &&
      !cleaned.includes(":") &&
      !hasControlChars(cleaned),
    "Unsafe archive member name",
    reason,
  );
  const trimmed = cleaned.endsWith("/") ? cleaned.slice(0, -1) : cleaned;
  const segments = trimmed.split("/");
  checkPackage(
    segments.every(p => p !== "" && p !== "." && p !== ".."),
    "Unsafe archive member name",
    reason,
  );
  return cleaned;
}

function stripCommonRoot(entries: Map<string, Uint8Array>): Map<string, Uint8Array> {
  if (entries.has("manifest.json") || entries.has("manifest.sig")) return entries;
  const keys = [...entries.keys()];
  if (keys.length === 0) return entries;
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

interface ZipMember {
  name: string;
  start: number;
  compressed: number;
  size: number;
  method: number;
  crc: number;
  isDir: boolean;
}

async function unzipArchiveBounded(bytes: Uint8Array, signal?: AbortSignal): Promise<Map<string, Uint8Array>> {
  throwIfAborted(signal);
  checkPackage(bytes.length >= 22 && bytes.length <= MAX_ARCHIVE_BYTES, "Invalid archive size");
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const minEnd = Math.max(0, bytes.length - 65557);
  while (
    end >= minEnd &&
    (d.getUint32(end, true) !== 0x06054b50 || end + 22 + d.getUint16(end + 20, true) !== bytes.length)
  ) {
    end--;
  }
  checkPackage(end >= minEnd, "Missing ZIP directory");
  checkPackage(d.getUint16(end + 4, true) === 0 && d.getUint16(end + 6, true) === 0, "Multi-disk ZIP unsupported");
  const count = d.getUint16(end + 10, true);
  const dirSize = d.getUint32(end + 12, true);
  const dir = d.getUint32(end + 16, true);
  checkPackage(
    count > 0 && count <= MAX_ARCHIVE_ENTRIES && d.getUint16(end + 8, true) === count && dir + dirSize === end,
    "Invalid ZIP member bounds",
  );

  let pos = dir;
  let total = 0;
  const entries: ZipMember[] = [];
  const names = new Set<string>();
  const ranges: [number, number][] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });

  for (let n = 0; n < count; n++) {
    checkPackage(pos + 46 <= end && d.getUint32(pos, true) === 0x02014b50, "Invalid ZIP central entry");
    const flags = d.getUint16(pos + 8, true);
    const method = d.getUint16(pos + 10, true);
    const crc = d.getUint32(pos + 16, true);
    const compressed = d.getUint32(pos + 20, true);
    const size = d.getUint32(pos + 24, true);
    const nameSize = d.getUint16(pos + 28, true);
    const extra = d.getUint16(pos + 30, true);
    const comment = d.getUint16(pos + 32, true);
    const local = d.getUint32(pos + 42, true);
    checkPackage(
      !(flags & ~0x080e) && !(flags & 1) && (method === 0 || method === 8) && d.getUint16(pos + 34, true) === 0,
      "Unsupported ZIP encoding",
    );
    checkPackage(((d.getUint32(pos + 38, true) >>> 16) & 0xf000) !== 0xa000, "ZIP symlinks unsupported");
    checkPackage(pos + 46 + nameSize + extra + comment <= end, "Truncated ZIP entry");

    const name = normalizeArchivePath(decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameSize)));
    checkPackage(!names.has(name), "Duplicate archive member");
    names.add(name);
    const isDir = name.endsWith("/");
    if (isDir) checkPackage(size === 0, "Invalid ZIP directory entry");
    total += size;
    checkPackage(total <= MAX_ARCHIVE_BYTES, "Archive expansion exceeds limits");

    checkPackage(
      local + 30 <= dir &&
        d.getUint32(local, true) === 0x04034b50 &&
        d.getUint16(local + 6, true) === flags &&
        d.getUint16(local + 8, true) === method,
      "Invalid ZIP local entry",
    );
    const localNameSize = d.getUint16(local + 26, true);
    const start = local + 30 + localNameSize + d.getUint16(local + 28, true);
    checkPackage(
      start + compressed <= dir &&
        decoder.decode(bytes.subarray(local + 30, local + 30 + localNameSize)).replace(/\\/g, "/") === name,
      "ZIP local entry mismatch",
    );
    if (!(flags & 8)) {
      checkPackage(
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

  checkPackage(pos === end, "ZIP directory size mismatch");
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) {
    checkPackage(ranges[i]![0] >= ranges[i - 1]![1], "Overlapping ZIP members");
  }

  const rawFiles = new Map<string, Uint8Array>();
  for (const e of entries) {
    throwIfAborted(signal);
    if (e.isDir) continue;
    const raw = bytes.subarray(e.start, e.start + e.compressed);
    let result: Uint8Array;
    if (e.method === 0) {
      checkPackage(raw.length === e.size, "Stored ZIP size mismatch");
      result = raw.slice();
    } else {
      result = new Uint8Array(e.size);
      let written = 0;
      const inflater = new Inflate(chunk => {
        checkPackage(written + chunk.length <= e.size, "ZIP exceeds declared size");
        result.set(chunk, written);
        written += chunk.length;
      });
      for (let offset = 0; offset < raw.length; offset += 4096) {
        throwIfAborted(signal);
        inflater.push(raw.subarray(offset, offset + 4096), offset + 4096 >= raw.length);
      }
      checkPackage(written === e.size, "ZIP expanded size mismatch");
    }
    checkPackage(crc32(result) === e.crc, "ZIP CRC mismatch");
    rawFiles.set(e.name, result);
  }
  return rawFiles;
}

function stripFileExtension(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

function parseDisplayPresentation(files: ReadonlyMap<string, Uint8Array>): {
  name?: string;
  localizedNames?: Readonly<Partial<Record<"zh-CN" | "en", string>>>;
  iconBytes?: Uint8Array;
} {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let name: string | undefined;
  const localizedNames: Partial<Record<"zh-CN" | "en", string>> = {};
  let iconBytes: Uint8Array | undefined;

  for (const locale of ["zh-CN", "en"] as const) {
    const raw = files.get(`device/${locale}/display.json`);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(decoder.decode(raw)) as Record<string, unknown>;
      let localeName: string | undefined;
      if (
        parsed.name &&
        typeof parsed.name === "object" &&
        !Array.isArray(parsed.name) &&
        typeof (parsed.name as Record<string, unknown>).text === "string"
      ) {
        const text = ((parsed.name as Record<string, unknown>).text as string).trim();
        if (text.length > 0) localeName = text;
      } else if (typeof parsed.name === "string" && parsed.name.trim().length > 0) {
        localeName = parsed.name.trim();
      }
      if (localeName) {
        localizedNames[locale] = localeName;
        if (!name) name = localeName;
      }
      if (!iconBytes && typeof parsed.icon === "string" && parsed.icon.trim().length > 0) {
        const asset = files.get(`device/${locale}/${parsed.icon.trim()}`);
        if (asset && asset.length > 0) {
          iconBytes = asset.slice();
        }
      }
    } catch {
      // Ignore malformed optional presentation fields and fall back to next locale or application metadata.
    }
  }

  return {
    name,
    localizedNames: Object.keys(localizedNames).length > 0 ? localizedNames : undefined,
    iconBytes,
  };
}

async function inspectIdeaReleaseMap(
  rawEntries: Map<string, Uint8Array>,
  sourceName: string,
  options: InspectWiredPackageOptions = {},
): Promise<PreparedIdeaPackage> {
  throwIfAborted(options.signal);
  const files = stripCommonRoot(rawEntries);
  const manifest = files.get("manifest.json");
  const signature = files.get("manifest.sig");
  checkPackage(manifest, "IDEA release package is missing manifest.json", "missing-manifest");
  checkPackage(signature, "IDEA release package is missing manifest.sig", "missing-signature");

  const rest = new Map<string, Uint8Array>();
  for (const [path, content] of files) {
    if (path !== "manifest.json" && path !== "manifest.sig") {
      rest.set(path, content);
    }
  }

  const input: InspectIdeaReleaseInput = { manifest, signature, files: rest };
  const release = await inspectIdeaRelease(input, {
    trustedPublicKeys: options.trustedPublicKeys,
  });

  const appComponent = release.components.find(c => c.kind === "application");
  const display = parseDisplayPresentation(rest);
  const name =
    display.name || appComponent?.firmware?.projectName || release.applicationId || stripFileExtension(sourceName);

  return {
    kind: "idea-release",
    name,
    localizedNames: display.localizedNames,
    author: release.author,
    ideaCode: release.code,
    version: release.release,
    flashSize: release.flashSize,
    minimumRecoveryVersion: release.minimumRecoveryVersion,
    iconBytes: display.iconBytes,
    release,
    totalBytes: release.totalBytes,
    sourceName,
  };
}

async function inspectBareIrisFwBytes(
  bytes: Uint8Array,
  filename: string,
  options: InspectWiredPackageOptions = {},
): Promise<PreparedIdeaPackage> {
  const bundle = await inspectIrisFw(bytes, { signal: options.signal });
  if (!isIdeaBundleCompatible(bundle)) {
    throw new WiredFlasherError(
      "INCOMPATIBLE_PACKAGE",
      "Bundle is not compatible with ESP-Mosaico IDEA requirements (unsigned ESP32-S31 application bundle required)",
      { reason: "incompatible-bundle" },
    );
  }

  const appComponent = bundle.components.find(c => c.kind === "application");
  const name = appComponent?.firmware?.projectName || stripFileExtension(filename);
  const version = bundle.release || appComponent?.firmware?.version || "";
  const totalBytes = bundle.components.reduce((sum, c) => sum + c.size, 0);

  return {
    kind: "bare-irisfw",
    name,
    author: undefined,
    ideaCode: generateBareIdeaCode(bundle.manifestSha256),
    version,
    flashSize: bundle.flashSize,
    minimumRecoveryVersion: bundle.minimumRecoveryVersion,
    iconBytes: undefined,
    bundle,
    totalBytes,
    sourceName: filename,
  };
}

export async function inspectWiredPackageBytes(
  bytes: Uint8Array,
  filename: string,
  options: InspectWiredPackageOptions = {},
): Promise<PreparedIdeaPackage> {
  throwIfAborted(options.signal);
  try {
    const rawMembers = await unzipArchiveBounded(bytes, options.signal);
    const normalizedMembers = stripCommonRoot(rawMembers);
    const manifestBytes = normalizedMembers.get("manifest.json");
    checkPackage(manifestBytes && manifestBytes.length > 0, "Package is missing manifest.json", "missing-manifest");

    let schema: unknown;
    try {
      const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes)) as Record<
        string,
        unknown
      >;
      schema = parsed?.schema;
    } catch (error) {
      throw new WiredFlasherError("INCOMPATIBLE_PACKAGE", "manifest.json is not valid JSON", {
        cause: error,
        reason: "invalid-manifest-json",
      });
    }

    if (schema === "mosaico-ideas/device-release/1") {
      return await inspectIdeaReleaseMap(normalizedMembers, filename, options);
    }
    if (schema === "esp-iris-system-update/0.2") {
      return await inspectBareIrisFwBytes(bytes, filename, options);
    }

    const schemaLabel = String(schema ?? "unknown");
    throw new WiredFlasherError("INCOMPATIBLE_PACKAGE", `Unsupported package schema: ${schemaLabel}`, {
      reason: "unsupported-schema",
      details: { schema: schemaLabel },
    });
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw error;
    if (error instanceof WiredFlasherError) throw error;
    throw new WiredFlasherError("INCOMPATIBLE_PACKAGE", error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
}

export async function inspectWiredPackageFile(
  file: File | Blob,
  options: InspectWiredPackageOptions = {},
): Promise<PreparedIdeaPackage> {
  throwIfAborted(options.signal);
  const name = typeof File !== "undefined" && file instanceof File ? file.name : "package.irisfw";
  const bytes = new Uint8Array(await file.arrayBuffer());
  return inspectWiredPackageBytes(bytes, name, options);
}

export async function inspectWiredPackageFolder(
  files: FileList | readonly File[],
  options: InspectWiredPackageOptions = {},
): Promise<PreparedIdeaPackage> {
  throwIfAborted(options.signal);
  try {
    const list = Array.from(files);
    checkPackage(
      list.length > 0 && list.length <= MAX_ARCHIVE_ENTRIES,
      "Invalid number of files in IDEA release folder",
      "invalid-folder-entries",
    );
    let total = 0;
    const rawFiles = new Map<string, Uint8Array>();
    let rootName = "idea-release";

    for (const file of list) {
      throwIfAborted(options.signal);
      const rawPath = file.webkitRelativePath || file.name;
      if (rootName === "idea-release" && file.webkitRelativePath) {
        const first = file.webkitRelativePath.replace(/\\/g, "/").split("/")[0];
        if (first) rootName = first;
      }
      const rel = normalizeArchivePath(rawPath, "invalid-folder-path");
      checkPackage(
        !rel.endsWith("/") && !rawFiles.has(rel),
        "IDEA release folder contains duplicate or invalid paths",
        "invalid-folder-path",
      );
      total += file.size;
      checkPackage(total <= MAX_ARCHIVE_BYTES, "IDEA release folder exceeds 32 MiB limit", "folder-too-large");
      rawFiles.set(rel, new Uint8Array(await file.arrayBuffer()));
    }

    return await inspectIdeaReleaseMap(rawFiles, rootName, options);
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw error;
    if (error instanceof WiredFlasherError) throw error;
    throw new WiredFlasherError("INCOMPATIBLE_PACKAGE", error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
}
