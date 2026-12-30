import { Mutex } from "../async";
import { bundleData, ComponentKind, type IrisFwBundle } from "../bundle/model";
import { check, DeviceError, OutcomeUnknownError, throwIfAborted } from "../errors";
import { equal, hex, Reader, unhex, Writer } from "../protocol/bytes";
import { Capability, Channel, SystemUpdateType as U } from "../protocol/constants";
import type { Frame } from "../protocol/frame";
import type { IrisSession, RequestOptions } from "../session/session";
import { dataSessionProvider, type DataSessionProvider, type SessionProvider } from "./control";
/** Progress payload emitted during `SystemUpdateService.transfer()`. */
export interface UpdateProgress {
  stage: "preparing" | "erasing" | "transferring" | "verifying" | "committing";
  bytes: number;
  total: number;
  componentId?: number;
}
/** Options for `SystemUpdateService.transfer()`. */
export interface UpdateOptions extends RequestOptions {
  operationId?: Uint8Array;
  onProgress?: (progress: UpdateProgress) => void;
}
/** Receipt returned after transferring an `.irisfw` bundle; does not guarantee post-reboot acceptance. */
export interface UpdateReceipt {
  operationId: string;
  jobId: number;
  bytes: number;
  completion: "commit-response" | "device-status" | "unknown";
}
function response(frame: Frame, type: number, id?: Uint8Array): Reader {
  check(frame.channel === Channel.SYSTEM_UPDATE && frame.type === type, "Unexpected System Update response");
  const r = new Reader(frame.payload);
  if (id) check(equal(r.take(16), id), "Update operation mismatch");
  return r;
}
/** Lower-level `.irisfw` System Update transfer, status, and inventory service. */
export class SystemUpdateService {
  private operation = new Mutex();
  constructor(
    private readonly getSession: SessionProvider,
    private readonly acquireData: DataSessionProvider = dataSessionProvider(getSession),
  ) {}
  private async sessionStatus(s: IrisSession, options: RequestOptions = {}) {
    const f = await s.request(Channel.SYSTEM_UPDATE, U.STATUS, undefined, { ...options, readOnly: true });
    const r = response(f, U.STATUS_RESPONSE);
    const operationId = hex(r.take(16)),
      jobId = r.u32(),
      phase = r.u8(),
      componentCount = r.u8(),
      completedComponents = r.u8(),
      activeComponentId = r.u8();
    const bytesReceived = r.u32(),
      bytesTotal = r.u32(),
      result = r.i32();
    r.end();
    check(phase <= 7 && completedComponents <= componentCount, "Invalid System Update status");
    return {
      operationId,
      jobId,
      phase,
      componentCount,
      completedComponents,
      activeComponentId,
      bytesReceived,
      bytesTotal,
      result,
    };
  }
  /** Queries current System Update state from the device. */
  status(options: RequestOptions = {}) {
    return this.sessionStatus(this.getSession("any", Capability.SYSTEM_UPDATE), options);
  }
  /** Queries installed layout, bootloader/partition-table hashes, and last update operation record. */
  async inventory(options: RequestOptions = {}) {
    const s = this.getSession("any", Capability.SYSTEM_INVENTORY);
    const f = await s.request(Channel.SYSTEM_UPDATE, U.INVENTORY, undefined, { ...options, readOnly: true });
    const r = response(f, U.INVENTORY_RESPONSE);
    const flags = r.u32(),
      layoutVersion = r.u32(),
      bootloader = hex(r.take(32)),
      table = hex(r.take(32)),
      lastOperationId = hex(r.take(16)),
      lastResult = r.i32();
    r.end();
    return {
      flags,
      layoutVersion,
      bootloaderSha256: flags & 1 ? bootloader : undefined,
      partitionTableSha256: flags & 2 ? table : undefined,
      lastOperationId: flags & 4 ? lastOperationId : undefined,
      lastResult,
    };
  }
  /** Transfers an inspected `.irisfw` bundle to Recovery over a data link. */
  transfer(bundle: IrisFwBundle, options: UpdateOptions = {}): Promise<UpdateReceipt> {
    return this.operation.run(() => this.perform(bundle, options), options.signal);
  }
  private async perform(bundle: IrisFwBundle, options: UpdateOptions): Promise<UpdateReceipt> {
    const data = bundleData(bundle),
      { session: s, release } = await this.acquireData(Capability.SYSTEM_UPDATE, options);
    try {
      check(s.info?.firmwareRole === 2, "System Update requires Recovery firmware");
      throwIfAborted(options.signal);
      const id = options.operationId?.slice() ?? crypto.getRandomValues(new Uint8Array(16));
      check(id.length === 16 && id.some(Boolean), "Invalid update operation ID");
      const op = hex(id),
        total = bundle.components.reduce((n, c) => n + c.size, 0);
      let bytes = 0,
        jobId = 0,
        begun = false,
        committing = false;
      const request = (type: number, payload: Uint8Array) =>
        s.request(Channel.SYSTEM_UPDATE, type, payload, { ...options, timeoutMs: options.timeoutMs ?? 60000 });
      const progress = (stage: UpdateProgress["stage"], componentId?: number, partial = 0) =>
        options.onProgress?.({ stage, componentId, bytes: bytes + partial, total });
      const begin = new Writer()
        .bytes(id)
        .u16(data.manifest.length)
        .u16(data.signature.length)
        .u8(bundle.components.length)
        .u8(0)
        .u16(0)
        .bytes(unhex(bundle.manifestSha256))
        .bytes(data.manifest)
        .bytes(data.signature)
        .finish();
      try {
        progress("preparing");
        let first: Frame;
        begun = true;
        try {
          first = await request(U.BEGIN, begin);
        } catch (error) {
          if (!(error instanceof OutcomeUnknownError) || options.signal?.aborted || s.state !== "ready") throw error;
          const status = await this.sessionStatus(s);
          check(
            status.operationId === op &&
              status.phase === 1 &&
              status.componentCount === bundle.components.length &&
              !status.completedComponents &&
              !status.activeComponentId,
            "Unknown update preparation outcome",
          );
          first = await request(U.BEGIN, begin);
        }
        const r = response(first, U.BEGIN_RESPONSE, id);
        jobId = r.u32();
        const chunkMax = r.u16();
        check(
          jobId > 0 && chunkMax > 0 && r.u8() === bundle.components.length && r.u8() === 0,
          "Invalid update preparation",
        );
        r.end();
        for (let index = 0; index < bundle.components.length; index++) {
          const c = bundle.components[index]!,
            content = data.components.get(c.id)!;
          progress("erasing", c.id);
          const descriptor = new Writer()
            .bytes(id)
            .u8(c.id)
            .u8(ComponentKind[c.kind])
            .u16(c.flags)
            .u32(c.targetOffset)
            .u32(c.size)
            .bytes(unhex(c.sha256))
            .finish();
          const opened = response(await request(U.COMPONENT_BEGIN, descriptor), U.COMPONENT_BEGIN_RESPONSE, id);
          check(opened.u8() === c.id && opened.u8() === ComponentKind[c.kind], "Update component mismatch");
          const accepted = opened.u16();
          check(accepted > 0 && opened.u32() === c.size, "Invalid component bounds");
          opened.end();
          const size = Math.min(accepted, chunkMax, s.info!.maxPayload - 24);
          check(size > 0, "Invalid update chunk size");
          let offset = 0;
          while (offset < c.size) {
            throwIfAborted(options.signal);
            const chunk = content.subarray(offset, offset + size),
              target = offset + chunk.length;
            const message = new Writer().bytes(id).u8(c.id).u8(0).u16(0).u32(offset).bytes(chunk).finish();
            for (let attempt = 0; ; attempt++) {
              try {
                const ack = response(await request(U.DATA, message), U.DATA_RESPONSE, id);
                check(
                  ack.u8() === c.id && ack.u8() === 0 && ack.u16() <= 1000 && ack.u32() === target,
                  "Invalid update write receipt",
                );
                ack.end();
                break;
              } catch (error) {
                if (!(error instanceof OutcomeUnknownError) || options.signal?.aborted || s.state !== "ready")
                  throw error;
                const status = await this.sessionStatus(s);
                check(
                  status.operationId === op && status.phase === 2 && status.activeComponentId === c.id,
                  "Update status does not match transfer",
                );
                if (status.bytesReceived === target) break;
                if (status.bytesReceived !== offset || attempt > 0) throw error;
              }
            }
            offset = target;
            progress("transferring", c.id, offset);
          }
          progress("verifying", c.id, c.size);
          const ended = response(
            await request(U.COMPONENT_END, new Writer().bytes(id).u8(c.id).bytes(new Uint8Array(3)).finish()),
            U.COMPONENT_END_RESPONSE,
            id,
          );
          check(ended.u8() === c.id && ended.u8() === index + 1, "Invalid component completion");
          ended.u16();
          const result = ended.i32();
          ended.end();
          if (result) throw new DeviceError(result);
          bytes += c.size;
        }
        progress("committing");
        throwIfAborted(options.signal);
        committing = true;
        try {
          const committed = response(await request(U.COMMIT, id), U.COMMIT_RESPONSE, id);
          check(committed.u32() === jobId, "Commit job mismatch");
          const result = committed.i32();
          committed.end();
          if (result) throw new DeviceError(result);
          return { operationId: op, jobId, bytes, completion: "commit-response" };
        } catch (error) {
          if (!(error instanceof OutcomeUnknownError)) throw error;
          if (s.state === "ready" && !options.signal?.aborted) {
            try {
              const status = await this.sessionStatus(s);
              if (status.operationId === op && status.phase === 5 && status.result === 0)
                return { operationId: op, jobId, bytes, completion: "device-status" };
            } catch {
              /* A reboot can interrupt status as well. Final acceptance belongs to the workflow. */
            }
          }
          return { operationId: op, jobId, bytes, completion: "unknown" };
        }
      } catch (error) {
        if (begun && !committing && s.state === "ready")
          await s.request(Channel.SYSTEM_UPDATE, U.CANCEL, id, { timeoutMs: 2000 }).catch(() => {});
        throw error;
      }
    } finally {
      release();
    }
  }
}
