import {
  Capability,
  Channel,
  ControlType as C,
  FileType as F,
  SystemUpdateType as U,
  TlvTag as T,
  EventType,
} from "../../src/protocol/constants";
import { concat, Reader, text, utf8, Writer } from "../../src/protocol/bytes";
import { ConsoleDecoder, encodeRecord } from "../../src/protocol/console";
import { encodeFrame, FrameDecoder, type Frame } from "../../src/protocol/frame";
import { encodeTlv } from "../../src/protocol/tlv";
import type { ByteTransport } from "../../src/transport/types";
import type { LinkRole } from "../../src/session/info";
export const DEVICE_ID = concat(utf8.encode("ESP-IRIS"), Uint8Array.of(1, 0, 1, 2, 3, 4, 5, 6));
export const BOOT_ID = 0xfedcba9876543210n;
export class MockDevice implements ByteTransport {
  label = "test";
  closed = false;
  sessionId: number;
  bootId = BOOT_ID;
  deviceId = DEVICE_ID.slice();
  firmwareHash = new Uint8Array(32).fill(0x33);
  projectName = "demo";
  appVersion = "0.2.0";
  firmwareRole = 2;
  caps = Object.values(Capability).reduce((a, b) => a | b, 0n) & ~Capability.CONSOLE_DATA_SWITCH;
  frames: Frame[] = [];
  writes: Uint8Array[] = [];
  owner?: Uint8Array;
  rpcDelay = 0;
  drop?: (frame: Frame) => boolean;
  corrupt?: (frame: Frame) => Frame;
  onRequest?: (frame: Frame, device: MockDevice) => Promise<boolean> | boolean;
  files = new Map<string, Uint8Array>();
  incoming = new Map<number, { path: string; data: Uint8Array; total: bigint; state: number }>();
  readStreams = new Map<number, Uint8Array>();
  nextStream = 100;
  committedHash?: Uint8Array;
  directories = new Set<string>();
  listings = new Map<number, [string, { directory: boolean; size: number }][]>();
  operationId = new Uint8Array(16);
  updatePhase = 0;
  activeComponent = 0;
  updateReceived = 0;
  componentCount = 0;
  completed = 0;
  private sequences = new Map<number, number>();
  private queue: Uint8Array[] = [];
  private wake?: () => void;
  private decoder: ConsoleDecoder | FrameDecoder;
  private started = false;
  constructor(readonly role: LinkRole) {
    this.sessionId = role === "control" ? 10 : 20;
    this.decoder = role === "control" ? new ConsoleDecoder(true) : new FrameDecoder();
  }
  hello() {
    this.emit({
      channel: 0,
      type: C.HELLO,
      payload: encodeTlv([
        [T.DEVICE_ID, this.deviceId],
        [T.HARDWARE_MAC, this.deviceId.subarray(10)],
        [T.BOOT_ID, new Writer().u64(this.bootId).finish()],
        [T.CAPABILITIES, new Writer().u64(this.caps).finish()],
        [T.PROTOCOL_VERSION, new Writer().u16(2).finish()],
        [T.LINK_ROLE, Uint8Array.of(this.role === "control" ? 0 : 1)],
        [T.DATA_AVAILABLE, Uint8Array.of(1)],
        [T.MAX_PAYLOAD, new Writer().u32(4000).finish()],
        [T.FIRMWARE_SHA256, this.firmwareHash],
        [T.PROJECT_NAME, utf8.encode(this.projectName)],
        [T.APP_VERSION, utf8.encode(this.appVersion)],
        [T.FIRMWARE_ROLE, Uint8Array.of(this.firmwareRole)],
        [T.CHIP_TARGET, utf8.encode("esp32s31")],
        [T.PRODUCT_CONTRACT, utf8.encode("esp-mosaico/v2")],
        [T.BOARD_ID, utf8.encode("esp-mosaico")],
        [T.LAYOUT_ID, utf8.encode("mosaico-retained-test-2m-v2")],
        [T.RECOVERY_ABI, new Writer().u16(2).finish()],
      ]),
    });
  }
  emit(frame: Pick<Frame, "channel" | "type"> & Partial<Frame>) {
    const sequence = (this.sequences.get(frame.channel) ?? 0) + 1;
    this.sequences.set(frame.channel, sequence);
    let f: Frame = {
      sessionId: this.sessionId,
      requestId: 0,
      streamId: 0,
      sequence,
      payload: new Uint8Array(),
      flags: 0,
      ...frame,
    };
    if (this.drop?.(f)) return;
    f = this.corrupt?.(f) ?? f;
    this.push(this.decoder instanceof ConsoleDecoder ? encodeRecord(f, false) : encodeFrame(f));
  }
  push(bytes: Uint8Array) {
    // Exercise every parser through uneven USB/serial read boundaries.
    for (let i = 0; i < bytes.length; i += 17) this.queue.push(bytes.slice(i, i + 17));
    this.wake?.();
  }
  reply(f: Frame, type: number, payload: Uint8Array = new Uint8Array(), streamId = f.streamId) {
    this.emit({ channel: f.channel, type, payload, requestId: f.requestId, streamId });
  }
  async read(): Promise<Uint8Array | null> {
    if (!this.started) {
      this.started = true;
      if (this.role === "data") this.hello();
    }
    while (!this.queue.length && !this.closed)
      await new Promise<void>(r => {
        this.wake = r;
      });
    return this.queue.shift() ?? null;
  }
  async close() {
    this.closed = true;
    this.queue = [];
    this.wake?.();
  }
  async write(bytes: Uint8Array) {
    if (this.closed) throw new Error("closed");
    this.writes.push(bytes.slice());
    for (const f of this.decoder.feed(bytes)) {
      if (f instanceof Uint8Array) {
        if (text.decode(f) === "iris hello\n") this.hello();
        continue;
      }
      this.frames.push(f);
      if (this.onRequest && (await this.onRequest(f, this))) continue;
      if (f.type === C.HELLO_ACK && f.channel === 0) {
        this.owner = f.payload.slice(1);
        if (f.flags & 32) {
          this.sessionId += 100;
          this.sequences.clear();
          this.hello();
        } else {
          this.reply(f, C.AUTH_RESULT, Uint8Array.of(1));
          this.emit({
            channel: Channel.EVENT,
            type: EventType.HEALTHY,
            payload: encodeTlv([[T.BOOT_ID, new Writer().u64(this.bootId).finish()]]),
          });
        }
        continue;
      }
      if (f.channel === 0) {
        if (f.type === C.SWITCH_DATA || f.type === C.SWITCH_CONSOLE) {
          if (!(this.caps & Capability.CONSOLE_DATA_SWITCH) || f.payload.length || this.role !== "control")
            throw new Error("Unexpected switch");
          const enter = f.type === C.SWITCH_DATA;
          if (enter !== this.decoder instanceof ConsoleDecoder) {
            this.reply(f, C.ERROR, new Writer().u32(0x103).u8(Channel.CONTROL).u8(f.type).u16(0).finish());
            continue;
          }
          this.reply(f, enter ? C.SWITCH_DATA_ACK : C.SWITCH_CONSOLE_ACK);
          this.decoder = enter ? new FrameDecoder() : new ConsoleDecoder(true);
        }
        if (f.type === C.CREDIT) continue;
        if (f.type === C.PING) this.reply(f, C.PONG, f.payload);
        if (f.type === C.STATUS_REQUEST)
          this.reply(
            f,
            C.STATUS_RESPONSE,
            encodeTlv([
              [T.BOOT_ID, new Writer().u64(this.bootId).finish()],
              [T.UPTIME_US, new Writer().u64(100000n).finish()],
            ]),
          );
        if (f.type === C.REQUEST) {
          const r = new Reader(f.payload),
            service = r.u16(),
            method = r.u16();
          r.u32();
          const n = r.u16();
          r.u16();
          const payload = r.take(n);
          const respond = () =>
            this.reply(
              f,
              C.RESPONSE,
              new Writer().u16(service).u16(method).u32(0).u16(payload.length).u16(0).bytes(payload).finish(),
            );
          if (this.rpcDelay) setTimeout(respond, this.rpcDelay);
          else respond();
        }
      } else if (f.channel === Channel.FILE) this.file(f);
      else if (f.channel === Channel.SYSTEM_UPDATE) this.update(f);
    }
  }
  metadata(size: number) {
    return new Writer().u32(0).u8(1).u8(0).u16(0).u64(BigInt(size)).u64(123n).u64(456n).finish();
  }
  file(f: Frame) {
    const r = new Reader(f.payload);
    const path = () => {
      const vn = r.u8();
      r.u8();
      const pn = r.u16();
      return text.decode(r.take(vn)) + "/" + text.decode(r.take(pn));
    };
    if (f.type === F.VOLUMES_REQUEST)
      this.reply(
        f,
        F.VOLUMES_RESPONSE,
        new Writer()
          .u32(0)
          .u16(1000)
          .u16(255)
          .u8(1)
          .bytes(new Uint8Array(3))
          .u8(4)
          .u8(0)
          .u16(511)
          .bytes(utf8.encode("nand"))
          .finish(),
      );
    else if (f.type === F.WRITE_OPEN) {
      const name = path(),
        total = r.u64();
      r.u64();
      r.u16();
      r.u16();
      r.end();
      const id = this.nextStream++;
      this.incoming.set(id, { path: name, data: new Uint8Array(), total, state: 1 });
      this.reply(f, F.WRITE_OPENED, new Writer().u32(0).u32(id).u16(1000).u16(0).finish(), id);
    } else if (f.type === F.WRITE) {
      const item = this.incoming.get(f.streamId)!;
      const offset = r.u64(),
        n = r.u16();
      r.u16();
      const part = r.take(n);
      r.end();
      if (offset !== BigInt(item.data.length)) throw new Error("out of order write");
      item.data = concat(item.data, part);
      this.reply(f, F.WRITE_ACK, new Writer().u32(0).u64(BigInt(item.data.length)).finish());
    } else if (f.type === F.WRITE_STATUS) {
      const item = this.incoming.get(f.streamId)!;
      this.reply(
        f,
        F.WRITE_STATUS_RESPONSE,
        new Writer()
          .u32(0)
          .u64(BigInt(item.data.length))
          .u64(item.total)
          .u8(item.state)
          .bytes(new Uint8Array(3))
          .u16(0)
          .u16(0)
          .finish(),
      );
    } else if (f.type === F.COMMIT) {
      const item = this.incoming.get(f.streamId)!;
      item.state = 2;
      this.committedHash = f.payload;
      this.files.set(item.path, item.data);
      this.reply(f, F.COMMIT_RESPONSE, this.metadata(item.data.length));
    } else if (f.type === F.ABORT) {
      const item = this.incoming.get(f.streamId);
      if (item) item.state = 3;
      this.reply(f, F.ABORT_RESPONSE, new Uint8Array(4));
    } else if (f.type === F.STAT_REQUEST) this.reply(f, F.STAT_RESPONSE, this.metadata(this.files.get(path())!.length));
    else if (f.type === F.READ_OPEN) {
      const bytes = this.files.get(path())!;
      const id = this.nextStream++;
      this.readStreams.set(id, bytes);
      this.reply(
        f,
        F.READ_OPENED,
        new Writer().u32(0).u32(id).u64(BigInt(bytes.length)).u64(123n).u64(456n).u16(1000).u16(0).finish(),
        id,
      );
    } else if (f.type === F.READ) {
      const bytes = this.readStreams.get(f.streamId)!;
      const offset = r.u64(),
        max = r.u16();
      r.u16();
      this.reply(
        f,
        F.DATA,
        new Writer()
          .u32(0)
          .u64(offset)
          .u64(BigInt(bytes.length))
          .bytes(bytes.subarray(Number(offset), Number(offset) + max))
          .finish(),
      );
    } else if (f.type === F.CLOSE) this.reply(f, F.CLOSE_RESPONSE, new Uint8Array(4));
    else if (f.type === F.MKDIR) {
      this.directories.add(path());
      this.reply(f, F.MKDIR_RESPONSE, this.metadata(0));
    } else if (f.type === F.DELETE) {
      const name = path();
      this.files.delete(name);
      this.directories.delete(name);
      this.reply(f, F.DELETE_RESPONSE, new Uint8Array(4));
    } else if (f.type === F.LIST_OPEN) {
      const prefix = path().replace(/\/?$/, "/"),
        children = new Map<string, { directory: boolean; size: number }>();
      for (const name of this.directories)
        if (name.startsWith(prefix))
          children.set(name.slice(prefix.length).split("/")[0]!, { directory: true, size: 0 });
      for (const [name, data] of this.files)
        if (name.startsWith(prefix)) {
          const [head, ...rest] = name.slice(prefix.length).split("/");
          children.set(head!, { directory: rest.length > 0, size: rest.length ? 0 : data.length });
        }
      const id = this.nextStream++;
      this.listings.set(id, [...children]);
      this.reply(f, F.LIST_OPENED, new Writer().u32(0).u32(id).finish(), id);
    } else if (f.type === F.LIST_NEXT) {
      const items = this.listings.get(f.streamId)!,
        item = items.shift(),
        page = new Writer()
          .u16(0)
          .u8(items.length ? 0 : 1)
          .u8(item ? 1 : 0);
      if (item) {
        const name = utf8.encode(item[0]);
        page
          .u8(item[1].directory ? 2 : 1)
          .u8(name.length)
          .u16(0)
          .u64(BigInt(item[1].size))
          .u64(123n)
          .u64(456n)
          .bytes(name);
      }
      this.reply(f, F.LIST_DATA, page.finish());
    }
  }
  update(f: Frame) {
    const r = new Reader(f.payload);
    if (f.type === U.BEGIN) {
      this.operationId = r.take(16).slice();
      r.u16();
      r.u16();
      this.componentCount = r.u8();
      this.updatePhase = 1;
      this.reply(
        f,
        U.BEGIN_RESPONSE,
        new Writer().bytes(this.operationId).u32(7).u16(64).u8(this.componentCount).u8(0).finish(),
      );
    } else if (f.type === U.COMPONENT_BEGIN) {
      r.take(16);
      this.activeComponent = r.u8();
      const kind = r.u8();
      r.u16();
      r.u32();
      const size = r.u32();
      this.updateReceived = 0;
      this.updatePhase = 2;
      this.reply(
        f,
        U.COMPONENT_BEGIN_RESPONSE,
        new Writer().bytes(this.operationId).u8(this.activeComponent).u8(kind).u16(64).u32(size).finish(),
      );
    } else if (f.type === U.DATA) {
      r.take(20);
      const offset = r.u32();
      if (offset !== this.updateReceived) throw new Error("duplicate/out of order update");
      this.updateReceived += f.payload.length - 24;
      this.reply(
        f,
        U.DATA_RESPONSE,
        new Writer().bytes(this.operationId).u8(this.activeComponent).u8(0).u16(500).u32(this.updateReceived).finish(),
      );
    } else if (f.type === U.COMPONENT_END) {
      this.completed++;
      this.updatePhase = 3;
      this.reply(
        f,
        U.COMPONENT_END_RESPONSE,
        new Writer().bytes(this.operationId).u8(this.activeComponent).u8(this.completed).u16(0).u32(0).finish(),
      );
    } else if (f.type === U.COMMIT) {
      this.updatePhase = 5;
      this.reply(f, U.COMMIT_RESPONSE, new Writer().bytes(this.operationId).u32(7).u32(0).finish());
    } else if (f.type === U.STATUS) {
      this.reply(
        f,
        U.STATUS_RESPONSE,
        new Writer()
          .bytes(this.operationId)
          .u32(7)
          .u8(this.updatePhase)
          .u8(this.componentCount)
          .u8(this.completed)
          .u8(this.activeComponent)
          .u32(this.updateReceived)
          .u32(this.updateReceived)
          .u32(0)
          .finish(),
      );
    } else if (f.type === U.CANCEL) this.reply(f, U.STATUS_RESPONSE, new Uint8Array(36));
  }
}
