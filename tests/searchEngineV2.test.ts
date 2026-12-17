import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  computeEquivalentSavings,
  extractVtexPriceBreakdown,
  getListDiscountPct,
  isLikelyInstallmentMistake,
} from "../src/lib/pricing";
import {
  groupByConsistentVariant,
  inferProductCondition,
  levenshteinDistance,
  resolveCanonicalKeyWithConfidence,
} from "../src/lib/utils/text";
import { createVtexProvider } from "../src/providers/stores/vtexProvider";
import { getDiscoveryDailyBudget } from "../src/services/discoveryQueueService";
import { allocateTierQuotas } from "../src/services/priceSnapshotService";
import {
  getStoreRegistrySummary,
  selectActiveStoreSlugs,
} from "../src/providers/stores/registry";
import { createShopifyProvider } from "../src/providers/stores/shopifyProvider";
import { parseTiendanubeProductHtml } from "../src/providers/stores/tiendanubeProvider";
import { createWooCommerceProvider } from "../src/providers/stores/woocommerceProvider";
import {
  calculatePriceHistoryStats,
  getPriceHistoryForRange,
  groupHistoryByStore,
  type PriceHistoryPoint,
} from "../src/services/priceHistoryService";
import {
  resolveQuerySynonym,
  suggestTypoCorrection,
} from "../src/services/searchLearningService";
import {
  runDailyReport,
  runHealthWatch,
  type MonitoringDependencies,
} from "../src/services/monitoringService";
import { GET as healthWatchGet } from "../src/app/api/internal/health-watch/route";
import { searchProducts } from "../src/services/searchService";
import type { StoreProvider } from "../src/providers/stores";

const originalFetch = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

// ---------------------------------------------------------------------------
// 1. Identificación de variantes y nivel de confianza (Etapa 6)
// ---------------------------------------------------------------------------

test("separa RTX 5070 vs RTX 5070 Ti, Ventus 2X vs 3X y ASUS vs MSI", () => {
  const msi2x = resolveCanonicalKeyWithConfidence({
    name: "Placa de Video MSI GeForce RTX 5070 12GB Ventus 2X OC",
    brand: "MSI",
  });
  const msi3x = resolveCanonicalKeyWithConfidence({
    name: "Placa de Video MSI GeForce RTX 5070 12GB Ventus 3X OC",
    brand: "MSI",
  });
  const msiTi = resolveCanonicalKeyWithConfidence({
    name: "Placa de Video MSI GeForce RTX 5070 Ti 16GB Ventus 2X OC",
    brand: "MSI",
  });
  const asus2x = resolveCanonicalKeyWithConfidence({
    name: "Placa de Video ASUS GeForce RTX 5070 12GB Prime OC",
    brand: "ASUS",
  });

  assert.equal(msi2x.key, "msi-rtx5070-ventus-2x-12gb-oc");
  assert.ok(msi2x.confidence >= 90);
  assert.notEqual(msi2x.key, msi3x.key);
  assert.notEqual(msi2x.key, msiTi.key);
  assert.notEqual(msi2x.key, asus2x.key);
});

test("separa Samsung A55 128/256 GB, Ryzen 5 5600/5600X/5600G y SSD 1/2 TB", () => {
  const a55_128 = resolveCanonicalKeyWithConfidence({
    name: "Celular Samsung Galaxy A55 5G 128GB",
    brand: "Samsung",
  });
  const a55_256 = resolveCanonicalKeyWithConfidence({
    name: "Celular Samsung Galaxy A55 5G 256GB",
    brand: "Samsung",
  });
  assert.ok(a55_128.key && a55_256.key);
  assert.notEqual(a55_128.key, a55_256.key);

  const r5600 = resolveCanonicalKeyWithConfidence({
    name: "Procesador AMD Ryzen 5 5600 AM4",
    brand: "AMD",
  });
  const r5600x = resolveCanonicalKeyWithConfidence({
    name: "Procesador AMD Ryzen 5 5600X AM4",
    brand: "AMD",
  });
  const r5600g = resolveCanonicalKeyWithConfidence({
    name: "Procesador AMD Ryzen 5 5600G AM4",
    brand: "AMD",
  });
  assert.ok(r5600.key && r5600x.key && r5600g.key);
  assert.notEqual(r5600.key, r5600x.key);
  assert.notEqual(r5600.key, r5600g.key);
  assert.notEqual(r5600x.key, r5600g.key);

  const ssd1 = resolveCanonicalKeyWithConfidence({
    name: "Disco Solido SSD Kingston NV3 1TB M.2 NVMe",
    brand: "Kingston",
  });
  const ssd2 = resolveCanonicalKeyWithConfidence({
    name: "Disco Solido SSD Kingston NV3 2TB M.2 NVMe",
    brand: "Kingston",
  });
  assert.ok(ssd1.key && ssd2.key);
  assert.notEqual(ssd1.key, ssd2.key);
});

test("separa notebooks de 16 GB y 32 GB RAM y separa nuevo/usado/reacondicionado", () => {
  const groupsRam = groupByConsistentVariant(
    [
      { name: "Notebook Lenovo IdeaPad Slim 3 16GB RAM 512GB SSD", brand: "Lenovo", ean: "7790001112223", storeSlug: "cetrogar", condition: "NEW" as const },
      { name: "Notebook Lenovo IdeaPad Slim 3 32GB RAM 512GB SSD", brand: "Lenovo", ean: "7790001112223", storeSlug: "naldo", condition: "NEW" as const },
    ],
    (x) => x,
  );
  assert.equal(groupsRam.length, 2, "16 GB y 32 GB nunca deben fusionarse aunque repitan EAN");

  const groupsCond = groupByConsistentVariant(
    [
      { name: "Celular Samsung Galaxy A55 5G 256GB", brand: "Samsung", storeSlug: "cetrogar", condition: "NEW" as const },
      { name: "Celular Samsung Galaxy A55 5G 256GB", brand: "Samsung", storeSlug: "naldo", condition: "USED" as const },
      { name: "Celular Samsung Galaxy A55 5G 256GB", brand: "Samsung", storeSlug: "oncity", condition: "REFURBISHED" as const },
    ],
    (x) => x,
  );
  assert.equal(groupsCond.length, 3, "NEW, USED y REFURBISHED deben quedar separados");
  assert.deepEqual(
    groupsCond.map((g) => g.conditionBucket).sort(),
    ["new", "refurbished", "used"],
  );
});

// ---------------------------------------------------------------------------
// 2. Desglose de precios, cuotas y ahorro equivalente (Etapa 7)
// ---------------------------------------------------------------------------

test("extrae desglose VTEX (lista, transferencia, cuotas sin interés y financiadas) sin confundir cuota con precio", () => {
  const breakdown = extractVtexPriceBreakdown({
    price: 1_000_000,
    listPrice: 1_250_000,
    installments: [
      { NumberOfInstallments: 1, Value: 900_000, PaymentSystemName: "Transferencia Bancaria", InterestRate: 0 },
      { NumberOfInstallments: 6, Value: 166_666.67, TotalValuePlusInterestRate: 1_000_000, InterestRate: 0 },
      { NumberOfInstallments: 12, Value: 105_000, TotalValuePlusInterestRate: 1_260_000, InterestRate: 4.5 },
      // Cuota rota cuyo total es mucho menor al precio base: debe ignorarse.
      { NumberOfInstallments: 3, Value: 100_000, TotalValuePlusInterestRate: 300_000, InterestRate: 0 },
    ],
  });

  assert.equal(breakdown.listPrice, 1_250_000);
  assert.equal(breakdown.cashPrice, 1_000_000);
  assert.equal(breakdown.transferPrice, 900_000);
  assert.equal(breakdown.installmentsCount, 6);
  assert.equal(breakdown.installmentsInterestFree, true);
  assert.equal(getListDiscountPct(1_000_000, 1_250_000), 20);

  assert.equal(
    isLikelyInstallmentMistake({ candidatePrice: 100_000, referencePrice: 1_200_000, installmentsCount: 12 }),
    true,
  );
  assert.equal(
    isLikelyInstallmentMistake({ candidatePrice: 1_150_000, referencePrice: 1_200_000, installmentsCount: 12 }),
    false,
  );
});

test("computeEquivalentSavings compara tiendas únicas bajo condiciones equivalentes", () => {
  const savings = computeEquivalentSavings([
    { storeSlug: "a", storeName: "Tienda A", price: 500_000, transferPrice: 450_000, available: true },
    // Segunda oferta de la misma tienda A: no debe contar como segunda tienda.
    { storeSlug: "a", storeName: "Tienda A", price: 520_000, transferPrice: 470_000, available: true },
    { storeSlug: "b", storeName: "Tienda B", price: 510_000, transferPrice: 500_000, available: true },
  ]);

  assert.ok(savings);
  assert.equal(savings.uniqueStores, 2);
  assert.equal(savings.basis, "transfer");
  assert.equal(savings.amount, 50_000);
  assert.equal(savings.percentage, 10);
  assert.equal(savings.lowestStoreName, "Tienda A");
  assert.equal(savings.comparedStoreName, "Tienda B");

  // Si solo hay una tienda disponible, devuelve null.
  const single = computeEquivalentSavings([
    { storeSlug: "a", storeName: "Tienda A", price: 500_000, available: true },
    { storeSlug: "a", storeName: "Tienda A", price: 600_000, available: true },
  ]);
  assert.equal(single, null);
});

// ---------------------------------------------------------------------------
// 3. Adaptadores modulares (WooCommerce, Shopify, Tiendanube) y registro (Etapa 3)
// ---------------------------------------------------------------------------

test("WooCommerce adapter respeta currency_minor_unit 0 y 2, descarta USD y separa sale/regular", async () => {
  globalThis.fetch = (async () =>
    Response.json([
      {
        id: 101,
        name: "Placa de Video RTX 5070 MSI",
        permalink: "https://wc-test.com.ar/producto/rtx-5070",
        sku: "MSI-5070",
        is_in_stock: true,
        is_purchasable: true,
        prices: { price: "120000000", regular_price: "140000000", sale_price: "120000000", currency_code: "ARS", currency_minor_unit: 2 },
        images: [{ src: "https://wc-test.com.ar/img.jpg" }],
      },
      {
        id: 102,
        name: "Mouse Gamer",
        permalink: "https://wc-test.com.ar/producto/mouse",
        is_in_stock: true,
        is_purchasable: true,
        prices: { price: "45000", regular_price: "45000", currency_code: "ARS", currency_minor_unit: 0 },
      },
      {
        id: 103,
        name: "Item en dolares",
        permalink: "https://wc-test.com.ar/producto/usd",
        is_in_stock: true,
        is_purchasable: true,
        prices: { price: "50000", currency_code: "USD", currency_minor_unit: 2 },
      },
    ])) as typeof fetch;

  const provider = createWooCommerceProvider({
    slug: "wc-test-unit",
    name: "WC Test",
    baseUrl: "https://wc-test.com.ar",
  });
  const items = await provider.searchProducts("rtx");
  assert.equal(items.length, 2);
  assert.equal(items[0].price, 1_200_000);
  assert.equal(items[0].listPrice, 1_400_000);
  assert.equal(items[1].price, 45_000);
});

test("Shopify adapter normaliza variantes y compare_at_price", async () => {
  globalThis.fetch = (async () =>
    Response.json({
      products: [
        {
          id: 99,
          title: "Classic Clog",
          handle: "classic-clog",
          vendor: "Crocs",
          images: [{ src: "https://cdn.shopify.com/clog.png" }],
          variants: [
            { id: 1, title: "Default Title", price: "89999.00", compare_at_price: "99999.00", available: true },
          ],
        },
      ],
    })) as typeof fetch;

  const provider = createShopifyProvider({
    slug: "shopify-test-unit",
    name: "Shopify Test",
    baseUrl: "https://shopify-test.com.ar",
  });
  const items = await provider.listCatalogPage!({ page: 1, pageSize: 10 });
  assert.equal(items.length, 1);
  assert.equal(items[0].price, 89_999);
  assert.equal(items[0].listPrice, 99_999);
  assert.equal(items[0].available, true);
});

test("Tiendanube parser lee JSON-LD ARS válido, detecta OutOfStock y rechaza USD o faltantes", () => {
  const cfg = { slug: "tn-test", name: "TN Test", baseUrl: "https://tn-test.com.ar" };
  const htmlOk = `<html><body><h1>Ryzen 5 5600</h1><script type="application/ld+json">${JSON.stringify({
    "@type": "Product",
    sku: "R5-5600",
    brand: { name: "AMD" },
    offers: { "@type": "Offer", priceCurrency: "ARS", price: 189999, availability: "https://schema.org/OutOfStock" },
  })}</script></body></html>`;
  const parsed = parseTiendanubeProductHtml(cfg, "https://tn-test.com.ar/productos/ryzen/", htmlOk);
  assert.ok(parsed);
  assert.equal(parsed.price, 189_999);
  assert.equal(parsed.available, false);
  assert.equal(parsed.sku, "R5-5600");

  const htmlUsd = htmlOk.replace('"ARS"', '"USD"');
  assert.equal(parseTiendanubeProductHtml(cfg, "https://tn-test.com.ar/productos/usd/", htmlUsd), null);
});

test("selectActiveStoreSlugs enruta por vertical, excluye robots_blocked y gatea Frávega", () => {
  const summary = getStoreRegistrySummary();
  assert.equal(summary.activeCount, 71);
  assert.equal(summary.partialCount, 12);
  assert.equal(summary.robotsBlockedCount, 2);

  const sportsAll = selectActiveStoreSlugs({ query: "zapatillas", scope: "all", includeFravega: false });
  assert.ok(!sportsAll.selected.includes("asics"), "asics es partial sin stock verificable y no debe consultarse en vivo");

  const techCore = selectActiveStoreSlugs({ query: "RTX 5070", scope: "core", includeFravega: false });
  assert.ok(!techCore.selected.includes("farmacity"), "query tech no debe consultar farmacity");
  assert.ok(!techCore.selected.includes("topper"), "query tech no debe consultar topper");
  assert.ok(!techCore.selected.includes("sporting"), "sporting es robots_blocked");
  assert.ok(!techCore.selected.includes("megatone"), "megatone es robots_blocked");
  assert.ok(!techCore.selected.includes("fravega"), "fravega gateado sin FRAVEGA_ENABLED");

  const techWithFravega = selectActiveStoreSlugs({ query: "RTX 5070", scope: "all", includeFravega: true });
  assert.ok(techWithFravega.selected.includes("fravega"));
  assert.ok(techWithFravega.selected.length >= techCore.selected.length);
});

// ---------------------------------------------------------------------------
// 4. Aprendizaje de búsquedas (sinónimos y corrección ortográfica) (Etapa 4)
// ---------------------------------------------------------------------------

test("resolveQuerySynonym, suggestTypoCorrection y levenshteinDistance", async () => {
  const syn = await resolveQuerySynonym("play 5", { skipDb: true });
  assert.equal(syn.resolved, "playstation 5");
  assert.ok(syn.applied);

  const ean = await resolveQuerySynonym("884942526060", { skipDb: true });
  assert.equal(ean.resolved, "884942526060");
  assert.equal(ean.applied, null);

  assert.equal(levenshteinDistance("samsung", "samsng"), 1);
  const typo = suggestTypoCorrection("samsng galaxy a55");
  assert.ok(typo && /samsung galaxy a55/i.test(typo), `esperaba sugerencia para typo, obtuvo: ${typo}`);
});

// ---------------------------------------------------------------------------
// 5. Historial ampliado (mediana, tendencia, ventanas 7/30/90/180/365, por tienda) (Etapa 8)
// ---------------------------------------------------------------------------

test("calculatePriceHistoryStats calcula mediana, tendencia y ventanas nulas sin fabricar datos", () => {
  const nowMs = Date.parse("2026-12-17T12:00:00.000Z");
  const makePt = (iso: string, price: number, storeSlug = "cetrogar", storeName = "Cetrogar"): PriceHistoryPoint => ({
    date: iso.slice(0, 10),
    recordedAt: iso,
    price,
    currency: "ARS",
    source: "cron",
    isDemo: false,
    storeSlug,
    storeName,
  });

  // Puntos hace 40, 20 y 15 días (ninguno en últimos 7 días).
  const points: PriceHistoryPoint[] = [
    makePt("2026-11-07T10:00:00.000Z", 200_000, "cetrogar", "Cetrogar"),
    makePt("2026-11-27T10:00:00.000Z", 180_000, "naldo", "Naldo"),
    makePt("2026-12-02T10:00:00.000Z", 150_000, "cetrogar", "Cetrogar"),
  ];

  const stats = calculatePriceHistoryStats(points, 150_000, nowMs);
  assert.equal(stats.medianPrice, 180_000);
  assert.equal(stats.trend, "down");
  assert.equal(stats.windows[7], null, "no debe inventar datos para ventana 7d vacía");
  assert.equal(stats.windows[30]?.pointsCount, 2);
  assert.equal(stats.windows[90]?.pointsCount, 3);
  assert.equal(stats.windows[180]?.pointsCount, 3);
  assert.equal(stats.windows[365]?.pointsCount, 3);
  assert.equal(getPriceHistoryForRange(points, "all").length, 3);

  const byStore = groupHistoryByStore(points);
  assert.equal(byStore.length, 2);
  assert.equal(byStore[0].storeSlug, "cetrogar");
  assert.equal(byStore[0].points.length, 2);
  assert.equal(byStore[1].storeSlug, "naldo");
});

// ---------------------------------------------------------------------------
// 6. Monitoreo resiliente a caída de Postgres y HTTP 503 (Etapa 10)
// ---------------------------------------------------------------------------

test("runHealthWatch y runDailyReport envían alerta aunque Postgres lance 28P01", async () => {
  const sent: Array<{ subject: string; text: string }> = [];
  const fakePrismaDown = {
    $queryRaw: async () => {
      throw new Error("FATAL: password authentication failed for user (28P01)");
    },
    providerLog: {
      findMany: async () => {
        throw new Error("28P01 providerLog rejected");
      },
    },
    scrapeJob: {
      findMany: async () => {
        throw new Error("28P01 scrapeJob rejected");
      },
    },
    systemHealthLog: {
      findFirst: async () => {
        throw new Error("28P01");
      },
      create: async () => {
        throw new Error("28P01");
      },
    },
  } as unknown as MonitoringDependencies["prisma"];

  const deps: MonitoringDependencies = {
    prisma: fakePrismaDown,
    sendEmail: async (payload) => {
      sent.push({ subject: payload.subject, text: payload.text });
      return { status: "sent" as const, id: "mock-id" };
    },
    checkWebFn: async () => ({ issue: null, snapshot: { ok: true, httpStatus: 200 } }),
    checkSitemapFn: async () => ({ issue: null, snapshot: { ok: true, httpStatus: 200, urlCount: 100 } }),
    skipFallbackDedupe: true,
  };

  const watchRes = await runHealthWatch(deps);
  assert.equal(watchRes.status, "database_unavailable");
  assert.equal(watchRes.emailStatus, "sent");

  const dailyRes = await runDailyReport(deps);
  assert.equal(dailyRes.status, "database_unavailable");
  assert.equal(dailyRes.emailStatus, "sent");

  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /28P01|sin conexión/i);
  assert.match(sent[1].subject, /DB SIN CONEXIÓN/i);
});

test("GET /api/internal/health-watch responde HTTP 503 cuando la DB no está configurada", async () => {
  const prevSecret = process.env.CRON_SECRET;
  const prevDb = process.env.DATABASE_URL;
  const prevDirect = process.env.DIRECT_URL;
  const prevResend = process.env.RESEND_API_KEY;
  process.env.CRON_SECRET = "test-cron-secret-v2";
  delete process.env.DATABASE_URL;
  delete process.env.DIRECT_URL;
  delete process.env.RESEND_API_KEY;

  try {
    const req = new Request("http://localhost:3000/api/internal/health-watch", {
      headers: { Authorization: "Bearer test-cron-secret-v2" },
    });
    const res = await healthWatchGet(req);
    assert.equal(res.status, 503);
    const body = (await res.json()) as { status: string };
    assert.equal(body.status, "database_unavailable");
  } finally {
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;
    if (prevDb !== undefined) process.env.DATABASE_URL = prevDb;
    if (prevDirect !== undefined) process.env.DIRECT_URL = prevDirect;
    if (prevResend !== undefined) process.env.RESEND_API_KEY = prevResend;
  }
});

// ---------------------------------------------------------------------------
// 7. Casos borde: tienda caída, precio cero y búsquedas simultáneas (Etapa 12)
// ---------------------------------------------------------------------------

test("searchProducts tolera tienda caída, ignora precio inválido y soporta búsquedas simultáneas", async () => {
  const downProvider: StoreProvider = {
    name: "store-down",
    searchProducts: async () => {
      throw new Error("ECONNRESET");
    },
    getProductByUrl: async () => null,
    getCurrentPrice: async () => null,
    normalizeProductData: (raw) => raw as never,
  };
  const validProvider: StoreProvider = {
    name: "store-ok",
    searchProducts: async () => [
      {
        externalId: "p-1",
        provider: "store-ok",
        storeSlug: "store-ok",
        storeName: "Tienda OK",
        title: "Taladro Percutor Bosch GSB 13 RE",
        name: "Taladro Percutor Bosch GSB 13 RE",
        normalizedName: "taladro percutor bosch gsb 13 re",
        brand: "Bosch",
        categorySlug: "herramientas",
        price: 129_999,
        currency: "ARS",
        productUrl: "https://store-ok.com.ar/bosch",
        available: true,
        condition: "NEW",
        isDemo: false,
        lastCheckedAt: new Date(),
      },
      {
        externalId: "p-zero",
        provider: "store-ok",
        storeSlug: "store-ok",
        storeName: "Tienda OK",
        title: "Taladro Percutor Bosch Precio Cero",
        name: "Taladro Percutor Bosch Precio Cero",
        normalizedName: "taladro percutor bosch precio cero",
        brand: "Bosch",
        categorySlug: "herramientas",
        price: 0,
        currency: "ARS",
        productUrl: "https://store-ok.com.ar/bosch-zero",
        available: true,
        condition: "NEW",
        isDemo: false,
        lastCheckedAt: new Date(),
      },
    ],
    getProductByUrl: async () => null,
    getCurrentPrice: async () => null,
    normalizeProductData: (raw) => raw as never,
  };

  const searchDeps = {
    vtexProviders: [downProvider, validProvider],
    prismaClient: null,
    discoverWeb: async () => ({ products: [], links: [] }),
    recentOffers: async () => [],
    persistGroups: async () => ({
      bySlug: new Map(),
      databaseStatus: "ok" as const,
      persistedCount: 0,
      failedCount: 0,
      persistedSlugs: new Map<string, string>(),
      failedSlugs: new Set<string>(),
    }),
  };

  const [r1, r2] = await Promise.all([
    searchProducts("Taladro Bosch GSB 13 RE", searchDeps),
    searchProducts("Taladro Bosch GSB 13 RE", searchDeps),
  ]);

  assert.equal(r1.usedDemoFallback, false);
  assert.equal(r2.usedDemoFallback, false);
  assert.ok(r1.total >= 1);
  assert.equal(r1.total, r2.total);
  const allPrices = [...r1.exactMatches, ...r1.similarMatches].flatMap((i) =>
    i.product.offers.map((o) => o.price),
  );
  assert.ok(allPrices.every((p) => p > 0), "no deben aparecer ofertas con precio 0");
  assert.ok(r1.storesFailed?.includes("store-down"), "debe reportar tienda caída");
  assert.ok(r1.storesResponded?.includes("store-ok"), "debe reportar tienda que respondió");
});

// ---------------------------------------------------------------------------
// 8. Stock real VTEX, condición, filtro de accesorios/subcadenas y budget 20/día
// ---------------------------------------------------------------------------

test("VTEX respeta IsAvailable/AvailableQuantity, elige seller disponible e infiere condición", async () => {
  const provider = createVtexProvider({
    name: "vtex-stock-test",
    storeSlug: "vtex-stock-test",
    storeName: "VTEX Stock Test",
    baseUrl: "https://vtex-stock-test.com.ar",
  });

  // Seller 0 sin stock con precio histórico viejo ($1199) -> available: false
  const ghost = provider.normalizeProductData({
    productId: "127325",
    productName: "Heladera Whirlpool Con Freezer",
    brand: "Whirlpool",
    link: "https://vtex-stock-test.com.ar/heladera/p",
    items: [
      {
        itemId: "1",
        sellers: [{ commertialOffer: { Price: 1199, IsAvailable: false, AvailableQuantity: 0 } }],
      },
    ],
  });
  assert.equal(ghost.available, false);

  // Seller 0 sin stock, seller 1 disponible -> toma seller 1
  const multiSeller = provider.normalizeProductData({
    productId: "200",
    productName: "Heladera Whirlpool No Frost",
    brand: "Whirlpool",
    link: "https://vtex-stock-test.com.ar/heladera-2/p",
    items: [
      {
        itemId: "1",
        sellers: [
          { commertialOffer: { Price: 1000, IsAvailable: false, AvailableQuantity: 0 } },
          { commertialOffer: { Price: 1_500_000, IsAvailable: true, AvailableQuantity: 3 } },
        ],
      },
    ],
  });
  assert.equal(multiSeller.available, true);
  assert.equal(multiSeller.price, 1_500_000);

  assert.equal(inferProductCondition("REACONDICIONADO Freidora de aire"), "REFURBISHED");
  assert.equal(inferProductCondition("Celular Usado Samsung A55"), "USED");
  assert.equal(inferProductCondition("Aire Acondicionado Split Inverter"), "NEW");
});

test("filtra accesorios, repuestos, subcadena 'reacondicionado' y degrada precios anómalos", async () => {
  const make = (id: string, name: string, price: number, brand = "Whirlpool") => ({
    externalId: id,
    provider: "t1",
    storeSlug: "t1",
    storeName: "T1",
    title: name,
    name,
    normalizedName: name.toLowerCase(),
    brand,
    categorySlug: "electrodomesticos",
    price,
    currency: "ARS" as const,
    productUrl: `https://t1.com.ar/${id}`,
    available: true,
    condition: "NEW" as const,
    isDemo: false,
    lastCheckedAt: new Date(),
  });

  const provider: StoreProvider = {
    name: "t1",
    searchProducts: async () => [
      make("1", "REACONDICIONADO Segunda Selección Freidora de aire Cecotec", 25_000, "Cecotec"),
      make("2", "Kit de Instalación 14 Piezas para Aire Acondicionado", 29_600, "Gen"),
      make("3", "Cubre Aire Acondicionado Chapa Negro", 155_990, "Cintek"),
      make("4", "Mini Aire Acondicionado Portatil Recargable Humidificador", 24_990, "Gen"),
      make("5", "Aire Acondicionado Split Inverter BGH 3500W", 950_000, "BGH"),
      make("6", "Bosch Mecha para Taladro 8mm", 4_500, "Bosch"),
      make("7", "Taladro Percutor Bosch GSB 550 RE", 129_999, "Bosch"),
      make("8", "Disco Solido SSD Kingston NV3 1TB", 95_000, "Kingston"),
      make("9", "Heladera Whirlpool No Frost 380L", 1_400_000, "Whirlpool"),
      make("10", "Heladera Whirlpool Inverter 420L", 1_650_000, "Whirlpool"),
      make("11", "Heladera Whirlpool Side by Side", 2_100_000, "Whirlpool"),
      make("12", "Heladera Whirlpool Error Precio", 12_000, "Whirlpool"),
    ],
    getProductByUrl: async () => null,
    getCurrentPrice: async () => null,
    normalizeProductData: (raw) => raw as never,
  };
  const deps = {
    vtexProviders: [provider],
    discoverWeb: async () => ({ products: [], links: [] }),
    recentOffers: async () => [],
    persistGroups: async () => ({
      databaseStatus: "ok" as const,
      persistedCount: 0,
      failedCount: 0,
      persistedSlugs: new Map<string, string>(),
      failedSlugs: new Set<string>(),
    }),
  };

  const ac = await searchProducts("Aire acondicionado", deps);
  assert.deepEqual(
    ac.exactMatches.map((i) => i.product.name),
    ["Aire Acondicionado Split Inverter BGH 3500W"],
  );

  // Cuando el usuario sí pide kit de instalación, debe aparecer.
  const acKit = await searchProducts("Kit instalacion aire acondicionado", deps);
  assert.ok(acKit.exactMatches.length + acKit.similarMatches.length >= 1);

  // Accesorio con marca al principio excluido en "Taladro Bosch".
  const drill = await searchProducts("Taladro Bosch", deps);
  assert.deepEqual(drill.exactMatches.map((i) => i.product.name), ["Taladro Percutor Bosch GSB 550 RE"]);

  // "Disco Solido SSD" NO se excluye como accesorio de amoladora.
  const ssd = await searchProducts("Kingston SSD 1TB", deps);
  assert.equal(ssd.exactMatches.length, 1);

  // Precio anómalo ($12.000 vs mediana $1.650.000) se degrada fuera de exactMatches.
  const fridge = await searchProducts("Heladera Whirlpool", deps);
  assert.ok(fridge.exactMatches.every((i) => (i.bestOffer?.price ?? 0) >= 1_000_000));
});

test("DISCOVERY_DAILY_BUDGET usa default conservador de 20 tareas/día", () => {
  const prev = process.env.DISCOVERY_DAILY_BUDGET;
  delete process.env.DISCOVERY_DAILY_BUDGET;
  try {
    assert.equal(getDiscoveryDailyBudget(), 20);
  } finally {
    if (prev !== undefined) process.env.DISCOVERY_DAILY_BUDGET = prev;
  }
});

// ---------------------------------------------------------------------------
// 9. Cuotas anti-inanición y alertas de historial / crecimiento estancado
// ---------------------------------------------------------------------------

test("allocateTierQuotas reserva cupos mínimos para longtail y recovery y suma exacto", () => {
  const q120 = allocateTierQuotas(120);
  assert.equal(q120.hot + q120.comparable + q120.longtail + q120.recovery, 120);
  assert.equal(q120.hot, 54);
  assert.equal(q120.comparable, 36);
  assert.equal(q120.longtail, 24);
  assert.equal(q120.recovery, 6);

  const qSmall = allocateTierQuotas(3);
  assert.equal(qSmall.hot + qSmall.comparable + qSmall.longtail + qSmall.recovery, 3);
  assert.ok(qSmall.longtail >= 1);
});

test("runHealthWatch emite alertas cuando el historial o el crecimiento del catálogo se estancan", async () => {
  const prevDiscovery = process.env.DISCOVERY_QUEUE_ENABLED;
  process.env.DISCOVERY_QUEUE_ENABLED = "true";
  const sent: Array<{ subject: string; text: string }> = [];
  const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 3_600_000);
  const oneHourAgo = new Date(Date.now() - 3_600_000);

  const fakePrisma = {
    $queryRaw: async () => [{ "?column?": 1 }],
    providerLog: { findMany: async () => [] },
    scrapeJob: {
      findMany: async () => [{ status: "completed", startedAt: oneHourAgo }],
      findFirst: async (args: { where?: { status?: unknown } }) =>
        args?.where?.status === "completed" ? { finishedAt: oneHourAgo } : null,
    },
    productOffer: {
      count: async (args: { where?: { OR?: unknown } }) => (args?.where?.OR ? 120 : 500),
    },
    priceHistory: {
      findFirst: async () => ({ recordedAt: fiveDaysAgo }),
    },
    product: {
      count: async (args: { where?: { createdAt?: unknown } }) => (args?.where?.createdAt ? 0 : 1000),
    },
    discoveryJob: {
      count: async (args: { where?: { status?: unknown } }) => (args?.where?.status === "pending" ? 8 : 0),
    },
    systemHealthLog: {
      findFirst: async () => null,
      create: async () => ({ id: "log-1" }),
    },
  } as unknown as MonitoringDependencies["prisma"];

  try {
    const res = await runHealthWatch({
      prisma: fakePrisma,
      sendEmail: async (payload) => {
        sent.push({ subject: payload.subject, text: payload.text });
        return { status: "sent" as const, id: "id-1" };
      },
      checkWebFn: async () => ({ issue: null, snapshot: { ok: true, httpStatus: 200 } }),
      checkSitemapFn: async () => ({ issue: null, snapshot: { ok: true, httpStatus: 200, urlCount: 100 } }),
      skipFallbackDedupe: true,
    });

    assert.equal(res.status, "fail");
    assert.equal(res.emailStatus, "sent");
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /historial de precios dejó de actualizarse/i);
    assert.match(sent[0].text, /catálogo dejó de incorporar productos nuevos/i);
    assert.match(sent[0].text, /cola de descubrimiento no está procesando/i);
  } finally {
    if (prevDiscovery === undefined) delete process.env.DISCOVERY_QUEUE_ENABLED;
    else process.env.DISCOVERY_QUEUE_ENABLED = prevDiscovery;
  }
});

test("scheduled-automation.yml falla (exit 1) sin CRON_SECRET y abre alerta deduplicada en GitHub Issues", () => {
  const wf = readFileSync(".github/workflows/scheduled-automation.yml", "utf8");
  assert.match(wf, /issues:\s*write/);
  assert.match(wf, /vars\.AUTOMATION_PAUSED != 'true'/);

  const missingBlock = wf.match(/if \[ -z "\$\{CRON_SECRET\}" \]; then([\s\S]*?)\n\s*fi/);
  assert.ok(missingBlock, "Debe existir validación de CRON_SECRET vacío");
  assert.match(missingBlock[1], /CRON_SECRET_MISSING/);
  assert.match(missingBlock[1], /::error /);
  assert.match(missingBlock[1], /\bexit 1\b/);
  assert.doesNotMatch(missingBlock[1], /\bexit 0\b/, "No debe devolver exit 0 si falta CRON_SECRET");

  assert.match(wf, /Abrir o actualizar alerta visible en GitHub Issues/);
  assert.match(wf, /Cerrar alerta si la tarea se recuperó/);
  assert.match(wf, /LABEL="automation-alert"/);
  const alertSection = wf.slice(wf.indexOf("Abrir o actualizar alerta visible en GitHub Issues"));
  assert.doesNotMatch(alertSection, /BODY_FILE/, "El issue público nunca debe incluir el cuerpo de respuesta del servidor");
});
