import { zipSync } from "fflate";
import { sha256 } from "@noble/hashes/sha2.js";
import { hex, utf8, view } from "../../src/protocol/bytes";
export function bundleFixture(change?: (manifest: any, members: Record<string, Uint8Array>) => void) {
  const image = new Uint8Array(256);
  image[0] = 0xe9;
  view(image).setUint16(12, 32, true);
  view(image).setUint32(32, 0xabcd5432, true);
  image.set(utf8.encode("1.2.3"), 48);
  image.set(utf8.encode("demo"), 80);
  image.fill(0x33, 176, 208);
  const manifest = {
    schema: "esp-iris-system-update/0.2",
    target: { chip_id: 32, flash_size: 16 * 1024 * 1024 },
    target_layout_sha256: "11".repeat(32),
    components: [
      {
        id: 1,
        kind: "application",
        target_offset: 0x200000,
        size: image.length,
        sha256: hex(sha256(image)),
        file: "app.bin",
      },
    ],
  };
  const members: Record<string, Uint8Array> = { "app.bin": image };
  change?.(manifest, members);
  members["manifest.json"] = utf8.encode(JSON.stringify(manifest));
  return { archive: zipSync(members), manifest, members, image };
}
