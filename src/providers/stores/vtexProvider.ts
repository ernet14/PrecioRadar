import { extractVtexPriceBreakdown } from "@/lib/pricing";
import { inferProductCondition, normalizeProductName, slugify } from "@/lib/utils";
import { normalizeCategorySlug } from "@/data/categories";
import {
  isCircuitOpen,
  recordCircuitFailure,
  recordCircuitSuccess,
} from "@/lib/circuitBreaker";
import type {
  CatalogPageInput,
  ProviderPrice,
  ProviderPriceInput,
  ProviderProduct,
  StoreProvider,
} from "@/providers/stores/types";
import {
  getProviderErrorMessage,
  recordProviderLog,
} from "@/services/providerLogService";

// Muchos retailers argentinos (Frávega, Cetrogar, Naldo, OnCity, Easy, Coppel,
// Carrefour, Jumbo, ...) corren sobre VTEX y exponen la Search API pública de
// catálogo (`/api/catalog_system/pub/...`), la misma que usa su frontend.
// No es scraping de HTML: es una API JSON pública de VTEX. Este factory crea un
// StoreProvider por tienda compartiendo toda la lógica.

export type VtexStoreConfig = {
  name: string;
  storeSlug: string;
  storeName: string;
  baseUrl: string;
  // Marca la tienda como bloqueada (p. ej. 403 persistente): no se hacen
  // requests y el cron/búsqueda la saltean sin reintentar.
  blocked?: boolean;
  // Sales channel (sc) de VTEX. Algunas tiendas (p. ej. Más Online) sólo
  // devuelven precios con `&sc=N`; sin él `commertialOffer.Price` viene en 0.
  salesChannel?: number;
};

const requestTimeoutMs = 6000;
const searchLimit = 24;
const defaultRateLimitBackoffMs = 2_000;
const maxRateLimitBackoffMs = 10_000;

function normalizeVtexSearchQuery(query: string) {
  return query.replace(/\+/g, " ").replace(/\s+/g, " ").trim();
}

type VtexCommertialOffer = {
  Price?: unknown;
  ListPrice?: unknown;
  IsAvailable?: unknown;
  AvailableQuantity?: unknown;
  Installments?: unknown;
};

type VtexSeller = { commertialOffer?: VtexCommertialOffer };

type VtexItem = {
  itemId?: unknown;
  name?: unknown;
  nameComplete?: unknown;
  ean?: unknown;
  referenceId?: { Value?: unknown }[];
  images?: { imageUrl?: unknown }[];
  sellers?: VtexSeller[];
};

type VtexProduct = {
  productId?: unknown;
  productName?: unknown;
  brand?: unknown;
  link?: unknown;
  linkText?: unknown;
  categories?: unknown;
  items?: VtexItem[];
};

function asVtexProduct(data: unknown): VtexProduct | null {
  if (!data || typeof data !== "object") return null;
  return data as VtexProduct;
}

function getBestOfferFromItem(item: VtexItem | undefined): {
  price: number;
  listPrice?: unknown;
  installments?: unknown;
  available: boolean;
} | null {
  const sellers = Array.isArray(item?.sellers) ? item.sellers : [];
  let bestAvailable: { price: number; listPrice?: unknown; installments?: unknown; available: true } | null = null;
  let firstUnavailable: { price: number; listPrice?: unknown; installments?: unknown; available: false } | null = null;

  for (const seller of sellers) {
    const offer = seller?.commertialOffer;
    if (!offer || typeof offer.Price !== "number" || !Number.isFinite(offer.Price) || offer.Price <= 0) {
      continue;
    }
    const explicitlyUnavailable =
      offer.IsAvailable === false ||
      (typeof offer.AvailableQuantity === "number" && offer.AvailableQuantity <= 0);
    if (!explicitlyUnavailable) {
      if (!bestAvailable || offer.Price < bestAvailable.price) {
        bestAvailable = {
          price: offer.Price,
          listPrice: offer.ListPrice,
          installments: offer.Installments,
          available: true,
        };
      }
    } else if (!firstUnavailable) {
      firstUnavailable = {
        price: offer.Price,
        listPrice: offer.ListPrice,
        installments: offer.Installments,
        available: false,
      };
    }
  }

  return bestAvailable ?? firstUnavailable;
}

function getBestOffer(product: VtexProduct) {
  const items = Array.isArray(product.items) ? product.items : [];
  let fallback: ReturnType<typeof getBestOfferFromItem> = null;
  for (const item of items) {
    const candidate = getBestOfferFromItem(item);
    if (!candidate) continue;
    if (candidate.available) return candidate;
    if (!fallback) fallback = candidate;
  }
  return fallback;
}

function getRateLimitBackoffMs(response: Response) {
  const retryAfter = response.headers.get("retry-after")?.trim();
  if (!retryAfter) return defaultRateLimitBackoffMs;

  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1_000, maxRateLimitBackoffMs);
  }

  const retryAt = Date.parse(retryAfter);
  if (Number.isFinite(retryAt)) {
    return Math.min(Math.max(0, retryAt - Date.now()), maxRateLimitBackoffMs);
  }

  return defaultRateLimitBackoffMs;
}

function wait(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function getImageUrl(product: VtexProduct): string | null {
  const image = product.items?.[0]?.images?.[0]?.imageUrl;
  return typeof image === "string" ? image : null;
}

// VTEX expone el código de barras en items[].ean (a veces vacío o "0"). Lo
// devolvemos crudo; la normalización/validación vive en normalizeEan.
function getEan(product: VtexProduct): string | null {
  const ean = product.items?.[0]?.ean;
  return typeof ean === "string" && ean.trim() ? ean.trim() : null;
}

function getCategorySlug(product: VtexProduct): string | null {
  if (!Array.isArray(product.categories) || product.categories.length === 0) return null;
  const first = product.categories[0];
  if (typeof first !== "string") return null;
  // VTEX entrega "/Celulares/Accesorios.../" — usamos el primer segmento.
  const segment = first.split("/").filter(Boolean)[0];
  const rawSlug = segment ? slugify(segment) : null;
  return normalizeCategorySlug({
    name: typeof product.productName === "string" ? product.productName : null,
    slug: rawSlug,
  });
}

function extractProductId(url: string): string | null {
  // VTEX product URL: .../slug-{productId}/p
  const match = url.match(/-(\d{4,})\/p(?:$|[/?#])/i);
  return match ? match[1] : null;
}

function shouldOpenCircuitForVtexFailure(status: number | undefined, errorMessage: string | undefined) {
  if (typeof status !== "number") return true;
  if (status < 400 || status >= 500) return true;

  return status === 400 && /scripts are not allowed/i.test(errorMessage ?? "");
}

export function createVtexProvider(config: VtexStoreConfig): StoreProvider {
  const { name, storeSlug, storeName, baseUrl, blocked = false, salesChannel } = config;
  const scParam = typeof salesChannel === "number" ? `&sc=${salesChannel}` : "";
  const circuitName = `vtex:${storeSlug}`;
  let rateLimitedUntil = 0;
  const hostPattern = new RegExp(
    baseUrl.replace(/^https?:\/\//, "").replace(/\./g, "\\."),
    "i",
  );

  async function fetchVtexOnce(path: string): Promise<{
    data: unknown | null;
    errorMessage?: string;
    status?: number;
    rateLimitBackoffMs?: number;
  }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        headers: {
          Accept: "application/json",
          "User-Agent": "PrecioRadar/1.0 (+https://www.precio-radar.com)",
        },
        signal: controller.signal,
      });
      // VTEX search responde 206 (Partial Content) en éxito por el rango _from/_to.
      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        return {
          data: null,
          errorMessage: `HTTP ${response.status} desde ${storeName}.${
            bodyText ? ` ${bodyText.slice(0, 160)}` : ""
          }`,
          rateLimitBackoffMs:
            response.status === 429 ? getRateLimitBackoffMs(response) : undefined,
          status: response.status,
        };
      }
      return { data: await response.json(), status: response.status };
    } catch (error) {
      return { data: null, errorMessage: getProviderErrorMessage(error) };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function fetchVtex(path: string) {
    const pendingBackoff = rateLimitedUntil - Date.now();
    if (pendingBackoff > 0) await wait(pendingBackoff);

    const firstAttempt = await fetchVtexOnce(path);
    if (firstAttempt.status !== 429) return firstAttempt;

    const backoffMs = firstAttempt.rateLimitBackoffMs ?? defaultRateLimitBackoffMs;
    rateLimitedUntil = Date.now() + backoffMs;
    if (backoffMs > 0) await wait(backoffMs);

    const secondAttempt = await fetchVtexOnce(path);
    if (secondAttempt.status === 429) {
      rateLimitedUntil =
        Date.now() + (secondAttempt.rateLimitBackoffMs ?? defaultRateLimitBackoffMs);
    }
    return secondAttempt;
  }

  function unavailablePrice(
    externalId: string,
    lastKnownPrice: number | undefined,
  ): ProviderPrice | null {
    if (
      typeof lastKnownPrice !== "number" ||
      !Number.isFinite(lastKnownPrice) ||
      lastKnownPrice <= 0
    ) {
      return null;
    }

    return {
      externalId,
      price: lastKnownPrice,
      currency: "ARS",
      available: false,
      isDemo: false,
      lastCheckedAt: new Date(),
    };
  }

  async function recordFailure(action: string, errorMessage: string) {
    await recordProviderLog({ action, errorMessage, provider: name, status: "failed", storeSlug });
  }

  const provider: StoreProvider = {
    name,
    blocked,

    async searchProducts(query: string) {
      if (blocked) return [];
      const normalizedQuery = normalizeVtexSearchQuery(query);
      if (!normalizedQuery) return [];

      if (isCircuitOpen(circuitName)) {
        await recordProviderLog({
          action: "fetch.circuitOpen",
          errorMessage: `Circuito ${storeName} abierto por fallos consecutivos.`,
          provider: name,
          status: "skipped",
          storeSlug,
        });
        return [];
      }

      const startedAt = performance.now();
      const path = `/api/catalog_system/pub/products/search/${encodeURIComponent(
        normalizedQuery,
      )}?_from=0&_to=${searchLimit - 1}${scParam}`;
      const result = await fetchVtex(path);
      const latencyMs = performance.now() - startedAt;

      if (result.errorMessage || result.data === null) {
        // La mayoria de 4xx son permanentes, pero VTEX usa 400 "Scripts are
        // not allowed" como bloqueo anti-automatizacion. En ese caso abrimos
        // circuito para no seguir golpeando todas las tiendas y llenar logs.
        if (shouldOpenCircuitForVtexFailure(result.status, result.errorMessage)) {
          recordCircuitFailure(circuitName);
        }
        await recordFailure("searchProducts", result.errorMessage ?? "Sin datos.");
        return [];
      }

      recordCircuitSuccess(circuitName);

      if (!Array.isArray(result.data)) {
        await recordFailure("searchProducts", `${storeName} devolvió una respuesta inválida.`);
        return [];
      }

      const products: ProviderProduct[] = [];
      let invalid = 0;
      for (const item of result.data) {
        try {
          products.push(provider.normalizeProductData(item));
        } catch {
          invalid += 1;
        }
      }

      // Evitar inflar ProviderLog con cada búsqueda exitosa rápida.
      if (invalid > 0 || latencyMs >= 3_000) {
        await recordProviderLog({
          action: invalid > 0 ? "searchProducts.partial" : "searchProducts.slow",
          errorMessage: invalid > 0 ? `${invalid} resultados no se pudieron normalizar.` : undefined,
          latencyMs,
          provider: name,
          status: "success",
          storeSlug,
        });
      }

      return products;
    },

    async searchProductsByEan(ean: string) {
      if (blocked) return [];
      const digits = ean.replace(/\D/g, "");
      if (digits.length < 8 || digits.length > 14) return [];

      if (isCircuitOpen(circuitName)) {
        return [];
      }

      const startedAt = performance.now();
      const path = `/api/catalog_system/pub/products/search?fq=alternateIds_Ean:${encodeURIComponent(
        digits,
      )}${scParam}`;
      const result = await fetchVtex(path);
      const latencyMs = performance.now() - startedAt;

      if (result.errorMessage || result.data === null) {
        if (shouldOpenCircuitForVtexFailure(result.status, result.errorMessage)) {
          recordCircuitFailure(circuitName);
        }
        await recordFailure("searchProductsByEan", result.errorMessage ?? "Sin datos.");
        return [];
      }

      recordCircuitSuccess(circuitName);

      if (!Array.isArray(result.data)) {
        await recordFailure("searchProductsByEan", `${storeName} devolvió una respuesta inválida.`);
        return [];
      }

      const products: ProviderProduct[] = [];
      let invalid = 0;
      for (const item of result.data) {
        try {
          products.push(provider.normalizeProductData(item));
        } catch {
          invalid += 1;
        }
      }

      if (invalid > 0 || latencyMs >= 3_000) {
        await recordProviderLog({
          action: invalid > 0 ? "searchProductsByEan.partial" : "searchProductsByEan.slow",
          errorMessage: invalid > 0 ? `${invalid} resultados no se pudieron normalizar.` : undefined,
          latencyMs,
          provider: name,
          status: "success",
          storeSlug,
        });
      }

      return products;
    },

    async listCatalogPage({ page, pageSize, categoryPath }: CatalogPageInput) {
      if (blocked || isCircuitOpen(circuitName)) return [];
      const safePage = Math.max(1, Math.floor(page));
      const safeSize = Math.min(48, Math.max(1, Math.floor(pageSize)));
      const from = (safePage - 1) * safeSize;
      // VTEX limits _to to 2500 on public catalog search.
      if (from > 2450) return [];
      const to = Math.min(2499, from + safeSize - 1);
      const prefix = categoryPath ? `/${categoryPath.replace(/^\/+|\/+$/g, "")}` : "";
      const path = `/api/catalog_system/pub/products/search${prefix}?_from=${from}&_to=${to}${scParam}`;
      const result = await fetchVtex(path);
      if (result.errorMessage || !Array.isArray(result.data)) return [];
      recordCircuitSuccess(circuitName);
      const products: ProviderProduct[] = [];
      for (const raw of result.data) {
        try {
          products.push(provider.normalizeProductData(raw));
        } catch {
          // ignore unnormalizable item
        }
      }
      return products;
    },

    async getProductByUrl(url: string) {
      if (blocked) return null;
      try {
        if (!hostPattern.test(url)) return null;
        const productId = extractProductId(url);
        if (!productId) {
          await recordFailure("getProductByUrl", "No se pudo extraer productId del link.");
          return null;
        }
        const result = await fetchVtex(
          `/api/catalog_system/pub/products/search?fq=productId:${encodeURIComponent(productId)}${scParam}`,
        );
        if (result.errorMessage || !Array.isArray(result.data) || result.data.length === 0) {
          if (result.errorMessage) await recordFailure("getProductByUrl", result.errorMessage);
          return null;
        }
        return provider.normalizeProductData(result.data[0]);
      } catch (error) {
        await recordFailure("getProductByUrl", getProviderErrorMessage(error));
        return null;
      }
    },

    async getCurrentPrice(input: ProviderPriceInput): Promise<ProviderPrice | null> {
      if (blocked) return null;
      try {
        const productId = input.externalId ?? (input.url ? extractProductId(input.url) : null);
        if (!productId) return null;
        const result = await fetchVtex(
          `/api/catalog_system/pub/products/search?fq=productId:${encodeURIComponent(productId)}${scParam}`,
        );
        if (result.errorMessage || !Array.isArray(result.data)) {
          if (result.errorMessage) await recordFailure("getCurrentPrice", result.errorMessage);
          return null;
        }

        if (result.data.length === 0) {
          return unavailablePrice(productId, input.lastKnownPrice);
        }

        const rawProduct = asVtexProduct(result.data[0]);
        if (
          rawProduct &&
          typeof rawProduct.productId === "string" &&
          !getBestOffer(rawProduct)
        ) {
          return unavailablePrice(productId, input.lastKnownPrice);
        }

        const product = provider.normalizeProductData(result.data[0]);
        return {
          externalId: product.externalId,
          price: product.price,
          listPrice: product.listPrice,
          cashPrice: product.cashPrice,
          transferPrice: product.transferPrice,
          installmentsCount: product.installmentsCount,
          installmentAmount: product.installmentAmount,
          installmentsInterestFree: product.installmentsInterestFree,
          totalFinancedPrice: product.totalFinancedPrice,
          currency: product.currency,
          available: product.available,
          isDemo: product.isDemo,
          lastCheckedAt: product.lastCheckedAt,
        };
      } catch (error) {
        await recordFailure("getCurrentPrice", getProviderErrorMessage(error));
        return null;
      }
    },

    normalizeProductData(data: unknown) {
      const product = asVtexProduct(data);
      const offer = product ? getBestOffer(product) : null;

      if (
        !product ||
        typeof product.productId !== "string" ||
        typeof product.productName !== "string" ||
        typeof product.link !== "string" ||
        !offer
      ) {
        throw new TypeError(`${name} no pudo normalizar el producto VTEX.`);
      }

      const firstItem = product.items?.[0];
      const sku =
        typeof firstItem?.referenceId?.[0]?.Value === "string" &&
        firstItem.referenceId[0].Value.trim()
          ? firstItem.referenceId[0].Value.trim().slice(0, 80)
          : null;
      const breakdown = extractVtexPriceBreakdown({
        price: offer.price,
        listPrice: offer.listPrice,
        installments: offer.installments,
      });

      return {
        externalId: product.productId,
        provider: name,
        storeSlug,
        storeName,
        title: product.productName,
        name: product.productName,
        normalizedName: normalizeProductName(product.productName),
        brand: typeof product.brand === "string" ? product.brand : null,
        model: null,
        ean: getEan(product),
        sku,
        priceVerified: true,
        categorySlug: getCategorySlug(product),
        imageUrl: getImageUrl(product),
        productUrl: product.link,
        price: offer.price,
        ...breakdown,
        currency: "ARS" as const,
        condition: inferProductCondition(product.productName),
        available: offer.available,
        isDemo: false,
        lastCheckedAt: new Date(),
      };
    },
  };

  return provider;
}
