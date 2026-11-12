import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";
const mockModule = "/@fs" + fileURLToPath(new URL("../helpers/device.ts", import.meta.url));
for (const first of ["control", "data"] as const) test(`browser connects ${first} first, enables available functions and transfers files`, async ({ page }) => {
  await page.goto("/");
  page.on("dialog", dialog => void dialog.accept());
  await page.evaluate(async ({ url, first }) => {
    const { MockDevice } = await import(url);
    const devices = first === "control" ? [new MockDevice("control"), new MockDevice("data")] : [new MockDevice("data"), new MockDevice("control")]; let index = 0;
    const ports = devices.map(device => ({
      readable: null as ReadableStream<Uint8Array> | null, writable: null as WritableStream<Uint8Array> | null,
      async open() {
        this.readable = new ReadableStream({ pull: async c => { const b = await device.read(); try { if (b) c.enqueue(b); else c.close(); } catch { /* cancelled */ } }, cancel: () => device.close() });
        this.writable = new WritableStream({ write: b => device.write(b), abort: () => device.close() });
      },
      async setSignals() {}, async close() {}, getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x4002 }; },
    }));
    Object.defineProperty(navigator, "serial", { configurable: true, value: { requestPort: async () => ports[index++], getPorts: async () => ports } });
  }, { url: mockModule, first });
  await page.getByRole("button", { name: "选择设备串口", exact: true }).click();
  await expect(page.locator(first === "control" ? "#control-link" : "#data-link")).toContainText("已连接");
  await expect(page.locator("#device-name")).toHaveText("demo");
  await expect(page.locator("#metric-uptime")).toHaveText("0 秒");
  await page.getByRole("tab", { name: "控制台" }).click();
  if (first === "data") await expect(page.locator("#send-command")).toBeDisabled();
  else await expect(page.locator("#send-command")).toBeEnabled();
  await page.getByRole("tab", { name: "高级" }).click();
  await page.locator("#payload").fill("68 69"); await page.locator("#rpc").click();
  await expect(page.locator("#rpc-result")).toHaveText("6869");
  await page.getByRole("tab", { name: "文件" }).click();
  if (first === "data") await expect(page.locator("#files-empty")).toHaveText("此目录为空");
  else await expect(page.locator("#upload-file")).toBeDisabled();
  await page.getByRole("button", { name: first === "control" ? "连接数据端口" : "连接控制端口", exact: true }).click();
  await expect(page.locator("#control-link")).toHaveText("控制端口 已连接");
  await expect(page.locator("#data-link")).toHaveText("数据端口 已连接");
  await expect(page.locator("#data-step")).toBeHidden();

  await page.getByRole("tab", { name: "高级" }).click();
  await page.locator("#payload").fill("68 69"); await page.getByRole("button", { name: "调用 RPC" }).click(); await expect(page.locator("#rpc-result")).toHaveText("6869");

  await page.getByRole("tab", { name: "文件" }).click();
  await expect(page.locator("#files-empty")).toHaveText("此目录为空");
  await page.locator("#upload-file").setInputFiles({ name: "test.bin", mimeType: "application/octet-stream", buffer: Buffer.from("hello") });
  const row = page.locator("#file-table tbody tr", { hasText: "test.bin" });
  await expect(row).toContainText("5 B"); await expect(page.locator("#operation")).toContainText("已上传 test.bin");
  const downloadPromise = page.waitForEvent("download"); await row.getByRole("button", { name: "下载" }).click();
  expect((await downloadPromise).suggestedFilename()).toBe("test.bin");
  await row.getByRole("button", { name: "删除" }).click(); await expect(row).toBeHidden();

  await page.getByRole("button", { name: "断开", exact: true }).click();
  await expect(page.locator("#link-summary")).toHaveText("未连接"); await expect(page.locator("#connect-card")).toBeVisible();
});
test("permission cancellation leaves the page usable; irisfw preflight runs in browser", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "serial", { value: { requestPort: async () => { throw new DOMException("Selection cancelled", "NotFoundError"); } } }));
  await page.goto("/"); await page.getByRole("button", { name: "选择设备串口", exact: true }).click(); await expect(page.locator("#operation")).toHaveText("未选择串口。");
  await expect(page.getByRole("button", { name: "选择设备串口", exact: true })).toBeEnabled();
  await page.getByRole("tab", { name: "固件更新" }).click();
  await page.locator("#firmware-file").setInputFiles(fileURLToPath(new URL("../fixtures/python-unsigned.irisfw", import.meta.url)));
  await expect(page.locator("#firmware-summary")).toContainText("清单 SHA-256"); await expect(page.locator("#firmware-summary")).toContainText("无签名");
  await expect(page.locator("#install")).toBeDisabled(); await expect(page.locator("#install-hint")).toHaveText("连接设备后即可安装");
  await page.locator("#public-key").setInputFiles(fileURLToPath(new URL("../fixtures/python-public.pem", import.meta.url)));
  await expect(page.locator("#firmware-summary")).toContainText("该更新包没有签名");
});
