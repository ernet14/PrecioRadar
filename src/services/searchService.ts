import { comparisonTerms, linkTerms, publicTerms } from "@/lib/searchTerms";
import { parseHttpUrl } from "@/lib/utils/input";
import { readMerchant } from "@/providers/stores/webProviders";
import { discoverWeb, recentOffers } from "@/services/webDiscoveryService";
import {
  resolveQuerySynonym,
  suggestTypoCorrection,
} from "@/services/searchLearningService";
import {
  catalogApiProviders,
  mercadoLibreProvider,
  mockProvider,
  realProviders,
  selectActiveStoreSlugs,
} from "@/providers/stores";
import {
  markSoldOut,
  persistSearchResultGroups,
  type PersistSearchGroupInput,
  type PersistSearchSummary,
} from "@/services/priceSnapshotService";
import type { ProviderProduct, StoreProvider } from "@/providers/stores";
import {
  detectInputType,
  groupByConsistentVariant,
  normalizeEan,
  normalizeProductName,
} from "@/lib/utils";
import { normalizeCategorySlug } from "@/data/categories";
import type {
  InputType,
  MatchType,
  ProductOffer,
  ProductWithOffers,
  Recommendation,
  SearchPersistenceStatus,
  SearchResult,
  SearchResultItem,
  SearchResultStatus,
  SearchScope,
  Store,
} from "@/types";

export type SearchDependencies = {
  scope?: SearchScope;
  mercadoLibreProvider?: StoreProvider;
  vtexProviders?: StoreProvider[];
  mockProvider?: StoreProvider;
  discoverWeb?: typeof discoverWeb;
  recentOffers?: typeof recentOffers;
  readMerchant?: typeof readMerchant;
  markSoldOut?: typeof markSoldOut;
  persistGroups?: (
    groups: PersistSearchGroupInput[],
  ) => Promise<PersistSearchSummary>;
};

const VISIBLE_EXACT_LIMIT = 8;
const VISIBLE_SIMILAR_LIMIT = 4;

type ScoredProviderProduct = {
  product: ProviderProduct;
  matchType: MatchType;
  matchedTokenCount: number;
  queryTokenCount: number;
  score: number;
};

const MIN_SIMILAR_SCORE = 40;

const relatedCategorySlugs: Record<string, string[]> = {
  celulares: ["celulares"],
  notebooks: ["notebooks"],
  televisores: ["televisores"],
  audio: ["audio"],
  "componentes-pc": ["componentes-pc"],
  herramientas: ["herramientas"],
  electrodomesticos: ["electrodomesticos", "pequenos-electrodomesticos"],
  "pequenos-electrodomesticos": ["pequenos-electrodomesticos", "electrodomesticos"],
  "consolas-videojuegos": ["consolas-videojuegos"],
  hogar: ["hogar"],
  deportes: ["deportes", "indumentaria"],
  indumentaria: ["indumentaria", "deportes"],
};

function createBaseResult({
  detectedType,
  exactMatches = [],
  message,
  persistenceStatus,
  query,
  searchedAt,
  similarMatches = [],
  status,
  usedDemoFallback,
}: {
  query: string;
  detectedType: InputType;
  exactMatches?: SearchResultItem[];
  similarMatches?: SearchResultItem[];
  status: SearchResultStatus;
  message?: string;
  usedDemoFallback: boolean;
  persistenceStatus?: SearchPersistenceStatus;
  searchedAt: Date;
}): SearchResult {
  return {
    query,
    detectedType,
    exactMatches,
    similarMatches,
    total: exactMatches.length + similarMatches.length,
    status,
    message,
    usedDemoFallback,
    persistenceStatus,
    searchedAt,
  };
}

function parseUrl(input: string) {
  const trimmedInput = input.trim();

  try {
    return new URL(trimmedInput);
  } catch {
    try {
      return new URL(`https://${trimmedInput}`);
    } catch {
      return null;
    }
  }
}

function getQueryTokens(normalizedQuery: string) {
  return normalizedQuery.split(" ").filter(Boolean);
}

function getModelTokens(normalizedText: string) {
  const tokens = getQueryTokens(normalizedText);
  const modelTokens = new Set<string>();

  for (const token of tokens) {
    if (/^[a-z]+\d+[a-z0-9]*$/i.test(token) || /^[a-z]+\d+$/i.test(token)) {
      modelTokens.add(token);
    }
  }

  for (let index = 0; index < tokens.length - 1; index += 1) {
    const currentToken = tokens[index];
    const nextToken = tokens[index + 1];

    // La memoria no es parte de la palabra anterior ("OC 12GB" / "12 GB MSI").
    if (/^\d+(?:gb|tb|mb|g|x)$/i.test(nextToken) || /^(gb|tb|mb)$/i.test(tokens[index + 2] ?? "")) continue;
    if (/^[a-z]+$/i.test(currentToken) && /^\d+[a-z0-9]*$/i.test(nextToken)) {
      modelTokens.add(`${currentToken}${nextToken}`);
    }
  }

  return modelTokens;
}

function hasAllModelTokens({
  productText,
  queryText,
}: {
  productText: string;
  queryText: string;
}) {
  const queryModelTokens = getModelTokens(queryText);

  if (queryModelTokens.size === 0) {
    return true;
  }

  const productModelTokens = getModelTokens(productText);

  return Array.from(queryModelTokens).every((token) =>
    productModelTokens.has(token),
  );
}

function hasConflictingModelTokens({
  productText,
  queryText,
}: {
  productText: string;
  queryText: string;
}) {
  const queryModelTokens = getModelTokens(queryText);

  if (queryModelTokens.size === 0) {
    return false;
  }

  const productModelTokens = getModelTokens(productText);

  return Array.from(queryModelTokens).some(
    (token) => !productModelTokens.has(token),
  );
}

function isBrandOnlyQuery(product: ProviderProduct, queryTokens: string[]) {
  if (queryTokens.length !== 1 || !product.brand) {
    return false;
  }

  return normalizeProductName(product.brand) === queryTokens[0];
}

function inferRelevantCategorySlugs(normalizedQuery: string) {
  const modelTokens = getModelTokens(normalizedQuery);
  const categories = new Set<string>();

  // Caso especial: modelos de celular tipo "a55" sin la palabra "celular".
  if (Array.from(modelTokens).some((token) => /^a\d{2}$/i.test(token))) {
    categories.add("celulares");
  }

  // Detección general por keyword sobre el texto de la query. Cubre todas las
  // categorías curadas (incluidas las nuevas) sin hardcodear cada una.
  const inferred = normalizeCategorySlug({ name: normalizedQuery });
  if (inferred && relatedCategorySlugs[inferred]) {
    categories.add(inferred);
  }

  return categories;
}

function isRelatedCategory(productCategory: string, referenceCategories: Set<string>) {
  for (const referenceCategory of referenceCategories) {
    const relatedCategories = relatedCategorySlugs[referenceCategory] ?? [
      referenceCategory,
    ];

    if (relatedCategories.includes(productCategory)) {
      return true;
    }
  }

  return false;
}

function getRelatedModelMatchScore(
  product: ProviderProduct,
  queryTokens: string[],
) {
  const queryGalaxyModel = Array.from(getModelTokens(queryTokens.join(" "))).find(
    (token) => /^a\d{2}$/i.test(token),
  );

  const categorySlug = normalizeCategorySlug({ name: product.name, slug: product.categorySlug });

  if (!queryGalaxyModel || categorySlug !== "celulares") {
    return 0;
  }

  const productGalaxyModel = Array.from(getModelTokens(normalizeProductName(
    `${product.name} ${product.model ?? ""}`,
  ))).find((token) => /^a\d{2}$/i.test(token));

  if (!productGalaxyModel) {
    return 0;
  }

  return queryGalaxyModel.charAt(0) === productGalaxyModel.charAt(0) ? 30 : 0;
}

function getStoreFromProviderProduct(product: ProviderProduct): Store {
  const parsedUrl = parseUrl(product.productUrl);

  return {
    id: product.storeSlug,
    name: product.storeName,
    slug: product.storeSlug,
    baseUrl: parsedUrl ? parsedUrl.origin : product.productUrl,
    logoUrl: null,
    isDemo: product.isDemo,
    hasAffiliate: false,
    affiliateEnabled: false,
    active: true,
  };
}

function createRecommendation(
  product: ProviderProduct,
  lowestPrice: number,
): Recommendation {
  if (!product.available) {
    return {
      level: "WAIT",
      label: "Sin stock",
      reason: "La oferta no figura disponible en este momento.",
      score: 20,
      currentPrice: product.price,
      minPrice: lowestPrice,
    };
  }

  if (product.isDemo) {
    return {
      level: "INSUFFICIENT_DATA",
      label: "Sin historial verificado",
      reason:
        "Resultado de catálogo demo. Todavía no tenemos historial real para evaluar el precio.",
      score: 0,
      currentPrice: product.price,
      minPrice: lowestPrice,
    };
  }

  const isLowestPrice = product.price <= lowestPrice;

  return {
    level: "INSUFFICIENT_DATA",
    label: "Sin historial verificado",
    reason: isLowestPrice
      ? "Mejor oferta del momento. Estamos recolectando historial para validar si conviene comprar."
      : "Estamos recolectando historial para evaluar si este precio conviene.",
    score: 0,
    currentPrice: product.price,
    minPrice: lowestPrice,
  };
}

type GroupedSearchMatch = {
  item: SearchResultItem;
  canonicalKey: string | null;
  rawOffers: ProviderProduct[];
};

function providerProductToSearchResultItem({
  canonicalKey,
  matchConfidence,
  scoredProducts,
  slug,
}: {
  slug: string;
  canonicalKey: string | null;
  matchConfidence: number;
  scoredProducts: ScoredProviderProduct[];
}): GroupedSearchMatch {
  const sortedProducts = [...scoredProducts].sort(
    (left, right) =>
      left.product.price - right.product.price || right.score - left.score,
  );
  const bestScoredProduct = sortedProducts[0];
  const product = bestScoredProduct.product;
  const normalizedName = product.normalizedName;
  const productSlug = slug;
  const productId = `product-${productSlug}`;
  const offers: ProductOffer[] = sortedProducts.map(({ product: offerProduct }) => {
    const store = getStoreFromProviderProduct(offerProduct);

    return {
      id: `${offerProduct.provider}-${offerProduct.externalId}-offer`,
      productId,
      storeId: store.id,
      externalId: offerProduct.externalId,
      title: offerProduct.title,
      price: offerProduct.price,
      listPrice: offerProduct.listPrice ?? null,
      cashPrice: offerProduct.cashPrice ?? null,
      transferPrice: offerProduct.transferPrice ?? null,
      installmentsCount: offerProduct.installmentsCount ?? null,
      installmentAmount: offerProduct.installmentAmount ?? null,
      installmentsInterestFree: offerProduct.installmentsInterestFree ?? null,
      totalFinancedPrice: offerProduct.totalFinancedPrice ?? null,
      shippingCost: offerProduct.shippingCost ?? null,
      freeShipping: offerProduct.freeShipping ?? null,
      ean: offerProduct.ean ?? null,
      sku: offerProduct.sku ?? null,
      matchConfidence: offerProduct.matchConfidence ?? matchConfidence,
      priceVerified: offerProduct.priceVerified ?? true,
      currency: offerProduct.currency,
      productUrl: offerProduct.productUrl,
      affiliateUrl: null,
      imageUrl: offerProduct.imageUrl,
      available: offerProduct.available,
      condition: offerProduct.condition,
      isDemo: offerProduct.isDemo,
      lastCheckedAt: offerProduct.lastCheckedAt,
      store,
    };
  });
  const bestOffer = offers[0];
  const matchType: MatchType = scoredProducts.some(
    (scoredProduct) => scoredProduct.matchType === "exact",
  )
    ? "exact"
    : "similar";
  const score = Math.max(...scoredProducts.map((scoredProduct) => scoredProduct.score));
  const productWithOffers: ProductWithOffers = {
    id: productId,
    name: product.name,
    slug: productSlug,
    brand: product.brand,
    model: product.model,
    categoryId: normalizeCategorySlug({ name: product.name, slug: product.categorySlug }) ?? "demo",
    imageUrl: product.imageUrl,
    normalizedName,
    isDemo: product.isDemo,
    offers,
    recommendation: createRecommendation(product, bestOffer.price),
  };

  return {
    canonicalKey,
    item: {
      product: productWithOffers,
      bestOffer,
      matchType,
      matchConfidence,
      score,
      detailAvailable: product.isDemo ? true : undefined,
    },
    rawOffers: sortedProducts.map((entry) => entry.product),
  };
}

// Términos que denotan accesorios. Si el nombre del producto ARRANCA con uno de
// estos y el query no los pide explícitamente, lo excluimos: evita que "samsung
// galaxy a55" devuelva fundas, vidrios y cargadores antes que el producto real.
const ACCESSORY_TERMS = new Set([
  "funda", "fundas", "carcasa", "carcasas", "protector", "protectores",
  "vidrio", "templado", "glass", "film", "mica", "pelicula", "cargador",
  "cargadores", "cable", "cables", "adaptador", "adaptadores", "soporte",
  "soportes", "case", "cover", "estuche", "forro", "correa", "malla",
]);

function isAccessoryProduct(normalizedName: string) {
  const firstToken = getQueryTokens(normalizedName)[0];
  return firstToken ? ACCESSORY_TERMS.has(firstToken) : false;
}

function queryWantsAccessory(queryTokens: string[]) {
  return queryTokens.some((token) => ACCESSORY_TERMS.has(token));
}

// Tokens negados en el texto del producto: "sin perfume", "no incluye cable".
// Sirve para no contar como match algo que el producto explícitamente NO tiene
// (ej. "Toallitas sin perfume" no debe matchear el query "perfume").
function getNegatedTokens(productWords: string[]) {
  const negated = new Set<string>();
  for (let index = 1; index < productWords.length; index += 1) {
    if (productWords[index - 1] === "sin" || productWords[index - 1] === "no") {
      negated.add(productWords[index]);
    }
  }
  return negated;
}

function extractQueryEan(query: string): string | null {
  const stripped = query.trim().replace(/^ean[-:\s]+/i, "");
  return normalizeEan(stripped);
}

function scoreProduct(
  product: ProviderProduct,
  normalizedQuery: string,
  queryEan: string | null = null,
): ScoredProviderProduct | null {
  if (!normalizedQuery) {
    return null;
  }

  const productEan = normalizeEan(product.ean);
  if (queryEan && productEan && productEan === queryEan) {
    return {
      matchedTokenCount: 1,
      product,
      queryTokenCount: 1,
      matchType: "exact",
      score: 150,
    };
  }

  const queryTokens = getQueryTokens(normalizedQuery);
  const normalizedName = normalizeProductName(product.name);

  if (/\b(rtx|gtx|rx)\s?\d{4}/.test(normalizedQuery) &&
    !/\b(notebook|laptop|pc|computadora)\b/.test(normalizedQuery) &&
    /\b(notebook|laptop|pc gamer|computadora)\b/.test(normalizedName)) return null;

  const wanted = normalizedQuery.match(/\b(rtx|gtx|rx)\s?(\d{4})(?:\s?(ti|super|xtx|xt))?\b/);
  if (wanted) {
    const found = normalizedName.match(/\b(rtx|gtx|rx)\s?(\d{4})(?:\s?(ti|super|xtx|xt))?\b/);
    if (!found || wanted[1] !== found[1] || wanted[2] !== found[2] || wanted[3] !== found[3]) return null;
    for (const variant of ["2x", "3x", "oc", "ventus", "shadow", "prime"]) {
      if (queryTokens.includes(variant) && !normalizedName.split(" ").includes(variant)) return null;
    }
  }

  if (isAccessoryProduct(normalizedName) && !queryWantsAccessory(queryTokens)) {
    return null;
  }

  const normalizedTitle = normalizeProductName(product.title);
  const productModelText = normalizeProductName(
    `${product.name} ${product.title} ${product.model ?? ""}`,
  );
  const searchableText = `${product.normalizedName} ${normalizedName} ${normalizedTitle}`.replace(/\b(\d+)\s+(gb|tb)\b/g, "$1$2");
  const productWords = getQueryTokens(searchableText);
  const negatedTokens = getNegatedTokens(productWords);
  const matchedTokens = queryTokens.filter(
    (token) => searchableText.includes(token) && !negatedTokens.has(token),
  );
  const hasModelConflict = hasConflictingModelTokens({
    productText: productModelText,
    queryText: normalizedQuery,
  });

  if (hasModelConflict) {
    return null;
  }

  const relatedModelScore = getRelatedModelMatchScore(product, queryTokens);

  if (matchedTokens.length === 0 && relatedModelScore === 0) {
    return null;
  }

  // Match demasiado débil: si el query tiene 2+ palabras y el producto solo
  // coincide en la marca (ej. "Samsung microondas" para "samsung galaxy a55"),
  // lo descartamos para no ensuciar los similares.
  const brandTokens = product.brand
    ? new Set(getQueryTokens(normalizeProductName(product.brand)))
    : new Set<string>();
  const nonBrandMatched = matchedTokens.filter((token) => !brandTokens.has(token));

  if (
    queryTokens.length >= 2 &&
    nonBrandMatched.length === 0 &&
    relatedModelScore === 0
  ) {
    return null;
  }

  const allTokensMatch = matchedTokens.length === queryTokens.length;
  const directNameMatch =
    normalizedName === normalizedQuery ||
    normalizedTitle === normalizedQuery ||
    normalizedName.includes(normalizedQuery) ||
    normalizedTitle.includes(normalizedQuery);
  const modelTokensMatch = hasAllModelTokens({
    productText: productModelText,
    queryText: normalizedQuery,
  });
  const matchType: MatchType =
    modelTokensMatch &&
    !isBrandOnlyQuery(product, queryTokens) &&
    (directNameMatch || allTokensMatch)
      ? "exact"
      : "similar";
  const brandMatches =
    !!product.brand &&
    queryTokens.includes(normalizeProductName(product.brand).split(" ")[0]);
  const brandBonus = brandMatches ? 15 : 0;
  // Densidad: qué fracción del nombre del producto cubre el query. Premia
  // matches ajustados ("Perfume X") sobre nombres largos donde el token es
  // marginal ("LED decorativa ... perfume macroled").
  const coverageBonus = Math.round(
    (matchedTokens.length / Math.max(productWords.length, 1)) * 10,
  );
  const baseScore =
    matchType === "exact"
      ? 100 + matchedTokens.length * 10
      : Math.max(matchedTokens.length * 10, relatedModelScore);
  const score = baseScore + brandBonus + coverageBonus;

  return {
    matchedTokenCount: matchedTokens.length,
    product,
    queryTokenCount: queryTokens.length,
    matchType,
    score,
  };
}

function getRelevantCategorySlugs({
  exactMatches,
  normalizedQuery,
}: {
  exactMatches: SearchResultItem[];
  normalizedQuery: string;
}) {
  const categories = inferRelevantCategorySlugs(normalizedQuery);

  for (const exactMatch of exactMatches) {
    if (exactMatch.product.categoryId && exactMatch.product.categoryId !== "demo") {
      categories.add(exactMatch.product.categoryId);
    }
  }

  return categories;
}

function isRelevantSimilarMatch({
  item,
  relevantCategories,
}: {
  item: SearchResultItem;
  relevantCategories: Set<string>;
}) {
  if (item.score < MIN_SIMILAR_SCORE) {
    return false;
  }

  if (relevantCategories.size === 0) {
    return item.score >= MIN_SIMILAR_SCORE + 15;
  }

  return isRelatedCategory(item.product.categoryId, relevantCategories);
}

function splitMatches(products: ProviderProduct[], query: string) {
  const normalizedQuery = normalizeProductName(query)
    .replace(/\b(\d+)\s+(gb|tb)\b/g, "$1$2")
    .replace(/\b(rtx|gtx|rx)(\d{4})/g, "$1 $2");
  const queryEan = extractQueryEan(query);
  const scoredProducts = products
    .map((product) => scoreProduct(product, normalizedQuery, queryEan))
    .filter((product): product is ScoredProviderProduct => Boolean(product))
    .sort(
      (left, right) =>
        right.score - left.score || left.product.price - right.product.price,
    );

  // Identidad consistente y segura por variante: solo agrupa entre tiendas
  // cuando existe un identificador canónico confiable y especificaciones
  // compatibles (almacenamiento, RAM, GPU, CPU).
  const variantGroups = groupByConsistentVariant(scoredProducts, (entry) => ({
    brand: entry.product.brand,
    condition: entry.product.condition,
    ean: entry.product.ean,
    name: entry.product.name,
    slug: entry.product.slug,
    storeSlug: entry.product.storeSlug,
    title: entry.product.title,
  }));

  const groupedMatches = variantGroups
    .map((group) =>
      providerProductToSearchResultItem({
        canonicalKey: group.canonicalKey,
        matchConfidence: group.matchConfidence,
        scoredProducts: group.items,
        slug: group.slug,
      }),
    )
    .sort(
      (left, right) =>
        right.item.score - left.item.score ||
        (left.item.bestOffer?.price ?? 0) - (right.item.bestOffer?.price ?? 0),
    );
  const exactGroups = groupedMatches.filter(
    (entry) => entry.item.matchType === "exact",
  );
  const exactMatches = exactGroups.map((entry) => entry.item);
  const relevantCategories = getRelevantCategorySlugs({
    exactMatches,
    normalizedQuery,
  });
  const similarGroups = groupedMatches.filter(
    (entry) =>
      entry.item.matchType === "similar" &&
      isRelevantSimilarMatch({
        item: entry.item,
        relevantCategories,
      }),
  );
  const similarMatches = similarGroups.map((entry) => entry.item);

  return {
    exactGroups,
    exactMatches,
    similarGroups,
    similarMatches,
  };
}

function orderGroupsForPersistence(
  exactGroups: GroupedSearchMatch[],
  similarGroups: GroupedSearchMatch[],
  fresh: Map<string, ProviderProduct>,
): PersistSearchGroupInput[] {
  const prioritized = [
    ...exactGroups.slice(0, VISIBLE_EXACT_LIMIT),
    ...similarGroups.slice(0, VISIBLE_SIMILAR_LIMIT),
    ...exactGroups.slice(VISIBLE_EXACT_LIMIT),
    ...similarGroups.slice(VISIBLE_SIMILAR_LIMIT),
  ];

  return prioritized
    .map((entry) => ({
      canonicalKey: entry.canonicalKey,
      offers: entry.rawOffers.filter((offer) => fresh.has(offerKey(offer))),
      slug: entry.item.product.slug,
    }))
    .filter((entry) => entry.offers.length > 0);
}

function applyPersistenceSummary(
  items: SearchResultItem[],
  summary: PersistSearchSummary,
  cachedSlugs: Set<string>,
): SearchResultItem[] {
  const unavailableMessage =
    summary.databaseStatus === "ok"
      ? "La ficha comparativa no está disponible para este resultado. Podés abrir la oferta directo en la tienda."
      : "No pudimos guardar la ficha en este momento. Podés abrir la oferta directo en la tienda.";

  return items.map((item) => {
    if (item.product.isDemo) {
      return { ...item, detailAvailable: true };
    }

    const persistedSlug = summary.persistedSlugs.get(item.product.slug);
    if (persistedSlug) {
      const productId = `product-${persistedSlug}`;
      return {
        ...item,
        detailAvailable: true,
        detailUnavailableReason: undefined,
        product: {
          ...item.product,
          id: productId,
          slug: persistedSlug,
          offers: item.product.offers.map((offer) => ({
            ...offer,
            productId,
          })),
        },
        bestOffer: item.bestOffer ? { ...item.bestOffer, productId } : undefined,
      };
    }

    if (cachedSlugs.has(item.product.slug)) {
      return { ...item, detailAvailable: true, detailUnavailableReason: undefined };
    }

    return {
      ...item,
      detailAvailable: false,
      detailUnavailableReason: unavailableMessage,
    };
  });
}

function offerKey(product: ProviderProduct) {
  return product.storeSlug + ":" + product.externalId;
}

type CachedSearchEntry = { expiresAt: number; result: SearchResult };
const searchResponseCache = new Map<string, CachedSearchEntry>();

function getSearchCacheTtlMs(): number {
  const configured = Number(process.env.SEARCH_CACHE_TTL_SECONDS ?? "");
  if (Number.isFinite(configured) && configured >= 0) return configured * 1000;
  return process.env.NODE_ENV === "production" ? 60_000 : 0;
}

function getCachedSearch(key: string): SearchResult | null {
  const ttl = getSearchCacheTtlMs();
  if (ttl <= 0) return null;
  const hit = searchResponseCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    searchResponseCache.delete(key);
    return null;
  }
  return hit.result;
}

function setCachedSearch(key: string, result: SearchResult) {
  const ttl = getSearchCacheTtlMs();
  if (ttl <= 0) return;
  if (searchResponseCache.size >= 80) {
    const oldest = searchResponseCache.keys().next().value;
    if (oldest) searchResponseCache.delete(oldest);
  }
  searchResponseCache.set(key, { expiresAt: Date.now() + ttl, result });
}

async function resolveAnyStoreUrl(
  url: string,
  deps: SearchDependencies,
): Promise<ProviderProduct | null> {
  if (process.env.WEB_DISCOVERY_DISABLED === "true") return null;
  const readMerchantFn = deps.readMerchant ?? readMerchant;
  const fromWeb = await readMerchantFn(url).catch(() => null);
  if (fromWeb) return fromWeb;
  try {
    const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
    for (const provider of realProviders) {
      if (provider.name === "mercadolibre" || provider.blocked) continue;
      if (host.includes(provider.name)) {
        const found = await provider.getProductByUrl(url).catch(() => null);
        if (found) return found;
      }
    }
    // Fallback para hosts cuyo dominio difiere del slug (ej. supermercadosdia, perfumeriaspigmento).
    const candidates = realProviders.filter(
      (p) => p.name !== "mercadolibre" && !p.blocked,
    );
    for (const provider of candidates) {
      const found = await provider.getProductByUrl(url).catch(() => null);
      if (found) return found;
    }
  } catch {
    // ignore
  }
  return null;
}

async function searchText(
  rawQuery: string,
  searchedAt: Date,
  deps: SearchDependencies,
  origin?: { input: string; type: InputType; item: ProviderProduct | null },
): Promise<SearchResult> {
  const scope: SearchScope = deps.scope ?? "core";
  const mlProvider = deps.mercadoLibreProvider ?? mercadoLibreProvider;
  const persistGroups = deps.persistGroups ?? persistSearchResultGroups;
  const hasInjectedProviders =
    deps.mercadoLibreProvider !== undefined || deps.vtexProviders !== undefined;

  const queryEan = extractQueryEan(rawQuery);
  const synonymResolution =
    queryEan || origin || hasInjectedProviders
      ? { resolved: rawQuery, applied: null as string | null }
      : await resolveQuerySynonym(rawQuery);
  const query = synonymResolution.resolved;

  const cacheKey = `${scope}:${origin?.type ?? "text"}:${normalizeProductName(query)}`;
  if (!hasInjectedProviders && !origin) {
    const cached = getCachedSearch(cacheKey);
    if (cached) return cached;
  }

  const discoverWebFn =
    deps.discoverWeb ??
    (hasInjectedProviders || scope === "catalog"
      ? async () => ({ products: [] as ProviderProduct[], links: [] as { url: string; host: string }[] })
      : discoverWeb);
  const recentOffersFn =
    deps.recentOffers ??
    (hasInjectedProviders ? async () => [] as ProviderProduct[] : recentOffers);
  const markSoldOutFn = deps.markSoldOut ?? markSoldOut;
  const seed = origin?.item;

  // Selección inteligente de tiendas según vertical y scope (evita golpear 60
  // tiendas en cada búsqueda interactiva y permite "Buscar en más tiendas").
  let storeProviders: StoreProvider[];
  let totalAvailableStores: number;
  if (deps.vtexProviders !== undefined) {
    storeProviders = deps.vtexProviders;
    totalAvailableStores = storeProviders.length;
  } else if (scope === "catalog") {
    storeProviders = [];
    const previewSelection = selectActiveStoreSlugs({
      query,
      scope: "core",
      isEan: Boolean(queryEan),
    });
    totalAvailableStores = previewSelection.totalAvailable;
  } else {
    const { selected, totalAvailable } = selectActiveStoreSlugs({
      query,
      scope,
      isEan: Boolean(queryEan),
    });
    const selectedSet = new Set(selected);
    storeProviders = catalogApiProviders.filter(
      (provider) => !provider.blocked && selectedSet.has(provider.name),
    );
    totalAvailableStores = totalAvailable;
  }

  const storesQueried: string[] = [];
  const storesResponded: string[] = [];
  const storesFailed: string[] = [];

  const queryProvider = async (provider: StoreProvider): Promise<ProviderProduct[]> => {
    if (provider.blocked) return [];
    storesQueried.push(provider.name);
    try {
      const rows =
        queryEan && provider.searchProductsByEan
          ? await provider.searchProductsByEan(queryEan)
          : await provider.searchProducts(query);
      if (rows.length > 0) storesResponded.push(provider.name);
      return rows;
    } catch {
      storesFailed.push(provider.name);
      return [];
    }
  };

  // Consultamos catálogo propio, proveedores API reales y descubrimiento web en paralelo.
  const [providers, web, catalog] = await Promise.all([
    scope === "catalog"
      ? Promise.resolve([] as ProviderProduct[][])
      : Promise.all([
          queryProvider(mlProvider),
          ...storeProviders.map(queryProvider),
        ]),
    queryEan || scope === "catalog"
      ? Promise.resolve({ products: [] as ProviderProduct[], links: [] as { url: string; host: string }[] })
      : discoverWebFn(query, seed ?? undefined),
    recentOffersFn(query, searchedAt, {
      maxAgeHours: scope === "catalog" ? 72 : 24,
      ean: queryEan,
    }),
  ]);

  const liveFlat = providers.flat();
  for (const webProd of web.products) {
    if (!storesQueried.includes(webProd.storeSlug)) storesQueried.push(webProd.storeSlug);
    if (!storesResponded.includes(webProd.storeSlug)) storesResponded.push(webProd.storeSlug);
  }

  // Una respuesta actual, incluso sin stock, reemplaza a la captura previa.
  const fresh = new Map<string, ProviderProduct>();
  for (const product of [...liveFlat, ...web.products, ...(seed ? [seed] : [])]) {
    if (!product.isDemo && product.externalId) fresh.set(offerKey(product), product);
  }
  const combined = new Map(catalog.map((item) => [offerKey(item), item]));
  for (const [key, item] of fresh) combined.set(key, item);
  const soldOut = [...fresh.values()].filter(
    (item) =>
      !item.available &&
      (seed === item || catalog.some((stored) => offerKey(stored) === offerKey(item))),
  );
  if (soldOut.length > 0) {
    await markSoldOutFn(soldOut);
  }

  const wantsUsed = /\b(usad[oa]|reacondicionad[oa]|refurbished|outlet|seminuev[oa])\b/i.test(query);
  const products = [...combined.values()].filter(
    (p) =>
      p.available &&
      p.price > 0 &&
      p.currency === "ARS" &&
      (wantsUsed || (p.condition !== "USED" && p.condition !== "REFURBISHED")),
  );
  const matches = splitMatches(products, query);
  const realTotal = matches.exactMatches.length + matches.similarMatches.length;

  const base = {
    detectedType: origin?.type ?? "text",
    query: origin?.input ?? rawQuery,
    searchedAt,
    usedDemoFallback: false,
  } as const;
  const hasMoreStores =
    scope === "catalog" ||
    (scope === "core" && totalAvailableStores > storeProviders.length);
  const sourceBreakdown = {
    catalog: catalog.length,
    live: liveFlat.length,
    web: web.products.length,
  };

  if (realTotal > 0) {
    const cachedSlugs = new Set<string>();
    for (const group of [...matches.exactGroups, ...matches.similarGroups]) {
      if (group.rawOffers.some((offer) => !fresh.has(offerKey(offer)) && Boolean(offer.slug))) {
        cachedSlugs.add(group.item.product.slug);
      }
    }

    const groupsToPersist =
      scope === "catalog"
        ? []
        : orderGroupsForPersistence(matches.exactGroups, matches.similarGroups, fresh);
    const persistenceSummary: PersistSearchSummary =
      groupsToPersist.length > 0
        ? await persistGroups(groupsToPersist)
        : { persistedSlugs: new Map(), failedSlugs: new Set(), databaseStatus: "ok" };

    const exactMatches = applyPersistenceSummary(
      matches.exactMatches,
      persistenceSummary,
      cachedSlugs,
    );
    const similarMatches = applyPersistenceSummary(
      matches.similarMatches,
      persistenceSummary,
      cachedSlugs,
    );

    const storeNames = Array.from(new Set(products.map((product) => product.storeName)));
    const note = origin && !seed ? "No se pudo verificar la publicación original. " : "";
    const reused = products.some((p) => !fresh.has(offerKey(p)));
    const persistNote =
      persistenceSummary.databaseStatus === "ok"
        ? ""
        : " Algunas fichas no se pudieron guardar temporalmente, pero los enlaces a las tiendas siguen disponibles.";

    const finalResult: SearchResult = {
      ...createBaseResult({
        ...base,
        exactMatches,
        similarMatches,
        status: "ready",
        persistenceStatus: persistenceSummary.databaseStatus,
        message:
          scope === "catalog"
            ? `Mostrando ${storeNames.length} tienda${storeNames.length === 1 ? "" : "s"} guardadas recientemente mientras consultamos en vivo.`
            : note +
              "Ofertas de " +
              storeNames.slice(0, 6).join(", ") +
              (storeNames.length > 6 ? ` y ${storeNames.length - 6} más` : "") +
              "." +
              (reused ? " Se incluyen precios consultados en las últimas 24 horas." : "") +
              persistNote,
      }),
      comparisonQuery: query,
      appliedSynonym: synonymResolution.applied,
      didYouMean: null,
      webLinks: web.links,
      storesQueried,
      storesResponded,
      storesFailed,
      hasMoreStores,
      scope,
      sourceBreakdown,
    };

    if (!hasInjectedProviders && !origin && scope !== "catalog" && persistenceSummary.databaseStatus === "ok") {
      setCachedSearch(cacheKey, finalResult);
    }
    return finalResult;
  }

  const didYouMean = queryEan ? null : suggestTypoCorrection(rawQuery);
  return {
    ...createBaseResult({
      ...base,
      status: "ready",
      persistenceStatus: "skipped",
      message:
        scope === "catalog"
          ? "No había capturas recientes en el catálogo; buscando en tiendas en vivo..."
          : "No conseguimos un precio verificable con stock. Probá con la marca y el modelo.",
    }),
    comparisonQuery: query,
    appliedSynonym: synonymResolution.applied,
    didYouMean,
    webLinks: web.links,
    storesQueried,
    storesResponded,
    storesFailed,
    hasMoreStores,
    scope,
    sourceBreakdown,
  };
}

async function searchLink(
  query: string,
  searchedAt: Date,
  type: InputType,
  deps: SearchDependencies,
) {
  const mlProvider = deps.mercadoLibreProvider ?? mercadoLibreProvider;
  const fallbackMockProvider = deps.mockProvider ?? mockProvider;
  const ml = type === "mercadolibre_url";
  const url = parseHttpUrl(query);
  const catalogPage =
    ml &&
    url &&
    /\/(?:p|up)\/MLA-?\d+/i.test(url.pathname) &&
    !url.searchParams.has("item_id") &&
    !url.searchParams.has("item");
  const item =
    !url || catalogPage || url.username || url.password || url.port
      ? null
      : ml
        ? await mlProvider.getProductByUrl(query).catch(() => null)
        : await resolveAnyStoreUrl(url.href, deps);
  const terms = comparisonTerms(item?.title ?? linkTerms(query));
  if (terms) {
    return searchText(terms, searchedAt, deps, { input: query, type, item });
  }

  const mock = await fallbackMockProvider.getProductByUrl(query);
  if (mock) {
    return createBaseResult({
      query,
      searchedAt,
      detectedType: type,
      ...splitMatches([mock], mock.name),
      status: "ready",
      persistenceStatus: "skipped",
      usedDemoFallback: true,
      message: "Ejemplo de demostración.",
    });
  }
  return createBaseResult({
    query,
    searchedAt,
    detectedType: type,
    status: ml ? "mercadolibre_pending" : "unsupported_url",
    persistenceStatus: "skipped",
    usedDemoFallback: false,
    message:
      "No pudimos identificar el producto en ese enlace. Escribí la marca y el modelo.",
  });
}

export async function searchProducts(
  input: string,
  deps: SearchDependencies = {},
): Promise<SearchResult> {
  const query = input.trim().slice(0, 600);
  const searchedAt = new Date();

  if (!query) {
    return createBaseResult({
      query,
      detectedType: "text",
      status: "empty",
      message: "Ingresa un producto o pega un link para buscar.",
      persistenceStatus: "skipped",
      usedDemoFallback: true,
      searchedAt,
    });
  }

  const detectedType = detectInputType(query);

  if (detectedType !== "text") {
    return searchLink(query, searchedAt, detectedType, deps);
  }
  const directEan = extractQueryEan(query);
  if (directEan) {
    return searchText(directEan, searchedAt, deps);
  }
  const terms = publicTerms(query);
  if (!terms || parseHttpUrl(query)) {
    return createBaseResult({
      query,
      searchedAt,
      detectedType,
      status: "empty",
      persistenceStatus: "skipped",
      usedDemoFallback: false,
      message: "Ingresá un nombre de producto o un enlace público a la ficha.",
    });
  }
  return searchText(terms, searchedAt, deps);
}
