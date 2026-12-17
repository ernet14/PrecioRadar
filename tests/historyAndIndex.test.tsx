import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PriceIndexView } from "../src/components/indice/PriceIndexView";
import { PriceHistoryChart } from "../src/components/product/PriceHistoryChart";
import {
  getPublicPriceIndexState,
  persistBnaDataRadarSnapshots,
  type PersistedIndexSnapshotRow,
  type PublicPriceIndexState,
} from "../src/services/dataRadarService";
import {
  aggregateDailyMinPriceHistory,
  calculatePriceHistoryStats,
  type PriceHistoryPoint,
} from "../src/services/priceHistoryService";
import { EMPTY_PRICE_INDEX, type PriceIndexResult } from "../src/services/priceIndexService";

function createSampleIndex(overrides: Partial<PriceIndexResult> = {}): PriceIndexResult {
  return {
    points: [
      { date: "2026-08-20", index: 100, sampleSize: 42 },
      { date: "2026-08-25", index: 101.4, sampleSize: 44 },
      { date: "2026-08-31", index: 102.5, sampleSize: 45 },
    ],
    baseDate: "2026-08-20",
    latestDate: "2026-08-31",
    latestIndex: 102.5,
    totalChangePct: 2.5,
    productsTracked: 45,
    days: 3,
    ...overrides,
  };
}

test("historial sin datos no inventa fecha ni mínimo/máximo/promedio", () => {
  const stats = calculatePriceHistoryStats([], 2_403_799);
  assert.equal(stats.pointsCount, 0);
  assert.equal(stats.lastUpdatedAt, null);
  assert.equal(stats.firstRecordedAt, null);
  assert.equal(stats.isSufficient, false);

  const html = renderToStaticMarkup(
    React.createElement(PriceHistoryChart, {
      currentPrice: 2_403_799,
      history: [],
      historyStatus: "empty",
      initialStats: stats,
    }),
  );

  assert.match(html, /Todavía no hay datos históricos registrados/i);
  assert.match(html, /Sin capturas históricas registradas todavía/i);
  assert.doesNotMatch(html, /2\.403\.799/);
});

test("historial con fechas reales muestra fechas reales y precio mínimo diario sin inventar datos", () => {
  const rawPoints: PriceHistoryPoint[] = [
    {
      date: "2026-08-10",
      recordedAt: "2026-08-10T09:00:00.000Z",
      price: 120_000,
      currency: "ARS",
      source: "cetrogar-cron",
      isDemo: false,
    },
    {
      date: "2026-08-10",
      recordedAt: "2026-08-10T10:00:00.000Z",
      price: 115_000,
      currency: "ARS",
      source: "naldo-cron",
      isDemo: false,
    },
    {
      date: "2026-08-15",
      recordedAt: "2026-08-15T09:00:00.000Z",
      price: 118_000,
      currency: "ARS",
      source: "cetrogar-cron",
      isDemo: false,
    },
  ];

  const daily = aggregateDailyMinPriceHistory(rawPoints);
  assert.equal(daily.length, 2);
  assert.equal(daily[0].price, 115_000);
  assert.equal(daily[1].price, 118_000);

  const stats = calculatePriceHistoryStats(daily, 118_000);
  assert.equal(stats.firstRecordedAt, "2026-08-10T10:00:00.000Z");
  assert.equal(stats.lastUpdatedAt, "2026-08-15T09:00:00.000Z");

  const html = renderToStaticMarkup(
    React.createElement(PriceHistoryChart, {
      currentPrice: 118_000,
      history: daily,
      historyStatus: "ready",
      initialStats: stats,
    }),
  );

  assert.match(html, /Último dato disponible: 15\/08\/2026/);
  assert.match(html, /10\/08\/2026/);
  assert.match(html, /115\.000/);
});

test("historial con error de lectura no se disfraza de estado sin datos", () => {
  const stats = calculatePriceHistoryStats([], 500_000);
  const html = renderToStaticMarkup(
    React.createElement(PriceHistoryChart, {
      currentPrice: 500_000,
      history: [],
      historyStatus: "error",
      initialStats: stats,
    }),
  );

  assert.match(html, /fallo temporal de lectura/i);
  assert.doesNotMatch(html, /Todavía no hay datos históricos/i);
});

test("índice público con resumen vigente muestra cifras reales y fecha del resumen", async () => {
  const sample = createSampleIndex();
  const row: PersistedIndexSnapshotRow = {
    snapshot_date: "2026-08-31",
    generated_at: "2026-08-31T11:00:00.000Z",
    status: "ready",
    price_days: 3,
    price_index: sample,
  };

  const state = await getPublicPriceIndexState("total", {
    now: new Date("2026-09-01T12:00:00.000Z"),
    querySnapshots: async () => ({ latestAny: row, latestWithData: row }),
  });

  assert.equal(state.status, "ready");
  assert.equal(state.updateStatus, "current");
  assert.equal(state.snapshotDate, "2026-08-31");

  const html = renderToStaticMarkup(React.createElement(PriceIndexView, { state }));
  assert.match(html, /102\.5/);
  assert.match(html, /Último resumen guardado: 31\/08\/2026/);
  assert.match(html, /hasta 31\/08\/2026/);
});

test("índice público diferencia «último dato disponible» cuando falló la actualización más reciente", async () => {
  const sample = createSampleIndex();
  const validRow: PersistedIndexSnapshotRow = {
    snapshot_date: "2026-08-31",
    generated_at: "2026-08-31T11:00:00.000Z",
    status: "ready",
    price_days: 3,
    price_index: sample,
  };
  const failedNewerRow: PersistedIndexSnapshotRow = {
    snapshot_date: "2026-09-02",
    generated_at: "2026-09-02T11:00:00.000Z",
    status: "no_price_history",
    price_days: 0,
    price_index: null,
  };

  const state = await getPublicPriceIndexState("total", {
    now: new Date("2026-09-02T15:00:00.000Z"),
    querySnapshots: async () => ({
      latestAny: failedNewerRow,
      latestWithData: validRow,
    }),
  });

  assert.equal(state.status, "ready");
  assert.equal(state.updateStatus, "last_update_failed");
  assert.equal(state.snapshotDate, "2026-08-31");

  const html = renderToStaticMarkup(React.createElement(PriceIndexView, { state }));
  assert.match(html, /último dato disponible/i);
  assert.match(html, /31\/08\/2026/);
  assert.match(html, /02\/09\/2026/);
  assert.match(html, /102\.5/);
});

test("índice público sin resumen guardado muestra «todavía no hay datos»", async () => {
  const state = await getPublicPriceIndexState("total", {
    querySnapshots: async () => ({ latestAny: null, latestWithData: null }),
  });

  assert.equal(state.status, "empty");

  const html = renderToStaticMarkup(React.createElement(PriceIndexView, { state }));
  assert.match(html, /Todavía no hay datos publicados del índice/i);
  assert.match(html, /sin datos todavía/i);
});

test("índice público con fallo de lectura no finge «todavía no hay datos»", async () => {
  const state = await getPublicPriceIndexState("total", {
    querySnapshots: async () => {
      throw new Error("Authentication failed against the database server");
    },
  });

  assert.equal(state.status, "read_error");
  assert.equal(state.reason, "query_failed");

  const html = renderToStaticMarkup(React.createElement(PriceIndexView, { state }));
  assert.match(html, /No pudimos leer el resumen del índice en este momento/i);
  assert.match(html, /falló la actualización/i);
  assert.doesNotMatch(html, /Todavía no hay datos publicados/i);
});

test("persistBnaDataRadarSnapshots no sobrescribe snapshots cuando la corrida falló por DB", async () => {
  const skipped = await persistBnaDataRadarSnapshots({
    generatedAt: "2026-12-16T11:00:00.000Z",
    rowsRead: 0,
    scopes: [],
    source: "bna",
    status: "error",
    truncated: false,
  });

  assert.deepEqual(skipped, { status: "skipped", reason: "error" });

  // Also ensure empty state typecheck stays aligned with EMPTY_PRICE_INDEX
  const emptyState: PublicPriceIndexState = {
    status: "empty",
    index: EMPTY_PRICE_INDEX,
    snapshotDate: null,
    generatedAt: null,
  };
  assert.equal(emptyState.index.points.length, 0);
});
