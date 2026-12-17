import { test, expect } from "@playwright/test";

test("buscadores externos y política de Google aislada del comparador", async ({ page, request }) => {
  // No se envía ninguna consulta a Google en esta prueba.
  const response = await request.get("/buscar/google?q=rtx+5070", { maxRedirects: 0 });
  expect([200, 303]).toContain(response.status());
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(response.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response.headers()["content-security-policy"]).toContain("https://cse.google.com");
  if (response.status() === 200) {
    expect(await response.text()).toContain("gcse-searchresults-only");
  } else {
    expect(new URL(response.headers().location).hostname).toBe("www.google.com");
  }
  const main = await page.goto("/buscar");
  expect(main?.headers()["content-security-policy"]).not.toContain("https://cse.google.com");
  expect((await request.get("/buscar/google?q=test%40ejemplo.com", { maxRedirects: 0 })).status()).toBe(400);
});

test("Google sólo carga al elegirlo y se puede volver al comparador si falla", async ({ page, context, request }) => {
  const path = "/buscar/google?q=rtx+5070";
  const configured = (await request.get(path, { maxRedirects: 0 })).status() === 200;
  let requests = 0;
  await context.route("https://cse.google.com/**", async route => {
    requests++;
    return route.abort();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/buscar");
  expect(requests).toBe(0);

  if (!configured) {
    const fallback = await request.get(path, { maxRedirects: 0 });
    expect(fallback.status()).toBe(303);
    const url = new URL(fallback.headers().location);
    expect(url.hostname).toBe("www.google.com");
    expect(url.searchParams.get("q")).toBe("rtx 5070 precio Argentina");
    return;
  }

  await page.goto(path);
  expect(requests).toBe(1);
  await expect(page.getByRole("link", { name: /Volver al comparador/ })).toHaveAttribute("href", "/buscar?q=rtx+5070");
  await expect(page.getByRole("link", { name: /búsqueda general/ })).toHaveAttribute("href", /^https:\/\/www\.google\.com\/search\?/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);

  // Verificar móvil 360px y retorno al comparador cuando cse.js está bloqueado
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  await page.getByRole("link", { name: /Volver al comparador/ }).click();
  await page.waitForURL("**/buscar?q=rtx+5070");
});

test("ExploreWeb aparece sin resultados y con resultados parciales, sin cargar cse.js ni desbordar", async ({ page, context, request }) => {
  const configured = (await request.get("/buscar/google?q=rtx+5070", { maxRedirects: 0 })).status() === 200;
  let cseCalls = 0;
  await context.route("https://cse.google.com/**", route => {
    cseCalls++;
    return route.abort();
  });

  // 1. Consulta sin resultados (respuesta /api/search simulada)
  await page.route("**/api/search?**", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      query: "rtx 5070",
      comparisonQuery: "rtx 5070",
      detectedType: "text",
      status: "ready",
      total: 0,
      exactMatches: [],
      similarMatches: [],
      usedDemoFallback: false,
      searchedAt: "2026-12-17T00:00:00.000Z",
      storesQueried: ["cetrogar"],
      storesResponded: [],
      storesFailed: [],
      scope: "core",
    }),
  }));

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/buscar?q=rtx+5070");
  const explore = page.locator("section[aria-labelledby='explorar-web']");
  await expect(explore).toBeVisible({ timeout: 10_000 });
  await expect(explore.getByRole("link", { name: /Brave Search/ })).toHaveAttribute(
    "href",
    "https://search.brave.com/search?q=rtx+5070+precio+Argentina",
  );
  const googleLink = explore.getByRole("link", { name: configured ? /Google en tiendas/ : /^Google/ }).first();
  if (configured) {
    await expect(googleLink).toHaveAttribute("href", "/buscar/google?q=rtx+5070");
  } else {
    await expect(googleLink).toHaveAttribute("href", /^https:\/\/www\.google\.com\/search\?q=rtx\+5070/);
  }
  expect(cseCalls).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  // 2. Resultados parciales (1 oferta) + escritorio y 390px
  await page.unroute("**/api/search?**");
  await page.route("**/api/search?**", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      query: "rtx 5070",
      comparisonQuery: "rtx 5070",
      detectedType: "text",
      status: "ready",
      total: 1,
      exactMatches: [{
        matchType: "exact",
        detailAvailable: false,
        bestOffer: {
          id: "sim-1", productId: "sim-p1", storeId: "s1",
          title: "Placa MSI RTX 5070 Ventus 2X 12GB", price: 1749990, currency: "ARS",
          productUrl: "https://gezatek.com.ar/placas/rtx-5070-sim.html", available: true, isDemo: false,
          store: { id: "s1", name: "Gezatek", slug: "gezatek" },
        },
        product: {
          id: "sim-p1", slug: "msi-rtx5070-sim", name: "Placa MSI RTX 5070 Ventus 2X 12GB",
          normalizedName: "placa msi rtx 5070 ventus 2x 12gb", categoryId: "c1", offers: [{
            id: "sim-1", productId: "sim-p1", storeId: "s1",
            title: "Placa MSI RTX 5070 Ventus 2X 12GB", price: 1749990, currency: "ARS",
            productUrl: "https://gezatek.com.ar/placas/rtx-5070-sim.html", available: true, isDemo: false,
            store: { id: "s1", name: "Gezatek", slug: "gezatek" },
          }],
        },
      }],
      similarMatches: [],
      usedDemoFallback: false,
      searchedAt: "2026-12-17T00:00:00.000Z",
      storesQueried: ["gezatek"],
      storesResponded: ["gezatek"],
      storesFailed: [],
      scope: "core",
    }),
  }));

  for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(vp);
    await page.goto("/buscar?q=rtx+5070");
    await expect(explore).toBeVisible({ timeout: 10_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }
  expect(cseCalls).toBe(0);

  // Sin secretos en el HTML entregado al cliente
  const html = await page.content();
  expect(html).not.toMatch(/GSC_PRIVATE_KEY|BRAVE_SEARCH_API_KEY|SUPABASE_SERVICE_ROLE_KEY|CRON_SECRET/);

  // Con ID configurado, hacer clic en el botón de Google abre /buscar/google y recién entonces solicita cse.js
  if (configured) {
    await explore.getByRole("link", { name: /Google en tiendas/ }).first().click();
    await page.waitForURL("**/buscar/google?q=rtx+5070");
    expect(cseCalls).toBe(1);
    await expect(page.getByRole("link", { name: /Volver al comparador/ })).toBeVisible();
  }
});
