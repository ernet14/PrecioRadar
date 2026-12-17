import type { Prisma } from "@/generated/prisma/client";
import { getPrismaClient } from "@/lib/prisma";
import { acquireCronRunGuard } from "@/lib/cronRunGuard";
import { logger } from "@/lib/logger";
import { MerchantCooldown, webProviders } from "@/providers/stores/webProviders";
import { providerByStoreSlug } from "@/providers/stores";
import type { ProviderProduct, StoreProvider } from "@/providers/stores/types";
import {
  areVariantSpecsCompatible,
  extractVariantSpecs,
  formatVariantSuffix,
  resolveProductIdentity,
  slugify,
  type VariantSpecs,
} from "@/lib/utils";
import { normalizeCategorySlug, isFoodProduct } from "@/data/categories";

export type RefreshTier = "all" | "hot" | "comparable" | "longtail" | "recovery";
export type ConcreteRefreshTier = Exclude<RefreshTier, "all">;

export type RefreshMode = "normal" | "catchup";

export type SnapshotOptions = {
  limit?: number;
  tier?: RefreshTier;
  mode?: RefreshMode;
  maxPerStore?: number;
  /** Si el último refresh exitoso (con updated>0 o no_offers) es más reciente que esto, omite sin consumir proveedores ni cupo. */
  onlyIfStaleMinutes?: number;
  concurrency?: number;
  maxDurationMs?: number;
  bypassLock?: boolean;
  /** Permite fijar la fecha actual en pruebas controladas. */
  now?: Date;
  /** Permite inyectar un resolver de proveedor en pruebas aisladas. */
  resolveProvider?: (slug: string) => StoreProvider | undefined;
  /** Lista explícita de slugs elegibles (solo si se inyecta `resolveProvider`). */
  providerSlugs?: string[];
};

export type SnapshotResult = {
  status: "completed" | "database_unavailable" | "error" | "no_offers" | "skipped";
  reason?: string;
  ageMinutes?: number;
  tier?: RefreshTier;
  mode?: RefreshMode;
  byTier?: Record<ConcreteRefreshTier, number>;
  processed: number;
  updated: number;
  errors: number;
  outliers: number;
  restocked?: number;
  markedUnavailable?: number;
  starvedCleared?: number;
  updatedProductsCount?: number;
  /** IDs internos de productos con cambio de precio o reposición (no serializar en respuestas públicas). */
  updatedProductIds?: string[];
  stoppedByBudget?: boolean;
};

export type PersistOfferViewResult =
  | { ok: true; slug: string }
  | {
      ok: false;
      slug: null;
      reason: "demo" | "filtered" | "deleted" | "database_unavailable" | "error";
    };

export type PersistSearchGroupInput = {
  slug: string;
  canonicalKey?: string | null;
  offers: ProviderProduct[];
};

export type PersistSearchSummary = {
  persistedSlugs: Map<string, string>;
  failedSlugs: Set<string>;
  databaseStatus: "ok" | "database_unavailable" | "error";
};

const OUTLIER_LOWER_RATIO = 0.5;
const OUTLIER_UPPER_RATIO = 1.5;
const DEFAULT_SEARCH_PERSIST_TIMEOUT_MS = 4_500;

function isOutlier(newPrice: number, lastPrice: number) {
  if (lastPrice <= 0) return false;
  return newPrice < lastPrice * OUTLIER_LOWER_RATIO || newPrice > lastPrice * OUTLIER_UPPER_RATIO;
}

function getStoreBaseUrl(productUrl: string): string {
  try {
    const u = new URL(productUrl);
    return u.origin;
  } catch {
    return productUrl;
  }
}

function pickOfferBreakdownFields(offer: ProviderProduct) {
  return {
    ...(offer.listPrice !== undefined ? { listPrice: offer.listPrice } : {}),
    ...(offer.cashPrice !== undefined ? { cashPrice: offer.cashPrice } : {}),
    ...(offer.transferPrice !== undefined ? { transferPrice: offer.transferPrice } : {}),
    ...(offer.installmentsCount !== undefined ? { installmentsCount: offer.installmentsCount } : {}),
    ...(offer.installmentAmount !== undefined ? { installmentAmount: offer.installmentAmount } : {}),
    ...(offer.installmentsInterestFree !== undefined
      ? { installmentsInterestFree: offer.installmentsInterestFree }
      : {}),
    ...(offer.totalFinancedPrice !== undefined ? { totalFinancedPrice: offer.totalFinancedPrice } : {}),
    ...(offer.shippingCost !== undefined ? { shippingCost: offer.shippingCost } : {}),
    ...(offer.freeShipping !== undefined ? { freeShipping: offer.freeShipping } : {}),
    ...(offer.ean !== undefined ? { ean: offer.ean } : {}),
    ...(offer.sku !== undefined ? { sku: offer.sku } : {}),
    ...(offer.matchConfidence !== undefined ? { matchConfidence: offer.matchConfidence } : {}),
    ...(offer.priceVerified !== undefined ? { priceVerified: offer.priceVerified } : {}),
  };
}

// Límite defensivo de ofertas a persistir por búsqueda (evita inflar la DB).
const MAX_PERSIST_PER_SEARCH = 30;

async function ensureStore(
  prisma: Prisma.TransactionClient,
  slug: string,
  name: string,
  baseUrl: string,
) {
  return prisma.store.upsert({
    where: { slug },
    create: { slug, name, baseUrl, active: true, hasAffiliate: false, affiliateEnabled: false },
    update: { slug },
  });
}

async function ensureCategory(
  prisma: Prisma.TransactionClient,
  slug: string,
  name: string,
) {
  return prisma.category.upsert({
    where: { slug },
    create: { slug, name, active: true },
    update: { slug },
  });
}

function hasIncompatibleSiblingOffers(
  offers: Array<{ id: string; title: string }>,
  offerSpecs: VariantSpecs,
  excludeOfferId?: string,
) {
  return offers.some((candidate) => {
    if (excludeOfferId && candidate.id === excludeOfferId) return false;
    return !areVariantSpecsCompatible(extractVariantSpecs(candidate.title), offerSpecs);
  });
}

function buildDisambiguatedSlug(
  baseSlug: string,
  offer: ProviderProduct,
  offerSpecs: VariantSpecs,
) {
  const variantSuffix = formatVariantSuffix(offerSpecs);
  if (variantSuffix && !baseSlug.endsWith(variantSuffix)) {
    return `${baseSlug}-${variantSuffix}`;
  }
  const storeSuffix = slugify(offer.storeSlug);
  if (storeSuffix && !baseSlug.endsWith(storeSuffix)) {
    return `${baseSlug}-${storeSuffix}`;
  }
  return `${baseSlug}-${slugify(offer.externalId)}`;
}

async function ensureProductForVariant(
  prisma: Prisma.TransactionClient,
  offer: ProviderProduct,
  categoryId: string,
  storeId: string,
  targetSlug: string,
  canonicalKey: string | null,
  offerSpecs: VariantSpecs,
) {
  let candidateSlug = targetSlug;

  const existingBySlug = await prisma.product.findUnique({
    where: { slug: candidateSlug },
    include: {
      offers: {
        where: { isDemo: false },
        select: { id: true, storeId: true, title: true },
      },
    },
  });

  if (existingBySlug) {
    if (existingBySlug.deletedAt) {
      return existingBySlug;
    }

    const incompatibleVariant = hasIncompatibleSiblingOffers(
      existingBySlug.offers,
      offerSpecs,
    );
    const unverifiedCrossStoreCollision =
      canonicalKey === null &&
      existingBySlug.offers.some((existingOffer) => existingOffer.storeId !== storeId);

    if (!incompatibleVariant && !unverifiedCrossStoreCollision) {
      if (!existingBySlug.imageUrl && offer.imageUrl) {
        return prisma.product.update({
          where: { id: existingBySlug.id },
          data: { imageUrl: offer.imageUrl },
        });
      }
      return existingBySlug;
    }

    candidateSlug = buildDisambiguatedSlug(targetSlug, offer, offerSpecs);
  }

  return prisma.product.upsert({
    where: { slug: candidateSlug },
    create: {
      slug: candidateSlug,
      name: offer.name,
      normalizedName: offer.normalizedName,
      brand: offer.brand ?? null,
      model: offer.model ?? null,
      ean: offer.ean ?? null,
      mpn: offer.sku ?? null,
      variantKey: formatVariantSuffix(offerSpecs) || null,
      categoryId,
      imageUrl: offer.imageUrl ?? null,
      isDemo: false,
      nextDiscoveryAt: new Date(Date.now() + 6 * 60 * 60 * 1000),
    },
    update: {
      slug: candidateSlug,
      ...(offer.imageUrl ? { imageUrl: offer.imageUrl } : {}),
      ...(offer.ean ? { ean: offer.ean } : {}),
    },
  });
}

async function upsertOffer(
  prisma: Prisma.TransactionClient,
  offer: ProviderProduct,
  categoryId: string,
  storeId: string,
  targetSlug: string,
  canonicalKey: string | null,
  offerSpecs: VariantSpecs,
) {
  const existing = await prisma.productOffer.findFirst({
    where: { storeId, externalId: offer.externalId },
    include: {
      product: {
        include: {
          offers: {
            where: { isDemo: false },
            select: { id: true, storeId: true, title: true },
          },
        },
      },
    },
  });

  if (existing && !existing.product.deletedAt && !existing.product.isDemo) {
    const existingHasConflict = hasIncompatibleSiblingOffers(
      existing.product.offers,
      offerSpecs,
      existing.id,
    );
    const existingHasUnverifiedCrossStore =
      canonicalKey === null &&
      existing.product.offers.some(
        (sibling) => sibling.id !== existing.id && sibling.storeId !== storeId,
      );

    // Preservamos el Product existente si sigue siendo coherente y no hay clave
    // canónica nueva que justifique consolidar: así no rompemos enlaces válidos
    // previos (ej. msi-rtx5070) ni partimos su historial.
    const shouldKeepExistingProduct =
      (existing.product.slug === targetSlug &&
        !existingHasConflict &&
        !existingHasUnverifiedCrossStore) ||
      (!existingHasConflict &&
        !existingHasUnverifiedCrossStore &&
        canonicalKey === null);

    if (existing.isDemo) {
      return null;
    }

    if (shouldKeepExistingProduct) {
      if (existing.lastCheckedAt && existing.lastCheckedAt >= offer.lastCheckedAt) {
        return { product: existing.product, productOffer: existing, skippedWrite: true };
      }
      const updatedOffer = await prisma.productOffer.update({
        where: { id: existing.id },
        data: {
          title: offer.title,
          price: offer.price,
          ...pickOfferBreakdownFields(offer),
          productUrl: offer.productUrl,
          imageUrl: offer.imageUrl ?? existing.imageUrl,
          available: offer.available,
          lastCheckedAt: offer.lastCheckedAt,
          consecutiveFailures: 0,
          lastError: null,
        },
      });
      return { product: existing.product, productOffer: updatedOffer, skippedWrite: false };
    }
  }

  const product = await ensureProductForVariant(
    prisma,
    offer,
    categoryId,
    storeId,
    targetSlug,
    canonicalKey,
    offerSpecs,
  );

  if (product.deletedAt) {
    return null;
  }

  if (existing) {
    if (existing.isDemo) {
      return null;
    }
    if (existing.lastCheckedAt && existing.lastCheckedAt >= offer.lastCheckedAt) {
      return { product: existing.product, productOffer: existing, skippedWrite: true };
    }
    const updatedOffer = await prisma.productOffer.update({
      where: { id: existing.id },
      data: {
        productId: product.id,
        title: offer.title,
        price: offer.price,
        ...pickOfferBreakdownFields(offer),
        productUrl: offer.productUrl,
        imageUrl: offer.imageUrl ?? existing.imageUrl,
        available: offer.available,
        lastCheckedAt: offer.lastCheckedAt,
        consecutiveFailures: 0,
        lastError: null,
      },
    });
    return { product, productOffer: updatedOffer, skippedWrite: false };
  }

  const createdOffer = await prisma.productOffer.create({
    data: {
      productId: product.id,
      storeId,
      externalId: offer.externalId,
      title: offer.title,
      price: offer.price,
      ...pickOfferBreakdownFields(offer),
      currency: offer.currency,
      productUrl: offer.productUrl,
      imageUrl: offer.imageUrl ?? null,
      available: offer.available,
      condition: offer.condition,
      isDemo: false,
      lastCheckedAt: offer.lastCheckedAt,
    },
  });

  return { product, productOffer: createdOffer, skippedWrite: false };
}

async function recordTodayPriceHistory(
  prisma: Prisma.TransactionClient,
  offerId: string,
  productId: string,
  storeId: string,
  offer: ProviderProduct,
  source: string,
) {
  const dayStart = new Date(offer.lastCheckedAt);
  dayStart.setUTCHours(0, 0, 0, 0);

  const existingToday = await prisma.priceHistory.findFirst({
    where: { offerId, recordedAt: { gte: dayStart }, isDemo: false },
  });

  if (!existingToday) {
    await prisma.priceHistory.create({
      data: {
        productId,
        storeId,
        offerId,
        price: offer.price,
        currency: offer.currency,
        source,
        isDemo: false,
        recordedAt: offer.lastCheckedAt,
      },
    });
  }
}

export async function persistProductOfferViewResult(
  offer: ProviderProduct,
  opts?: {
    preferredSlug?: string;
    canonicalKey?: string | null;
    prismaClient?: ReturnType<typeof getPrismaClient>;
  },
): Promise<PersistOfferViewResult> {
  if (offer.isDemo || !offer.externalId) {
    return { ok: false, slug: null, reason: "demo" };
  }
  if (!offer.available || offer.currency !== "ARS" || !(offer.price > 0)) {
    return { ok: false, slug: null, reason: "filtered" };
  }
  // Sin alimentos por ahora: red de seguridad central para que ni la búsqueda en
  // vivo (súper Día/Vea/Jumbo/Carrefour/Más Online) meta comida en el catálogo.
  if (isFoodProduct(offer.name)) {
    return { ok: false, slug: null, reason: "filtered" };
  }

  const prisma = opts?.prismaClient !== undefined ? opts.prismaClient : getPrismaClient();

  if (!prisma) {
    return { ok: false, slug: null, reason: "database_unavailable" };
  }

  try {
    const runInTx = <T>(
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> =>
      typeof prisma.$transaction === "function"
        ? prisma.$transaction(fn)
        : fn(prisma);

    return await runInTx(async (tx): Promise<PersistOfferViewResult> => {
      const store = await ensureStore(
        tx,
        offer.storeSlug,
        offer.storeName,
        getStoreBaseUrl(offer.productUrl),
      );

      if (store.deletedAt || store.isDemo || !store.active) {
        return { ok: false, slug: null, reason: "deleted" };
      }

      const categorySlug = normalizeCategorySlug({
        name: offer.name,
        slug: offer.categorySlug,
      }) ?? "general";
      const category = await ensureCategory(tx, categorySlug, categorySlug);

      if (category.deletedAt) {
        return { ok: false, slug: null, reason: "deleted" };
      }

      const identity = resolveProductIdentity({
        brand: offer.brand,
        ean: offer.ean,
        name: offer.name,
        slug: offer.slug,
        storeSlug: offer.storeSlug,
        title: offer.title,
      });
      const targetSlug = opts?.preferredSlug ?? identity.slug;
      const canonicalKey =
        opts?.canonicalKey !== undefined ? opts.canonicalKey : identity.canonicalKey;

      const upserted = await upsertOffer(
        tx,
        offer,
        category.id,
        store.id,
        targetSlug,
        canonicalKey,
        identity.specs,
      );

      if (!upserted || upserted.product.isDemo || upserted.product.deletedAt) {
        return { ok: false, slug: null, reason: "deleted" };
      }

      if (!upserted.skippedWrite) {
        await recordTodayPriceHistory(
          tx,
          upserted.productOffer.id,
          upserted.product.id,
          store.id,
          offer,
          `${offer.provider}-view`,
        );
      }

      return { ok: true, slug: upserted.product.slug };
    });
  } catch (error) {
    logger.error("Unable to persist product offer view.", {
      error,
      route: "priceSnapshotService.persistProductOfferViewResult",
      metadata: { storeSlug: offer.storeSlug },
    });
    return { ok: false, slug: null, reason: "error" };
  }
}

// Una respuesta explícita de falta de stock invalida la copia anterior.
// Un timeout o una página ambigua nunca desactiva una oferta.
export async function markSoldOut(offers: ProviderProduct[]) {
  const prisma = getPrismaClient();
  if (!prisma) return;
  for (const item of offers.filter((o) => !o.available && !o.isDemo && o.externalId).slice(0, MAX_PERSIST_PER_SEARCH)) {
    try {
      await prisma.productOffer.updateMany({
        where: {
          externalId: item.externalId,
          store: { slug: item.storeSlug, isDemo: false },
          isDemo: false,
          available: true,
          lastCheckedAt: { lt: item.lastCheckedAt },
        },
        data: { available: false, lastCheckedAt: item.lastCheckedAt },
      });
    } catch {
      logger.warn("No se pudo actualizar la disponibilidad.");
    }
  }
}

// Persiste en DB (cualquier provider real) para que el cron tenga qué actualizar.
export async function persistProductOfferView(offer: ProviderProduct): Promise<void> {
  await persistProductOfferViewResult(offer);
}

// Persiste los grupos visibles de una búsqueda respetando identidad de variante
// y devolviendo qué slugs quedaron efectivamente guardados en la base.
export async function persistSearchResultGroups(
  groups: PersistSearchGroupInput[],
  opts?: {
    maxOffers?: number;
    timeoutMs?: number;
    persistOffer?: (
      offer: ProviderProduct,
      options?: { preferredSlug?: string; canonicalKey?: string | null },
    ) => Promise<PersistOfferViewResult>;
  },
): Promise<PersistSearchSummary> {
  const maxOffers = opts?.maxOffers ?? MAX_PERSIST_PER_SEARCH;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_SEARCH_PERSIST_TIMEOUT_MS;
  const persistOffer = opts?.persistOffer ?? persistProductOfferViewResult;

  const persistedSlugs = new Map<string, string>();
  const failedSlugs = new Set<string>();
  let databaseStatus: PersistSearchSummary["databaseStatus"] = "ok";

  const seenOfferKeys = new Set<string>();
  let persistedOfferCount = 0;
  let consecutiveDbErrors = 0;
  const deadline = Date.now() + timeoutMs;

  // Primera pasada: asegurar al menos una oferta por ficha visible para que
  // cada «Ver comparación» abra al primer clic antes de agotar el cupo.
  const firstPassOffers = groups.map((group) =>
    group.offers.find((offer) => !offer.isDemo && Boolean(offer.externalId)) ?? null,
  );

  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index];
    const offer = firstPassOffers[index];
    if (!offer) continue;

    const offerKey = `${offer.storeSlug}:${offer.externalId}`;
    if (seenOfferKeys.has(offerKey)) continue;
    seenOfferKeys.add(offerKey);

    if (
      persistedOfferCount >= maxOffers ||
      Date.now() >= deadline ||
      databaseStatus === "database_unavailable" ||
      consecutiveDbErrors >= 2
    ) {
      failedSlugs.add(group.slug);
      continue;
    }

    persistedOfferCount += 1;
    const result = await persistOffer(offer, {
      preferredSlug: group.slug,
      canonicalKey: group.canonicalKey,
    });

    if (result.ok) {
      consecutiveDbErrors = 0;
      persistedSlugs.set(group.slug, result.slug);
      failedSlugs.delete(group.slug);
    } else {
      failedSlugs.add(group.slug);
      if (result.reason === "database_unavailable") {
        databaseStatus = "database_unavailable";
      } else if (result.reason === "error") {
        databaseStatus = "error";
        consecutiveDbErrors += 1;
      }
    }
  }

  // Segunda pasada: completar ofertas adicionales de cada grupo dentro del cupo.
  for (const group of groups) {
    let groupPersistedSlug = persistedSlugs.get(group.slug) ?? null;

    for (const offer of group.offers) {
      if (offer.isDemo || !offer.externalId) continue;
      const offerKey = `${offer.storeSlug}:${offer.externalId}`;
      if (seenOfferKeys.has(offerKey)) continue;
      seenOfferKeys.add(offerKey);

      if (
        persistedOfferCount >= maxOffers ||
        Date.now() >= deadline ||
        databaseStatus === "database_unavailable" ||
        consecutiveDbErrors >= 2
      ) {
        if (!groupPersistedSlug) failedSlugs.add(group.slug);
        break;
      }

      persistedOfferCount += 1;
      const result = await persistOffer(offer, {
        preferredSlug: groupPersistedSlug ?? group.slug,
        canonicalKey: group.canonicalKey,
      });

      if (result.ok) {
        consecutiveDbErrors = 0;
        if (!groupPersistedSlug) {
          groupPersistedSlug = result.slug;
          persistedSlugs.set(group.slug, result.slug);
          failedSlugs.delete(group.slug);
        }
      } else if (result.reason === "database_unavailable") {
        databaseStatus = "database_unavailable";
        break;
      } else if (result.reason === "error") {
        databaseStatus = "error";
        consecutiveDbErrors += 1;
      }
    }

    if (!groupPersistedSlug && group.offers.length > 0) {
      failedSlugs.add(group.slug);
    }
  }

  return { persistedSlugs, failedSlugs, databaseStatus };
}

// Compatibilidad: persiste un lote plano de ofertas reales (deduplicado y acotado).
export async function persistSearchResults(offers: ProviderProduct[]): Promise<void> {
  const unique = new Map<string, ProviderProduct>();
  for (const offer of offers) {
    if (offer.isDemo || !offer.externalId) continue;
    unique.set(`${offer.storeSlug}:${offer.externalId}`, offer);
  }

  // Secuencial a propósito: upserts paralelos de Store/Category/Product
  // compartidos producen carreras (unique violation) porque el upsert de
  // Prisma no es atómico. Esperar el guardado permite abrir la ficha al primer clic.
  const capped = Array.from(unique.values()).slice(0, MAX_PERSIST_PER_SEARCH);
  for (const offer of capped) {
    await persistProductOfferViewResult(offer);
  }
}

const TIER_STALE_HOURS: Record<ConcreteRefreshTier, number> = {
  hot: 6,
  comparable: 24,
  longtail: 72,
  recovery: 168,
};
// Productos seguidos por un usuario o con alerta activa (no pausada) reciben
// cadencia acelerada (1 h si disponibles, 24 h si agotados) y van primero en el lote.
const WATCHED_HOT_STALE_HOURS = 1;
const WATCHED_RECOVERY_STALE_HOURS = 24;

const TIER_ORDER: ConcreteRefreshTier[] = ["hot", "comparable", "longtail", "recovery"];
const DEFAULT_REFRESH_MAX_RUNS_PER_DAY = 96;
const STALE_REFRESH_LOCK_MS = 15 * 60_000;

/**
 * Reserva cuotas mínimas por nivel para `tier="all"` (45% hot, 30% comparable,
 * 20% longtail, 5% recovery) evitando que los productos menos populares queden
 * permanentemente relegados cuando `hot` o `comparable` están cargados.
 * Los cupos no usados por un nivel se redistribuyen en una segunda pasada.
 */
export function allocateTierQuotas(limit: number): Record<ConcreteRefreshTier, number> {
  const safe = Math.max(1, Math.floor(limit));
  if (safe < 4) {
    return {
      hot: 1,
      comparable: safe >= 2 ? 1 : 0,
      longtail: safe >= 3 ? 1 : 0,
      recovery: 0,
    };
  }
  const recovery = Math.max(1, Math.round(safe * 0.05));
  const longtail = Math.max(1, Math.round(safe * 0.2));
  const comparable = Math.max(1, Math.round(safe * 0.3));
  const hot = Math.max(1, safe - comparable - longtail - recovery);
  return { hot, comparable, longtail, recovery };
}

function interleaveByStore<T extends { storeId: string }>(items: T[]): T[] {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const list = buckets.get(item.storeId) ?? [];
    list.push(item);
    buckets.set(item.storeId, list);
  }
  const queues = Array.from(buckets.values());
  const result: T[] = [];
  let added = true;
  while (added) {
    added = false;
    for (const queue of queues) {
      const next = queue.shift();
      if (next) {
        result.push(next);
        added = true;
      }
    }
  }
  return result;
}

/**
 * Limita cuántas ofertas de una misma tienda entran en un único lote para no
 * disparar bloqueos 403 durante recuperaciones de backlog (p. ej. 2.331 atrasadas).
 */
export function applyPerStoreCap<T extends { storeId: string }>(
  items: T[],
  maxPerStore: number,
): T[] {
  if (!Number.isFinite(maxPerStore) || maxPerStore <= 0) return items;
  const counts = new Map<string, number>();
  const out: T[] = [];
  for (const item of items) {
    const next = (counts.get(item.storeId) ?? 0) + 1;
    if (next > maxPerStore) continue;
    counts.set(item.storeId, next);
    out.push(item);
  }
  return out;
}

function allocateCatchUpQuotas(limit: number): Record<ConcreteRefreshTier, number> {
  const safe = Math.max(1, Math.floor(limit));
  if (safe < 4) return allocateTierQuotas(safe);
  const recovery = Math.max(1, Math.round(safe * 0.05));
  const comparable = Math.max(1, Math.round(safe * 0.2));
  const longtail = Math.max(1, Math.round(safe * 0.3));
  const hot = Math.max(1, safe - comparable - longtail - recovery);
  return { hot, comparable, longtail, recovery };
}

async function queryTierDueIds(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
  storeIds: string[],
  currentTier: ConcreteRefreshTier,
  take: number,
  excludeIds: string[],
  nowMs: number,
): Promise<string[]> {
  if (take <= 0) return [];
  const cutoff = new Date(nowMs - TIER_STALE_HOURS[currentTier] * 3_600_000);
  const starvationCutoff = new Date(nowMs - 7 * 24 * 3_600_000);
  const hasExcludes = excludeIds.length > 0;
  const fetchLimit = hasExcludes ? take + Math.min(excludeIds.length, 200) : take;
  let rows: Array<{ id: string }> = [];

  if (currentTier === "hot") {
    const watchedCutoff = new Date(nowMs - WATCHED_HOT_STALE_HOURS * 3_600_000);
    rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT o.id
      FROM "ProductOffer" o
      JOIN "Product" p ON p.id = o."productId"
      WHERE o."storeId" = ANY(${storeIds}::uuid[])
        AND o."isDemo" = false AND o.available = true AND o."externalId" IS NOT NULL
        AND p."deletedAt" IS NULL AND p."isDemo" = false
        AND (
          (
            (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${watchedCutoff})
            AND (
              EXISTS (SELECT 1 FROM "TrackedProduct" tp WHERE tp."productId" = p.id)
              OR EXISTS (SELECT 1 FROM "Alert" a WHERE a."productId" = p.id AND a.active = true AND a.paused = false)
            )
          )
          OR (
            (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${cutoff})
            AND p."searchHits" > 0
          )
        )
      ORDER BY
        CASE
          WHEN EXISTS (SELECT 1 FROM "TrackedProduct" tp WHERE tp."productId" = p.id)
            OR EXISTS (SELECT 1 FROM "Alert" a WHERE a."productId" = p.id AND a.active = true AND a.paused = false)
          THEN 0
          ELSE 1
        END,
        o."lastCheckedAt" ASC NULLS FIRST,
        p."searchHits" DESC
      LIMIT ${fetchLimit}
    `;
  } else if (currentTier === "comparable") {
    rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT o.id
      FROM "ProductOffer" o
      JOIN "Product" p ON p.id = o."productId"
      WHERE o."storeId" = ANY(${storeIds}::uuid[])
        AND o."isDemo" = false AND o.available = true AND o."externalId" IS NOT NULL
        AND p."deletedAt" IS NULL AND p."isDemo" = false
        AND (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${cutoff})
        AND (
          SELECT COUNT(DISTINCT o2."storeId")
          FROM "ProductOffer" o2
          WHERE o2."productId" = o."productId" AND o2."isDemo" = false AND o2.available = true
        ) >= 2
      ORDER BY
        CASE WHEN o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${starvationCutoff} THEN 0 ELSE 1 END,
        o."lastCheckedAt" ASC NULLS FIRST
      LIMIT ${fetchLimit}
    `;
  } else if (currentTier === "longtail") {
    // Prioriza primero cualquier oferta disponible con >=7 días sin revisar (anti-inanición).
    rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT o.id
      FROM "ProductOffer" o
      JOIN "Product" p ON p.id = o."productId"
      WHERE o."storeId" = ANY(${storeIds}::uuid[])
        AND o."isDemo" = false AND o.available = true AND o."externalId" IS NOT NULL
        AND p."deletedAt" IS NULL AND p."isDemo" = false
        AND (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${cutoff})
      ORDER BY
        CASE WHEN o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${starvationCutoff} THEN 0 ELSE 1 END,
        o."lastCheckedAt" ASC NULLS FIRST,
        o."createdAt" ASC
      LIMIT ${fetchLimit}
    `;
  } else {
    const watchedRecoveryCutoff = new Date(nowMs - WATCHED_RECOVERY_STALE_HOURS * 3_600_000);
    rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT o.id
      FROM "ProductOffer" o
      JOIN "Product" p ON p.id = o."productId"
      WHERE o."storeId" = ANY(${storeIds}::uuid[])
        AND o."isDemo" = false AND o.available = false AND o."externalId" IS NOT NULL
        AND o."consecutiveFailures" < 5
        AND p."deletedAt" IS NULL AND p."isDemo" = false
        AND (
          (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${cutoff})
          OR (
            (o."lastCheckedAt" IS NULL OR o."lastCheckedAt" < ${watchedRecoveryCutoff})
            AND (
              EXISTS (SELECT 1 FROM "TrackedProduct" tp WHERE tp."productId" = p.id)
              OR EXISTS (SELECT 1 FROM "Alert" a WHERE a."productId" = p.id AND a.active = true AND a.paused = false)
            )
          )
        )
      ORDER BY
        CASE
          WHEN EXISTS (SELECT 1 FROM "TrackedProduct" tp WHERE tp."productId" = p.id)
            OR EXISTS (SELECT 1 FROM "Alert" a WHERE a."productId" = p.id AND a.active = true AND a.paused = false)
          THEN 0
          ELSE 1
        END,
        o."lastCheckedAt" ASC NULLS FIRST
      LIMIT ${fetchLimit}
    `;
  }

  const excluded = new Set(excludeIds);
  const out: string[] = [];
  for (const row of rows) {
    if (!excluded.has(row.id)) {
      out.push(row.id);
      if (out.length >= take) break;
    }
  }
  return out;
}

async function selectDueOfferIds(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
  storeIds: string[],
  tier: RefreshTier,
  limit: number,
  nowMs: number,
  mode: RefreshMode = "normal",
): Promise<{ ids: string[]; byTier: Record<ConcreteRefreshTier, number> }> {
  const byTier: Record<ConcreteRefreshTier, number> = { hot: 0, comparable: 0, longtail: 0, recovery: 0 };
  if (storeIds.length === 0 || limit <= 0) return { ids: [], byTier };

  if (tier !== "all") {
    const ids = await queryTierDueIds(prisma, storeIds, tier, limit, [], nowMs);
    byTier[tier] = ids.length;
    return { ids, byTier };
  }

  const picked: string[] = [];
  const quotas = mode === "catchup" ? allocateCatchUpQuotas(limit) : allocateTierQuotas(limit);
  const exhausted = new Set<ConcreteRefreshTier>();

  // Pasada 1: cuota reservada garantizada por tier (ningún tier queda relegado).
  for (const currentTier of TIER_ORDER) {
    const quota = quotas[currentTier];
    if (quota <= 0) continue;
    const ids = await queryTierDueIds(prisma, storeIds, currentTier, quota, picked, nowMs);
    picked.push(...ids);
    byTier[currentTier] += ids.length;
    if (ids.length < quota) exhausted.add(currentTier);
  }

  // Pasada 2: spillover para aprovechar cupos libres sin desperdiciar el lote.
  for (const currentTier of TIER_ORDER) {
    const remaining = limit - picked.length;
    if (remaining <= 0) break;
    if (exhausted.has(currentTier)) continue;
    const ids = await queryTierDueIds(prisma, storeIds, currentTier, remaining, picked, nowMs);
    picked.push(...ids);
    byTier[currentTier] += ids.length;
  }

  return { ids: picked, byTier };
}

/**
 * Devuelve cuántos minutos pasaron desde el último `refreshPrices` exitoso con avance real
 * (updated > 0 o processed === 0), o null si nunca corrió.
 */
export async function getLastFreshRefreshAgeMinutes(now: Date = new Date()): Promise<number | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    const lastFresh = await prisma.scrapeJob.findFirst({
      where: {
        action: "refreshPrices",
        status: { in: ["completed", "no_offers"] },
        OR: [{ updated: { gt: 0 } }, { processed: 0 }],
      },
      orderBy: [{ finishedAt: "desc" }, { startedAt: "desc" }],
      select: { finishedAt: true, startedAt: true },
    });
    const ts = lastFresh?.finishedAt ?? lastFresh?.startedAt ?? null;
    if (!ts) return null;
    return Math.max(0, (now.getTime() - ts.getTime()) / 60_000);
  } catch {
    return null;
  }
}

/**
 * Decide si `health-watch` debe disparar un respaldo automático de `refresh-prices`
 * (solo si la corrida principal falló o se retrasó más de `staleMinutes`, no hay
 * corrida activa, existen ofertas vencidas y el cooldown del respaldo lo permite).
 */
export async function acquireRefreshFallbackPermit(
  staleMinutes = 90,
  now: Date = new Date(),
): Promise<{ trigger: boolean; reason: string; ageMinutes: number | null }> {
  if (process.env.REFRESH_FALLBACK_DISABLED === "true") {
    return { trigger: false, reason: "disabled", ageMinutes: null };
  }
  const prisma = getPrismaClient();
  if (!prisma) return { trigger: false, reason: "database_unavailable", ageMinutes: null };

  const staleBefore = new Date(now.getTime() - STALE_REFRESH_LOCK_MS);
  const running = await prisma.scrapeJob
    .findFirst({
      where: { action: "refreshPrices", status: "running", startedAt: { gte: staleBefore } },
      select: { id: true },
    })
    .catch(() => null);
  if (running) return { trigger: false, reason: "already_running", ageMinutes: 0 };

  const ageMinutes = await getLastFreshRefreshAgeMinutes(now);
  if (ageMinutes !== null && ageMinutes < staleMinutes) {
    return { trigger: false, reason: "fresh_enough", ageMinutes: Math.round(ageMinutes) };
  }

  const overdueBefore = new Date(now.getTime() - 60 * 60_000);
  const hasDue = await prisma.productOffer
    .findFirst({
      where: {
        isDemo: false,
        externalId: { not: null },
        product: { isDemo: false, deletedAt: null },
        OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: overdueBefore } }],
      },
      select: { id: true },
    })
    .catch(() => null);
  if (!hasDue) {
    return {
      trigger: false,
      reason: "no_due_offers",
      ageMinutes: ageMinutes === null ? null : Math.round(ageMinutes),
    };
  }

  const permit = await acquireCronRunGuard({
    enabled: true,
    jobName: "refresh-prices-fallback",
    maxRunsPerDay: 24,
    minIntervalSeconds: 45 * 60,
    now,
  });
  if (!permit.allowed && permit.reason !== "guard_unavailable") {
    return {
      trigger: false,
      reason: permit.reason,
      ageMinutes: ageMinutes === null ? null : Math.round(ageMinutes),
    };
  }

  return {
    trigger: true,
    reason: ageMinutes === null ? "never_ran" : "stale",
    ageMinutes: ageMinutes === null ? null : Math.round(ageMinutes),
  };
}

// Llamado por el cron o worker dedicado. Refresca ofertas no-demo por prioridad
// progresiva con cuotas anti-inanición (hot → comparable → longtail → recovery),
// lock anti-superposición, intercalado por tienda, tope por tienda y tope de tiempo/concurrencia.
export async function snapshotCurrentPrices(
  options: SnapshotOptions = {},
): Promise<SnapshotResult> {
  const prisma = getPrismaClient();
  const tier: RefreshTier = options.tier ?? "all";
  const mode: RefreshMode = options.mode === "catchup" ? "catchup" : "normal";
  const defaultLimit = Number(process.env.REFRESH_BATCH_LIMIT ?? 120) || 120;
  const limit = Math.min(500, Math.max(1, options.limit ?? defaultLimit));
  const defaultMaxPerStore =
    Number(process.env.REFRESH_MAX_PER_STORE ?? "") || (mode === "catchup" ? 25 : 40);
  const maxPerStore = Math.min(
    200,
    Math.max(1, options.maxPerStore ?? defaultMaxPerStore),
  );
  const defaultConcurrency = Number(process.env.REFRESH_CONCURRENCY ?? 4) || 4;
  const concurrency = Math.min(10, Math.max(1, options.concurrency ?? defaultConcurrency));
  const defaultMaxMs = Number(process.env.REFRESH_MAX_DURATION_MS ?? 45_000) || 45_000;
  const maxDurationMs = Math.min(600_000, Math.max(5_000, options.maxDurationMs ?? defaultMaxMs));

  if (!prisma) {
    return { status: "database_unavailable", tier, mode, processed: 0, updated: 0, errors: 0, outliers: 0 };
  }

  const nowDate = options.now ?? new Date();
  const now = nowDate.getTime();
  const starvationThresholdMs = now - 7 * 24 * 3_600_000;

  // Modo respaldo: salir antes de consumir lock/cupo/proveedores si el cron principal está al día.
  if (options.onlyIfStaleMinutes && options.onlyIfStaleMinutes > 0) {
    const ageMinutes = await getLastFreshRefreshAgeMinutes(nowDate);
    if (ageMinutes !== null && ageMinutes < options.onlyIfStaleMinutes) {
      return {
        status: "skipped",
        reason: "fresh_enough",
        ageMinutes: Math.round(ageMinutes),
        tier,
        mode,
        processed: 0,
        updated: 0,
        errors: 0,
        outliers: 0,
      };
    }
  }

  const jobStart = Date.now();
  const deadline = jobStart + maxDurationMs;

  if (!options.bypassLock) {
    const maxRunsPerDay = Math.min(
      480,
      Math.max(1, Number(process.env.REFRESH_MAX_RUNS_PER_DAY ?? DEFAULT_REFRESH_MAX_RUNS_PER_DAY) || DEFAULT_REFRESH_MAX_RUNS_PER_DAY),
    );
    const lockSeconds = Math.max(60, Math.ceil(maxDurationMs / 1000) + 15);
    const permit = await acquireCronRunGuard({
      enabled: true,
      jobName: "refresh-prices-lock",
      maxRunsPerDay,
      minIntervalSeconds: lockSeconds,
    });
    if (!permit.allowed && permit.reason !== "guard_unavailable") {
      return {
        status: "skipped",
        reason: permit.reason === "budget_exhausted" ? "daily_budget_exhausted" : "cooldown",
        tier,
        processed: 0,
        updated: 0,
        errors: 0,
        outliers: 0,
      };
    }

    // Respaldo de lock en PostgreSQL (evita solapamientos aun sin Upstash) y
    // recuperación automática de corridas trabadas > 15 min.
    try {
      const staleBefore = new Date(jobStart - STALE_REFRESH_LOCK_MS);
      await prisma.scrapeJob.updateMany({
        where: { action: "refreshPrices", status: "running", startedAt: { lt: staleBefore } },
        data: { status: "error", finishedAt: new Date(jobStart) },
      });
      const activeJob = await prisma.scrapeJob.findFirst({
        where: { action: "refreshPrices", status: "running", startedAt: { gte: staleBefore } },
        select: { id: true },
      });
      if (activeJob) {
        return {
          status: "skipped",
          reason: "already_running",
          tier,
          processed: 0,
          updated: 0,
          errors: 0,
          outliers: 0,
        };
      }
    } catch (error) {
      logger.warn("Unable to check refreshPrices DB lock.", {
        error,
        route: "priceSnapshotService.snapshotCurrentPrices",
      });
    }
  }

  let job: { id: string } | null = null;

  try {
    job = await prisma.scrapeJob.create({
      data: {
        provider: "all",
        action: "refreshPrices",
        status: "running",
      },
      select: { id: true },
    });
  } catch (error) {
    logger.error("Unable to create scrape job.", {
      error,
      route: "priceSnapshotService.snapshotCurrentPrices",
    });
  }

  try {
    const resolveProvider =
      options.resolveProvider ?? ((slug: string) => providerByStoreSlug.get(slug));
    const providerSlugs =
      options.providerSlugs ??
      Array.from(providerByStoreSlug.keys()).filter((slug) =>
        process.env.WEB_DISCOVERY_DISABLED !== "true" || !webProviders.some((p) => p.name === slug),
      );
    const stores = await prisma.store.findMany({
      where: { slug: { in: providerSlugs }, deletedAt: null, active: true, isDemo: false },
    });
    const storeIdToSlug = new Map(stores.map((store) => [store.id, store.slug]));
    const blockedStoreIds = new Set(
      stores.filter((store) => store.blockedUntil && store.blockedUntil.getTime() > now).map((store) => store.id),
    );
    const eligibleStoreIds = stores
      .filter((store) => !blockedStoreIds.has(store.id))
      .map((store) => store.id);

    if (eligibleStoreIds.length === 0) {
      await finalizeJob(prisma, job, jobStart, "no_offers", 0, 0, 0, 0);
      return { status: "no_offers", tier, mode, processed: 0, updated: 0, errors: 0, outliers: 0 };
    }

    // Pedir un pequeño margen cuando hay varias tiendas para poder aplicar maxPerStore sin perder cupo.
    const candidateLimit =
      eligibleStoreIds.length >= 2 ? Math.min(500, Math.ceil(limit * 1.5)) : limit;
    const { ids: dueIds, byTier } = await selectDueOfferIds(
      prisma,
      eligibleStoreIds,
      tier,
      candidateLimit,
      now,
      mode,
    );
    if (dueIds.length === 0) {
      await finalizeJob(prisma, job, jobStart, "no_offers", 0, 0, 0, 0, { tier, mode, byTier });
      return { status: "no_offers", tier, mode, byTier, processed: 0, updated: 0, errors: 0, outliers: 0 };
    }

    const rawOffers = await prisma.productOffer.findMany({
      where: { id: { in: dueIds } },
    });
    const orderRank = new Map(dueIds.map((id, i) => [id, i]));
    rawOffers.sort((a, b) => (orderRank.get(a.id) ?? 0) - (orderRank.get(b.id) ?? 0));

    // Mantener ofertas seguidas / con alerta activa siempre al inicio del lote
    // para que un corte por maxDurationMs nunca las deje atrás.
    const batchProductIds = Array.from(new Set(rawOffers.map((o) => o.productId)));
    const [trackedRows, alertRows] =
      batchProductIds.length > 0
        ? await Promise.all([
            prisma.trackedProduct.findMany({
              where: { productId: { in: batchProductIds } },
              select: { productId: true },
            }),
            prisma.alert.findMany({
              where: { productId: { in: batchProductIds }, active: true, paused: false },
              select: { productId: true },
            }),
          ]).catch(() => [[], []] as const)
        : ([[], []] as const);
    const watchedProductIds = new Set([
      ...trackedRows.map((r) => r.productId),
      ...alertRows.map((r) => r.productId),
    ]);
    const watchedOffers = rawOffers.filter((o) => watchedProductIds.has(o.productId));
    const regularOffers = applyPerStoreCap(
      interleaveByStore(rawOffers.filter((o) => !watchedProductIds.has(o.productId))),
      maxPerStore,
    );
    const offers = [...interleaveByStore(watchedOffers), ...regularOffers].slice(0, limit);

    let processed = 0;
    let updated = 0;
    let errors = 0;
    let outliers = 0;
    let restocked = 0;
    let markedUnavailable = 0;
    let starvedCleared = 0;
    let stoppedByBudget = false;
    const updatedProductIds = new Set<string>();
    const unchangedDayStart = new Date(
      Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate()),
    );

    let cursor = 0;
    const processOne = async () => {
      while (cursor < offers.length) {
        if (Date.now() >= deadline) {
          stoppedByBudget = true;
          return;
        }
        const offer = offers[cursor++];
        processed += 1;
        try {
          if (blockedStoreIds.has(offer.storeId)) continue;
          const storeSlug = storeIdToSlug.get(offer.storeId);
          const provider = storeSlug ? resolveProvider(storeSlug) : undefined;
          if (!provider) {
            errors += 1;
            continue;
          }
          if (provider.blocked) {
            await prisma.productOffer.update({
              where: { id: offer.id },
              data: { available: false, lastCheckedAt: nowDate },
            });
            continue;
          }

          const currentPrice = await provider.getCurrentPrice({
            externalId: offer.externalId ?? undefined,
            lastKnownPrice: Number(offer.price),
            url: offer.productUrl,
          });

          const invalidAvailablePrice =
            Boolean(currentPrice?.available) &&
            (!Number.isFinite(currentPrice!.price) ||
              currentPrice!.price <= 0 ||
              currentPrice!.currency !== "ARS");

          if (!currentPrice || invalidAvailablePrice) {
            errors += 1;
            const nextFailures = (offer.consecutiveFailures ?? 0) + 1;
            await prisma.productOffer.update({
              where: { id: offer.id },
              data: {
                consecutiveFailures: nextFailures,
                lastError: invalidAvailablePrice
                  ? "Precio inválido o moneda no ARS."
                  : "Sin respuesta válida del proveedor.",
                ...(nextFailures >= 5
                  ? { available: false, lastCheckedAt: nowDate }
                  : { lastCheckedAt: nowDate }),
              },
            });
            continue;
          }

          const wasStarved =
            !offer.lastCheckedAt || offer.lastCheckedAt.getTime() < starvationThresholdMs;
          if (!currentPrice.available) {
            await prisma.productOffer.update({
              where: { id: offer.id },
              data: {
                available: false,
                lastCheckedAt: currentPrice.lastCheckedAt,
                consecutiveFailures: 0,
                lastError: null,
              },
            });
            updated += 1;
            markedUnavailable += 1;
            if (wasStarved) starvedCleared += 1;
            continue;
          }

          const lastPriceNumber = Number(offer.price);
          if (isOutlier(currentPrice.price, lastPriceNumber)) {
            outliers += 1;
            await prisma.providerLog.create({
              data: {
                storeId: offer.storeId,
                provider: storeSlug ?? "unknown",
                action: "cron.outlierDetected",
                status: "skipped",
                errorMessage: `Precio sospechoso ${currentPrice.price} vs último ${lastPriceNumber} (offer ${offer.id}).`,
              },
            });
            await prisma.productOffer.update({
              where: { id: offer.id },
              data: { lastCheckedAt: nowDate },
            });
            continue;
          }

          const wasUnavailable = !offer.available;
          await prisma.productOffer.update({
            where: { id: offer.id },
            data: {
              price: currentPrice.price,
              ...(currentPrice.listPrice !== undefined ? { listPrice: currentPrice.listPrice } : {}),
              ...(currentPrice.cashPrice !== undefined ? { cashPrice: currentPrice.cashPrice } : {}),
              ...(currentPrice.transferPrice !== undefined ? { transferPrice: currentPrice.transferPrice } : {}),
              ...(currentPrice.installmentsCount !== undefined ? { installmentsCount: currentPrice.installmentsCount } : {}),
              ...(currentPrice.installmentAmount !== undefined ? { installmentAmount: currentPrice.installmentAmount } : {}),
              ...(currentPrice.installmentsInterestFree !== undefined ? { installmentsInterestFree: currentPrice.installmentsInterestFree } : {}),
              ...(currentPrice.totalFinancedPrice !== undefined ? { totalFinancedPrice: currentPrice.totalFinancedPrice } : {}),
              available: currentPrice.available,
              lastCheckedAt: currentPrice.lastCheckedAt,
              consecutiveFailures: 0,
              lastError: null,
            },
          });

          // Si el precio cambió respecto de la última captura registrada, se guarda
          // de inmediato (evita perder bajas rápidas intradía en gráfico/alertas).
          // Si no cambió, basta 1 captura por día UTC para el índice.
          const priceChanged = Math.abs(currentPrice.price - lastPriceNumber) >= 0.01;
          let shouldRecordHistory = false;
          if (priceChanged) {
            const latestHistory = await prisma.priceHistory.findFirst({
              where: { offerId: offer.id, isDemo: false },
              orderBy: { recordedAt: "desc" },
              select: { price: true },
            });
            shouldRecordHistory =
              !latestHistory || Math.abs(Number(latestHistory.price) - currentPrice.price) >= 0.01;
          } else {
            const existingToday = await prisma.priceHistory.findFirst({
              where: { offerId: offer.id, recordedAt: { gte: unchangedDayStart }, isDemo: false },
              select: { id: true },
            });
            shouldRecordHistory = !existingToday;
          }

          if (shouldRecordHistory) {
            await prisma.priceHistory.create({
              data: {
                productId: offer.productId,
                storeId: offer.storeId,
                offerId: offer.id,
                price: currentPrice.price,
                currency: currentPrice.currency,
                source: `${storeSlug}-cron`,
                isDemo: false,
                recordedAt: options.now ? nowDate : undefined,
              },
            });
          }

          if (wasUnavailable) restocked += 1;
          if (wasStarved) starvedCleared += 1;
          if (priceChanged || wasUnavailable) updatedProductIds.add(offer.productId);
          updated += 1;
        } catch (error) {
          if (error instanceof MerchantCooldown) continue;
          errors += 1;
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, offers.length) }, () => processOne()));

    try {
      await prisma.providerLog.create({
        data: {
          provider: "all",
          action: "cron.refreshPrices",
          status: errors > 0 && updated === 0 ? "failed" : "success",
          errorMessage:
            errors > 0
              ? `tier=${tier}: ${errors} errores de ${processed} ofertas procesadas.`
              : stoppedByBudget
                ? `tier=${tier}: detenido por tope de tiempo tras ${processed}/${offers.length} ofertas.`
                : null,
        },
      });
    } catch (error) {
      logger.error("Unable to record refresh prices provider log.", {
        error,
        route: "priceSnapshotService.snapshotCurrentPrices",
      });
    }

    const updatedProductIdList = Array.from(updatedProductIds);
    await finalizeJob(prisma, job, jobStart, "completed", processed, updated, errors, outliers, {
      tier,
      mode,
      byTier,
      limit,
      maxPerStore,
      concurrency,
      stoppedByBudget,
      restocked,
      markedUnavailable,
      starvedCleared,
      updatedProductsCount: updatedProductIdList.length,
    });

    return {
      status: "completed",
      tier,
      mode,
      byTier,
      processed,
      updated,
      errors,
      outliers,
      restocked,
      markedUnavailable,
      starvedCleared,
      updatedProductsCount: updatedProductIdList.length,
      updatedProductIds: updatedProductIdList,
      stoppedByBudget,
    };
  } catch (error) {
    logger.error("Unable to snapshot current prices.", {
      error,
      route: "priceSnapshotService.snapshotCurrentPrices",
    });
    await finalizeJob(prisma, job, jobStart, "error", 0, 0, 1, 0);
    return { status: "error", tier, processed: 0, updated: 0, errors: 1, outliers: 0 };
  }
}

async function finalizeJob(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
  job: { id: string } | null,
  jobStart: number,
  status: SnapshotResult["status"],
  processed: number,
  updated: number,
  errors: number,
  outliers: number,
  metadata?: Record<string, unknown>,
) {
  if (!job) return;

  try {
    await prisma.scrapeJob.update({
      where: { id: job.id },
      data: {
        status,
        processed,
        updated,
        errors,
        outliers,
        finishedAt: new Date(),
        durationMs: Date.now() - jobStart,
        ...(metadata ? { metadata: metadata as never } : {}),
      },
    });
  } catch (error) {
    logger.error("Unable to finalize scrape job.", {
      error,
      route: "priceSnapshotService.finalizeJob",
    });
  }
}
