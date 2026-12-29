import { test, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const mockModule = "/@fs" + fileURLToPath(new URL("../helpers/device.ts", import.meta.url));

async function skipSplash(page: Page) {
  await page.locator("#splash-skip").click();
  await expect(page.locator("#splash-screen")).toBeHidden();
  await page.locator("#transport-mode").selectOption("webserial");
}

for (const first of ["control", "data"] as const) {
  test(`browser connects ${first} first, enables available functions and transfers files`, async ({ page }) => {
    await page.goto("/?lang=zh-CN");
    await skipSplash(page);
    await page.evaluate(
      async ({ url, first }) => {
        const { MockDevice } = await import(url);
        const devices =
          first === "control"
            ? [new MockDevice("control"), new MockDevice("data")]
            : [new MockDevice("data"), new MockDevice("control")];
        let index = 0;
        const ports = devices.map(device => ({
          readable: null as ReadableStream<Uint8Array> | null,
          writable: null as WritableStream<Uint8Array> | null,
          async open() {
            this.readable = new ReadableStream({
              pull: async c => {
                const b = await device.read();
                try {
                  if (b) c.enqueue(b);
                  else c.close();
                } catch {
                  /* cancelled */
                }
              },
              cancel: () => device.close(),
            });
            this.writable = new WritableStream({
              write: b => device.write(b),
              abort: () => device.close(),
            });
          },
          async setSignals() {},
          async close() {},
          getInfo() {
            return { usbVendorId: 0x303a, usbProductId: 0x4002 };
          },
        }));
        Object.defineProperty(navigator, "serial", {
          configurable: true,
          value: { requestPort: async () => ports[index++], getPorts: async () => ports },
        });
      },
      { url: mockModule, first },
    );

    await page.locator("#connect").click();
    await expect(page.locator(first === "control" ? "#control-link" : "#data-link")).toHaveText("已连接");
    await expect(page.locator("#device-name")).toHaveText("demo");
    await expect(page.locator("#metric-uptime")).toHaveText("0 秒");

    await page.locator("#tab-console").click();
    if (first === "data") await expect(page.locator("#send-command")).toBeDisabled();
    else await expect(page.locator("#send-command")).toBeEnabled();

    await page.locator("#tab-advanced").click();
    await page.locator("#payload").fill("68 69");
    await page.locator("#rpc").click();
    await expect(page.locator("#rpc-result")).toHaveText("6869");

    await page.locator("#tab-files").click();
    if (first === "data") await expect(page.locator("#files-empty")).toHaveText("此目录为空");
    else await expect(page.locator("#upload-file")).toBeDisabled();

    await page.locator("#data").click();
    await expect(page.locator("#control-link")).toHaveText("已连接");
    await expect(page.locator("#data-link")).toHaveText("已连接");
    await expect(page.locator("#data-step")).toBeHidden();

    await page.locator("#tab-advanced").click();
    await page.locator("#payload").fill("68 69");
    await page.locator("#rpc").click();
    await expect(page.locator("#rpc-result")).toHaveText("6869");

    await page.locator("#tab-files").click();
    await expect(page.locator("#files-empty")).toHaveText("此目录为空");
    await page.locator("#upload-file").setInputFiles({
      name: "test.bin",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("hello"),
    });
    const row = page.locator("#file-table tbody tr", { hasText: "test.bin" });
    await expect(row).toContainText("5 B");
    await expect(page.locator("#operation")).toContainText("已上传 test.bin");

    const downloadPromise = page.waitForEvent("download");
    await row.getByRole("button", { name: "下载" }).click();
    expect((await downloadPromise).suggestedFilename()).toBe("test.bin");

    await row.getByRole("button", { name: "删除" }).click();
    await page.locator("#modal-confirm").click();
    await expect(row).toBeHidden();

    await page.locator("#disconnect").click();
    await expect(page.locator("#link-summary")).toHaveText("未连接");
    await expect(page.locator("#connect-card")).toBeVisible();
  });
}

test("control CDC data mode unlocks data gates and disables CDC1 connection", async ({ page }) => {
  await page.goto("/?lang=en");
  await skipSplash(page);
  await page.evaluate(async url => {
    const { MockDevice } = await import(url);
    const device = new MockDevice("control");
    device.caps |= 1n << 21n; // CONSOLE_DATA_SWITCH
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
      value: { requestPort: async () => port, getPorts: async () => [port] },
    });
  }, mockModule);

  await page.locator("#connect").click();
  await expect(page.locator("#control-link")).toHaveText("Online");
  await expect(page.locator("#data-link")).toHaveText("Offline");
  await page.locator("#tab-console").click();
  await page.getByRole("button", { name: "Enter binary data mode" }).click();
  await expect(page.getByText("Binary data mode")).toBeVisible();
  await expect(page.locator("#data")).toBeDisabled();
  await page.getByRole("button", { name: "Return to text console" }).click();
  await expect(page.getByText("Text console mode")).toBeVisible();
  await expect(page.locator("#data")).toBeEnabled();
  // Opening Files must renegotiate on the same port without a second picker.
  await page.locator("#tab-files").click();
  await expect(page.locator("#upload-file")).toBeEnabled();
  await expect(page.locator("#files-empty")).toHaveText("This directory is empty");
});

test("permission cancellation leaves the page usable; irisfw preflight runs in browser", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "serial", {
      value: {
        requestPort: async () => {
          throw new DOMException("Selection cancelled", "NotFoundError");
        },
      },
    }),
  );
  await page.goto("/?lang=zh-CN");
  await skipSplash(page);
  await page.locator("#connect").click();
  await expect(page.locator("#operation")).toHaveText("未选择串口。");
  await expect(page.locator("#connect")).toBeEnabled();

  await page.locator("#tab-firmware").click();
  await page
    .locator("#firmware-file")
    .setInputFiles(fileURLToPath(new URL("../fixtures/python-unsigned.irisfw", import.meta.url)));
  await expect(page.locator("#firmware-summary")).toContainText("清单 SHA-256");
  await expect(page.locator("#firmware-summary")).toContainText("无签名");
  await expect(page.locator("#install")).toBeDisabled();
  await expect(page.locator("#install-hint")).toHaveText("连接设备后即可安装");

  await page
    .locator("#public-key")
    .setInputFiles(fileURLToPath(new URL("../fixtures/python-public.pem", import.meta.url)));
  await expect(page.locator("#firmware-summary")).toContainText("该更新包没有签名");
});

test("supports extensible i18n switching, persistence, and live re-translation", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "serial", {
      value: {
        requestPort: async () => {
          throw new DOMException("Selection cancelled", "NotFoundError");
        },
      },
    }),
  );
  await page.goto("/?lang=zh-CN");
  await skipSplash(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(page.locator("#connect-card h1")).toContainText("在浏览器中连接 ESP-Iris 设备");

  // Trigger a localized error toast, then switch locale and verify live re-translation.
  await page.locator("#connect").click();
  await expect(page.locator("#operation")).toHaveText("未选择串口。");

  await page.locator("#locale-select").selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("#connect-card h1")).toContainText("Connect your ESP-Iris device");
  await expect(page.locator("#operation")).toHaveText("No serial port selected.");

  // Persists across reload when ?lang query param is absent.
  await page.goto("/");
  await skipSplash(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("#locale-select")).toHaveValue("en");
  await expect(page.locator("#connect")).toHaveText("Select Serial Port");
});
