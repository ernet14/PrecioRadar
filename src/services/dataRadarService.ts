import { mvpCategoryDescriptors } from "@/data/categories";
import { logger } from "@/lib/logger";
import { getPrismaClient } from "@/lib/prisma";
import {
  fetchBnaDollarSeries,
  OFFICIAL_DOLLAR_SNAPSHOT_SOURCES,
  type BnaDollarSeriesResult,
  type DollarSeriesSource,
} from "@/services/bnaDollarService";
import { computePassThrough, type PassThroughResult } from "@/services/passThroughService";
import {
  computePriceIndexes,
  EMPTY_PRICE_INDEX,
  MAX_PRICE_INDEX_SCOPES,
  type PriceIndexResult,
} from "@/services/priceIndexService";

const DEFAULT_LAGS = [0, 1, 3, 7, 14];

export type DataRadarResult = {
  fx: BnaDollarSeriesResult;
  from: string;
  lags: number[];
  passThrough: PassThroughResult;
  source: DollarSeriesSource;
  to: string;
};

export type DataRadarScopeResult = {
  categorySlug: string | null;
  index: PriceIndexResult;
  label: string;
  radar: DataRadarResult | null;
};

export type DataRadarRunResult = {
  generatedAt: string;
  rowsRead: number;
  scopes: DataRadarScopeResult[];
  source: Exclude<DollarSeriesSource, "none">;
  fxSource?: DollarSeriesSource;
  status:
    | "ready"
    | "no_fx_data"
    | "no_price_history"
    | "database_unavailable"
    | "error";
  truncated: boolean;
};

export type DataRadarPersistenceResult =
  | { snapshotDate: string; snapshots: number; status: "stored" }
  | { status: "database_unavailable" }
  | { reason: string; status: "skipped" };

export type PublicPriceIndexUpdateStatus =
  | "current"
  | "stale"
  | "last_update_failed";

export type PublicPriceIndexState =
  | {
      status: "ready";
      index: PriceIndexResult;
      snapshotDate: string | null;
      generatedAt: string | null;
      updateStatus: PublicPriceIndexUpdateStatus;
      latestAttemptDate: string | null;
      latestAttemptStatus: string | null;
      source: "snapshot" | "live_dev";
    }
  | {
      status: "empty";
      index: PriceIndexResult;
      snapshotDate: null;
      generatedAt: null;
    }
  | {
      status: "read_error";
      index: PriceIndexResult;
      reason: "database_unavailable" | "query_failed";
    };

export type PersistedIndexSnapshotRow = {
  snapshot_date: Date | string;
  generated_at: Date | string;
  status: string;
  price_days: number;
  price_index: unknown;
};

export type DataRadarSnapshotSummary = {
  betaLag0: number | null;
  categorySlug: string | null;
  correlationLag0: number | null;
  fxCarried: number;
  fxRates: number;
  generatedAt: string;
  priceDays: number;
  priceLatestIndex: number | null;
  priceTotalChangePct: number | null;
  productsTracked: number;
  scope: string;
  snapshotDate: string;
  source: string;
  status: string;
};

function isPriceIndexResult(value: unknown): value is PriceIndexResult {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<PriceIndexResult>;
  return Array.isArray(candidate.points) && typeof candidate.days === "number";
}

function addDays(date: string, days: number) {
  const ms = Date.parse(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function dateOnly(value: string) {
  return value.slice(0, 10);
}

function nullableDate(value: string | null | undefined) {
  return value ? dateOnly(value) : null;
}

function minIsoDate(dates: string[]) {
  return dates.reduce((min, date) => (date < min ? date : min));
}

function maxIsoDate(dates: string[]) {
  return dates.reduce((max, date) => (date > max ? date : max));
}

function computeBnaDataRadarWithFx(
  priceIndex: PriceIndexResult,
  fx: BnaDollarSeriesResult,
  from: string,
  lags: number[],
): DataRadarResult | null {
  if (!priceIndex.baseDate || !priceIndex.latestDate || priceIndex.points.length === 0) {
    return null;
  }

  const passThrough = computePassThrough(
    priceIndex,
    fx.rates.map((rate) => ({ date: rate.date, rate: rate.sell })),
    lags,
  );

  return {
    fx,
    from,
    lags,
    passThrough,
    source: fx.actualSource ?? (fx.rates.length > 0 ? fx.rates[0].source : "none"),
    to: priceIndex.latestDate,
  };
}

export async function computeBnaDataRadar(
  priceIndex: PriceIndexResult,
  opts?: { lags?: number[] },
): Promise<DataRadarResult | null> {
  if (!priceIndex.baseDate || !priceIndex.latestDate || priceIndex.points.length === 0) {
    return null;
  }

  const lags = opts?.lags ?? DEFAULT_LAGS;
  const maxLag = Math.max(...lags, 0);
  const from = addDays(priceIndex.baseDate, -maxLag);
  if (!from) return null;

  const fx = await fetchBnaDollarSeries(from, priceIndex.latestDate, { carryForward: true });
  return computeBnaDataRadarWithFx(priceIndex, fx, from, lags);
}

function scopeStatus(scope: DataRadarScopeResult) {
  if (!scope.index.baseDate || scope.index.points.length === 0) return "no_price_history";
  if (!scope.radar) return "no_radar";
  return scope.radar.passThrough.lags.some((lag) => lag.status === "ready")
    ? "ready"
    : "insufficient_data";
}

export async function runBnaDataRadar(opts?: { lags?: number[] }): Promise<DataRadarRunResult> {
  const lags = opts?.lags ?? DEFAULT_LAGS;
  const maxLag = Math.max(...lags, 0);
  const scopes = [
    { categorySlug: null, label: "total" },
    ...mvpCategoryDescriptors.map((descriptor) => ({
      categorySlug: descriptor.slug,
      label: descriptor.slug,
    })),
  ].slice(0, MAX_PRICE_INDEX_SCOPES);

  const batch = await computePriceIndexes(scopes.map((scope) => scope.categorySlug));
  const indexed = scopes.map((scope, index) => ({
    ...scope,
    index: batch.scopes[index]?.index ?? EMPTY_PRICE_INDEX,
  }));

  if (batch.status === "database_unavailable" || batch.status === "error") {
    return {
      generatedAt: new Date().toISOString(),
      rowsRead: batch.rowsRead,
      scopes: indexed.map((scope) => ({ ...scope, radar: null })),
      source: "bna",
      status: batch.status,
      truncated: batch.truncated,
    };
  }

  const active = indexed.filter((scope) => scope.index.baseDate && scope.index.latestDate);
  if (active.length === 0) {
    return {
      generatedAt: new Date().toISOString(),
      rowsRead: batch.rowsRead,
      scopes: indexed.map((scope) => ({ ...scope, radar: null })),
      source: "bna",
      status: "no_price_history",
      truncated: batch.truncated,
    };
  }

  const from = minIsoDate(
    active
      .map((scope) => addDays(scope.index.baseDate!, -maxLag))
      .filter((date): date is string => date !== null),
  );
  const to = maxIsoDate(active.map((scope) => scope.index.latestDate!));
  const fx = await fetchBnaDollarSeries(from, to, { carryForward: true });
  const status = fx.rates.length > 0 ? "ready" : "no_fx_data";
  const actualFxSource: DollarSeriesSource =
    fx.actualSource ?? (fx.rates.length > 0 ? fx.rates[0].source : "none");
  const snapshotSource: Exclude<DollarSeriesSource, "none"> =
    actualFxSource === "none" ? "bna" : actualFxSource;

  return {
    generatedAt: new Date().toISOString(),
    rowsRead: batch.rowsRead,
    scopes: indexed.map((scope) => ({
      ...scope,
      radar: computeBnaDataRadarWithFx(scope.index, fx, from, lags),
    })),
    source: snapshotSource,
    fxSource: actualFxSource,
    status,
    truncated: batch.truncated,
  };
}

async function ensureDataRadarSnapshotTable() {
  const prisma = getPrismaClient();
  if (!prisma) return null;

  await prisma.$executeRaw`
    CREATE TABLE IF NOT EXISTS "DataRadarSnapshot" (
      "id" UUID NOT NULL DEFAULT gen_random_uuid(),
      "source" TEXT NOT NULL DEFAULT 'bna',
      "scope" TEXT NOT NULL,
      "categorySlug" TEXT,
      "snapshotDate" DATE NOT NULL,
      "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "status" TEXT NOT NULL,
      "priceBaseDate" DATE,
      "priceLatestDate" DATE,
      "priceDays" INTEGER NOT NULL DEFAULT 0,
      "productsTracked" INTEGER NOT NULL DEFAULT 0,
      "priceLatestIndex" DOUBLE PRECISION,
      "priceTotalChangePct" DOUBLE PRECISION,
      "fxFromDate" DATE,
      "fxToDate" DATE,
      "fxRates" INTEGER NOT NULL DEFAULT 0,
      "fxCarried" INTEGER NOT NULL DEFAULT 0,
      "betaLag0" DOUBLE PRECISION,
      "correlationLag0" DOUBLE PRECISION,
      "payload" JSONB NOT NULL,

      CONSTRAINT "DataRadarSnapshot_pkey" PRIMARY KEY ("id")
    )`;
  await prisma.$executeRaw`
    CREATE UNIQUE INDEX IF NOT EXISTS "DataRadarSnapshot_source_scope_snapshotDate_key"
      ON "DataRadarSnapshot"("source", "scope", "snapshotDate")`;
  await prisma.$executeRaw`
    CREATE INDEX IF NOT EXISTS "DataRadarSnapshot_source_snapshotDate_idx"
      ON "DataRadarSnapshot"("source", "snapshotDate")`;
  await prisma.$executeRaw`
    CREATE INDEX IF NOT EXISTS "DataRadarSnapshot_scope_snapshotDate_idx"
      ON "DataRadarSnapshot"("scope", "snapshotDate")`;
  await prisma.$executeRaw`
    CREATE INDEX IF NOT EXISTS "DataRadarSnapshot_status_snapshotDate_idx"
      ON "DataRadarSnapshot"("status", "snapshotDate")`;

  return prisma;
}

export async function persistBnaDataRadarSnapshots(
  run: DataRadarRunResult,
): Promise<DataRadarPersistenceResult> {
  if (run.status === "database_unavailable" || run.status === "error") {
    return { status: "skipped", reason: run.status };
  }

  const prisma = await ensureDataRadarSnapshotTable();
  if (!prisma) return { status: "database_unavailable" };

  const snapshotDate = dateOnly(run.generatedAt);
  const generatedAt = run.generatedAt;
  let snapshots = 0;

  for (const scope of run.scopes) {
    const lag0 = scope.radar?.passThrough.lags.find((lag) => lag.lagDays === 0);
    const status = scopeStatus(scope);
    const payload = JSON.stringify({
      fxSource: run.fxSource ?? run.source,
      generatedAt: run.generatedAt,
      runStatus: run.status,
      scope,
      source: run.source,
    });

    await prisma.$executeRaw`
      INSERT INTO "DataRadarSnapshot" (
        "source",
        "scope",
        "categorySlug",
        "snapshotDate",
        "generatedAt",
        "status",
        "priceBaseDate",
        "priceLatestDate",
        "priceDays",
        "productsTracked",
        "priceLatestIndex",
        "priceTotalChangePct",
        "fxFromDate",
        "fxToDate",
        "fxRates",
        "fxCarried",
        "betaLag0",
        "correlationLag0",
        "payload"
      )
      VALUES (
        ${run.source},
        ${scope.label},
        ${scope.categorySlug},
        ${snapshotDate}::date,
        ${generatedAt}::timestamp,
        ${status},
        ${nullableDate(scope.index.baseDate)}::date,
        ${nullableDate(scope.index.latestDate)}::date,
        ${scope.index.days},
        ${scope.index.productsTracked},
        ${scope.index.latestIndex},
        ${scope.index.totalChangePct},
        ${nullableDate(scope.radar?.from)}::date,
        ${nullableDate(scope.radar?.to)}::date,
        ${scope.radar?.fx.rates.length ?? 0},
        ${scope.radar?.fx.carried ?? 0},
        ${lag0?.beta ?? null},
        ${lag0?.correlation ?? null},
        ${payload}::jsonb
      )
      ON CONFLICT ("source", "scope", "snapshotDate")
      DO UPDATE SET
        "categorySlug" = EXCLUDED."categorySlug",
        "generatedAt" = EXCLUDED."generatedAt",
        "status" = EXCLUDED."status",
        "priceBaseDate" = EXCLUDED."priceBaseDate",
        "priceLatestDate" = EXCLUDED."priceLatestDate",
        "priceDays" = EXCLUDED."priceDays",
        "productsTracked" = EXCLUDED."productsTracked",
        "priceLatestIndex" = EXCLUDED."priceLatestIndex",
        "priceTotalChangePct" = EXCLUDED."priceTotalChangePct",
        "fxFromDate" = EXCLUDED."fxFromDate",
        "fxToDate" = EXCLUDED."fxToDate",
        "fxRates" = EXCLUDED."fxRates",
        "fxCarried" = EXCLUDED."fxCarried",
        "betaLag0" = EXCLUDED."betaLag0",
        "correlationLag0" = EXCLUDED."correlationLag0",
        "payload" = EXCLUDED."payload"
      WHERE EXCLUDED."priceDays" > 0 OR "DataRadarSnapshot"."priceDays" = 0`;
    snapshots++;
  }

  return { snapshotDate, snapshots, status: "stored" };
}

function toIsoDate(value: Date | string) {
  return new Date(value).toISOString().slice(0, 10);
}

export async function listDataRadarSnapshots(opts?: {
  limit?: number;
  scope?: string;
  source?: string;
}): Promise<DataRadarSnapshotSummary[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];

  try {
    const rows = await prisma.dataRadarSnapshot.findMany({
      orderBy: [{ snapshotDate: "desc" }, { generatedAt: "desc" }, { scope: "asc" }],
      take: opts?.limit ?? 36,
      where: {
        source: opts?.source
          ? opts.source
          : { in: [...OFFICIAL_DOLLAR_SNAPSHOT_SOURCES] },
        ...(opts?.scope ? { scope: opts.scope } : {}),
      },
    });

    return rows.map((row) => ({
      betaLag0: row.betaLag0,
      categorySlug: row.categorySlug,
      correlationLag0: row.correlationLag0,
      fxCarried: row.fxCarried,
      fxRates: row.fxRates,
      generatedAt: row.generatedAt.toISOString(),
      priceDays: row.priceDays,
      priceLatestIndex: row.priceLatestIndex,
      priceTotalChangePct: row.priceTotalChangePct,
      productsTracked: row.productsTracked,
      scope: row.scope,
      snapshotDate: toIsoDate(row.snapshotDate),
      source: row.source,
      status: row.status,
    }));
  } catch {
    return [];
  }
}

const STALE_SNAPSHOT_THRESHOLD_DAYS = 2;

function isSnapshotStale(snapshotDate: string, now: Date) {
  const snapshotMs = Date.parse(`${snapshotDate}T00:00:00.000Z`);
  if (!Number.isFinite(snapshotMs)) return false;
  const ageDays = (now.getTime() - snapshotMs) / (24 * 60 * 60 * 1000);
  return ageDays > STALE_SNAPSHOT_THRESHOLD_DAYS;
}

// Lee únicamente el último resumen guardado en `DataRadarSnapshot` (sin volver
// a consultar `PriceHistory`), diferenciando explícitamente:
// - `ready` con estado vigente, demorado (`stale`) o con última corrida fallida
// - `empty` cuando la lectura funcionó pero todavía no hay resumen guardado
// - `read_error` cuando la base no está disponible o la consulta falló.
export async function getPublicPriceIndexState(
  scope = "total",
  opts?: {
    now?: Date;
    querySnapshots?: () => Promise<{
      latestAny: PersistedIndexSnapshotRow | null;
      latestWithData: PersistedIndexSnapshotRow | null;
    }>;
  },
): Promise<PublicPriceIndexState> {
  const now = opts?.now ?? new Date();

  let latestAny: PersistedIndexSnapshotRow | null = null;
  let latestWithData: PersistedIndexSnapshotRow | null = null;

  if (opts?.querySnapshots) {
    try {
      const result = await opts.querySnapshots();
      latestAny = result.latestAny;
      latestWithData = result.latestWithData;
    } catch (error) {
      logger.error("Unable to read persisted price index snapshot.", {
        error,
        route: "dataRadarService.getPublicPriceIndexState",
        metadata: { scope },
      });
      return {
        status: "read_error",
        index: EMPTY_PRICE_INDEX,
        reason: "query_failed",
      };
    }
  } else {
    const prisma = getPrismaClient();
    if (!prisma) {
      return {
        status: "read_error",
        index: EMPTY_PRICE_INDEX,
        reason: "database_unavailable",
      };
    }

    try {
      const [anyRows, validRows] = await Promise.all([
        prisma.$queryRaw<PersistedIndexSnapshotRow[]>`
          SELECT "snapshotDate" AS snapshot_date,
                 "generatedAt" AS generated_at,
                 "status",
                 "priceDays" AS price_days,
                 NULL::jsonb AS price_index
          FROM "DataRadarSnapshot"
          WHERE "source" IN ('bna', 'argentinadatos-oficial', 'dolarapi-oficial', 'argentinadatos+dolarapi-oficial')
            AND "scope" = ${scope}
          ORDER BY "snapshotDate" DESC, "generatedAt" DESC
          LIMIT 1`,
        prisma.$queryRaw<PersistedIndexSnapshotRow[]>`
          SELECT "snapshotDate" AS snapshot_date,
                 "generatedAt" AS generated_at,
                 "status",
                 "priceDays" AS price_days,
                 "payload"->'scope'->'index' AS price_index
          FROM "DataRadarSnapshot"
          WHERE "source" IN ('bna', 'argentinadatos-oficial', 'dolarapi-oficial', 'argentinadatos+dolarapi-oficial')
            AND "scope" = ${scope}
            AND "priceDays" > 0
          ORDER BY "snapshotDate" DESC, "generatedAt" DESC
          LIMIT 1`,
      ]);
      latestAny = anyRows[0] ?? null;
      latestWithData = validRows[0] ?? null;
    } catch (error) {
      logger.error("Unable to read persisted price index snapshot.", {
        error,
        route: "dataRadarService.getPublicPriceIndexState",
        metadata: { scope },
      });
      return {
        status: "read_error",
        index: EMPTY_PRICE_INDEX,
        reason: "query_failed",
      };
    }
  }

  if (
    latestWithData &&
    isPriceIndexResult(latestWithData.price_index) &&
    latestWithData.price_index.points.length > 0
  ) {
    const snapshotDate = toIsoDate(latestWithData.snapshot_date);
    const generatedAt = new Date(latestWithData.generated_at).toISOString();
    const latestAttemptDate = latestAny ? toIsoDate(latestAny.snapshot_date) : null;
    const latestAttemptStatus = latestAny?.status ?? null;
    const newerRunWithoutData =
      latestAttemptDate !== null &&
      latestAttemptDate > snapshotDate &&
      (latestAny?.price_days ?? 0) === 0;
    const updateStatus: PublicPriceIndexUpdateStatus = newerRunWithoutData
      ? "last_update_failed"
      : isSnapshotStale(snapshotDate, now)
        ? "stale"
        : "current";

    return {
      status: "ready",
      index: latestWithData.price_index,
      snapshotDate,
      generatedAt,
      updateStatus,
      latestAttemptDate,
      latestAttemptStatus,
      source: "snapshot",
    };
  }

  return {
    status: "empty",
    index: EMPTY_PRICE_INDEX,
    snapshotDate: null,
    generatedAt: null,
  };
}

export async function getLatestPersistedPriceIndex(
  scope = "total",
): Promise<PriceIndexResult | null> {
  const state = await getPublicPriceIndexState(scope);
  return state.status === "ready" ? state.index : null;
}
