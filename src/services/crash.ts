import { check } from "../errors";
import { Reader, Writer } from "../protocol/bytes";
import { Capability, Channel, CrashType as C, TlvTag as T } from "../protocol/constants";
import { decodeTlv, tlvNumber, tlvText } from "../protocol/tlv";
import type { IrisSession, RequestOptions } from "../session/session";
import type { SessionProvider } from "./control";
/** Crash metadata and chunked core dump reader service. */
export class CrashService {
  constructor(private readonly getSession: SessionProvider) {}
  /** Queries whether a valid core dump is stored on the device along with its panic reason. */
  async metadata(options: RequestOptions = {}) {
    return this.sessionMetadata(this.getSession("any", Capability.CRASH), options);
  }
  private async sessionMetadata(s: IrisSession, options: RequestOptions) {
    const f = await s.request(Channel.CRASH, C.METADATA_REQUEST, undefined, { ...options, readOnly: true });
    check(f.type === C.METADATA_RESPONSE, "Invalid crash metadata response");
    const fields = decodeTlv(f.payload);
    return {
      fields,
      present: !!tlvNumber(fields, T.CORE_DUMP_PRESENT, 1),
      valid: !!tlvNumber(fields, T.CORE_DUMP_VALID, 1),
      size: tlvNumber(fields, T.CORE_DUMP_SIZE, 4),
      chunkMax: tlvNumber(fields, T.CORE_DUMP_CHUNK_MAX, 4, 1024),
      panicReason: tlvText(fields, T.PANIC_REASON),
    };
  }
  /** Streams the stored core dump binary in validated chunks. */
  async *read(options: RequestOptions = {}): AsyncGenerator<Uint8Array> {
    const s = this.getSession("any", Capability.CRASH),
      release = s.holdWireMode();
    try {
      const meta = await this.sessionMetadata(s, options);
      check(meta.present && meta.valid && meta.chunkMax > 0, "No valid core dump");
      let offset = 0;
      while (offset < meta.size) {
        const max = Math.min(meta.chunkMax, 2048, s.info!.maxPayload - 8, meta.size - offset);
        check(max > 0, "Invalid core dump bounds");
        const f = await s.request(Channel.CRASH, C.READ_REQUEST, new Writer().u32(offset).u16(max).u16(0).finish(), {
          ...options,
          readOnly: true,
        });
        check(f.type === C.READ_RESPONSE, "Invalid core dump response");
        const r = new Reader(f.payload);
        check(r.u32() === offset && r.u32() === meta.size, "Core dump range changed");
        const chunk = r.take(f.payload.length - 8);
        check(chunk.length > 0 && chunk.length <= max, "Invalid core dump chunk");
        offset += chunk.length;
        yield chunk;
      }
    } finally {
      release();
    }
  }
}
