import { mockStoreProducts } from "@/data/mockStoreProducts";
import { vtexProviders, type ProviderProduct, type StoreProvider } from "@/providers/stores";
import {
  formatDate,
  groupByConsistentVariant,
  normalizeProductName,
  slugify,
} from "@/lib/utils";
import type { CurrencyCode, ProductCondition, Recommendation } from "@/types";
import {
  aggregateDailyMinPriceHistory,
  calculatePriceHistoryStats,
  type PriceHistoryPoint,
  type PriceHistoryStats,
} from "@/services/priceHistoryService";
import { getPurchaseRecommendation } from "@/services/recommendationService";
import { detectDealQuality, type DealQuality } from "@/services/fakeDiscountService";
import { getPrismaClient } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import {
  persistSearchResultGroups,
  type PersistSearchGroupInput,
  type PersistSearchSummary,
} from "@/services/priceSnapshotService";
import { getCategoryQuerySlugs, normalizeCategorySlug } from "@/data/categories";

export type PriceHistoryLoadStatus = "ready" | "empty" | "error";

export type ProductDetail = {
  slug: string;
  name: string;
  normalizedName: string;
  brand?: string | null;
  model?: string | null;
  categorySlug?: string | null;
  imageUrl?: string | null;
  aiDescription?: string | null;
  bestOffer: ProviderProduct;
  offers: ProviderProduct[];
  priceHistory: PriceHistoryPoint[];
  storeHistory?: PriceHistoryPoint[];
  priceHistoryStats: PriceHistoryStats;
  historyStatus?: PriceHistoryLoadStatus;
  recommendation: Recommendation;
  dealQuality: DealQuality;
  historyMessage: string;
  similarProducts: ProductSummary[];
};

export type ProductDetailLookupResult =
  | { status: "found"; product: ProductDetail; source: "database" | "live" | "demo" }
  | { status: "not_found" }
  | { status: "database_error"; reason: "query_failed" };

export type ProductDetailLookupDependencies = {
  prismaClient?: ReturnType<typeof getPrismaClient>;
  vtexProviders?: StoreProvider[];
  persistGroups?: (
    groups: PersistSearchGroupInput[],
  ) => Promise<PersistSearchSummary>;
  enableLiveFallback?: boolean;
};

export type ProductSummary = {
  slug: string;
  name: string;
  brand?: string | null;
  brandSlug?: string | null;
  imageUrl?: string | null;
  price: number;
  storeName: string;
  recommendationLabel: string;
  comparable?: boolean;
  storeCount?: number;
  isDemo?: boolean;
};

function getProductSlug(product: ProviderProduct) {
  return product.slug ?? slugify(product.name);
}

function getLegacyOfferSlug(product: ProviderProduct) {
  return slugify(`${product.storeSlug} ${product.externalId}`);
}

function groupByNormalizedName(products: ProviderProduct[]) {
  const groups = new Map<string, ProviderProduct[]>();

  for (const product of products) {
    const key = normalizeProductName(product.name);
    const currentGroup = groups.get(key) ?? [];
    currentGroup.push(product);
    groups.set(key, currentGroup);
  }

  return groups;
}

function sortOffers(offers: ProviderProduct[]) {
  return [...offers].sort((left, right) => {
    if (left.available !== right.available) {
      return left.available ? -1 : 1;
    }

    return left.price - right.price;
  });
}

function createHistoryMessage({
  historyStatus = "empty",
  stats,
}: {
  historyStatus?: PriceHistoryLoadStatus;
  stats: PriceHistoryStats;
}) {
  if (historyStatus === "error") {
    return "No pudimos consultar el historial de precios en este momento. El precio actual sigue visible.";
  }

  if (stats.pointsCount === 0 || !stats.lastUpdatedAt) {
    return "Todavía no hay historial registrado para este producto. Guardaremos las próximas capturas diarias.";
  }

  const latestLabel = formatDate(stats.lastUpdatedAt);

  if (stats.pointsCount < 7) {
    return `Último dato disponible: ${latestLabel}. Registramos ${stats.pointsCount} captura${stats.pointsCount === 1 ? "" : "s"} real${stats.pointsCount === 1 ? "" : "es"}; necesitamos al menos 7 días para graficar la tendencia.`;
  }

  if (!stats.isSufficient) {
    return `Último dato disponible: ${latestLabel}. Mostramos la evolución sobre ${stats.pointsCount} capturas reales; con 14+ capturas habilitamos la recomendación completa.`;
  }

  const firstLabel = stats.firstRecordedAt ? formatDate(stats.firstRecordedAt) : latestLabel;
  return `Historial calculado sobre ${stats.pointsCount} capturas reales (${firstLabel} al ${latestLabel}).`;
}

function toSummary(group: ProviderProduct[]): ProductSummary {
  const sortedOffers = sortOffers(group);
  const bestOffer = sortedOffers[0];
  const recommendation = getPurchaseRecommendation({
    product: bestOffer,
    history: [],
    currentPrice: bestOffer.price,
  });

  return {
    slug: getProductSlug(bestOffer),
    name: bestOffer.name,
    imageUrl: bestOffer.imageUrl,
    price: bestOffer.price,
    storeName: bestOffer.storeName,
    recommendationLabel: recommendation.label,
  };
}

export function getAllMockProductSlugs() {
  return Array.from(
    new Set(mockStoreProducts.map((product) => getProductSlug(product))),
  );
}

export type IndexableProduct = { slug: string; comparable: boolean; lastModified: Date };

// Slugs de productos REALES (no demo, no borrados) con al menos una oferta viva,
// para el sitemap y generateStaticParams. `comparable` = 2+ tiendas distintas
// (contenido único más fuerte → mayor prioridad de indexación). Devuelve [] si no
// hay DB (p.ej. build sin conexión): el sitemap cae a sus rutas estáticas.
export async function getIndexableProductSlugs(): Promise<IndexableProduct[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];

  try {
    const rows = await prisma.$queryRaw<{ slug: string; last_modified: Date; stores: bigint }[]>`
      SELECT p.slug, MAX(o."updatedAt") AS last_modified, COUNT(DISTINCT o."storeId") AS stores
      FROM "Product" p
      JOIN "ProductOffer" o ON o."productId" = p.id
      JOIN "Store" s ON s.id = o."storeId"
      WHERE o."isDemo" = false
        AND o.available = true
        AND p."deletedAt" IS NULL
        AND p."isDemo" = false
        AND s."deletedAt" IS NULL
        AND s."isDemo" = false
        AND s.active = true
      GROUP BY p.slug
      ORDER BY stores DESC, last_modified DESC`;
    return rows.map((r) => ({
      slug: r.slug,
      comparable: Number(r.stores) >= 2,
      lastModified: r.last_modified,
    }));
  } catch {
    return [];
  }
}

export function listMockProductsByCategory(categorySlug: string): ProductSummary[] {
  const filtered = mockStoreProducts.filter(
    (product) => product.categorySlug === categorySlug,
  );

  const groups = groupByNormalizedName(filtered);

  return Array.from(groups.values())
    .map(toSummary)
    .sort((left, right) => left.price - right.price);
}

export type CategoryProduct = ProductSummary & {
  storeCount: number;
  comparable: boolean;
};

export type BrandCategoryPage = {
  brandName: string;
  brandSlug: string;
  categorySlug: string;
  comparableCount: number;
  lastModified: Date;
  productCount: number;
};

function getBrandSlug(brand: string | null | undefined) {
  const normalized = brand?.trim();
  if (!normalized) return null;
  return slugify(normalized);
}

// Productos REALES indexables de una categoría (mismos filtros que el sitemap:
// no demo, no borrados, oferta viva, tienda activa). `comparable` = 2+ tiendas.
// Devuelve [] si no hay DB (build sin conexión) → la página cae al catálogo mock.
export async function listRealProductsByCategory(
  categorySlug: string,
  options: { brandSlug?: string } = {},
): Promise<CategoryProduct[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];

  const liveOffer = {
    isDemo: false,
    available: true,
    store: { deletedAt: null, isDemo: false, active: true },
  };
  const categorySlugs = getCategoryQuerySlugs(categorySlug);

  try {
    const products = await prisma.product.findMany({
      where: {
        category: { slug: { in: categorySlugs } },
        deletedAt: null,
        isDemo: false,
        offers: { some: liveOffer },
      },
      include: {
        category: true,
        offers: {
          where: liveOffer,
          include: { store: true },
          orderBy: { price: "asc" },
        },
      },
      take: 60,
    });

    return products
      .filter((product) =>
        normalizeCategorySlug({ name: product.name, slug: product.category.slug }) === categorySlug,
      )
      .filter((product) =>
        options.brandSlug ? getBrandSlug(product.brand) === options.brandSlug : true,
      )
      .map((product) => {
        const storeCount = new Set(
          product.offers.map((offer) => offer.storeId),
        ).size;
        const comparable = storeCount >= 2;
        return {
          slug: product.slug,
          name: product.name,
          brand: product.brand,
          brandSlug: getBrandSlug(product.brand),
          imageUrl: product.imageUrl,
          price: Number(product.offers[0].price),
          storeName: product.offers[0].store.name,
          recommendationLabel: comparable
            ? `Comparado en ${storeCount} tiendas`
            : "Precio de 1 tienda",
          storeCount,
          comparable,
        };
      })
      .sort((left, right) => {
        if (left.comparable !== right.comparable) {
          return left.comparable ? -1 : 1;
        }
        return left.price - right.price;
      });
  } catch {
    return [];
  }
}

export async function getIndexableBrandCategoryPages(): Promise<BrandCategoryPage[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];

  const liveOffer = {
    isDemo: false,
    available: true,
    store: { deletedAt: null, isDemo: false, active: true },
  };

  try {
    const products = await prisma.product.findMany({
      where: {
        brand: { not: null },
        deletedAt: null,
        isDemo: false,
        offers: { some: liveOffer },
      },
      include: {
        category: true,
        offers: {
          where: liveOffer,
          include: { store: true },
        },
      },
      take: 750,
    });

    const groups = new Map<string, BrandCategoryPage>();

    for (const product of products) {
      const categorySlug = normalizeCategorySlug({
        name: product.name,
        slug: product.category.slug,
      });
      const brandSlug = getBrandSlug(product.brand);
      if (!categorySlug || !brandSlug || !product.brand) continue;

      const key = `${categorySlug}:${brandSlug}`;
      const storeCount = new Set(product.offers.map((offer) => offer.storeId)).size;
      const lastModified = product.offers.reduce<Date>(
        (latest, offer) => (offer.updatedAt > latest ? offer.updatedAt : latest),
        product.updatedAt,
      );
      const current = groups.get(key) ?? {
        brandName: product.brand,
        brandSlug,
        categorySlug,
        comparableCount: 0,
        lastModified,
        productCount: 0,
      };

      current.productCount += 1;
      if (storeCount >= 2) current.comparableCount += 1;
      if (lastModified > current.lastModified) current.lastModified = lastModified;
      groups.set(key, current);
    }

    return Array.from(groups.values())
      .filter((page) => page.productCount >= 2 || page.comparableCount >= 1)
      .sort((left, right) => {
        if (left.comparableCount !== right.comparableCount) {
          return right.comparableCount - left.comparableCount;
        }
        return right.productCount - left.productCount;
      });
  } catch {
    return [];
  }
}

export function getMockProductDetailBySlug(
  slug: string,
): ProductDetail | null {
  const product = mockStoreProducts.find(
    (candidate) =>
      getProductSlug(candidate) === slug ||
      candidate.slugAliases?.includes(slug) ||
      getLegacyOfferSlug(candidate) === slug,
  );

  if (!product) {
    return null;
  }

  const groupedProducts = groupByNormalizedName(mockStoreProducts);
  const offers = sortOffers(groupedProducts.get(product.normalizedName) ?? [product]);
  const bestOffer = offers[0];
  const priceHistory: PriceHistoryPoint[] = [];
  const priceHistoryStats = calculatePriceHistoryStats(
    priceHistory,
    bestOffer.price,
  );
  const recommendation = getPurchaseRecommendation({
    product: bestOffer,
    history: priceHistory,
    currentPrice: bestOffer.price,
  });
  const similarProducts = Array.from(groupedProducts.values())
    .filter(
      (group) =>
        group[0].normalizedName !== product.normalizedName &&
        group[0].categorySlug === product.categorySlug,
    )
    .sort((leftGroup, rightGroup) => {
      const left = leftGroup[0];
      const right = rightGroup[0];
      const leftScore = Number(left.brand === product.brand);
      const rightScore = Number(right.brand === product.brand);

      return rightScore - leftScore;
    })
    .map(toSummary)
    .slice(0, 4);

  return {
    slug: getProductSlug(bestOffer),
    name: bestOffer.name,
    normalizedName: bestOffer.normalizedName,
    brand: bestOffer.brand,
    model: bestOffer.model,
    categorySlug: bestOffer.categorySlug,
    imageUrl: bestOffer.imageUrl,
    bestOffer,
    offers,
    priceHistory,
    priceHistoryStats,
    historyStatus: "empty",
    recommendation,
    dealQuality: detectDealQuality({
      currentPrice: bestOffer.price,
      history: priceHistory,
      categorySlug: bestOffer.categorySlug,
    }),
    historyMessage: createHistoryMessage({
      historyStatus: "empty",
      stats: priceHistoryStats,
    }),
    similarProducts,
  };
}

export async function getRealPriceHistoryForOffer(
  externalId: string,
  storeSlug: string,
): Promise<PriceHistoryPoint[]> {
  const prisma = getPrismaClient();

  if (!prisma) return [];

  try {
    const store = await prisma.store.findFirst({
      where: { slug: storeSlug, deletedAt: null },
    });

    if (!store) return [];

    const offer = await prisma.productOffer.findFirst({
      where: {
        storeId: store.id,
        externalId,
        product: { deletedAt: null },
      },
    });

    if (!offer) return [];

    const records = await prisma.priceHistory.findMany({
      where: { offerId: offer.id, isDemo: false },
      orderBy: { recordedAt: "asc" },
      take: 200,
    });

    return records.map((record) => ({
      date: record.recordedAt.toISOString().slice(0, 10),
      recordedAt: record.recordedAt.toISOString(),
      price: Number(record.price),
      currency: record.currency as CurrencyCode,
      source: record.source,
      isDemo: false,
    }));
  } catch {
    return [];
  }
}

type DbOfferInput = {
  externalId: string | null;
  id: string;
  title: string;
  price: unknown;
  listPrice?: unknown;
  cashPrice?: unknown;
  transferPrice?: unknown;
  installmentsCount?: number | null;
  installmentAmount?: unknown;
  installmentsInterestFree?: boolean | null;
  totalFinancedPrice?: unknown;
  shippingCost?: unknown;
  freeShipping?: boolean | null;
  ean?: string | null;
  sku?: string | null;
  matchConfidence?: number | null;
  priceVerified?: boolean | null;
  currency: string;
  productUrl: string;
  imageUrl: string | null;
  available: boolean;
  condition: ProductCondition;
  lastCheckedAt: Date | null;
};

function optNum(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function dbToProviderProduct(args: {
  product: {
    name: string;
    normalizedName: string;
    brand: string | null;
    model: string | null;
    ean?: string | null;
    slug: string;
    imageUrl: string | null;
  };
  categorySlug: string | null;
  offer: DbOfferInput;
  store: { slug: string; name: string };
}): ProviderProduct {
  const { product, categorySlug, offer, store } = args;

  return {
    externalId: offer.externalId ?? offer.id,
    provider: store.slug,
    slug: product.slug,
    storeSlug: store.slug,
    storeName: store.name,
    title: offer.title,
    name: product.name,
    normalizedName: product.normalizedName,
    brand: product.brand,
    model: product.model,
    ean: offer.ean ?? product.ean ?? null,
    sku: offer.sku ?? null,
    matchConfidence: offer.matchConfidence ?? 100,
    priceVerified: offer.priceVerified ?? true,
    categorySlug,
    imageUrl: offer.imageUrl ?? product.imageUrl,
    productUrl: offer.productUrl,
    price: Number(offer.price),
    listPrice: optNum(offer.listPrice),
    cashPrice: optNum(offer.cashPrice),
    transferPrice: optNum(offer.transferPrice),
    installmentsCount: offer.installmentsCount ?? null,
    installmentAmount: optNum(offer.installmentAmount),
    installmentsInterestFree: offer.installmentsInterestFree ?? null,
    totalFinancedPrice: optNum(offer.totalFinancedPrice),
    shippingCost: optNum(offer.shippingCost),
    freeShipping: offer.freeShipping ?? null,
    currency: offer.currency as CurrencyCode,
    condition: offer.condition,
    available: offer.available,
    isDemo: false,
    lastCheckedAt: offer.lastCheckedAt ?? new Date(),
  };
}

async function getRealSimilarProducts(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
  product: { id: string },
  categorySlug: string | null,
): Promise<ProductSummary[]> {
  const categorySlugs = categorySlug ? getCategoryQuerySlugs(categorySlug) : [];
  const liveOffer = {
    isDemo: false,
    available: true,
    store: { deletedAt: null, isDemo: false, active: true },
  };
  const others = await prisma.product.findMany({
    where: {
      ...(categorySlugs.length > 0
        ? { category: { slug: { in: categorySlugs } } }
        : {}),
      deletedAt: null,
      isDemo: false,
      id: { not: product.id },
      offers: { some: liveOffer },
    },
    include: {
      category: true,
      offers: {
        where: liveOffer,
        orderBy: { price: "asc" },
        include: { store: true },
      },
    },
    take: 40,
  });

  return others
    .filter((candidate) =>
      categorySlug
        ? normalizeCategorySlug({ name: candidate.name, slug: candidate.category.slug }) === categorySlug
        : true,
    )
    .map((candidate) => {
      const storeCount = new Set(candidate.offers.map((offer) => offer.storeId)).size;
      const comparable = storeCount >= 2;
      return {
        slug: candidate.slug,
        name: candidate.name,
        brand: candidate.brand,
        brandSlug: getBrandSlug(candidate.brand),
        imageUrl: candidate.imageUrl,
        price: Number(candidate.offers[0].price),
        storeName: candidate.offers[0].store.name,
        recommendationLabel: comparable
          ? `Comparado en ${storeCount} tiendas`
          : "Precio de 1 tienda",
        comparable,
        storeCount,
      };
    })
    .sort((left, right) => {
      if (left.comparable !== right.comparable) return left.comparable ? -1 : 1;
      return left.price - right.price;
    })
    .slice(0, 4);
}

async function getRealPriceHistoryForOfferIds(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
  offerIds: string[],
  storeByOfferId?: Map<string, { slug: string; name: string }>,
): Promise<{
  history: PriceHistoryPoint[];
  storeHistory: PriceHistoryPoint[];
  status: PriceHistoryLoadStatus;
}> {
  if (offerIds.length === 0) {
    return { history: [], storeHistory: [], status: "empty" };
  }

  try {
    const records = await prisma.priceHistory.findMany({
      where: { offerId: { in: offerIds }, isDemo: false },
      orderBy: { recordedAt: "desc" },
      take: 800,
    });
    records.reverse();

    const points: PriceHistoryPoint[] = records.map((record) => {
      const storeMeta = record.offerId ? storeByOfferId?.get(record.offerId) : undefined;
      return {
        date: record.recordedAt.toISOString().slice(0, 10),
        recordedAt: record.recordedAt.toISOString(),
        price: Number(record.price),
        currency: record.currency as CurrencyCode,
        source: record.source,
        isDemo: false,
        ...(storeMeta ? { storeSlug: storeMeta.slug, storeName: storeMeta.name } : {}),
      };
    });
    const aggregated = aggregateDailyMinPriceHistory(points);

    return {
      history: aggregated,
      storeHistory: points.filter((p) => Boolean(p.storeSlug)),
      status: aggregated.length > 0 ? "ready" : "empty",
    };
  } catch (error) {
    logger.error("Unable to load product price history.", {
      error,
      route: "productService.getRealPriceHistoryForOfferIds",
    });
    return { history: [], storeHistory: [], status: "error" };
  }
}

function buildDetailFromOffers({
  aiDescription = null,
  brand,
  categorySlug,
  historyStatus,
  imageUrl,
  model,
  name,
  normalizedName,
  offers,
  priceHistory,
  storeHistory,
  similarProducts,
  slug,
}: {
  slug: string;
  name: string;
  normalizedName: string;
  brand?: string | null;
  model?: string | null;
  categorySlug?: string | null;
  imageUrl?: string | null;
  aiDescription?: string | null;
  offers: ProviderProduct[];
  priceHistory: PriceHistoryPoint[];
  storeHistory?: PriceHistoryPoint[];
  historyStatus: PriceHistoryLoadStatus;
  similarProducts: ProductSummary[];
}): ProductDetail {
  const sortedOffers = sortOffers(offers);
  const bestOffer = sortedOffers[0];
  const priceHistoryStats = calculatePriceHistoryStats(
    priceHistory,
    bestOffer.price,
  );
  const recommendation = getPurchaseRecommendation({
    product: bestOffer,
    history: priceHistory,
    currentPrice: bestOffer.price,
  });

  return {
    slug,
    name,
    normalizedName,
    brand,
    model,
    categorySlug,
    imageUrl,
    aiDescription,
    bestOffer,
    offers: sortedOffers,
    priceHistory,
    ...(storeHistory && storeHistory.length > 0 ? { storeHistory } : {}),
    priceHistoryStats,
    historyStatus,
    recommendation,
    dealQuality: detectDealQuality({
      currentPrice: bestOffer.price,
      history: priceHistory,
      categorySlug,
    }),
    historyMessage: createHistoryMessage({
      historyStatus,
      stats: priceHistoryStats,
    }),
    similarProducts,
  };
}

async function getRealProductDetailFromDatabase(
  slug: string,
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
): Promise<ProductDetailLookupResult> {
  try {
    const product = await prisma.product.findFirst({
      where: { slug, deletedAt: null, isDemo: false },
      include: {
        category: true,
        offers: { where: { isDemo: false }, include: { store: true } },
      },
    });

    if (!product) {
      return { status: "not_found" };
    }

    const active = product.offers.filter(o => !o.store.deletedAt && o.store.active && !o.store.isDemo);
    const cutoff = Date.now() - 86_400_000;
    const recent = active.filter(o => o.available && o.lastCheckedAt && o.lastCheckedAt.getTime() >= cutoff);
    // Una oferta vieja no debe desplazar a una recién consultada al abrir la ficha.
    const liveOffers = recent.length ? recent : active;

    if (liveOffers.length === 0) {
      return { status: "not_found" };
    }

    const categorySlug = normalizeCategorySlug({
      name: product.name,
      slug: product.category?.slug ?? null,
    });
    const offers = sortOffers(
      liveOffers.map((offer) =>
        dbToProviderProduct({ product, categorySlug, offer, store: offer.store }),
      ),
    );
    const storeByOfferId = new Map(
      liveOffers.map((offer) => [offer.id, { slug: offer.store.slug, name: offer.store.name }]),
    );
    const { history: priceHistory, storeHistory, status: historyStatus } =
      await getRealPriceHistoryForOfferIds(
        prisma,
        liveOffers.map((offer) => offer.id),
        storeByOfferId,
      );
    const similarProducts = await getRealSimilarProducts(
      prisma,
      product,
      categorySlug,
    ).catch(() => []);

    return {
      status: "found",
      source: "database",
      product: buildDetailFromOffers({
        slug: product.slug,
        name: product.name,
        normalizedName: product.normalizedName,
        brand: product.brand,
        model: product.model,
        categorySlug,
        imageUrl: product.imageUrl,
        aiDescription: product.aiDescription,
        offers,
        priceHistory,
        storeHistory,
        historyStatus,
        similarProducts,
      }),
    };
  } catch (error) {
    logger.error("Unable to query product detail from database.", {
      error,
      route: "productService.getRealProductDetailFromDatabase",
      metadata: { slug },
    });
    return { status: "database_error", reason: "query_failed" };
  }
}

async function resolveLiveProductBySlug(
  slug: string,
  deps: ProductDetailLookupDependencies,
  shouldPersist: boolean,
): Promise<ProductDetail | null> {
  const providers = (deps.vtexProviders ?? vtexProviders).filter(
    (provider) => !provider.blocked,
  );
  if (providers.length === 0) return null;

  const eanMatch = slug.match(/^ean-(\d{8,14})$/);
  let candidates: ProviderProduct[] = [];

  if (eanMatch) {
    const ean = eanMatch[1];
    const results = await Promise.all(
      providers.map((provider) =>
        provider.searchProductsByEan
          ? provider.searchProductsByEan(ean)
          : provider.searchProducts(ean),
      ),
    );
    candidates = results.flat();
  } else {
    const query = slug.replace(/-/g, " ").trim();
    if (query.length < 4) return null;
    const results = await Promise.all(
      providers.map((provider) => provider.searchProducts(query)),
    );
    candidates = results.flat();
  }

  if (candidates.length === 0) return null;

  const groups = groupByConsistentVariant(candidates, (offer) => ({
    brand: offer.brand,
    ean: offer.ean,
    name: offer.name,
    slug: offer.slug,
    storeSlug: offer.storeSlug,
    title: offer.title,
  }));

  const exactGroup = groups.find((group) => group.slug === slug);
  if (!exactGroup || exactGroup.items.length === 0) {
    return null;
  }

  const offers = sortOffers(exactGroup.items);
  const bestOffer = offers[0];

  if (shouldPersist) {
    const persistGroups = deps.persistGroups ?? persistSearchResultGroups;
    await persistGroups([
      {
        canonicalKey: exactGroup.canonicalKey,
        offers,
        slug: exactGroup.slug,
      },
    ]).catch(() => undefined);
  }

  const categorySlug = normalizeCategorySlug({
    name: bestOffer.name,
    slug: bestOffer.categorySlug,
  });

  return buildDetailFromOffers({
    slug: exactGroup.slug,
    name: bestOffer.name,
    normalizedName: bestOffer.normalizedName,
    brand: bestOffer.brand,
    model: bestOffer.model,
    categorySlug,
    imageUrl: bestOffer.imageUrl,
    offers,
    priceHistory: [],
    historyStatus: "empty",
    similarProducts: [],
  });
}

export async function getProductDetailResultBySlug(
  slug: string,
  deps: ProductDetailLookupDependencies = {},
): Promise<ProductDetailLookupResult> {
  const prisma =
    deps.prismaClient !== undefined ? deps.prismaClient : getPrismaClient();

  if (prisma) {
    const dbResult = await getRealProductDetailFromDatabase(slug, prisma);
    if (dbResult.status === "found" || dbResult.status === "database_error") {
      // Si la base falló temporalmente, NUNCA devolvemos demo ni "no encontrado".
      return dbResult;
    }
  }

  const mockDetail = getMockProductDetailBySlug(slug);
  if (mockDetail) {
    if (!prisma) {
      return { status: "found", product: mockDetail, source: "demo" };
    }

    const realHistory = await getRealPriceHistoryForOffer(
      mockDetail.bestOffer.externalId,
      mockDetail.bestOffer.storeSlug,
    );

    if (realHistory.length === 0) {
      return { status: "found", product: mockDetail, source: "demo" };
    }

    return {
      status: "found",
      source: "demo",
      product: buildDetailFromOffers({
        slug: mockDetail.slug,
        name: mockDetail.name,
        normalizedName: mockDetail.normalizedName,
        brand: mockDetail.brand,
        model: mockDetail.model,
        categorySlug: mockDetail.categorySlug,
        imageUrl: mockDetail.imageUrl,
        aiDescription: mockDetail.aiDescription,
        offers: mockDetail.offers,
        priceHistory: realHistory,
        historyStatus: "ready",
        similarProducts: mockDetail.similarProducts,
      }),
    };
  }

  if (deps.enableLiveFallback !== false) {
    const liveDetail = await resolveLiveProductBySlug(
      slug,
      deps,
      Boolean(prisma),
    );
    if (liveDetail) {
      return { status: "found", product: liveDetail, source: "live" };
    }
  }

  return { status: "not_found" };
}

export async function getProductDetailBySlug(
  slug: string,
  deps: ProductDetailLookupDependencies = {},
): Promise<ProductDetail | null> {
  const result = await getProductDetailResultBySlug(slug, deps);
  return result.status === "found" ? result.product : null;
}
