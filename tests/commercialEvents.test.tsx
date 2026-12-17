import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CommercialEventBanner } from "../src/components/commercial/CommercialEventBanner";
import { RecentStorePrices } from "../src/components/commercial/PromoHighlights";
import {
  addDaysIso,
  daysUntilEvent,
  getCommercialEventsForYear,
  getEventPhase,
  getRelevantEvent,
  getRelevantEvents,
  gregorianEaster,
  isValidIsoDate,
  matchCommercialEvents,
  type CommercialEventOverridesMap,
} from "../src/data/commercialEvents";
import { buildBankPromoImportCandidate } from "../src/services/bankPromoBotService";
import {
  clearCommercialEventOverridesCache,
  parseOfficialEventDates,
  syncOfficialCommercialEvents,
} from "../src/services/commercialEventSyncService";
import type { PriceHistoryPoint } from "../src/services/priceHistoryService";
import {
  filterAndRankEventOffers,
  getModoHighlights,
  parseModoHighlights,
  rankBankPromosForEvent,
  type OfferCandidateInput,
} from "../src/services/promoHighlights";

const originalFetch = globalThis.fetch;
const originalRedisUrl = process.env.UPSTASH_REDIS_REST_URL;
const originalRedisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

function restoreEnv(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  restoreEnv("UPSTASH_REDIS_REST_URL", originalRedisUrl);
  restoreEnv("UPSTASH_REDIS_REST_TOKEN", originalRedisToken);
  clearCommercialEventOverridesCache();
});

function buildHistory(prices: number[], nowMs: number, stepDays = 2): PriceHistoryPoint[] {
  return prices.map((price, idx) => {
    const daysAgo = (prices.length - 1 - idx) * stepDays;
    const d = new Date(nowMs - daysAgo * 86_400_000);
    return {
      date: d.toISOString().slice(0, 10),
      recordedAt: d.toISOString(),
      price,
      currency: "ARS",
      source: "test-store",
      isDemo: false,
    };
  });
}

function makeCandidate(overrides: Partial<OfferCandidateInput> & { now: Date }): OfferCandidateInput {
  const { now, ...rest } = overrides;
  const recent = new Date(now.getTime() - 2 * 3_600_000);
  const price = rest.price ?? 100_000;
  return {
    slug: "producto-base",
    name: "Producto Base",
    normalizedName: "producto base",
    categorySlug: "herramientas",
    imageUrl: null,
    store: "Tienda A",
    storeCount: 1,
    searchHits: 10,
    isDemo: false,
    available: true,
    priceVerified: true,
    currency: "ARS",
    price,
    consecutiveFailures: 0,
    lastError: null,
    matchConfidence: 100,
    latestSnapshot: { price, recordedAt: recent },
    history: [],
    ...rest,
  };
}

test("genera los 14 eventos comerciales válidos y únicos para 2026, 2027, 2028 y 2029", () => {
  for (const year of [2026, 2027, 2028, 2029]) {
    const events = getCommercialEventsForYear(year);
    assert.equal(events.length, 14, `esperaba 14 eventos en ${year}`);
    assert.equal(new Set(events.map((e) => e.slug)).size, 14);
    assert.equal(new Set(events.map((e) => e.family)).size, 14);
    for (const ev of events) {
      assert.equal(isValidIsoDate(ev.start), true, `start inválido en ${ev.slug}`);
      assert.equal(isValidIsoDate(ev.end), true, `end inválido en ${ev.slug}`);
      assert.equal(isValidIsoDate(ev.peakDate), true, `peakDate inválido en ${ev.slug}`);
      assert.ok(ev.start <= ev.end, `start > end en ${ev.slug}`);
      assert.ok(ev.aliases.length > 0, `sin aliases en ${ev.slug}`);
      assert.ok(ev.discoveryQueries.length > 0, `sin discoveryQueries en ${ev.slug}`);
    }
  }
});

test("calcula correctamente fechas móviles y años bisiestos en 2026, 2027 y 2028", () => {
  assert.equal(gregorianEaster(2026), "2026-04-05");
  assert.equal(gregorianEaster(2027), "2027-03-28");
  assert.equal(gregorianEaster(2028), "2028-04-16");

  const expected: Record<number, Record<string, { peak?: string; end?: string }>> = {
    2026: {
      "vuelta-al-colegio": { end: "2026-02-28" },
      pascuas: { peak: "2026-04-05", end: "2026-04-05" },
      "dia-del-padre": { peak: "2026-06-21" },
      "dia-del-nino": { peak: "2026-08-16" },
      "dia-de-la-madre": { peak: "2026-10-18" },
      "black-friday": { peak: "2026-11-27" },
    },
    2027: {
      "vuelta-al-colegio": { end: "2027-02-28" },
      pascuas: { peak: "2027-03-28", end: "2027-03-28" },
      "dia-del-padre": { peak: "2027-06-20" },
      "dia-del-nino": { peak: "2027-08-15" },
      "dia-de-la-madre": { peak: "2027-10-17" },
      "black-friday": { peak: "2027-11-26" },
    },
    2028: {
      "vuelta-al-colegio": { end: "2028-02-29" },
      pascuas: { peak: "2028-04-16", end: "2028-04-16" },
      "dia-del-padre": { peak: "2028-06-18" },
      "dia-del-nino": { peak: "2028-08-20" },
      "dia-de-la-madre": { peak: "2028-10-15" },
      "black-friday": { peak: "2028-11-24" },
    },
  };

  for (const [yearStr, checks] of Object.entries(expected)) {
    const events = getCommercialEventsForYear(Number(yearStr));
    for (const [family, spec] of Object.entries(checks)) {
      const ev = events.find((e) => e.family === family);
      assert.ok(ev, `falta ${family} en ${yearStr}`);
      if (spec.peak) assert.equal(ev.peakDate, spec.peak, `${ev.slug} peakDate`);
      if (spec.end) assert.equal(ev.end, spec.end, `${ev.slug} end`);
    }
  }
});

test("respeta medianoche de Argentina (UTC-3) y cambios de año 2026→2027→2028", () => {
  // 2026-12-24 23:59:59 AR = Navidad activa
  const endNavidad = new Date("2026-12-25T02:59:59.999Z");
  const nav = getRelevantEvent(endNavidad);
  assert.equal(nav?.slug, "navidad-2026");
  assert.equal(getEventPhase(nav!, endNavidad), "active");

  // 2026-12-25 00:00:00 AR = Navidad finalizada, Año Nuevo 2027 empieza mañana, Reyes secundario
  const afterNavidad = new Date("2026-12-25T03:00:00.000Z");
  const listAfterNav = getRelevantEvents(afterNavidad, 21);
  assert.equal(listAfterNav[0]?.slug, "ano-nuevo-2027");
  assert.equal(getEventPhase(listAfterNav[0]!, afterNavidad), "upcoming");
  assert.equal(daysUntilEvent(listAfterNav[0]!, afterNavidad), 1);
  assert.equal(listAfterNav[1]?.slug, "reyes-magos-2027");

  // 2026-12-31 y 2027-01-01 = Año Nuevo 2027 activo; Reyes 2027 próximo
  assert.equal(getRelevantEvent(new Date("2026-12-31T15:00:00Z"))?.slug, "ano-nuevo-2027");
  const jan1 = new Date("2027-01-01T15:00:00Z");
  const jan1List = getRelevantEvents(jan1, 21);
  assert.equal(jan1List[0]?.slug, "ano-nuevo-2027");
  assert.equal(getEventPhase(jan1List[0]!, jan1), "active");
  assert.equal(jan1List[1]?.slug, "reyes-magos-2027");
  assert.equal(daysUntilEvent(jan1List[1]!, jan1), 1);

  // 2027-01-02 = Reyes 2027 activo; 2027-01-07 = ningún evento activo/próximo en 21 días
  assert.equal(getRelevantEvent(new Date("2027-01-02T15:00:00Z"))?.slug, "reyes-magos-2027");
  assert.equal(getRelevantEvent(new Date("2027-01-07T15:00:00Z")), null);

  // Cambio 2027→2028
  assert.equal(getRelevantEvent(new Date("2027-12-31T15:00:00Z"))?.slug, "ano-nuevo-2028");
  assert.equal(getRelevantEvent(new Date("2028-01-01T15:00:00Z"))?.slug, "ano-nuevo-2028");
});

test("aplica exactamente la ventana de 21 días previos y retira eventos finalizados", () => {
  // San Valentín 2027 inicia 2027-02-07 → 21 días antes es 2027-01-17
  assert.equal(getRelevantEvent(new Date("2027-01-16T15:00:00Z"), 21), null);
  const at21 = new Date("2027-01-17T15:00:00Z");
  const ev = getRelevantEvent(at21, 21);
  assert.equal(ev?.slug, "san-valentin-2027");
  assert.equal(daysUntilEvent(ev!, at21), 21);
  assert.equal(getEventPhase(ev!, at21), "upcoming");

  // 1 día después de terminar Reyes 2027 (2027-01-06) ya no se muestra
  const reyes2027 = getCommercialEventsForYear(2027).find((e) => e.family === "reyes-magos")!;
  assert.equal(getEventPhase(reyes2027, new Date(`${addDaysIso(reyes2027.end, 1)}T15:00:00Z`)), "ended");
});

test("resuelve superposición: activo vence a próximo y mayor prioridad vence entre activos", () => {
  // Dos activos simultáneos vía override (Hot Sale prio 100 vs Pascuas prio 68)
  const overrides: CommercialEventOverridesMap = {
    "hot-sale-2027": {
      family: "hot-sale",
      year: 2027,
      start: "2027-03-22",
      end: "2027-03-28",
      sourceUrl: "https://www.hotsale.com.ar/",
      confirmedAt: "2027-03-01T00:00:00.000Z",
    },
  };
  const bothActive = getRelevantEvents(new Date("2027-03-25T15:00:00Z"), 21, overrides);
  assert.equal(bothActive[0]?.slug, "hot-sale-2027");
  assert.equal(bothActive[1]?.slug, "pascuas-2027");

  // Dos próximos: CyberMonday (nov 1) antes que Black Friday (nov 26); el 2027-11-01 CyberMonday está activo
  const nov1 = new Date("2027-11-01T15:00:00Z");
  const novList = getRelevantEvents(nov1, 21);
  assert.equal(novList[0]?.slug, "cybermonday-2027");
  assert.equal(getEventPhase(novList[0]!, nov1), "active");

  // Entre dos próximos con ventana amplia, empieza antes primero
  const oct20 = new Date("2027-10-20T15:00:00Z");
  const upcomingOrder = getRelevantEvents(oct20, 40);
  assert.equal(upcomingOrder[0]?.slug, "cybermonday-2027");
  assert.equal(upcomingOrder[1]?.slug, "black-friday-2027");
});

test("marca Hot Sale y CyberMonday 2026 confirmados y 2027+ estimados hasta recibir override", () => {
  const hs2026 = getCommercialEventsForYear(2026).find((e) => e.family === "hot-sale")!;
  const cm2026 = getCommercialEventsForYear(2026).find((e) => e.family === "cybermonday")!;
  assert.equal(hs2026.dateStatus, "confirmed");
  assert.equal(cm2026.dateStatus, "confirmed");

  const hs2027Est = getCommercialEventsForYear(2027).find((e) => e.family === "hot-sale")!;
  assert.equal(hs2027Est.dateStatus, "estimated");
  assert.ok(hs2027Est.dateNote);

  const overrides: CommercialEventOverridesMap = {
    "hot-sale-2027": {
      family: "hot-sale",
      year: 2027,
      start: "2027-05-10",
      end: "2027-05-12",
      sourceUrl: "https://www.hotsale.com.ar/",
      confirmedAt: "2027-04-20T00:00:00.000Z",
    },
  };
  const hs2027Conf = getCommercialEventsForYear(2027, overrides).find((e) => e.family === "hot-sale")!;
  assert.equal(hs2027Conf.dateStatus, "confirmed");
  assert.equal(hs2027Conf.start, "2027-05-10");
  assert.equal(hs2027Conf.end, "2027-05-12");
  assert.equal(hs2027Conf.sourceUrl, "https://www.hotsale.com.ar/");
});

test("parseOfficialEventDates extrae JSON-LD, rangos en español/numéricos y rechaza inválidos", () => {
  const jsonLdHtml = `<html><head><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Event",
    name: "Hot Sale Argentina 2027",
    startDate: "2027-05-10T00:00:00-03:00",
    endDate: "2027-05-12T23:59:59-03:00",
  })}</script></head></html>`;
  const r1 = parseOfficialEventDates(jsonLdHtml, "hot-sale", [2027], "https://www.hotsale.com.ar/");
  assert.equal(r1?.start, "2027-05-10");
  assert.equal(r1?.end, "2027-05-12");

  const listHtml = "<h1>Hot Sale 2027: 10, 11 y 12 de mayo de 2027</h1>";
  const r2 = parseOfficialEventDates(listHtml, "hot-sale", [2027], "https://www.hotsale.com.ar/");
  assert.equal(r2?.start, "2027-05-10");
  assert.equal(r2?.end, "2027-05-12");

  const crossHtml = "<p>Hot Sale oficial del 29 de abril al 5 de mayo de 2027</p>";
  const r3 = parseOfficialEventDates(crossHtml, "hot-sale", [2027], "https://www.hotsale.com.ar/");
  assert.equal(r3?.start, "2027-04-29");
  assert.equal(r3?.end, "2027-05-05");

  const numHtml = "<p>CyberMonday del 01/11/2027 al 07/11/2027</p>";
  const r4 = parseOfficialEventDates(numHtml, "cybermonday", [2027], "https://www.cybermonday.com.ar/");
  assert.equal(r4?.start, "2027-11-01");
  assert.equal(r4?.end, "2027-11-07");

  // Rechazos: mes incorrecto, >14 días, fecha inexistente, sin nombre del evento, ambiguo
  assert.equal(
    parseOfficialEventDates("<p>Hot Sale del 10 al 12 de enero de 2027</p>", "hot-sale", [2027], "https://www.hotsale.com.ar/"),
    null,
  );
  assert.equal(
    parseOfficialEventDates("<p>Hot Sale del 1 al 25 de mayo de 2027</p>", "hot-sale", [2027], "https://www.hotsale.com.ar/"),
    null,
  );
  assert.equal(
    parseOfficialEventDates("<p>Hot Sale del 30 al 31 de abril de 2027</p>", "hot-sale", [2027], "https://www.hotsale.com.ar/"),
    null,
  );
  assert.equal(
    parseOfficialEventDates("<p>Feria comercial del 10 al 12 de mayo de 2027</p>", "hot-sale", [2027], "https://www.hotsale.com.ar/"),
    null,
  );
  assert.equal(
    parseOfficialEventDates("<p>Hot Sale próximamente</p>", "hot-sale", [2027], "https://www.hotsale.com.ar/"),
    null,
  );
});

test("syncOfficialCommercialEvents tolera fallos 503 y evita fetches cuando ya está actualizado", async () => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;

  // 1) Fallo de red / 503: no lanza ni confirma
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response("Service Unavailable", { status: 503 });
  }) as typeof fetch;

  const failRes = await syncOfficialCommercialEvents(new Date("2026-10-01T12:00:00Z"), {
    bypassGuard: true,
  });
  assert.equal(failRes.status, "ok");
  assert.equal(calls, 2);
  assert.equal(failRes.updated.length, 0);
  assert.deepEqual(failRes.failed.sort(), ["cybermonday:http_503", "hot-sale:http_503"]);

  // 2) Éxito para 2027 → actualiza caché en memoria; segunda llamada devuelve up_to_date con 0 fetches
  clearCommercialEventOverridesCache();
  calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls += 1;
    const url = String(input);
    if (url.includes("hotsale")) {
      return new Response("<p>Hot Sale del 10 al 16 de mayo de 2027</p>", { status: 200 });
    }
    return new Response("<p>CyberMonday del 1 al 7 de noviembre de 2027</p>", { status: 200 });
  }) as typeof fetch;

  const okRes = await syncOfficialCommercialEvents(new Date("2026-10-01T12:00:00Z"), {
    bypassGuard: true,
  });
  assert.equal(okRes.status, "ok");
  assert.deepEqual(okRes.updated.sort(), ["cybermonday-2027", "hot-sale-2027"]);

  calls = 0;
  const cachedRes = await syncOfficialCommercialEvents(new Date("2026-10-01T12:00:00Z"), {
    bypassGuard: true,
  });
  assert.equal(cachedRes.status, "up_to_date");
  assert.equal(calls, 0);
});

test("no autopublica una promo de Hot Sale 2027 sin fecha explícita mientras el evento sea estimado", () => {
  const candidate = buildBankPromoImportCandidate({
    now: new Date("2027-05-11T12:00:00Z"),
    sourceText: "BBVA Hot Sale 25% de descuento con tope de $10.000.",
    sourceUrl: "https://www.bbva.com.ar/promos/hot-sale-2027",
  });
  assert.equal(candidate.status, "ready");
  if (candidate.status !== "ready") return;
  assert.equal(candidate.verified, false);
  assert.equal(candidate.data.active, false);
  assert.equal(candidate.data.validUntil, null);
  assert.notEqual(candidate.data.validFrom.toISOString().slice(0, 10), "2027-05-10");
});

test("parseModoHighlights, matchCommercialEvents y rankBankPromosForEvent priorizan por alias y descartan vencidas", async () => {
  // Aliases en diciembre tardío mapean Reyes al año siguiente
  const decReyes = matchCommercialEvents("Especial Día de Reyes en jugueterías", new Date("2026-12-20T15:00:00Z"));
  assert.equal(decReyes[0]?.slug, "reyes-magos-2027");
  assert.equal(matchCommercialEvents("Vuelta a clases con bancos", new Date("2027-02-10T15:00:00Z"))[0]?.slug, "vuelta-al-colegio-2027");
  assert.equal(matchCommercialEvents("Mes de las Infancias", new Date("2027-08-05T15:00:00Z"))[0]?.slug, "dia-del-nino-2027");

  const now = new Date("2027-01-03T15:00:00Z"); // Reyes Magos 2027 activo
  const feed = [
    `Actualizado: ${now.toISOString()}`,
    "- [Supermercados](https://www.modo.com.ar/promos/super-gen): 15% OFF · Coto · vigente hasta 2027-01-10",
    "- [Vencida](https://www.modo.com.ar/promos/vencida): 50% OFF · Tienda X · vigente hasta 2027-01-01",
    "- [Especial Reyes](https://www.modo.com.ar/promos/reyes-juguetes): 25% OFF · Juguetería Sol · vigente hasta 2027-01-06",
  ].join("\n");

  const parsed = parseModoHighlights(feed, now);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].eventSlug, "reyes-magos-2027");
  assert.equal(parsed[0].seasonal, true);
  assert.equal(parsed[1].seasonal, false);

  // Feed vencido (>24 h) o fallo HTTP devuelve []
  const staleFeed = `Actualizado: 2027-01-01T00:00:00Z\n- [A](https://www.modo.com.ar/promos/a): 10% · B · vigente hasta 2027-01-10`;
  assert.deepEqual(parseModoHighlights(staleFeed, now), []);

  globalThis.fetch = (async () => new Response("error", { status: 500 })) as typeof fetch;
  assert.deepEqual(await getModoHighlights(now), []);

  // Ranking de BankPromo: alias primario (3) > alias secundario (2) > categoría (1) > general (0)
  const padre = getCommercialEventsForYear(2027).find((e) => e.family === "dia-del-padre")!;
  const amigo = getCommercialEventsForYear(2027).find((e) => e.family === "dia-del-amigo")!;
  const ranked = rankBankPromosForEvent(
    [
      { entity: "Banco Gen", notes: "Todos los martes", categorySlug: "hogar" },
      { entity: "Banco Cat", notes: "Ferreterías", categorySlug: "herramientas" },
      { entity: "Banco Amigo", notes: "Promo Día del Amigo", categorySlug: null },
      { entity: "Banco Papá", notes: "Especial regalo papá", categorySlug: null },
    ],
    [padre, amigo],
  );
  assert.deepEqual(
    ranked.map((r) => [r.promo.entity, r.matchStrength]),
    [
      ["Banco Papá", 3],
      ["Banco Amigo", 2],
      ["Banco Cat", 1],
      ["Banco Gen", 0],
    ],
  );
});

test("filterAndRankEventOffers excluye demo/agotados/vencidos/inflados y prioriza bajas reales", () => {
  const now = new Date();
  const nowMs = now.getTime();
  const padre = getCommercialEventsForYear(2027).find((e) => e.family === "dia-del-padre")!;

  // 15 capturas en 30 días (promedio 100.000)
  const baseHist = buildHistory(Array(15).fill(100_000), nowMs, 2);

  const candidates: OfferCandidateInput[] = [
    // 1) Demo → excluido
    makeCandidate({ now, slug: "demo", name: "Taladro Demo", normalizedName: "taladro demo", isDemo: true, price: 80_000 }),
    // 2) Agotado → excluido
    makeCandidate({ now, slug: "no-stock", name: "Taladro Sin Stock", normalizedName: "taladro sin stock", available: false, price: 80_000 }),
    // 3) No verificado → excluido
    makeCandidate({ now, slug: "unver", name: "Taladro Sin Verif", normalizedName: "taladro sin verif", priceVerified: false, price: 80_000 }),
    // 4) No ARS → excluido
    makeCandidate({ now, slug: "usd", name: "Taladro USD", normalizedName: "taladro usd", currency: "USD", price: 100 }),
    // 5) Captura vieja (>24 h) → excluido
    makeCandidate({
      now,
      slug: "stale",
      name: "Taladro Viejo",
      normalizedName: "taladro viejo",
      price: 80_000,
      latestSnapshot: { price: 80_000, recordedAt: new Date(nowMs - 30 * 3_600_000) },
    }),
    // 6) Precio distinto al de la captura → excluido
    makeCandidate({
      now,
      slug: "mismatch",
      name: "Taladro Distinto",
      normalizedName: "taladro distinto",
      price: 80_000,
      latestSnapshot: { price: 95_000, recordedAt: new Date(nowMs - 3_600_000) },
    }),
    // 7) Inflado (por encima del promedio 60d) → excluido
    makeCandidate({
      now,
      slug: "inflated",
      name: "Taladro Inflado",
      normalizedName: "taladro inflado",
      price: 115_000,
      history: baseHist,
    }),
    // 8) Válido NO_DATA (categoría herramientas, sin keyword)
    makeCandidate({
      now,
      slug: "cat-only",
      name: "Llave Combinada",
      normalizedName: "llave combinada",
      price: 50_000,
      history: [],
    }),
    // 9) Válido NO_DATA con keyword + 2 tiendas (debe ganar a cat-only)
    makeCandidate({
      now,
      slug: "kw-multi",
      name: "Taladro Percutor",
      normalizedName: "taladro percutor",
      price: 90_000,
      storeCount: 2,
      history: [],
    }),
    // 10) Válido MINOR (-5% vs 100k, umbral herramientas 8%)
    makeCandidate({
      now,
      slug: "minor-drop",
      name: "Amoladora Angular",
      normalizedName: "amoladora angular",
      price: 95_000,
      history: baseHist,
    }),
    // 11) Válido REAL (-20% vs 100k)
    makeCandidate({
      now,
      slug: "real-drop",
      name: "Taladro Bosch 650W",
      normalizedName: "taladro bosch 650w",
      price: 80_000,
      storeCount: 3,
      history: baseHist,
    }),
    // 12) Otra categoría (excluido cuando hay coincidencias del evento)
    makeCandidate({
      now,
      slug: "other-cat",
      name: "Almohada Visco",
      normalizedName: "almohada visco",
      categorySlug: "hogar",
      price: 30_000,
      history: [],
    }),
  ];

  const res = filterAndRankEventOffers(candidates, padre, now, 6);
  assert.equal(res.matchedToEvent, true);
  assert.deepEqual(
    res.items.map((i) => i.slug),
    ["real-drop", "minor-drop", "kw-multi", "cat-only"],
  );
  assert.equal(res.items[0].dealVerdict, "REAL");
  assert.equal(res.items[0].discountPct, 20);
  assert.equal(res.items[0].storeCount, 3);

  // Sin coincidencias del evento → fallback general con matchedToEvent: false
  const fallback = filterAndRankEventOffers([candidates[11]], padre, now, 6);
  assert.equal(fallback.matchedToEvent, false);
  assert.deepEqual(fallback.items.map((i) => i.slug), ["other-cat"]);
});

test("CommercialEventBanner evita auto-enlaces, muestra estimaciones y renderiza los 14 eventos", () => {
  // Fecha tranquila → vacío
  assert.equal(
    renderToStaticMarkup(React.createElement(CommercialEventBanner, { now: new Date("2027-01-07T15:00:00Z") })),
    "",
  );

  // Hot Sale 2027 estimado + próximo + sin auto-enlace en /promos-hoy
  const hsNow = new Date("2027-05-05T15:00:00Z");
  const htmlNoSelf = renderToStaticMarkup(
    React.createElement(CommercialEventBanner, {
      now: hsNow,
      currentPath: "/promos-hoy",
      action: { href: "/promos-hoy", label: "Ir a promos" },
    }),
  );
  assert.match(htmlNoSelf, /data-event-slug="hot-sale-2027"/);
  assert.match(htmlNoSelf, /data-event-phase="upcoming"/);
  assert.match(htmlNoSelf, /data-event-date-status="estimated"/);
  assert.match(htmlNoSelf, /Fecha estimada · a confirmar/);
  assert.doesNotMatch(htmlNoSelf, /href="\/promos-hoy"/);

  // Conserva ancla interna #destacadas y muestra evento secundario superpuesto
  const htmlAnchor = renderToStaticMarkup(
    React.createElement(CommercialEventBanner, {
      now: new Date("2026-12-31T15:00:00Z"),
      currentPath: "/promos-hoy",
      action: { href: "#destacadas", label: "Ver promos" },
    }),
  );
  assert.match(htmlAnchor, /href="#destacadas"/);
  assert.match(htmlAnchor, /Evento activo/);
  assert.match(htmlAnchor, /Reyes Magos/);

  // Todos los 14 eventos renderizan sin error con su data-event-slug y un SVG distinto
  const events2027 = getCommercialEventsForYear(2027);
  const slugs = new Set<string>();
  for (const ev of events2027) {
    const markup = renderToStaticMarkup(
      React.createElement(CommercialEventBanner, {
        now: new Date(`${ev.start}T15:00:00Z`),
        events: [ev],
      }),
    );
    assert.ok(markup.includes(`data-event-slug="${ev.slug}"`), `falló render de ${ev.slug}`);
    assert.ok(markup.includes("<svg"), `falta ícono en ${ev.slug}`);
    slugs.add(ev.slug);
  }
  assert.equal(slugs.size, 14);
});

test("RecentStorePrices renderiza estado vacío, coincidencia con baja real y fallback honesto", () => {
  const padre = getCommercialEventsForYear(2027).find((e) => e.family === "dia-del-padre")!;
  const emptyHtml = renderToStaticMarkup(
    React.createElement(RecentStorePrices, { prices: [], event: padre, matchedToEvent: false }),
  );
  assert.match(emptyHtml, /href="\/#buscar"/);
  assert.match(emptyHtml, /taladro bosch/i);

  const sample = {
    name: "Taladro Bosch 650W",
    slug: "taladro-bosch-650w",
    imageUrl: null,
    store: "Frávega",
    storeCount: 2,
    price: 80_000,
    captured: new Date("2027-06-15T15:00:00Z"),
    dealVerdict: "REAL" as const,
    discountPct: 20,
  };
  const matchedHtml = renderToStaticMarkup(
    React.createElement(RecentStorePrices, { prices: [sample], event: padre, matchedToEvent: true }),
  );
  assert.match(matchedHtml, /Precios verificados para Día del Padre/);
  assert.match(matchedHtml, /-20% real vs\. 60d/);
  assert.match(matchedHtml, /2 tiendas/);

  const fallbackHtml = renderToStaticMarkup(
    React.createElement(RecentStorePrices, { prices: [sample], event: padre, matchedToEvent: false }),
  );
  assert.match(fallbackHtml, /Todavía no hay precios recientes específicos de Día del Padre/);
});
