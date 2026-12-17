import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { afterEach } from "node:test";
import {
  computeSanitizedRecentMaxPrice,
  evaluateAllUserAlerts,
  getActiveAlertLimit,
  getPercentageDropFromMaxPrice,
} from "../src/services/alertService";
import { fetchBankPromoText } from "../src/services/bankPromoFetcher";
import { POST as postAdminTestNotification } from "../src/app/api/admin/test-notification/route";
import {
  fetchBnaDollarSeries,
  formatDollarSourceLabel,
} from "../src/services/bnaDollarService";
import { sendAlertFulfilledEmail } from "../src/services/emailService";
import {
  evaluateAutomationHealth,
  getNextAutomationRuns,
} from "../src/services/monitorService";
import { runHealthWatch, type MonitoringDependencies } from "../src/services/monitoringService";
import { applyPerStoreCap } from "../src/services/priceSnapshotService";
import { sendPushToUser } from "../src/services/pushService";
import { getTrackedProductLimit } from "../src/services/trackedProductService";
import { getSiteUrl } from "../src/lib/seo/site";

const originalFetch = globalThis.fetch;
const savedEnv = {
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL,
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
  DATABASE_URL: process.env.DATABASE_URL,
  DIRECT_URL: process.env.DIRECT_URL,
};

function restoreEnv(key: keyof typeof savedEnv) {
  const val = savedEnv[key];
  if (val === undefined) delete process.env[key];
  else process.env[key] = val;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  (Object.keys(savedEnv) as Array<keyof typeof savedEnv>).forEach(restoreEnv);
});

test("getPercentageDropFromMaxPrice calcula bajas exactas e ignora valores inválidos", () => {
  assert.equal(getPercentageDropFromMaxPrice(150_000, 0), 0);
  assert.equal(getPercentageDropFromMaxPrice(0, 150_000), 0);
  assert.equal(getPercentageDropFromMaxPrice(150_000, 150_000), 0);
  assert.equal(getPercentageDropFromMaxPrice(160_000, 150_000), 0);
  assert.equal(Number(getPercentageDropFromMaxPrice(135_000, 150_000).toFixed(2)), 10);
  assert.equal(Number(getPercentageDropFromMaxPrice(125_000, 150_000).toFixed(2)), 16.67);
});

test("getSiteUrl nunca cae a localhost cuando falta NEXT_PUBLIC_APP_URL", () => {
  delete process.env.NEXT_PUBLIC_APP_URL;
  assert.equal(getSiteUrl(), "https://www.precio-radar.com");
});

test("sendAlertFulfilledEmail usa Idempotency-Key con bucket diario y maneja errores sin lanzar", async () => {
  const sample = {
    name: "Producto Test",
    bestOffer: { storeName: "Tienda A", price: 125_000, productUrl: "https://tienda.example/p" },
  };

  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM_EMAIL;
  const skipped = await sendAlertFulfilledEmail({
    alertId: "a1",
    comparisonUrl: "https://www.precio-radar.com/producto/p",
    conditionLabel: "Objetivo $130.000",
    product: sample,
    recipientEmail: "user@example.com",
  });
  assert.deepEqual(skipped, { status: "skipped", reason: "missing_api_key" });

  process.env.RESEND_API_KEY = "re_test_dummy";
  process.env.RESEND_FROM_EMAIL = "alertas@precio-radar.com";

  let seenKey: string | null = null;
  let seenBody = "";
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seenKey = headers.get("Idempotency-Key");
    seenBody = String(init?.body ?? "");
    return new Response(JSON.stringify({ id: "em_123" }), { status: 200 });
  }) as typeof fetch;

  const sent = await sendAlertFulfilledEmail({
    alertId: "alert-42",
    comparisonUrl: "https://www.precio-radar.com/producto/p",
    conditionLabel: "Objetivo $130.000",
    idempotencyBucket: "2027-01-15",
    product: sample,
    recipientEmail: "user@example.com",
  });
  assert.deepEqual(sent, { status: "sent", emailId: "em_123" });
  assert.equal(seenKey, "precioradar-alert-alert-42-2027-01-15");
  assert.match(seenBody, /https:\/\/www\.precio-radar\.com\/producto\/p/);
  assert.doesNotMatch(seenBody, /localhost:3000/);

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ message: "rate limited" }), { status: 429 })) as typeof fetch;
  const failed = await sendAlertFulfilledEmail({
    alertId: "alert-42",
    comparisonUrl: "https://www.precio-radar.com/producto/p",
    conditionLabel: "Objetivo $130.000",
    product: sample,
    recipientEmail: "user@example.com",
  });
  assert.equal(failed.status, "failed");
});

test("sendPushToUser devuelve skipped con motivo missing_vapid cuando faltan claves", async () => {
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  const res = await sendPushToUser("00000000-0000-0000-0000-000000000000", { title: "Hola" });
  assert.deepEqual(res, { sent: 0, failed: 0, removed: 0, skipped: true, reason: "missing_vapid" });
});

test("evaluateAllUserAlerts informa database_unavailable si falta configuración de DB", async () => {
  delete process.env.DATABASE_URL;
  delete process.env.DIRECT_URL;
  const res = await evaluateAllUserAlerts();
  assert.equal(res.status, "database_unavailable");
});

test("getNextAutomationRuns calcula las próximas corridas UTC según los horarios activos", () => {
  const now = new Date("2026-12-17T10:15:00.000Z");
  const next = getNextAutomationRuns(now);
  assert.equal(next["refresh-prices"].toISOString(), "2026-12-17T10:23:00.000Z");
  assert.equal(next.discovery.toISOString(), "2026-12-17T12:47:00.000Z");
  assert.equal(next["evaluate-bank-promos"].toISOString(), "2026-12-18T10:00:00.000Z");
  assert.equal(next["data-radar"].toISOString(), "2026-12-17T11:00:00.000Z");
  assert.equal(next["evaluate-alerts"].toISOString(), "2026-12-17T13:00:00.000Z");
  assert.equal(next["daily-report"].toISOString(), "2026-12-18T06:11:00.000Z");
  assert.equal(next["health-watch"].toISOString(), "2026-12-17T10:31:00.000Z");
});

test("evaluateAutomationHealth detecta estado ok, degradado y detenido", () => {
  const now = new Date("2026-12-17T18:00:00.000Z");
  const minAgo = (m: number) => new Date(now.getTime() - m * 60_000);
  const base = {
    now,
    activeOffers: 1000,
    refreshRuns24h: 24,
    refreshLastSuccessAt: minAgo(30),
    refreshZeroUpdateStreak: 0,
    totalDue: 10,
    watchedDue: 0,
    starved7d: 5,
    discoveryEnabled: true,
    discoveryFailedToday: 0,
    discoveryCompletedToday: 10,
    discoveryLastRunAt: minAgo(120),
    discoveryPending: 5,
    activeAlerts: 1,
    alertsLastRunAt: minAgo(60),
    emailFailed24h: 0,
    pushFailed24h: 0,
    healthWatchLastRunAt: minAgo(20),
    dataRadarLastRunAt: minAgo(300),
    dataRadarFxRates: 30,
    bankPromosLastRunAt: minAgo(300),
  };

  assert.equal(evaluateAutomationHealth(base).overallStatus, "ok");

  const zeroProgress = evaluateAutomationHealth({ ...base, refreshZeroUpdateStreak: 2 });
  assert.equal(zeroProgress.overallStatus, "stopped");
  assert.ok(zeroProgress.automationAlerts.some((a) => /actualizaron 0 ofertas/i.test(a)));

  const delayed = evaluateAutomationHealth({ ...base, refreshLastSuccessAt: minAgo(5 * 60), totalDue: 200, watchedDue: 2 });
  assert.equal(delayed.overallStatus, "degraded");
  assert.ok(delayed.automationAlerts.some((a) => /5 h sin correr/i.test(a)));

  const noHealth = evaluateAutomationHealth({ ...base, healthWatchLastRunAt: minAgo(180) });
  assert.equal(noHealth.overallStatus, "stopped");

  const channelFail = evaluateAutomationHealth({ ...base, emailFailed24h: 2, pushFailed24h: 1, dataRadarFxRates: 0 });
  assert.equal(channelFail.overallStatus, "degraded");
  assert.equal(channelFail.automationAlerts.length, 3);
});

test("runHealthWatch emite alerta fail si las últimas 2 corridas de refreshPrices actualizaron 0 ofertas", async () => {
  const recent = new Date(Date.now() - 20 * 60_000);
  const sent: string[] = [];
  const fakePrisma = {
    $queryRaw: async () => [{ "?column?": 1 }],
    providerLog: { findMany: async () => [] },
    scrapeJob: {
      findMany: async () => [
        { status: "completed", startedAt: recent, processed: 50, updated: 0 },
        { status: "completed", startedAt: recent, processed: 50, updated: 0 },
      ],
      findFirst: async (args: { where?: { status?: unknown } }) =>
        args?.where?.status === "completed" ? { finishedAt: recent } : null,
    },
    productOffer: { count: async () => 10 },
    priceHistory: { findFirst: async () => ({ recordedAt: recent }) },
    product: { count: async () => 10 },
    discoveryJob: { count: async () => 0 },
    systemHealthLog: {
      findFirst: async () => null,
      create: async () => ({ id: "1" }),
    },
  } as unknown as MonitoringDependencies["prisma"];

  const res = await runHealthWatch({
    prisma: fakePrisma,
    sendEmail: async (payload) => {
      sent.push(payload.text);
      return { status: "sent" as const };
    },
    checkWebFn: async () => ({ issue: null, snapshot: { ok: true, httpStatus: 200 } }),
    checkSitemapFn: async () => ({ issue: null, snapshot: { ok: true, httpStatus: 200, urlCount: 10 } }),
    skipFallbackDedupe: true,
  });

  assert.equal(res.status, "fail");
  assert.equal(sent.length, 1);
  assert.match(sent[0], /no está actualizando ofertas/i);
});

test("scheduled-automation.yml usa minutos impares fuera de pico y falla si 100% de ofertas dan error", () => {
  const wf = readFileSync(".github/workflows/scheduled-automation.yml", "utf8");
  assert.match(wf, /cron:\s*"23 \* \* \* \*"/);
  assert.match(wf, /cron:\s*"47 \*\/6 \* \* \*"/);
  assert.match(wf, /cron:\s*"11 6 \* \* \*"/);
  assert.doesNotMatch(wf, /group:\s*precioradar-auto-\$\{\{\s*github\.event\.schedule\s*\|\|/);
  assert.match(wf, /ZERO_UPDATES_ALL_ERRORS/);
});

test("applyPerStoreCap limita ofertas por tienda preservando orden y omite topes <= 0", () => {
  const items = [
    { id: 1, storeId: "s1" },
    { id: 2, storeId: "s1" },
    { id: 3, storeId: "s2" },
    { id: 4, storeId: "s1" },
    { id: 5, storeId: "s2" },
    { id: 6, storeId: "s2" },
    { id: 7, storeId: "s3" },
  ];
  assert.deepEqual(
    applyPerStoreCap(items, 2).map((i) => i.id),
    [1, 2, 3, 5, 7],
  );
  assert.deepEqual(applyPerStoreCap(items, 0), items);
  assert.deepEqual(applyPerStoreCap(items, -5), items);
});

test("computeSanitizedRecentMaxPrice descarta picos y caídas anómalas", () => {
  assert.equal(computeSanitizedRecentMaxPrice([150_000, 145_000, 155_000, 2_000_000]), 155_000);
  assert.equal(computeSanitizedRecentMaxPrice([150_000, 1_500_000]), 150_000);
  assert.equal(computeSanitizedRecentMaxPrice([150_000, 120_000]), 150_000);
  assert.equal(computeSanitizedRecentMaxPrice([150_000, 140_000, 10_000]), 150_000);
  assert.equal(computeSanitizedRecentMaxPrice([]), 0);
});

test("getTrackedProductLimit y getActiveAlertLimit elevan el tope solo a admin verificado", () => {
  assert.equal(getTrackedProductLimit(false), 2);
  assert.equal(getTrackedProductLimit(true), 100);
  assert.equal(getActiveAlertLimit(false), 3);
  assert.equal(getActiveAlertLimit(true), 100);
});

test("fetchBnaDollarSeries corta tras <= 3 sondeos vacíos y usa argentinadatos con carryForward", async () => {
  let bnaCalls = 0;
  let argCalls = 0;
  let dolarApiCalls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("bna.com.ar")) {
      bnaCalls += 1;
      return new Response("<html><body>Buscador de cotización Dolar U.S.A sin tabla</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    if (url.includes("api.argentinadatos.com")) {
      argCalls += 1;
      return new Response(
        JSON.stringify([
          { fecha: "2026-12-04", compra: 1500, venta: 1550 }, // viernes previo (semilla)
          { fecha: "2026-12-07", compra: 1510, venta: 1560 }, // lunes
          { fecha: "2026-12-30", compra: 1595, venta: 1645 }, // miércoles
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("dolarapi.com")) {
      dolarApiCalls += 1;
      return new Response(
        JSON.stringify({ compra: 1600, venta: 1650, fechaActualizacion: "2027-01-03T15:00:00.000Z" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  // Rango de 29 días arrancando sábado 2026-12-05 (debe heredar semilla del viernes 04)
  const series = await fetchBnaDollarSeries("2026-12-05", "2027-01-03");
  assert.ok(bnaCalls <= 3, `expected <= 3 BNA probes, got ${bnaCalls}`);
  assert.equal(argCalls, 1);
  assert.equal(dolarApiCalls, 1);
  assert.equal(series.actualSource, "argentinadatos+dolarapi-oficial");
  assert.equal(series.missing.length, 0);
  assert.equal(series.rates.length, 30);
  assert.equal(series.rates[0].date, "2026-12-05");
  assert.equal(series.rates[0].sell, 1550);
  assert.equal(series.rates[0].source, "argentinadatos-oficial");
  assert.equal(series.rates[series.rates.length - 1].sell, 1650);
  assert.equal(series.rates[series.rates.length - 1].source, "dolarapi-oficial");
  assert.match(formatDollarSourceLabel(series.actualSource), /ArgentinaDatos \+ DolarApi/i);
  assert.match(formatDollarSourceLabel("bna"), /Banco Nación/i);
  assert.ok(series.carried > 0);
});

test("fetchBnaDollarSeries identifica fuente individual cuando solo responde ArgentinaDatos o DolarApi", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("bna.com.ar")) return new Response("<html>sin tabla</html>", { status: 200 });
    if (url.includes("api.argentinadatos.com")) {
      return new Response(JSON.stringify([{ fecha: "2026-12-16", compra: 1595, venta: 1645 }]), { status: 200 });
    }
    return new Response("down", { status: 503 });
  }) as typeof fetch;

  const onlyArg = await fetchBnaDollarSeries("2026-12-16", "2026-12-16");
  assert.equal(onlyArg.actualSource, "argentinadatos-oficial");
  assert.equal(onlyArg.rates[0].source, "argentinadatos-oficial");

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("dolarapi.com")) {
      return new Response(JSON.stringify({ compra: 1600, venta: 1650, fechaActualizacion: "2026-12-17T14:00:00Z" }), { status: 200 });
    }
    return new Response("down", { status: 503 });
  }) as typeof fetch;

  const onlyDolarApi = await fetchBnaDollarSeries("2026-12-17", "2026-12-17");
  assert.equal(onlyDolarApi.actualSource, "dolarapi-oficial");
  assert.equal(onlyDolarApi.rates[0].source, "dolarapi-oficial");
});

test("POST /api/admin/test-notification rechaza sin auth, secreto inválido, userId inválido o sin DB", async () => {
  const prevCron = process.env.CRON_SECRET;
  const prevSupaUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevSupaKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  try {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    delete process.env.DATABASE_URL;
    delete process.env.DIRECT_URL;
    process.env.CRON_SECRET = "test-secret-xyz";

    const noAuth = await postAdminTestNotification(
      new Request("https://www.precio-radar.com/api/admin/test-notification", { method: "POST" }),
    );
    assert.equal(noAuth.status, 401);

    const badSecret = await postAdminTestNotification(
      new Request("https://www.precio-radar.com/api/admin/test-notification", {
        method: "POST",
        headers: { "x-cron-secret": "wrong" },
      }),
    );
    assert.equal(badSecret.status, 401);

    const badUuid = await postAdminTestNotification(
      new Request("https://www.precio-radar.com/api/admin/test-notification", {
        method: "POST",
        headers: { "x-cron-secret": "test-secret-xyz", "content-type": "application/json" },
        body: JSON.stringify({ userId: "not-a-uuid" }),
      }),
    );
    assert.equal(badUuid.status, 400);

    const noDb = await postAdminTestNotification(
      new Request("https://www.precio-radar.com/api/admin/test-notification", {
        method: "POST",
        headers: { "x-cron-secret": "test-secret-xyz", "content-type": "application/json" },
        body: JSON.stringify({ userId: "00000000-0000-0000-0000-000000000001" }),
      }),
    );
    assert.equal(noDb.status, 503);
  } finally {
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
    if (prevSupaUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevSupaUrl;
    if (prevSupaKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = prevSupaKey;
  }
});

test("fetchBankPromoText acepta text/markdown en hosts permitidos", async () => {
  globalThis.fetch = (async () =>
    new Response(
      "# Promociones MODO vigentes\n\n- 30% de descuento en comercios adheridos todos los viernes con tope $15.000.\n",
      { status: 200, headers: { "content-type": "text/markdown; charset=utf-8" } },
    )) as typeof fetch;

  const res = await fetchBankPromoText("https://www.modo.com.ar/promos/llms.txt");
  assert.equal(res.status, "ok");
  if (res.status === "ok") {
    assert.match(res.text, /30% de descuento/);
  }
});
