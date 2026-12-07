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
  await expect(dialog.getByLabel("胸径下限（cm）")).toHaveAttribute(
    "aria-valuenow",
    "14",
  );
  await expect(dialog.getByLabel("地径下限（cm）")).toHaveValue("");
  for (const [label, value] of [
    ["胸径上限（cm）", "15"],
    ["地径下限（cm）", "16"],
    ["地径上限（cm）", "18"],
    ["冠幅下限（m）", "2.5"],
    ["冠幅上限（m）", "3"],
    ["株高下限（m）", "4.2"],
    ["株高上限（m）", "5"],
  ])
    await dialog.getByLabel(label).fill(value);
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
  for (const spec of [
    "胸径 14–15 cm",
    "地径 16–18 cm",
    "冠幅 2.5–3 m",
    "株高 4.2–5 m",
  ]) {
    await expect(measurement).toContainText(spec);
  }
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
  await page.goto("/inventory");
  await page.getByRole("button", { name: "登记批次" }).click();
  await dialog.getByLabel("所属地块").click();
  await page
    .getByText(/东圃一号地 · DK-DEMO-01/)
    .first()
    .click();
  await dialog.getByLabel("树种").fill("验收香樟");
  await dialog.getByLabel("苗木来源").fill("苗圃试种");
  await dialog.getByLabel("在圃数量（株）").fill("10");
  await dialog.getByLabel("胸径下限（cm）").fill("12");
  await dialog.getByLabel("胸径上限（cm）").fill("11");
  await dialog.getByLabel("地径下限（cm）").fill("14");
  await dialog.getByLabel("地径上限（cm）").fill("15");
  await dialog.getByLabel("测量数量（株）").fill("8");
  await dialog.getByLabel("合格数量（株）").fill("7");
  await dialog.getByLabel("树形").fill("全冠");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog.getByText("上限不能小于下限")).toBeVisible();
  await dialog.getByLabel("胸径上限（cm）").fill("13.5");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/inventory\/[^/]+$/);
  await page.reload();
  const first = history.locator(".ant-list-item");
  await expect(first).toHaveCount(1);
  await expect(first).toContainText("胸径 12–13.5 cm · 地径 14–15 cm");
  await expect(first).toContainText("实测 8 株，合格 7 株");
}
