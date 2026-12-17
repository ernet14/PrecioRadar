import { normalizeCategorySlug } from "@/data/categories";
import {
  isCircuitOpen,
  recordCircuitFailure,
  recordCircuitSuccess,
} from "@/lib/circuitBreaker";
import { acquireCronRunGuard } from "@/lib/cronRunGuard";
import { normalizeEan, normalizeProductName, slugify } from "@/lib/utils/text";
import {
  getProviderErrorMessage,
  recordProviderLog,
} from "@/services/providerLogService";
import type {
  CatalogPageInput,
  ProviderPrice,
  ProviderPriceInput,
  ProviderProduct,
  StoreProvider,
} from "./types";

export type WooCommerceStoreConfig = {
  slug: string;
  name: string;
  baseUrl: string;
  crawlDelaySeconds?: number;
  searchDisallowedByRobots?: boolean;
};

type WooPriceBlock = {
  price?: string | number;
  regular_price?: string | number;
  sale_price?: string | number;
  currency_code?: string;
  currency_minor_unit?: number;
};

type WooProduct = {
  id?: number | string;
  name?: string;
  slug?: string;
  permalink?: string;
  sku?: string;
  gtin?: string;
  is_in_stock?: boolean;
  is_purchasable?: boolean;
  prices?: WooPriceBlock;
  images?: Array<{ src?: string }>;
  categories?: Array<{ name?: string; slug?: string }>;
  brands?: Array<{ name?: string }>;
};

const REQUEST_TIMEOUT_MS = 5000;
const USER_AGENT = "PrecioRadar/1.0 (+https://www.precio-radar.com)";

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#8211;/g, "-")
    .replace(/&#8221;|&#8243;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseMinorPrice(raw: string | number | undefined, minorUnit: number): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const digits = String(raw).trim();
  if (!/^\d+$/.test(digits)) return null;
  const scale = minorUnit > 0 ? 10 ** minorUnit : 1;
  const value = Number(digits) / scale;
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null;
}

export function createWooCommerceProvider(config: WooCommerceStoreConfig): StoreProvider {
  const { slug, name, baseUrl, crawlDelaySeconds = 0, searchDisallowedByRobots = false } = config;
  const origin = new URL(baseUrl).origin;
  const host = new URL(baseUrl).hostname.replace(/^www\./, "").toLowerCase();
  const circuitKey = `wc:${slug}`;

  async function fetchJson<T>(path: string): Promise<T | null> {
    if (isCircuitOpen(circuitKey)) return null;
    if (crawlDelaySeconds > 0) {
      const permit = await acquireCronRunGuard({
        enabled: true,
        jobName: `wc-${slug}`,
        maxRunsPerDay: 500,
        minIntervalSeconds: crawlDelaySeconds,
      });
      if (!permit.allowed) return null;
    }

    const startedAt = performance.now();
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
        await recordProviderLog({
          action: "woocommerce.fetch",
          errorMessage: `HTTP ${response.status} desde ${name}`,
          latencyMs: performance.now() - startedAt,
          provider: slug,
          status: "failed",
          storeSlug: slug,
        });
        return null;
      }
      const data = (await response.json()) as T;
      recordCircuitSuccess(circuitKey);
      return data;
    } catch (error) {
      recordCircuitFailure(circuitKey);
      await recordProviderLog({
        action: "woocommerce.fetch",
        errorMessage: getProviderErrorMessage(error),
        latencyMs: performance.now() - startedAt,
        provider: slug,
        status: "failed",
        storeSlug: slug,
      });
      return null;
    }
  }

  function normalizeProductData(raw: unknown): ProviderProduct {
    const item = raw as WooProduct | null;
    if (!item || typeof item !== "object" || !item.id || !item.name || !item.permalink || !item.prices) {
      throw new TypeError(`${name}: producto WooCommerce inválido.`);
    }
    const currency = String(item.prices.currency_code ?? "").toUpperCase();
    if (currency !== "ARS") {
      throw new TypeError(`${name}: moneda no ARS (${currency}).`);
    }
    const minor = typeof item.prices.currency_minor_unit === "number" ? item.prices.currency_minor_unit : 0;
    const price = parseMinorPrice(item.prices.sale_price || item.prices.price, minor) ?? parseMinorPrice(item.prices.price, minor);
    if (!price) {
      throw new TypeError(`${name}: precio WooCommerce inválido.`);
    }
    const regular = parseMinorPrice(item.prices.regular_price, minor);
    const listPrice = regular && regular > price * 1.005 ? regular : null;
    const title = decodeHtmlEntities(item.name);
    const brand = item.brands?.[0]?.name ? decodeHtmlEntities(item.brands[0].name) : null;
    const rawCat = item.categories?.[0]?.slug ? slugify(item.categories[0].slug) : null;
    const categorySlug = normalizeCategorySlug({ name: title, slug: rawCat });
    const ean = normalizeEan(item.gtin ?? item.sku);
    const sku = typeof item.sku === "string" && item.sku.trim() ? item.sku.trim().slice(0, 80) : null;
    const imageUrl = typeof item.images?.[0]?.src === "string" ? item.images[0].src : null;
    const available = item.is_in_stock !== false && item.is_purchasable !== false;

    return {
      externalId: String(item.id),
      provider: slug,
      storeSlug: slug,
      storeName: name,
      title,
      name: title,
      normalizedName: normalizeProductName(title),
      brand,
      model: null,
      ean,
      sku,
      categorySlug,
      imageUrl,
      productUrl: item.permalink,
      price,
      listPrice,
      cashPrice: price,
      priceVerified: true,
      currency: "ARS",
      condition: "NEW",
      available,
      isDemo: false,
      lastCheckedAt: new Date(),
    };
  }

  function normalizeBatch(rows: unknown): ProviderProduct[] {
    if (!Array.isArray(rows)) return [];
    const out: ProviderProduct[] = [];
    for (const row of rows) {
      try {
        out.push(normalizeProductData(row));
      } catch {
        // skip non-ARS or invalid item
      }
    }
    return out;
  }

  return {
    name: slug,

    async searchProducts(query: string) {
      if (searchDisallowedByRobots) return [];
      const clean = query.replace(/\s+/g, " ").trim();
      if (clean.length < 2) return [];
      const data = await fetchJson<unknown[]>(
        `/wp-json/wc/store/v1/products?per_page=20&search=${encodeURIComponent(clean)}`,
      );
      return normalizeBatch(data);
    },

    async listCatalogPage({ page, pageSize }: CatalogPageInput) {
      const safePage = Math.max(1, Math.floor(page));
      const safeSize = Math.min(50, Math.max(1, Math.floor(pageSize)));
      const data = await fetchJson<unknown[]>(
        `/wp-json/wc/store/v1/products?per_page=${safeSize}&page=${safePage}`,
      );
      return normalizeBatch(data);
    },

    async getProductByUrl(inputUrl: string) {
      try {
        const parsed = new URL(inputUrl);
        if (parsed.hostname.replace(/^www\./, "").toLowerCase() !== host) return null;
        const segments = parsed.pathname.split("/").filter(Boolean);
        const productSlug = segments.at(-1);
        if (!productSlug) return null;
        const data = await fetchJson<unknown[]>(
          `/wp-json/wc/store/v1/products?slug=${encodeURIComponent(productSlug)}`,
        );
        const items = normalizeBatch(data);
        return items[0] ?? null;
      } catch {
        return null;
      }
    },

    async getCurrentPrice(input: ProviderPriceInput): Promise<ProviderPrice | null> {
      let item: ProviderProduct | null = null;
      if (input.externalId && /^\d+$/.test(input.externalId)) {
        const data = await fetchJson<unknown>(
          `/wp-json/wc/store/v1/products/${encodeURIComponent(input.externalId)}`,
        );
        if (data) {
          try {
            item = normalizeProductData(data);
          } catch {
            return null;
          }
        }
      } else if (input.url) {
        item = await this.getProductByUrl(input.url);
      }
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
