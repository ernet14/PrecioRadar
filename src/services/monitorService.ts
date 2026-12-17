import { getPrismaClient } from "@/lib/prisma";
import { getStoreRegistrySummary } from "@/providers/stores/registry";
import { getSearchLearningAnalytics } from "@/services/searchLearningService";
import { getDiscoveryQueueStats } from "@/services/discoveryQueueService";
import { isPushConfigured } from "@/services/pushService";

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

export type AutomationHealth = "ok" | "warn" | "fail" | "unknown";

export type AutomationStatusRow = {
  id: string;
  label: string;
  scheduler: string;
  cadence: string;
  lastRunAt: Date | null;
  lastStatus: string;
  lastSummary: string;
  nextRunAt: Date;
  health: AutomationHealth;
};

export type AlertsTelemetry = {
  total: number;
  active: number;
  paused: number;
  trackedTotal: number;
  notifications24h: number;
  runs24h: number;
  evaluated24h: number;
  triggered24h: number;
  emailSent24h: number;
  emailFailed24h: number;
  emailSkipped24h: number;
  pushSent24h: number;
  pushFailed24h: number;
  pendingRetries: number;
  lastRunAt: Date | null;
  lastSummary: string | null;
};

export type EngineTelemetry = {
  realProducts: number;
  activeOffers: number;
  productsAdded24h: number;
  distinctProductsUpdated24h: number;
  captures24h: number;
  offersUpdated24h: number;
  refreshRuns24h: number;
  refreshUpdatedSum24h: number;
  refreshLastSuccessAt: Date | null;
  refreshZeroUpdateStreak: number;
  dueByTier: {
    hot: number;
    comparable: number;
    longtail: number;
    recovery: number;
    starved7d: number;
    watchedDue: number;
    totalDue: number;
    estimatedCatchUpHours: number;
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
  blockedStores: Array<{
    slug: string;
    name: string;
    blockedUntil: Date | null;
    blockReason: string | null;
  }>;
  storesWithErrors24h: Array<{ provider: string; errors: number }>;
  alertsTelemetry: AlertsTelemetry;
  pushTelemetry: {
    configured: boolean;
    publicKeyConfigured: boolean;
    subscriptionsTotal: number;
    subscriptionsLinked: number;
  };
  emailTelemetry: {
    resendConfigured: boolean;
    fromConfigured: boolean;
    dailyReportConfigured: boolean;
  };
  automations: AutomationStatusRow[];
  overallStatus: "ok" | "degraded" | "stopped";
  automationAlerts: string[];
  dbSizeBytes: number | null;
  storeRegistry: ReturnType<typeof getStoreRegistrySummary>;
  learning: Awaited<ReturnType<typeof getSearchLearningAnalytics>>;
  discoveryQueue: Awaited<ReturnType<typeof getDiscoveryQueueStats>>;
};

function nextUtcSlot(
  now: Date,
  hours: number[],
  minutes: number[],
): Date {
  const sortedHours = [...hours].sort((a, b) => a - b);
  const sortedMinutes = [...minutes].sort((a, b) => a - b);
  const baseDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let dayOffset = 0; dayOffset <= 2; dayOffset += 1) {
    for (const h of sortedHours) {
      for (const m of sortedMinutes) {
        const candidate = baseDay + dayOffset * 86_400_000 + h * 3_600_000 + m * 60_000;
        if (candidate > now.getTime()) return new Date(candidate);
      }
    }
  }
  return new Date(now.getTime() + 3_600_000);
}

const ALL_HOURS = Array.from({ length: 24 }, (_, i) => i);

/** Calcula la próxima ejecución prevista (UTC) de cada automatización programada. */
export function getNextAutomationRuns(now: Date = new Date()) {
  return {
    "refresh-prices": nextUtcSlot(now, ALL_HOURS, [23]),
    discovery: nextUtcSlot(now, [0, 6, 12, 18], [47]),
    "evaluate-alerts": nextUtcSlot(now, [13], [0]),
    "data-radar": nextUtcSlot(now, [11], [0]),
    "evaluate-bank-promos": nextUtcSlot(now, [10], [0]),
    "daily-report": nextUtcSlot(now, [6], [11]),
    "health-watch": nextUtcSlot(now, ALL_HOURS, [1, 31]),
  };
}

export function evaluateAutomationHealth(input: {
  now: Date;
  activeOffers: number;
  refreshRuns24h: number;
  refreshLastSuccessAt: Date | null;
  refreshZeroUpdateStreak: number;
  totalDue: number;
  watchedDue: number;
  starved7d: number;
  discoveryEnabled: boolean;
  discoveryFailedToday: number;
  discoveryCompletedToday: number;
  discoveryLastRunAt: Date | null;
  discoveryPending: number;
  activeAlerts: number;
  alertsLastRunAt: Date | null;
  emailFailed24h: number;
  pushFailed24h: number;
  healthWatchLastRunAt: Date | null;
  dataRadarLastRunAt: Date | null;
  dataRadarFxRates: number | null;
  bankPromosLastRunAt: Date | null;
}): { overallStatus: "ok" | "degraded" | "stopped"; automationAlerts: string[] } {
  const alerts: string[] = [];
  const hoursSince = (d: Date | null) => (d ? (input.now.getTime() - d.getTime()) / 3_600_000 : Infinity);
  const refreshAge = hoursSince(input.refreshLastSuccessAt);
  let stopped = false;

  if (input.activeOffers > 0 && input.refreshRuns24h === 0) {
    stopped = true;
    alerts.push("0 corridas de refresh-prices en las últimas 24 h (revisá GitHub Actions y CRON_SECRET).");
  } else if (input.totalDue > 0 && refreshAge > 3) {
    if (refreshAge > 12) stopped = true;
    alerts.push(
      `refresh-prices lleva ${Math.round(refreshAge)} h sin correr con ${input.totalDue.toLocaleString("es-AR")} ofertas vencidas (${input.watchedDue} seguidas/con alerta).`,
    );
  }

  if (input.totalDue > 0 && input.refreshZeroUpdateStreak >= 2) {
    stopped = true;
    alerts.push(
      `Las últimas ${input.refreshZeroUpdateStreak} corridas de refresh-prices actualizaron 0 ofertas pese a haber pendientes.`,
    );
  }

  if (input.starved7d >= 100) {
    alerts.push(`${input.starved7d.toLocaleString("es-AR")} ofertas activas llevan 7+ días sin actualizarse.`);
  }

  if (input.discoveryEnabled) {
    if (input.discoveryFailedToday > 0 && input.discoveryCompletedToday === 0) {
      alerts.push(`Discovery falló ${input.discoveryFailedToday} tarea(s) hoy con 0 completadas.`);
    } else if (input.discoveryPending > 0 && hoursSince(input.discoveryLastRunAt) > 12) {
      alerts.push(
        `Discovery lleva ${Number.isFinite(hoursSince(input.discoveryLastRunAt)) ? `${Math.round(hoursSince(input.discoveryLastRunAt))} h` : "más de 12 h"} sin procesar (${input.discoveryPending} pendientes).`,
      );
    }
  }

  if (hoursSince(input.healthWatchLastRunAt) > 2) {
    stopped = true;
    alerts.push("health-watch no registra ejecuciones en las últimas 2 h (revisar cron-job.org).");
  }

  if (input.activeAlerts > 0 && hoursSince(input.alertsLastRunAt) > 30) {
    alerts.push("evaluate-alerts no registra ejecuciones recientes pese a haber alertas activas.");
  }

  if (input.emailFailed24h > 0) {
    alerts.push(`${input.emailFailed24h} correo(s) de alerta fallaron en las últimas 24 h (revisar Resend).`);
  }

  if (input.pushFailed24h > 0) {
    alerts.push(`${input.pushFailed24h} notificación(es) push fallaron en las últimas 24 h.`);
  }

  if (hoursSince(input.dataRadarLastRunAt) > 36) {
    alerts.push("data-radar lleva más de 36 h sin guardar snapshot del índice.");
  } else if (input.dataRadarFxRates === 0) {
    alerts.push("data-radar guardó el índice, pero BNA devolvió 0 cotizaciones FX.");
  }

  if (hoursSince(input.bankPromosLastRunAt) > 36) {
    alerts.push("evaluate-bank-promos lleva más de 36 h sin ejecutarse.");
  }

  const overallStatus = stopped ? "stopped" : alerts.length > 0 ? "degraded" : "ok";
  return { overallStatus, automationAlerts: alerts };
}

function readNumMetric(metrics: unknown, key: string): number {
  if (!metrics || typeof metrics !== "object") return 0;
  const val = (metrics as Record<string, unknown>)[key];
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

export async function getEngineTelemetry(): Promise<EngineTelemetry | null> {
  const prisma = getPrismaClient();
  const storeRegistry = getStoreRegistrySummary();
  if (!prisma) return null;

  const now = new Date();
  const nowMs = now.getTime();
  const since1h = new Date(nowMs - 3_600_000);
  const since6h = new Date(nowMs - 6 * 3_600_000);
  const since24h = new Date(nowMs - 24 * 3_600_000);
  const since72h = new Date(nowMs - 72 * 3_600_000);
  const since7d = new Date(nowMs - 7 * 24 * 3_600_000);

  try {
    const [
      realProducts,
      activeOffers,
      productsAdded24h,
      captures24h,
      offersUpdated24h,
      distinctUpdatedRows,
      refreshAgg24h,
      recentRefreshJobs,
      dueRows,
      lastCapture,
      lastOkJob,
      blockedStores,
      errorGroups,
      distRows,
      dbSizeRows,
      learning,
      discoveryQueue,
      alertsTotal,
      alertsActive,
      alertsPaused,
      trackedTotal,
      notifications24h,
      alertEvalLogs24h,
      lastAlertEvalLog,
      lastHealthWatchLog,
      lastDailyReportLog,
      lastBankPromoLog,
      lastDiscoveryDone,
      lastDataRadar,
      pushSubsTotal,
      pushSubsLinked,
      pendingRetries,
    ] = await Promise.all([
      prisma.product.count({ where: { deletedAt: null, isDemo: false } }),
      prisma.productOffer.count({ where: { isDemo: false, available: true } }),
      prisma.product.count({ where: { deletedAt: null, isDemo: false, createdAt: { gte: since24h } } }),
      prisma.priceHistory.count({ where: { isDemo: false, recordedAt: { gte: since24h } } }),
      prisma.productOffer.count({ where: { isDemo: false, lastCheckedAt: { gte: since24h } } }),
      prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(DISTINCT "productId")::bigint AS count
        FROM "ProductOffer"
        WHERE "isDemo" = false AND "lastCheckedAt" >= ${since24h}
      `.catch(() => []),
      prisma.scrapeJob.aggregate({
        where: { action: "refreshPrices", startedAt: { gte: since24h }, status: { in: ["completed", "no_offers"] } },
        _count: { _all: true },
        _sum: { updated: true },
      }),
      prisma.scrapeJob.findMany({
        where: { action: "refreshPrices" },
        orderBy: { startedAt: "desc" },
        take: 6,
        select: { status: true, processed: true, updated: true, errors: true, startedAt: true, finishedAt: true },
      }),
      prisma.$queryRaw<
        Array<{ hot: bigint; comparable: bigint; longtail: bigint; recovery: bigint; starved7d: bigint; watchedDue: bigint }>
      >`
        SELECT
          COUNT(*) FILTER (
            WHERE o.available = true AND (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${since6h})
              AND (
                p."searchHits" > 0
                OR EXISTS (SELECT 1 FROM "TrackedProduct" tp WHERE tp."productId" = p.id)
                OR EXISTS (SELECT 1 FROM "Alert" a WHERE a."productId" = p.id AND a.active = true AND a.paused = false)
              )
          )::bigint AS hot,
          COUNT(*) FILTER (
            WHERE o.available = true AND (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${since24h})
              AND (
                SELECT COUNT(DISTINCT o2."storeId")
                FROM "ProductOffer" o2
                WHERE o2."productId" = o."productId" AND o2."isDemo" = false AND o2.available = true
              ) >= 2
          )::bigint AS comparable,
          COUNT(*) FILTER (
            WHERE o.available = true AND (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${since72h})
          )::bigint AS longtail,
          COUNT(*) FILTER (
            WHERE o.available = false AND o."consecutiveFailures" < 5 AND (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${since7d})
          )::bigint AS recovery,
          COUNT(*) FILTER (
            WHERE o.available = true AND (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${since7d})
          )::bigint AS starved7d,
          COUNT(*) FILTER (
            WHERE (
              (o.available = true AND (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${since1h}))
              OR (o.available = false AND o."consecutiveFailures" < 5 AND (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${since24h}))
            )
            AND (
              EXISTS (SELECT 1 FROM "TrackedProduct" tp WHERE tp."productId" = p.id)
              OR EXISTS (SELECT 1 FROM "Alert" a WHERE a."productId" = p.id AND a.active = true AND a.paused = false)
            )
          )::bigint AS "watchedDue"
        FROM "ProductOffer" o
        JOIN "Product" p ON p.id = o."productId"
        WHERE o."isDemo" = false AND p."deletedAt" IS NULL AND p."isDemo" = false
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
      prisma.store.findMany({
        where: { deletedAt: null, isDemo: false, blockedUntil: { gt: now } },
        select: { slug: true, name: true, blockedUntil: true, blockReason: true },
        orderBy: { blockedUntil: "desc" },
        take: 15,
      }),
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
      prisma.alert.count().catch(() => 0),
      prisma.alert.count({ where: { active: true, paused: false, user: { deletedAt: null } } }).catch(() => 0),
      prisma.alert.count({ where: { paused: true } }).catch(() => 0),
      prisma.trackedProduct.count().catch(() => 0),
      prisma.notification.count({ where: { type: "PRICE_ALERT", createdAt: { gte: since24h } } }).catch(() => 0),
      prisma.systemHealthLog
        .findMany({
          where: { reportType: "alert-evaluation", createdAt: { gte: since24h } },
          select: { metrics: true },
          take: 100,
        })
        .catch(() => []),
      prisma.systemHealthLog
        .findFirst({
          where: { reportType: "alert-evaluation" },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true, summary: true, status: true },
        })
        .catch(() => null),
      prisma.systemHealthLog
        .findFirst({
          where: { reportType: { in: ["health-watch", "exception"] } },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true, summary: true, status: true },
        })
        .catch(() => null),
      prisma.systemHealthLog
        .findFirst({
          where: { reportType: "daily" },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true, summary: true, status: true, emailSent: true },
        })
        .catch(() => null),
      prisma.systemHealthLog
        .findFirst({
          where: { reportType: "bank-promo-bot" },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true, summary: true, status: true },
        })
        .catch(() => null),
      prisma.discoveryJob
        .findFirst({
          where: { status: { in: ["done", "completed"] } },
          orderBy: { updatedAt: "desc" },
          select: { updatedAt: true },
        })
        .catch(() => null),
      prisma.dataRadarSnapshot
        .findFirst({
          where: { scope: "total" },
          orderBy: { generatedAt: "desc" },
          select: { generatedAt: true, status: true, fxRates: true, priceDays: true },
        })
        .catch(() => null),
      prisma.pushSubscription.count().catch(() => 0),
      prisma.pushSubscription.count({ where: { userId: { not: null }, user: { deletedAt: null } } }).catch(() => 0),
      prisma.alertDelivery.count({ where: { status: "failed", attempts: { lt: 3 } } }).catch(() => 0),
    ]);

    const buckets = new Map(distRows.map((r) => [r.bucket, Number(r.count)]));
    const oneStore = buckets.get("one") ?? 0;
    const twoStores = buckets.get("two") ?? 0;
    const threePlusStores = buckets.get("three_plus") ?? 0;
    const withOffers = oneStore + twoStores + threePlusStores;
    const comparable = twoStores + threePlusStores;

    const due = dueRows[0];
    const dueHot = Number(due?.hot ?? 0);
    const dueComparable = Number(due?.comparable ?? 0);
    const dueLongtail = Number(due?.longtail ?? 0);
    const dueRecovery = Number(due?.recovery ?? 0);
    const starved7d = Number(due?.starved7d ?? 0);
    const watchedDue = Number(due?.watchedDue ?? 0);
    const totalDue = Math.max(dueLongtail, dueComparable, dueHot) + dueRecovery;

    const lastRefresh = recentRefreshJobs[0] ?? null;
    const lastRefreshOk = recentRefreshJobs.find((j) => j.status === "completed" || j.status === "no_offers") ?? null;
    const refreshLastSuccessAt = lastRefreshOk?.finishedAt ?? lastRefreshOk?.startedAt ?? null;
    let refreshZeroUpdateStreak = 0;
    for (const job of recentRefreshJobs) {
      if (job.status === "completed" && job.processed > 0 && job.updated === 0) {
        refreshZeroUpdateStreak += 1;
      } else {
        break;
      }
    }

    let evaluated24h = 0;
    let triggered24h = 0;
    let emailSent24h = 0;
    let emailFailed24h = 0;
    let emailSkipped24h = 0;
    let pushSent24h = 0;
    let pushFailed24h = 0;
    for (const row of alertEvalLogs24h) {
      evaluated24h += readNumMetric(row.metrics, "evaluatedCount");
      triggered24h += readNumMetric(row.metrics, "createdCount");
      emailSent24h += readNumMetric(row.metrics, "emailSentCount");
      emailFailed24h += readNumMetric(row.metrics, "emailFailedCount");
      emailSkipped24h += readNumMetric(row.metrics, "emailSkippedCount");
      pushSent24h += readNumMetric(row.metrics, "pushSentCount");
      pushFailed24h += readNumMetric(row.metrics, "pushFailedCount");
    }

    const alertsTelemetry: AlertsTelemetry = {
      total: alertsTotal,
      active: alertsActive,
      paused: alertsPaused,
      trackedTotal,
      notifications24h,
      runs24h: alertEvalLogs24h.length,
      evaluated24h,
      triggered24h,
      emailSent24h,
      emailFailed24h,
      emailSkipped24h,
      pushSent24h,
      pushFailed24h,
      pendingRetries,
      lastRunAt: lastAlertEvalLog?.createdAt ?? null,
      lastSummary: lastAlertEvalLog?.summary ?? null,
    };

    const nextRuns = getNextAutomationRuns(now);
    const hoursAgo = (d: Date | null) => (d ? (nowMs - d.getTime()) / 3_600_000 : Infinity);
    const discoveryPending =
      (discoveryQueue?.byStatus.pending ?? 0) + (discoveryQueue?.byStatus.failed ?? 0);

    const automations: AutomationStatusRow[] = [
      {
        id: "refresh-prices",
        label: "Actualizar precios",
        scheduler: "GH Actions + respaldo health-watch + Vercel",
        cadence: "Cada 1 h (:23 UTC; resp. >90 m)",
        lastRunAt: lastRefresh?.finishedAt ?? lastRefresh?.startedAt ?? null,
        lastStatus: lastRefresh?.status ?? "sin datos",
        lastSummary: lastRefresh
          ? `${lastRefresh.processed} proc · ${lastRefresh.updated} upd · ${lastRefresh.errors} err`
          : "Sin corridas registradas",
        nextRunAt: nextRuns["refresh-prices"],
        health:
          !lastRefresh
            ? "fail"
            : lastRefresh.status === "error" || (totalDue > 0 && (hoursAgo(refreshLastSuccessAt) > 12 || refreshZeroUpdateStreak >= 2))
              ? "fail"
              : totalDue > 0 && hoursAgo(refreshLastSuccessAt) > 3
                ? "warn"
                : "ok",
      },
      {
        id: "discovery",
        label: "Descubrimiento catálogo",
        scheduler: "GitHub Actions",
        cadence: "Cada 6 h (:47 UTC)",
        lastRunAt: lastDiscoveryDone?.updatedAt ?? null,
        lastStatus: discoveryQueue?.enabled ? "activo" : "desactivado",
        lastSummary: `hoy ${discoveryQueue?.executedToday ?? 0}/${discoveryQueue?.dailyBudget ?? 20} · ${discoveryPending} pend.`,
        nextRunAt: nextRuns.discovery,
        health: !discoveryQueue?.enabled
          ? "unknown"
          : (discoveryQueue.failedToday ?? 0) > 0 && (discoveryQueue.completedToday ?? 0) === 0
            ? "fail"
            : discoveryPending > 0 && hoursAgo(lastDiscoveryDone?.updatedAt ?? null) > 12
              ? "warn"
              : "ok",
      },
      {
        id: "evaluate-alerts",
        label: "Evaluar alertas",
        scheduler: "Inline tras refresh + Vercel",
        cadence: "Tras cambios + 13:00 UTC",
        lastRunAt: lastAlertEvalLog?.createdAt ?? null,
        lastStatus: lastAlertEvalLog?.status ?? "sin registro",
        lastSummary: lastAlertEvalLog?.summary ?? "Sin ejecuciones logueadas aún",
        nextRunAt: nextRuns["evaluate-alerts"],
        health: !lastAlertEvalLog
          ? alertsActive > 0
            ? "warn"
            : "unknown"
          : emailFailed24h > 0 || pushFailed24h > 0 || hoursAgo(lastAlertEvalLog.createdAt) > 30
            ? "warn"
            : "ok",
      },
      {
        id: "data-radar",
        label: "Índice y radar BNA",
        scheduler: "Vercel Cron",
        cadence: "Diario 11:00 UTC",
        lastRunAt: lastDataRadar?.generatedAt ?? null,
        lastStatus: lastDataRadar ? `${lastDataRadar.status} (fx:${lastDataRadar.fxRates})` : "sin datos",
        lastSummary: lastDataRadar
          ? `${lastDataRadar.priceDays} días de índice · ${lastDataRadar.fxRates} cotiz. BNA`
          : "Sin snapshots",
        nextRunAt: nextRuns["data-radar"],
        health: !lastDataRadar || hoursAgo(lastDataRadar.generatedAt) > 36
          ? "fail"
          : lastDataRadar.fxRates === 0
            ? "warn"
            : "ok",
      },
      {
        id: "evaluate-bank-promos",
        label: "Promos bancarias y eventos",
        scheduler: "Vercel Cron",
        cadence: "Diario 10:00 UTC",
        lastRunAt: lastBankPromoLog?.createdAt ?? null,
        lastStatus: lastBankPromoLog?.status ?? "sin datos",
        lastSummary: lastBankPromoLog?.summary.slice(0, 90) ?? "Sin corridas registradas",
        nextRunAt: nextRuns["evaluate-bank-promos"],
        health: !lastBankPromoLog || hoursAgo(lastBankPromoLog.createdAt) > 36
          ? "fail"
          : lastBankPromoLog.status === "ok"
            ? "ok"
            : "warn",
      },
      {
        id: "daily-report",
        label: "Reporte diario",
        scheduler: "GitHub Actions",
        cadence: "Diario 06:11 UTC",
        lastRunAt: lastDailyReportLog?.createdAt ?? null,
        lastStatus: lastDailyReportLog?.status ?? "sin datos",
        lastSummary: lastDailyReportLog
          ? `email: ${lastDailyReportLog.emailSent ? "enviado" : "no enviado"}`
          : "Sin reportes",
        nextRunAt: nextRuns["daily-report"],
        health: !lastDailyReportLog || hoursAgo(lastDailyReportLog.createdAt) > 36 ? "warn" : "ok",
      },
      {
        id: "health-watch",
        label: "Health-watch",
        scheduler: "cron-job.org",
        cadence: "Cada 30 min (:01/:31)",
        lastRunAt: lastHealthWatchLog?.createdAt ?? null,
        lastStatus: lastHealthWatchLog?.status ?? "sin datos",
        lastSummary: lastHealthWatchLog?.summary.slice(0, 80) ?? "Sin registros",
        nextRunAt: nextRuns["health-watch"],
        health: !lastHealthWatchLog || hoursAgo(lastHealthWatchLog.createdAt) > 2
          ? "fail"
          : lastHealthWatchLog.status === "critical" || lastHealthWatchLog.status === "fail"
            ? "fail"
            : lastHealthWatchLog.status === "warn"
              ? "warn"
              : "ok",
      },
    ];

    const { overallStatus, automationAlerts } = evaluateAutomationHealth({
      now,
      activeOffers,
      refreshRuns24h: refreshAgg24h._count._all,
      refreshLastSuccessAt,
      refreshZeroUpdateStreak,
      totalDue,
      watchedDue,
      starved7d,
      discoveryEnabled: Boolean(discoveryQueue?.enabled),
      discoveryFailedToday: discoveryQueue?.failedToday ?? 0,
      discoveryCompletedToday: discoveryQueue?.completedToday ?? 0,
      discoveryLastRunAt: lastDiscoveryDone?.updatedAt ?? null,
      discoveryPending,
      activeAlerts: alertsActive,
      alertsLastRunAt: lastAlertEvalLog?.createdAt ?? null,
      emailFailed24h,
      pushFailed24h,
      healthWatchLastRunAt: lastHealthWatchLog?.createdAt ?? null,
      dataRadarLastRunAt: lastDataRadar?.generatedAt ?? null,
      dataRadarFxRates: lastDataRadar?.fxRates ?? null,
      bankPromosLastRunAt: lastBankPromoLog?.createdAt ?? null,
    });

    return {
      realProducts,
      activeOffers,
      productsAdded24h,
      distinctProductsUpdated24h: Number(distinctUpdatedRows[0]?.count ?? 0),
      captures24h,
      offersUpdated24h,
      refreshRuns24h: refreshAgg24h._count._all,
      refreshUpdatedSum24h: refreshAgg24h._sum.updated ?? 0,
      refreshLastSuccessAt,
      refreshZeroUpdateStreak,
      dueByTier: {
        hot: dueHot,
        comparable: dueComparable,
        longtail: dueLongtail,
        recovery: dueRecovery,
        starved7d,
        watchedDue,
        totalDue,
        estimatedCatchUpHours: starved7d > 0 ? Math.ceil(starved7d / 120) : 0,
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
      blockedStoresCount: blockedStores.length,
      blockedStores,
      storesWithErrors24h: errorGroups.map((g) => ({
        provider: g.provider,
        errors: g._count._all,
      })),
      alertsTelemetry,
      pushTelemetry: {
        configured: isPushConfigured(),
        publicKeyConfigured: Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim()),
        subscriptionsTotal: pushSubsTotal,
        subscriptionsLinked: pushSubsLinked,
      },
      emailTelemetry: {
        resendConfigured: Boolean(process.env.RESEND_API_KEY?.trim()),
        fromConfigured: Boolean(process.env.RESEND_FROM_EMAIL?.trim()),
        dailyReportConfigured: Boolean(process.env.DAILY_REPORT_EMAIL?.trim()),
      },
      automations,
      overallStatus,
      automationAlerts,
      dbSizeBytes: dbSizeRows[0] ? Number(dbSizeRows[0].bytes) : null,
      storeRegistry,
      learning,
      discoveryQueue,
    };
  } catch {
    return null;
  }
}
