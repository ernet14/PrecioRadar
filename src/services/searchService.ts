import { comparisonTerms, linkTerms, publicTerms } from "@/lib/searchTerms";
import { parseHttpUrl } from "@/lib/utils/input";
import { readMerchant } from "@/providers/stores/webProviders";
import { discoverWeb, recentOffers } from "@/services/webDiscoveryService";
import {
  mercadoLibreProvider,
  mockProvider,
  vtexProviders,
} from "@/providers/stores";
import { markSoldOut, persistSearchResults } from "@/services/priceSnapshotService";
import type { ProviderProduct } from "@/providers/stores";
import {
  detectInputType,
  getCanonicalProductKey,
  normalizeProductName,
  slugify,
} from "@/lib/utils";
import { normalizeCategorySlug } from "@/data/categories";
import type {
  InputType,
  MatchType,
  ProductOffer,
  ProductWithOffers,
  Recommendation,
  SearchResult,
  SearchResultItem,
  SearchResultStatus,
  Store,
} from "@/types";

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

function providerProductToSearchResultItem(
  scoredProducts: ScoredProviderProduct[],
): SearchResultItem {
  const sortedProducts = [...scoredProducts].sort(
    (left, right) =>
      left.product.price - right.product.price || right.score - left.score,
  );
  const bestScoredProduct = sortedProducts[0];
  const product = bestScoredProduct.product;
  const normalizedName = product.normalizedName;
  // Slug canónico (marca + SKU) para que la tarjeta enlace al mismo detalle que
  // persiste el cron, fusionando las ofertas de varias tiendas.
  const productSlug =
    product.slug ??
    getCanonicalProductKey({ name: product.name, brand: product.brand, ean: product.ean }) ??
    slugify(product.name);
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
    product: productWithOffers,
    bestOffer,
    matchType,
    score,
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

function scoreProduct(
  product: ProviderProduct,
  normalizedQuery: string,
): ScoredProviderProduct | null {
  if (!normalizedQuery) {
    return null;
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
  const normalizedQuery = normalizeProductName(query).replace(/\b(\d+)\s+(gb|tb)\b/g, "$1$2").replace(/\b(rtx|gtx|rx)(\d{4})/g, "$1 $2");
  const scoredProducts = products
    .map((product) => scoreProduct(product, normalizedQuery))
    .filter((product): product is ScoredProviderProduct => Boolean(product))
    .sort(
      (left, right) =>
        right.score - left.score || left.product.price - right.product.price,
    );
  const productGroups = new Map<string, ScoredProviderProduct[]>();

  for (const scoredProduct of scoredProducts) {
    // Agrupamos por clave canónica (marca + SKU) para fusionar el MISMO
    // producto entre tiendas; si no hay SKU confiable caemos al nombre
    // normalizado (comportamiento previo, sin agrupar cross-store).
    const key = scoredProduct.product.slug ??
      getCanonicalProductKey({
        name: scoredProduct.product.name,
        brand: scoredProduct.product.brand,
        ean: scoredProduct.product.ean,
      }) ?? slugify(scoredProduct.product.name);
    const currentGroup = productGroups.get(key) ?? [];
    currentGroup.push(scoredProduct);
    productGroups.set(key, currentGroup);
  }

  const groupedMatches = Array.from(productGroups.values())
    .map(providerProductToSearchResultItem)
    .sort(
      (left, right) =>
        right.score - left.score ||
        (left.bestOffer?.price ?? 0) - (right.bestOffer?.price ?? 0),
    );
  const exactMatches = groupedMatches.filter(
    (product) => product.matchType === "exact",
  );
  const relevantCategories = getRelevantCategorySlugs({
    exactMatches,
    normalizedQuery,
  });
  const similarMatches = groupedMatches.filter(
    (product) =>
      product.matchType === "similar" &&
      isRelevantSimilarMatch({
        item: product,
        relevantCategories,
      }),
  );

  return {
    exactMatches,
    similarMatches,
  };
}

function offerKey(product: ProviderProduct) {
  return product.storeSlug + ":" + product.externalId;
}

async function searchText(
  query: string,
  searchedAt: Date,
  origin?: { input: string; type: InputType; item: ProviderProduct | null },
): Promise<SearchResult> {
  const seed = origin?.item;
  const [providers, web, catalog] = await Promise.all([
    Promise.all([mercadoLibreProvider, ...vtexProviders].map(provider =>
      provider.searchProducts(query).catch(() => []))),
    discoverWeb(query, seed ?? undefined),
    recentOffers(query, searchedAt),
  ]);
  // Una respuesta actual, incluso sin stock, reemplaza a la captura previa.
  const fresh = new Map<string, ProviderProduct>();
  for (const product of [...providers.flat(), ...web.products, ...(seed ? [seed] : [])]) {
    if (!product.isDemo && product.externalId) fresh.set(offerKey(product), product);
  }
  const combined = new Map(catalog.map(item => [offerKey(item), item]));
  for (const [key, item] of fresh) combined.set(key, item);
  await markSoldOut([...fresh.values()].filter(item => !item.available &&
    (seed === item || catalog.some(stored => offerKey(stored) === offerKey(item)))));
  const products = [...combined.values()].filter(p => p.available && p.price > 0 &&
    p.currency === "ARS" && p.condition !== "USED" && p.condition !== "REFURBISHED");
  const matches = splitMatches(products, query);
  const groups = [...matches.exactMatches, ...matches.similarMatches];
  const visible = [...matches.exactMatches.slice(0, 8), ...matches.similarMatches.slice(0, 4)];
  const storeNames = new Set<string>();
  const primary: ProviderProduct[] = [];
  const additional: ProviderProduct[] = [];
  for (const group of visible) {
    let first = true;
    for (const offer of group.product.offers) {
      if (!offer.store) continue;
      storeNames.add(offer.store.name);
      const product = fresh.get(offer.store.slug + ":" + offer.externalId);
      if (product) {
        (first ? primary : additional).push(product);
        first = false;
      }
    }
  }
  const base = {
    detectedType: origin?.type ?? "text",
    query: origin?.input ?? query, searchedAt, usedDemoFallback: false,
  } as const;
  if (groups.length) {
    // Cada ficha visible recibe al menos una oferta antes de completar el cupo.
    await persistSearchResults([...primary, ...additional]);
    const note = origin && !seed ? "No se pudo verificar la publicación original. " : "";
    const reused = products.some(p => !fresh.has(offerKey(p)));
    return {
      ...createBaseResult({ ...base, ...matches, status: "ready",
        message: note + "Ofertas de " + [...storeNames].join(", ") + "." +
          (reused ? " Se incluyen precios consultados en las últimas 24 horas." : ""),
      }),
      comparisonQuery: query, webLinks: web.links,
    };
  }
  return {
    ...createBaseResult({ ...base, status: "ready",
      message: "No conseguimos un precio verificable con stock. Probá con la marca y el modelo.",
    }),
    comparisonQuery: query, webLinks: web.links,
  };
}

async function searchLink(query: string, searchedAt: Date, type: InputType) {
  const ml = type === "mercadolibre_url";
  const url = parseHttpUrl(query);
  const catalogPage = ml && url && /\/(?:p|up)\/MLA-?\d+/i.test(url.pathname) &&
    !url.searchParams.has("item_id") && !url.searchParams.has("item");
  const item = !url || catalogPage || url.username || url.password || url.port ? null :
    ml ? await mercadoLibreProvider.getProductByUrl(query) :
    process.env.WEB_DISCOVERY_DISABLED === "true" ? null : await readMerchant(url.href);
  const terms = comparisonTerms(item?.title ?? linkTerms(query));
  if (terms) return searchText(terms, searchedAt, { input: query, type, item });

  const mock = await mockProvider.getProductByUrl(query);
  if (mock) return createBaseResult({
    query, searchedAt, detectedType: type, ...splitMatches([mock], mock.name),
    status: "ready", usedDemoFallback: true, message: "Ejemplo de demostración.",
  });
  return createBaseResult({
    query, searchedAt, detectedType: type,
    status: ml ? "mercadolibre_pending" : "unsupported_url", usedDemoFallback: false,
    message: "No pudimos identificar el producto en ese enlace. Escribí la marca y el modelo.",
  });
}

export async function searchProducts(input: string): Promise<SearchResult> {
  const query = input.trim().slice(0, 600);
  const searchedAt = new Date();

  if (!query) {
    return createBaseResult({
      query,
      detectedType: "text",
      status: "empty",
      message: "Ingresa un producto o pega un link para buscar.",
      usedDemoFallback: true,
      searchedAt,
    });
  }

  const detectedType = detectInputType(query);

  if (detectedType !== "text") return searchLink(query, searchedAt, detectedType);
  const terms = publicTerms(query);
  if (!terms || parseHttpUrl(query)) return createBaseResult({
    query, searchedAt, detectedType, status: "empty", usedDemoFallback: false,
    message: "Ingresá un nombre de producto o un enlace público a la ficha.",
  });
  return searchText(terms, searchedAt);
}
