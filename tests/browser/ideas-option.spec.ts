import { test, expect } from "@playwright/test";
import { sha256 } from "@noble/hashes/sha2.js";
import { bundleFixture } from "../helpers/bundle";
import { hex } from "../../src/protocol/bytes";

test("Ideas import offers NOR installation as an unchecked choice", async ({ page }) => {
  const fixture = bundleFixture((manifest, members) => {
    const table = new Uint8Array(4096).fill(0x5a), digest = hex(sha256(table));
    members["partition.bin"] = table;
    manifest.release = "1.2.3"; manifest.target_layout_sha256 = digest;
    manifest.components[0].target_offset = 0x210000;
    manifest.components.unshift({ id: 2, kind: "partition_table", target_offset: 0x8000,
      size: 4096, sha256: digest, file: "partition.bin" });
  });
  await page.goto("/?lang=zh-CN");
  await page.locator("#splash-skip").click();
  await page.getByRole("tab", { name: "固件更新" }).click();
  await page.locator("#firmware-file").setInputFiles({ name: "demo.irisfw", mimeType: "application/zip", buffer: Buffer.from(fixture.archive) });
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
    const table = new Uint8Array(4096).fill(0x5a), digest = hex(sha256(table));
    members["partition.bin"] = table;
    manifest.release = "1.2.3"; manifest.target_layout_sha256 = digest;
    manifest.components[0].target_offset = 0x210000;
    manifest.components.unshift({ id: 2, kind: "partition_table", target_offset: 0x8000,
      size: 4096, sha256: digest, file: "partition.bin" });
  });
  const mockModule = "/@fs" + new URL("../helpers/device.ts", import.meta.url).pathname;
  const protocolModule = "/@fs" + new URL("../../src/protocol/index.ts", import.meta.url).pathname;
  await page.goto("/?lang=zh-CN");
  await page.locator("#splash-skip").click();
  await page.locator("#transport-mode").selectOption("webserial");
  await page.evaluate(async ({ mockModule, protocolModule }) => {
    const { MockDevice } = await import(mockModule), { Reader, Writer } = await import(protocolModule);
    const device = new MockDevice("control");
    device.caps |= 1n << 21n;
    let started = false, flag = -1, picks = 0;
    device.onRequest = (frame: any, d: any) => {
      if (frame.channel !== 0 || frame.type !== 16) return false;
      const r = new Reader(frame.payload), service = r.u16(), method = r.u16(); r.u32(); const length = r.u16(); r.u16(); const input = r.take(length);
      if (service !== 0x1202 || (method !== 11 && method !== 12)) return false;
      let payload: Uint8Array;
      if (method === 11) { started = true; const req = JSON.parse(new TextDecoder().decode(input)); flag = req.install_nor ? 1 : 0; payload = new Writer().u32(41).finish(); }
      else payload = new TextEncoder().encode(JSON.stringify({ revision: started ? 42 : 40, busy: false, terminal: started, failed: false,
        cancelled: false, command: started ? 18 : 0, terminal_command: started ? 18 : 0, error: 0, error_name: "ESP_OK",
        phase: started ? 5 : 0, received: 0, total: 0, files_verified: 0, file_count: 0,
        preview_ready: false, preview_id: 0, preview_state: 0, preview_code: "" }));
      d.reply(frame, 17, new Writer().u16(service).u16(method).u32(0).u16(payload.length).u16(0).bytes(payload).finish());
      return true;
    };
    const port = { readable: null as ReadableStream<Uint8Array> | null, writable: null as WritableStream<Uint8Array> | null,
      async open() {
        this.readable = new ReadableStream({ pull: async c => { const b = await device.read(); if (b) c.enqueue(b); else c.close(); }, cancel: () => device.close() });
        this.writable = new WritableStream({ write: b => device.write(b), abort: () => device.close() });
      }, async setSignals() {}, async close() {}, getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x4002 }; } };
    Object.defineProperty(navigator, "serial", { configurable: true, value: { requestPort: async () => { picks++; return port; }, getPorts: async () => [port] } });
    (window as any).ideaEvidence = () => ({ picks, flag, switches: device.frames.filter((f: any) => f.channel === 0 && f.type === 27).length,
      fileWrites: device.frames.filter((f: any) => f.channel === 8).length });
  }, { mockModule, protocolModule });
  await page.locator("#connect").click();
  await expect(page.locator("#control-link")).toHaveText("已连接");
  await expect(page.locator("#data-link")).toHaveText("未连接");
  await page.getByRole("tab", { name: "固件更新" }).click();
  await page.locator("#firmware-file").setInputFiles({ name: "demo.irisfw", mimeType: "application/zip", buffer: Buffer.from(fixture.archive) });
  await expect(page.locator('input[name="install-method"]')).toHaveCount(3);
  await page.locator('input[name="install-method"][value="ideas"]').check();
  await expect(page.locator("#install")).toBeEnabled();
  await page.locator("#install").click();
  await page.locator("#modal-confirm").click();
  await expect(page.locator("#install-result")).toContainText("Idea 已保存", { timeout: 15000 });
  const evidence = await page.evaluate(() => (window as any).ideaEvidence());
  expect(evidence.picks).toBe(1); expect(evidence.flag).toBe(0); expect(evidence.switches).toBe(1);
  expect(evidence.fileWrites).toBeGreaterThan(0);
});
