import type { AlertType } from "@/generated/prisma/client";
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

export const ALERT_DELIVERY_MAX_ATTEMPTS = 3;
const ALERT_RETRY_BACKOFF_MINUTES = [15, 60, 180];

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
    }
  | {
      alertType: "ANY_DROP";
      productSlug: string;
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
  alertType: AlertType;
  targetPriceLabel?: string | null;
  targetPercentageLabel?: string | null;
  referencePriceLabel?: string | null;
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
  if (input.alertType === "ANY_DROP") {
    return true;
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
    alertType: AlertType;
    targetPrice: unknown;
    targetPercentage: unknown;
    referencePrice?: unknown;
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
  const referencePrice =
    alert.referencePrice === null || alert.referencePrice === undefined
      ? null
      : Number(alert.referencePrice);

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
    referencePriceLabel:
      referencePrice === null || Number.isNaN(referencePrice)
        ? null
        : formatCurrencyARS(referencePrice),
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

/**
 * Calcula el máximo reciente descartando precios anómalos (p. ej. un error de
 * importación 10× por encima de la mediana) para no disparar falsas bajas porcentuales.
 */
export function computeSanitizedRecentMaxPrice(prices: number[]): number {
  const valid = prices
    .filter((p) => Number.isFinite(p) && p > 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) return 0;
  if (valid.length === 1) return valid[0];
  if (valid.length === 2) {
    return valid[1] / valid[0] > 2.5 ? valid[0] : valid[1];
  }
  const mid = Math.floor(valid.length / 2);
  const median =
    valid.length % 2 === 0 ? (valid[mid - 1] + valid[mid]) / 2 : valid[mid];
  const upper = median * 2.0;
  const lower = median * 0.5;
  const inliers = valid.filter((p) => p >= lower && p <= upper);
  return inliers.length > 0 ? inliers[inliers.length - 1] : median;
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
  referencePrice,
  targetPercentage,
  targetPrice,
}: {
  alertType: AlertType;
  currentPrice: number;
  productName: string;
  recentMaxPrice: number;
  referencePrice: number | null;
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

  if (alertType === "ANY_DROP") {
    if (referencePrice === null || referencePrice <= 0 || currentPrice >= referencePrice - 0.005) {
      return null;
    }
    const diff = referencePrice - currentPrice;
    const pct = (diff / referencePrice) * 100;
    return {
      conditionLabel: `Bajó ${formatCurrencyARS(diff)} (${pct.toFixed(1)}%) desde ${formatCurrencyARS(
        referencePrice,
      )}`,
      title: "Bajó un producto que seguís",
      message: `${productName} bajó de ${formatCurrencyARS(
        referencePrice,
      )} a ${formatCurrencyARS(currentPrice)} (-${pct.toFixed(1)}%).`,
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

    // Capturar el precio base real en servidor cuando el usuario crea ANY_DROP
    // (o como referencia informativa si existe una oferta verificada). Nunca se toma del cliente.
    let referencePrice: number | null = null;
    const baselineOffer = await prisma.productOffer.findFirst({
      where: {
        productId: product.id,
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
      select: { price: true },
    });
    if (baselineOffer) {
      referencePrice = Number(baselineOffer.price);
    } else if (input.alertType === "ANY_DROP") {
      return { status: "invalid" };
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
        referencePrice,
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
      const referencePrice =
        alert.referencePrice === null || alert.referencePrice === undefined
          ? null
          : Number(alert.referencePrice);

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
        referencePriceLabel:
          referencePrice === null || Number.isNaN(referencePrice)
            ? null
            : formatCurrencyARS(referencePrice),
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
        // Nunca evaluar ni enviar alertas a cuentas marcadas como eliminadas.
        user: { deletedAt: null },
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
      const rows = await prisma.priceHistory.findMany({
        where: {
          productId,
          isDemo: false,
          currency: "ARS",
          price: { gt: 0 },
          recordedAt: { gte: lookbackSince, lte: new Date(now.getTime() + 60_000) },
        },
        orderBy: { recordedAt: "desc" },
        select: { price: true },
        take: 200,
      });
      const value = computeSanitizedRecentMaxPrice(rows.map((r) => Number(r.price)));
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
        referencePrice:
          alert.referencePrice === null || alert.referencePrice === undefined
            ? null
            : Number(alert.referencePrice),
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

      const comparisonUrl = getComparisonUrl(alert.product.slug);
      const emailResult = await sendEmail({
        alertId: alert.id,
        comparisonUrl,
        conditionLabel: notification.conditionLabel,
        idempotencyBucket,
        product: { name: alert.product.name, bestOffer },
        recipientEmail: alert.user.email,
      }).catch((error): SendAlertEmailResult => ({
        status: "failed",
        error: error instanceof Error ? error.message : "Unknown email error.",
      }));
      trackEmailResult(emailResult, emailCounts);

      const pushPayload = {
        title: notification.title,
        body: notification.message,
        url: `/producto/${alert.product.slug}`,
        tag: `alert-${alert.id}`,
      };
      const pushResult = await sendPush(alert.userId, pushPayload).catch(
        (): SendPushResult => ({ sent: 0, failed: 1, removed: 0 }),
      );
      trackPushResult(pushResult, counts);

      // Registrar estado por canal para reintentar solo los canales fallidos sin duplicar entregas.
      const firstRetryAt = new Date(now.getTime() + ALERT_RETRY_BACKOFF_MINUTES[0] * 60_000);
      const deliveryWrites: Promise<unknown>[] = [
        recordAlertDelivery(prisma, {
          alertId: alert.id,
          userId: alert.userId,
          bucket: idempotencyBucket,
          channel: "INTERNAL",
          status: "sent",
          payload: { title: notification.title },
          now,
        }),
      ];
      if (emailResult.status !== "skipped") {
        deliveryWrites.push(
          recordAlertDelivery(prisma, {
            alertId: alert.id,
            userId: alert.userId,
            bucket: idempotencyBucket,
            channel: "EMAIL",
            status: emailResult.status === "sent" ? "sent" : "failed",
            lastError: emailResult.status === "failed" ? emailResult.error : null,
            nextRetryAt: emailResult.status === "failed" ? firstRetryAt : null,
            payload: {
              comparisonUrl,
              conditionLabel: notification.conditionLabel,
              productName: alert.product.name,
              bestOffer,
              recipientEmail: alert.user.email,
            },
            now,
          }),
        );
      }
      if (!pushResult.skipped && (pushResult.sent > 0 || pushResult.failed > 0)) {
        const pushFailedOnly = pushResult.sent === 0 && pushResult.failed > 0;
        deliveryWrites.push(
          recordAlertDelivery(prisma, {
            alertId: alert.id,
            userId: alert.userId,
            bucket: idempotencyBucket,
            channel: "PUSH",
            status: pushFailedOnly ? "failed" : "sent",
            lastError: pushFailedOnly ? "push_delivery_failed" : null,
            nextRetryAt: pushFailedOnly ? firstRetryAt : null,
            payload: pushPayload,
            now,
          }),
        );
      }
      await Promise.allSettled(deliveryWrites);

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

export type RetryDeliveriesResult = {
  status: "ok" | "database_unavailable" | "error";
  checked: number;
  retried: number;
  sent: number;
  failed: number;
  dead: number;
};

async function recordAlertDelivery(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
  input: {
    alertId: string;
    userId: string;
    bucket: string;
    channel: "INTERNAL" | "EMAIL" | "PUSH";
    status: "sent" | "failed";
    lastError?: string | null;
    nextRetryAt?: Date | null;
    payload: Record<string, unknown>;
    now: Date;
  },
) {
  try {
    if (input.status === "failed") {
      const existing = await prisma.alertDelivery.findUnique({
        where: {
          alertId_bucket_channel: {
            alertId: input.alertId,
            bucket: input.bucket,
            channel: input.channel,
          },
        },
        select: { status: true },
      });
      if (existing?.status === "sent") return;
    }
    await prisma.alertDelivery.upsert({
      where: {
        alertId_bucket_channel: {
          alertId: input.alertId,
          bucket: input.bucket,
          channel: input.channel,
        },
      },
      create: {
        alertId: input.alertId,
        userId: input.userId,
        bucket: input.bucket,
        channel: input.channel,
        status: input.status,
        attempts: 1,
        lastError: input.lastError?.slice(0, 300) ?? null,
        payload: input.payload as never,
        nextRetryAt: input.nextRetryAt ?? null,
        sentAt: input.status === "sent" ? input.now : null,
      },
      update: {
        // Nunca sobrescribir un envío ya confirmado.
        status: input.status,
        lastError: input.lastError?.slice(0, 300) ?? null,
        nextRetryAt: input.nextRetryAt ?? null,
        sentAt: input.status === "sent" ? input.now : undefined,
      },
    });
  } catch (error) {
    logger.warn("Unable to record AlertDelivery state.", { error });
  }
}

/**
 * Reintenta únicamente los envíos de EMAIL o PUSH fallidos cuyo backoff venció,
 * sin volver a crear notificaciones internas ni duplicar canales ya entregados.
 */
export async function retryFailedAlertDeliveries(
  opts: {
    now?: Date;
    limit?: number;
    sendEmail?: typeof sendAlertFulfilledEmail;
    sendPush?: typeof sendPushToUser;
  } = {},
): Promise<RetryDeliveriesResult> {
  const prisma = getPrismaClient();
  if (!prisma) {
    return { status: "database_unavailable", checked: 0, retried: 0, sent: 0, failed: 0, dead: 0 };
  }
  const now = opts.now ?? new Date();
  const limit = Math.min(50, Math.max(1, opts.limit ?? 20));
  const sendEmail = opts.sendEmail ?? sendAlertFulfilledEmail;
  const sendPush = opts.sendPush ?? sendPushToUser;

  try {
    const due = await prisma.alertDelivery.findMany({
      where: {
        status: "failed",
        channel: { in: ["EMAIL", "PUSH"] },
        attempts: { lt: ALERT_DELIVERY_MAX_ATTEMPTS },
        nextRetryAt: { lte: now },
        alert: { active: true, paused: false, user: { deletedAt: null } },
      },
      orderBy: [{ nextRetryAt: "asc" }],
      take: limit,
    });

    let retried = 0;
    let sent = 0;
    let failed = 0;
    let dead = 0;

    for (const row of due) {
      // Lock optimista atómico para evitar reintentos concurrentes duplicados.
      const nextAttempts = row.attempts + 1;
      const claimed = await prisma.alertDelivery.updateMany({
        where: { id: row.id, status: "failed", attempts: row.attempts },
        data: { status: "retrying", attempts: nextAttempts },
      });
      if (claimed.count === 0) continue;
      retried += 1;

      const payload = (row.payload && typeof row.payload === "object"
        ? row.payload
        : {}) as Record<string, unknown>;
      let ok = false;
      let errMsg: string | null = null;

      if (row.channel === "EMAIL") {
        const offer = payload.bestOffer as
          | { storeName: string; price: number; productUrl: string }
          | undefined;
        const emailRes = await sendEmail({
          alertId: row.alertId,
          comparisonUrl: String(payload.comparisonUrl ?? getSiteUrl()),
          conditionLabel: String(payload.conditionLabel ?? "Alerta cumplida"),
          idempotencyBucket: row.bucket,
          product: {
            name: String(payload.productName ?? "Producto"),
            bestOffer: offer ?? { storeName: "Tienda", price: 0, productUrl: getSiteUrl() },
          },
          recipientEmail:
            typeof payload.recipientEmail === "string" ? payload.recipientEmail : null,
        }).catch((e): SendAlertEmailResult => ({
          status: "failed",
          error: e instanceof Error ? e.message : "Unknown email error.",
        }));
        ok = emailRes.status === "sent";
        if (emailRes.status === "failed") errMsg = emailRes.error;
        if (emailRes.status === "skipped") {
          await prisma.alertDelivery.update({
            where: { id: row.id },
            data: { status: "skipped", lastError: emailRes.reason, nextRetryAt: null },
          });
          continue;
        }
      } else if (row.channel === "PUSH") {
        const pushRes = await sendPush(row.userId, {
          title: String(payload.title ?? "PrecioRadar"),
          body: typeof payload.body === "string" ? payload.body : undefined,
          url: typeof payload.url === "string" ? payload.url : "/",
          tag: typeof payload.tag === "string" ? payload.tag : `alert-${row.alertId}`,
        }).catch((): SendPushResult => ({ sent: 0, failed: 1, removed: 0 }));
        ok = pushRes.sent > 0;
        if (!ok && pushRes.skipped) {
          await prisma.alertDelivery.update({
            where: { id: row.id },
            data: { status: "skipped", lastError: pushRes.reason ?? "skipped", nextRetryAt: null },
          });
          continue;
        }
        if (!ok) errMsg = "push_delivery_failed";
      }

      if (ok) {
        sent += 1;
        await prisma.alertDelivery.update({
          where: { id: row.id },
          data: { status: "sent", sentAt: now, lastError: null, nextRetryAt: null },
        });
      } else if (nextAttempts >= ALERT_DELIVERY_MAX_ATTEMPTS) {
        dead += 1;
        failed += 1;
        await prisma.alertDelivery.update({
          where: { id: row.id },
          data: { status: "dead", lastError: errMsg?.slice(0, 300) ?? "max_attempts", nextRetryAt: null },
        });
      } else {
        failed += 1;
        const backoffMin =
          ALERT_RETRY_BACKOFF_MINUTES[Math.min(nextAttempts - 1, ALERT_RETRY_BACKOFF_MINUTES.length - 1)];
        await prisma.alertDelivery.update({
          where: { id: row.id },
          data: {
            status: "failed",
            lastError: errMsg?.slice(0, 300) ?? "retry_failed",
            nextRetryAt: new Date(now.getTime() + backoffMin * 60_000),
          },
        });
      }
    }

    return { status: "ok", checked: due.length, retried, sent, failed, dead };
  } catch (error) {
    logger.warn("Unable to retry failed alert deliveries.", { error });
    return { status: "error", checked: 0, retried: 0, sent: 0, failed: 0, dead: 0 };
  }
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
