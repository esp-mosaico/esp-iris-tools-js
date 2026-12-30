# ESP-Iris Browser Device Workbench

English | [简体中文](./README.zh-CN.md)

Reference web workbench for [esp-iris-tools](../../README.md), built with Preact, Signals, Tailwind CSS, and `i18next`. It runs completely in the browser with no drivers, Python runtime, or local gateway required.

## Features

- **Connection & Telemetry**: Connect via **WebUSB** (default) or **Web Serial** (dual-CDC or switchable CDC0), inspect device identity, uptime, memory usage, advertised capabilities, and raw handshake TLVs.
- **Screen & Audio**: Capture PNG-exportable screenshots, stream live screen frames, and play `PCM_S16LE` or WebCodecs `OPUS` audio.
- **Console**: View live device logs (both Web Serial console and WebUSB `LOG` channel) and send interactive text commands when a Control link is connected.
- **File Manager**: Browse volumes (e.g. `nand`), create directories, upload, download, rename, and delete files.
- **Firmware Update**:
  - Offline inspection of `.irisfw` bundles (optional ECDSA P-256 SPKI PEM verification) and signed `mosaico-ideas/device-release/1` packages (ZIP or folder, ECDSA P-384 verification).
  - Full `.irisfw` System Update (online or staged via NAND), single-image `.bin` OTA (`recovery` or `application` mode), Save to Ideas (with optional NOR flash), and signed IDEA release import.
  - Interactive device/port re-selection modal during post-update reboots.
- **Advanced**: Execute arbitrary RPC calls, query/cancel device jobs, read FreeRTOS task stack watermarks, sync clocks, inspect crash core dumps, and run Mosaico / Vibe Mode actions (`enterRecovery`, `runApplication`, `ideaStatus`, `openIdeaDownload`).

## Requirements

- Desktop browser supporting **WebUSB** or **Web Serial** (e.g., Chrome or Edge).
- Served over **HTTPS** or `localhost`. When embedded in an `<iframe>`, grant the `usb` and/or `serial` Permissions Policy.
- **Linux USB permissions**: add the udev rule below to `/etc/udev/rules.d/70-esp-iris.rules`, run `sudo udevadm control --reload-rules`, and replug the device:

```udev
SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="303a", ATTR{idProduct}=="4002", TAG+="uaccess"
```

## Running & Building

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Or filter directly to this workspace package:

```sh
pnpm --filter @esp-iris-tools/example-browser dev
pnpm --filter @esp-iris-tools/example-browser typecheck
pnpm --filter @esp-iris-tools/example-browser build
pnpm --filter @esp-iris-tools/example-browser preview
```

`build` outputs static assets to `examples/browser/dist/`, which can be served from any HTTPS static host.

### Language Selection

The workbench supports English (`en`) and Simplified Chinese (`zh-CN`). Switch languages from the UI selector or pass `?lang=en` / `?lang=zh-CN` in the URL (persisted in `localStorage`).

## Third-Party Notice

The splash screen bundles a character-subset WOFF2 build of **LXGW WenKai Regular** (`src/assets/fonts/lxgw-wenkai-splash.woff2`), licensed under the SIL Open Font License 1.1. See [`src/assets/fonts/OFL-LXGW-WenKai.txt`](./src/assets/fonts/OFL-LXGW-WenKai.txt).
