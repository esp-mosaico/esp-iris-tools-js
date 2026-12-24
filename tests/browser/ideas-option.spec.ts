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
