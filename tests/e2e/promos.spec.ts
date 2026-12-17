import { test, expect } from "@playwright/test";

test("Promos incluye fuentes oficiales y permite comparar aun sin datos", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const response = await page.goto("/promos-hoy");
  expect(response?.status()).toBe(200);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Promos bancarias hoy");
  await expect(main.locator('a[href="/promos-hoy"]')).toHaveCount(0);
  await expect(main.locator('#bancos a[href^="https://"]')).toHaveCount(4);
  await expect(main.locator('#precios a[href="/#buscar"]')).toBeVisible();
  for (const href of await main.locator('a[href^="#"]').evaluateAll(links =>
    links.map(link => link.getAttribute("href")!),
  )) {
    await expect(main.locator(href)).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
