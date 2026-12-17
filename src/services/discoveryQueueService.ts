import type { Prisma } from "@/generated/prisma/client";
import { acquireCronRunGuard } from "@/lib/cronRunGuard";
import { logger } from "@/lib/logger";
import { getPrismaClient } from "@/lib/prisma";
import { publicTerms } from "@/lib/searchTerms";
import { isFoodProduct } from "@/data/categories";
import { getRelevantEvents, normalizeEventText } from "@/data/commercialEvents";
import {
  catalogApiProviders,
  providerByStoreSlug,
  registryBySlug,
  storeRegistry,
} from "@/providers/stores";
import { getCommercialEventOverrides } from "@/services/commercialEventSyncService";
import { persistSearchResults } from "@/services/priceSnapshotService";
import { searchProducts } from "@/services/searchService";

export type DiscoveryJobType =
  | "search_query"
  | "enrich_single_store"
  | "retry_zero_results"
  | "catalog_crawl"
  | "recover_store";

const STALE_LOCK_MS = 10 * 60_000;

export async function enqueueDiscoveryJob(input: {
  jobType: DiscoveryJobType;
  dedupeKey: string;
  payload: Record<string, unknown>;
  providerSlug?: string | null;
  priority?: number;
  runAfter?: Date;
  maxAttempts?: number;
  /** No re-encolar si ya terminó (o falló/murió) desde esta fecha. */
  skipIfCompletedSince?: Date;
}) {
  const prisma = getPrismaClient();
  if (!prisma) return { ok: false as const, reason: "database_unavailable" };
  try {
    const existing = await prisma.discoveryJob.findUnique({
      where: { dedupeKey: input.dedupeKey },
      select: { id: true, status: true, updatedAt: true },
    });
    if (existing && (existing.status === "pending" || existing.status === "running")) {
      return { ok: true as const, id: existing.id, deduplicated: true };
    }
    if (
      existing &&
      input.skipIfCompletedSince &&
      existing.updatedAt >= input.skipIfCompletedSince &&
      (existing.status === "done" ||
        existing.status === "completed" ||
        existing.status === "failed" ||
        existing.status === "dead")
    ) {
      return { ok: true as const, id: existing.id, deduplicated: true };
    }
    const job = await prisma.discoveryJob.upsert({
      where: { dedupeKey: input.dedupeKey },
      create: {
        jobType: input.jobType,
        dedupeKey: input.dedupeKey,
        payload: input.payload as Prisma.InputJsonValue,
        providerSlug: input.providerSlug ?? null,
        priority: input.priority ?? 50,
        runAfter: input.runAfter ?? new Date(),
        maxAttempts: input.maxAttempts ?? 3,
      },
      update: {
        status: "pending",
        attempts: 0,
        payload: input.payload as Prisma.InputJsonValue,
        priority: input.priority ?? 50,
        runAfter: input.runAfter ?? new Date(),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
      select: { id: true },
    });
    return { ok: true as const, id: job.id, deduplicated: false };
  } catch (error) {
    logger.warn("Unable to enqueue discovery job.", { error });
    return { ok: false as const, reason: "error" };
  }
}

export async function recoverStaleLocks(now = new Date()): Promise<number> {
  const prisma = getPrismaClient();
  if (!prisma) return 0;
  const cutoff = new Date(now.getTime() - STALE_LOCK_MS);
  try {
    const stuck = await prisma.discoveryJob.findMany({
      where: { status: "running", lockedAt: { lt: cutoff } },
      select: { id: true, attempts: true, maxAttempts: true },
      take: 50,
    });
    for (const job of stuck) {
      const dead = job.attempts >= job.maxAttempts;
      await prisma.discoveryJob.update({
        where: { id: job.id },
        data: {
          status: dead ? "dead" : "pending",
          lockedAt: null,
          lockedBy: null,
          lastError: "Lock vencido; recuperado automáticamente.",
          runAfter: dead ? undefined : new Date(now.getTime() + 15 * 60_000),
        },
      });
    }
    return stuck.length;
  } catch {
    return 0;
  }
}

/**
 * Siembra jobs prioritarios en `DiscoveryJob`:
 * 1) Productos con 1 sola tienda (priorizando más buscados).
 * 1b) Búsquedas curadas de eventos comerciales activos o próximos (≤ 21 días) con poca cobertura.
 * 2) Búsquedas recientes sin resultados.
 * 3) Páginas rotativas de catálogo público (VTEX / WooCommerce / Shopify).
 * 4) Recuperación de tiendas con `blockedUntil` vencido.
 */
export async function seedDiscoveryJobs(opts?: {
  now?: Date;
  maxSingleStore?: number;
  maxEventQueries?: number;
  maxZeroResult?: number;
  maxCrawlPages?: number;
}) {
  const prisma = getPrismaClient();
  if (!prisma) {
    return { status: "database_unavailable" as const, enqueued: 0, byType: {} as Record<string, number> };
  }
  const now = opts?.now ?? new Date();
  const dayStart = startOfUtcDay(now);
  const since24h = new Date(now.getTime() - 24 * 3_600_000);
  const byType: Record<string, number> = {};
  let enqueued = 0;

  const add = async (params: Parameters<typeof enqueueDiscoveryJob>[0]) => {
    const res = await enqueueDiscoveryJob(params);
    if (res.ok && !res.deduplicated) {
      enqueued += 1;
      byType[params.jobType] = (byType[params.jobType] ?? 0) + 1;
    }
  };

  // 1) Productos con exactamente 1 tienda disponible que necesitan enriquecimiento.
  const singleStore = await prisma.$queryRaw<Array<{ slug: string; name: string; ean: string | null }>>`
    SELECT p.slug, p.name, p.ean
    FROM "Product" p
    JOIN "ProductOffer" o ON o."productId" = p.id
    WHERE p."isDemo" = false
      AND p."deletedAt" IS NULL
      AND o."isDemo" = false
      AND o.available = true
      AND (p."nextDiscoveryAt" IS NULL OR p."nextDiscoveryAt" <= ${now})
    GROUP BY p.id, p.slug, p.name, p.ean, p."searchHits", p."updatedAt"
    HAVING COUNT(DISTINCT o."storeId") = 1
    ORDER BY p."searchHits" DESC, p."updatedAt" ASC
    LIMIT ${opts?.maxSingleStore ?? 20}
  `.catch(() => []);

  for (const row of singleStore) {
    const query = row.ean || publicTerms(row.name);
    if (!query) continue;
    await add({
      jobType: "enrich_single_store",
      dedupeKey: `enrich:${row.slug}`,
      payload: { slug: row.slug, query },
      priority: 80,
      skipIfCompletedSince: since24h,
    });
  }

  // 1b) Búsquedas previas a eventos comerciales (activos o dentro de 21 días) sin suficiente cobertura.
  // Reutiliza los overrides cacheados (cero requests HTTP externos) y respeta el presupuesto diario.
  const maxEventQueries = Math.max(0, opts?.maxEventQueries ?? 6);
  if (maxEventQueries > 0) {
    const overrides = await getCommercialEventOverrides().catch(() => ({}));
    const upcomingEvents = getRelevantEvents(now, 21, overrides);
    const seenEventQueries = new Set<string>();
    const since7d = new Date(now.getTime() - 7 * 86_400_000);
    let queuedEventQueries = 0;

    for (const event of upcomingEvents) {
      if (queuedEventQueries >= maxEventQueries) break;
      for (const rawQuery of event.discoveryQueries) {
        if (queuedEventQueries >= maxEventQueries) break;
        const q = publicTerms(rawQuery);
        if (!q || q.length < 3 || seenEventQueries.has(q)) continue;
        seenEventQueries.add(q);
        const tokens = normalizeEventText(q)
          .split(" ")
          .filter((token) => token.length >= 2)
          .slice(0, 5);
        if (tokens.length === 0) continue;

        const existingCount = await prisma.product
          .count({
            where: {
              isDemo: false,
              deletedAt: null,
              offers: { some: { isDemo: false, available: true, price: { gt: 0 } } },
              AND: tokens.map((token) => ({ normalizedName: { contains: token } })),
            },
          })
          .catch(() => 0);

        if (existingCount >= 2) continue;

        const res = await enqueueDiscoveryJob({
          jobType: "search_query",
          dedupeKey: `event:${event.slug}:${q}`,
          payload: { query: q, eventSlug: event.slug },
          priority: 75,
          skipIfCompletedSince: since7d,
        });
        if (res.ok) {
          queuedEventQueries += 1;
          if (!res.deduplicated) {
            enqueued += 1;
            byType.search_query = (byType.search_query ?? 0) + 1;
          }
        }
      }
    }
  }

  // 2) Búsquedas sin resultados en los últimos 7 días.
  const zeroRows = await prisma.searchLog
    .groupBy({
      by: ["normalizedQuery"],
      where: {
        normalizedQuery: { not: null },
        resultsCount: 0,
        createdAt: { gte: new Date(now.getTime() - 7 * 86_400_000) },
      },
      _count: { _all: true },
      orderBy: { _count: { normalizedQuery: "desc" } },
      take: opts?.maxZeroResult ?? 12,
    })
    .catch(() => []);

  for (const row of zeroRows) {
    const q = row.normalizedQuery;
    if (!q || q.length < 3) continue;
    await add({
      jobType: "retry_zero_results",
      dedupeKey: `retry_zero:${q}`,
      payload: { query: q },
      priority: 70,
      skipIfCompletedSince: since24h,
    });
  }

  // 3) Crawl paginado de catálogos públicos permitidos (rotación diaria por página).
  const crawlable = storeRegistry.filter(
    (entry) =>
      entry.status === "active" &&
      entry.supportsCatalogCrawl &&
      (entry.platform === "vtex" || entry.platform === "woocommerce" || entry.platform === "shopify") &&
      catalogApiProviders.some((p) => p.name === entry.slug && !p.blocked),
  );
  const dayIndex = Math.floor(now.getTime() / 86_400_000);
  const pageSlot = (dayIndex % 40) + 1;
  const maxCrawl = opts?.maxCrawlPages ?? 20;
  const startStore = (dayIndex * maxCrawl) % Math.max(crawlable.length, 1);
  for (let i = 0; i < Math.min(maxCrawl, crawlable.length); i += 1) {
    const entry = crawlable[(startStore + i) % crawlable.length];
    await add({
      jobType: "catalog_crawl",
      dedupeKey: `crawl:${entry.slug}:p${pageSlot}`,
      payload: { storeSlug: entry.slug, page: pageSlot, pageSize: 24 },
      providerSlug: entry.slug,
      priority: entry.tier === "core" ? 50 : 35,
      skipIfCompletedSince: dayStart,
    });
  }

  // 4) Recuperación de tiendas temporalmente bloqueadas cuyo plazo ya venció.
  const expiredBlocked = await prisma.store
    .findMany({
      where: {
        active: true,
        isDemo: false,
        deletedAt: null,
        blockedUntil: { lte: now },
      },
      select: { id: true, slug: true },
      take: 10,
    })
    .catch(() => []);

  for (const store of expiredBlocked) {
    await add({
      jobType: "recover_store",
      dedupeKey: `recover:${store.slug}:${dayIndex}`,
      payload: { storeId: store.id, storeSlug: store.slug },
      providerSlug: store.slug,
      priority: 60,
      skipIfCompletedSince: dayStart,
    });
  }

  return { status: "ok" as const, enqueued, byType };
}

async function executeJob(job: {
  id: string;
  jobType: string;
  payload: unknown;
  providerSlug: string | null;
}) {
  const prisma = getPrismaClient();
  const payload = (job.payload && typeof job.payload === "object"
    ? job.payload
    : {}) as Record<string, unknown>;

  if (job.jobType === "catalog_crawl") {
    const storeSlug = String(payload.storeSlug ?? job.providerSlug ?? "");
    const page = Number(payload.page ?? 1);
    const pageSize = Math.min(36, Math.max(10, Number(payload.pageSize ?? 24)));
    const provider = providerByStoreSlug.get(storeSlug);
    if (!provider || provider.blocked || !provider.listCatalogPage) {
      return { discovered: 0, note: "provider_unavailable" };
    }
    const items = await provider.listCatalogPage({ page, pageSize });
    const eligible = items.filter(
      (item) =>
        item.available &&
        item.price >= 1000 &&
        item.currency === "ARS" &&
        !isFoodProduct(item.name),
    );
    if (eligible.length > 0) {
      await persistSearchResults(eligible.slice(0, 24));
    }
    return { discovered: eligible.length };
  }

  if (
    job.jobType === "search_query" ||
    job.jobType === "retry_zero_results" ||
    job.jobType === "enrich_single_store"
  ) {
    const query = String(payload.query ?? "").trim();
    if (!query) return { discovered: 0, note: "empty_query" };
    const result = await searchProducts(query, { scope: "core" });
    if (job.jobType === "enrich_single_store" && prisma && typeof payload.slug === "string") {
      await prisma.product
        .updateMany({
          where: { slug: payload.slug },
          data: { nextDiscoveryAt: new Date(Date.now() + 7 * 86_400_000) },
        })
        .catch(() => null);
    }
    return { discovered: result.total };
  }

  if (job.jobType === "recover_store" && prisma) {
    const storeId = String(payload.storeId ?? "");
    const storeSlug = String(payload.storeSlug ?? "");
    const provider = providerByStoreSlug.get(storeSlug);
    if (!provider || provider.blocked) return { discovered: 0, note: "still_blocked" };
    const probe = provider.listCatalogPage
      ? await provider.listCatalogPage({ page: 1, pageSize: 2 }).catch(() => [])
      : await provider.searchProducts("samsung").catch(() => []);
    if (probe.length > 0 && storeId) {
      await prisma.store.update({
        where: { id: storeId },
        data: { blockedUntil: null, blockReason: null },
      });
      return { discovered: probe.length, note: "recovered" };
    }
    if (storeId) {
      await prisma.store.update({
        where: { id: storeId },
        data: { blockedUntil: new Date(Date.now() + 12 * 3_600_000) },
      });
    }
    return { discovered: 0, note: "extended_block" };
  }

  return { discovered: 0, note: "unknown_job_type" };
}

const DEFAULT_DISCOVERY_DAILY_BUDGET = 20;

export function getDiscoveryDailyBudget(): number {
  const parsed = Number(process.env.DISCOVERY_DAILY_BUDGET ?? "");
  if (Number.isFinite(parsed) && parsed >= 1) return Math.min(500, Math.floor(parsed));
  return DEFAULT_DISCOVERY_DAILY_BUDGET;
}

function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export async function processDiscoveryQueue(opts?: {
  maxJobs?: number;
  maxDurationMs?: number;
  workerId?: string;
  bypassKillSwitch?: boolean;
}) {
  const prisma = getPrismaClient();
  if (!prisma) {
    return { status: "database_unavailable" as const, processed: 0, succeeded: 0, failed: 0, discovered: 0, recoveredLocks: 0 };
  }

  if (!opts?.bypassKillSwitch && process.env.DISCOVERY_QUEUE_ENABLED !== "true") {
    return { status: "disabled" as const, processed: 0, succeeded: 0, failed: 0, discovered: 0, recoveredLocks: 0 };
  }

  const dailyBudget = getDiscoveryDailyBudget();
  const now = new Date();
  const dayStart = startOfUtcDay(now);
  let remainingBudget = dailyBudget;

  if (!opts?.bypassKillSwitch) {
    const executedToday = await prisma.discoveryJob.count({
      where: {
        updatedAt: { gte: dayStart },
        status: { in: ["done", "completed", "failed", "dead", "running"] },
      },
    });
    remainingBudget = Math.max(0, dailyBudget - executedToday);
    if (remainingBudget === 0) {
      return {
        status: "skipped" as const,
        reason: "daily_task_budget_exhausted",
        dailyBudget,
        executedToday,
        remainingToday: 0,
        processed: 0,
        succeeded: 0,
        failed: 0,
        discovered: 0,
        recoveredLocks: 0,
      };
    }

    const permit = await acquireCronRunGuard({
      enabled: true,
      jobName: "discovery-queue",
      maxRunsPerDay: dailyBudget,
      minIntervalSeconds: 30,
    });
    if (!permit.allowed) {
      return { status: "skipped" as const, reason: permit.reason, dailyBudget, executedToday, remainingToday: remainingBudget, processed: 0, succeeded: 0, failed: 0, discovered: 0, recoveredLocks: 0 };
    }
  }

  const recoveredLocks = await recoverStaleLocks(now);
  const requestedMax = Math.min(25, Math.max(1, opts?.maxJobs ?? 10));
  const maxJobs = opts?.bypassKillSwitch ? requestedMax : Math.min(requestedMax, remainingBudget);
  const deadline = Date.now() + (opts?.maxDurationMs ?? 45_000);
  const workerId = opts?.workerId ?? `worker-${Date.now()}`;

  const candidates = await prisma.discoveryJob.findMany({
    where: {
      status: { in: ["pending", "failed"] },
      runAfter: { lte: now },
    },
    orderBy: [{ priority: "desc" }, { runAfter: "asc" }, { createdAt: "asc" }],
    take: maxJobs * 2,
  });

  const providerLastUsed = new Map<string, number>();
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let discovered = 0;

  for (const job of candidates) {
    if (processed >= maxJobs || Date.now() >= deadline) break;

    if (job.providerSlug) {
      const reg = registryBySlug.get(job.providerSlug);
      const minGapMs = (reg?.crawlDelaySeconds ?? 1) * 1000;
      const last = providerLastUsed.get(job.providerSlug) ?? 0;
      if (Date.now() - last < minGapMs) continue;
      providerLastUsed.set(job.providerSlug, Date.now());
    }

    // Lock optimista atómico.
    const claimed = await prisma.discoveryJob.updateMany({
      where: { id: job.id, status: { in: ["pending", "failed"] } },
      data: {
        status: "running",
        lockedAt: new Date(),
        lockedBy: workerId,
        attempts: { increment: 1 },
      },
    });
    if (claimed.count === 0) continue;

    processed += 1;
    try {
      const outcome = await executeJob(job);
      discovered += outcome.discovered;
      succeeded += 1;
      await prisma.discoveryJob.update({
        where: { id: job.id },
        data: { status: "done", lockedAt: null, lockedBy: null, lastError: null },
      });
    } catch (error) {
      failed += 1;
      const nextAttempts = job.attempts + 1;
      const dead = nextAttempts >= job.maxAttempts;
      const backoffMs = 15 * 60_000 * 2 ** Math.min(nextAttempts - 1, 5);
      await prisma.discoveryJob.update({
        where: { id: job.id },
        data: {
          status: dead ? "dead" : "failed",
          lockedAt: null,
          lockedBy: null,
          lastError: (error instanceof Error ? error.message : String(error)).slice(0, 400),
          runAfter: dead ? new Date() : new Date(Date.now() + backoffMs),
        },
      });
    }
  }

  return { status: "ok" as const, processed, succeeded, failed, discovered, recoveredLocks };
}

export async function getDiscoveryQueueStats() {
  const prisma = getPrismaClient();
  const dailyBudget = getDiscoveryDailyBudget();
  if (!prisma) return null;
  try {
    const dayStart = startOfUtcDay(new Date());
    const [byStatus, byType, todayByStatus] = await Promise.all([
      prisma.discoveryJob.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.discoveryJob.groupBy({
        by: ["jobType"],
        where: { status: { in: ["pending", "running", "failed"] } },
        _count: { _all: true },
      }),
      prisma.discoveryJob.groupBy({
        by: ["status"],
        where: { updatedAt: { gte: dayStart }, status: { in: ["done", "completed", "failed", "dead", "running"] } },
        _count: { _all: true },
      }),
    ]);
    const todayMap = Object.fromEntries(todayByStatus.map((r) => [r.status, r._count._all]));
    const completedToday = (todayMap.done ?? 0) + (todayMap.completed ?? 0);
    const failedToday = (todayMap.failed ?? 0) + (todayMap.dead ?? 0);
    const executedToday = completedToday + failedToday + (todayMap.running ?? 0);
    return {
      byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])),
      pendingByType: Object.fromEntries(byType.map((r) => [r.jobType, r._count._all])),
      enabled: process.env.DISCOVERY_QUEUE_ENABLED === "true",
      dailyBudget,
      executedToday,
      remainingToday: Math.max(0, dailyBudget - executedToday),
      completedToday,
      failedToday,
    };
  } catch {
    return null;
  }
}
