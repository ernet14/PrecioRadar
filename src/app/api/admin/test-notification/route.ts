import {
  authorizeCronRequest,
  cronUnauthorizedResponse,
  noStoreHeaders,
} from "@/lib/cronAuth";
import { getPrismaClient } from "@/lib/prisma";
import { getAbsoluteUrl } from "@/lib/seo/site";
import { getCurrentUser, isAdmin, isAdminEmail } from "@/lib/supabase/auth";
import { formatCurrencyARS } from "@/lib/utils";
import { sendAlertFulfilledEmail } from "@/services/emailService";
import { sendPushToUser } from "@/services/pushService";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_PRODUCT_SLUG = "phone-samsung-a57-256";

type TestNotificationBody = {
  userId?: unknown;
  productSlug?: unknown;
  requirePush?: unknown;
  dryRun?: unknown;
};

/**
 * Envía UNA única notificación de prueba (correo + push) estrictamente a una
 * única cuenta administradora activa (`deletedAt IS NULL` y en `ADMIN_EMAILS`).
 * Nunca evalúa ni dispara alertas de otros usuarios ni persiste registros.
 */
export async function POST(request: Request) {
  let body: TestNotificationBody = {};
  try {
    const raw = await request.json().catch(() => null);
    if (raw && typeof raw === "object") {
      body = raw as TestNotificationBody;
    }
  } catch {
    return Response.json(
      { status: "error", reason: "invalid_json" },
      { status: 400, headers: noStoreHeaders },
    );
  }

  const hasCronHeader =
    Boolean(request.headers.get("x-cron-secret")?.trim()) ||
    Boolean(request.headers.get("authorization")?.trim());

  let targetUserId: string | null = null;

  if (hasCronHeader) {
    const auth = authorizeCronRequest(request);
    if (auth.status !== 200) {
      return cronUnauthorizedResponse(auth);
    }
    const requestedId =
      typeof body.userId === "string" ? body.userId.trim() : "";
    if (!UUID_REGEX.test(requestedId)) {
      return Response.json(
        { status: "error", reason: "invalid_user_id" },
        { status: 400, headers: noStoreHeaders },
      );
    }
    targetUserId = requestedId;
  } else {
    const sessionUser = await getCurrentUser();
    if (!sessionUser) {
      return Response.json(
        { status: "error", reason: "unauthorized" },
        { status: 401, headers: noStoreHeaders },
      );
    }
    if (!isAdmin(sessionUser)) {
      return Response.json(
        { status: "error", reason: "forbidden" },
        { status: 403, headers: noStoreHeaders },
      );
    }
    // Con sesión web, el admin solo puede enviarse la prueba a sí mismo.
    targetUserId = sessionUser.id;
  }

  const prisma = getPrismaClient();
  if (!prisma) {
    return Response.json(
      { status: "database_unavailable" },
      { status: 503, headers: noStoreHeaders },
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: targetUserId },
    select: { id: true, email: true, deletedAt: true },
  });

  if (!user || user.deletedAt !== null || !isAdminEmail(user.email)) {
    return Response.json(
      { status: "error", reason: "forbidden_target_user" },
      { status: 403, headers: noStoreHeaders },
    );
  }

  const productSlug =
    typeof body.productSlug === "string" && body.productSlug.trim().length > 0
      ? body.productSlug.trim().slice(0, 120)
      : DEFAULT_PRODUCT_SLUG;
  const requirePush = body.requirePush !== false;
  const dryRun = body.dryRun === true;

  const [pushSubscriptions, product] = await Promise.all([
    prisma.pushSubscription.count({ where: { userId: user.id } }),
    prisma.product.findUnique({
      where: { slug: productSlug },
      select: {
        slug: true,
        name: true,
        offers: {
          where: { available: true, priceVerified: true },
          orderBy: { price: "asc" },
          take: 1,
          select: {
            price: true,
            productUrl: true,
            store: { select: { name: true } },
          },
        },
      },
    }),
  ]);

  const bestOffer = product?.offers[0] ?? null;
  if (!product || !bestOffer) {
    return Response.json(
      { status: "error", reason: "product_or_offer_not_found", productSlug },
      { status: 404, headers: noStoreHeaders },
    );
  }

  const bestPrice = Number(bestOffer.price);
  const storeName = bestOffer.store?.name ?? "Tienda verificada";
  const userIdPrefix = user.id.slice(0, 8);

  if (dryRun) {
    return Response.json(
      {
        status: "dry_run",
        userIdPrefix,
        pushSubscriptions,
        productSlug: product.slug,
        bestPrice,
        storeName,
      },
      { headers: noStoreHeaders },
    );
  }

  if (requirePush && pushSubscriptions === 0) {
    return Response.json(
      {
        status: "push_not_enabled",
        userIdPrefix,
        pushSubscriptions: 0,
        productSlug: product.slug,
        message: "Activá los avisos push en /dashboard antes de ejecutar la prueba.",
      },
      { status: 409, headers: noStoreHeaders },
    );
  }

  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const comparisonUrl = getAbsoluteUrl(`/producto/${product.slug}`);

  const email = await sendAlertFulfilledEmail({
    alertId: `admin-test-${userIdPrefix}-${stamp}`,
    comparisonUrl,
    conditionLabel: "Prueba única exclusiva de cuenta administradora",
    idempotencyBucket: `admin-test-${stamp.slice(0, 16)}`,
    product: {
      name: product.name,
      bestOffer: {
        storeName,
        price: bestPrice,
        productUrl: bestOffer.productUrl,
      },
    },
    recipientEmail: user.email,
  });

  const push =
    pushSubscriptions > 0
      ? await sendPushToUser(user.id, {
          title: "Prueba de avisos · PrecioRadar",
          body: `${product.name} · ${formatCurrencyARS(bestPrice)} en ${storeName}`,
          url: `/producto/${product.slug}`,
          tag: `admin-test-${userIdPrefix}-${stamp}`,
        })
      : { sent: 0, failed: 0, removed: 0, skipped: true, reason: "no_subscriptions" };

  return Response.json(
    {
      status: "sent",
      userIdPrefix,
      pushSubscriptions,
      productSlug: product.slug,
      bestPrice,
      storeName,
      email:
        email.status === "sent"
          ? { status: "sent", emailId: email.emailId }
          : email,
      push,
    },
    { headers: noStoreHeaders },
  );
}
