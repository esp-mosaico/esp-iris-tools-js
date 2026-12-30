import { sha256 } from "@noble/hashes/sha2.js";
import { delay } from "../async";
import { check, hasControlChars, IrisError, OutcomeUnknownError, throwIfAborted } from "../errors";
import { hex, Reader, text, utf8, Writer } from "../protocol/bytes";
import { Capability, Channel, FileStatus, FileType as F } from "../protocol/constants";
import type { Frame } from "../protocol/frame";
import type { IrisSession, RequestOptions } from "../session/session";
import { dataSessionProvider, type DataSessionProvider, type SessionProvider } from "./control";
/** Error carrying the device's `FileStatus` code from a failed file operation. */
export class FileServiceError extends IrisError {
  constructor(readonly status: number) {
    super("FILE", `File service status ${status}`);
  }
}
/** File or directory metadata returned by `stat()`, `list()`, `mkdir()`, `write()`, and `rename()`. */
export interface FileMetadata {
  kind: "file" | "directory";
  size: bigint;
  mtimeSeconds: bigint;
  etag: bigint;
}
/** Cumulative byte progress reported during file reads and writes. */
export interface TransferProgress {
  bytes: bigint;
  total: bigint;
}
/** Options for `FileService.write()`. */
export interface FileWriteOptions extends RequestOptions {
  overwrite?: boolean;
  ifMatch?: bigint;
  totalSize?: bigint;
  onProgress?: (progress: TransferProgress) => void;
}
/** Accepted input types for uploading files to the device. */
export type UploadSource = Blob | Uint8Array | AsyncIterable<Uint8Array>;
function pathPayload(volume: string, path: string): Uint8Array {
  check(/^[A-Za-z0-9_-]{1,15}$/.test(volume), "Invalid volume ID");
  check(
    !path.includes("\\") &&
      !hasControlChars(path) &&
      (path === "" || path.split("/").every(p => p !== "" && p !== "." && p !== "..")),
    "Invalid relative file path",
  );
  const v = utf8.encode(volume),
    p = utf8.encode(path);
  check(p.length <= 255, "File path too long");
  return new Writer().u8(v.length).u8(0).u16(p.length).bytes(v).bytes(p).finish();
}
function checked(f: Frame, type: number, streamId?: number): Reader {
  check(
    f.channel === Channel.FILE && f.type === type && (streamId === undefined || f.streamId === streamId),
    "Unexpected file response",
  );
  const r = new Reader(f.payload),
    status = r.u16();
  check(status <= FileStatus.HASH_MISMATCH, "Unknown file status");
  if (status) throw new FileServiceError(status);
  r.take(2);
  return r;
}
function metadata(r: Reader, list = false): FileMetadata & { nameLength: number } {
  const kind = r.u8(),
    nameLength = r.u8();
  check((list || nameLength === 0) && r.u16() === 0 && (kind === 1 || kind === 2), "Invalid file metadata");
  return { kind: kind === 1 ? "file" : "directory", nameLength, size: r.u64(), mtimeSeconds: r.u64(), etag: r.u64() };
}
async function* sourceChunks(source: UploadSource): AsyncGenerator<Uint8Array> {
  if (source instanceof Uint8Array) {
    yield source;
    return;
  }
  if (source instanceof Blob) {
    for (let offset = 0; offset < source.size; offset += 65536)
      yield new Uint8Array(await source.slice(offset, offset + 65536).arrayBuffer());
  } else yield* source;
}
/** Filesystem operations on device volumes (such as `nand`) over a data-capable link. */
export class FileService {
  constructor(
    getSession: SessionProvider,
    private readonly acquireData: DataSessionProvider = dataSessionProvider(getSession),
  ) {}
  private session(options: RequestOptions) {
    return this.acquireData(Capability.FILE, options);
  }
  private async requestWithBusyRetry(
    s: IrisSession,
    type: number,
    payload: Uint8Array | undefined,
    expectedType: number,
    options: RequestOptions = {},
    maxAttempts = 10,
  ): Promise<{ frame: Frame; reader: Reader }> {
    const deadline = options.timeoutMs !== undefined ? performance.now() + options.timeoutMs : undefined;
    for (let attempt = 0; ; attempt++) {
      throwIfAborted(options.signal);
      const remaining = deadline !== undefined ? Math.max(1, Math.ceil(deadline - performance.now())) : undefined;
      try {
        const frame = await s.request(
          Channel.FILE,
          type,
          payload,
          remaining !== undefined ? { ...options, timeoutMs: remaining } : options,
        );
        return { frame, reader: checked(frame, expectedType, options.streamId) };
      } catch (error) {
        if (
          !(error instanceof FileServiceError) ||
          error.status !== FileStatus.BUSY ||
          s.state !== "ready" ||
          options.signal?.aborted ||
          attempt >= maxAttempts
        ) {
          throw error;
        }
        const backoff = Math.min(50 * (attempt + 1), 200);
        const wait = deadline !== undefined ? Math.min(backoff, deadline - performance.now()) : backoff;
        if (wait <= 0) throw error;
        await delay(wait, options.signal);
      }
    }
  }
  /** Lists mounted file volumes and negotiated transfer limits. */
  async volumes(options: RequestOptions = {}) {
    const { session: s, release } = await this.session(options);
    try {
      const { reader: r } = await this.requestWithBusyRetry(s, F.VOLUMES_REQUEST, undefined, F.VOLUMES_RESPONSE, {
        ...options,
        readOnly: true,
      });
      const chunkMax = r.u16(),
        pathMax = r.u16(),
        count = r.u8();
      check(r.take(3).every(b => b === 0) && chunkMax > 0, "Invalid file volume bounds");
      const volumes = Array.from({ length: count }, () => {
        const size = r.u8();
        check(size > 0 && r.u8() === 0, "Invalid volume");
        const capabilities = r.u16();
        return { id: text.decode(r.take(size)), capabilities };
      });
      r.end();
      return { chunkMax, pathMax, volumes };
    } finally {
      release();
    }
  }
  /** Reads metadata for a file or directory within a volume. */
  async stat(volume: string, path: string, options: RequestOptions = {}): Promise<FileMetadata> {
    const { session: s, release } = await this.session(options);
    try {
      const { reader: r } = await this.requestWithBusyRetry(
        s,
        F.STAT_REQUEST,
        pathPayload(volume, path),
        F.STAT_RESPONSE,
        { ...options, readOnly: true },
      );
      const m = metadata(r);
      r.end();
      return m;
    } finally {
      release();
    }
  }
  /** Streams directory entries under `volume` and `path`. */
  async *list(
    volume: string,
    path = "",
    options: RequestOptions = {},
  ): AsyncGenerator<FileMetadata & { name: string }> {
    const { session: s, release } = await this.session(options);
    try {
      const { frame: opened, reader: r } = await this.requestWithBusyRetry(
        s,
        F.LIST_OPEN,
        pathPayload(volume, path),
        F.LIST_OPENED,
        options,
      );
      const id = r.u32();
      r.end();
      check(id > 0 && opened.streamId === id, "Invalid directory stream");
      try {
        while (true) {
          const f = await s.request(Channel.FILE, F.LIST_NEXT, undefined, { ...options, streamId: id, readOnly: true });
          const page = checked(f, F.LIST_DATA, id),
            ended = (f.payload[2]! & 1) !== 0,
            count = f.payload[3]!;
          check(count <= 1, "Invalid directory page");
          if (count) {
            const m = metadata(page, true),
              name = new TextDecoder("utf-8", { fatal: true }).decode(page.take(m.nameLength));
            page.end();
            yield { ...m, name };
          } else {
            page.end();
            check(ended, "Empty nonterminal directory page");
          }
          if (ended) return;
        }
      } finally {
        await s.request(Channel.FILE, F.CLOSE, undefined, { streamId: id, timeoutMs: 2000 }).catch(() => {});
      }
    } finally {
      release();
    }
  }
  /** Streams file contents in chunks starting at `options.offset`. */
  async *read(
    volume: string,
    path: string,
    options: RequestOptions & { offset?: bigint; length?: bigint; onProgress?: (p: TransferProgress) => void } = {},
  ): AsyncGenerator<Uint8Array> {
    const { session: s, release } = await this.session(options);
    try {
      const { frame: opened, reader: r } = await this.requestWithBusyRetry(
        s,
        F.READ_OPEN,
        pathPayload(volume, path),
        F.READ_OPENED,
        options,
      );
      const id = r.u32(),
        total = r.u64();
      r.u64();
      r.u64();
      const advertisedMax = r.u16(),
        max = Math.min(advertisedMax, s.info!.maxPayload - 20);
      check(id > 0 && opened.streamId === id && max > 0 && r.u16() === 0, "Invalid read stream");
      r.end();
      try {
        let offset = options.offset ?? 0n;
        check(
          offset >= 0n && offset <= total && (options.length === undefined || options.length >= 0n),
          "Invalid read range",
        );
        const end = options.length === undefined || offset + options.length > total ? total : offset + options.length;
        while (offset < end) {
          const size = Number(end - offset > BigInt(max) ? BigInt(max) : end - offset);
          const f = await s.request(Channel.FILE, F.READ, new Writer().u64(offset).u16(size).u16(0).finish(), {
            ...options,
            streamId: id,
            readOnly: true,
          });
          const data = checked(f, F.DATA, id);
          check(data.u64() === offset && data.u64() === total, "File offset/size mismatch");
          const chunk = data.take(f.payload.length - data.offset);
          check(chunk.length > 0 && chunk.length <= size, "Invalid read chunk");
          offset += BigInt(chunk.length);
          options.onProgress?.({ bytes: offset, total });
          yield chunk;
        }
      } finally {
        await s.request(Channel.FILE, F.CLOSE, undefined, { streamId: id, timeoutMs: 2000 }).catch(() => {});
      }
    } finally {
      release();
    }
  }
  /** Downloads a file completely into an in-memory `Blob` (default limit: 32 MiB). */
  async readBlob(volume: string, path: string, options: RequestOptions & { maxBytes?: number } = {}): Promise<Blob> {
    const parts: ArrayBuffer[] = [];
    let size = 0;
    for await (const bytes of this.read(volume, path, options)) {
      size += bytes.length;
      check(size <= (options.maxBytes ?? 32 * 1024 * 1024), "Download exceeds memory bound; use read() streaming");
      parts.push(bytes.slice().buffer);
    }
    return new Blob(parts);
  }
  private async writeStatus(s: IrisSession, id: number) {
    const { reader: r } = await this.requestWithBusyRetry(
      s,
      F.WRITE_STATUS,
      undefined,
      F.WRITE_STATUS_RESPONSE,
      { streamId: id, readOnly: true },
      11,
    );
    const committed = r.u64(),
      expected = r.u64(),
      state = r.u8();
    check(state >= 1 && state <= 3 && r.take(3).every(b => !b), "Invalid write status");
    const result = r.u16();
    check(result <= 14 && r.u16() === 0, "Invalid write result");
    r.end();
    return { committed, expected, state, result };
  }
  /** Uploads a file with SHA-256 commit verification and optional `ifMatch` etag check. */
  async write(
    volume: string,
    path: string,
    source: UploadSource,
    options: FileWriteOptions = {},
  ): Promise<FileMetadata & { sha256: string }> {
    const { session: s, release } = await this.session(options);
    try {
      const total =
        source instanceof Blob
          ? BigInt(source.size)
          : source instanceof Uint8Array
            ? BigInt(source.length)
            : options.totalSize;
      check(total !== undefined && total >= 0n && total < 1n << 63n, "An accurate totalSize is required");
      const flags = (options.overwrite ? 1 : 0) | (options.ifMatch !== undefined ? 2 : 0);
      const { frame: opened, reader: r } = await this.requestWithBusyRetry(
        s,
        F.WRITE_OPEN,
        new Writer()
          .bytes(pathPayload(volume, path))
          .u64(total)
          .u64(options.ifMatch ?? 0n)
          .u16(flags)
          .u16(0)
          .finish(),
        F.WRITE_OPENED,
        options,
      );
      const id = r.u32(),
        chunkMax = r.u16();
      check(id > 0 && id === opened.streamId && chunkMax > 0 && r.u16() === 0, "Invalid write stream");
      r.end();
      const max = Math.min(chunkMax, s.info!.maxPayload - 12),
        hash = sha256.create();
      check(max > 0, "Invalid write chunk size");
      let offset = 0n,
        complete = false;
      try {
        for await (const chunk of sourceChunks(source)) {
          throwIfAborted(options.signal);
          check(offset + BigInt(chunk.length) <= total, "Upload exceeds declared length");
          for (let i = 0; i < chunk.length; i += max) {
            const part = chunk.subarray(i, i + max),
              target = offset + BigInt(part.length);
            const message = new Writer().u64(offset).u16(part.length).u16(0).bytes(part).finish();
            for (let attempt = 0; ; attempt++) {
              try {
                const ack = checked(
                  await s.request(Channel.FILE, F.WRITE, message, {
                    ...options,
                    streamId: id,
                    timeoutMs: options.timeoutMs ?? 10000,
                  }),
                  F.WRITE_ACK,
                  id,
                );
                check(ack.u64() === target, "Invalid committed file offset");
                ack.end();
                break;
              } catch (error) {
                if (!(error instanceof OutcomeUnknownError) || s.state !== "ready" || options.signal?.aborted)
                  throw error;
                const state = await this.writeStatus(s, id);
                check(state.expected === total && state.state === 1, "Write receipt changed");
                if (state.committed === target) break;
                if (state.committed !== offset || attempt > 0) throw error;
                // Only a verified receipt permits this offset-specific retry, on the same session.
              }
            }
            hash.update(part);
            offset = target;
            options.onProgress?.({ bytes: offset, total });
          }
        }
        check(offset === total, "Upload shorter than declared length");
        const digest = hash.digest();
        try {
          const committed = checked(
            await s.request(Channel.FILE, F.COMMIT, digest, {
              ...options,
              streamId: id,
              timeoutMs: options.timeoutMs ?? 15000,
            }),
            F.COMMIT_RESPONSE,
            id,
          );
          const result = metadata(committed);
          committed.end();
          complete = true;
          return { ...result, sha256: hex(digest) };
        } catch (error) {
          if (!(error instanceof OutcomeUnknownError) || s.state !== "ready" || options.signal?.aborted) throw error;
          const state = await this.writeStatus(s, id);
          if (state.state !== 2 || state.result !== 0 || state.committed !== total || state.expected !== total)
            throw error;
          complete = true;
          const f = await s.request(Channel.FILE, F.STAT_REQUEST, pathPayload(volume, path), { readOnly: true });
          const rr = checked(f, F.STAT_RESPONSE),
            m = metadata(rr);
          rr.end();
          return { ...m, sha256: hex(digest) };
        }
      } finally {
        if (!complete)
          await s.request(Channel.FILE, F.ABORT, undefined, { streamId: id, timeoutMs: 2000 }).catch(() => {});
      }
    } finally {
      release();
    }
  }
  /** Creates a directory at `path` inside `volume`. */
  async mkdir(volume: string, path: string, options: RequestOptions = {}): Promise<FileMetadata> {
    const { session: s, release } = await this.session(options);
    try {
      const { reader: r } = await this.requestWithBusyRetry(
        s,
        F.MKDIR,
        pathPayload(volume, path),
        F.MKDIR_RESPONSE,
        options,
      );
      const result = metadata(r);
      r.end();
      return result;
    } finally {
      release();
    }
  }
  /** Deletes a file or empty directory at `path` inside `volume`. */
  async delete(volume: string, path: string, options: RequestOptions = {}): Promise<void> {
    const { session: s, release } = await this.session(options);
    try {
      (
        await this.requestWithBusyRetry(s, F.DELETE, pathPayload(volume, path), F.DELETE_RESPONSE, options)
      ).reader.end();
    } finally {
      release();
    }
  }
  /** Renames or moves a file or directory within `volume`. */
  async rename(
    volume: string,
    source: string,
    destination: string,
    options: RequestOptions = {},
  ): Promise<FileMetadata> {
    pathPayload(volume, source);
    pathPayload(volume, destination);
    const v = utf8.encode(volume),
      a = utf8.encode(source),
      b = utf8.encode(destination);
    const message = new Writer()
      .u8(v.length)
      .u8(0)
      .u16(a.length)
      .u16(b.length)
      .u16(0)
      .bytes(v)
      .bytes(a)
      .bytes(b)
      .finish();
    const { session: s, release } = await this.session(options);
    try {
      const { reader: r } = await this.requestWithBusyRetry(s, F.RENAME, message, F.RENAME_RESPONSE, options),
        result = metadata(r);
      r.end();
      return result;
    } finally {
      release();
    }
  }
}
