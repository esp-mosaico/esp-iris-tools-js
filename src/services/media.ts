import { abortable } from "../async";
import { check, IrisError, throwIfAborted } from "../errors";
import { Reader, Writer } from "../protocol/bytes";
import { Capability, Channel, MediaType as M } from "../protocol/constants";
import { crc32, type Frame } from "../protocol/frame";
import type { RequestOptions } from "../session/session";
import { dataSessionProvider, type DataSessionProvider, type SessionProvider } from "./control";
import { MediaFrameAssembler, type MediaFrame } from "../media/frames";
/** Image or audio format geometry negotiated on media channels. */
export interface MediaDescription {
  x: number;
  y: number;
  width: number;
  height: number;
  stride: number;
  format: number;
  quality: number;
}
/** Single media chunk yielded by `MediaService.mirror()`. */
export interface MediaChunk {
  streamId: number;
  frameId: number;
  monotonicUs: bigint;
  dropped: number;
  flags: number;
  description: MediaDescription;
  bytes: Uint8Array;
  sequence?: number;
  frameDescription?: MediaDescription;
}
/** Options for starting a continuous media mirror stream. */
export interface MirrorOptions extends RequestOptions {
  fps?: number;
  onOpen?: (description: MediaDescription, streamId: number) => void;
}
function encodeDescription(d: Partial<MediaDescription>): Uint8Array {
  return new Writer()
    .u16(d.x ?? 0)
    .u16(d.y ?? 0)
    .u16(d.width ?? 0)
    .u16(d.height ?? 0)
    .u32(d.stride ?? 0)
    .u16(d.format ?? 1)
    .u16(d.quality ?? 0)
    .finish();
}
function description(r: Reader): MediaDescription {
  return {
    x: r.u16(),
    y: r.u16(),
    width: r.u16(),
    height: r.u16(),
    stride: r.u32(),
    format: r.u16(),
    quality: r.u16(),
  };
}
/** Screenshot capture and credit-managed screen, image, and audio streaming service. */
export class MediaService {
  private active = new Set<number>();
  constructor(
    private readonly getSession: SessionProvider,
    private readonly acquireData: DataSessionProvider = dataSessionProvider(getSession),
  ) {}
  /** Captures a single screenshot with CRC32 verification; stops if a screen mirror is active. */
  async screenshot(
    requested: Partial<MediaDescription> = {},
    options: RequestOptions & { maxBytes?: number; path?: "auto" | "control" | "data" } = {},
  ) {
    check(!this.active.has(Channel.SCREEN), "Stop the active screen mirror before taking a snapshot");
    let s, release: () => void;
    if (options.path === "data") ({ session: s, release } = await this.acquireData(Capability.SCREEN, options));
    else {
      if (options.path === "control") s = this.getSession("control", Capability.SCREEN);
      else {
        try {
          s = this.getSession("data", Capability.SCREEN);
        } catch {
          s = this.getSession("control", Capability.SCREEN);
        }
      }
      release = s.holdWireMode();
    }
    try {
      const opened = await s.request(Channel.SCREEN, M.OPEN, encodeDescription(requested), options);
      const id = opened.streamId;
      try {
        check(opened.type === M.OPENED && id > 0, "Invalid screen OPEN response");
        const r = new Reader(opened.payload),
          actual = description(r),
          total = r.u32();
        r.end();
        check(
          total > 0 && total <= Math.min(options.maxBytes ?? 16 * 1024 * 1024, 16 * 1024 * 1024),
          "Screenshot exceeds size limit",
        );
        const bytes = new Uint8Array(total);
        let offset = 0;
        const deadline = performance.now() + 600000;
        while (offset < total) {
          check(performance.now() < deadline, "Screenshot deadline exceeded");
          const max = Math.min(total - offset, s.info!.maxPayload - 64, s.wireMode === "console" ? 768 : 65535);
          check(max > 0, "Insufficient frame capacity");
          const f = await s.request(Channel.SCREEN, M.READ, new Writer().u32(offset).u16(max).u16(0).finish(), {
            ...options,
            streamId: id,
            readOnly: true,
          });
          check(f.type === M.DATA && f.streamId === id, "Unexpected screenshot DATA");
          const part = new Reader(f.payload);
          check(part.u32() === offset && part.u32() === total, "Screenshot offset mismatch");
          const finished = !!(f.flags & 16);
          const chunk = part.take(f.payload.length - 8 - (finished ? 4 : 0));
          check(
            chunk.length > 0 &&
              chunk.length <= max &&
              offset + chunk.length <= total &&
              finished === (offset + chunk.length === total),
            "Invalid screenshot chunk",
          );
          bytes.set(chunk, offset);
          offset += chunk.length;
          if (finished) check(part.u32() === crc32(bytes), "Screenshot CRC mismatch");
          part.end();
        }
        return { description: actual, bytes };
      } finally {
        if (id) await s.request(Channel.SCREEN, M.CLOSE, undefined, { streamId: id, timeoutMs: 2000 }).catch(() => {});
      }
    } finally {
      release();
    }
  }
  /** Chunks retain protocol frame boundaries/flags; grant credit only as the consumer advances. */
  async *mirror(
    channel: number = Channel.SCREEN,
    requested: Partial<MediaDescription> = {},
    options: MirrorOptions = {},
  ): AsyncGenerator<MediaChunk> {
    check([Channel.SCREEN, Channel.IMAGE, Channel.AUDIO].includes(channel as 3), "Invalid media channel");
    check(!this.active.has(channel), "Media channel already streaming");
    this.active.add(channel);
    let stop: (() => Promise<void>) | undefined, release: (() => void) | undefined;
    try {
      const cap =
        channel === Channel.SCREEN
          ? Capability.SCREEN
          : channel === Channel.IMAGE
            ? Capability.IMAGE
            : Capability.AUDIO;
      const fps = options.fps ?? 5;
      check(fps >= 1 && fps <= 60, "Invalid mirror FPS");
      const lease = await this.acquireData(cap | Capability.MIRROR, options),
        s = lease.session;
      release = lease.release;
      const f = await s.request(
        channel,
        M.MIRROR_START,
        new Writer().bytes(encodeDescription(requested)).u16(fps).u16(0).finish(),
        options,
      );
      check(f.type === M.MIRROR_STATE && f.streamId > 0, "Invalid mirror start response");
      // Cleanup is installed before parsing the response or calling application code.
      stop = async () => {
        await s.request(channel, M.MIRROR_STOP, undefined, { streamId: f.streamId, timeoutMs: 2000 }).catch(() => {});
      };
      const frameDescription = description(new Reader(f.payload));
      const queue: Frame[] = [];
      let queued = 0,
        consumed = 0,
        failure: unknown,
        wake: (() => void) | undefined;
      const offFrame = s.on("frame", frame => {
        if (frame.channel !== channel || frame.type !== M.DATA || frame.streamId !== f.streamId) return;
        queued += frame.payload.length;
        if (queued > 256 * 1024) failure = new IrisError("BUFFER_LIMIT", "Media exceeded the receive budget");
        else queue.push(frame);
        wake?.();
      });
      const offClosed = s.on("closed", error => {
        failure = error;
        wake?.();
      });
      stop = async () => {
        offFrame();
        offClosed();
        await s.request(channel, M.MIRROR_STOP, undefined, { streamId: f.streamId, timeoutMs: 2000 }).catch(() => {});
      };
      options.onOpen?.({ ...frameDescription }, f.streamId);
      await s.credit(channel, 128 * 1024, f.streamId);
      while (true) {
        throwIfAborted(options.signal);
        if (failure) throw failure;
        if (!queue.length) {
          await abortable(
            new Promise<void>(resolve => {
              wake = resolve;
            }),
            options.timeoutMs ?? 30000,
            options.signal,
          );
          wake = undefined;
          continue;
        }
        const frame = queue.shift()!;
        queued -= frame.payload.length;
        const r = new Reader(frame.payload),
          monotonicUs = r.u64(),
          frameId = r.u32(),
          dropped = r.u32(),
          flags = r.u16(),
          size = r.u16();
        const actual = description(r),
          bytes = r.take(size);
        r.end();
        yield {
          streamId: frame.streamId,
          frameId,
          monotonicUs,
          dropped,
          flags,
          description: actual,
          bytes,
          sequence: frame.sequence,
          frameDescription,
        };
        consumed += frame.payload.length;
        if (consumed >= 64 * 1024) {
          await s.credit(channel, consumed, f.streamId);
          consumed = 0;
        }
      }
    } finally {
      try {
        await stop?.();
      } finally {
        release?.();
        this.active.delete(channel);
      }
    }
  }
  /** Streams and reassembles complete `SCREEN` or `IMAGE` frames from `mirror()` chunks. */
  async *frames(
    channel: number = Channel.SCREEN,
    requested: Partial<MediaDescription> = {},
    options: MirrorOptions & { maxFrameBytes?: number } = {},
  ): AsyncGenerator<MediaFrame> {
    check(channel === Channel.SCREEN || channel === Channel.IMAGE, "Image frames require SCREEN or IMAGE channel");
    const assembler = new MediaFrameAssembler(options.maxFrameBytes);
    try {
      for await (const chunk of this.mirror(channel, requested, options)) {
        const frame = assembler.push(chunk);
        if (frame) yield frame;
      }
    } finally {
      assembler.reset();
    }
  }
}
