import { check } from "../errors";
import { text, utf8 } from "./bytes";
import { MAX_WIRE_FRAME } from "./constants";
import { decodeFrame, encodeFrame, type Frame, type FrameInput } from "./frame";
export const MAX_RECORD = 5476;
export function encodeRecord(frame: FrameInput, request = true): Uint8Array {
  const wire = encodeFrame(frame);
  return utf8.encode(`${request ? "iris @" : "@iris/0.2 "}${btoa(String.fromCharCode(...wire))}\r\n`);
}
export function decodeRecord(record: Uint8Array, request = false): Frame {
  check(record.length <= MAX_RECORD, "Console record too long");
  const prefix = request ? "iris @" : "@iris/0.2 ";
  const line = text.decode(record).replace(/\n$/, "").replace(/\r$/, "");
  check(line.startsWith(prefix), "Not an Iris console record");
  const encoded = line.slice(prefix.length);
  check(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded), "Invalid Base64");
  const raw = atob(encoded);
  check(btoa(raw) === encoded, "Noncanonical Base64");
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  check(bytes.length <= MAX_WIRE_FRAME && bytes.at(-1) === 0, "Invalid console frame boundary");
  return decodeFrame(bytes.subarray(0, -1));
}
export class ConsoleDecoder {
  invalidRecords = 0;
  private bytes: number[] = [];
  private overlong = false;
  constructor(private readonly request = false) {}
  feed(data: Uint8Array): (Frame | Uint8Array)[] {
    const out: (Frame | Uint8Array)[] = [];
    for (const b of data) {
      this.bytes.push(b);
      if (b === 10) {
        const record = Uint8Array.from(this.bytes);
        this.bytes = [];
        const machine = text.decode(record.subarray(0, 10)).startsWith(this.request ? "iris @" : "@iris/0.2 ");
        if (!this.overlong && machine) {
          try {
            out.push(decodeRecord(record, this.request));
          } catch {
            this.invalidRecords++;
            out.push(record);
          }
        } else out.push(record);
        this.overlong = false;
      } else if (this.bytes.length >= MAX_RECORD) {
        if (
          !this.overlong &&
          text.decode(Uint8Array.from(this.bytes.slice(0, 10))).startsWith(this.request ? "iris @" : "@iris/0.2 ")
        )
          this.invalidRecords++;
        out.push(Uint8Array.from(this.bytes));
        this.bytes = [];
        this.overlong = true;
      }
    }
    return out;
  }
  finish(): Uint8Array {
    const out = Uint8Array.from(this.bytes);
    this.bytes = [];
    this.overlong = false;
    return out;
  }
}
