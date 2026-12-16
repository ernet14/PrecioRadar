import { getPrismaClient } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { providerByStoreSlug } from "@/providers/stores";
import type { ProviderProduct } from "@/providers/stores/types";
import {
  areVariantSpecsCompatible,
  extractVariantSpecs,
  formatVariantSuffix,
  resolveProductIdentity,
  slugify,
  type VariantSpecs,
} from "@/lib/utils";
import { normalizeCategorySlug, isFoodProduct } from "@/data/categories";

export type SnapshotResult = {
  status: "completed" | "database_unavailable" | "error" | "no_offers";
  processed: number;
  updated: number;
  errors: number;
  outliers: number;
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
    return new URL(productUrl).origin;
  } catch {
    return productUrl;
  }
}

// Límite defensivo de ofertas a persistir por búsqueda (evita inflar la DB).
const MAX_PERSIST_PER_SEARCH = 30;

async function ensureStore(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
  slug: string,
  name: string,
  baseUrl: string,
) {
  return prisma.store.upsert({
    where: { slug },
    create: { slug, name, baseUrl, active: true, hasAffiliate: false, affiliateEnabled: false },
    update: {},
  });
}

async function ensureCategory(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
  slug: string,
  name: string,
) {
  return prisma.category.upsert({
    where: { slug },
    create: { slug, name, active: true },
    update: {},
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
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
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
      categoryId,
      imageUrl: offer.imageUrl ?? null,
      isDemo: false,
    },
    update: offer.imageUrl ? { imageUrl: offer.imageUrl } : {},
  });
}

async function upsertOffer(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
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

    if (shouldKeepExistingProduct) {
      const updatedOffer = await prisma.productOffer.update({
        where: { id: existing.id },
        data: {
          title: offer.title,
          price: offer.price,
          productUrl: offer.productUrl,
          imageUrl: offer.imageUrl ?? existing.imageUrl,
          available: offer.available,
          lastCheckedAt: offer.lastCheckedAt,
        },
      });
      return { product: existing.product, productOffer: updatedOffer };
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
    const updatedOffer = await prisma.productOffer.update({
      where: { id: existing.id },
      data: {
        productId: product.id,
        title: offer.title,
        price: offer.price,
        productUrl: offer.productUrl,
        imageUrl: offer.imageUrl ?? existing.imageUrl,
        available: offer.available,
        lastCheckedAt: offer.lastCheckedAt,
      },
    });
    return { product, productOffer: updatedOffer };
  }

  const createdOffer = await prisma.productOffer.create({
    data: {
      productId: product.id,
      storeId,
      externalId: offer.externalId,
      title: offer.title,
      price: offer.price,
      currency: offer.currency,
      productUrl: offer.productUrl,
      imageUrl: offer.imageUrl ?? null,
      available: offer.available,
      condition: offer.condition,
      isDemo: false,
      lastCheckedAt: offer.lastCheckedAt,
    },
  });

  return { product, productOffer: createdOffer };
}

async function recordTodayPriceHistory(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
  offerId: string,
  productId: string,
  storeId: string,
  offer: ProviderProduct,
  source: string,
) {
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);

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
    const store = await ensureStore(
      prisma,
      offer.storeSlug,
      offer.storeName,
      getStoreBaseUrl(offer.productUrl),
    );

    if (store.deletedAt) {
      return { ok: false, slug: null, reason: "deleted" };
    }

    const categorySlug = normalizeCategorySlug({
      name: offer.name,
      slug: offer.categorySlug,
    }) ?? "general";
    const category = await ensureCategory(prisma, categorySlug, categorySlug);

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
      prisma,
      offer,
      category.id,
      store.id,
      targetSlug,
      canonicalKey,
      identity.specs,
    );

    if (!upserted) {
      return { ok: false, slug: null, reason: "deleted" };
    }

    await recordTodayPriceHistory(
      prisma,
      upserted.productOffer.id,
      upserted.product.id,
      store.id,
      offer,
      `${offer.provider}-view`,
    );

    return { ok: true, slug: upserted.product.slug };
  } catch (error) {
    logger.error("Unable to persist product offer view.", {
      error,
      route: "priceSnapshotService.persistProductOfferViewResult",
      metadata: { storeSlug: offer.storeSlug },
    });
    return { ok: false, slug: null, reason: "error" };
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

  for (const group of groups) {
    let groupPersistedSlug: string | null = null;
    let groupAttempted = false;

    for (const offer of group.offers) {
      if (offer.isDemo || !offer.externalId) continue;
      const offerKey = `${offer.storeSlug}:${offer.externalId}`;
      if (seenOfferKeys.has(offerKey)) continue;
      seenOfferKeys.add(offerKey);

      if (persistedOfferCount >= maxOffers || Date.now() >= deadline) {
        if (!groupPersistedSlug) failedSlugs.add(group.slug);
        break;
      }

      if (databaseStatus === "database_unavailable" || consecutiveDbErrors >= 2) {
        if (!groupPersistedSlug) failedSlugs.add(group.slug);
        break;
      }

      groupAttempted = true;
      persistedOfferCount += 1;

      const result = await persistOffer(offer, {
        preferredSlug: groupPersistedSlug ?? group.slug,
        canonicalKey: group.canonicalKey,
      });

      if (result.ok) {
        consecutiveDbErrors = 0;
        if (!groupPersistedSlug) groupPersistedSlug = result.slug;
      } else if (result.reason === "database_unavailable") {
        databaseStatus = "database_unavailable";
        break;
      } else if (result.reason === "error") {
        databaseStatus = "error";
        consecutiveDbErrors += 1;
      }
    }

    if (groupPersistedSlug) {
      persistedSlugs.set(group.slug, groupPersistedSlug);
      failedSlugs.delete(group.slug);
    } else if (groupAttempted || group.offers.length > 0) {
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

  const capped = Array.from(unique.values()).slice(0, MAX_PERSIST_PER_SEARCH);
  for (const offer of capped) {
    await persistProductOfferViewResult(offer);
  }
}

// Llamado por el cron. Refresca precios de todas las ofertas no-demo en DB.
export async function snapshotCurrentPrices(): Promise<SnapshotResult> {
  const prisma = getPrismaClient();

  if (!prisma) {
    return { status: "database_unavailable", processed: 0, updated: 0, errors: 0, outliers: 0 };
  }

  const jobStart = Date.now();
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
    // Tiendas con provider real (MercadoLibre + VTEX). Routeamos cada oferta
    // a su provider para refrescar el precio.
    const providerSlugs = Array.from(providerByStoreSlug.keys());
    const stores = await prisma.store.findMany({
      where: { slug: { in: providerSlugs }, deletedAt: null },
    });
    const storeIdToSlug = new Map(stores.map((store) => [store.id, store.slug]));
    // Tiendas auto-bloqueadas por el monitor (p. ej. 403 repetidos): se saltean
    // hasta que expire blockedUntil.
    const now = Date.now();
    const blockedStoreIds = new Set(
      stores.filter((store) => store.blockedUntil && store.blockedUntil.getTime() > now).map((store) => store.id),
    );

    if (stores.length === 0) {
      await finalizeJob(prisma, job, jobStart, "no_offers", 0, 0, 0, 0);
      return { status: "no_offers", processed: 0, updated: 0, errors: 0, outliers: 0 };
    }

    const offers = await prisma.productOffer.findMany({
      orderBy: [{ lastCheckedAt: "asc" }, { createdAt: "asc" }],
      take: 500,
      where: {
        storeId: { in: stores.map((store) => store.id) },
        isDemo: false,
        available: true,
        externalId: { not: null },
        product: { deletedAt: null },
      },
    });

    if (offers.length === 0) {
      await finalizeJob(prisma, job, jobStart, "no_offers", 0, 0, 0, 0);
      return { status: "no_offers", processed: 0, updated: 0, errors: 0, outliers: 0 };
    }

    let updated = 0;
    let errors = 0;
    let outliers = 0;
    const windowStart = new Date(Date.now() - 4 * 60 * 60 * 1000);

    for (const offer of offers) {
      try {
        // Tienda auto-bloqueada en DB: saltear sin reintentar ni contar error.
        if (blockedStoreIds.has(offer.storeId)) {
          continue;
        }

        const storeSlug = storeIdToSlug.get(offer.storeId);
        const provider = storeSlug ? providerByStoreSlug.get(storeSlug) : undefined;

        if (!provider) {
          errors += 1;
          continue;
        }

        // Provider bloqueado por código (p. ej. Frávega con 403): bloqueo
        // PERMANENTE, así que marcamos la oferta no disponible (no vuelve sola)
        // para que no cuente como "viva" en el scorecard. Distinto del skip de
        // blockedStoreIds (blockedUntil), que es temporal y sí debe volver.
        if (provider.blocked) {
          await prisma.productOffer.update({
            where: { id: offer.id },
            data: { available: false },
          });
          continue;
        }

        const currentPrice = await provider.getCurrentPrice({
          externalId: offer.externalId ?? undefined,
          lastKnownPrice: Number(offer.price),
          url: offer.productUrl,
        });

        if (!currentPrice) {
          errors += 1;
          continue;
        }

        if (!currentPrice.available) {
          await prisma.productOffer.update({
            where: { id: offer.id },
            data: {
              available: false,
              lastCheckedAt: currentPrice.lastCheckedAt,
            },
          });
          updated += 1;
          continue;
        }

        const lastPriceNumber = Number(offer.price);
        const outlier = isOutlier(currentPrice.price, lastPriceNumber);

        if (outlier) {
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
          continue;
        }

        await prisma.productOffer.update({
          where: { id: offer.id },
          data: {
            price: currentPrice.price,
            available: currentPrice.available,
            lastCheckedAt: currentPrice.lastCheckedAt,
          },
        });

        const existingInWindow = await prisma.priceHistory.findFirst({
          where: { offerId: offer.id, recordedAt: { gte: windowStart }, isDemo: false },
        });

        if (!existingInWindow) {
          await prisma.priceHistory.create({
            data: {
              productId: offer.productId,
              storeId: offer.storeId,
              offerId: offer.id,
              price: currentPrice.price,
              currency: currentPrice.currency,
              source: `${storeSlug}-cron`,
              isDemo: false,
            },
          });
        }

        updated += 1;
      } catch {
        errors += 1;
      }
    }

    try {
      await prisma.providerLog.create({
        data: {
          provider: "all",
          action: "cron.refreshPrices",
          status: errors > 0 && updated === 0 ? "failed" : "success",
          errorMessage:
            errors > 0
              ? `${errors} errores de ${offers.length} ofertas procesadas.`
              : null,
        },
      });
    } catch (error) {
      logger.error("Unable to record refresh prices provider log.", {
        error,
        route: "priceSnapshotService.snapshotCurrentPrices",
      });
    }

    await finalizeJob(prisma, job, jobStart, "completed", offers.length, updated, errors, outliers);

    return { status: "completed", processed: offers.length, updated, errors, outliers };
  } catch (error) {
    logger.error("Unable to snapshot current prices.", {
      error,
      route: "priceSnapshotService.snapshotCurrentPrices",
    });
    await finalizeJob(prisma, job, jobStart, "error", 0, 0, 1, 0);
    return { status: "error", processed: 0, updated: 0, errors: 1, outliers: 0 };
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
      },
    });
  } catch (error) {
    logger.error("Unable to finalize scrape job.", {
      error,
      route: "priceSnapshotService.finalizeJob",
    });
  }
}
