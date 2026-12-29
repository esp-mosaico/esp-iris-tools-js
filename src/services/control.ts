import { check, DeviceError } from "../errors";
import { equal, Reader, Writer } from "../protocol/bytes";
import { Capability, Channel, ControlType as C, TlvTag as T } from "../protocol/constants";
import { decodeTlv, tlvBigInt, tlvNumber } from "../protocol/tlv";
import type { IrisSession, RequestOptions } from "../session/session";
import type { SessionRoute } from "../device/device";
export type SessionProvider = (role: SessionRoute, capability?: bigint) => IrisSession;
export type DataSessionProvider = (
  capability: bigint,
  options?: RequestOptions,
) => Promise<{ session: IrisSession; release: () => void }>;
export function dataSessionProvider(getSession: SessionProvider): DataSessionProvider {
  return async capability => {
    const session = getSession("data", capability);
    return { session, release: session.holdWireMode() };
  };
}
/** Control-channel service for ping, status, RPCs, jobs, task memory, clock sync, restarts, and text console writes. */
export class ControlService {
  constructor(private readonly getSession: SessionProvider) {}
  /** Echoes a payload via `PING`/`PONG` to verify link liveness. */
  async ping(payload: Uint8Array = new Uint8Array(), options: RequestOptions = {}): Promise<Uint8Array> {
    const f = await this.getSession("any").request(Channel.CONTROL, C.PING, payload, { ...options, readOnly: true });
    check(f.type === C.PONG && equal(f.payload, payload), "Invalid pong");
    return f.payload;
  }
  /** Queries live device telemetry and validates identity fields against the active session. */
  async status(options: RequestOptions = {}) {
    const s = this.getSession("any", Capability.STATUS);
    const f = await s.request(Channel.CONTROL, C.STATUS_REQUEST, undefined, { ...options, readOnly: true });
    check(f.type === C.STATUS_RESPONSE, "Unexpected status response");
    const fields = decodeTlv(f.payload);
    for (const tag of [T.DEVICE_ID, T.HARDWARE_MAC, T.BOOT_ID]) {
      const value = fields.get(tag),
        original = s.info!.fields.get(tag);
      if (value && original) check(equal(value, original), "Status identity changed");
    }
    return {
      ...s.info!,
      fields,
      uptimeUs: tlvBigInt(fields, T.UPTIME_US),
      lifecycleState: tlvNumber(fields, T.LIFECYCLE_STATE, 1),
      freeInternal: tlvNumber(fields, T.FREE_INTERNAL, 4),
      totalInternal: tlvNumber(fields, T.TOTAL_INTERNAL, 4),
      freeSpiram: tlvNumber(fields, T.FREE_SPIRAM, 4),
      totalSpiram: tlvNumber(fields, T.TOTAL_SPIRAM, 4),
      invalidFrames: tlvNumber(fields, T.INVALID_FRAMES, 4),
    };
  }
  /** Invokes a device RPC (`serviceId`/`methodId`) with an optional binary payload (up to 1024 bytes). */
  async rpc(
    serviceId: number,
    methodId: number,
    payload: Uint8Array = new Uint8Array(),
    options: RequestOptions & { deadlineMs?: number } = {},
  ): Promise<Uint8Array> {
    check(serviceId > 0 && methodId > 0 && payload.length <= 1024, "Invalid RPC arguments");
    const message = new Writer()
      .u16(serviceId)
      .u16(methodId)
      .u32(options.deadlineMs ?? 1000)
      .u16(payload.length)
      .u16(0)
      .bytes(payload)
      .finish();
    const frame = await this.getSession("any", Capability.RPC).request(Channel.CONTROL, C.REQUEST, message, options);
    check(frame.type === C.RESPONSE, "Unexpected RPC response");
    const r = new Reader(frame.payload);
    check(r.u16() === serviceId && r.u16() === methodId, "RPC identity mismatch");
    const result = r.i32(),
      size = r.u16();
    check(r.u16() === 0, "RPC reserved field");
    const data = r.take(size);
    r.end();
    if (result) throw new DeviceError(result, "RPC failed");
    return data;
  }
  /** Queries or requests cancellation of an asynchronous device job. */
  async job(jobId: number, options: RequestOptions & { cancel?: boolean } = {}) {
    check(jobId > 0, "Invalid job ID");
    const f = await this.getSession("any", Capability.JOBS).request(
      Channel.CONTROL,
      options.cancel ? C.CANCEL : C.JOB_QUERY,
      new Writer().u32(jobId).finish(),
      { ...options, readOnly: !options.cancel },
    );
    check(f.type === C.JOB_STATUS, "Unexpected job response");
    const job = decodeJob(f.payload);
    check(job.jobId === jobId, "Job ID mismatch");
    return job;
  }
  /** Requests a scheduled device restart after `delayMs` milliseconds. */
  async restart(delayMs = 250, options: RequestOptions = {}): Promise<number> {
    const f = await this.getSession("any").request(
      Channel.CONTROL,
      C.RESTART,
      new Writer().u32(delayMs).finish(),
      options,
    );
    check(f.type === C.RESTART && f.payload.length === 4, "Unexpected restart response");
    return new Reader(f.payload).u32();
  }
  /** Reads FreeRTOS task stack high-water marks across active tasks. */
  async taskMemory(options: RequestOptions = {}) {
    const f = await this.getSession("any", Capability.TASK_MEMORY).request(
      Channel.CONTROL,
      C.TASKS_REQUEST,
      undefined,
      { ...options, readOnly: true },
    );
    check(f.type === C.TASKS_RESPONSE, "Unexpected tasks response");
    const r = new Reader(f.payload),
      uptimeUs = r.u64(),
      count = r.u16();
    check(count <= 128 && r.u16() === 0, "Invalid task snapshot");
    const tasks = Array.from({ length: count }, () => ({ taskNumber: r.u32(), stackFreeMinBytes: r.u32() }));
    r.end();
    return { uptimeUs, tasks };
  }
  /** Performs a single-shot monotonic clock offset and round-trip measurement. */
  async syncClock(options: RequestOptions = {}) {
    const t1 = BigInt(Math.round(performance.now() * 1e6));
    const f = await this.getSession("any", Capability.TIME_SYNC).request(
      Channel.CONTROL,
      C.TIME_SYNC_REQUEST,
      new Writer().u64(t1).finish(),
      { ...options, readOnly: true },
    );
    const t4 = BigInt(Math.round(performance.now() * 1e6));
    check(f.type === C.TIME_SYNC_RESPONSE, "Unexpected clock response");
    const r = new Reader(f.payload);
    check(r.u64() === t1, "Clock echo mismatch");
    const d2 = r.u64(),
      d3 = r.u64();
    r.end();
    return { offsetUs: Number(d2 + d3 - (t1 + t4) / 1000n) / 2, roundTripUs: Number((t4 - t1) / 1000n - (d3 - d2)) };
  }
  /** Sends a printable command line over the control text console. */
  consoleWrite(line: string, signal?: AbortSignal): Promise<void> {
    return this.getSession("control").consoleWrite(line, signal);
  }
}
/** Decodes a binary `JOB_STATUS` / `JOB_UPDATE` payload. */
export function decodeJob(payload: Uint8Array) {
  const r = new Reader(payload),
    jobId = r.u32(),
    kind = r.u16(),
    state = r.u8(),
    cancelled = r.u8(),
    progressPermille = r.u16();
  check(r.u16() === 0 && state <= 4 && cancelled <= 1 && progressPermille <= 1000, "Invalid job status");
  const result = r.i32();
  r.end();
  return { jobId, kind, state, cancelRequested: !!cancelled, progressPermille, result };
}
