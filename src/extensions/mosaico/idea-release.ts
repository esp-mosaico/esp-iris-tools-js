import { sha256 } from "@noble/hashes/sha2.js";
import { inspectFirmware } from "../../bundle/firmware";
import { ComponentKind, type BundleComponent } from "../../bundle/model";
import { strictJson } from "../../bundle/strict-json";
import { check } from "../../errors";
import { concat, hex, unhex, utf8 } from "../../protocol/bytes";

const MAX_PACKAGE_BYTES = 32 * 1024 * 1024;
const MAX_PACKAGE_FILES = 32;
const MAX_DESCRIPTOR_BYTES = 65536;
const MAX_SIGNATURE_BYTES = 1024;
const MAX_FIRMWARE_MANIFEST_BYTES = 3072;
const MAX_DISPLAY_BYTES = 32768;
const MAX_LOCALE_ASSET_BYTES = 1048576;
const SIGNATURE_DOMAIN_PREFIX = utf8.encode("mosaico-ideas/device-release/1\0");

/** Detached ECDSA P-384 + SHA-384 signature metadata for a `mosaico-ideas/device-release/1` package. */
export interface IdeaReleaseSignature {
  readonly schema: "mosaico-ideas/release-signature/1";
  readonly algorithm: "ecdsa-p384-sha384";
  readonly keyId: string;
  readonly manifestSha256: string;
  readonly signature: string;
}

/** Verified bilingual presentation file entry inside an IDEA release package. */
export interface IdeaReleaseFile {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

/** Frozen, inspected `mosaico-ideas/device-release/1` package prepared for `MosaicoClient.importIdeaRelease()`. */
export interface IdeaReleasePackage {
  readonly code: string;
  readonly applicationId: string;
  readonly releaseId: string;
  readonly author?: string;
  readonly defaultLocale: "zh-CN" | "en";
  readonly chipId: number;
  readonly flashSize: number;
  readonly targetLayoutSha256: string;
  readonly release: string;
  readonly minimumRecoveryVersion?: string;
  readonly rootManifestSha256: string;
  readonly firmwareManifestSha256: string;
  readonly signature: IdeaReleaseSignature;
  readonly signatureVerified: boolean;
  readonly components: readonly BundleComponent[];
  readonly displayFiles: readonly IdeaReleaseFile[];
  readonly totalBytes: number;
}

/** Raw files passed to `inspectIdeaRelease()`. */
export interface InspectIdeaReleaseInput {
  manifest: Uint8Array;
  signature: Uint8Array;
  files: ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>;
}

/** Options for `inspectIdeaRelease()`, including trusted P-384 public keys keyed by `key_id`. */
export interface InspectIdeaReleaseOptions {
  trustedPublicKeys?: ReadonlyMap<string, CryptoKey | string> | Readonly<Record<string, CryptoKey | string>>;
}

export interface IdeaReleaseData {
  rootManifest: Uint8Array;
  signature: Uint8Array;
  firmwareManifest: Uint8Array;
  files: ReadonlyMap<string, Uint8Array>;
}

const verifiedReleases = new WeakMap<IdeaReleasePackage, IdeaReleaseData>();

export function ideaReleaseData(pkg: IdeaReleasePackage): IdeaReleaseData {
  const data = verifiedReleases.get(pkg);
  check(data, "Use inspectIdeaRelease() to prepare the IDEA release package");
  return data;
}

function asObject(value: unknown, message = "Expected JSON object"): Record<string, unknown> {
  check(!!value && typeof value === "object" && !Array.isArray(value), message);
  return value as Record<string, unknown>;
}

function checkFields(o: Record<string, unknown>, required: string[], optional: string[] = []): void {
  check(
    required.every(k => Object.hasOwn(o, k)) && Object.keys(o).every(k => required.includes(k) || optional.includes(k)),
    "Missing or unknown field",
  );
}

function checkPositiveInt(value: unknown, max: number): number {
  check(typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max, "Invalid integer field");
  return value;
}

function checkUint(value: unknown, max: number): number {
  check(typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max, "Invalid integer field");
  return value;
}

function checkSha256(value: unknown): string {
  check(typeof value === "string" && /^[0-9a-f]{64}$/.test(value), "Invalid SHA-256");
  return value;
}

function checkIdentity(value: unknown): string {
  check(typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value), "Invalid IDEA identity");
  return value;
}

function checkPackagePath(value: unknown): string {
  check(
    typeof value === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}){0,3}$/.test(value) &&
      value.toLowerCase() !== "manifest.json",
    "Invalid IDEA file path",
  );
  return value;
}

function checkFilename(value: unknown): string {
  check(
    typeof value === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value) &&
      value.toLowerCase() !== "manifest.json",
    "Invalid IDEA component filename",
  );
  return value;
}

function sha256Hex(bytes: Uint8Array): string {
  const hash = sha256.create();
  for (let offset = 0; offset < bytes.length; offset += 65536) {
    hash.update(bytes.subarray(offset, offset + 65536));
  }
  return hex(hash.digest());
}

function lookupFile(files: InspectIdeaReleaseInput["files"], path: string): Uint8Array | undefined {
  return files instanceof Map ? files.get(path) : (files as Record<string, Uint8Array>)[path];
}

function lookupKey(
  keys: NonNullable<InspectIdeaReleaseOptions["trustedPublicKeys"]>,
  keyId: string,
): CryptoKey | string | undefined {
  return keys instanceof Map ? keys.get(keyId) : (keys as Record<string, CryptoKey | string>)[keyId];
}

async function importPublicKey(key: CryptoKey | string): Promise<CryptoKey> {
  if (typeof key !== "string") {
    check(
      key.type === "public" &&
        key.algorithm.name === "ECDSA" &&
        (key.algorithm as EcKeyAlgorithm).namedCurve === "P-384",
      "Expected P-384 verification key",
    );
    return key;
  }
  if (/^04[0-9a-f]{192}$/.test(key)) {
    const raw = unhex(key);
    return crypto.subtle.importKey("raw", raw.slice().buffer, { name: "ECDSA", namedCurve: "P-384" }, false, [
      "verify",
    ]);
  }
  check(
    /^-----BEGIN PUBLIC KEY-----[\s\S]*-----END PUBLIC KEY-----\s*$/.test(key),
    "Expected SPKI PEM or raw P-384 hex public key",
  );
  const base64 = key.replace(/-----[A-Z ]+-----|\s/g, "");
  const der = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  return crypto.subtle.importKey("spki", der.buffer, { name: "ECDSA", namedCurve: "P-384" }, false, ["verify"]);
}

/** Validates a `mosaico-ideas/device-release/1` package, its bilingual assets, and optional ECDSA P-384 signature. */
export async function inspectIdeaRelease(
  input: InspectIdeaReleaseInput,
  options: InspectIdeaReleaseOptions = {},
): Promise<IdeaReleasePackage> {
  const rootBytes = input.manifest.slice();
  const sigBytes = input.signature.slice();
  check(rootBytes.length > 0 && rootBytes.length <= MAX_DESCRIPTOR_BYTES, "Invalid IDEA release manifest size");
  check(sigBytes.length > 0 && sigBytes.length <= MAX_SIGNATURE_BYTES, "Invalid IDEA release signature size");

  const rootManifestSha256 = sha256Hex(rootBytes);
  const decoder = new TextDecoder("utf-8", { fatal: true });

  const sigObj = asObject(strictJson(decoder.decode(sigBytes)), "Invalid IDEA signature JSON");
  checkFields(sigObj, ["schema", "algorithm", "key_id", "manifest_sha256", "signature"]);
  check(sigObj.schema === "mosaico-ideas/release-signature/1", "Unsupported IDEA signature schema");
  check(sigObj.algorithm === "ecdsa-p384-sha384", "Unsupported IDEA signature algorithm");
  check(
    typeof sigObj.key_id === "string" && /^[A-Za-z0-9._-]{1,32}$/.test(sigObj.key_id),
    "Invalid IDEA signing key ID",
  );
  const sigManifestSha = checkSha256(sigObj.manifest_sha256);
  check(sigManifestSha === rootManifestSha256, "IDEA signature manifest SHA-256 mismatch");
  check(
    typeof sigObj.signature === "string" && /^[0-9a-f]{192}$/.test(sigObj.signature),
    "Invalid raw P-384 signature",
  );

  const signature: IdeaReleaseSignature = Object.freeze({
    schema: "mosaico-ideas/release-signature/1",
    algorithm: "ecdsa-p384-sha384",
    keyId: sigObj.key_id,
    manifestSha256: sigManifestSha,
    signature: sigObj.signature,
  });

  let signatureVerified = false;
  if (options.trustedPublicKeys) {
    const trusted = lookupKey(options.trustedPublicKeys, signature.keyId);
    check(trusted, `Unknown IDEA release signing key: ${signature.keyId}`);
    const publicKey = await importPublicKey(trusted);
    const message = concat(SIGNATURE_DOMAIN_PREFIX, rootBytes);
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-384" },
      publicKey,
      unhex(signature.signature).slice().buffer,
      message.slice().buffer,
    );
    check(ok, "Invalid IDEA release signature");
    signatureVerified = true;
  }

  const rootObj = asObject(strictJson(decoder.decode(rootBytes)), "Invalid IDEA release manifest JSON");
  check(rootObj.schema === "mosaico-ideas/device-release/1", "Unsupported IDEA release schema");
  const releaseId = checkIdentity(rootObj.release_id);
  let author: string | undefined;
  if (
    typeof rootObj.author === "string" &&
    rootObj.author.length > 0 &&
    rootObj.author.length <= 128 &&
    /\S/.test(rootObj.author)
  ) {
    author = rootObj.author;
  }

  const appObj = asObject(rootObj.application, "Missing IDEA application metadata");
  check(typeof appObj.code === "string" && /^[0-9]{6}$/.test(appObj.code), "Invalid 6-digit IDEA code");
  const code = appObj.code;
  const applicationId = checkIdentity(appObj.id);

  const fwObj = asObject(rootObj.firmware, "Missing IDEA firmware section");
  const fwRefObj = asObject(fwObj.manifest, "Missing IDEA firmware manifest reference");
  check(fwRefObj.path === "firmware/manifest.json", "Unexpected firmware manifest path");
  const fwManifestSize = checkPositiveInt(fwRefObj.size, MAX_FIRMWARE_MANIFEST_BYTES);
  const firmwareManifestSha256 = checkSha256(fwRefObj.sha256);

  const fwManifestRaw = lookupFile(input.files, "firmware/manifest.json");
  check(fwManifestRaw && fwManifestRaw.length === fwManifestSize, "Missing or truncated firmware/manifest.json");
  const fwManifestBytes = fwManifestRaw.slice();
  check(sha256Hex(fwManifestBytes) === firmwareManifestSha256, "firmware/manifest.json SHA-256 mismatch");

  const fwObjInner = asObject(strictJson(decoder.decode(fwManifestBytes)), "Invalid firmware/manifest.json");
  checkFields(
    fwObjInner,
    ["schema", "target", "target_layout_sha256", "components"],
    ["release", "minimum_recovery_version"],
  );
  check(fwObjInner.schema === "esp-iris-system-update/0.2", "Unsupported firmware manifest schema");
  check(
    typeof fwObjInner.release === "string" && fwObjInner.release.length > 0 && fwObjInner.release.length <= 64,
    "IDEA release requires firmware release version",
  );
  const release = fwObjInner.release;
  let minimumRecoveryVersion: string | undefined;
  if (fwObjInner.minimum_recovery_version !== undefined) {
    check(
      typeof fwObjInner.minimum_recovery_version === "string" &&
        fwObjInner.minimum_recovery_version.length > 0 &&
        fwObjInner.minimum_recovery_version.length <= 64,
      "Invalid minimum_recovery_version",
    );
    minimumRecoveryVersion = fwObjInner.minimum_recovery_version;
  }
  const targetObj = asObject(fwObjInner.target, "Invalid firmware target");
  checkFields(targetObj, ["chip_id", "flash_size"]);
  const chipId = checkUint(targetObj.chip_id, 65535);
  const flashSize = checkPositiveInt(targetObj.flash_size, MAX_PACKAGE_BYTES);
  check(chipId === 32 && flashSize % 4096 === 0, "Unsupported IDEA target chip or flash size");
  const targetLayoutSha256 = checkSha256(fwObjInner.target_layout_sha256);

  check(
    Array.isArray(fwObjInner.components) && fwObjInner.components.length >= 2 && fwObjInner.components.length <= 8,
    "Incompatible IDEA firmware component count",
  );

  const storedFiles = new Map<string, Uint8Array>();
  let totalBytes = rootBytes.length + fwManifestBytes.length;
  let totalFiles = 1; // firmware/manifest.json

  const seenIds = new Set<number>();
  const seenFilenames = new Set<string>();
  const components: BundleComponent[] = [];
  let appCount = 0;

  for (let i = 0; i < fwObjInner.components.length; i++) {
    const c = asObject(fwObjInner.components[i], "Invalid firmware component");
    checkFields(c, ["id", "kind", "target_offset", "size", "sha256", "file"], ["flags"]);
    const id = checkPositiveInt(c.id, 255);
    check(!seenIds.has(id), "Duplicate firmware component ID");
    seenIds.add(id);

    const kind = c.kind as keyof typeof ComponentKind;
    check(typeof kind === "string" && Object.hasOwn(ComponentKind, kind), "Invalid component kind");
    const flags = checkUint(c.flags ?? 0, 65535);
    check(flags === 0, "IDEA firmware components must have flags=0");
    const targetOffset = checkUint(c.target_offset, 0xffffffff);
    const size = checkPositiveInt(c.size, 16 * 1024 * 1024);
    const expectedHash = checkSha256(c.sha256);
    check(targetOffset % 4096 === 0 && targetOffset + size <= flashSize, "Invalid component flash region");

    if (i === 0) {
      check(
        kind === "partition_table" && targetOffset === 0x8000 && size === 4096 && expectedHash === targetLayoutSha256,
        "Component 0 must be the target partition table at 0x8000",
      );
    } else if (kind === "application") {
      appCount++;
      check(appCount === 1 && targetOffset === 0x210000, "IDEA requires one application at 0x210000");
    } else {
      check(kind === "data" && targetOffset >= 0x210000, "Unsupported IDEA component kind or offset");
    }

    const filename = checkFilename(c.file);
    check(!seenFilenames.has(filename), "Duplicate firmware component filename");
    seenFilenames.add(filename);

    const relPath = `firmware/${filename}`;
    const raw = lookupFile(input.files, relPath);
    check(raw && raw.length === size, `Missing or truncated component ${relPath}`);
    const bytes = raw.slice();
    check(sha256Hex(bytes) === expectedHash, `SHA-256 mismatch for ${relPath}`);

    const firmware = kind === "application" ? inspectFirmware(bytes) : undefined;
    if (firmware) {
      check(firmware.chipId === chipId && firmware.projectName.length > 0, "Invalid application firmware image");
    }
    storedFiles.set(relPath, bytes);
    totalBytes += size;
    totalFiles++;
    check(totalFiles < MAX_PACKAGE_FILES && totalBytes <= MAX_PACKAGE_BYTES, "IDEA package exceeds device limits");

    const comp: BundleComponent = { id, kind, flags, targetOffset, size, sha256: expectedHash, filename, firmware };
    if (comp.firmware) Object.freeze(comp.firmware);
    Object.freeze(comp);
    components.push(comp);
  }
  check(appCount === 1, "IDEA requires an application component");

  const sorted = [...components].sort((a, b) => a.targetOffset - b.targetOffset);
  for (let i = 1; i < sorted.length; i++) {
    check(
      sorted[i]!.targetOffset >= sorted[i - 1]!.targetOffset + sorted[i - 1]!.size,
      "Overlapping firmware components",
    );
  }

  const deviceObj = asObject(rootObj.device, "Missing device presentation section");
  check(deviceObj.profile === "esp-mosaico/v2", "Unsupported device profile");
  const defaultLocale = deviceObj.default_locale === "en" ? "en" : "zh-CN";
  check(Array.isArray(deviceObj.presentations), "Invalid device presentations");

  const seenLocales = new Set<string>();
  const displayFiles: IdeaReleaseFile[] = [];

  for (const viewRaw of deviceObj.presentations) {
    const view = asObject(viewRaw, "Invalid presentation entry");
    const displayRef = asObject(view.display, "Missing display descriptor");
    const displayPath = checkPackagePath(displayRef.path);
    let locale: "zh-CN" | "en" | undefined;
    if (displayPath === "device/zh-CN/display.json") locale = "zh-CN";
    else if (displayPath === "device/en/display.json") locale = "en";
    else continue;

    check(!seenLocales.has(locale), `Duplicate ${locale} presentation`);
    seenLocales.add(locale);

    const displaySize = checkPositiveInt(displayRef.size, MAX_DISPLAY_BYTES);
    const displaySha = checkSha256(displayRef.sha256);
    check(
      Array.isArray(view.assets) && view.assets.length >= 1 && view.assets.length <= 8,
      `Invalid ${locale} asset count`,
    );

    let localeBytes = displaySize;
    const prefix = `device/${locale}/`;
    const localeRefs: IdeaReleaseFile[] = [{ path: displayPath, size: displaySize, sha256: displaySha }];

    for (const assetRaw of view.assets) {
      const assetRef = asObject(assetRaw, "Invalid display asset reference");
      const assetPath = checkPackagePath(assetRef.path);
      check(assetPath.startsWith(prefix), `Invalid asset path ${assetPath}`);
      checkFilename(assetPath.slice(prefix.length));
      const assetSize = checkPositiveInt(assetRef.size, MAX_LOCALE_ASSET_BYTES);
      const assetSha = checkSha256(assetRef.sha256);
      localeBytes += assetSize;
      check(localeBytes <= MAX_LOCALE_ASSET_BYTES, `${locale} resources exceed 1 MiB`);
      localeRefs.push({ path: assetPath, size: assetSize, sha256: assetSha });
    }

    for (const ref of localeRefs) {
      check(!storedFiles.has(ref.path), `Duplicate file declaration: ${ref.path}`);
      const raw = lookupFile(input.files, ref.path);
      check(raw && raw.length === ref.size, `Missing or truncated file ${ref.path}`);
      const bytes = raw.slice();
      check(sha256Hex(bytes) === ref.sha256, `SHA-256 mismatch for ${ref.path}`);
      storedFiles.set(ref.path, bytes);
      totalBytes += ref.size;
      totalFiles++;
      check(totalFiles < MAX_PACKAGE_FILES && totalBytes <= MAX_PACKAGE_BYTES, "IDEA package exceeds device limits");
      Object.freeze(ref);
      displayFiles.push(ref);
    }
  }
  check(seenLocales.has("zh-CN") && seenLocales.has("en"), "IDEA release requires both zh-CN and en presentations");

  Object.freeze(components);
  Object.freeze(displayFiles);
  const pkg: IdeaReleasePackage = Object.freeze({
    code,
    applicationId,
    releaseId,
    author,
    defaultLocale,
    chipId,
    flashSize,
    targetLayoutSha256,
    release,
    minimumRecoveryVersion,
    rootManifestSha256,
    firmwareManifestSha256,
    signature,
    signatureVerified,
    components,
    displayFiles,
    totalBytes,
  });

  verifiedReleases.set(pkg, {
    rootManifest: rootBytes,
    signature: sigBytes,
    firmwareManifest: fwManifestBytes,
    files: storedFiles,
  });

  return pkg;
}
