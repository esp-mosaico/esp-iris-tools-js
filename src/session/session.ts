import { abortable, Emitter, Mutex, withSignal } from "../async";
import {
  check,
  DeviceError,
  hasControlChars,
  IrisError,
  OutcomeUnknownError,
  ProtocolError,
  throwIfAborted,
} from "../errors";
import { equal, Reader, utf8, Writer } from "../protocol/bytes";
import { Capability, Channel, ControlType as C, EventType, TlvTag, MAX_PAYLOAD } from "../protocol/constants";
import { decodeTlv, tlvBigInt } from "../protocol/tlv";
import { ConsoleDecoder, encodeRecord } from "../protocol/console";
import { advances, encodeFrame, FrameDecoder, type Frame } from "../protocol/frame";
import type { ByteTransport } from "../transport/types";
import { parseHello, type DeviceInfo, type LinkRole } from "./info";
/** Wire encoding state for a session (`"binary"` for data/WebUSB, `"console"` or transition states for CDC0). */
export type WireMode = "console" | "entering-data" | "binary" | "exiting-data";
/** Per-request timeout, cancellation, stream, and idempotency options. */
export interface RequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  streamId?: number;
  readOnly?: boolean;
}
/** Options configuring an `IrisSession` handshake and keepalive loop. */
export interface SessionOptions {
  role: LinkRole | "auto";
  ownerId: Uint8Array;
  timeoutMs?: number;
  keepaliveMs?: number;
  expectedDeviceId?: string;
  expectedBootId?: bigint;
  forbiddenSessionId?: number;
  validateHello?: (info: DeviceInfo) => void;
}
interface Pending {
  resolve(frame: Frame): void;
  reject(error: unknown): void;
  channel: number;
  type: number;
}
/** Events emitted by an individual `IrisSession`. */
export interface SessionEvents {
  state: "negotiating" | "ready" | "closed";
  wireModeChanged: WireMode;
  raw: { bytes: Uint8Array; offset: bigint; receivedAt: number };
  console: Uint8Array;
  frame: Frame;
  ready: DeviceInfo;
  closed: unknown;
}
/** Manages Iris handshake, owner binding, frame sequencing, flow-control credits, and wire-mode switching. */
export class IrisSession extends Emitter<SessionEvents> {
  info?: DeviceInfo;
  healthyBootId?: bigint;
  state: "negotiating" | "ready" | "closed" = "negotiating";
  private mode: WireMode;
  private switching?: Promise<void>;
  private switchAckAt = 0;
  private activeRequests = new Set<Promise<Frame>>();
  private holds = 0;
  private readonly owner: Uint8Array;
  private decoder: ConsoleDecoder | FrameDecoder;
  private detectedRole?: LinkRole;
  private detection?: { console: ConsoleDecoder; binary: FrameDecoder; chunks: Uint8Array[]; bytes: number };
  private probeStart?: ReturnType<typeof setTimeout>;
  private probeSent = false;
  private writing = new Mutex();
  private mutation = new Mutex();
  private pending = new Map<number, Pending>();
  private sequence = Array.from({ length: 10 }, () => 0);
  private received = new Map<number, number>();
  private requestId = 0;
  private started = false;
  private rawOffset = 0n;
  private reopenId?: number;
  private reopenRequested = false;
  private probe?: ReturnType<typeof setInterval>;
  private keepalive?: ReturnType<typeof setInterval>;
  private pingPending = false;
  private closing?: Promise<void>;
  private readyResolve!: (info: DeviceInfo) => void;
  private readyReject!: (error: unknown) => void;
  private readyPromise: Promise<DeviceInfo>;
  private logCredit = 0;
  private events: Frame[] = [];
  constructor(
    readonly transport: ByteTransport,
    readonly options: SessionOptions,
  ) {
    super();
    check(options.ownerId.length === 16 && options.ownerId.some(Boolean), "Invalid owner token");
    check(options.role === "control" || options.role === "data" || options.role === "auto", "Invalid link role");
    check(
      options.timeoutMs === undefined ||
        (Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 && options.timeoutMs <= 0x7fffffff),
      "Invalid handshake timeout",
    );
    check(
      options.keepaliveMs === undefined ||
        (Number.isFinite(options.keepaliveMs) && options.keepaliveMs > 0 && options.keepaliveMs <= 0x7fffffff),
      "Invalid keepalive interval",
    );
    this.owner = options.ownerId.slice();
    this.mode = options.role === "data" ? "binary" : "console";
    this.decoder = options.role === "control" ? new ConsoleDecoder() : new FrameDecoder();
    if (options.role === "auto")
      this.detection = { console: new ConsoleDecoder(), binary: new FrameDecoder(), chunks: [], bytes: 0 };
    this.readyPromise = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    void this.readyPromise.catch(() => {});
  }
  get role(): LinkRole {
    const role = this.options.role === "auto" ? this.detectedRole : this.options.role;
    check(role !== undefined, "Link role has not been identified");
    return role;
  }
  get wireMode(): WireMode {
    return this.mode;
  }
  private setWireMode(mode: WireMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.emit("wireModeChanged", mode);
  }
  /** Reserve the encoding across a complete operation, including yielded chunks. */
  holdWireMode(): () => void {
    this.holds++;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.holds--;
      }
    };
  }
  get ownerId(): Uint8Array {
    return this.owner.slice();
  }
  /** Bounded replay protects initial BOOT/HEALTHY events while the client attaches the session. */
  get recentEvents(): readonly Frame[] {
    return this.events.slice();
  }
  /** Performs the Iris `HELLO`/`HELLO_ACK`/`AUTH_RESULT` handshake and resolves with `DeviceInfo`. */
  async connect(signal?: AbortSignal): Promise<DeviceInfo> {
    throwIfAborted(signal);
    if (!this.started) {
      this.started = true;
      this.emit("state", "negotiating");
      void this.readLoop();
      const startProbe = () => {
        if (this.state === "closed" || this.detectedRole === "data") return;
        const probe = () => {
          if (this.state === "closed") return;
          this.probeSent = true;
          void this.writeBytes(utf8.encode("iris hello\n")).catch(error => this.close(error));
        };
        probe();
        this.probe = setInterval(probe, 2000);
      };
      if (this.options.role === "control") startProbe();
      // Give the data endpoint's unsolicited HELLO a chance to arrive first.
      else if (this.options.role === "auto") this.probeStart = setTimeout(startProbe, 250);
    }
    try {
      return await abortable(this.readyPromise, this.options.timeoutMs ?? 5000, signal);
    } catch (error) {
      await this.close(error);
      throw error;
    }
  }
  private async readLoop(): Promise<void> {
    try {
      while (this.state !== "closed") {
        const bytes = await this.transport.read();
        if (bytes === null) throw new IrisError("DISCONNECTED", "Transport disconnected");
        if (this.detection) {
          const detection = this.detection;
          detection.chunks.push(bytes.slice());
          detection.bytes += bytes.length;
          if (detection.bytes > 65536)
            throw new IrisError("BUFFER_LIMIT", "Port identification exceeded the receive budget");
          const candidates = [
            { role: "data" as const, frames: detection.binary.feed(bytes) },
            { role: "control" as const, frames: detection.console.feed(bytes) },
          ];
          const candidate = candidates.find(({ frames }) =>
            frames.some(
              item => !(item instanceof Uint8Array) && item.channel === Channel.CONTROL && item.type === C.HELLO,
            ),
          );
          if (!candidate) continue;
          this.detectedRole = candidate.role;
          this.detection = undefined;
          clearTimeout(this.probeStart);
          this.decoder = candidate.role === "control" ? new ConsoleDecoder() : new FrameDecoder();
          this.setWireMode(candidate.role === "control" ? "console" : "binary");
          if (candidate.role === "data") {
            if (this.probe) clearInterval(this.probe);
            // A late data HELLO may arrive after the console probe. Terminate
            // that probe's bytes before writing the first binary handshake.
            if (this.probeSent) await this.writeBytes(Uint8Array.of(0));
          }
          for (const chunk of detection.chunks) await this.consume(chunk);
        } else {
          await this.consume(bytes);
        }
      }
    } catch (error) {
      await this.close(error);
    }
  }
  private async consume(bytes: Uint8Array): Promise<void> {
    // A single read may contain the old-encoding ACK followed by new-encoding
    // bytes. Stop at each delimiter while switching so handle() can replace the decoder.
    let offset = 0;
    while (offset < bytes.length) {
      const console = this.decoder instanceof ConsoleDecoder;
      const boundary = this.switching ? bytes.indexOf(console ? 10 : 0, offset) : -1;
      const end = boundary < 0 ? bytes.length : boundary + 1;
      const chunk = bytes.subarray(offset, end);
      offset = end;
      if (console) {
        this.emit("raw", { bytes: chunk.slice(), offset: this.rawOffset, receivedAt: Date.now() });
        this.rawOffset += BigInt(chunk.length);
      }
      for (const item of this.decoder.feed(chunk)) {
        if (item instanceof Uint8Array) this.emit("console", item);
        else await this.handle(item);
      }
    }
  }
  private async handle(frame: Frame): Promise<void> {
    if (this.state === "closed") return;
    if (frame.channel === Channel.CONTROL && frame.type === C.HELLO) {
      const info = parseHello(frame, this.role);
      if (this.options.expectedDeviceId)
        check(info.deviceId === this.options.expectedDeviceId, "Device identity mismatch");
      if (this.options.expectedBootId !== undefined)
        check(info.bootId === this.options.expectedBootId, "Device boot mismatch");
      if (this.options.forbiddenSessionId !== undefined)
        check(info.sessionId !== this.options.forbiddenSessionId, "Control/data sessions must be distinct");
      this.options.validateHello?.(info);
      if (this.info) {
        check(
          info.deviceId === this.info.deviceId && info.bootId === this.info.bootId,
          "Identity changed on live link",
        );
        if (this.reopenId !== undefined && info.sessionId !== this.reopenId) {
          this.reopenId = undefined;
          this.sequence.fill(0);
          this.received.clear();
        } else check(info.sessionId === this.info.sessionId, "Session changed on live link");
      }
      this.info = info;
      if (this.state === "ready") return;
      if (info.capabilities & Capability.SESSION_REOPEN && !this.reopenRequested) {
        this.reopenRequested = true;
        this.reopenId = info.sessionId;
      }
      await this.send(
        Channel.CONTROL,
        C.HELLO_ACK,
        new Writer()
          .u8(this.role === "control" ? 0 : 1)
          .bytes(this.owner)
          .finish(),
        0,
        0,
        this.reopenId !== undefined ? 32 : 0,
      );
      return;
    }
    if (!this.info || frame.sessionId !== this.info.sessionId || this.reopenId !== undefined) return;
    const previous = this.received.get(frame.channel);
    if (previous !== undefined && !advances(frame.sequence, previous)) return;
    this.received.set(frame.channel, frame.sequence);
    if (frame.channel === Channel.CONTROL && frame.type === C.AUTH_RESULT) {
      check(equal(frame.payload, Uint8Array.of(1)) && !(frame.flags & 2), "Owner binding rejected");
      if (this.state !== "ready") {
        if (this.probe) clearInterval(this.probe);
        this.state = "ready";
        if (this.role === "data") {
          this.logCredit = 256 * 1024;
          await this.credit(Channel.LOG, this.logCredit);
        }
        if (this.state !== "ready") return;
        this.startKeepalive();
        this.readyResolve(this.info);
        this.emit("ready", this.info);
        this.emit("state", "ready");
      }
      return;
    }
    if (this.state !== "ready") return;
    const pending = frame.requestId ? this.pending.get(frame.requestId) : undefined;
    if (pending) {
      if (frame.channel === Channel.CONTROL && frame.type === C.ERROR) {
        const r = new Reader(frame.payload),
          code = r.u32(),
          channel = r.u8(),
          type = r.u8();
        check(r.u16() === 0 && channel === pending.channel && type === pending.type, "Mismatched device error");
        r.end();
        pending.reject(new DeviceError(code));
      } else {
        check(frame.channel === pending.channel, "Response channel mismatch");
        if (
          pending.channel === Channel.CONTROL &&
          (pending.type === C.SWITCH_DATA || pending.type === C.SWITCH_CONSOLE)
        ) {
          const entering = pending.type === C.SWITCH_DATA;
          check(
            frame.type === (entering ? C.SWITCH_DATA_ACK : C.SWITCH_CONSOLE_ACK) &&
              frame.payload.length === 0 &&
              frame.streamId === 0 &&
              !(frame.flags & 2),
            "Invalid wire mode acknowledgement",
          );
          this.decoder = entering ? new FrameDecoder() : new ConsoleDecoder();
          this.switchAckAt = performance.now();
        }
        pending.resolve(frame);
      }
      return;
    }
    if (frame.channel === Channel.LOG && this.decoder instanceof FrameDecoder) {
      this.logCredit = Math.max(0, this.logCredit - frame.payload.length);
      if (!this.switching && this.logCredit < 128 * 1024) {
        this.logCredit += 256 * 1024;
        await this.sendCredit(Channel.LOG, 256 * 1024);
      }
    }
    if (frame.channel === Channel.EVENT && frame.type === EventType.HEALTHY) {
      const boot = tlvBigInt(decodeTlv(frame.payload), TlvTag.BOOT_ID, this.info.bootId);
      check(boot === this.info.bootId, "HEALTHY event boot mismatch");
      this.healthyBootId = boot;
    }
    if (frame.channel === Channel.EVENT) {
      this.events.push(frame);
      if (this.events.length > 32) this.events.shift();
    }
    this.emit("frame", frame);
  }
  private async writeBytes(bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
    return this.writing.run(async () => {
      throwIfAborted(signal);
      if (this.state === "closed") throw new IrisError("DISCONNECTED", "Session closed");
      try {
        await abortable(this.transport.write(bytes), 5000, signal);
      } catch (cause) {
        void this.close(cause);
        throw new OutcomeUnknownError("Write interrupted; session closed to prevent replay", cause);
      }
    });
  }
  private async send(
    channel: number,
    type: number,
    payload: Uint8Array,
    requestId = 0,
    streamId = 0,
    flags = 0,
    signal?: AbortSignal,
  ): Promise<void> {
    // Allocate sequence under the same lock as the actual write.
    return this.writing.run(async () => {
      throwIfAborted(signal);
      if (this.state === "closed") throw new IrisError("DISCONNECTED", "Session closed");
      check(payload.length <= (this.info?.maxPayload ?? MAX_PAYLOAD), "Payload exceeds negotiated maximum");
      const sequence = (this.sequence[channel] = ((this.sequence[channel] ?? 0) + 1) >>> 0);
      const frame = {
        channel,
        type,
        payload,
        requestId,
        streamId,
        flags,
        sequence,
        sessionId: this.info?.sessionId ?? 0,
      };
      const wire = this.decoder instanceof ConsoleDecoder ? encodeRecord(frame) : encodeFrame(frame);
      try {
        await abortable(this.transport.write(wire), 5000, signal);
      } catch (cause) {
        void this.close(cause);
        throw new OutcomeUnknownError("Write interrupted; outcome is unknown", cause);
      }
    });
  }
  /** Sends a protocol request frame and awaits its correlated response frame. */
  async request(
    channel: number,
    type: number,
    payload: Uint8Array = new Uint8Array(),
    options: RequestOptions = {},
  ): Promise<Frame> {
    check(
      channel !== Channel.CONTROL || ![C.SWITCH_DATA, C.SWITCH_CONSOLE].includes(type as 27 | 29),
      "Use the wire mode API to switch encoding",
    );
    while (this.switching) await withSignal(this.switching, options.signal);
    const task = this.requestInternal(channel, type, payload, options);
    this.activeRequests.add(task);
    try {
      return await task;
    } finally {
      this.activeRequests.delete(task);
    }
  }
  private async requestInternal(
    channel: number,
    type: number,
    payload: Uint8Array,
    options: RequestOptions,
  ): Promise<Frame> {
    check(
      options.timeoutMs === undefined ||
        (Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 && options.timeoutMs <= 0x7fffffff),
      "Invalid request timeout",
    );
    const run = async () => {
      throwIfAborted(options.signal);
      if (this.state !== "ready") throw new IrisError("NOT_READY", "Session is not ready");
      if (this.pending.size >= 64) throw new IrisError("BUSY", "Too many pending requests");
      this.requestId = (this.requestId + 1) >>> 0;
      if (!this.requestId) this.requestId = 1;
      const requestId = this.requestId;
      let resolve!: (frame: Frame) => void, reject!: (error: unknown) => void;
      const response = new Promise<Frame>((a, b) => {
        resolve = a;
        reject = b;
      });
      void response.catch(() => {});
      this.pending.set(requestId, { resolve, reject, channel, type });
      let sent = false;
      try {
        await this.send(channel, type, payload, requestId, options.streamId ?? 0, 0, options.signal);
        sent = true;
        return await abortable(response, options.timeoutMs ?? 5000, options.signal);
      } catch (error) {
        if (sent && !options.readOnly && !(error instanceof DeviceError) && !(error instanceof ProtocolError))
          throw new OutcomeUnknownError(
            "Request was sent but completion is unknown; do not replay automatically",
            error,
          );
        throw error;
      } finally {
        this.pending.delete(requestId);
      }
    };
    const probe =
      channel === Channel.CONTROL && (type === C.STATUS_REQUEST || type === C.PING || type === C.TIME_SYNC_REQUEST);
    return probe ? run() : this.mutation.run(run, options.signal);
  }
  private startKeepalive(): void {
    clearInterval(this.keepalive);
    const interval = this.mode === "binary" && this.role === "control" ? 2000 : this.options.keepaliveMs;
    if (interval === undefined) return;
    this.keepalive = setInterval(() => {
      if (this.pingPending || this.switching || this.state !== "ready") return;
      this.pingPending = true;
      void this.request(Channel.CONTROL, C.PING, new Uint8Array(), { readOnly: true, timeoutMs: 5000 })
        .then(frame => check(frame.type === C.PONG && frame.payload.length === 0, "Invalid keepalive pong"))
        .catch(error => this.close(error))
        .finally(() => {
          this.pingPending = false;
        });
    }, interval);
  }
  /** Switches a `CONSOLE_DATA_SWITCH`-capable control session into binary frame mode. */
  enterDataMode(options: RequestOptions = {}): Promise<void> {
    return this.switchMode(true, options);
  }
  /** Switches a `CONSOLE_DATA_SWITCH`-capable control session back into text console mode. */
  exitDataMode(options: RequestOptions = {}): Promise<void> {
    return this.switchMode(false, options);
  }
  private async switchMode(enter: boolean, options: RequestOptions): Promise<void> {
    throwIfAborted(options.signal);
    if (this.state !== "ready") throw new IrisError("NOT_READY", "Session is not ready");
    if (this.role !== "control" || !(this.info!.capabilities & Capability.CONSOLE_DATA_SWITCH))
      throw new IrisError("NOT_SUPPORTED", "Console data switching unavailable");
    if (!enter && this.holds) throw new IrisError("BUSY", "Data operation is active");
    check(
      options.timeoutMs === undefined ||
        (Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 && options.timeoutMs <= 0x7fffffff),
      "Invalid switch timeout",
    );
    const target = enter ? "binary" : "console";
    if (this.switching) {
      await withSignal(this.switching, options.signal);
      return this.switchMode(enter, options);
    }
    if (this.mode === target) return;
    const previous = this.mode;
    let confirmedMode = previous;
    const transition = Promise.resolve()
      .then(async () => {
        // Requests accepted before the transition finish in the old encoding.
        await withSignal(Promise.allSettled(this.activeRequests), options.signal);
        throwIfAborted(options.signal);
        let acknowledged = false;
        try {
          const deadline = Math.min(options.timeoutMs ?? 3000, 3000);
          await abortable(
            this.requestInternal(Channel.CONTROL, enter ? C.SWITCH_DATA : C.SWITCH_CONSOLE, new Uint8Array(), {
              signal: options.signal,
              timeoutMs: deadline,
            }),
            deadline,
            options.signal,
          );
          acknowledged = true;
          const confirmationMs = Math.min(deadline, 3000 - (performance.now() - this.switchAckAt));
          if (confirmationMs <= 0) throw new IrisError("TIMEOUT", "Wire mode confirmation deadline elapsed");
          const pong = await abortable(
            this.requestInternal(Channel.CONTROL, C.PING, new Uint8Array(), {
              signal: options.signal,
              timeoutMs: confirmationMs,
              readOnly: true,
            }),
            confirmationMs,
            options.signal,
          );
          check(
            pong.type === C.PONG && pong.payload.length === 0 && pong.streamId === 0 && !(pong.flags & 2),
            "Invalid wire mode confirmation",
          );
          if (enter) {
            this.logCredit = 256 * 1024;
            await this.sendCredit(Channel.LOG, this.logCredit);
          } else this.logCredit = 0;
          if (this.state !== "ready")
            throw new IrisError("DISCONNECTED", "Session closed during wire mode confirmation");
          confirmedMode = target;
        } catch (error) {
          // A refusal leaves the old decoder valid. A missing/malformed ACK or
          // PONG leaves the device's encoding uncertain, so close rather than guess.
          if (acknowledged || !(error instanceof DeviceError)) await this.close(error);
          throw error;
        }
      })
      .finally(() => {
        this.switching = undefined;
        if (this.state === "ready") {
          this.setWireMode(confirmedMode);
          this.startKeepalive();
        }
      });
    this.switching = transition;
    this.setWireMode(enter ? "entering-data" : "exiting-data");
    await transition;
  }
  private sendCredit(channel: number, bytes: number, streamId = 0): Promise<void> {
    return this.send(
      Channel.CONTROL,
      C.CREDIT,
      new Writer().u8(channel).bytes(new Uint8Array(3)).u32(bytes).finish(),
      0,
      streamId,
    );
  }
  /** Grants receive buffer credit for a streaming channel/stream ID. */
  async credit(channel: number, bytes: number, streamId = 0): Promise<void> {
    while (this.switching) await this.switching;
    await this.sendCredit(channel, bytes, streamId);
  }
  /** Writes a single printable command line to the text console when in console wire mode. */
  async consoleWrite(line: string, signal?: AbortSignal): Promise<void> {
    check(this.role === "control" && this.state === "ready", "Console unavailable");
    if (this.switching || this.mode !== "console") throw new IrisError("BUSY", "Console unavailable during data mode");
    check(line.trim().length > 0 && !hasControlChars(line), "Console input must be one printable line");
    check(
      !/^\s*["']?iris["']?\s+["']?(?:hello(?:["']?\s|["']?$)|@)/.test(line),
      "Protocol records are managed by the session",
    );
    const bytes = utf8.encode(line + "\n");
    check(bytes.length <= 256, "Console input too long");
    await this.writeBytes(bytes, signal);
  }
  /** Closes the session, rejects pending requests, and closes the underlying transport. */
  close(reason: unknown = new IrisError("DISCONNECTED", "Session closed")): Promise<void> {
    if (this.closing) return this.closing;
    this.state = "closed";
    clearInterval(this.keepalive);
    if (this.probe) clearInterval(this.probe);
    clearTimeout(this.probeStart);
    this.detection = undefined;
    this.readyReject(reason);
    for (const p of this.pending.values()) p.reject(reason);
    this.pending.clear();
    if (this.decoder instanceof ConsoleDecoder) {
      const tail = this.decoder.finish();
      if (tail.length) this.emit("console", tail);
    }
    this.closing = this.transport.close().catch(() => {});
    this.emit("state", "closed");
    this.emit("closed", reason);
    return this.closing;
  }
}
