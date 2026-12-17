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
  for (const href of await main.locator('a[href^="#"]').evaluateAll((links) =>
    links.map((link) => link.getAttribute("href")!),
  )) {
    await expect(main.locator(href)).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // Banner comercial (si corresponde a la fecha): sin auto-enlace ni desborde en móvil 390px y escritorio 1280px
  const banner = main.locator("section[data-event-slug]");
  if ((await banner.count()) > 0) {
    await expect(banner.locator('a[href="/promos-hoy"]')).toHaveCount(0);
    await expect(banner).toHaveAttribute("data-event-phase", /^(active|upcoming)$/);
    await expect(banner).toHaveAttribute("data-event-date-status", /^(confirmed|estimated)$/);
  }

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 720 },
  ]) {
    await page.setViewportSize(viewport);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `sin overflow horizontal en ${viewport.width}x${viewport.height}`,
    ).toBe(true);
  }
});

test("Rutas principales siguen compatibles junto al calendario de eventos", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const route of ["/", "/buscar", "/indice"]) {
    const res = await page.goto(route);
    expect(res?.status(), `status 200 en ${route}`).toBe(200);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `sin overflow horizontal en ${route}`,
    ).toBe(true);
  }
});
