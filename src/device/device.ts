import { Emitter } from "../async";
import { check, IrisError, throwIfAborted } from "../errors";
import { equal } from "../protocol/bytes";
import { Capability, Channel, EventType } from "../protocol/constants";
import { decodeTlv } from "../protocol/tlv";
import type { Frame } from "../protocol/frame";
import { ControlService, decodeJob, type SessionProvider, type DataSessionProvider } from "../services/control";
import { FileService } from "../services/files";
import { SystemUpdateService } from "../services/system-update";
import { MediaService } from "../services/media";
import { OtaService } from "../services/ota";
import { CrashService } from "../services/crash";
import type { DeviceInfo, LinkRole } from "../session/info";
import type { IrisSession, SessionEvents, RequestOptions, WireMode } from "../session/session";
/** Events emitted synchronously by `IrisDevice`. */
export interface DeviceEvents {
  connection: { role: LinkRole; connected: boolean; info?: DeviceInfo };
  wireModeChanged: WireMode;
  raw: SessionEvents["raw"];
  console: Uint8Array;
  event: { frame: Frame; fields?: ReturnType<typeof decodeTlv>; job?: ReturnType<typeof decodeJob> };
  frame: Frame;
}
/** Target link selection route for device sessions and capability queries. */
export type SessionRoute = LinkRole | "any";
/** Logical ESP-Iris device aggregating control/data sessions and high-level service clients. */
export class IrisDevice extends Emitter<DeviceEvents> {
  private links = new Map<LinkRole, IrisSession>();
  private unsubscribers = new Map<LinkRole, (() => void)[]>();
  private lastInfo?: DeviceInfo;
  /** Control, RPC, job, task memory, clock sync, restart, and text console operations. */
  readonly control: ControlService;
  /** File and directory operations on device volumes (such as `nand`). */
  readonly files: FileService;
  /** Lower-level `.irisfw` System Update transfer and inventory queries. */
  readonly systemUpdate: SystemUpdateService;
  /** Screenshot, live frame/chunk mirroring, and audio stream services. */
  readonly media: MediaService;
  /** Lower-level single-image OTA transfer and status queries. */
  readonly ota: OtaService;
  /** Crash metadata and chunked core dump retrieval. */
  readonly crash: CrashService;
  constructor() {
    super();
    const get: SessionProvider = (role, capability) => this.session(role, capability);
    const data: DataSessionProvider = (capability, options) => this.acquireDataSession(capability, options);
    this.control = new ControlService(get);
    this.files = new FileService(get, data);
    this.systemUpdate = new SystemUpdateService(get, data);
    this.media = new MediaService(get, data);
    this.ota = new OtaService(get, data);
    this.crash = new CrashService(get);
  }
  /** Most recently observed device handshake metadata, retained across disconnects. */
  get info(): DeviceInfo | undefined {
    return this.links.get("control")?.info ?? this.links.get("data")?.info ?? this.lastInfo;
  }
  /** True when at least one control or data link is currently ready. */
  get connected(): boolean {
    return this.hasLink("control") || this.hasLink("data");
  }
  /** Returns true when the given link role is connected and ready. */
  hasLink(role: LinkRole): boolean {
    return this.links.get(role)?.state === "ready";
  }
  /** Checks whether an online link on `route` advertises the requested capability bitmask. */
  supports(capability: bigint, route: SessionRoute = "any"): boolean {
    const roles: LinkRole[] = route === "any" ? ["control", "data"] : [route];
    return roles.some(
      role => this.hasLink(role) && (this.links.get(role)!.info!.capabilities & capability) === capability,
    );
  }
  /** Current wire encoding mode of the control link, if connected. */
  get wireMode(): WireMode | undefined {
    return this.links.get("control")?.wireMode;
  }
  /** Returns true if binary data transfers can run via a data link or switchable CDC0. */
  canUseData(capability?: bigint): boolean {
    return (
      this.supports(capability ?? 0n, "data") ||
      this.supports(Capability.CONSOLE_DATA_SWITCH | (capability ?? 0n), "control")
    );
  }
  private selectData(capability?: bigint): IrisSession {
    if (this.supports(capability ?? 0n, "data")) return this.links.get("data")!;
    if (this.supports(Capability.CONSOLE_DATA_SWITCH | (capability ?? 0n), "control"))
      return this.links.get("control")!;
    return this.session("data", capability);
  }
  /** Ensures a ready data-capable session, switching CDC0 into binary mode if needed. */
  async ensureDataSession(capability?: bigint, options: RequestOptions = {}): Promise<IrisSession> {
    throwIfAborted(options.signal);
    const s = this.selectData(capability);
    if (s.role === "control") await s.enterDataMode(options);
    if (s.state !== "ready") throw new IrisError("DISCONNECTED", "Data session closed");
    return s;
  }
  /** Acquires a data session and holds its wire mode until `release()` is called. */
  async acquireDataSession(capability?: bigint, options: RequestOptions = {}) {
    throwIfAborted(options.signal);
    const session = this.selectData(capability),
      release = session.holdWireMode();
    try {
      if (session.role === "control") await session.enterDataMode(options);
      if (session.state !== "ready") throw new IrisError("DISCONNECTED", "Data session closed");
      return { session, release };
    } catch (error) {
      release();
      throw error;
    }
  }
  /** Switches a `CONSOLE_DATA_SWITCH`-capable control link into binary data mode. */
  async enterDataMode(options: RequestOptions = {}): Promise<void> {
    await this.session("control", Capability.CONSOLE_DATA_SWITCH).enterDataMode(options);
  }
  /** Returns a `CONSOLE_DATA_SWITCH`-capable control link from binary mode back to console mode. */
  async exitDataMode(options: RequestOptions = {}): Promise<void> {
    await this.session("control", Capability.CONSOLE_DATA_SWITCH).exitDataMode(options);
  }
  /** Select before sending; a failed request is never replayed on the other link. */
  session(route: SessionRoute = "any", capability?: bigint): IrisSession {
    const roles: LinkRole[] =
      route === "any"
        ? ["control", "data"]
        : route === "data" && this.wireMode === "binary"
          ? ["data", "control"]
          : [route];
    const ready = roles.map(role => this.links.get(role)).filter((s): s is IrisSession => s?.state === "ready");
    if (!ready.length)
      throw new IrisError(
        route === "data"
          ? "DATA_UNAVAILABLE"
          : route === "control" && this.connected
            ? "CONTROL_UNAVAILABLE"
            : "DISCONNECTED",
        `${route} link unavailable`,
      );
    const s = ready.find(s => capability === undefined || (s.info!.capabilities & capability) === capability);
    if (!s) throw new IrisError("NOT_SUPPORTED", "Device capability unavailable on the connected links");
    return s;
  }
  /** Attaches a ready `IrisSession`, verifying device identity, owner token, and boot pairing. */
  async attach(s: IrisSession): Promise<void> {
    check(s.state === "ready" && s.info, "Cannot attach an unready session");
    if (this.lastInfo)
      check(s.info.deviceId === this.lastInfo.deviceId, "Different device selected; create another client");
    for (const [role, peer] of this.links) {
      if (peer === s) return;
      check(equal(peer.ownerId, s.ownerId), "Owner mismatch");
      if (peer.info!.bootId !== s.info.bootId || role === s.role) await this.detach(role);
      else check(peer.info!.sessionId !== s.info.sessionId, "Control/data session IDs overlap");
    }
    this.lastInfo = s.info;
    this.links.set(s.role, s);
    const emitFrame = (frame: Frame) => {
      this.emit("frame", frame);
      if (frame.channel === Channel.EVENT) {
        this.emit(
          "event",
          frame.type === EventType.JOB_UPDATE
            ? { frame, job: decodeJob(frame.payload) }
            : { frame, fields: decodeTlv(frame.payload) },
        );
      }
    };
    this.unsubscribers.set(s.role, [
      s.on("closed", () => {
        if (this.links.get(s.role) === s) void this.detach(s.role);
      }),
      s.on("frame", emitFrame),
      s.on("wireModeChanged", mode => this.emit("wireModeChanged", mode)),
    ]);
    this.emit("connection", { role: s.role, connected: true, info: s.info });
    for (const frame of s.recentEvents) emitFrame(frame);
  }
  /** Detaches and closes the specified link role if connected. */
  async detach(role: LinkRole): Promise<void> {
    const s = this.links.get(role);
    if (!s) return;
    this.links.delete(role);
    for (const off of this.unsubscribers.get(role) ?? []) off();
    this.unsubscribers.delete(role);
    await s.close();
    this.emit("connection", { role, connected: false, info: s.info });
  }
  /** Closes both control and data links on this device. */
  async close(): Promise<void> {
    await Promise.all([this.detach("control"), this.detach("data")]);
  }
}
