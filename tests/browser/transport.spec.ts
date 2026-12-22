import { test, expect } from "@playwright/test";

test("WebUSB is the default and Web Serial remains selectable", async ({ page }) => {
  await page.goto("/");
  await page.locator("#splash-skip").click();
  const selector = page.locator("#transport-mode");
  await expect(selector).toHaveValue("webusb");
  await selector.selectOption("webserial");
  await expect(selector).toHaveValue("webserial");
  await selector.selectOption("webusb");
  await expect(selector).toHaveValue("webusb");
});

test("Linux users without WebUSB support see udev guidance", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "usb", { configurable: true, value: undefined });
  });
  await page.goto("/");
  await page.locator("#splash-skip").click();
  await expect(page.locator("#support")).toBeVisible();
  if (/Linux/i.test(await page.evaluate(() => navigator.userAgent))) {
    await expect(page.locator("#linux-udev-help")).toBeVisible();
  }
});
