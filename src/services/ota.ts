import { sha256 } from "@noble/hashes/sha2.js";
import { Mutex } from "../async";
import { CHIP_TARGETS, inspectFirmware } from "../bundle/firmware";
import { check, DeviceError, OutcomeUnknownError, throwIfAborted } from "../errors";
import { hex, Reader, text, utf8, Writer } from "../protocol/bytes";
import { Capability, Channel, ControlType, OtaType as O } from "../protocol/constants";
import type { IrisSession, RequestOptions } from "../session/session";
import { decodeJob, dataSessionProvider, type DataSessionProvider, type SessionProvider } from "./control";
/** Options for `OtaService.transfer()`. */
export interface OtaOptions extends RequestOptions {
  onProgress?: (progress: { stage: string; bytes: number; total: number }) => void;
}
/** Single-image ESP application OTA transfer and status service. */
export class OtaService {
  private operation = new Mutex();
  constructor(
    private readonly getSession: SessionProvider,
    private readonly acquireData: DataSessionProvider = dataSessionProvider(getSession),
  ) {}
  private async sessionStatus(s: IrisSession, options: RequestOptions = {}) {
    const f = await s.request(Channel.OTA, O.STATUS, undefined, { ...options, readOnly: true });
    check(f.type === O.STATUS, "Unexpected OTA status");
    const r = new Reader(f.payload),
      jobId = r.u32(),
      total = r.u32(),
      received = r.u32(),
      progressPermille = r.u16(),
      active = r.u8(),
      length = r.u8(),
      result = r.i32();
    const partition = text.decode(r.take(length));
    r.end();
    check(active <= 1 && progressPermille <= 1000 && received <= total, "Invalid OTA status");
    return { jobId, total, received, progressPermille, active: !!active, result, partition };
  }
  /** Queries active or last OTA job status from the device. */
  status(options: RequestOptions = {}) {
    return this.sessionStatus(this.getSession("any", Capability.OTA), options);
  }
  /** Transfer a single ESP application image. This receipt does not assert post-reboot health. */
  transfer(source: Blob | Uint8Array, options: OtaOptions = {}) {
    return this.operation.run(async () => {
      check((source instanceof Blob ? source.size : source.length) <= 16 * 1024 * 1024, "OTA image exceeds 16 MiB");
      throwIfAborted(options.signal);
      const image = source instanceof Blob ? new Uint8Array(await source.arrayBuffer()) : source.slice(),
        firmware = inspectFirmware(image),
        digest = sha256(image);
      const { session: s, release } = await this.acquireData(Capability.OTA, options);
      try {
        const info = s.info!;
        check(info.chipTarget === CHIP_TARGETS[firmware.chipId], "OTA chip mismatch");
        if (info.capabilities & Capability.OTA_PROJECT_NAME_MATCH)
          check(info.projectName === firmware.projectName, "OTA project mismatch");
        const project = utf8.encode(firmware.projectName),
          version = utf8.encode(firmware.version);
        check(project.length <= 32 && version.length <= 32, "OTA identity too long");
        const message = new Writer()
          .u32(image.length)
          .bytes(digest)
          .u8(project.length)
          .u8(version.length)
          .u16(0)
          .bytes(project)
          .bytes(version)
          .finish();
        options.onProgress?.({ stage: "erasing", bytes: 0, total: image.length });
        let ending = false;
        try {
          const opened = await s.request(Channel.OTA, O.BEGIN, message, {
            ...options,
            timeoutMs: Math.max(120000, options.timeoutMs ?? 0),
          });
          check(opened.type === O.BEGIN_RESPONSE, "Invalid OTA BEGIN response");
          const r = new Reader(opened.payload),
            jobId = r.u32();
          check(jobId > 0 && r.u32() === image.length, "Invalid OTA identity");
          const max = Math.min(r.u16(), info.maxPayload - 4),
            labelLength = r.u8();
          const partition = text.decode(r.take(labelLength));
          r.end();
          check(max > 0, "Invalid OTA chunk size");
          let offset = 0;
          while (offset < image.length) {
            throwIfAborted(options.signal);
            const chunk = image.subarray(offset, offset + max),
              target = offset + chunk.length;
            for (let attempt = 0; ; attempt++) {
              try {
                const f = await s.request(Channel.OTA, O.DATA, new Writer().u32(offset).bytes(chunk).finish(), options);
                check(f.type === O.DATA_RESPONSE, "Invalid OTA DATA response");
                const ack = new Reader(f.payload);
                check(ack.u32() === target && ack.u16() <= 1000 && ack.u16() === 0, "Invalid OTA receipt");
                ack.end();
                break;
              } catch (error) {
                if (!(error instanceof OutcomeUnknownError) || s.state !== "ready" || options.signal?.aborted)
                  throw error;
                const status = await this.sessionStatus(s);
                check(
                  status.active && status.jobId === jobId && status.total === image.length,
                  "OTA status identity mismatch",
                );
                if (status.received === target) break;
                if (status.received !== offset || attempt > 0) throw error;
              }
            }
            offset = target;
            options.onProgress?.({ stage: "transferring", bytes: offset, total: image.length });
          }
          options.onProgress?.({ stage: "verifying", bytes: image.length, total: image.length });
          throwIfAborted(options.signal);
          ending = true;
          let completion: "end-response" | "device-job" | "unknown" = "end-response";
          try {
            const f = await s.request(Channel.OTA, O.END, undefined, options);
            check(f.type === O.END_RESPONSE, "Invalid OTA END response");
            const end = new Reader(f.payload);
            check(end.u32() === jobId, "OTA job mismatch");
            const result = end.i32();
            end.end();
            if (result) throw new DeviceError(result);
          } catch (error) {
            if (!(error instanceof OutcomeUnknownError)) throw error;
            completion = "unknown";
            if (s.state === "ready" && !options.signal?.aborted) {
              const frame = await s
                .request(Channel.CONTROL, ControlType.JOB_QUERY, new Writer().u32(jobId).finish(), { readOnly: true })
                .catch(() => undefined);
              if (frame?.type === ControlType.JOB_STATUS) {
                const job = decodeJob(frame.payload);
                if (job.jobId === jobId && job.state === 2 && job.result === 0) completion = "device-job";
              }
            }
          }
          return { jobId, bytes: image.length, sha256: hex(digest), partition, firmware, completion };
        } catch (error) {
          if (!ending && s.state === "ready")
            await s.request(Channel.OTA, O.CANCEL, undefined, { timeoutMs: 2000 }).catch(() => {});
          throw error;
        }
      } finally {
        release();
      }
    });
  }
}
