import { check } from "../errors";
import { hex, text, view } from "../protocol/bytes";
import type { FirmwareImage } from "./model";
/** Mapping from ESP image chip IDs to target names. */
export const CHIP_TARGETS: Readonly<Record<number, string>> = {
  0: "esp32",
  2: "esp32s2",
  5: "esp32c3",
  9: "esp32s3",
  12: "esp32c2",
  13: "esp32c6",
  16: "esp32h2",
  18: "esp32p4",
  20: "esp32c61",
  23: "esp32c5",
  25: "esp32h21",
  28: "esp32h4",
  32: "esp32s31",
};
/** Parses and validates an ESP application image header and descriptor metadata. */
export function inspectFirmware(image: Uint8Array): FirmwareImage {
  check(
    image.length >= 112 && image[0] === 0xe9 && view(image).getUint32(32, true) === 0xabcd5432,
    "Invalid ESP application image",
  );
  const chipId = view(image).getUint16(12, true);
  check(CHIP_TARGETS[chipId], "Unknown ESP chip ID");
  const cstring = (start: number, end: number) => text.decode(image.subarray(start, end)).split("\0")[0]!;
  const version = cstring(48, 80),
    projectName = cstring(80, 112);
  check(version && projectName, "Missing application identity");
  return { chipId, projectName, version, elfSha256: image.length >= 208 ? hex(image.subarray(176, 208)) : "" };
}
