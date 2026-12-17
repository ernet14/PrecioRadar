import { normalizeCategorySlug } from "@/data/categories";
import {
  isCircuitOpen,
  recordCircuitFailure,
  recordCircuitSuccess,
} from "@/lib/circuitBreaker";
import { normalizeEan, normalizeProductName, slugify } from "@/lib/utils/text";
import type {
  CatalogPageInput,
  ProviderPrice,
  ProviderPriceInput,
  ProviderProduct,
  StoreProvider,
} from "./types";

export type ShopifyStoreConfig = {
  slug: string;
  name: string;
  baseUrl: string;
  currency?: "ARS";
};

type ShopifyVariant = {
  id?: number | string;
  title?: string;
  sku?: string;
  barcode?: string;
  price?: string | number;
  compare_at_price?: string | number | null;
  available?: boolean;
};

type ShopifyProduct = {
  id?: number | string;
  title?: string;
  handle?: string;
  vendor?: string;
  product_type?: string;
  images?: Array<{ src?: string }>;
  variants?: ShopifyVariant[];
};

const REQUEST_TIMEOUT_MS = 5000;
const USER_AGENT = "PrecioRadar/1.0 (+https://www.precio-radar.com)";

function parseAmount(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

export function createShopifyProvider(config: ShopifyStoreConfig): StoreProvider {
  const { slug, name, baseUrl } = config;
  const origin = new URL(baseUrl).origin;
  const host = new URL(baseUrl).hostname.replace(/^www\./, "").toLowerCase();
  const circuitKey = `shopify:${slug}`;

  async function fetchJson<T>(path: string): Promise<T | null> {
    if (isCircuitOpen(circuitKey)) return null;
    try {
      const response = await fetch(`${origin}${path}`, {
        headers: { Accept: "application/json", "User-Agent": USER_AGENT },
        redirect: "follow",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        if (response.status >= 500 || response.status === 403 || response.status === 429) {
          recordCircuitFailure(circuitKey);
        }
        return null;
      }
      recordCircuitSuccess(circuitKey);
      return (await response.json()) as T;
    } catch {
      recordCircuitFailure(circuitKey);
      return null;
    }
  }

  function normalizeVariant(product: ShopifyProduct, variant: ShopifyVariant): ProviderProduct {
    const price = parseAmount(variant.price);
    if (!product.id || !product.title || !product.handle || !variant.id || !price) {
      throw new TypeError(`${name}: variante Shopify inválida.`);
    }
    const compareAt = parseAmount(variant.compare_at_price);
    const listPrice = compareAt && compareAt > price * 1.005 ? compareAt : null;
    const variantSuffix =
      variant.title && variant.title.toLowerCase() !== "default title"
        ? ` ${variant.title}`
        : "";
    const title = `${product.title}${variantSuffix}`.replace(/\s+/g, " ").trim();
    const rawCat = product.product_type ? slugify(product.product_type) : null;
    return {
      externalId: `${product.id}-${variant.id}`,
      provider: slug,
      storeSlug: slug,
      storeName: name,
      title,
      name: title,
      normalizedName: normalizeProductName(title),
      brand: product.vendor ?? null,
      model: null,
      ean: normalizeEan(variant.barcode),
      sku: variant.sku?.trim() || null,
      categorySlug: normalizeCategorySlug({ name: title, slug: rawCat }),
      imageUrl: product.images?.[0]?.src ?? null,
      productUrl: `${origin}/products/${product.handle}`,
      price,
      listPrice,
      cashPrice: price,
      priceVerified: true,
      currency: "ARS",
      condition: "NEW",
      available: variant.available !== false,
      isDemo: false,
      lastCheckedAt: new Date(),
    };
  }

  function normalizeProductData(raw: unknown): ProviderProduct {
    const product = raw as ShopifyProduct;
    const first = product?.variants?.find((v) => parseAmount(v.price) !== null);
    if (!first) throw new TypeError(`${name}: sin variantes válidas.`);
    return normalizeVariant(product, first);
  }

  return {
    name: slug,

    async searchProducts(query: string) {
      const clean = query.replace(/\s+/g, " ").trim();
      if (clean.length < 2) return [];
      const suggest = await fetchJson<{
        resources?: { results?: { products?: Array<{ handle?: string }> } };
      }>(`/search/suggest.json?q=${encodeURIComponent(clean)}&resources[type]=product&resources[limit]=10`);
      const handles = (suggest?.resources?.results?.products ?? [])
        .map((p) => p.handle)
        .filter((h): h is string => Boolean(h))
        .slice(0, 6);
      if (handles.length === 0) return [];
      const fetched = await Promise.all(
        handles.map((handle) =>
          fetchJson<{ product?: ShopifyProduct }>(`/products/${encodeURIComponent(handle)}.json`),
        ),
      );
      const out: ProviderProduct[] = [];
      for (const entry of fetched) {
        if (!entry?.product) continue;
        try {
          out.push(normalizeProductData(entry.product));
        } catch {
          // ignore
        }
      }
      return out;
    },

    async listCatalogPage({ page, pageSize }: CatalogPageInput) {
      const safePage = Math.max(1, Math.floor(page));
      const safeSize = Math.min(50, Math.max(1, Math.floor(pageSize)));
      const data = await fetchJson<{ products?: ShopifyProduct[] }>(
        `/products.json?limit=${safeSize}&page=${safePage}`,
      );
      const out: ProviderProduct[] = [];
      for (const product of data?.products ?? []) {
        try {
          out.push(normalizeProductData(product));
        } catch {
          // ignore
        }
      }
      return out;
    },

    async getProductByUrl(inputUrl: string) {
      try {
        const parsed = new URL(inputUrl);
        if (parsed.hostname.replace(/^www\./, "").toLowerCase() !== host) return null;
        const match = parsed.pathname.match(/\/products\/([^/?#]+)/i);
        if (!match) return null;
        const data = await fetchJson<{ product?: ShopifyProduct }>(
          `/products/${encodeURIComponent(match[1])}.json`,
        );
        return data?.product ? normalizeProductData(data.product) : null;
      } catch {
        return null;
      }
    },

    async getCurrentPrice(input: ProviderPriceInput): Promise<ProviderPrice | null> {
      if (!input.url) return null;
      const item = await this.getProductByUrl(input.url);
      if (!item) return null;
      return {
        externalId: item.externalId,
        price: item.price,
        listPrice: item.listPrice,
        cashPrice: item.cashPrice,
        currency: item.currency,
        available: item.available,
        isDemo: false,
        lastCheckedAt: item.lastCheckedAt,
      };
    },

    normalizeProductData,
  };
}
