import { test, expect } from "@playwright/test";

test("public index page renders methodology and honest data state", async ({ page }) => {
  await page.goto("/indice");

  await expect(
    page.getByRole("heading", { level: 1, name: /Índice de precios/i }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 2, name: /Metodología/i }),
  ).toBeVisible();

  // Debe mostrar uno de los tres estados honestos: resumen con datos, sin datos
  // todavía, o error temporal de lectura (nunca pantalla rota).
  await expect(
    page
      .getByText(/Índice actual/i)
      .or(page.getByText(/Todavía no hay datos publicados del índice/i))
      .or(page.getByText(/No pudimos leer el resumen del índice/i))
      .first(),
  ).toBeVisible();
});
