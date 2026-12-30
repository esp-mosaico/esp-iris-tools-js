# Changelog

## Unreleased

### Added

- Default **WebUSB** transport (`WebUSBTransport`, `IRIS_USB_FILTER`, `browserUSB`) with vendor bulk session open/close, 2-second `PING` keepalive, live `LOG` channel streaming, and device-aware reconnect (`onDeviceSelection`).
- On-demand binary mode switching for switchable CDC0 links (`CONSOLE_DATA_SWITCH`, `enterDataMode()`, `exitDataMode()`, `wireMode` / `wireModeChanged`).
- `saveToIdeas()` in `MosaicoClient` with progress stages (`staging`, `saving-idea`, `checking-nand`) and optional NOR installation (`installNor`).
- Signed IDEA release inspection and import (`inspectIdeaRelease()` with ECDSA P-384 + SHA-384 verification, `stageIdeaRelease()`, `importIdeaRelease()`) in `esp-iris-tools/mosaico`, plus ZIP/folder import support in `examples/browser`.
- `ideaImportStatus()` (`0x1202/12`), WebUSB-compatible `ideaStatus()` routing, and `openIdeaDownload()` (`0x1202/10`) in `MosaicoClient`.
- Synced ESP-Iris 0.3.0 protocol constants (`USB_PAIRING`, `CONSOLE_DATA_SWITCH`, `PAIRING_REQUEST`, `PAIRING_RESPONSE`), golden vectors, and specification hash.
- Bilingual English/Chinese documentation (`README.md`, `README.zh-CN.md`, `examples/browser/README.md`, `examples/browser/README.zh-CN.md`) and public API JSDoc across all SDK entry points.

### Changed

- Updated `IrisClient` default transport to WebUSB while retaining full Web Serial support.
- Updated Mosaico online and NAND minimum Recovery version checks (`recoveryVersionSatisfies`) to match device-side numeric version comparison (`X.Y` / `X.Y.Z` ignoring suffixes), and allowed custom `recoveryVersionSatisfies` callbacks in `UpdateWorkflow`.
- Added bounded backoff retries for transient `FileStatus.BUSY` responses on `FileService` pre-open, `volumes()`, `stat()`, and single-step mutation operations.
- Updated `examples/browser` UI copy, Linux udev guidance, and device error hints (`0x10d`, `0x7a01`–`0x7a07`) for WebUSB, switchable CDC0, and signed IDEA releases.

### Fixed

- Preserved `streamId` envelope validation on `FileService` open responses (`LIST_OPENED`, `READ_OPENED`, `WRITE_OPENED`).
- Aborted hung WebUSB setup steps cleanly on timeout/cancel and prevented late transport settlements from leaking.
- Allowed retrying failed directory reads in `examples/browser` and invalidated cached file state when switchable CDC0 exits data mode.

## 0.1.2

### Added

- Redesigned `examples/browser` into a Preact + Tailwind CSS workbench with extensible `i18next` localization (`en`, `zh-CN`) and a pnpm workspace setup.
- Added Mosaico Recovery compatibility alignment and IDEA status/control helpers (`ideaStatus()`, `openIdeaDownload()`).

### Fixed

- Compared firmware versions in `UpdateWorkflow` using proper SemVer precedence (`versionAtLeast`) instead of lexicographical comparison.

## 0.1.1 (2026-11-12)

### Added

- `client.connect(port)` now auto-detects `control` and `data` ports via frame-validated `HELLO`, while preserving explicit role selection.
- Added `device.supports(capability, route)` to query advertised capabilities on online links, and `device.session("any")` to acquire any ready session.
- Added full `.irisfw` installation over a standalone `data` link, including entering Recovery, transfer progress, reconnection, and post-reboot firmware identity, `HEALTHY`, and inventory acceptance (when advertised by firmware).

### Changed

- `control` and `data` ports can connect in any order. Status, RPC, jobs, clock sync, restart, crash, inventory, and OTA / System Update status queries select an online link supporting the capability, preferring `control`.
- Text console commands still require `control`; file transfers, OTA / System Update writes, and continuous media still require `data`. Requests throw immediately when the required link or capability is unavailable and never replay across links.
- The browser example auto-identifies selected ports, enables modules by advertised capabilities, and prompts for the peer port only when needed.
- Local development entry points resolve directly to TypeScript sources; pnpm `publishConfig` overrides exports to `dist/` during `prepack` / publishing.
- `examples/browser` now imports `esp-iris-tools` and its subpaths via workspace self-reference.

### Fixed

- Enforced device identity, boot ID, and distinct session ID validation when `data` connects before `control`.
- Remembered and reconnected `data`-only ports without requiring `control` to reconnect first.
- Scoped NAND installation observation to the initiating session to handle partial link drops and fast reboots properly.

### Compatibility Notes

- `device.connected` now means at least one link is online; use `device.hasLink("control")` to check text console availability.
- Calling text console operations when only `data` is online throws `CONTROL_UNAVAILABLE`; missing `data` throws `DATA_UNAVAILABLE`; missing advertised capabilities throw `NOT_SUPPORTED`.
- Local workspace development requires a TypeScript-capable toolchain; published packages ship compiled ESM JavaScript and `.d.ts` declarations (use `pnpm` to pack/publish so `publishConfig` is applied).
