import { test, expect } from "@playwright/test";

test("startup splash displays top-right skip button and skips immediately", async ({ page }) => {
  await page.goto("/?lang=zh-CN");

  const splash = page.locator("#splash-screen");
  const skipBtn = page.locator("#splash-skip");
  const enterBtn = page.locator("#splash-enter");

  await expect(splash).toBeVisible();
  await expect(skipBtn).toBeVisible();
  await expect(skipBtn).toContainText("跳过");
  await expect(enterBtn).toBeHidden();

  const fontLoaded = await page.evaluate(() =>
    document.fonts.ready.then(() =>
      [...document.fonts].some(f => f.family.includes("IrisSplashKai") && f.status === "loaded"),
    ),
  );
  expect(fontLoaded).toBe(true);

  const viewport = page.viewportSize()!;
  const box = await skipBtn.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThan(viewport.width * 0.65);
  expect(box!.y).toBeLessThan(viewport.height * 0.25);

  await skipBtn.click();
  await expect(splash).toBeHidden();
  await expect(page.locator("#connect")).toBeVisible();
  await expect(page.locator("#connect")).toBeEnabled();
});

test("startup splash completes ~5s animation, stays open without auto-exit, and enters on click", async ({
  page,
}) => {
  await page.goto("/?lang=zh-CN");

  const splash = page.locator("#splash-screen");
  const enterBtn = page.locator("#splash-enter");

  await expect(splash).toBeVisible();
  await page.waitForTimeout(500);
  await expect(enterBtn).toBeHidden();

  await expect(enterBtn).toBeVisible({ timeout: 7500 });
  await expect(enterBtn).toContainText("御风进入");

  // Confirm it does NOT auto-exit after animation completes
  await page.waitForTimeout(1500);
  await expect(splash).toBeVisible();
  await expect(enterBtn).toBeVisible();

  await enterBtn.click();
  await expect(splash).toBeHidden();
  await expect(page.locator("#connect")).toBeVisible();
});

test("startup splash supports English locale", async ({ page }) => {
  await page.goto("/?lang=en");

  const splash = page.locator("#splash-screen");
  const skipBtn = page.locator("#splash-skip");

  await expect(splash).toBeVisible();
  await expect(splash).toContainText("Realm of Iris");
  await expect(skipBtn).toContainText("Skip");

  await skipBtn.click();
  await expect(splash).toBeHidden();
});
