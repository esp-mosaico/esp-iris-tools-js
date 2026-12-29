import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";

const mockModule = "/@fs" + fileURLToPath(new URL("../helpers/device.ts", import.meta.url));

test("browser connects to a mocked WebUSB ESP-Iris device", async ({ page }) => {
  await page.goto("/?lang=en");
  await page.locator("#splash-skip").click();
  await page.evaluate(async url => {
    const { MockDevice } = await import(url);
    const mock = new MockDevice("data");
    (window as any).__mockData = mock;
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
      productName: "Mock ESP-Iris",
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
      value: { requestDevice: async () => device, getDevices: async () => [] },
    });
  }, mockModule);

  await page.locator("#connect").click();
  await expect(page.locator("#data-link")).toHaveText("Online");
  await expect(page.locator("#device-name")).toHaveText("demo");
  await page.locator("#tab-console").click();
  await expect(page.locator("#send-command")).toBeDisabled();
  await page.evaluate(() => {
    const text = new TextEncoder().encode("USB log line\n");
    const payload = new Uint8Array(16 + text.length);
    new DataView(payload.buffer).setUint16(14, text.length, true);
    payload.set(text, 16);
    (window as any).__mockData.emit({ channel: 1, type: 1, payload });
  });
  await expect(page.locator("#logs")).toContainText("USB log line");
  await expect(page.locator("#panel-console")).not.toContainText("Connect Control Port");
});
