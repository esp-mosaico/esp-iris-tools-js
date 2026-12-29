import { check } from "../errors";
import { advances } from "../protocol/frame";
import type { MediaChunk, MediaDescription } from "../services/media";

/** Iris media pixel and audio encoding format identifiers. */
export const MediaFormat = { RGB565: 1, RGB888: 2, JPEG: 3, PNG: 4, PCM_S16LE: 0x100, OPUS: 0x101 } as const;
/** Complete assembled image frame yielded by `MediaService.frames()` or `MediaFrameAssembler.push()`. */
export interface MediaFrame extends MediaChunk {
  description: MediaDescription;
}

/** Reassembles ordered scanline tiles. Incomplete frames are discarded on gaps or replacement. */
export class MediaFrameAssembler {
  discardedFrames = 0;
  private current?: {
    id: number;
    stream: number;
    nextY: number;
    description: MediaDescription;
    bytes: Uint8Array;
    dropped: number;
  };
  private previousSequence?: number;
  private previousStream?: number;
  private completed?: { stream: number; id: number };
  constructor(readonly maxFrameBytes = 16 * 1024 * 1024) {
    check(
      Number.isSafeInteger(maxFrameBytes) && maxFrameBytes > 0 && maxFrameBytes <= 64 * 1024 * 1024,
      "Invalid media frame budget",
    );
  }
  reset(): void {
    if (this.current) this.discardedFrames++;
    this.current = undefined;
    this.previousSequence = undefined;
    this.previousStream = undefined;
    this.completed = undefined;
  }
  private discard(): void {
    if (this.current) this.discardedFrames++;
    this.current = undefined;
  }
  push(chunk: MediaChunk): MediaFrame | undefined {
    const tile = chunk.description;
    if (this.previousStream !== undefined && chunk.streamId !== this.previousStream) this.reset();
    if (chunk.sequence !== undefined && this.previousSequence !== undefined) {
      if (!advances(chunk.sequence, this.previousSequence)) return undefined;
      if ((chunk.sequence - this.previousSequence) >>> 0 !== 1) this.discard();
    }
    this.previousSequence = chunk.sequence;
    this.previousStream = chunk.streamId;
    if (tile.format === MediaFormat.JPEG || tile.format === MediaFormat.PNG) {
      this.discard();
      check(chunk.bytes.length > 0 && chunk.bytes.length <= this.maxFrameBytes, "Encoded frame exceeds budget");
      // Encoded push providers submit one complete image per DATA record in ESP-Iris (wire v2).
      return { ...chunk, description: { ...tile }, bytes: chunk.bytes.slice() };
    }
    check(tile.format === MediaFormat.RGB565 || tile.format === MediaFormat.RGB888, "Unsupported image stream format");
    const advertised = chunk.frameDescription;
    const full = advertised && advertised.width > 0 && advertised.height > 0 ? advertised : tile;
    const bpp = full.format === MediaFormat.RGB565 ? 2 : 3;
    const stride = full.stride || full.width * bpp;
    check(
      full.width > 0 && full.height > 0 && stride >= full.width * bpp && stride * full.height <= this.maxFrameBytes,
      "Invalid full-frame dimensions",
    );
    check(
      tile.format === full.format &&
        tile.x === full.x &&
        tile.width === full.width &&
        (tile.stride || tile.width * bpp) === stride &&
        tile.height > 0 &&
        tile.y >= full.y &&
        tile.y + tile.height <= full.y + full.height &&
        chunk.bytes.length === stride * tile.height,
      "Tile does not match the negotiated frame",
    );
    if (this.completed?.stream === chunk.streamId && this.completed.id === chunk.frameId) return undefined;
    if (tile.y === full.y) {
      this.discard();
      this.current = {
        id: chunk.frameId,
        stream: chunk.streamId,
        nextY: full.y,
        description: { ...full, stride },
        bytes: new Uint8Array(stride * full.height),
        dropped: chunk.dropped,
      };
    }
    const frame = this.current;
    if (!frame) return undefined;
    check(
      frame.description.x === full.x &&
        frame.description.y === full.y &&
        frame.description.width === full.width &&
        frame.description.height === full.height &&
        frame.description.format === full.format &&
        frame.description.stride === stride,
      "Frame geometry changed while assembling tiles",
    );
    if (frame.id !== chunk.frameId || frame.nextY !== tile.y || frame.dropped !== chunk.dropped) {
      this.discard();
      return undefined;
    }
    frame.bytes.set(chunk.bytes, (tile.y - full.y) * stride);
    frame.nextY += tile.height;
    if (frame.nextY !== full.y + full.height) return undefined;
    this.current = undefined;
    this.completed = { stream: chunk.streamId, id: chunk.frameId };
    return { ...chunk, description: frame.description, bytes: frame.bytes };
  }
}
