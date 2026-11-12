import { Emitter } from "../async";
import { check, IrisError } from "../errors";
import { equal } from "../protocol/bytes";
import { Channel, EventType } from "../protocol/constants";
import { decodeTlv } from "../protocol/tlv";
import type { Frame } from "../protocol/frame";
import { ControlService, decodeJob, type SessionProvider } from "../services/control";
import { FileService } from "../services/files";
import { SystemUpdateService } from "../services/system-update";
import { MediaService } from "../services/media";
import { OtaService } from "../services/ota";
import { CrashService } from "../services/crash";
import type { DeviceInfo, LinkRole } from "../session/info";
import type { IrisSession, SessionEvents } from "../session/session";
export interface DeviceEvents {
  connection: { role: LinkRole; connected: boolean; info?: DeviceInfo };
  raw: SessionEvents["raw"];
  console: Uint8Array;
  event: { frame: Frame; fields?: ReturnType<typeof decodeTlv>; job?: ReturnType<typeof decodeJob> };
  frame: Frame;
}
export type SessionRoute = LinkRole | "any";
export class IrisDevice extends Emitter<DeviceEvents> {
  private links = new Map<LinkRole, IrisSession>(); private unsubscribers = new Map<LinkRole, (() => void)[]>();
  private lastInfo?: DeviceInfo;
  readonly control: ControlService;
  readonly files: FileService;
  readonly systemUpdate: SystemUpdateService;
  readonly media: MediaService;
  readonly ota: OtaService;
  readonly crash: CrashService;
  constructor() {
    super(); const get: SessionProvider = (role, capability) => this.session(role, capability);
    this.control = new ControlService(get); this.files = new FileService(get); this.systemUpdate = new SystemUpdateService(get); this.media = new MediaService(get);
    this.ota = new OtaService(get); this.crash = new CrashService(get);
  }
  get info(): DeviceInfo | undefined { return this.links.get("control")?.info ?? this.links.get("data")?.info ?? this.lastInfo; }
  get connected(): boolean { return this.hasLink("control") || this.hasLink("data"); }
  hasLink(role: LinkRole): boolean { return this.links.get(role)?.state === "ready"; }
  supports(capability: bigint, route: SessionRoute = "any"): boolean {
    const roles: LinkRole[] = route === "any" ? ["control", "data"] : [route];
    return roles.some(role => this.hasLink(role) && (this.links.get(role)!.info!.capabilities & capability) === capability);
  }
  /** Select before sending; a failed request is never replayed on the other link. */
  session(route: SessionRoute = "any", capability?: bigint): IrisSession {
    const roles: LinkRole[] = route === "any" ? ["control", "data"] : [route];
    const ready = roles.map(role => this.links.get(role)).filter((s): s is IrisSession => s?.state === "ready");
    if (!ready.length) throw new IrisError(route === "data" ? "DATA_UNAVAILABLE" : route === "control" && this.connected ? "CONTROL_UNAVAILABLE" : "DISCONNECTED", `${route} link unavailable`);
    const s = ready.find(s => capability === undefined || (s.info!.capabilities & capability) === capability);
    if (!s) throw new IrisError("NOT_SUPPORTED", "Device capability unavailable on the connected links");
    return s;
  }
  async attach(s: IrisSession): Promise<void> {
    check(s.state === "ready" && s.info, "Cannot attach an unready session");
    if (this.lastInfo) check(s.info.deviceId === this.lastInfo.deviceId, "Different device selected; create another client");
    for (const [role, peer] of this.links) {
      if (peer === s) return;
      check(equal(peer.ownerId, s.ownerId), "Owner mismatch");
      if (peer.info!.bootId !== s.info.bootId || role === s.role) await this.detach(role);
      else check(peer.info!.sessionId !== s.info.sessionId, "Control/data session IDs overlap");
    }
    this.lastInfo = s.info; this.links.set(s.role, s);
    const emitFrame = (frame: Frame) => {
      this.emit("frame", frame);
      if (frame.channel === Channel.EVENT) {
        this.emit("event", frame.type === EventType.JOB_UPDATE ? { frame, job: decodeJob(frame.payload) } : { frame, fields: decodeTlv(frame.payload) });
      }
    };
    this.unsubscribers.set(s.role, [s.on("closed", () => { if (this.links.get(s.role) === s) void this.detach(s.role); }),
      s.on("frame", emitFrame)]);
    this.emit("connection", { role: s.role, connected: true, info: s.info });
    for (const frame of s.recentEvents) emitFrame(frame);
  }
  async detach(role: LinkRole): Promise<void> {
    const s = this.links.get(role); if (!s) return;
    this.links.delete(role); for (const off of this.unsubscribers.get(role) ?? []) off(); this.unsubscribers.delete(role);
    await s.close(); this.emit("connection", { role, connected: false, info: s.info });
  }
  async close(): Promise<void> { await Promise.all([this.detach("control"), this.detach("data")]); }
}
