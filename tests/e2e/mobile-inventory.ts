import { expect, type Page } from "@playwright/test";

export async function verifyMobileInventory(page: Page, batchId: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/inventory/" + batchId);
  const history = page
    .locator(".ant-card")
    .filter({ has: page.getByText("历次实测", { exact: true }) });
  await expect(history).toBeVisible();
  const previous = await history.locator(".ant-list-item").count();
  await page.getByRole("button", { name: "现场复测" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("树形", { exact: true }).fill("全冠（现场复核）");
  await dialog.getByLabel("现场照片").setInputFiles({
    name: "field-measurement.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFElEQVR4nGNwzU3AgxhGpXOxBAsAyEJrCWpFiFkAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  const day = await dialog.getByLabel("拍摄日期").inputValue();
  await dialog.getByRole("button", { name: /^保\s*存$/ }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(history.locator(".ant-list-item")).toHaveCount(previous + 1);
  const measurement = history.locator(".ant-list-item").first();
  await expect(measurement).toContainText("全冠（现场复核）");
  await expect(measurement).toContainText("cm");
  const photo = measurement.getByRole("link", { name: "现场照片 · " + day });
  await expect(photo).toBeVisible();
  const href = await photo.getAttribute("href");
  const file = await page.request.get(href!);
  expect(file.status()).toBe(200);
  expect(file.headers()["content-type"]).toContain("image/png");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}
