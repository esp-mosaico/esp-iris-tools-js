# esp-iris-tools

English | [简体中文](./README.zh-CN.md)

Browser-side SDK for **ESP-Iris 0.3** (wire version 2, compatible with ESP-Iris 0.2). It connects directly to ESP-Iris devices over **WebUSB** by default to provide RPC, file management, OTA, System Update, live screen/audio media, and crash diagnostics, while also supporting **Web Serial** console, dual-CDC, and switchable CDC0 links. Mosaico / Vibe Mode extensions are exposed via a dedicated entry point. No Node.js runtime or Python Gateway is required.

## Installation & Environment

```sh
pnpm add esp-iris-tools
# or
npm install esp-iris-tools
```

Targets desktop browsers with **WebUSB** support served over **HTTPS** or `localhost`. Feature-detect `navigator.usb` at runtime; initial device selection requires a user gesture, and previously authorized devices can be enumerated via `getDevices()`. When embedded inside an `<iframe>`, the host page must grant the `usb` Permissions Policy. For Web Serial, check `navigator.serial` and allow the `serial` Permissions Policy.

The current implementation uses **wire version 2**. WebUSB firmware exchanges binary Iris frames over a vendor bulk interface: on open, the SDK performs interface selection, `OPEN`/`STATUS` session control, and the Iris `HELLO`/owner handshake, sends `PING` keepalives every 2 seconds, and releases the session and USB device on close. In dual-CDC firmware, the control port carries text-framed Iris records alongside plain logs, and the data port carries binary frames. USB Serial/JTAG and UART links provide control-channel capabilities only and require matching the board's reset circuitry via serial signal options. Close or release ports in Python Gateway or serial monitors before connecting from the browser.

## Connection & Basic Operations

```ts
import { IrisClient } from "esp-iris-tools";

const client = new IrisClient();
const device = client.device;
device.on("connection", event => console.log(event));

// requestDevice() must be called directly inside a user gesture callback.
connectButton.onclick = async () => {
  const usbDevice = await client.requestDevice();
  await client.connectUSB(usbDevice);
  console.log(await device.control.status());
};

disconnectButton.onclick = () => client.close();
```

`new IrisClient()` defaults to WebUSB. `requestDevice()` filters by VID/PID `303a:4002` and vendor class/subclass/protocol `ff/00/00` by default, and accepts custom filter lists. `connectUSB(device, signal?)` connects an already-authorized `USBDevice` and establishes the binary data link. Pass the `usb` option to inject a custom `USBProvider` implementation.

### Linux USB Permissions

Access to USB device nodes requires read/write permission (serial groups such as `dialout`/`uucp` only cover tty devices).

To persist desktop user access across reconnects and reboots (including OTA automatic reconnection), save the following rule to `/etc/udev/rules.d/70-esp-iris.rules`, run `sudo udevadm control --reload-rules`, and replug the board:

```udev
SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="303a", ATTR{idProduct}=="4002", TAG+="uaccess"
```

For temporary session-only testing, you can place the rule under `/run/udev/rules.d/` instead (cleared on reboot), or grant permission to a single bus/device node found via `lsusb -d 303a:4002`: `sudo setfacl -m "u:$USER:rw" /dev/bus/usb/BBB/DDD` (expires when the device re-enumerates). On shared hosts, restrict the rule further by device serial number.

### Web Serial & Switchable CDC0

Applications explicitly using Web Serial can call `requestPort()`, `getPorts()`, `connect(port)`, and `onPortSelection`. On dual-CDC or switchable CDC0 firmware, once the control port is connected, devices advertising `CONSOLE_DATA_SWITCH` can automatically switch into binary mode to serve data requests, while a dedicated data port takes precedence when connected. Applications can also toggle modes manually via `device.enterDataMode()` / `device.exitDataMode()` and observe `device.wireMode` / `wireModeChanged`. Text console input is unavailable while binary mode is active. Legacy dual-CDC data ports and UART/JTAG control ports work with the same APIs. If WebUSB fails on older firmware, let the user switch explicitly to Web Serial mode.

```ts
const client = new IrisClient({
  transport: "webserial",
  serialOptions: { baudRate: 115200, signals: "preserve" },
});
const logDecoder = new TextDecoder();
client.device.on("console", bytes => console.log(logDecoder.decode(bytes, { stream: true })));
connectButton.onclick = async () => {
  const port = await client.requestPort();
  await client.connect(port); // Auto-detects control vs. data role by default
};
```

`requestPort()` filters by VID/PID `303a:4002` by default; pass `requestPort([])` to display all serial ports. Set `signals: "preserve"` for UART/JTAG depending on the board's reset circuit.

By default, `signals: "cdc"` asserts `DTR=true` and `RTS=false` without running a bootloader reset sequence. Verify open behavior on real hardware across target OSes and board circuits.

`connect(port)` auto-detects the link role via frame-validated `HELLO` messages rather than relying on picker labels or connection order. During detection it listens for a data `HELLO` first and, if needed, sends a read-only `iris hello` probe; unrecognized ports time out and close. Passing an explicit role (`connect(port, "control" | "data")`) is still supported and rejects mismatches before owner binding.

Control and data ports can be connected in any order; pairing validates device ID, boot ID, distinct session IDs, and the shared owner token. One `IrisClient` manages one device; create separate clients for multiple devices.

| Feature                                                                                    | Required Link                                        |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| Status, PING, RPC, jobs, clock sync, restart, crash, inventory, OTA / System Update status | Any link advertising the capability; prefers control |
| Text console read/write                                                                    | `control`                                            |
| Files, OTA, System Update, continuous media                                                | `data` (or switchable CDC0)                          |
| Screenshot                                                                                 | Any link with `SCREEN`; prefers `data` by default    |

A full `.irisfw` installation and post-reboot acceptance can run over a `data`-only link (including WebUSB), provided the running firmware and Recovery advertise the required capabilities. Requests pick their link before sending and never replay across links after failure, throwing a clear error if the required link or capability is missing. Use `device.supports(capability, "any" | "control" | "data")` to check online capabilities, `device.session("any")` to acquire an active session, or `device.session("control" | "data")` for an explicit role.

`device.info` retains the last observed device identity; `device.connected` reports whether at least one link is online; use `device.hasLink("control" | "data")` to check a specific role. 64-bit protocol fields are represented as `bigint` (convert to strings before JSON serialization).

## Files & NAND

```ts
const { volumes } = await device.files.volumes();
for await (const entry of device.files.list("nand", "ideas")) {
  console.log(entry.name, entry.size); // size: bigint
}

const abort = new AbortController();
await device.files.write("nand", "example.bin", file, {
  overwrite: false,
  signal: abort.signal,
  onProgress: ({ bytes, total }) => console.log(bytes, total),
});

// Streaming read for large files.
for await (const chunk of device.files.read("nand", "example.bin")) {
  await consume(chunk);
}

// Convenience helper buffered up to 32 MiB by default.
const blob = await device.files.readBlob("nand", "example.bin");
await device.files.mkdir("nand", "my-directory");
await device.files.rename("nand", "example.bin", "renamed.bin");
await device.files.delete("nand", "renamed.bin");
```

Paths are canonical relative paths within a volume. The `nand` volume is registered by Vibe Mode; the core SDK does not include a NAND flash driver and operates strictly at the filesystem layer (no raw NAND page, OOB, or bad-block table access).

Uploads accept `Blob`, `File`, `Uint8Array`, or an `AsyncIterable<Uint8Array>` paired with an accurate `totalSize: bigint`. Writes commit with SHA-256 verification and optionally `ifMatch: bigint` as an etag precondition. If a write receipt is lost, the SDK checks `WRITE_STATUS` on the same session and resumes only after confirming the committed offset; file handles are never migrated across reconnected sessions. `volumes()`, `stat()`, stream opens, and single-step file/directory mutations retry transient `FileStatus.BUSY` responses with bounded backoff within the active timeout and `AbortSignal` (without blindly replaying `WRITE` or `COMMIT`).

## `.irisfw` Bundles & Installation

```ts
import { inspectIrisFw } from "esp-iris-tools/bundle";
import { UpdateWorkflow } from "esp-iris-tools";

// `file` is a user-selected File. For signed bundles, pass an SPKI PEM or P-256 CryptoKey.
const bundle = await inspectIrisFw(file, {
  trustedPublicKey: pemOrCryptoKey, // Omit for unsigned bundles
  signal: abort.signal,
});

console.log(bundle.components); // Read-only, inspectable update plan

const workflow = new UpdateWorkflow(client);
const result = await workflow.install(bundle, {
  signal: abort.signal,
  onStage: stage => console.log(stage),
  onProgress: progress => console.log(progress),
});
console.log(result.verified); // True only after new boot, HEALTHY, firmware identity, and inventory pass
```

Preflight inspection validates root ZIP members, duplicate names, expanded sizes, strict JSON (rejecting duplicate keys), component bounds, SHA-256 digests, ESP image identity, and optional ECDSA P-256 signatures. Signatures cover the raw manifest bytes; DER signatures are converted for Web Crypto verification. Signed bundles without a trusted key—or unsigned bundles when a trusted key is configured—are rejected.

Limits match the reference Python implementation: 32 MiB compressed/expanded archive cap, up to 16 archive entries, up to 8 components, 16 MiB per component, and a 3072-byte manifest cap. The ZIP reader also rejects symlinks and overlapping member ranges using bounded streaming inflation. Inspected bundles retain verified component snapshots internally and reject forged or plain-cloned plan objects. An `IrisFwBundle` is bound to its current JS realm and cannot be passed directly to another Worker via JSON or structured clone.

`device.systemUpdate.transfer(bundle)` is the lower-level transfer API requiring an active Recovery data link. Its `completion` status (`commit-response`, `device-status`, or `unknown`) **does not imply post-reboot acceptance**. Use `UpdateWorkflow` for end-to-end installation.

Default WebUSB reconnection searches `getDevices()` for the previously selected USB device and re-enumerated devices matching its VID, PID, and USB serial number. New links validate the device ID in Iris `HELLO` before owner binding, and enforce a new boot ID when `previousBootId` is set. Configure `onDeviceSelection(request)` when manual re-authorization is needed: the UI displays a prompt/button, calls `requestDevice()` inside the user click handler, and returns the selected `USBDevice`. The `request` payload provides the role (`"data"`), previous device ID, `previousBootId`, failure `reason`, and `signal`.

Web Serial reconnection retries previously authorized ports first and falls back to `onPortSelection(request)` if provided. You can override selection callbacks and tune `selectionDelayMs` and `timeoutMs` on `client.reconnect()`. WebUSB always restores the `data` link (including for `data: false` post-reboot acceptance). Web Serial restores any link by default, restores `data` directly when only `data` was previously selected, and requires `data` online when `data: true`. Aborting, closing the client, or timing out cancels pending prompts so late selections are never opened. Reconnect always uses the active transport.

Workflows also accept a custom `reconnect` callback to integrate with application-level connection management. `healthTimeoutMs` applies one unified deadline across reconnect, `HEALTHY` wait, and acceptance inventory queries rather than resetting at each step. Transmitted updates are never replayed automatically.

Device-side firmware handles Flash write authorization, partition policies, and commit execution. This SDK does not implement ROM download protocols or device Flash drivers, and host-side signature preflight does not replace device-side signature enforcement.

## Mosaico / Vibe Mode

```ts
import { MosaicoClient } from "esp-iris-tools/mosaico";

const mosaico = new MosaicoClient(client);
await mosaico.enterRecovery();
const idea = await mosaico.ideaStatus();
console.log(idea.busy, idea.phase, idea.received, idea.total);
await mosaico.openIdeaDownload();
// Reconnect the data link if needed for file transfers or online updates.
await client.reconnect({ data: true });
await mosaico.install(bundle);

// Stage to NAND, start installation, and complete post-reboot verification in Vibe Mode.
const result = await mosaico.installViaNand(unsignedBundle, {
  signal: abort.signal,
  timeoutMs: 180000,
  onStage: stage => console.log(stage),
  onInventory: inventory => console.log(inventory),
});
console.log(result.verified, result.evidence);

// Or start and verify from files already staged in NAND:
await mosaico.installFromNandAndVerify(manifestPath, unsignedBundle);

// Low-level trigger only: submits the start RPC without waiting for completion.
const accepted = await mosaico.installFromNand(manifestPath);
```

By default, `MosaicoClient` enforces `esp-mosaico/v2`, `esp-mosaico`, `esp32s31`, Recovery ABI 2, and the default layout ID (`mosaico-retained-test-2m-v2`); pass a custom `Compatibility` object to the constructor to override. Product RPCs cover entering Recovery, running the installed application (`runApplication()`), and starting NAND installation. Note that `runApplication()` and `openIdeaDownload()` require a local control session (Web Serial CDC0 / UART / JTAG) on Vibe Mode v0.6.0 and return `ESP_ERR_NOT_ALLOWED` (`0x10d`) on WebUSB data-only links.

`ideaImportStatus()` calls `0x1202/12` to query IDEA status and import capabilities (`flash_size`, `import_release`, `release_key_ids`) over WebUSB or any authorized data link. `ideaStatus()` routes to `0x1202/9` when a control link is connected (for legacy firmware compatibility) and automatically uses `0x1202/12` on data-only sessions. Older firmware may reject these RPCs with a device error; status byte counters exceeding `Number.MAX_SAFE_INTEGER` are rejected. Mosaico minimum Recovery version checks match device-side semantics (`X.Y` or `X.Y.Z` numeric comparison ignoring suffixes); generic `UpdateWorkflow` defaults to SemVer and supports custom `recoveryVersionSatisfies` predicates.

`saveToIdeas(unsignedBundle, { installNor: false, onProgress })` saves a bundle into Vibe Mode's Idea library without flashing NOR by default (`installNor: true` flashes NOR after saving without launching the app; a failed NOR flash preserves the saved Idea). Requires Vibe Mode supporting Recovery RPC `0x1202/11–12`. If a timeout or disconnect occurs, query device status rather than blindly retrying.

To import a formal 6-digit IDEA ID with bilingual `mosaico-ideas/device-release/1` presentation assets, verify the release with `inspectIdeaRelease({ manifest, signature, files }, { trustedPublicKeys })` (ECDSA P-384 + SHA-384 via Web Crypto) and pass it to `mosaico.importIdeaRelease(pkg, { installNor, onProgress })`. Before uploading, the SDK checks `import_release`, `flash_size`, and `release_key_ids` via `0x1202/12`, stages bilingual assets and `manifest.sig` under `/nand/system-update/<fw_sha>/.idea/`, and lets the device verify and atomically commit them to `/nand/ideas/<code>/`.

`stageBundle`, `installViaNand`, `saveToIdeas`, and `importIdeaRelease` report cumulative progress in `onProgress` across `staging` (upload), `saving-idea` (device copy), and `checking-nand` (readback verification). Phase completion does not mean the overall task has committed.

`stageBundle()` writes components under `system-update/<manifest hash>/` and publishes `manifest.json` last without starting installation. The NAND path currently accepts unsigned bundles only so host verification is never mistaken for device-side NAND verification.

`installFromNandAndVerify()` reads back the staged manifest and component files from NAND to confirm they match the inspected bundle before sending the start RPC once. It observes new successful inventory records and verifies the same device, new boot, `HEALTHY`, firmware identity, ELF SHA-256, layout, and bootloader hash after reboot. Pre-existing inventory records are never accepted as proof; failed records throw `DeviceError`; ambiguous states throw `OutcomeUnknownError`.

Because device RPCs do not expose live NAND writer progress or start operation IDs, the SDK reports discrete stages and inventory observations instead of synthetic percentages. `evidence` is either `observed-commit-and-target` (commit observed prior to reboot) or `new-commit-and-target` (new commit record observed after a fast reboot). Cancelling host waiting does not abort a NAND task already started on the device.

## Single-Image OTA Workflow

```ts
import { OtaWorkflow } from "esp-iris-tools";

const result = await new OtaWorkflow(client).install(applicationBin, {
  executionMode: "recovery", // Default; or "application" to update from the running app
  signal: abort.signal,
  onStage: stage => console.log(stage),
  onProgress: progress => console.log(progress),
});
console.log(result.verified);
```

`OtaWorkflow` validates the ESP image, chip target, compatibility contract, and `projectName` rules before writing, entering Recovery by default before transfer. After receiving `END` or `device-job` confirmation it triggers a restart; if the response is lost to a reboot, it transitions to observation without replaying the upload. It returns `verified: true` only after verifying the same device, new boot, target project/version/ELF SHA-256, `HEALTHY`, and healthy crash counters. Lower-level `device.ota.transfer()` returns only the transfer receipt.

## Screen Frames & Audio Playback

```ts
import { Channel } from "esp-iris-tools";
import { drawImageFrame, imageToPng, MediaAudioPlayer, MediaFormat } from "esp-iris-tools/media";

for await (const frame of device.media.frames(Channel.SCREEN, {}, { signal: abort.signal })) {
  await drawImageFrame(canvas, frame);
}

const snapshot = await device.media.screenshot({}, { path: "auto" });
const png = await imageToPng(snapshot);

// Call start() directly from a user gesture to satisfy browser autoplay policies.
const player = new MediaAudioPlayer({ maxBufferedSeconds: 0.5 });
await player.start();
try {
  for await (const chunk of device.media.mirror(
    Channel.AUDIO,
    { width: 16000, height: 1, stride: 2, format: MediaFormat.PCM_S16LE },
    { signal: abort.signal },
  )) {
    await player.write(chunk, abort.signal);
  }
} finally {
  await player.close();
}
```

`frames()` assembles raw scanline tiles against the negotiated full-frame geometry and discards incomplete frames on frame ID switches, sequence gaps, or dropped-counter changes (default raw frame cap: 16 MiB). `mirror()` exposes chunk-level streaming and scopes `CREDIT` and `STOP` to the exact stream ID.

`drawImageFrame()` and `decodeImage()` support little-endian RGB565, RGB888, PNG, and JPEG (including row stride padding). Encoded images have their dimensions inspected before browser decoding (default cap: 4M pixels). `imageToPng()` exports screenshots to PNG. `screenshot()` prefers `data` when `path: "auto"` and falls back to `control`; stop any active screen mirror before taking a screenshot.

Audio descriptors map `width` to sample rate, `height` to channel count, and `stride` to bytes per interleaved sample frame. `PCM_S16LE` (1–8 channels) decodes directly to Web Audio; `OPUS` (mono/stereo) uses WebCodecs `AudioDecoder` with one complete raw Opus packet per Iris `DATA` frame (Ogg containers are not accepted). Playback queues enforce buffered time and node limits, flush stale audio on drops or stream switches, and release sources, decoders, and owned `AudioContext` instances on `close()`.

## Other Services

| API                                                                   | Capability                                                           |
| --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `device.control.job(id, { cancel })`                                  | Query or cancel a device job                                         |
| `device.control.taskMemory()`                                         | FreeRTOS task stack high-water marks                                 |
| `device.control.syncClock()`                                          | One-shot monotonic clock offset/RTT estimate (no background polling) |
| `device.control.restart()`                                            | Request a scheduled device restart                                   |
| `device.media.screenshot()`                                           | Read a screenshot with full CRC32 verification                       |
| `device.media.mirror(channel, description, options)` / `.frames(...)` | Credit-based media chunk / assembled frame streams                   |
| `device.ota.transfer(image)` / `OtaWorkflow.install(image)`           | Single-app image transfer / full post-reboot verification            |
| `device.crash.metadata()` / `device.crash.read()`                     | Crash metadata and chunked core dump retrieval                       |

Breaking out of a media async iterator stops the stream automatically; pass an `AbortSignal` to abort immediately while waiting for data. Core dump symbolication/decoding, historical log databases, and Gateway HTTP/audit servers are outside the scope of this browser SDK.

## Errors & Lifecycle

- `ProtocolError`: malformed frame, response, or metadata.
- `DeviceError`: device-returned error code (`deviceCode`).
- `FileServiceError.status`: file protocol status code (e.g., `BUSY`, `NO_SPACE`).
- `OutcomeUnknownError`: the request may already have executed on the device; inspect device state or reconnect before retrying rather than resubmitting blindly.
- `IrisError.code`: connection, permission, capability, timeout, and buffer-limit errors.

Operations requiring `data` without a data link throw `DATA_UNAVAILABLE`; calling text console operations without a control link throws `CONTROL_UNAVAILABLE`; missing advertised capabilities throw `NOT_SUPPORTED`.

Most operations accept an `AbortSignal`. Cancellation halts further writes and cleans up session/stream resources on a best-effort basis, without rolling back already-written Flash blocks. Closing the connection rejects pending requests and prevents queued mutations from starting. Raw RPCs are never retried automatically; offset-verified `FILE`, `OTA`, and `SystemUpdate` resume paths are protocol-level exceptions.

Events are emitted synchronously; keep listeners lightweight. Raw console bytes can arrive before handshake completion (`raw` emits byte offsets and timestamps). Always call `client.close()` on page unload, suspension, or workflow completion—browsers do not guarantee active USB/serial connections while backgrounded.

## Architecture & Dependencies

| Layer | Module                            | Responsibility                                                       |
| ----- | --------------------------------- | -------------------------------------------------------------------- |
| L1    | `transport`                       | WebUSB, Web Serial, and byte-stream lifecycle                        |
| L2    | `protocol`                        | Framing, COBS, CRC32, TLV, console record codec                      |
| L3    | `session`                         | Handshake, owner binding, sequencing, request matching, flow control |
| L4    | `services`                        | RPC, FILE, OTA, System Update, media, crash protocols                |
| L5    | `device`, `client`                | WebUSB data link, dual-CDC pairing, capability routing, reconnect    |
| L6    | `workflows`, `extensions/mosaico` | Cross-boot acceptance and Mosaico / Vibe Mode flows                  |
| L7    | `examples/browser`, consumer apps | User authorization, UI presentation, and workflows                   |

Runtime dependencies are `fflate` and `@noble/hashes` (`fflate` is only imported by the `/bundle` entry point). WebUSB, Web Serial, Streams, Web Crypto, Canvas, Web Audio, and WebCodecs use native browser APIs with zero Node polyfills. Five ESM entry points are published: `esp-iris-tools`, `esp-iris-tools/protocol`, `esp-iris-tools/bundle`, `esp-iris-tools/mosaico`, and `esp-iris-tools/media`.

## Examples

- **Browser Device Workbench**: [`examples/browser/`](./examples/browser/README.md) — full-featured Preact + Tailwind workbench demonstrating WebUSB/Web Serial connection, live telemetry, screen & audio streaming, text console, file manager, firmware updates (`.irisfw`, OTA `.bin`, Save to Ideas, signed P-384 IDEA Releases), and advanced RPCs.

## Development & Verification

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm lint
pnpm format:check
# Format project files: pnpm format
pnpm dev

# Install Chromium once before running browser tests:
pnpm exec playwright install chromium --only-shell
pnpm test:browser
```

- Linting & formatting: `oxlint` (configured via `.oxlintrc.json`) and `oxfmt` (configured via `.oxfmtrc.json`).
- Library bundling: `tsdown` (ESM + `.d.ts` + sourcemaps).
- Example dev/build: `vite`.
- Unit tests: `vitest`; typechecking: `tsc --noEmit`.
- Browser tests: Playwright runs against simulated WebUSB/Web Serial transports to cover connection, RPC, file transfers, mid-update re-selection and cancellation, bundle preflight, PNG/JPEG decoding, and PCM/Opus playback.
- Protocol tests validate against ESP-Iris normative golden vectors, and bundle fixtures are generated with Python `zipfile` + `cryptography` and cross-checked with the reference loader.
- **Hardware note**: automated tests use simulated devices and synthetic fixtures (`tests/fixtures/*.irisfw` are non-bootable test data and must never be flashed to physical hardware). Always validate critical flows—USB plug/unplug, serial DTR/RTS behavior, Flash updates, and live media—on target boards with real bootable firmware.

## Source & License

Protocol constants, layouts, and test vectors are derived from [ESP-Iris](https://github.com/esp-mosaico/esp-mosaico-utils/tree/main/ESP-Iris) (Apache-2.0). Reference specification digests are recorded in [`NOTICE`](./NOTICE). Mosaico product contracts are kept separate from the core Iris SDK and contain no proprietary firmware implementations or generated firmware binaries.
