import { test, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
const mockModule = "/@fs" + fileURLToPath(new URL("../helpers/device.ts", import.meta.url));
const protocolModule = "/@fs" + fileURLToPath(new URL("../../src/protocol/index.ts", import.meta.url));
const mediaModule = "/@fs" + fileURLToPath(new URL("../../src/media/index.ts", import.meta.url));
async function skipSplash(page: Page) {
  await page.locator("#splash-skip").click();
  await expect(page.locator("#splash-screen")).toBeHidden();
  await page.locator("#transport-mode").selectOption("webserial");
}
for (const dataOnly of [false, true])
  for (const cancel of [false, true])
    test(`${dataOnly ? "data-only" : "dual-link"} installation can ${cancel ? "cancel" : "complete"} port reauthorization while its operation is running`, async ({
      page,
    }) => {
      await page.goto("/?lang=zh-CN");
      await skipSplash(page);
      await page.evaluate(
        async ({ mockModule, protocolModule, dataOnly }) => {
          const { MockDevice } = await import(mockModule),
            { Writer } = await import(protocolModule);
          const oldControl = new MockDevice("control"),
            oldData = new MockDevice("data"),
            wrong = new MockDevice(dataOnly ? "data" : "control"),
            next = new MockDevice(dataOnly ? "data" : "control");
          wrong.deviceId[15] = 99;
          wrong.bootId++;
          next.bootId++;
          next.appVersion = "1.2.3";
          next.firmwareRole = 1;
          const inventory = (id: Uint8Array) =>
            new Writer()
              .u32(7)
              .u32(5)
              .bytes(new Uint8Array(32))
              .bytes(new Uint8Array(32).fill(0x11))
              .bytes(id)
              .u32(0)
              .finish();
          (dataOnly ? oldData : oldControl).onRequest = (f: any, d: any) => {
            if (f.channel === 9 && f.type === 14) {
              d.reply(f, 15, inventory(new Uint8Array(16)));
              return true;
            }
            if (f.channel === 0 && f.type === 21) {
              d.reply(f, 21, new Writer().u32(250).finish());
              setTimeout(() => {
                void oldControl.close();
                void oldData.close();
              }, 10);
              return true;
            }
            return false;
          };
          next.onRequest = (f: any, d: any) => {
            if (f.channel === 9 && f.type === 14) {
              d.reply(f, 15, inventory(oldData.operationId));
              return true;
            }
            return false;
          };
          const ports = (dataOnly ? [oldData, wrong, next] : [oldControl, oldData, wrong, next]).map(device => ({
            readable: null as ReadableStream<Uint8Array> | null,
            writable: null as WritableStream<Uint8Array> | null,
            opens: 0,
            async open() {
              if (this.opens++ > 0) throw new DOMException("Port re-enumerated", "NetworkError");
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
              this.writable = new WritableStream({ write: b => device.write(b), abort: () => device.close() });
            },
            async close() {},
            async setSignals() {},
            getInfo() {
              return { usbVendorId: 0x303a, usbProductId: 0x4002 };
            },
          }));
          let selection = 0;
          Object.defineProperty(navigator, "serial", {
            configurable: true,
            value: { requestPort: async () => ports[selection++], getPorts: async () => ports },
          });
          (window as any).evidence = () => ({
            wrongClaimed: !!wrong.owner,
            writes: oldData.frames.filter((f: any) => f.channel === 9 && f.type === 9).length,
          });
        },
        { mockModule, protocolModule, dataOnly },
      );
      await page.locator("#connect").click();
      if (!dataOnly) {
        await expect(page.locator("#control-link")).toHaveText("已连接");
        await page.locator("#data").click();
      }
      await expect(page.locator("#data-link")).toHaveText("已连接");
      if (dataOnly) await expect(page.locator("#control-link")).toHaveText("未连接");
      await page.getByRole("tab", { name: "固件更新" }).click();
      await page
        .locator("#firmware-file")
        .setInputFiles(fileURLToPath(new URL("../fixtures/python-unsigned.irisfw", import.meta.url)));
      await expect(page.locator("#install")).toBeEnabled();
      await page.locator("#install").click();
      await page.locator("#modal-confirm").click();
      await expect(page.locator("#reselect-panel")).toBeVisible({ timeout: 15000 });
      if (cancel) {
        await page.locator("#reselect-cancel").click();
        await expect(page.locator("#operation")).toContainText("结果未确认");
        await expect(page.locator("#reselect-panel")).toBeHidden();
        await expect(page.locator("#install-result")).toContainText("安装未完成");
      } else {
        await page.locator("#reselect").click(); // Wrong physical device is rejected before owner binding.
        await expect(page.locator("#reselect-panel")).toBeVisible();
        await expect(page.locator("#reselect-reason")).toContainText("另一台设备");
        await page.locator("#reselect").click();
        await expect(page.locator("#install-result")).toContainText("安装完成并通过验收", { timeout: 15000 });
        await expect(page.locator("#device-meta")).toContainText("版本 1.2.3");
      }
      expect(await page.evaluate(() => (window as any).evidence())).toEqual({ wrongClaimed: false, writes: 1 });
    });
test("browser renders raw images and performs native PNG/JPEG encode/decode", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async url => {
    const { rawImageToRgba, imageToPng, decodeImage, drawImageFrame, encodedImageInfo } = await import(url);
    const description = { x: 0, y: 0, width: 8, height: 8, stride: 16, format: 1, quality: 0 };
    const bytes = new Uint8Array(128);
    for (let i = 1; i < bytes.length; i += 2) bytes[i] = 0xf8;
    const frame = { description, bytes },
      canvas = document.querySelector<HTMLCanvasElement>("#screen")!;
    await drawImageFrame(canvas, frame);
    const pixel = [...canvas.getContext("2d")!.getImageData(0, 0, 1, 1).data];
    const png = await imageToPng(frame);
    const pngData = await decodeImage({
      description: { ...description, format: 4 },
      bytes: new Uint8Array(await png.arrayBuffer()),
    });
    const jpeg = await new Promise<Blob>(r => canvas.toBlob(b => r(b!), "image/jpeg"));
    const encoded = { description: { ...description, format: 3 }, bytes: new Uint8Array(await jpeg.arrayBuffer()) };
    const jpegData = await decodeImage(encoded);
    return {
      pixel,
      png: Array.from(pngData.data.subarray(0, 4)),
      jpeg: Array.from(jpegData.data.subarray(0, 4)),
      size: encodedImageInfo(encoded),
      raw: rawImageToRgba(frame).pixels.length,
    };
  }, mediaModule);
  expect(result.pixel).toEqual([255, 0, 0, 255]);
  expect(result.png).toEqual(result.pixel);
  expect(result.jpeg[0]).toBeGreaterThan(240);
  expect(result.size).toMatchObject({ width: 8, height: 8, mime: "image/jpeg" });
  expect(result.raw).toBe(256);
});
test("Web Audio playback is bounded and decodes real Opus packets when supported", async ({ page }) => {
  await page.goto("/");
  await skipSplash(page);
  await page.locator("#connect-card h1").click();
  const result = await page.evaluate(async url => {
    const { MediaAudioPlayer, MediaFormat } = await import(url);
    const player = new MediaAudioPlayer({ maxBufferedSeconds: 0.2 });
    await player.start();
    const description = { x: 0, y: 0, width: 16000, height: 1, stride: 2, format: MediaFormat.PCM_S16LE, quality: 0 };
    try {
      await player.write({
        streamId: 1,
        frameId: 1,
        sequence: 1,
        dropped: 0,
        flags: 0,
        monotonicUs: 0n,
        description,
        bytes: new Uint8Array(640),
      });
      const pcmBuffered = player.bufferedSeconds;
      const config: AudioEncoderConfig = { codec: "opus", sampleRate: 48000, numberOfChannels: 1, bitrate: 32000 };
      const support = typeof AudioEncoder !== "undefined" && (await AudioEncoder.isConfigSupported(config)).supported;
      let packets = 0;
      if (support) {
        const encoded: Uint8Array[] = [];
        let failure: Error | undefined;
        const encoder = new AudioEncoder({
          output: packet => {
            const bytes = new Uint8Array(packet.byteLength);
            packet.copyTo(bytes);
            encoded.push(bytes);
          },
          error: e => {
            failure = e;
          },
        });
        encoder.configure(config);
        const input = new AudioData({
          format: "f32",
          sampleRate: 48000,
          numberOfFrames: 960,
          numberOfChannels: 1,
          timestamp: 0,
          data: new Float32Array(960),
        });
        encoder.encode(input);
        input.close();
        await encoder.flush();
        encoder.close();
        if (failure) throw failure;
        for (const bytes of encoded) {
          await player.write({
            streamId: 2,
            frameId: ++packets,
            sequence: packets,
            dropped: 0,
            flags: 0,
            monotonicUs: BigInt(packets * 20000),
            description: { ...description, width: 48000, format: MediaFormat.OPUS },
            bytes,
          });
        }
      }
      return { pcmBuffered, buffered: player.bufferedSeconds, opusSupported: !!support, packets };
    } finally {
      await player.close();
    }
  }, mediaModule);
  expect(result.pcmBuffered).toBeLessThanOrEqual(0.21);
  expect(result.buffered).toBeLessThanOrEqual(0.21);
  expect(result.opusSupported).toBe(true);
  expect(result.packets).toBeGreaterThan(0);
});
