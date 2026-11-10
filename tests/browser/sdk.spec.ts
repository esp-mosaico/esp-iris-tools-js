import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";
const mockModule = "/@fs" + fileURLToPath(new URL("../helpers/device.ts", import.meta.url));
test("browser streams complete control/data handshake, RPC and file transfer", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async (url) => {
    const { MockDevice } = await import(url);
    const devices = [new MockDevice("control"), new MockDevice("data")]; let index = 0;
    const ports = devices.map(device => ({
      readable: null as ReadableStream<Uint8Array> | null, writable: null as WritableStream<Uint8Array> | null,
      async open() {
        this.readable = new ReadableStream({ pull: async c => { const b = await device.read(); try { if (b) c.enqueue(b); else c.close(); } catch { /* cancelled */ } }, cancel: () => device.close() });
        this.writable = new WritableStream({ write: b => device.write(b), abort: () => device.close() });
      },
      async setSignals() {}, async close() {}, getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x4002 }; },
    }));
    Object.defineProperty(navigator, "serial", { configurable: true, value: { requestPort: async () => ports[index++], getPorts: async () => ports } });
  }, mockModule);
  await page.getByRole("button", { name: "连接控制端口", exact: true }).click();
  await expect(page.locator("#connection")).toContainText("控制端口：已连接");
  await page.getByRole("button", { name: "连接数据端口", exact: true }).click();
  await expect(page.locator("#connection")).toContainText("数据端口：已连接");
  await page.locator("#payload").fill("6869"); await page.getByRole("button", { name: "调用 RPC" }).click(); await expect(page.locator("#rpc-result")).toHaveText("6869");
  await page.locator("#path").fill("test.bin"); await page.locator("#upload-file").setInputFiles({ name: "test.bin", mimeType: "application/octet-stream", buffer: Buffer.from("hello") });
  await page.getByRole("button", { name: "上传到当前路径" }).click(); await expect(page.locator("#file-result")).toContainText("sha256");
  const downloadPromise = page.waitForEvent("download"); await page.getByRole("button", { name: "下载文件", exact: true }).click(); expect((await downloadPromise).suggestedFilename()).toBe("test.bin");
  await page.getByRole("button", { name: "断开", exact: true }).click(); await expect(page.locator("#connection")).toContainText("控制端口：未连接");
});
test("permission cancellation leaves the page usable; irisfw preflight runs in browser", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "serial", { value: { requestPort: async () => { throw new DOMException("Selection cancelled", "NotFoundError"); } } }));
  await page.goto("/"); await page.getByRole("button", { name: "连接控制端口", exact: true }).click(); await expect(page.locator("#operation")).toContainText("Selection cancelled");
  await page.locator("#bundle-file").setInputFiles(fileURLToPath(new URL("../fixtures/python-unsigned.irisfw", import.meta.url)));
  await page.getByRole("button", { name: "检查更新包", exact: true }).click(); await expect(page.locator("#bundle-info")).toContainText("manifestSha256"); await expect(page.locator("#install")).toBeEnabled();
});
