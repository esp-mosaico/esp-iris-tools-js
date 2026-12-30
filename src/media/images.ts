import { check } from "../errors";
import { view } from "../protocol/bytes";
import type { MediaDescription } from "../services/media";
import { MediaFormat } from "./frames";

/** Image payload paired with its negotiated `MediaDescription`. */
export interface ImageFrame {
  description: MediaDescription;
  bytes: Uint8Array;
}
/** Options limiting maximum decoded image pixel dimensions. */
export interface ImageDecodeOptions {
  maxPixels?: number;
}
function bounds(width: number, height: number, options: ImageDecodeOptions): void {
  const max = options.maxPixels ?? 4 * 1024 * 1024;
  check(Number.isSafeInteger(max) && max > 0 && max <= 16 * 1024 * 1024, "Invalid image pixel budget");
  check(
    Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 && width * height <= max,
    "Decoded image exceeds pixel budget",
  );
}
/** Converts little-endian RGB565 or RGB888 image bytes (with optional stride) into RGBA pixel data. */
export function rawImageToRgba(frame: ImageFrame, options: ImageDecodeOptions = {}) {
  const { width, height, format } = frame.description;
  bounds(width, height, options);
  check(format === MediaFormat.RGB565 || format === MediaFormat.RGB888, "Expected raw RGB565 or RGB888");
  const bpp = format === MediaFormat.RGB565 ? 2 : 3;
  const stride = frame.description.stride || width * bpp;
  check(stride >= width * bpp && frame.bytes.length === stride * height, "Raw image stride/size mismatch");
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source = y * stride + x * bpp,
        out = (y * width + x) * 4;
      if (format === MediaFormat.RGB565) {
        const v = frame.bytes[source]! | (frame.bytes[source + 1]! << 8);
        const r = (v >>> 11) & 31,
          g = (v >>> 5) & 63,
          b = v & 31;
        pixels[out] = (r << 3) | (r >>> 2);
        pixels[out + 1] = (g << 2) | (g >>> 4);
        pixels[out + 2] = (b << 3) | (b >>> 2);
      } else pixels.set(frame.bytes.subarray(source, source + 3), out);
      pixels[out + 3] = 255;
    }
  }
  return { width, height, pixels };
}
/** Inspect dimensions before asking the browser to allocate a decoded bitmap. */
export function encodedImageInfo(frame: ImageFrame, options: ImageDecodeOptions = {}) {
  const bytes = frame.bytes,
    format = frame.description.format;
  check(bytes.length > 0 && bytes.length <= 16 * 1024 * 1024, "Encoded image exceeds byte budget");
  let width = 0,
    height = 0,
    mime: string;
  if (format === MediaFormat.PNG) {
    check(
      bytes.length >= 33 &&
        [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b) &&
        view(bytes).getUint32(8) === 13 &&
        view(bytes).getUint32(12) === 0x49484452,
      "Invalid PNG header",
    );
    width = view(bytes).getUint32(16);
    height = view(bytes).getUint32(20);
    mime = "image/png";
  } else {
    check(format === MediaFormat.JPEG && bytes[0] === 255 && bytes[1] === 216, "Invalid JPEG header");
    mime = "image/jpeg";
    const sof = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    let at = 2;
    while (at < bytes.length) {
      check(bytes[at++] === 255, "Invalid JPEG marker");
      while (bytes[at] === 255) at++;
      const marker = bytes[at++]!;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      check(at + 2 <= bytes.length, "Truncated JPEG segment");
      const length = view(bytes).getUint16(at);
      check(length >= 2 && at + length <= bytes.length, "Invalid JPEG segment size");
      if (sof.has(marker)) {
        check(length >= 8, "Short JPEG frame header");
        height = view(bytes).getUint16(at + 3);
        width = view(bytes).getUint16(at + 5);
        break;
      }
      at += length;
    }
  }
  bounds(width, height, options);
  const d = frame.description;
  if (d.width > 0) check(width === d.width, "Encoded image width mismatch");
  if (d.height > 0) check(height === d.height, "Encoded image height mismatch");
  return { width, height, mime };
}
function canvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c;
}
function context(c: HTMLCanvasElement | OffscreenCanvas): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D {
  const result = c.getContext("2d");
  check(result, "Canvas 2D unavailable");
  return result as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}
/** Decodes a raw or encoded (`PNG`/`JPEG`) `ImageFrame` into browser `ImageData`. */
export async function decodeImage(frame: ImageFrame, options: ImageDecodeOptions = {}): Promise<ImageData> {
  if (frame.description.format === MediaFormat.RGB565 || frame.description.format === MediaFormat.RGB888) {
    const result = rawImageToRgba(frame, options);
    return new ImageData(result.pixels, result.width, result.height);
  }
  const info = encodedImageInfo(frame, options);
  const bitmap = await createImageBitmap(new Blob([frame.bytes.slice().buffer], { type: info.mime }));
  try {
    check(bitmap.width === info.width && bitmap.height === info.height, "Browser decoded unexpected dimensions");
    const c = canvas(info.width, info.height),
      ctx = context(c);
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, info.width, info.height);
  } finally {
    bitmap.close();
  }
}
/** Decodes `frame` and draws it onto a target `HTMLCanvasElement` or `OffscreenCanvas`. */
export async function drawImageFrame(
  target: HTMLCanvasElement | OffscreenCanvas,
  frame: ImageFrame,
  options: ImageDecodeOptions = {},
): Promise<void> {
  const image = await decodeImage(frame, options);
  target.width = image.width;
  target.height = image.height;
  context(target).putImageData(image, 0, 0);
}
/** Encodes an `ImageFrame` as a `image/png` `Blob`. */
export async function imageToPng(frame: ImageFrame, options: ImageDecodeOptions = {}): Promise<Blob> {
  const image = await decodeImage(frame, options),
    c = canvas(image.width, image.height);
  context(c).putImageData(image, 0, 0);
  if (typeof OffscreenCanvas !== "undefined" && c instanceof OffscreenCanvas)
    return c.convertToBlob({ type: "image/png" });
  return new Promise((resolve, reject) =>
    (c as HTMLCanvasElement).toBlob(
      blob => (blob ? resolve(blob) : reject(new Error("PNG encoding failed"))),
      "image/png",
    ),
  );
}
