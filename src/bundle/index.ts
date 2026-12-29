import { sha256 } from "@noble/hashes/sha2.js";
import { check, throwIfAborted } from "../errors";
import { hex } from "../protocol/bytes";
import { ComponentKind, registerBundle, type BundleComponent, type IrisFwBundle } from "./model";
import { strictJson } from "./strict-json";
import { MAX_BUNDLE, safeMember, unzipBounded } from "./zip";
export type { IrisFwBundle, BundleComponent, FirmwareImage } from "./model";
export { ComponentKind } from "./model";
/** Options for `inspectIrisFw()`. */
export interface InspectOptions {
  trustedPublicKey?: CryptoKey | string;
  signal?: AbortSignal;
}
export { CHIP_TARGETS, inspectFirmware } from "./firmware";
import { CHIP_TARGETS, inspectFirmware } from "./firmware";
function object(value: unknown): Record<string, unknown> {
  check(!!value && typeof value === "object" && !Array.isArray(value), "Expected manifest object");
  return value as Record<string, unknown>;
}
function fields(o: Record<string, unknown>, required: string[], optional: string[] = []): void {
  check(
    required.every(k => Object.hasOwn(o, k)) && Object.keys(o).every(k => required.includes(k) || optional.includes(k)),
    "Missing or unknown manifest field",
  );
}
function number(value: unknown, max: number): number {
  check(typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max, "Invalid manifest integer");
  return value;
}
function digest(value: unknown): string {
  check(typeof value === "string" && /^[a-f\d]{64}$/.test(value), "Invalid SHA-256");
  return value.toLowerCase();
}
function shortText(value: unknown): string {
  check(typeof value === "string" && value.length > 0 && value.length <= 64, "Invalid manifest string");
  return value;
}
function derSignature(bytes: Uint8Array): Uint8Array {
  check(
    bytes.length >= 8 && bytes.length <= 72 && bytes[0] === 0x30 && bytes[1] === bytes.length - 2,
    "Invalid P-256 DER signature",
  );
  let at = 2;
  const raw = new Uint8Array(64);
  for (let index = 0; index < 2; index++) {
    check(bytes[at++] === 2, "Invalid signature integer");
    const size = bytes[at++]!;
    check(size >= 1 && size <= 33 && at + size <= bytes.length && !(bytes[at]! & 128), "Invalid signature scalar");
    let part = bytes.subarray(at, at + size);
    at += size;
    if (part[0] === 0) {
      check(part.length === 1 || part[1]! & 128, "Noncanonical signature scalar");
      part = part.subarray(1);
    }
    check(part.length <= 32, "Oversized signature scalar");
    raw.set(part, index * 32 + 32 - part.length);
  }
  check(at === bytes.length, "Trailing signature data");
  return raw;
}
async function verifySignature(manifest: Uint8Array, signature: Uint8Array, key: CryptoKey | string): Promise<void> {
  let publicKey: CryptoKey;
  if (typeof key === "string") {
    check(/^-----BEGIN PUBLIC KEY-----[\s\S]*-----END PUBLIC KEY-----\s*$/.test(key), "Expected SPKI PEM public key");
    const base64 = key.replace(/-----[A-Z ]+-----|\s/g, ""),
      der = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    publicKey = await crypto.subtle.importKey("spki", der.buffer, { name: "ECDSA", namedCurve: "P-256" }, false, [
      "verify",
    ]);
  } else publicKey = key;
  check(
    publicKey.type === "public" &&
      publicKey.algorithm.name === "ECDSA" &&
      (publicKey.algorithm as EcKeyAlgorithm).namedCurve === "P-256",
    "Expected P-256 verification key",
  );
  check(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      derSignature(signature).slice().buffer,
      manifest.slice().buffer,
    ),
    "Invalid bundle signature",
  );
}
/** Validates an `.irisfw` archive (bounds, strict JSON, hashes, image headers, optional P-256 signature) into a frozen bundle. */
export async function inspectIrisFw(source: Blob | Uint8Array, options: InspectOptions = {}): Promise<IrisFwBundle> {
  check((source instanceof Blob ? source.size : source.length) <= MAX_BUNDLE, "Bundle exceeds 32 MiB");
  throwIfAborted(options.signal);
  const input = source instanceof Blob ? new Uint8Array(await source.arrayBuffer()) : source.slice();
  const members = await unzipBounded(input, options.signal),
    manifestBytes = members.get("manifest.json"),
    signature = members.get("manifest.sig") ?? new Uint8Array();
  check(
    manifestBytes && manifestBytes.length > 0 && manifestBytes.length <= 3072 && signature.length <= 256,
    "Invalid manifest/signature size",
  );
  if (signature.length) {
    check(options.trustedPublicKey, "Signed bundle requires a trust key");
    await verifySignature(manifestBytes, signature, options.trustedPublicKey);
  } else check(!options.trustedPublicKey, "Unsigned bundle rejected by trust policy");
  const manifest = object(strictJson(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes)));
  fields(
    manifest,
    ["schema", "target", "target_layout_sha256", "components"],
    ["release", "minimum_recovery_version", "signature"],
  );
  check(manifest.schema === "esp-iris-system-update/0.2", "Unsupported bundle schema");
  const release = manifest.release === undefined ? undefined : shortText(manifest.release);
  const minimumRecoveryVersion =
    manifest.minimum_recovery_version === undefined ? undefined : shortText(manifest.minimum_recovery_version);
  if (signature.length) {
    const s = object(manifest.signature);
    fields(s, ["algorithm", "key_id"]);
    check(s.algorithm === "ecdsa-p256-sha256", "Unsupported signature algorithm");
    shortText(s.key_id);
  } else check(manifest.signature === undefined, "Unsigned manifest must omit signature");
  const target = object(manifest.target);
  fields(target, ["chip_id", "flash_size"]);
  const chipId = number(target.chip_id, 65535),
    flashSize = number(target.flash_size, 0xffffffff),
    targetLayoutSha256 = digest(manifest.target_layout_sha256);
  check(CHIP_TARGETS[chipId] && flashSize > 0 && flashSize % 4096 === 0, "Invalid target");
  check(
    Array.isArray(manifest.components) && manifest.components.length > 0 && manifest.components.length <= 8,
    "Invalid component count",
  );
  const ids = new Set<number>(),
    kinds = new Set<string>(),
    used = new Set(["manifest.json"]);
  if (signature.length) used.add("manifest.sig");
  const data = new Map<number, Uint8Array>(),
    components: BundleComponent[] = [];
  for (const value of manifest.components) {
    throwIfAborted(options.signal);
    const c = object(value);
    fields(c, ["id", "kind", "target_offset", "size", "sha256", "file"], ["flags"]);
    const id = number(c.id, 255),
      kind = c.kind as keyof typeof ComponentKind;
    check(
      id > 0 && !ids.has(id) && typeof kind === "string" && Object.hasOwn(ComponentKind, kind),
      "Invalid component ID/kind",
    );
    ids.add(id);
    check(kind === "data" || !kinds.has(kind), "Duplicate component kind");
    kinds.add(kind);
    const flags = number(c.flags ?? 0, 65535),
      targetOffset = number(c.target_offset, 0xffffffff),
      size = number(c.size, 16 * 1024 * 1024),
      expectedHash = digest(c.sha256);
    check(
      size > 0 && targetOffset + size <= flashSize && targetOffset % (kind === "application" ? 65536 : 4096) === 0,
      "Invalid component region",
    );
    check(typeof c.file === "string", "Invalid component filename");
    const filename = safeMember(c.file),
      bytes = members.get(filename);
    check(!used.has(filename) && bytes && bytes.length === size, "Invalid component member");
    used.add(filename);
    const hash = sha256.create();
    for (let offset = 0; offset < bytes.length; offset += 65536) hash.update(bytes.subarray(offset, offset + 65536));
    check(hex(hash.digest()) === expectedHash, "Component SHA-256 mismatch");
    const firmware = kind === "application" || kind === "recovery" ? inspectFirmware(bytes) : undefined;
    if (firmware) check(firmware.chipId === chipId, "Application target mismatch");
    components.push({ id, kind, flags, targetOffset, size, sha256: expectedHash, filename, firmware });
    data.set(id, bytes);
  }
  check(used.size === members.size, "Undeclared ZIP members");
  const sorted = [...components].sort((a, b) => a.targetOffset - b.targetOffset);
  for (let i = 1; i < sorted.length; i++)
    check(sorted[i]!.targetOffset >= sorted[i - 1]!.targetOffset + sorted[i - 1]!.size, "Overlapping components");
  const table = components.find(c => c.kind === "partition_table"),
    recovery = components.find(c => c.kind === "recovery"),
    bootloader = components.find(c => c.kind === "bootloader");
  if (table) check(table.size === 4096 && table.sha256 === targetLayoutSha256, "Partition table/layout mismatch");
  if (recovery)
    check(
      components.length === 1 && targetLayoutSha256 !== "0".repeat(64),
      "Recovery requires an exclusive bundle and explicit layout",
    );
  if (bootloader)
    check(
      table && bootloader.targetOffset + bootloader.size === table.targetOffset,
      "Bootloader requires an adjacent partition table",
    );
  return registerBundle(
    {
      chipId,
      flashSize,
      targetLayoutSha256,
      manifestSha256: hex(sha256(manifestBytes)),
      signatureVerified: !!signature.length,
      release,
      minimumRecoveryVersion,
      components,
    },
    { manifest: manifestBytes, signature, components: data },
  );
}
