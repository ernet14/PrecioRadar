import { getPrismaClient } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { acquireCronRunGuard } from "@/lib/cronRunGuard";
import { getSiteUrl } from "@/lib/seo/site";
import { sendSystemEmail } from "@/services/emailService";
import { getActivePromosForDate } from "@/services/bankPromoService";

// Bot de monitoreo de PrecioRadar.
//  - runDailyReport(): Nivel 1, resumen diario por email.
//  - runHealthWatch(): Niveles 2-4, chequeo periódico + auto-reparación segura
//    + alerta inmediata de excepciones críticas (con anti-spam).
// Nunca borra datos, no toca env ni migraciones. La única acción automática es
// bloquear temporalmente una tienda con 403 repetidos (Store.blockedUntil), que
// expira sola.

type Prisma = NonNullable<ReturnType<typeof getPrismaClient>>;

type Severity = "ok" | "warn" | "fail" | "critical";

const SEVERITY_ORDER: Record<Severity, number> = { ok: 0, warn: 1, fail: 2, critical: 3 };

type Issue = {
  key: string; // base de dedupe, p. ej. "db_saturated" o "provider_403:fravega"
  area: string;
  severity: Severity;
  title: string;
  detail: string;
  providerSlug?: string;
};

const SUCCESS_STATUSES = new Set(["ok", "ready", "success", "skipped"]);
const SATURATION_PATTERNS = [
  /max clients reached/i,
  /emaxconnsession/i,
  /too many connections/i,
  /pool timeout/i,
  /timed out fetching a connection/i,
  /connection pool/i,
];

function getNum(key: string, fallback: number) {
  const parsed = Number.parseInt(process.env[key] ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const PROVIDER_ERROR_WINDOW_MIN = getNum("MONITOR_PROVIDER_WINDOW_MIN", 60);
const PROVIDER_ERROR_WARN = getNum("MONITOR_PROVIDER_WARN", 10);
const PROVIDER_ERROR_FAIL = getNum("MONITOR_PROVIDER_FAIL", 25);
const PROVIDER_403_THRESHOLD = getNum("MONITOR_PROVIDER_403", 5);
const PRICES_STALE_HOURS = getNum("MONITOR_PRICES_STALE_HOURS", 36);
const REFRESH_DELAYED_HOURS = getNum("MONITOR_REFRESH_DELAYED_HOURS", 6);
const HISTORY_STALE_HOURS = getNum("MONITOR_HISTORY_STALE_HOURS", 36);
const CATALOG_STALL_DAYS = getNum("MONITOR_CATALOG_STALL_DAYS", 3);
const STARVED_OFFERS_WARN = getNum("MONITOR_STARVED_OFFERS_WARN", 100);
const OFFER_STALE_HOURS = getNum("MONITOR_OFFER_STALE_HOURS", 48);
const SCRAPEJOB_STUCK_MIN = getNum("MONITOR_SCRAPEJOB_STUCK_MIN", 45);
const DEDUP_WINDOW_MIN = getNum("ALERT_DEDUP_WINDOW_MINUTES", 180);
const AUTO_BLOCK_HOURS = getNum("MONITOR_AUTO_BLOCK_HOURS", 6);

function maxSeverity(severities: Severity[]): Severity {
  return severities.reduce<Severity>(
    (worst, current) => (SEVERITY_ORDER[current] > SEVERITY_ORDER[worst] ? current : worst),
    "ok",
  );
}

async function fetchStatus(url: string, timeoutMs = 6000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { cache: "no-store", signal: controller.signal });
    const text = response.ok ? await response.text().catch(() => "") : "";
    return { ok: response.ok, httpStatus: response.status, text };
  } catch (error) {
    return {
      ok: false,
      httpStatus: null as number | null,
      text: "",
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeout);
  }
}

// ---------------------------------------------------------------------------
// Chequeos (compartidos por daily-report y health-watch)
// ---------------------------------------------------------------------------

export type CheckSnapshots = {
  db: { ok: boolean; latencyMs: number | null; error?: string };
  web: { ok: boolean; httpStatus: number | null };
  sitemap: { ok: boolean; httpStatus: number | null; urlCount: number | null };
};

async function checkDatabase(prisma: Prisma): Promise<{ issue: Issue | null; snapshot: CheckSnapshots["db"] }> {
  const startedAt = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { issue: null, snapshot: { ok: true, latencyMs: Date.now() - startedAt } };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const saturated = SATURATION_PATTERNS.some((pattern) => pattern.test(message));
    return {
      snapshot: { ok: false, latencyMs: null, error: message },
      issue: {
        key: saturated ? "db_saturated" : "db_down",
        area: "database",
        severity: "critical",
        title: saturated ? "Conexiones a la base de datos saturadas" : "Base de datos sin conexión",
        detail: message.slice(0, 300),
      },
    };
  }
}

async function checkWeb(): Promise<{ issue: Issue | null; snapshot: CheckSnapshots["web"] }> {
  const result = await fetchStatus(getSiteUrl());
  if (result.ok) {
    return { issue: null, snapshot: { ok: true, httpStatus: result.httpStatus } };
  }
  return {
    snapshot: { ok: false, httpStatus: result.httpStatus },
    issue: {
      key: "web_down",
      area: "web",
      severity: "critical",
      title: "La web no responde correctamente",
      detail: `Healthcheck HTTP devolvió ${result.httpStatus ?? "sin respuesta"}.`,
    },
  };
}

async function checkSitemap(): Promise<{ issue: Issue | null; snapshot: CheckSnapshots["sitemap"] }> {
  const result = await fetchStatus(`${getSiteUrl()}/sitemap.xml`);
  const urlCount = result.ok ? (result.text.match(/<url>/g)?.length ?? null) : null;
  if (result.ok) {
    return { issue: null, snapshot: { ok: true, httpStatus: result.httpStatus, urlCount } };
  }
  return {
    snapshot: { ok: false, httpStatus: result.httpStatus, urlCount: null },
    issue: {
      key: "sitemap_down",
      area: "sitemap",
      severity: "fail",
      title: "Sitemap caído",
      detail: `El sitemap devolvió ${result.httpStatus ?? "sin respuesta"} (esperado 200).`,
    },
  };
}

type ProviderErrorRow = { provider: string; errorMessage: string | null };

async function checkProviders(prisma: Prisma): Promise<Issue[]> {
  const since = new Date(Date.now() - PROVIDER_ERROR_WINDOW_MIN * 60_000);
  const rows: ProviderErrorRow[] = await prisma.providerLog.findMany({
    where: { createdAt: { gte: since }, status: { notIn: Array.from(SUCCESS_STATUSES) } },
    select: { provider: true, errorMessage: true },
    take: 500,
  });

  const issues: Issue[] = [];
  if (rows.length === 0) return issues;

  // Errores totales en la ventana.
  if (rows.length >= PROVIDER_ERROR_WARN) {
    issues.push({
      key: "provider_errors",
      area: "providers",
      severity: rows.length >= PROVIDER_ERROR_FAIL ? "fail" : "warn",
      title: "Muchos errores de proveedores",
      detail: `${rows.length} errores de proveedor en los últimos ${PROVIDER_ERROR_WINDOW_MIN} min.`,
    });
  }

  // 403 repetidos por proveedor → excepción crítica + candidato a auto-bloqueo.
  const count403 = new Map<string, number>();
  for (const row of rows) {
    if (row.errorMessage && /\b403\b/.test(row.errorMessage)) {
      count403.set(row.provider, (count403.get(row.provider) ?? 0) + 1);
    }
  }
  for (const [provider, count] of count403) {
    if (count >= PROVIDER_403_THRESHOLD) {
      issues.push({
        key: `provider_403:${provider}`,
        area: "providers",
        severity: "critical",
        title: `Proveedor "${provider}" devuelve 403 repetidos`,
        detail: `${count} respuestas 403 en ${PROVIDER_ERROR_WINDOW_MIN} min.`,
        providerSlug: provider,
      });
    }
  }

  return issues;
}

async function checkCronAndJobs(prisma: Prisma): Promise<Issue[]> {
  const issues: Issue[] = [];

  // Cron de precios fallando 2 veces seguidas o completando sin actualizar nada.
  const lastTwo = await prisma.scrapeJob.findMany({
    where: { action: "refreshPrices" },
    orderBy: { startedAt: "desc" },
    select: { status: true, startedAt: true, processed: true, updated: true },
    take: 2,
  });
  if (lastTwo.length === 2 && lastTwo.every((job) => job.status === "error")) {
    issues.push({
      key: "cron_failing",
      area: "cron",
      severity: "critical",
      title: "El cron de precios falló 2 veces seguidas",
      detail: "Las dos últimas corridas de refreshPrices terminaron en error.",
    });
  } else if (
    lastTwo.length === 2 &&
    lastTwo.every((job) => job.status === "completed" && (job.processed ?? 0) > 0 && (job.updated ?? 0) === 0)
  ) {
    issues.push({
      key: "refresh_no_progress",
      area: "cron",
      severity: "fail",
      title: "El cron de precios no está actualizando ofertas",
      detail: `Las últimas 2 corridas procesaron ${lastTwo.map((j) => j.processed ?? 0).join(" y ")} ofertas con 0 actualizaciones.`,
    });
  }

  // ScrapeJob trabado en running demasiado tiempo.
  const stuckSince = new Date(Date.now() - SCRAPEJOB_STUCK_MIN * 60_000);
  const stuck = await prisma.scrapeJob.findFirst({
    where: { status: { in: ["running", "pending"] }, startedAt: { lt: stuckSince } },
    orderBy: { startedAt: "asc" },
    select: { id: true, provider: true, startedAt: true },
  });
  if (stuck) {
    const ageMin = Math.round((Date.now() - stuck.startedAt.getTime()) / 60_000);
    issues.push({
      key: "scrapejob_stuck",
      area: "cron",
      severity: "fail",
      title: "ScrapeJob trabado en running",
      detail: `Job ${stuck.id} (${stuck.provider}) lleva ${ageMin} min sin finalizar.`,
    });
  }

  // Precios sin actualizarse hace muchas horas.
  const lastOk = await prisma.scrapeJob.findFirst({
    where: { action: "refreshPrices", status: "completed", finishedAt: { not: null } },
    orderBy: { finishedAt: "desc" },
    select: { finishedAt: true },
  });
  if (!lastOk?.finishedAt) {
    issues.push({
      key: "prices_never_updated",
      area: "cron",
      severity: "warn",
      title: "Sin corridas exitosas de precios",
      detail: "No hay ningún refreshPrices completado registrado.",
    });
  } else {
    const ageHours = (Date.now() - lastOk.finishedAt.getTime()) / 3_600_000;
    if (ageHours > PRICES_STALE_HOURS) {
      issues.push({
        key: "prices_stale",
        area: "cron",
        severity: "fail",
        title: "Precios desactualizados",
        detail: `Última actualización exitosa hace ${Math.round(ageHours)} h (umbral ${PRICES_STALE_HOURS} h).`,
      });
    } else if (ageHours > REFRESH_DELAYED_HOURS) {
      issues.push({
        key: "refresh_delayed",
        area: "cron",
        severity: "warn",
        title: "Actualización horaria de precios demorada",
        detail: `Última corrida exitosa de refreshPrices hace ${Math.round(ageHours)} h (umbral ${REFRESH_DELAYED_HOURS} h).`,
      });
    }
  }

  // Capturas reales en PriceHistory (detecta fallos silenciosos aunque refreshPrices devuelva completed).
  const totalOffers = await prisma.productOffer.count({
    where: { isDemo: false, available: true },
  });
  if (totalOffers > 0) {
    const lastHistory = await prisma.priceHistory.findFirst({
      where: { isDemo: false },
      orderBy: { recordedAt: "desc" },
      select: { recordedAt: true },
    });
    if (!lastHistory) {
      issues.push({
        key: "history_stale",
        area: "history",
        severity: "fail",
        title: "El historial de precios no tiene capturas reales",
        detail: `Existen ${totalOffers} ofertas activas pero 0 registros en PriceHistory.`,
      });
    } else {
      const historyAgeHours = (Date.now() - lastHistory.recordedAt.getTime()) / 3_600_000;
      if (historyAgeHours > HISTORY_STALE_HOURS) {
        issues.push({
          key: "history_stale",
          area: "history",
          severity: "fail",
          title: "El historial de precios dejó de actualizarse",
          detail: `Última captura real hace ${Math.round(historyAgeHours)} h (umbral ${HISTORY_STALE_HOURS} h).`,
        });
      }
    }

    // Ofertas disponibles relegadas más de 7 días.
    const starvedBefore = new Date(Date.now() - 7 * 24 * 3_600_000);
    const starvedCount = await prisma.productOffer.count({
      where: {
        isDemo: false,
        available: true,
        OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: starvedBefore } }],
      },
    });
    if (starvedCount >= STARVED_OFFERS_WARN) {
      issues.push({
        key: "offers_starved",
        area: "cron",
        severity: "warn",
        title: "Ofertas activas sin revisar hace más de 7 días",
        detail: `${starvedCount} de ${totalOffers} ofertas activas llevan 7+ días sin actualizarse.`,
      });
    }
  }

  // Crecimiento del catálogo y salud de la cola de descubrimiento.
  const discoveryEnabled = process.env.DISCOVERY_QUEUE_ENABLED === "true";
  const stallDays = discoveryEnabled ? CATALOG_STALL_DAYS : 7;
  const totalProducts = await prisma.product.count({
    where: { isDemo: false, deletedAt: null },
  });
  if (totalProducts > 0) {
    const recentNewProducts = await prisma.product.count({
      where: {
        isDemo: false,
        deletedAt: null,
        createdAt: { gte: new Date(Date.now() - stallDays * 24 * 3_600_000) },
      },
    });
    if (recentNewProducts === 0) {
      issues.push({
        key: "catalog_growth_stalled",
        area: "catalog",
        severity: discoveryEnabled ? "fail" : "warn",
        title: "El catálogo dejó de incorporar productos nuevos",
        detail: `0 productos reales agregados en los últimos ${stallDays} días (discovery ${discoveryEnabled ? "activo" : "desactivado"}).`,
      });
    }
  }

  if (discoveryEnabled && prisma.discoveryJob) {
    const overduePending = await prisma.discoveryJob.count({
      where: {
        status: "pending",
        runAfter: { lt: new Date(Date.now() - 24 * 3_600_000) },
      },
    });
    const recentDone = await prisma.discoveryJob.count({
      where: {
        status: { in: ["done", "completed"] },
        updatedAt: { gte: new Date(Date.now() - 36 * 3_600_000) },
      },
    });
    if (overduePending > 0 && recentDone === 0) {
      issues.push({
        key: "discovery_queue_stalled",
        area: "catalog",
        severity: "fail",
        title: "La cola de descubrimiento no está procesando tareas",
        detail: `${overduePending} tareas pendientes vencidas hace >24 h y 0 completadas en 36 h.`,
      });
    }
  }

  return issues;
}

export type MonitoringDependencies = {
  prisma?: Prisma | null;
  sendEmail?: typeof sendSystemEmail;
  checkWebFn?: typeof checkWeb;
  checkSitemapFn?: typeof checkSitemap;
  skipFallbackDedupe?: boolean;
};

async function runChecks(
  prisma: Prisma,
  deps?: MonitoringDependencies,
): Promise<{ issues: Issue[]; snapshots: CheckSnapshots }> {
  const webCheck = deps?.checkWebFn ?? checkWeb;
  const sitemapCheck = deps?.checkSitemapFn ?? checkSitemap;

  // Ejecutar DB, web y sitemap primero; nunca abortar por rechazo individual.
  const [db, web, sitemap] = await Promise.all([
    checkDatabase(prisma),
    webCheck().catch((error): { issue: Issue | null; snapshot: CheckSnapshots["web"] } => ({
      snapshot: { ok: false, httpStatus: null },
      issue: {
        key: "web_down",
        area: "web",
        severity: "critical",
        title: "La web no responde correctamente",
        detail: (error instanceof Error ? error.message : String(error)).slice(0, 300),
      },
    })),
    sitemapCheck().catch((error): { issue: Issue | null; snapshot: CheckSnapshots["sitemap"] } => ({
      snapshot: { ok: false, httpStatus: null, urlCount: null },
      issue: {
        key: "sitemap_down",
        area: "sitemap",
        severity: "fail",
        title: "Sitemap caído",
        detail: (error instanceof Error ? error.message : String(error)).slice(0, 300),
      },
    })),
  ]);

  let providerIssues: Issue[] = [];
  let cronIssues: Issue[] = [];

  // Solo consultar tablas dependientes cuando PostgreSQL respondió SELECT 1.
  if (db.snapshot.ok) {
    const [providersRes, cronRes] = await Promise.allSettled([
      checkProviders(prisma),
      checkCronAndJobs(prisma),
    ]);
    if (providersRes.status === "fulfilled") {
      providerIssues = providersRes.value;
    } else {
      logger.error("checkProviders failed.", {
        error: providersRes.reason,
        route: "monitoringService.checkProviders",
      });
      providerIssues = [
        {
          key: "providers_check_error",
          area: "providers",
          severity: "fail",
          title: "Error al inspeccionar proveedores",
          detail: (providersRes.reason instanceof Error
            ? providersRes.reason.message
            : String(providersRes.reason)
          ).slice(0, 300),
        },
      ];
    }
    if (cronRes.status === "fulfilled") {
      cronIssues = cronRes.value;
    } else {
      logger.error("checkCronAndJobs failed.", {
        error: cronRes.reason,
        route: "monitoringService.checkCronAndJobs",
      });
      cronIssues = [
        {
          key: "cron_check_error",
          area: "cron",
          severity: "fail",
          title: "Error al inspeccionar crons y jobs",
          detail: (cronRes.reason instanceof Error
            ? cronRes.reason.message
            : String(cronRes.reason)
          ).slice(0, 300),
        },
      ];
    }
  }

  const issues = [
    ...(db.issue ? [db.issue] : []),
    ...(web.issue ? [web.issue] : []),
    ...(sitemap.issue ? [sitemap.issue] : []),
    ...providerIssues,
    ...cronIssues,
  ];

  return { issues, snapshots: { db: db.snapshot, web: web.snapshot, sitemap: sitemap.snapshot } };
}

// ---------------------------------------------------------------------------
// Métricas del día
// ---------------------------------------------------------------------------

export type DailyMetrics = {
  totalProducts: number;
  activeProducts: number;
  activeOffers: number;
  productsLast24h: number;
  pricesUpdatedLast24h: number;
  alertsLast24h: number;
  newUsersLast24h: number;
  affiliateClicksLast24h: number;
  productsWithoutImage: number;
  stalePricedOffers: number;
  activePromosToday: number;
  recentProviderErrors: { provider: string; action: string; errorMessage: string | null; createdAt: Date }[];
  lastScrapeJobs: { provider: string; action: string; status: string; processed: number; errors: number; startedAt: Date }[];
  topErrorProviders: { provider: string; errors: number }[];
};

async function collectDailyMetrics(prisma: Prisma): Promise<DailyMetrics> {
  const since = new Date(Date.now() - 24 * 3_600_000);
  const offerStaleBefore = new Date(Date.now() - OFFER_STALE_HOURS * 3_600_000);

  const [
    totalProducts,
    activeProducts,
    activeOffers,
    productsLast24h,
    pricesUpdatedLast24h,
    alertsLast24h,
    newUsersLast24h,
    affiliateClicksLast24h,
    productsWithoutImage,
    stalePricedOffers,
    activePromosToday,
    recentProviderErrors,
    lastScrapeJobs,
    errorGroups,
  ] = await Promise.all([
    prisma.product.count({ where: { deletedAt: null, isDemo: false } }),
    prisma.product.count({
      where: { deletedAt: null, isDemo: false, offers: { some: { available: true, isDemo: false } } },
    }),
    prisma.productOffer.count({ where: { isDemo: false, available: true } }),
    prisma.product.count({ where: { deletedAt: null, isDemo: false, createdAt: { gte: since } } }),
    prisma.priceHistory.count({ where: { isDemo: false, recordedAt: { gte: since } } }),
    prisma.alert.count({ where: { createdAt: { gte: since } } }),
    prisma.user.count({ where: { deletedAt: null, createdAt: { gte: since } } }),
    prisma.clickTracking.count({ where: { isAffiliate: true, clickedAt: { gte: since } } }),
    prisma.product.count({ where: { deletedAt: null, isDemo: false, imageUrl: null } }),
    prisma.productOffer.count({
      where: { isDemo: false, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: offerStaleBefore } }] },
    }),
    getActivePromosForDate({}).then((promos) => promos.length),
    prisma.providerLog.findMany({
      where: { createdAt: { gte: since }, status: { notIn: Array.from(SUCCESS_STATUSES) } },
      orderBy: { createdAt: "desc" },
      select: { provider: true, action: true, errorMessage: true, createdAt: true },
      take: 10,
    }),
    prisma.scrapeJob.findMany({
      orderBy: { startedAt: "desc" },
      select: { provider: true, action: true, status: true, processed: true, errors: true, startedAt: true },
      take: 5,
    }),
    prisma.providerLog.groupBy({
      by: ["provider"],
      where: { createdAt: { gte: since }, status: { notIn: Array.from(SUCCESS_STATUSES) } },
      _count: { _all: true },
    }),
  ]);

  const topErrorProviders = errorGroups
    .map((group) => ({ provider: group.provider, errors: group._count._all }))
    .filter((entry) => entry.errors > 0)
    .sort((a, b) => b.errors - a.errors)
    .slice(0, 5);

  return {
    totalProducts,
    activeProducts,
    activeOffers,
    productsLast24h,
    pricesUpdatedLast24h,
    alertsLast24h,
    newUsersLast24h,
    affiliateClicksLast24h,
    productsWithoutImage,
    stalePricedOffers,
    activePromosToday,
    recentProviderErrors,
    lastScrapeJobs,
    topErrorProviders,
  };
}

// ---------------------------------------------------------------------------
// Auto-reparación segura
// ---------------------------------------------------------------------------

type Action = { type: string; target: string; detail: string };

async function applySafeActions(prisma: Prisma, issues: Issue[]): Promise<Action[]> {
  const actions: Action[] = [];
  const blockUntil = new Date(Date.now() + AUTO_BLOCK_HOURS * 3_600_000);

  for (const issue of issues) {
    if (!issue.providerSlug || !issue.key.startsWith("provider_403:")) continue;

    try {
      const store = await prisma.store.findUnique({
        where: { slug: issue.providerSlug },
        select: { id: true, blockedUntil: true },
      });
      if (!store) continue;
      // No re-bloquear si ya está bloqueado vigente.
      if (store.blockedUntil && store.blockedUntil > new Date()) continue;

      await prisma.store.update({
        where: { id: store.id },
        data: { blockedUntil: blockUntil, blockReason: `403 repetidos (auto-bloqueo del monitor).` },
      });
      actions.push({
        type: "block_store",
        target: issue.providerSlug,
        detail: `Tienda bloqueada hasta ${blockUntil.toISOString()} por 403 repetidos.`,
      });
    } catch (error) {
      logger.error("Auto-block failed.", { error, route: "monitoringService.applySafeActions" });
    }
  }

  return actions;
}

// ---------------------------------------------------------------------------
// Persistencia + anti-spam
// ---------------------------------------------------------------------------

async function logHealth(
  prisma: Prisma,
  data: {
    reportType: string;
    status: Severity;
    summary: string;
    metrics?: unknown;
    detectedErrors?: unknown;
    actionsTaken?: unknown;
    recommendations?: string | null;
    dedupeKey?: string | null;
    emailSent: boolean;
  },
) {
  try {
    await prisma.systemHealthLog.create({
      data: {
        reportType: data.reportType,
        status: data.status,
        summary: data.summary.slice(0, 1000),
        metrics: (data.metrics ?? undefined) as never,
        detectedErrors: (data.detectedErrors ?? undefined) as never,
        actionsTaken: (data.actionsTaken ?? undefined) as never,
        recommendations: data.recommendations ?? null,
        dedupeKey: data.dedupeKey ?? null,
        emailSent: data.emailSent,
      },
    });
  } catch (error) {
    logger.error("Unable to write SystemHealthLog.", { error, route: "monitoringService.logHealth" });
  }
}

const fallbackAlertMemory = new Map<string, number>();

async function wasRecentlyAlertedFallback(
  dedupeKey: string,
  skipFallbackDedupe = false,
): Promise<boolean> {
  if (skipFallbackDedupe) return false;
  const safeKey = dedupeKey.replace(/[^a-z0-9:_-]/gi, "_").slice(0, 64) || "default";
  try {
    const permit = await acquireCronRunGuard({
      enabled: true,
      jobName: `monitor-alert-${safeKey}`,
      maxRunsPerDay: 24,
      minIntervalSeconds: DEDUP_WINDOW_MIN * 60,
    });
    if (permit.allowed) return false;
    if (permit.reason === "cooldown" || permit.reason === "budget_exhausted") {
      return true;
    }
  } catch {
    // Continuar con dedupe en memoria para no perder alertas críticas.
  }
  const now = Date.now();
  const expiresAt = fallbackAlertMemory.get(safeKey) ?? 0;
  if (expiresAt > now) return true;
  fallbackAlertMemory.set(safeKey, now + DEDUP_WINDOW_MIN * 60_000);
  return false;
}

// ¿Ya avisamos de este mismo conjunto de problemas dentro de la ventana?
async function wasRecentlyAlerted(
  prisma: Prisma,
  dedupeKey: string,
  dbOk = true,
  skipFallbackDedupe = false,
): Promise<boolean> {
  if (!dbOk) {
    return wasRecentlyAlertedFallback(dedupeKey, skipFallbackDedupe);
  }
  const since = new Date(Date.now() - DEDUP_WINDOW_MIN * 60_000);
  try {
    const existing = await prisma.systemHealthLog.findFirst({
      where: { dedupeKey, emailSent: true, createdAt: { gte: since } },
      select: { id: true },
    });
    return existing !== null;
  } catch {
    return wasRecentlyAlertedFallback(dedupeKey, skipFallbackDedupe);
  }
}

// ---------------------------------------------------------------------------
// Formato de emails
// ---------------------------------------------------------------------------

function esc(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const SEVERITY_LABEL: Record<Severity, string> = {
  ok: "OK",
  warn: "Advertencia",
  fail: "Falla",
  critical: "Crítico",
};

function metricsRows(m: DailyMetrics): [string, string][] {
  return [
    ["Productos totales", String(m.totalProducts)],
    ["Productos activos", String(m.activeProducts)],
    ["Ofertas activas", String(m.activeOffers)],
    ["Productos nuevos (24h)", String(m.productsLast24h)],
    ["Precios actualizados (24h)", String(m.pricesUpdatedLast24h)],
    ["Alertas creadas (24h)", String(m.alertsLast24h)],
    ["Usuarios nuevos (24h)", String(m.newUsersLast24h)],
    ["Clicks afiliados (24h)", String(m.affiliateClicksLast24h)],
    ["Productos sin imagen", String(m.productsWithoutImage)],
    [`Ofertas sin actualizar (+${OFFER_STALE_HOURS}h)`, String(m.stalePricedOffers)],
    ["Promos bancarias activas hoy", String(m.activePromosToday)],
  ];
}

function buildDailyEmail(args: {
  status: Severity;
  snapshots: CheckSnapshots;
  metrics: DailyMetrics;
  issues: Issue[];
  actions: Action[];
  recommendations: string[];
}) {
  const { status, snapshots, metrics, issues, actions, recommendations } = args;
  const rows = metricsRows(metrics);
  const monitorUrl = `${getSiteUrl()}/admin/monitor`;

  const html = `
  <div style="font-family: Arial, sans-serif; color:#0f172a; line-height:1.5; max-width:640px;">
    <h1 style="font-size:20px; margin:0 0 4px;">PrecioRadar · Reporte diario</h1>
    <p style="margin:0 0 4px; color:#64748b;">${esc(new Date().toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" }))} (ART)</p>
    <p style="margin:0 0 16px;"><a href="${monitorUrl}" style="color:#4f46e5; font-weight:600;">Ver el monitor del bot online →</a></p>

    <h2 style="font-size:15px; margin:16px 0 8px;">Resumen general</h2>
    <p style="margin:0 0 8px;">Estado: <strong>${SEVERITY_LABEL[status]}</strong></p>
    <ul style="margin:0 0 8px; padding-left:18px;">
      <li>Web: ${snapshots.web.ok ? "OK" : `caída (${snapshots.web.httpStatus ?? "s/r"})`}</li>
      <li>Base de datos: ${snapshots.db.ok ? `OK (${snapshots.db.latencyMs} ms)` : "sin conexión"}</li>
      <li>Sitemap: ${snapshots.sitemap.ok ? `OK (${snapshots.sitemap.urlCount ?? "?"} urls)` : `caído (${snapshots.sitemap.httpStatus ?? "s/r"})`}</li>
    </ul>

    <h2 style="font-size:15px; margin:16px 0 8px;">Métricas del día</h2>
    <table style="border-collapse:collapse; width:100%;">
      ${rows
        .map(
          ([label, value]) =>
            `<tr><td style="padding:4px 0; color:#475569;">${esc(label)}</td><td style="padding:4px 0; text-align:right; font-weight:700;">${esc(value)}</td></tr>`,
        )
        .join("")}
    </table>

    <h2 style="font-size:15px; margin:16px 0 8px;">Errores detectados</h2>
    ${
      issues.length === 0
        ? `<p style="margin:0; color:#16a34a;">Sin problemas detectados.</p>`
        : `<ul style="margin:0; padding-left:18px;">${issues
            .map((i) => `<li><strong>[${SEVERITY_LABEL[i.severity]}]</strong> ${esc(i.title)} — ${esc(i.detail)}</li>`)
            .join("")}</ul>`
    }
    ${
      metrics.topErrorProviders.length > 0
        ? `<p style="margin:8px 0 0; color:#64748b;">Proveedores con más errores (24h): ${metrics.topErrorProviders
            .map((p) => `${esc(p.provider)} (${p.errors})`)
            .join(", ")}</p>`
        : ""
    }

    <h2 style="font-size:15px; margin:16px 0 8px;">Acciones automáticas</h2>
    ${
      actions.length === 0
        ? `<p style="margin:0; color:#64748b;">Ninguna.</p>`
        : `<ul style="margin:0; padding-left:18px;">${actions
            .map((a) => `<li>${esc(a.type)} · ${esc(a.target)} — ${esc(a.detail)}</li>`)
            .join("")}</ul>`
    }

    <h2 style="font-size:15px; margin:16px 0 8px;">Recomendaciones</h2>
    ${
      recommendations.length === 0
        ? `<p style="margin:0; color:#64748b;">Sin acciones manuales pendientes.</p>`
        : `<ul style="margin:0; padding-left:18px;">${recommendations.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>`
    }
  </div>`;

  const text = [
    "PrecioRadar · Reporte diario",
    new Date().toISOString(),
    `Monitor online: ${monitorUrl}`,
    "",
    `Estado general: ${SEVERITY_LABEL[status]}`,
    `Web: ${snapshots.web.ok ? "OK" : "CAÍDA"} | DB: ${snapshots.db.ok ? "OK" : "SIN CONEXIÓN"} | Sitemap: ${snapshots.sitemap.ok ? "OK" : "CAÍDO"}`,
    "",
    "Métricas:",
    ...rows.map(([label, value]) => `- ${label}: ${value}`),
    "",
    "Errores:",
    ...(issues.length ? issues.map((i) => `- [${i.severity}] ${i.title}: ${i.detail}`) : ["- Sin problemas."]),
    "",
    "Acciones automáticas:",
    ...(actions.length ? actions.map((a) => `- ${a.type} ${a.target}: ${a.detail}`) : ["- Ninguna."]),
    "",
    "Recomendaciones:",
    ...(recommendations.length ? recommendations.map((r) => `- ${r}`) : ["- Sin pendientes."]),
  ].join("\n");

  return { html, text };
}

function buildAlertEmail(args: { status: Severity; issues: Issue[]; actions: Action[]; when: Date }) {
  const { status, issues, actions, when } = args;
  const areas = Array.from(new Set(issues.map((i) => i.area))).join(", ");
  const recs = buildRecommendations(issues);

  const html = `
  <div style="font-family: Arial, sans-serif; color:#0f172a; line-height:1.5; max-width:640px;">
    <h1 style="font-size:19px; margin:0 0 8px; color:#b91c1c;">⚠ PrecioRadar · Alerta ${SEVERITY_LABEL[status]}</h1>
    <p style="margin:0 0 4px;"><strong>Qué pasó:</strong></p>
    <ul style="margin:0 0 8px; padding-left:18px;">
      ${issues.map((i) => `<li>${esc(i.title)} — ${esc(i.detail)}</li>`).join("")}
    </ul>
    <p style="margin:0 0 4px;"><strong>Cuándo:</strong> ${esc(when.toLocaleString("es-AR"))}</p>
    <p style="margin:0 0 4px;"><strong>Qué afecta:</strong> ${esc(areas)}</p>
    <p style="margin:0 0 4px;"><strong>Gravedad:</strong> ${SEVERITY_LABEL[status]}</p>
    <p style="margin:8px 0 4px;"><strong>Acción automática del sistema:</strong></p>
    ${
      actions.length
        ? `<ul style="margin:0 0 8px; padding-left:18px;">${actions.map((a) => `<li>${esc(a.detail)}</li>`).join("")}</ul>`
        : `<p style="margin:0 0 8px; color:#64748b;">Ninguna (solo reporte).</p>`
    }
    <p style="margin:0 0 4px;"><strong>Qué revisar:</strong></p>
    <ul style="margin:0; padding-left:18px;">${recs.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
  </div>`;

  const text = [
    `PrecioRadar · ALERTA ${SEVERITY_LABEL[status]}`,
    "",
    "Qué pasó:",
    ...issues.map((i) => `- ${i.title}: ${i.detail}`),
    "",
    `Cuándo: ${when.toISOString()}`,
    `Qué afecta: ${areas}`,
    `Gravedad: ${SEVERITY_LABEL[status]}`,
    "",
    "Acción automática:",
    ...(actions.length ? actions.map((a) => `- ${a.detail}`) : ["- Ninguna."]),
    "",
    "Qué revisar:",
    ...recs.map((r) => `- ${r}`),
  ].join("\n");

  return { html, text };
}

function buildRecommendations(issues: Issue[]): string[] {
  const recs = new Set<string>();
  for (const issue of issues) {
    switch (issue.key) {
      case "db_saturated":
        recs.add("Revisar el pooler de Supabase (usar transaction pooler 6543) y DATABASE_POOL_MAX.");
        break;
      case "db_down":
        recs.add("Verificar credenciales y estado del proyecto Supabase.");
        break;
      case "web_down":
        recs.add("Revisar el último deploy en Vercel y los logs de runtime.");
        break;
      case "sitemap_down":
        recs.add("Revisar la generación del sitemap y el build.");
        break;
      case "cron_failing":
        recs.add("Revisar logs del cron refresh-prices y la conexión a la DB.");
        break;
      case "prices_stale":
      case "prices_never_updated":
        recs.add("Confirmar que el cron de precios esté corriendo en GitHub Actions / cron-job.org / Vercel.");
        break;
      case "refresh_delayed":
        recs.add("Revisar GitHub Actions (Scheduled Automation): si el schedule horario se retrasa, habilitar respaldo en cron-job.org con &maxMs=22000.");
        break;
      case "refresh_no_progress":
        recs.add("Revisar ProviderLog: refresh-prices corre pero no logra actualizar ofertas (posible bloqueo masivo o error de red).");
        break;
      case "scrapejob_stuck":
        recs.add("Revisar el ScrapeJob trabado; puede haber timeout de provider o DB.");
        break;
      case "no_bank_promos":
        recs.add("Cargá o activá promos bancarias en /admin/promos para que /promos-hoy no quede vacía.");
        break;
      case "history_stale":
        recs.add("Revisar GitHub Actions / cron-job.org para /api/internal/refresh-prices y los errores de proveedores.");
        break;
      case "catalog_growth_stalled":
        recs.add("Revisar /api/internal/discovery?action=stats, las búsquedas recientes y que DISCOVERY_QUEUE_ENABLED esté activo si corresponde.");
        break;
      case "discovery_queue_stalled":
        recs.add("Verificar que el scheduler (GitHub Actions / cron-job.org) esté llamando a /api/internal/discovery?action=both con CRON_SECRET.");
        break;
      case "offers_starved":
        recs.add("Aumentar la frecuencia de refresh-prices o REFRESH_BATCH_LIMIT (ver docs/automatizacion-y-crons.md).");
        break;
      default:
        if (issue.key.startsWith("provider_403:")) {
          recs.add(`Verificar la API del proveedor ${issue.providerSlug}; el monitor lo bloqueó temporalmente.`);
        } else if (issue.key === "provider_errors") {
          recs.add("Revisar ProviderLog: posible cambio de API o bloqueo de un proveedor.");
        }
    }
  }
  if (recs.size === 0) recs.add("Sin acciones manuales urgentes.");
  return Array.from(recs);
}

// ---------------------------------------------------------------------------
// Entradas públicas
// ---------------------------------------------------------------------------

export type MonitoringResult = {
  status: Severity | "database_unavailable" | "error";
  emailStatus?: string;
  emailError?: string;
  issues?: number;
  actions?: number;
  suppressed?: boolean;
};

export async function runDailyReport(deps?: MonitoringDependencies): Promise<MonitoringResult> {
  const prisma = deps && "prisma" in deps ? (deps.prisma ?? null) : getPrismaClient();
  const sendEmail = deps?.sendEmail ?? sendSystemEmail;

  if (!prisma) {
    const suppressed = await wasRecentlyAlertedFallback("daily_report_db_down", deps?.skipFallbackDedupe);
    let emailStatus = "suppressed";
    let emailError: string | undefined;
    if (!suppressed) {
      const issue: Issue = {
        key: "db_down",
        area: "database",
        severity: "critical",
        title: "Reporte diario fallido: base de datos no configurada / sin conexión",
        detail: "getPrismaClient() devolvió null o falta DATABASE_URL.",
      };
      const { html, text } = buildAlertEmail({ status: "critical", issues: [issue], actions: [], when: new Date() });
      const email = await sendEmail({
        subject: "PrecioRadar · Reporte diario [DB SIN CONEXIÓN]",
        html,
        text,
      }).catch((err) => ({ status: "failed" as const, error: err instanceof Error ? err.message : String(err) }));
      emailStatus = email.status;
      if (email.status === "failed") emailError = email.error;
    }
    return { status: "database_unavailable", emailStatus, emailError, suppressed, issues: 1 };
  }

  try {
    const { issues, snapshots } = await runChecks(prisma, deps);
    if (!snapshots.db.ok) {
      const suppressed = await wasRecentlyAlertedFallback("daily_report_db_down", deps?.skipFallbackDedupe);
      let emailStatus = "suppressed";
      let emailError: string | undefined;
      if (!suppressed) {
        const { html, text } = buildAlertEmail({
          status: "critical",
          issues,
          actions: [],
          when: new Date(),
        });
        const email = await sendEmail({
          subject: "PrecioRadar · Reporte diario [DB SIN CONEXIÓN]",
          html,
          text,
        }).catch((err) => ({ status: "failed" as const, error: err instanceof Error ? err.message : String(err) }));
        emailStatus = email.status;
        if (email.status === "failed") emailError = email.error;
      }
      return {
        status: "database_unavailable",
        emailStatus,
        emailError,
        issues: issues.length,
        suppressed,
      };
    }

    const metrics = await collectDailyMetrics(prisma);

    // Aviso (solo en el reporte diario, no es crítico): no hay promos para hoy.
    if (metrics.activePromosToday === 0) {
      issues.push({
        key: "no_bank_promos",
        area: "promos",
        severity: "warn",
        title: "Sin promos bancarias activas hoy",
        detail: "La página /promos-hoy no muestra ninguna promo para la fecha de hoy.",
      });
    }

    const actions = await applySafeActions(prisma, issues);
    const status = maxSeverity(issues.map((i) => i.severity));
    const recommendations = issues.length ? buildRecommendations(issues) : [];

    const { html, text } = buildDailyEmail({ status, snapshots, metrics, issues, actions, recommendations });
    const email = await sendEmail({
      subject: `PrecioRadar · Reporte diario [${SEVERITY_LABEL[status]}]`,
      html,
      text,
    });

    await logHealth(prisma, {
      reportType: "daily",
      status,
      summary: `Reporte diario (${SEVERITY_LABEL[status]}): ${issues.length} problemas, ${actions.length} acciones.`,
      metrics: metrics as unknown,
      detectedErrors: issues,
      actionsTaken: actions,
      recommendations: recommendations.join(" | ") || null,
      emailSent: email.status === "sent",
    });

    if (email.status === "failed") {
      logger.error("Daily report email failed.", { error: email.error, route: "monitoringService.runDailyReport" });
    }

    return {
      status,
      emailStatus: email.status,
      emailError: email.status === "failed" ? email.error : undefined,
      issues: issues.length,
      actions: actions.length,
    };
  } catch (error) {
    logger.error("Daily report failed.", { error, route: "monitoringService.runDailyReport" });
    const suppressed = await wasRecentlyAlertedFallback("daily_report_error", deps?.skipFallbackDedupe);
    let emailStatus = "suppressed";
    let emailError: string | undefined;
    if (!suppressed) {
      const issue: Issue = {
        key: "daily_report_error",
        area: "cron",
        severity: "critical",
        title: "Error inesperado al generar el reporte diario",
        detail: (error instanceof Error ? error.message : String(error)).slice(0, 300),
      };
      const { html, text } = buildAlertEmail({ status: "critical", issues: [issue], actions: [], when: new Date() });
      const email = await sendEmail({
        subject: "PrecioRadar · Reporte diario [FALLIDO]",
        html,
        text,
      }).catch((err) => ({ status: "failed" as const, error: err instanceof Error ? err.message : String(err) }));
      emailStatus = email.status;
      if (email.status === "failed") emailError = email.error;
    }
    return { status: "error", emailStatus, emailError, suppressed };
  }
}

export async function runHealthWatch(deps?: MonitoringDependencies): Promise<MonitoringResult> {
  const prisma = deps && "prisma" in deps ? (deps.prisma ?? null) : getPrismaClient();
  const sendEmail = deps?.sendEmail ?? sendSystemEmail;

  if (!prisma) {
    const suppressed = await wasRecentlyAlertedFallback("db_down", deps?.skipFallbackDedupe);
    let emailStatus = "suppressed";
    let emailError: string | undefined;
    if (!suppressed) {
      const when = new Date();
      const issue: Issue = {
        key: "db_down",
        area: "database",
        severity: "critical",
        title: "Base de datos no configurada / sin conexión",
        detail: "getPrismaClient() devolvió null o falta DATABASE_URL.",
      };
      const { html, text } = buildAlertEmail({ status: "critical", issues: [issue], actions: [], when });
      const email = await sendEmail({
        subject: "PrecioRadar · ALERTA Crítico (DB)",
        html,
        text,
      }).catch((err) => ({ status: "failed" as const, error: err instanceof Error ? err.message : String(err) }));
      emailStatus = email.status;
      if (email.status === "failed") emailError = email.error;
    }
    return { status: "database_unavailable", emailStatus, emailError, suppressed, issues: 1 };
  }

  try {
    const { issues, snapshots } = await runChecks(prisma, deps);
    const dbOk = snapshots.db.ok;
    const critical = issues.filter((i) => SEVERITY_ORDER[i.severity] >= SEVERITY_ORDER.fail);

    // Acciones seguras solo si la base está accesible.
    const actions = dbOk ? await applySafeActions(prisma, issues) : [];

    if (critical.length === 0) {
      if (dbOk) {
        await logHealth(prisma, {
          reportType: "health-watch",
          status: maxSeverity(issues.map((i) => i.severity)),
          summary: `Health-watch OK: ${issues.length} avisos menores, ${actions.length} acciones.`,
          detectedErrors: issues,
          actionsTaken: actions,
          emailSent: false,
        });
      }
      return { status: maxSeverity(issues.map((i) => i.severity)) || "ok", issues: issues.length, actions: actions.length };
    }

    const status = maxSeverity(critical.map((i) => i.severity));
    const dedupeKey = critical.map((i) => i.key).sort().join("|");
    const alreadyAlerted = await wasRecentlyAlerted(prisma, dedupeKey, dbOk, deps?.skipFallbackDedupe);

    let emailStatus = "suppressed";
    let emailError: string | undefined;
    if (!alreadyAlerted) {
      const { html, text } = buildAlertEmail({ status, issues: critical, actions, when: new Date() });
      const email = await sendEmail({
        subject: `PrecioRadar · ALERTA ${SEVERITY_LABEL[status]}`,
        html,
        text,
      }).catch((err) => ({ status: "failed" as const, error: err instanceof Error ? err.message : String(err) }));
      emailStatus = email.status;
      if (email.status === "failed") {
        emailError = email.error;
        logger.error("Critical alert email failed.", { error: email.error, route: "monitoringService.runHealthWatch" });
      }
    }

    if (dbOk) {
      await logHealth(prisma, {
        reportType: "exception",
        status,
        summary: `Excepción ${SEVERITY_LABEL[status]}: ${critical.map((i) => i.title).join("; ")}`.slice(0, 1000),
        detectedErrors: critical,
        actionsTaken: actions,
        recommendations: buildRecommendations(critical).join(" | "),
        dedupeKey,
        emailSent: emailStatus === "sent",
      });
    }

    return {
      status: dbOk ? status : "database_unavailable",
      emailStatus,
      emailError,
      issues: critical.length,
      actions: actions.length,
      suppressed: alreadyAlerted,
    };
  } catch (error) {
    logger.error("Health watch failed.", { error, route: "monitoringService.runHealthWatch" });
    const suppressed = await wasRecentlyAlertedFallback("health_watch_error", deps?.skipFallbackDedupe);
    let emailStatus = "suppressed";
    let emailError: string | undefined;
    if (!suppressed) {
      const issue: Issue = {
        key: "health_watch_error",
        area: "cron",
        severity: "critical",
        title: "Error inesperado en health-watch",
        detail: (error instanceof Error ? error.message : String(error)).slice(0, 300),
      };
      const { html, text } = buildAlertEmail({ status: "critical", issues: [issue], actions: [], when: new Date() });
      const email = await sendEmail({
        subject: "PrecioRadar · ALERTA Crítico (health-watch)",
        html,
        text,
      }).catch((err) => ({ status: "failed" as const, error: err instanceof Error ? err.message : String(err) }));
      emailStatus = email.status;
      if (email.status === "failed") emailError = email.error;
    }
    return { status: "error", emailStatus, emailError, suppressed };
  }
}
