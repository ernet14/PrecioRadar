import { getPrismaClient } from "@/lib/prisma";
import { getSiteUrl } from "@/lib/seo/site";
import { formatCurrencyARS } from "@/lib/utils";
import { logger } from "@/lib/logger";
import {
  sendAlertFulfilledEmail,
  type SendAlertEmailResult,
} from "@/services/emailService";
import { createNotification } from "@/services/notificationService";
import { sendPushToUser, type SendPushResult } from "@/services/pushService";
import {
  getMockProductDetailBySlug,
  getProductDetailBySlug,
  type ProductDetail,
} from "@/services/productService";

export const FREE_ACTIVE_ALERT_LIMIT = 3;
/** Tope técnico de seguridad y consumo para cuentas admin verificadas (sin límite comercial). */
export const ADMIN_ACTIVE_ALERT_LIMIT = 100;

export function getActiveAlertLimit(isAdmin = false): number {
  return isAdmin ? ADMIN_ACTIVE_ALERT_LIMIT : FREE_ACTIVE_ALERT_LIMIT;
}
export const ALERT_NOTIFICATION_COOLDOWN_HOURS = 24;
export const ALERT_PERCENTAGE_LOOKBACK_DAYS = 90;

export type CreateAlertInput =
  | {
      alertType: "TARGET_PRICE";
      productSlug: string;
      targetPrice: number;
    }
  | {
      alertType: "PERCENTAGE_DROP";
      productSlug: string;
      targetPercentage: number;
    };

export type CreateAlertResult =
  | { status: "created" }
  | { status: "limit_reached"; limit: number }
  | { status: "not_found" }
  | { status: "invalid" }
  | { status: "database_unavailable"; reason: string }
  | { status: "error" };

export type UpdateAlertStatusResult =
  | { status: "paused" }
  | { status: "reactivated" }
  | { status: "deleted" }
  | { status: "limit_reached"; limit: number }
  | { status: "not_found" }
  | { status: "database_unavailable"; reason: string }
  | { status: "error" };

export type UserAlertListItem = {
  id: string;
  productSlug: string;
  productName: string;
  productImageUrl?: string | null;
  currentPriceLabel: string;
  storeName: string;
  alertType: "TARGET_PRICE" | "PERCENTAGE_DROP";
  targetPriceLabel?: string | null;
  targetPercentageLabel?: string | null;
  active: boolean;
  paused: boolean;
  createdAt: Date;
};

export type AlertOverview =
  | {
      status: "anonymous";
      limit: number;
      isAdmin?: boolean;
      activeCount: 0;
      reason?: string;
    }
  | {
      status: "ready";
      limit: number;
      isAdmin?: boolean;
      activeCount: number;
      reason?: string;
    }
  | {
      status: "unavailable";
      limit: number;
      isAdmin?: boolean;
      activeCount: 0;
      reason: string;
    };

export type EvaluateAlertsOptions = {
  now?: Date;
  trigger?: "cron" | "refresh" | "manual";
  persistLog?: boolean;
  sendEmail?: typeof sendAlertFulfilledEmail;
  sendPush?: typeof sendPushToUser;
};

export type AlertEvaluationCounts = {
  createdCount: number;
  emailFailedCount: number;
  emailSentCount: number;
  emailSkippedCount: number;
  evaluatedCount: number;
  internalFailedCount: number;
  pushFailedCount: number;
  pushSentCount: number;
  pushSkippedCount: number;
  skippedCooldownCount: number;
  skippedUnavailableCount: number;
};

export type EvaluateAlertsResult =
  | ({ status: "evaluated" } & AlertEvaluationCounts)
  | { status: "database_unavailable"; reason: string }
  | { status: "error" };

export type EvaluateAllAlertsResult =
  | ({
      status: "evaluated";
      failedUserCount: number;
      userCount: number;
    } & AlertEvaluationCounts)
  | { status: "database_unavailable"; reason: string }
  | { status: "error" };

const missingDatabaseReason =
  "Falta configurar DATABASE_URL o DIRECT_URL con la conexion Postgres de Supabase.";

function createCategoryName(slug: string) {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

async function ensureProductForAlert(slug: string) {
  const prisma = getPrismaClient();

  if (!prisma) {
    return null;
  }

  const existingProduct = await prisma.product.findUnique({
    where: { slug },
  });

  if (existingProduct) {
    return existingProduct;
  }

  const mockDetail = getMockProductDetailBySlug(slug);

  if (!mockDetail) {
    return null;
  }

  const categorySlug = mockDetail.categorySlug ?? "demo";
  const category = await prisma.category.upsert({
    where: { slug: categorySlug },
    update: { active: true },
    create: {
      name: createCategoryName(categorySlug),
      slug: categorySlug,
      description: "Categoria demo creada al crear una alerta.",
      active: true,
      featured: false,
    },
  });

  return prisma.product.upsert({
    where: { slug: mockDetail.slug },
    update: {
      name: mockDetail.name,
      brand: mockDetail.brand,
      model: mockDetail.model,
      categoryId: category.id,
      imageUrl: mockDetail.imageUrl,
      normalizedName: mockDetail.normalizedName,
      isDemo: true,
    },
    create: {
      name: mockDetail.name,
      slug: mockDetail.slug,
      brand: mockDetail.brand,
      model: mockDetail.model,
      categoryId: category.id,
      imageUrl: mockDetail.imageUrl,
      normalizedName: mockDetail.normalizedName,
      isDemo: true,
    },
  });
}

function hasValidTarget(input: CreateAlertInput) {
  if (input.alertType === "TARGET_PRICE") {
    return Number.isFinite(input.targetPrice) && input.targetPrice > 0;
  }

  return (
    Number.isFinite(input.targetPercentage) &&
    input.targetPercentage > 0 &&
    input.targetPercentage <= 100
  );
}

async function countActiveAlerts(userId: string) {
  const prisma = getPrismaClient();

  if (!prisma) {
    return 0;
  }

  return prisma.alert.count({
    where: {
      userId,
      active: true,
      paused: false,
    },
  });
}

function createUserAlertListItem(
  alert: {
    id: string;
    alertType: "TARGET_PRICE" | "PERCENTAGE_DROP";
    targetPrice: unknown;
    targetPercentage: unknown;
    active: boolean;
    paused: boolean;
    createdAt: Date;
    product: { slug: string; name: string; imageUrl?: string | null };
  },
  product: ProductDetail,
): UserAlertListItem {
  const targetPrice =
    alert.targetPrice === null || alert.targetPrice === undefined
      ? null
      : Number(alert.targetPrice);
  const targetPercentage =
    alert.targetPercentage === null || alert.targetPercentage === undefined
      ? null
      : Number(alert.targetPercentage);

  return {
    id: alert.id,
    productSlug: product.slug,
    productName: product.name,
    productImageUrl: product.imageUrl ?? alert.product.imageUrl,
    currentPriceLabel: formatCurrencyARS(product.bestOffer.price),
    storeName: product.bestOffer.storeName,
    alertType: alert.alertType,
    targetPriceLabel:
      targetPrice === null || Number.isNaN(targetPrice)
        ? null
        : formatCurrencyARS(targetPrice),
    targetPercentageLabel:
      targetPercentage === null || Number.isNaN(targetPercentage)
        ? null
        : `${targetPercentage}%`,
    active: alert.active,
    paused: alert.paused,
    createdAt: alert.createdAt,
  };
}

function wasNotifiedRecently(lastNotifiedAt: Date | null, now: Date) {
  if (!lastNotifiedAt) {
    return false;
  }

  const cooldownMs = ALERT_NOTIFICATION_COOLDOWN_HOURS * 60 * 60 * 1000;
  return now.getTime() - lastNotifiedAt.getTime() < cooldownMs;
}

export function getPercentageDropFromMaxPrice(currentPrice: number, recentMaxPrice: number) {
  if (recentMaxPrice <= 0 || currentPrice <= 0 || currentPrice >= recentMaxPrice) {
    return 0;
  }

  return ((recentMaxPrice - currentPrice) / recentMaxPrice) * 100;
}

function getAlertMatchMessage({
  alertType,
  currentPrice,
  productName,
  recentMaxPrice,
  targetPercentage,
  targetPrice,
}: {
  alertType: "TARGET_PRICE" | "PERCENTAGE_DROP";
  currentPrice: number;
  productName: string;
  recentMaxPrice: number;
  targetPercentage: number | null;
  targetPrice: number | null;
}) {
  if (alertType === "TARGET_PRICE") {
    if (targetPrice === null || currentPrice > targetPrice) {
      return null;
    }

    return {
      conditionLabel: `Precio actual menor o igual a ${formatCurrencyARS(
        targetPrice,
      )}`,
      title: "Alerta de precio cumplida",
      message: `${productName} está en ${formatCurrencyARS(
        currentPrice,
      )}, dentro de tu objetivo de ${formatCurrencyARS(targetPrice)}.`,
    };
  }

  if (targetPercentage === null) {
    return null;
  }

  const percentageDrop = getPercentageDropFromMaxPrice(currentPrice, recentMaxPrice);

  if (percentageDrop < targetPercentage) {
    return null;
  }

  return {
    conditionLabel: `Baja de ${percentageDrop.toFixed(
      1,
    )}% frente al máximo de ${ALERT_PERCENTAGE_LOOKBACK_DAYS} días (${formatCurrencyARS(
      recentMaxPrice,
    )})`,
    title: "Alerta de baja cumplida",
    message: `${productName} bajó ${percentageDrop.toFixed(
      1,
    )}% desde ${formatCurrencyARS(recentMaxPrice)} (ahora ${formatCurrencyARS(
      currentPrice,
    )}) y cumple tu alerta de ${targetPercentage}%.`,
  };
}

function getComparisonUrl(productSlug: string) {
  return `${getSiteUrl()}/producto/${productSlug}`;
}

function trackEmailResult(
  result: SendAlertEmailResult,
  counts: {
    failed: number;
    sent: number;
    skipped: number;
  },
) {
  if (result.status === "sent") {
    counts.sent += 1;
    return;
  }

  if (result.status === "skipped") {
    counts.skipped += 1;
    return;
  }

  counts.failed += 1;
}

export async function getAlertOverviewForUser(
  userId: string | null | undefined,
  opts?: { isAdmin?: boolean },
): Promise<AlertOverview> {
  const admin = Boolean(opts?.isAdmin);
  const limit = getActiveAlertLimit(admin);
  if (!userId) {
    return {
      status: "anonymous",
      limit: FREE_ACTIVE_ALERT_LIMIT,
      activeCount: 0,
    };
  }

  const prisma = getPrismaClient();

  if (!prisma) {
    return {
      status: "unavailable",
      limit,
      isAdmin: admin,
      activeCount: 0,
      reason: missingDatabaseReason,
    };
  }

  try {
    return {
      status: "ready",
      limit,
      isAdmin: admin,
      activeCount: await countActiveAlerts(userId),
    };
  } catch (error) {
    logger.error("Unable to load alert overview.", { error });
    return {
      status: "unavailable",
      limit,
      isAdmin: admin,
      activeCount: 0,
      reason:
        "No pudimos leer Alert. Verifica que el schema Prisma este aplicado en Supabase.",
    };
  }
}

export async function createAlert(
  userId: string,
  input: CreateAlertInput,
  opts?: { isAdmin?: boolean },
): Promise<CreateAlertResult> {
  const prisma = getPrismaClient();

  if (!prisma) {
    return { status: "database_unavailable", reason: missingDatabaseReason };
  }

  if (!hasValidTarget(input)) {
    return { status: "invalid" };
  }

  try {
    const product = await ensureProductForAlert(input.productSlug);

    if (!product) {
      return { status: "not_found" };
    }

    const activeAlertCount = await countActiveAlerts(userId);
    const limit = getActiveAlertLimit(Boolean(opts?.isAdmin));

    if (activeAlertCount >= limit) {
      return { status: "limit_reached", limit };
    }

    await prisma.alert.create({
      data: {
        userId,
        productId: product.id,
        alertType: input.alertType,
        targetPrice:
          input.alertType === "TARGET_PRICE" ? input.targetPrice : null,
        targetPercentage:
          input.alertType === "PERCENTAGE_DROP"
            ? input.targetPercentage
            : null,
        notificationChannel: "INTERNAL",
        active: true,
        paused: false,
      },
    });

    return { status: "created" };
  } catch (error) {
    logger.error("Unable to create alert.", { error });
    return { status: "error" };
  }
}

export async function pauseAlert(
  userId: string,
  alertId: string,
): Promise<UpdateAlertStatusResult> {
  const prisma = getPrismaClient();

  if (!prisma) {
    return { status: "database_unavailable", reason: missingDatabaseReason };
  }

  try {
    const result = await prisma.alert.updateMany({
      where: { id: alertId, userId },
      data: { paused: true },
    });

    return result.count > 0 ? { status: "paused" } : { status: "not_found" };
  } catch (error) {
    logger.error("Unable to pause alert.", { error });
    return { status: "error" };
  }
}

export async function reactivateAlert(
  userId: string,
  alertId: string,
  opts?: { isAdmin?: boolean },
): Promise<UpdateAlertStatusResult> {
  const prisma = getPrismaClient();

  if (!prisma) {
    return { status: "database_unavailable", reason: missingDatabaseReason };
  }

  try {
    const existingAlert = await prisma.alert.findFirst({
      where: { id: alertId, userId },
      select: { id: true, paused: true },
    });

    if (!existingAlert) {
      return { status: "not_found" };
    }

    if (existingAlert.paused) {
      const activeAlertCount = await countActiveAlerts(userId);
      const limit = getActiveAlertLimit(Boolean(opts?.isAdmin));

      if (activeAlertCount >= limit) {
        return { status: "limit_reached", limit };
      }
    }

    await prisma.alert.update({
      where: { id: alertId },
      data: { active: true, paused: false },
    });

    return { status: "reactivated" };
  } catch (error) {
    logger.error("Unable to reactivate alert.", { error });
    return { status: "error" };
  }
}

export async function deleteAlert(
  userId: string,
  alertId: string,
): Promise<UpdateAlertStatusResult> {
  const prisma = getPrismaClient();

  if (!prisma) {
    return { status: "database_unavailable", reason: missingDatabaseReason };
  }

  try {
    const result = await prisma.alert.deleteMany({
      where: { id: alertId, userId },
    });

    return result.count > 0 ? { status: "deleted" } : { status: "not_found" };
  } catch (error) {
    logger.error("Unable to delete alert.", { error });
    return { status: "error" };
  }
}

export async function listUserAlerts(
  userId: string,
): Promise<UserAlertListItem[]> {
  const prisma = getPrismaClient();

  if (!prisma) {
    return [];
  }

  const alerts = await prisma.alert.findMany({
    where: { userId },
    include: {
      product: {
        select: {
          slug: true,
          name: true,
          imageUrl: true,
        },
      },
    },
    orderBy: {
      createdAt: "desc",
    },
  });

  return Promise.all(
    alerts.map(async (alert) => {
      const targetPrice =
        alert.targetPrice === null ? null : Number(alert.targetPrice);
      const targetPercentage =
        alert.targetPercentage === null ? null : Number(alert.targetPercentage);

      // Fallback con lo persistido: si el detalle no resuelve, igual mostramos
      // la alerta (sin precio actual) en vez de dropearla.
      const fallback: UserAlertListItem = {
        id: alert.id,
        productSlug: alert.product.slug,
        productName: alert.product.name,
        productImageUrl: alert.product.imageUrl ?? null,
        currentPriceLabel: "Sin precio actual",
        storeName: "—",
        alertType: alert.alertType,
        targetPriceLabel:
          targetPrice === null || Number.isNaN(targetPrice)
            ? null
            : formatCurrencyARS(targetPrice),
        targetPercentageLabel:
          targetPercentage === null || Number.isNaN(targetPercentage)
            ? null
            : `${targetPercentage}%`,
        active: alert.active,
        paused: alert.paused,
        createdAt: alert.createdAt,
      };

      try {
        const product = await getProductDetailBySlug(alert.product.slug, {
          enableLiveFallback: false,
        });
        return product ? createUserAlertListItem(alert, product) : fallback;
      } catch (error) {
        logger.error("Unable to resolve alert product detail; using stored data.", {
          error,
        });
        return fallback;
      }
    }),
  );
}

function emptyEvaluationCounts(): AlertEvaluationCounts {
  return {
    createdCount: 0,
    emailFailedCount: 0,
    emailSentCount: 0,
    emailSkippedCount: 0,
    evaluatedCount: 0,
    internalFailedCount: 0,
    pushFailedCount: 0,
    pushSentCount: 0,
    pushSkippedCount: 0,
    skippedCooldownCount: 0,
    skippedUnavailableCount: 0,
  };
}

function trackPushResult(result: SendPushResult, counts: AlertEvaluationCounts) {
  counts.pushSentCount += result.sent;
  counts.pushFailedCount += result.failed;
  if (result.skipped) {
    counts.pushSkippedCount += 1;
  }
}

async function persistAlertEvaluationLog(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
  trigger: "cron" | "refresh" | "manual",
  counts: AlertEvaluationCounts,
) {
  const hasFailures =
    counts.emailFailedCount > 0 ||
    counts.pushFailedCount > 0 ||
    counts.internalFailedCount > 0;
  try {
    await prisma.systemHealthLog.create({
      data: {
        reportType: "alert-evaluation",
        status: hasFailures ? "warn" : "ok",
        summary: `Alertas (${trigger}): ${counts.evaluatedCount} evaluadas, ${counts.createdCount} disparadas, email ${counts.emailSentCount} ok/${counts.emailFailedCount} err, push ${counts.pushSentCount} ok/${counts.pushFailedCount} err.`,
        metrics: { trigger, ...counts } as never,
        emailSent: counts.emailSentCount > 0,
      },
    });
  } catch (error) {
    logger.warn("Unable to persist alert-evaluation health log.", { error });
  }
}

async function evaluateAlertQuery(
  where: {
    userId?: string;
    productId?: { in: string[] };
  },
  opts: EvaluateAlertsOptions = {},
): Promise<EvaluateAlertsResult & { userIds?: string[] }> {
  const prisma = getPrismaClient();

  if (!prisma) {
    return { status: "database_unavailable", reason: missingDatabaseReason };
  }

  const now = opts.now ?? new Date();
  const trigger = opts.trigger ?? "manual";
  const sendEmail = opts.sendEmail ?? sendAlertFulfilledEmail;
  const sendPush = opts.sendPush ?? sendPushToUser;
  const cooldownMs = ALERT_NOTIFICATION_COOLDOWN_HOURS * 60 * 60 * 1000;
  const cooldownCutoff = new Date(now.getTime() - cooldownMs);
  const lookbackSince = new Date(
    now.getTime() - ALERT_PERCENTAGE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
  );
  const idempotencyBucket = now.toISOString().slice(0, 10);

  try {
    const alerts = await prisma.alert.findMany({
      where: {
        ...where,
        active: true,
        paused: false,
      },
      include: {
        product: {
          select: {
            slug: true,
            name: true,
            isDemo: true,
            deletedAt: true,
          },
        },
        user: {
          select: {
            email: true,
          },
        },
      },
      orderBy: {
        createdAt: "asc",
      },
    });

    const counts = emptyEvaluationCounts();
    counts.evaluatedCount = alerts.length;
    const emailCounts = { failed: 0, sent: 0, skipped: 0 };

    type BestOfferSnapshot = {
      price: number;
      productUrl: string;
      storeName: string;
    } | null;
    const bestOfferCache = new Map<string, BestOfferSnapshot>();
    const recentMaxCache = new Map<string, number>();

    const getBestEligibleOffer = async (productId: string): Promise<BestOfferSnapshot> => {
      if (bestOfferCache.has(productId)) {
        return bestOfferCache.get(productId) ?? null;
      }
      const row = await prisma.productOffer.findFirst({
        where: {
          productId,
          isDemo: false,
          available: true,
          priceVerified: true,
          currency: "ARS",
          price: { gt: 0 },
          consecutiveFailures: 0,
          lastError: null,
          matchConfidence: { gte: 95 },
          store: { isDemo: false, active: true, deletedAt: null },
        },
        orderBy: [{ price: "asc" }, { lastCheckedAt: "desc" }],
        select: {
          price: true,
          productUrl: true,
          store: { select: { name: true } },
        },
      });
      const snapshot = row
        ? {
            price: Number(row.price),
            productUrl: row.productUrl,
            storeName: row.store.name,
          }
        : null;
      bestOfferCache.set(productId, snapshot);
      return snapshot;
    };

    const getRecentMax = async (productId: string): Promise<number> => {
      if (recentMaxCache.has(productId)) {
        return recentMaxCache.get(productId) ?? 0;
      }
      const agg = await prisma.priceHistory.aggregate({
        where: {
          productId,
          isDemo: false,
          currency: "ARS",
          price: { gt: 0 },
          recordedAt: { gte: lookbackSince, lte: new Date(now.getTime() + 60_000) },
        },
        _max: { price: true },
      });
      const value = agg._max.price ? Number(agg._max.price) : 0;
      recentMaxCache.set(productId, value);
      return value;
    };

    for (const alert of alerts) {
      if (wasNotifiedRecently(alert.lastNotifiedAt, now)) {
        counts.skippedCooldownCount += 1;
        continue;
      }

      if (alert.product.isDemo || alert.product.deletedAt) {
        counts.skippedUnavailableCount += 1;
        continue;
      }

      const bestOffer = await getBestEligibleOffer(alert.productId);
      if (!bestOffer || !(bestOffer.price > 0)) {
        counts.skippedUnavailableCount += 1;
        continue;
      }

      const recentMaxPrice =
        alert.alertType === "PERCENTAGE_DROP"
          ? await getRecentMax(alert.productId)
          : 0;

      const notification = getAlertMatchMessage({
        alertType: alert.alertType,
        currentPrice: bestOffer.price,
        productName: alert.product.name,
        recentMaxPrice,
        targetPercentage:
          alert.targetPercentage === null ? null : Number(alert.targetPercentage),
        targetPrice: alert.targetPrice === null ? null : Number(alert.targetPrice),
      });

      if (!notification) {
        continue;
      }

      // Reserva atómica para impedir avisos duplicados ante corridas concurrentes.
      const claimed = await prisma.alert.updateMany({
        where: {
          id: alert.id,
          active: true,
          paused: false,
          OR: [{ lastNotifiedAt: null }, { lastNotifiedAt: { lt: cooldownCutoff } }],
        },
        data: { lastNotifiedAt: now },
      });
      if (claimed.count === 0) {
        counts.skippedCooldownCount += 1;
        continue;
      }

      const result = await createNotification({
        userId: alert.userId,
        title: notification.title,
        message: notification.message,
        type: "PRICE_ALERT",
      });

      if (result.status !== "created") {
        counts.internalFailedCount += 1;
        // Revertir la reserva si falló la notificación interna para reintentar luego.
        await prisma.alert
          .updateMany({
            where: { id: alert.id, lastNotifiedAt: now },
            data: { lastNotifiedAt: alert.lastNotifiedAt },
          })
          .catch(() => {});
        continue;
      }

      const emailResult = await sendEmail({
        alertId: alert.id,
        comparisonUrl: getComparisonUrl(alert.product.slug),
        conditionLabel: notification.conditionLabel,
        idempotencyBucket,
        product: { name: alert.product.name, bestOffer },
        recipientEmail: alert.user.email,
      }).catch((error): SendAlertEmailResult => ({
        status: "failed",
        error: error instanceof Error ? error.message : "Unknown email error.",
      }));
      trackEmailResult(emailResult, emailCounts);

      const pushResult = await sendPush(alert.userId, {
        title: notification.title,
        body: notification.message,
        url: `/producto/${alert.product.slug}`,
        tag: `alert-${alert.id}`,
      }).catch((): SendPushResult => ({ sent: 0, failed: 1, removed: 0 }));
      trackPushResult(pushResult, counts);

      counts.createdCount += 1;
    }

    counts.emailFailedCount = emailCounts.failed;
    counts.emailSentCount = emailCounts.sent;
    counts.emailSkippedCount = emailCounts.skipped;

    const shouldLog =
      opts.persistLog === true ||
      (opts.persistLog === undefined &&
        (trigger === "cron" || (trigger === "refresh" && counts.evaluatedCount > 0)));
    if (shouldLog) {
      await persistAlertEvaluationLog(prisma, trigger, counts);
    }

    return {
      status: "evaluated",
      ...counts,
      userIds: Array.from(new Set(alerts.map((a) => a.userId))),
    };
  } catch (error) {
    logger.error("Unable to evaluate alerts.", { error });
    return { status: "error" };
  }
}

export async function evaluateUserAlerts(
  userId: string,
  opts: EvaluateAlertsOptions = {},
): Promise<EvaluateAlertsResult> {
  const res = await evaluateAlertQuery({ userId }, { trigger: "manual", ...opts });
  if (res.status !== "evaluated") return res;
  const { userIds: _ignored, ...rest } = res;
  void _ignored;
  return rest;
}

/**
 * Evalúa únicamente las alertas activas de los productos cuyo precio/stock cambió
 * durante un refresh, evitando perder bajas rápidas entre corridas diarias del cron.
 */
export async function evaluateAlertsForProducts(
  productIds: string[],
  opts: EvaluateAlertsOptions = {},
): Promise<EvaluateAlertsResult> {
  const uniqueIds = Array.from(new Set(productIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { status: "evaluated", ...emptyEvaluationCounts() };
  }
  const res = await evaluateAlertQuery(
    { productId: { in: uniqueIds } },
    { trigger: "refresh", ...opts },
  );
  if (res.status !== "evaluated") return res;
  const { userIds: _ignored, ...rest } = res;
  void _ignored;
  return rest;
}

export async function evaluateAllUserAlerts(
  opts: EvaluateAlertsOptions = {},
): Promise<EvaluateAllAlertsResult> {
  const res = await evaluateAlertQuery({}, { trigger: "cron", persistLog: true, ...opts });
  if (res.status !== "evaluated") return res;
  const { userIds = [], ...rest } = res;
  return {
    ...rest,
    failedUserCount: 0,
    userCount: userIds.length,
  };
}
