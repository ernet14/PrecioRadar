import {
  mercadoLibreProvider,
  mockProvider,
  vtexProviders,
} from "@/providers/stores";
import {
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
  Store,
} from "@/types";

export type SearchDependencies = {
  mercadoLibreProvider?: StoreProvider;
  vtexProviders?: StoreProvider[];
  mockProvider?: StoreProvider;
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

function getMercadoLibreSearchHint(url: string) {
  const parsedUrl = parseUrl(url);

  if (!parsedUrl) {
    return "";
  }

  const queryHint =
    parsedUrl.searchParams.get("q") ??
    parsedUrl.searchParams.get("search") ??
    "";
  const pathHint = parsedUrl.pathname
    .split("/")
    .join(" ")
    .replace(/[_-]+/g, " ");
  const ignoredTokens = new Set(["ar", "com", "item", "jm", "la", "mla", "p"]);

  return normalizeProductName(`${queryHint} ${pathHint}`)
    .split(" ")
    .filter((token) => token && !ignoredTokens.has(token))
    .filter((token) => !/^mla\d+$/i.test(token))
    .filter((token) => !/^\d+$/.test(token))
    .join(" ");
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
  scoredProducts,
  slug,
}: {
  slug: string;
  canonicalKey: string | null;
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

  if (isAccessoryProduct(normalizedName) && !queryWantsAccessory(queryTokens)) {
    return null;
  }

  const normalizedTitle = normalizeProductName(product.title);
  const productModelText = normalizeProductName(
    `${product.name} ${product.title} ${product.model ?? ""}`,
  );
  const searchableText = `${product.normalizedName} ${normalizedName} ${normalizedTitle}`;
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
  const normalizedQuery = normalizeProductName(query);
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
): PersistSearchGroupInput[] {
  const prioritized = [
    ...exactGroups.slice(0, VISIBLE_EXACT_LIMIT),
    ...similarGroups.slice(0, VISIBLE_SIMILAR_LIMIT),
    ...exactGroups.slice(VISIBLE_EXACT_LIMIT),
    ...similarGroups.slice(VISIBLE_SIMILAR_LIMIT),
  ];

  return prioritized.map((entry) => ({
    canonicalKey: entry.canonicalKey,
    offers: entry.rawOffers,
    slug: entry.item.product.slug,
  }));
}

function applyPersistenceSummary(
  items: SearchResultItem[],
  summary: PersistSearchSummary,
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

    return {
      ...item,
      detailAvailable: false,
      detailUnavailableReason: unavailableMessage,
    };
  });
}

async function searchText(
  query: string,
  searchedAt: Date,
  deps: SearchDependencies,
) {
  const mlProvider = deps.mercadoLibreProvider ?? mercadoLibreProvider;
  const storeVtexProviders = deps.vtexProviders ?? vtexProviders;
  const fallbackMockProvider = deps.mockProvider ?? mockProvider;
  const persistGroups = deps.persistGroups ?? persistSearchResultGroups;
  const queryEan = extractQueryEan(query);

  // Consultamos todos los proveedores reales en paralelo. Si la consulta es un
  // EAN, usamos además la búsqueda directa por código de barras en VTEX.
  const providerResults = await Promise.all([
    mlProvider.searchProducts(query),
    ...storeVtexProviders.map((provider) =>
      queryEan && provider.searchProductsByEan
        ? provider.searchProductsByEan(queryEan)
        : provider.searchProducts(query),
    ),
  ]);
  const realProducts = providerResults.flat();
  const realMatches = splitMatches(realProducts, query);
  const realTotal =
    realMatches.exactMatches.length + realMatches.similarMatches.length;

  if (realTotal > 0) {
    // Persistimos ANTES de responder (priorizando los resultados visibles y
    // todas las ofertas de cada grupo) para que «Ver comparación» abra la ficha
    // al primer clic, al recargar y por URL directa.
    const groupsToPersist = orderGroupsForPersistence(
      realMatches.exactGroups,
      realMatches.similarGroups,
    );
    const persistenceSummary = await persistGroups(groupsToPersist);
    const exactMatches = applyPersistenceSummary(
      realMatches.exactMatches,
      persistenceSummary,
    );
    const similarMatches = applyPersistenceSummary(
      realMatches.similarMatches,
      persistenceSummary,
    );

    const storeNames = Array.from(
      new Set(realProducts.map((product) => product.storeName)),
    );
    const storesLabel =
      storeNames.length > 1
        ? `${storeNames.slice(0, -1).join(", ")} y ${storeNames.at(-1)}`
        : storeNames[0];
    const message =
      persistenceSummary.databaseStatus === "ok"
        ? `Resultados reales obtenidos desde ${storesLabel}.`
        : `Resultados reales obtenidos desde ${storesLabel}. Algunas fichas no se pudieron guardar temporalmente, pero los enlaces a las tiendas siguen disponibles.`;

    return createBaseResult({
      query,
      detectedType: "text",
      exactMatches,
      similarMatches,
      status: "ready",
      message,
      persistenceStatus: persistenceSummary.databaseStatus,
      usedDemoFallback: false,
      searchedAt,
    });
  }

  const products = await fallbackMockProvider.searchProducts(query);
  const matches = splitMatches(products, query);
  const total = matches.exactMatches.length + matches.similarMatches.length;

  return createBaseResult({
    query,
    detectedType: "text",
    exactMatches: matches.exactMatches,
    similarMatches: matches.similarMatches,
    status: "ready",
    message:
      total === 0
        ? "No encontramos resultados demo para esta busqueda."
        : "Resultados demo generados con mockProvider.",
    persistenceStatus: "skipped",
    usedDemoFallback: true,
    searchedAt,
  });
}

async function searchGenericUrl(
  query: string,
  searchedAt: Date,
  deps: SearchDependencies,
) {
  const fallbackMockProvider = deps.mockProvider ?? mockProvider;
  const mockProduct = await fallbackMockProvider.getProductByUrl(query);

  if (mockProduct) {
    const matches = splitMatches([mockProduct], mockProduct.name);

    return createBaseResult({
      query,
      detectedType: "url",
      exactMatches: matches.exactMatches,
      similarMatches: matches.similarMatches,
      status: "ready",
      message: "URL encontrada en los datos demo.",
      persistenceStatus: "skipped",
      usedDemoFallback: true,
      searchedAt,
    });
  }

  return createBaseResult({
    query,
    detectedType: "url",
    status: "unsupported_url",
    message:
      "Por ahora solo preparamos URLs de MercadoLibre y URLs demo conocidas.",
    persistenceStatus: "skipped",
    usedDemoFallback: true,
    searchedAt,
  });
}

async function searchMercadoLibreUrl(
  query: string,
  searchedAt: Date,
  deps: SearchDependencies,
) {
  const mlProvider = deps.mercadoLibreProvider ?? mercadoLibreProvider;
  const storeVtexProviders = deps.vtexProviders ?? vtexProviders;
  const fallbackMockProvider = deps.mockProvider ?? mockProvider;
  const persistGroups = deps.persistGroups ?? persistSearchResultGroups;

  const mercadoLibreProduct = await mlProvider.getProductByUrl(query);

  if (mercadoLibreProduct) {
    const matches = splitMatches([mercadoLibreProduct], mercadoLibreProduct.name);
    const persistenceSummary = await persistGroups(
      orderGroupsForPersistence(matches.exactGroups, matches.similarGroups),
    );

    return createBaseResult({
      query,
      detectedType: "mercadolibre_url",
      exactMatches: applyPersistenceSummary(matches.exactMatches, persistenceSummary),
      similarMatches: applyPersistenceSummary(matches.similarMatches, persistenceSummary),
      status: "ready",
      message: "Producto resuelto desde MercadoLibreProvider.",
      persistenceStatus: persistenceSummary.databaseStatus,
      usedDemoFallback: false,
      searchedAt,
    });
  }

  const mockProduct = await fallbackMockProvider.getProductByUrl(query);

  if (mockProduct) {
    const matches = splitMatches([mockProduct], mockProduct.name);

    return createBaseResult({
      query,
      detectedType: "mercadolibre_url",
      exactMatches: matches.exactMatches,
      similarMatches: matches.similarMatches,
      status: "ready",
      message: "URL MercadoLibre demo encontrada en mockProvider.",
      persistenceStatus: "skipped",
      usedDemoFallback: true,
      searchedAt,
    });
  }

  const fallbackQuery = getMercadoLibreSearchHint(query);

  if (fallbackQuery) {
    const providerResults = await Promise.all(
      storeVtexProviders.map((provider) => provider.searchProducts(fallbackQuery)),
    );
    const fallbackProducts = providerResults.flat();
    const matches = splitMatches(fallbackProducts, fallbackQuery);

    if (matches.exactMatches.length + matches.similarMatches.length > 0) {
      const persistenceSummary = await persistGroups(
        orderGroupsForPersistence(matches.exactGroups, matches.similarGroups),
      );
      return createBaseResult({
        query,
        detectedType: "mercadolibre_url",
        exactMatches: applyPersistenceSummary(matches.exactMatches, persistenceSummary),
        similarMatches: applyPersistenceSummary(matches.similarMatches, persistenceSummary),
        status: "ready",
        message:
          "No resolvimos el link de MercadoLibre; te mostramos productos equivalentes en otras tiendas.",
        persistenceStatus: persistenceSummary.databaseStatus,
        usedDemoFallback: false,
        searchedAt,
      });
    }
  }

  return createBaseResult({
    query,
    detectedType: "mercadolibre_url",
    status: "mercadolibre_pending",
    message: "No pudimos resolver el link de MercadoLibre.",
    persistenceStatus: "skipped",
    usedDemoFallback: true,
    searchedAt,
  });
}

export async function searchProducts(
  input: string,
  deps: SearchDependencies = {},
): Promise<SearchResult> {
  const query = input.trim();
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

  if (detectedType === "mercadolibre_url") {
    return searchMercadoLibreUrl(query, searchedAt, deps);
  }

  if (detectedType === "url") {
    return searchGenericUrl(query, searchedAt, deps);
  }

  return searchText(query, searchedAt, deps);
}
