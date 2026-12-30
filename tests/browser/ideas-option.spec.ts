import { test, expect } from "@playwright/test";
import { webcrypto } from "node:crypto";
import { zipSync } from "fflate";
import { sha256 } from "@noble/hashes/sha2.js";
import { bundleFixture } from "../helpers/bundle";
import { concat, hex, utf8 } from "../../src/protocol/bytes";

test("Ideas import offers NOR installation as an unchecked choice", async ({ page }) => {
  const fixture = bundleFixture((manifest, members) => {
    const table = new Uint8Array(4096).fill(0x5a),
      digest = hex(sha256(table));
    members["partition.bin"] = table;
    manifest.release = "1.2.3";
    manifest.target_layout_sha256 = digest;
    manifest.components[0].target_offset = 0x210000;
    manifest.components.unshift({
      id: 2,
      kind: "partition_table",
      target_offset: 0x8000,
      size: 4096,
      sha256: digest,
      file: "partition.bin",
    });
  });
  await page.goto("/?lang=zh-CN");
  await page.locator("#splash-skip").click();
  await page.getByRole("tab", { name: "固件更新" }).click();
  await page
    .locator("#firmware-file")
    .setInputFiles({ name: "demo.irisfw", mimeType: "application/zip", buffer: Buffer.from(fixture.archive) });
  await page.locator('input[name="install-method"][value="ideas"]').check();
  const option = page.getByRole("checkbox", { name: /保存后同时安装到 NOR Flash/ });
  await expect(option).not.toBeChecked();
  await option.check();
  await expect(option).toBeChecked();
  await page.locator('input[name="install-method"][value="nand"]').check();
  await page.locator('input[name="install-method"][value="ideas"]').check();
  await expect(option).not.toBeChecked();
});

test("control-only CDC0 can save an Idea without choosing a data port", async ({ page }) => {
  const fixture = bundleFixture((manifest, members) => {
    const table = new Uint8Array(4096).fill(0x5a),
      digest = hex(sha256(table));
    members["partition.bin"] = table;
    manifest.release = "1.2.3";
    manifest.target_layout_sha256 = digest;
    manifest.components[0].target_offset = 0x210000;
    manifest.components.unshift({
      id: 2,
      kind: "partition_table",
      target_offset: 0x8000,
      size: 4096,
      sha256: digest,
      file: "partition.bin",
    });
  });
  const mockModule = "/@fs" + new URL("../helpers/device.ts", import.meta.url).pathname;
  const protocolModule = "/@fs" + new URL("../../src/protocol/index.ts", import.meta.url).pathname;
  await page.goto("/?lang=zh-CN");
  await page.locator("#splash-skip").click();
  await page.locator("#transport-mode").selectOption("webserial");
  await page.evaluate(
    async ({ mockModule, protocolModule }) => {
      const { MockDevice } = await import(mockModule),
        { Reader, Writer } = await import(protocolModule);
      const device = new MockDevice("control");
      device.caps |= 1n << 21n;
      let started = false,
        flag = -1,
        picks = 0;
      device.onRequest = (frame: any, d: any) => {
        if (frame.channel !== 0 || frame.type !== 16) return false;
        const r = new Reader(frame.payload),
          service = r.u16(),
          method = r.u16();
        r.u32();
        const length = r.u16();
        r.u16();
        const input = r.take(length);
        if (service !== 0x1202 || (method !== 11 && method !== 12)) return false;
        let payload: Uint8Array;
        if (method === 11) {
          started = true;
          const req = JSON.parse(new TextDecoder().decode(input));
          flag = req.install_nor ? 1 : 0;
          payload = new Writer().u32(41).finish();
        } else
          payload = new TextEncoder().encode(
            JSON.stringify({
              revision: started ? 42 : 40,
              busy: false,
              terminal: started,
              failed: false,
              cancelled: false,
              command: started ? 18 : 0,
              terminal_command: started ? 18 : 0,
              error: 0,
              error_name: "ESP_OK",
              phase: started ? 5 : 0,
              received: 0,
              total: 0,
              files_verified: 0,
              file_count: 0,
              preview_ready: false,
              preview_id: 0,
              preview_state: 0,
              preview_code: "",
            }),
          );
        d.reply(
          frame,
          17,
          new Writer().u16(service).u16(method).u32(0).u16(payload.length).u16(0).bytes(payload).finish(),
        );
        return true;
      };
      const port = {
        readable: null as ReadableStream<Uint8Array> | null,
        writable: null as WritableStream<Uint8Array> | null,
        async open() {
          this.readable = new ReadableStream({
            pull: async c => {
              const b = await device.read();
              if (b) c.enqueue(b);
              else c.close();
            },
            cancel: () => device.close(),
          });
          this.writable = new WritableStream({ write: b => device.write(b), abort: () => device.close() });
        },
        async setSignals() {},
        async close() {},
        getInfo() {
          return { usbVendorId: 0x303a, usbProductId: 0x4002 };
        },
      };
      Object.defineProperty(navigator, "serial", {
        configurable: true,
        value: {
          requestPort: async () => {
            picks++;
            return port;
          },
          getPorts: async () => [port],
        },
      });
      (window as any).ideaEvidence = () => ({
        picks,
        flag,
        switches: device.frames.filter((f: any) => f.channel === 0 && f.type === 27).length,
        fileWrites: device.frames.filter((f: any) => f.channel === 8).length,
      });
    },
    { mockModule, protocolModule },
  );
  await page.locator("#connect").click();
  await expect(page.locator("#control-link")).toHaveText("已连接");
  await expect(page.locator("#data-link")).toHaveText("未连接");
  await page.getByRole("tab", { name: "固件更新" }).click();
  await page
    .locator("#firmware-file")
    .setInputFiles({ name: "demo.irisfw", mimeType: "application/zip", buffer: Buffer.from(fixture.archive) });
  await expect(page.locator('input[name="install-method"]')).toHaveCount(3);
  await page.locator('input[name="install-method"][value="ideas"]').check();
  await expect(page.locator("#install")).toBeEnabled();
  await page.locator("#install").click();
  await page.locator("#modal-confirm").click();
  await expect(page.locator("#install-result")).toContainText("Idea 已保存", { timeout: 15000 });
  const evidence = await page.evaluate(() => (window as any).ideaEvidence());
  expect(evidence.picks).toBe(1);
  expect(evidence.flag).toBe(0);
  expect(evidence.switches).toBe(1);
  expect(evidence.fileWrites).toBeGreaterThan(0);
});

test("WebUSB browser workbench verifies and imports a signed P-384 IDEA release zip", async ({ page }) => {
  const fw = bundleFixture((manifest, members) => {
    const table = new Uint8Array(4096).fill(0x5a),
      digest = hex(sha256(table));
    members["partition.bin"] = table;
    manifest.release = "1.2.3";
    manifest.target_layout_sha256 = digest;
    manifest.components[0].target_offset = 0x210000;
    manifest.components.unshift({
      id: 2,
      kind: "partition_table",
      target_offset: 0x8000,
      size: 4096,
      sha256: digest,
      file: "partition.bin",
    });
  });
  const keyPair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign", "verify"]);
  const pubHex = hex(new Uint8Array(await webcrypto.subtle.exportKey("raw", keyPair.publicKey)));
  const fwManifest = fw.members["manifest.json"]!;
  const fwSha = hex(sha256(fwManifest));
  const files: Record<string, Uint8Array> = {
    "demo-release/firmware/manifest.json": fwManifest,
  };
  for (const c of fw.manifest.components as { file: string }[]) {
    files[`demo-release/firmware/${c.file}`] = fw.members[c.file]!;
  }
  const makeLocale = (locale: "zh-CN" | "en") => {
    const display = utf8.encode(JSON.stringify({ schema: "mosaico-ideas/display/1", locale }));
    const font = utf8.encode(`font-${locale}`);
    files[`demo-release/device/${locale}/display.json`] = display;
    files[`demo-release/device/${locale}/font.mif`] = font;
    return {
      display: { path: `device/${locale}/display.json`, size: display.length, sha256: hex(sha256(display)) },
      assets: [{ path: `device/${locale}/font.mif`, size: font.length, sha256: hex(sha256(font)) }],
    };
  };
  const rootManifest = utf8.encode(
    JSON.stringify({
      schema: "mosaico-ideas/device-release/1",
      release_id: "rel-2026-webusb",
      author: "Mosaico Lab",
      application: { id: "demo-app", code: "042731" },
      firmware: { manifest: { path: "firmware/manifest.json", size: fwManifest.length, sha256: fwSha } },
      device: {
        profile: "esp-mosaico/v2",
        default_locale: "zh-CN",
        presentations: [makeLocale("zh-CN"), makeLocale("en")],
      },
    }),
  );
  const message = concat(utf8.encode("mosaico-ideas/device-release/1\0"), rootManifest);
  const rawSig = new Uint8Array(
    await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-384" }, keyPair.privateKey, message.slice().buffer),
  );
  const signature = utf8.encode(
    JSON.stringify({
      schema: "mosaico-ideas/release-signature/1",
      algorithm: "ecdsa-p384-sha384",
      key_id: "ideas-release-server-1",
      manifest_sha256: hex(sha256(rootManifest)),
      signature: hex(rawSig),
    }),
  );
  files["demo-release/manifest.json"] = rootManifest;
  files["demo-release/manifest.sig"] = signature;
  const archive = zipSync(files);
  const keysJson = utf8.encode(
    JSON.stringify({
      schema: "mosaico-ideas/release-keys/1",
      keys: [{ key_id: "ideas-release-server-1", algorithm: "ecdsa-p384-sha384", public_key: pubHex }],
    }),
  );

  const mockModule = "/@fs" + new URL("../helpers/device.ts", import.meta.url).pathname;
  const protocolModule = "/@fs" + new URL("../../src/protocol/index.ts", import.meta.url).pathname;
  await page.goto("/?lang=zh-CN");
  await page.locator("#splash-skip").click();
  await page.evaluate(
    async ({ mockModule, protocolModule }) => {
      const { MockDevice } = await import(mockModule),
        { Reader, Writer } = await import(protocolModule);
      const mock = new MockDevice("data");
      let started = false,
        reqPayload: Record<string, unknown> | null = null;
      mock.onRequest = (frame: any, d: any) => {
        if (frame.channel !== 0 || frame.type !== 16) return false;
        const r = new Reader(frame.payload),
          service = r.u16(),
          method = r.u16();
        r.u32();
        const len = r.u16();
        r.u16();
        const input = r.take(len);
        if (service !== 0x1202 || (method !== 11 && method !== 12)) return false;
        let payload: Uint8Array;
        if (method === 11) {
          started = true;
          reqPayload = JSON.parse(new TextDecoder().decode(input));
          payload = new Writer().u32(70).finish();
        } else {
          payload = new TextEncoder().encode(
            JSON.stringify({
              revision: started ? 71 : 69,
              busy: false,
              terminal: started,
              failed: false,
              cancelled: false,
              command: started ? 18 : 0,
              terminal_command: started ? 18 : 0,
              error: 0,
              error_name: "ESP_OK",
              phase: started ? 5 : 0,
              received: 0,
              total: 0,
              files_verified: 0,
              file_count: 0,
              preview_ready: false,
              preview_id: 0,
              preview_state: 0,
              preview_code: "",
              flash_size: 16 * 1024 * 1024,
              import_release: true,
              release_key_ids: ["ideas-release-server-1"],
            }),
          );
        }
        d.reply(
          frame,
          17,
          new Writer().u16(service).u16(method).u32(0).u16(payload.length).u16(0).bytes(payload).finish(),
        );
        return true;
      };
      const alternate = {
        alternateSetting: 0,
        interfaceClass: 0xff,
        interfaceSubclass: 0,
        interfaceProtocol: 0,
        endpoints: [
          { endpointNumber: 1, direction: "in", type: "bulk", packetSize: 64 },
          { endpointNumber: 2, direction: "out", type: "bulk", packetSize: 64 },
        ],
      };
      const usbInterface = { interfaceNumber: 0, alternate: alternate, alternates: [alternate] };
      const configuration = { configurationValue: 1, interfaces: [usbInterface] };
      const device = {
        vendorId: 0x303a,
        productId: 0x4002,
        productName: "Mock Vibe Mode",
        opened: false,
        configuration: null as typeof configuration | null,
        configurations: [configuration],
        async open() {
          this.opened = true;
        },
        async close() {
          this.opened = false;
          await mock.close();
        },
        async selectConfiguration() {
          this.configuration = configuration;
        },
        async claimInterface() {},
        async releaseInterface() {},
        async selectAlternateInterface() {},
        async controlTransferOut() {
          return { status: "ok", bytesWritten: 0 };
        },
        async controlTransferIn() {
          return { status: "ok", data: new DataView(Uint8Array.of(1).buffer) };
        },
        async transferOut(_endpoint: number, bytes: BufferSource) {
          await mock.write(new Uint8Array(bytes as ArrayBuffer));
          return { status: "ok", bytesWritten: bytes.byteLength };
        },
        async transferIn() {
          const bytes = await mock.read();
          return {
            status: "ok",
            data: bytes
              ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
              : new DataView(new ArrayBuffer(0)),
          };
        },
      };
      Object.defineProperty(navigator, "usb", {
        configurable: true,
        value: { requestDevice: async () => device, getDevices: async () => [device] },
      });
      (window as any).releaseEvidence = () => ({
        reqPayload,
        stagedFiles: [...mock.files.keys()],
      });
    },
    { mockModule, protocolModule },
  );

  await page.locator("#connect").click();
  await expect(page.locator("#data-link")).toHaveText("已连接");
  await page.getByRole("tab", { name: "固件更新" }).click();
  await page
    .locator("#firmware-file")
    .setInputFiles({ name: "demo-idea.zip", mimeType: "application/zip", buffer: Buffer.from(archive) });
  await expect(page.locator("#firmware-summary")).toContainText("签名 IDEA 发布包检查通过");
  await page
    .locator("#public-key")
    .setInputFiles({ name: "ideas-release-keys.json", mimeType: "application/json", buffer: Buffer.from(keysJson) });
  await expect(page.locator("#firmware-summary")).toContainText("浏览器验签通过（ECDSA P-384）");
  await expect(page.locator("#firmware-summary")).toContainText("042731");
  await expect(page.locator("#install")).toBeEnabled();
  await page.locator("#install").click();
  await page.locator("#modal-confirm").click();
  await expect(page.locator("#install-result")).toContainText("签名 IDEA 已导入", { timeout: 15000 });
  const evidence = await page.evaluate(() => (window as any).releaseEvidence());
  expect(evidence.reqPayload).toEqual({
    manifest_sha256: fwSha,
    install_nor: false,
    signed_release: true,
    code: "042731",
  });
  expect(evidence.stagedFiles).toContain(`nand/system-update/${fwSha}/.idea/manifest.json`);
  expect(evidence.stagedFiles).toContain(`nand/system-update/${fwSha}/.idea/manifest.sig`);
});

test("Files tab allows retrying via Refresh when initial volume load fails with FileStatus.BUSY", async ({ page }) => {
  const mockModule = "/@fs" + new URL("../helpers/device.ts", import.meta.url).pathname;
  const protocolModule = "/@fs" + new URL("../../src/protocol/index.ts", import.meta.url).pathname;
  await page.goto("/?lang=zh-CN");
  await page.locator("#splash-skip").click();
  await page.evaluate(
    async ({ mockModule, protocolModule }) => {
      const { MockDevice } = await import(mockModule),
        { Writer } = await import(protocolModule);
      const mock = new MockDevice("data");
      let failVolumes = true;
      mock.onRequest = (frame: any, d: any) => {
        if (failVolumes && frame.channel === 8 && frame.type === 1) {
          d.reply(frame, 2, new Writer().u32(6).finish()); // FileStatus.BUSY
          return true;
        }
        return false;
      };
      const alternate = {
        alternateSetting: 0,
        interfaceClass: 0xff,
        interfaceSubclass: 0,
        interfaceProtocol: 0,
        endpoints: [
          { endpointNumber: 1, direction: "in", type: "bulk", packetSize: 64 },
          { endpointNumber: 2, direction: "out", type: "bulk", packetSize: 64 },
        ],
      };
      const usbInterface = { interfaceNumber: 0, alternate, alternates: [alternate] };
      const configuration = { configurationValue: 1, interfaces: [usbInterface] };
      const device = {
        vendorId: 0x303a,
        productId: 0x4002,
        productName: "Mock WebUSB",
        opened: false,
        configuration: null as typeof configuration | null,
        configurations: [configuration],
        async open() {
          this.opened = true;
        },
        async close() {
          this.opened = false;
          await mock.close();
        },
        async selectConfiguration() {
          this.configuration = configuration;
        },
        async claimInterface() {},
        async releaseInterface() {},
        async selectAlternateInterface() {},
        async controlTransferOut() {
          return { status: "ok", bytesWritten: 0 };
        },
        async controlTransferIn() {
          return { status: "ok", data: new DataView(Uint8Array.of(1).buffer) };
        },
        async transferOut(_endpoint: number, bytes: BufferSource) {
          await mock.write(new Uint8Array(bytes as ArrayBuffer));
          return { status: "ok", bytesWritten: bytes.byteLength };
        },
        async transferIn() {
          const bytes = await mock.read();
          return {
            status: "ok",
            data: bytes
              ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
              : new DataView(new ArrayBuffer(0)),
          };
        },
      };
      Object.defineProperty(navigator, "usb", {
        configurable: true,
        value: { requestDevice: async () => device, getDevices: async () => [device] },
      });
      (window as any).recoverVolumes = () => {
        failVolumes = false;
      };
    },
    { mockModule, protocolModule },
  );

  await page.locator("#connect").click();
  await expect(page.locator("#data-link")).toHaveText("已连接");
  await page.locator("#tab-files").click();
  await expect(page.locator("#files-empty")).toHaveText("读取文件列表失败，请点击“刷新”重试。", { timeout: 10000 });
  await expect(page.locator("#operation")).toContainText("设备文件服务忙");
  while (await page.locator("#toast-stack button").count()) {
    await page.locator("#toast-stack button").first().click();
  }
  await expect(page.locator("#refresh-files")).toBeEnabled();
  await page.evaluate(() => (window as any).recoverVolumes());
  await page.locator("#refresh-files").click();
  await expect(page.locator("#files-empty")).toHaveText("此目录为空");
  await expect(page.locator("#upload-file")).toBeEnabled();
});
