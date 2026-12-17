import { getPrismaClient } from "@/lib/prisma";
import { getStoreRegistrySummary } from "@/providers/stores/registry";
import { getSearchLearningAnalytics } from "@/services/searchLearningService";
import { getDiscoveryQueueStats } from "@/services/discoveryQueueService";

// Datos para el monitor en vivo del admin y el scorecard de catálogo.
// Solo lectura; no dispara acciones.

const SUCCESS_STATUSES = ["ok", "ready", "success", "completed"];

export type MonitorJob = {
  id: string;
  provider: string;
  action: string;
  status: string;
  processed: number;
  updated: number;
  errors: number;
  outliers: number;
  startedAt: Date;
  finishedAt: Date | null;
  durationMs: number | null;
};

export type MonitorEvent = {
  id: string;
  provider: string;
  action: string;
  status: string;
  errorMessage: string | null;
  createdAt: Date;
  storeName: string | null;
};

export type MonitorReport = {
  status: string;
  summary: string;
  recommendations: string | null;
  createdAt: Date;
  issues: { severity: string; title: string; detail: string }[];
} | null;

export type MonitorData = {
  generatedAt: string;
  running: boolean;
  lastJob: MonitorJob | null;
  recentJobs: MonitorJob[];
  priceUpdatesLastHour: number;
  suspicious: MonitorEvent[];
  normal: MonitorEvent[];
  latestReport: MonitorReport;
};

function parseIssues(
  detectedErrors: unknown,
): { severity: string; title: string; detail: string }[] {
  if (!Array.isArray(detectedErrors)) return [];
  return detectedErrors
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
    .map((entry) => ({
      severity: String(entry.severity ?? "warn"),
      title: String(entry.title ?? "Sin título"),
      detail: String(entry.detail ?? ""),
    }));
}

export async function getMonitorData(): Promise<MonitorData | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;

  const since24h = new Date(Date.now() - 24 * 3_600_000);
  const sinceHour = new Date(Date.now() - 3_600_000);

  const [recentJobs, priceUpdatesLastHour, suspiciousRows, normalRows, report] = await Promise.all([
    prisma.scrapeJob.findMany({
      orderBy: { startedAt: "desc" },
      take: 6,
      select: {
        id: true, provider: true, action: true, status: true, processed: true,
        updated: true, errors: true, outliers: true, startedAt: true, finishedAt: true, durationMs: true,
      },
    }),
    prisma.priceHistory.count({ where: { isDemo: false, recordedAt: { gte: sinceHour } } }),
    prisma.providerLog.findMany({
      where: {
        createdAt: { gte: since24h },
        OR: [
          { status: { notIn: SUCCESS_STATUSES } },
          { action: "cron.outlierDetected" },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true, provider: true, action: true, status: true, errorMessage: true,
        createdAt: true, store: { select: { name: true } },
      },
    }),
    prisma.providerLog.findMany({
      where: {
        createdAt: { gte: since24h },
        status: { in: SUCCESS_STATUSES },
        action: { not: "cron.outlierDetected" },
      },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: {
        id: true, provider: true, action: true, status: true, errorMessage: true,
        createdAt: true, store: { select: { name: true } },
      },
    }),
    prisma.systemHealthLog.findFirst({
      where: { reportType: "daily" },
      orderBy: { createdAt: "desc" },
      select: { status: true, summary: true, recommendations: true, createdAt: true, detectedErrors: true },
    }),
  ]);

  const toEvent = (row: (typeof suspiciousRows)[number]): MonitorEvent => ({
    id: row.id,
    provider: row.provider,
    action: row.action,
    status: row.status,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
    storeName: row.store?.name ?? null,
  });

  const lastJob = recentJobs[0] ?? null;

  return {
    generatedAt: new Date().toISOString(),
    running: recentJobs.some((job) => job.status === "running" || job.status === "pending"),
    lastJob,
    recentJobs,
    priceUpdatesLastHour,
    suspicious: suspiciousRows.map(toEvent),
    normal: normalRows.map(toEvent),
    latestReport: report
      ? {
          status: report.status,
          summary: report.summary,
          recommendations: report.recommendations,
          createdAt: report.createdAt,
          issues: parseIssues(report.detectedErrors),
        }
      : null,
  };
}

export type ScorecardHeadline = {
  comparableProducts: number;
  productsWithOffers: number;
  comparableRate: number;
  providerErrors24h: number;
  priceUpdatesLastHour: number;
};

// Versión liviana del scorecard (pocas queries) para la barra siempre visible
// del admin. Evita correr el scorecard completo en cada página del panel.
export async function getScorecardHeadline(): Promise<ScorecardHeadline | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;

  const comparableRows = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(*)::bigint AS count FROM (
      SELECT o."productId"
      FROM "ProductOffer" o
      JOIN "Product" p ON p.id = o."productId"
      WHERE o."isDemo" = false AND o.available = true AND p."deletedAt" IS NULL AND p."isDemo" = false
      GROUP BY o."productId"
      HAVING COUNT(DISTINCT o."storeId") >= 2
    ) t`;
  const comparableProducts = Number(comparableRows[0]?.count ?? 0);

  const [productsWithOffers, providerErrors24h, priceUpdatesLastHour] = await Promise.all([
    prisma.product.count({
      where: { deletedAt: null, isDemo: false, offers: { some: { isDemo: false, available: true } } },
    }),
    prisma.providerLog.count({
      where: { createdAt: { gte: new Date(Date.now() - 24 * 3_600_000) }, status: { notIn: SUCCESS_STATUSES } },
    }),
    prisma.priceHistory.count({ where: { isDemo: false, recordedAt: { gte: new Date(Date.now() - 3_600_000) } } }),
  ]);

  return {
    comparableProducts,
    productsWithOffers,
    comparableRate: productsWithOffers > 0 ? Math.round((comparableProducts / productsWithOffers) * 100) : 0,
    providerErrors24h,
    priceUpdatesLastHour,
  };
}

export type CatalogScorecard = {
  realProducts: number;
  productsWithOffers: number;
  comparableProducts: number; // ofertas de >= 2 tiendas distintas
  singleStoreProducts: number; // solo 1 tienda (no comparables)
  activeOffers: number;
  productsWithoutOffers: number;
  productsWithoutImage: number;
  staleOffers: number;
  providerErrors24h: number;
  searches7d: number;
  clicks7d: number;
  affiliateClicks7d: number;
};

const OFFER_STALE_HOURS = 48;

export async function getCatalogScorecard(): Promise<CatalogScorecard | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;

  const since7d = new Date(Date.now() - 7 * 24 * 3_600_000);
  const staleBefore = new Date(Date.now() - OFFER_STALE_HOURS * 3_600_000);

  // Productos comparables = con ofertas disponibles de 2+ tiendas distintas.
  const comparableRows = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(*)::bigint AS count FROM (
      SELECT o."productId"
      FROM "ProductOffer" o
      JOIN "Product" p ON p.id = o."productId"
      WHERE o."isDemo" = false AND o.available = true AND p."deletedAt" IS NULL AND p."isDemo" = false
      GROUP BY o."productId"
      HAVING COUNT(DISTINCT o."storeId") >= 2
    ) t`;
  const comparableProducts = Number(comparableRows[0]?.count ?? 0);

  const [
    realProducts,
    productsWithOffers,
    activeOffers,
    productsWithoutImage,
    staleOffers,
    providerErrors24h,
    searches7d,
    clicks7d,
    affiliateClicks7d,
  ] = await Promise.all([
    prisma.product.count({ where: { deletedAt: null, isDemo: false } }),
    prisma.product.count({
      where: { deletedAt: null, isDemo: false, offers: { some: { isDemo: false, available: true } } },
    }),
    prisma.productOffer.count({ where: { isDemo: false, available: true } }),
    prisma.product.count({ where: { deletedAt: null, isDemo: false, imageUrl: null } }),
    prisma.productOffer.count({
      where: { isDemo: false, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: staleBefore } }] },
    }),
    prisma.providerLog.count({
      where: { createdAt: { gte: new Date(Date.now() - 24 * 3_600_000) }, status: { notIn: SUCCESS_STATUSES } },
    }),
    prisma.searchLog.count({ where: { createdAt: { gte: since7d } } }),
    prisma.clickTracking.count({ where: { clickedAt: { gte: since7d } } }),
    prisma.clickTracking.count({ where: { isAffiliate: true, clickedAt: { gte: since7d } } }),
  ]);

  return {
    realProducts,
    productsWithOffers,
    comparableProducts,
    singleStoreProducts: Math.max(0, productsWithOffers - comparableProducts),
    activeOffers,
    productsWithoutOffers: Math.max(0, realProducts - productsWithOffers),
    productsWithoutImage,
    staleOffers,
    providerErrors24h,
    searches7d,
    clicks7d,
    affiliateClicks7d,
  };
}

export type EngineTelemetry = {
  realProducts: number;
  activeOffers: number;
  productsAdded24h: number;
  captures24h: number;
  offersUpdated24h: number;
  refreshRuns24h: number;
  refreshUpdatedSum24h: number;
  dueByTier: {
    hot: number;
    comparable: number;
    longtail: number;
    starved7d: number;
  };
  braveSearch: {
    configured: boolean;
    dailyLimit: number;
    disabled: boolean;
  };
  lastCaptureAt: Date | null;
  lastSuccessfulJobAt: Date | null;
  distribution: {
    oneStore: number;
    twoStores: number;
    threePlusStores: number;
    comparableRate: number;
  };
  blockedStoresCount: number;
  storesWithErrors24h: Array<{ provider: string; errors: number }>;
  dbSizeBytes: number | null;
  storeRegistry: ReturnType<typeof getStoreRegistrySummary>;
  learning: Awaited<ReturnType<typeof getSearchLearningAnalytics>>;
  discoveryQueue: Awaited<ReturnType<typeof getDiscoveryQueueStats>>;
};

export async function getEngineTelemetry(): Promise<EngineTelemetry | null> {
  const prisma = getPrismaClient();
  const storeRegistry = getStoreRegistrySummary();
  if (!prisma) return null;

  const since24h = new Date(Date.now() - 24 * 3_600_000);
  const since6h = new Date(Date.now() - 6 * 3_600_000);
  const since72h = new Date(Date.now() - 72 * 3_600_000);
  const since7d = new Date(Date.now() - 7 * 24 * 3_600_000);
  const now = new Date();

  try {
    const [
      realProducts,
      activeOffers,
      productsAdded24h,
      captures24h,
      offersUpdated24h,
      refreshAgg24h,
      dueRows,
      lastCapture,
      lastOkJob,
      blockedStoresCount,
      errorGroups,
      distRows,
      dbSizeRows,
      learning,
      discoveryQueue,
    ] = await Promise.all([
      prisma.product.count({ where: { deletedAt: null, isDemo: false } }),
      prisma.productOffer.count({ where: { isDemo: false, available: true } }),
      prisma.product.count({ where: { deletedAt: null, isDemo: false, createdAt: { gte: since24h } } }),
      prisma.priceHistory.count({ where: { isDemo: false, recordedAt: { gte: since24h } } }),
      prisma.productOffer.count({ where: { isDemo: false, lastCheckedAt: { gte: since24h } } }),
      prisma.scrapeJob.aggregate({
        where: { action: "refreshPrices", startedAt: { gte: since24h }, status: { in: ["completed", "no_offers"] } },
        _count: { _all: true },
        _sum: { updated: true },
      }),
      prisma.$queryRaw<Array<{ hot: bigint; comparable: bigint; longtail: bigint; starved7d: bigint }>>`
        SELECT
          COUNT(*) FILTER (
            WHERE (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${since6h})
              AND (
                p."searchHits" > 0
                OR EXISTS (SELECT 1 FROM "TrackedProduct" tp WHERE tp."productId" = p.id)
                OR EXISTS (SELECT 1 FROM "Alert" a WHERE a."productId" = p.id AND a.active = true)
              )
          )::bigint AS hot,
          COUNT(*) FILTER (
            WHERE (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${since24h})
              AND (
                SELECT COUNT(DISTINCT o2."storeId")
                FROM "ProductOffer" o2
                WHERE o2."productId" = o."productId" AND o2."isDemo" = false AND o2.available = true
              ) >= 2
          )::bigint AS comparable,
          COUNT(*) FILTER (
            WHERE (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${since72h})
          )::bigint AS longtail,
          COUNT(*) FILTER (
            WHERE (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${since7d})
          )::bigint AS starved7d
        FROM "ProductOffer" o
        JOIN "Product" p ON p.id = o."productId"
        WHERE o."isDemo" = false AND o.available = true AND p."deletedAt" IS NULL AND p."isDemo" = false
      `.catch(() => []),
      prisma.priceHistory.findFirst({
        where: { isDemo: false },
        orderBy: { recordedAt: "desc" },
        select: { recordedAt: true },
      }),
      prisma.scrapeJob.findFirst({
        where: { status: { in: SUCCESS_STATUSES }, finishedAt: { not: null } },
        orderBy: { finishedAt: "desc" },
        select: { finishedAt: true },
      }),
      prisma.store.count({ where: { deletedAt: null, isDemo: false, blockedUntil: { gt: now } } }),
      prisma.providerLog.groupBy({
        by: ["provider"],
        where: { createdAt: { gte: since24h }, status: { notIn: SUCCESS_STATUSES } },
        _count: { _all: true },
        orderBy: { _count: { provider: "desc" } },
        take: 10,
      }),
      prisma.$queryRaw<Array<{ bucket: string; count: bigint }>>`
        SELECT
          CASE
            WHEN stores_cnt = 1 THEN 'one'
            WHEN stores_cnt = 2 THEN 'two'
            ELSE 'three_plus'
          END AS bucket,
          COUNT(*)::bigint AS count
        FROM (
          SELECT o."productId", COUNT(DISTINCT o."storeId") AS stores_cnt
          FROM "ProductOffer" o
          JOIN "Product" p ON p.id = o."productId"
          WHERE o."isDemo" = false AND o.available = true
            AND p."deletedAt" IS NULL AND p."isDemo" = false
          GROUP BY o."productId"
        ) t
        GROUP BY bucket
      `,
      prisma
        .$queryRaw<Array<{ bytes: bigint }>>`SELECT pg_database_size(current_database())::bigint AS bytes`
        .catch(() => []),
      getSearchLearningAnalytics(),
      getDiscoveryQueueStats(),
    ]);

    const buckets = new Map(distRows.map((r) => [r.bucket, Number(r.count)]));
    const oneStore = buckets.get("one") ?? 0;
    const twoStores = buckets.get("two") ?? 0;
    const threePlusStores = buckets.get("three_plus") ?? 0;
    const withOffers = oneStore + twoStores + threePlusStores;
    const comparable = twoStores + threePlusStores;

    const due = dueRows[0];
    return {
      realProducts,
      activeOffers,
      productsAdded24h,
      captures24h,
      offersUpdated24h,
      refreshRuns24h: refreshAgg24h._count._all,
      refreshUpdatedSum24h: refreshAgg24h._sum.updated ?? 0,
      dueByTier: {
        hot: Number(due?.hot ?? 0),
        comparable: Number(due?.comparable ?? 0),
        longtail: Number(due?.longtail ?? 0),
        starved7d: Number(due?.starved7d ?? 0),
      },
      braveSearch: {
        configured: Boolean(process.env.BRAVE_SEARCH_API_KEY),
        dailyLimit: Math.max(0, Number(process.env.WEB_SEARCH_DAILY_LIMIT ?? 0) || 0),
        disabled: process.env.WEB_DISCOVERY_DISABLED === "true",
      },
      lastCaptureAt: lastCapture?.recordedAt ?? null,
      lastSuccessfulJobAt: lastOkJob?.finishedAt ?? null,
      distribution: {
        oneStore,
        twoStores,
        threePlusStores,
        comparableRate: withOffers > 0 ? Math.round((comparable / withOffers) * 100) : 0,
      },
      blockedStoresCount,
      storesWithErrors24h: errorGroups.map((g) => ({
        provider: g.provider,
        errors: g._count._all,
      })),
      dbSizeBytes: dbSizeRows[0] ? Number(dbSizeRows[0].bytes) : null,
      storeRegistry,
      learning,
      discoveryQueue,
    };
  } catch {
    return null;
  }
}
