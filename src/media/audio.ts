import { abortable, delay, Mutex } from "../async";
import { check, IrisError, throwIfAborted } from "../errors";
import { view } from "../protocol/bytes";
import { advances } from "../protocol/frame";
import type { MediaChunk } from "../services/media";
import { MediaFormat } from "./frames";

/** Decodes interleaved little-endian 16-bit PCM bytes into planar `Float32Array` channels. */
export function decodePcm16(chunk: Pick<MediaChunk, "description" | "bytes">) {
  const d = chunk.description,
    sampleRate = d.width,
    channels = d.height;
  check(
    d.format === MediaFormat.PCM_S16LE && sampleRate >= 8000 && sampleRate <= 65535 && channels >= 1 && channels <= 8,
    "Invalid PCM description",
  );
  const stride = d.stride || channels * 2;
  check(
    stride === channels * 2 && chunk.bytes.length > 0 && chunk.bytes.length % stride === 0,
    "PCM must contain complete interleaved sample frames",
  );
  check(chunk.bytes.length <= 16 * 1024 * 1024, "PCM block exceeds byte budget");
  const frames = chunk.bytes.length / stride;
  const samples = Array.from({ length: channels }, () => new Float32Array(frames)),
    input = view(chunk.bytes);
  for (let i = 0; i < frames; i++)
    for (let channel = 0; channel < channels; channel++)
      samples[channel]![i] = input.getInt16(i * stride + channel * 2, true) / 32768;
  return { sampleRate, channels, frames, samples };
}

/** Configuration options for `MediaAudioPlayer`. */
export interface AudioPlayerOptions {
  context?: AudioContext;
  maxBufferedSeconds?: number;
}
/** Bounded Web Audio playback. Call start() directly from a user gesture. */
export class MediaAudioPlayer {
  private context?: AudioContext;
  private ownsContext: boolean;
  private nextTime = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private decoder?: AudioDecoder;
  private decoderKey?: string;
  private decoded: AudioData[] = [];
  private decoderError?: Error;
  private last?: { stream: number; frame: number; sequence?: number; dropped: number };
  private lifetime = new AbortController();
  private writing = new Mutex();
  readonly maxBufferedSeconds: number;
  constructor(options: AudioPlayerOptions = {}) {
    this.context = options.context;
    this.ownsContext = !options.context;
    this.maxBufferedSeconds = options.maxBufferedSeconds ?? 0.5;
    check(this.maxBufferedSeconds >= 0.05 && this.maxBufferedSeconds <= 5, "Invalid audio buffer duration");
  }
  /** Currently queued audio playback duration in seconds. */
  get bufferedSeconds(): number {
    return this.context ? Math.max(0, this.nextTime - this.context.currentTime) : 0;
  }
  /** Initializes or resumes the underlying `AudioContext`; must be called from a user gesture. */
  async start(): Promise<void> {
    throwIfAborted(this.lifetime.signal);
    this.context ??= new AudioContext();
    await this.context.resume();
  }
  private clearAudio(): void {
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        /* Already stopped. */
      }
      source.disconnect();
    }
    this.sources.clear();
    this.nextTime = this.context?.currentTime ?? 0;
    for (const item of this.decoded) item.close();
    this.decoded = [];
  }
  private resetCodec(): void {
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    this.decoder = undefined;
    this.decoderKey = undefined;
    this.decoderError = undefined;
  }
  /** Decodes and schedules a `PCM_S16LE` or raw `OPUS` audio chunk for playback. */
  async write(chunk: MediaChunk, signal?: AbortSignal): Promise<void> {
    // Link cancellation to close without requiring AbortSignal.any support.
    const scope = new AbortController(),
      abort = () => scope.abort(signal?.aborted ? signal.reason : this.lifetime.signal.reason);
    throwIfAborted(signal);
    throwIfAborted(this.lifetime.signal);
    signal?.addEventListener("abort", abort, { once: true });
    this.lifetime.signal.addEventListener("abort", abort, { once: true });
    try {
      await this.writing.run(() => this.playChunk(chunk, scope.signal), scope.signal);
    } finally {
      signal?.removeEventListener("abort", abort);
      this.lifetime.signal.removeEventListener("abort", abort);
    }
  }
  private async schedule(samples: Float32Array[], sampleRate: number, signal: AbortSignal): Promise<void> {
    const context = this.context!;
    check(context.state === "running", "Resume audio playback from a user gesture");
    const frames = samples[0]?.length ?? 0;
    check(samples.length > 0 && frames > 0 && samples.every(s => s.length === frames), "Invalid decoded audio block");
    const limit = Math.max(1, Math.floor(sampleRate * Math.min(0.1, this.maxBufferedSeconds / 2)));
    for (let offset = 0; offset < frames; offset += limit) {
      const count = Math.min(limit, frames - offset),
        duration = count / sampleRate;
      while (this.bufferedSeconds + duration > this.maxBufferedSeconds || this.sources.size >= 128) {
        throwIfAborted(signal);
        check(context.state === "running", "Audio context was suspended");
        await delay(10, signal);
      }
      throwIfAborted(signal);
      const buffer = context.createBuffer(samples.length, count, sampleRate);
      for (let channel = 0; channel < samples.length; channel++)
        buffer.copyToChannel(samples[channel]!.slice(offset, offset + count), channel);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => {
        this.sources.delete(source);
        source.disconnect();
      };
      const when = Math.max(this.nextTime, context.currentTime + 0.005);
      this.sources.add(source);
      source.start(when);
      this.nextTime = when + duration;
    }
  }
  private async playChunk(chunk: MediaChunk, signal: AbortSignal): Promise<void> {
    check(this.context?.state === "running", "Call audio.start() from a user gesture first");
    const previous = this.last;
    if (previous && previous.stream === chunk.streamId && !advances(chunk.frameId, previous.frame)) return;
    const discontinuity =
      previous &&
      (previous.stream !== chunk.streamId ||
        chunk.dropped !== previous.dropped ||
        (chunk.sequence !== undefined &&
          previous.sequence !== undefined &&
          (chunk.sequence - previous.sequence) >>> 0 !== 1));
    if (discontinuity) {
      this.clearAudio();
      this.resetCodec();
    }
    this.last = { stream: chunk.streamId, frame: chunk.frameId, sequence: chunk.sequence, dropped: chunk.dropped };
    if (chunk.description.format === MediaFormat.PCM_S16LE) {
      this.resetCodec();
      const pcm = decodePcm16(chunk);
      await this.schedule(pcm.samples, pcm.sampleRate, signal);
      return;
    }
    check(chunk.description.format === MediaFormat.OPUS, "Unsupported audio format");
    if (typeof AudioDecoder === "undefined")
      throw new IrisError("NOT_SUPPORTED", "This browser does not provide an Opus decoder");
    const sampleRate = chunk.description.width,
      channels = chunk.description.height;
    check(
      sampleRate >= 8000 &&
        sampleRate <= 65535 &&
        channels >= 1 &&
        channels <= 2 &&
        chunk.bytes.length > 0 &&
        chunk.bytes.length <= 65536,
      "Invalid Opus packet description",
    );
    const key = `${sampleRate}/${channels}`;
    if (this.decoderKey !== key) {
      this.resetCodec();
      const config: AudioDecoderConfig = { codec: "opus", sampleRate, numberOfChannels: channels };
      check((await AudioDecoder.isConfigSupported(config)).supported, "Opus configuration unsupported");
      throwIfAborted(signal);
      this.decoder = new AudioDecoder({
        output: data => {
          if (this.decoded.length >= 8 || data.numberOfFrames > 5760 || data.numberOfChannels > 2) {
            data.close();
            this.decoderError = new Error("Opus output exceeds budget");
          } else this.decoded.push(data);
        },
        error: error => {
          this.decoderError = error;
        },
      });
      this.decoder.configure(config);
      this.decoderKey = key;
    }
    // One Iris DATA is one raw Opus packet; container formats must be demuxed by the producer.
    const timestamp = Number(chunk.monotonicUs);
    check(Number.isSafeInteger(timestamp), "Audio timestamp exceeds WebCodecs range");
    const decoder = this.decoder!;
    try {
      decoder.decode(new EncodedAudioChunk({ type: "key", timestamp, data: chunk.bytes.slice().buffer }));
      await abortable(decoder.flush(), 5000, signal);
      if (this.decoderError) throw this.decoderError;
      while (this.decoded.length) {
        const data = this.decoded.shift()!;
        try {
          const samples = Array.from({ length: data.numberOfChannels }, (_, index) => {
            const plane = new Float32Array(data.numberOfFrames);
            data.copyTo(plane, { planeIndex: index, format: "f32-planar" });
            return plane;
          });
          await this.schedule(samples, data.sampleRate, signal);
        } finally {
          data.close();
        }
      }
    } catch (error) {
      this.clearAudio();
      this.resetCodec();
      throw error;
    }
  }
  /** Stops scheduled audio sources, closes any Opus decoder, and closes an owned `AudioContext`. */
  async close(): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort(new DOMException("Audio player closed", "AbortError"));
    this.clearAudio();
    this.resetCodec();
    if (this.ownsContext && this.context && this.context.state !== "closed") await this.context.close();
  }
}
