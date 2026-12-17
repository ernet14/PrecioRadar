import { load } from "cheerio/slim";
import { createHash } from "node:crypto";
import { normalizeCategorySlug } from "@/data/categories";
import { acquireCronRunGuard } from "@/lib/cronRunGuard";
import { normalizeEan, normalizeProductName } from "@/lib/utils/text";
import { limitedText } from "./webProviders";
import type {
  ProviderPrice,
  ProviderPriceInput,
  ProviderProduct,
  StoreProvider,
} from "./types";

export type TiendanubeStoreConfig = {
  slug: string;
  name: string;
  baseUrl: string;
  crawlDelaySeconds?: number;
};

/**
 * Parsea una ficha HTML pública de Tiendanube usando exclusivamente Schema.org
 * JSON-LD (`@type: Product`). Exige ARS, precio único verificable y stock explícito.
 */
export function parseTiendanubeProductHtml(
  config: TiendanubeStoreConfig,
  canonicalUrl: string,
  html: string,
): ProviderProduct | null {
  const $ = load(html);
  const title = $("h1").first().text().replace(/\s+/g, " ").trim();
  if (title.length < 3 || title.length > 220) return null;

  let productNode: Record<string, unknown> | null = null;
  for (const script of $('script[type="application/ld+json"]').toArray().slice(0, 12)) {
    try {
      const parsed = JSON.parse($(script).text());
      const nodes = Array.isArray(parsed) ? parsed : parsed?.["@graph"] ?? [parsed];
      if (!Array.isArray(nodes)) continue;
      for (const node of nodes) {
        if (node && typeof node === "object" && node["@type"] === "Product") {
          productNode = node as Record<string, unknown>;
          break;
        }
      }
      if (productNode) break;
    } catch {
      // ignore invalid block
    }
  }
  if (!productNode) return null;

  const rawOffers = productNode.offers;
  const offer =
    rawOffers && typeof rawOffers === "object" && !Array.isArray(rawOffers)
      ? (rawOffers as Record<string, unknown>)
      : null;
  if (!offer || offer["@type"] !== "Offer") return null;

  const currency = String(offer.priceCurrency ?? "").toUpperCase();
  const price = Number(offer.price);
  if (currency !== "ARS" || !Number.isFinite(price) || !(price > 0)) return null;

  const availRaw = String(offer.availability ?? "").split("/").pop()?.toLowerCase() ?? "";
  if (availRaw !== "instock" && availRaw !== "outofstock") return null;

  const image =
    typeof productNode.image === "string"
      ? productNode.image
      : Array.isArray(productNode.image) && typeof productNode.image[0] === "string"
        ? productNode.image[0]
        : $('meta[property="og:image"]').attr("content") ?? null;
  const brandObj = productNode.brand as Record<string, unknown> | undefined;
  const brand = typeof brandObj?.name === "string" ? brandObj.name.trim() : null;
  const ean = normalizeEan(
    typeof productNode.gtin13 === "string"
      ? productNode.gtin13
      : typeof productNode.gtin === "string"
        ? productNode.gtin
        : null,
  );
  const sku = typeof productNode.sku === "string" ? productNode.sku.trim() : null;
  const externalId = createHash("sha256").update(canonicalUrl).digest("hex").slice(0, 32);

  return {
    externalId,
    provider: config.slug,
    storeSlug: config.slug,
    storeName: config.name,
    title,
    name: title,
    normalizedName: normalizeProductName(title),
    brand,
    model: null,
    ean,
    sku,
    categorySlug: normalizeCategorySlug({ name: title }),
    imageUrl: image,
    productUrl: canonicalUrl,
    price,
    cashPrice: price,
    priceVerified: true,
    currency: "ARS",
    condition: "NEW",
    available: availRaw === "instock",
    isDemo: false,
    lastCheckedAt: new Date(),
  };
}

/**
 * Factory modular para tiendas Tiendanube (solo lectura directa de ficha con
 * Crawl-delay respetado, porque robots.txt de Tiendanube restringe búsquedas).
 */
export function createTiendanubeProvider(config: TiendanubeStoreConfig): StoreProvider {
  const host = new URL(config.baseUrl).hostname.replace(/^www\./, "").toLowerCase();
  const delay = config.crawlDelaySeconds ?? 10;

  async function getProductByUrl(inputUrl: string): Promise<ProviderProduct | null> {
    if (process.env.WEB_DISCOVERY_DISABLED === "true") return null;
    try {
      const parsed = new URL(inputUrl);
      if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password) return null;
      if (parsed.hostname.replace(/^www\./, "").toLowerCase() !== host) return null;
      if (!/^\/productos\/[\w-]+\/?$/.test(parsed.pathname)) return null;
      const canonical = parsed.origin + parsed.pathname;

      const permit = await acquireCronRunGuard({
        enabled: true,
        jobName: `tn-${config.slug}`,
        maxRunsPerDay: 200,
        minIntervalSeconds: delay,
      });
      if (!permit.allowed) return null;

      const response = await fetch(canonical, {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(4000),
        headers: {
          Accept: "text/html",
          "User-Agent": "PrecioRadar/1.0 (+https://www.precio-radar.com)",
        },
      });
      const html = await limitedText(response, 1_500_000);
      return html ? parseTiendanubeProductHtml(config, canonical, html) : null;
    } catch {
      return null;
    }
  }

  return {
    name: config.slug,
    async searchProducts() {
      // Tiendanube restringe /search en robots.txt.
      return [];
    },
    getProductByUrl,
    async getCurrentPrice(input: ProviderPriceInput): Promise<ProviderPrice | null> {
      if (!input.url) return null;
      const item = await getProductByUrl(input.url);
      if (!item) return null;
      return {
        externalId: item.externalId,
        price: item.price,
        cashPrice: item.cashPrice,
        currency: item.currency,
        available: item.available,
        isDemo: false,
        lastCheckedAt: item.lastCheckedAt,
      };
    },
    normalizeProductData(data: unknown) {
      const rec = data as { url?: string; html?: string } | null;
      const item =
        rec?.url && typeof rec.html === "string"
          ? parseTiendanubeProductHtml(config, rec.url, rec.html)
          : null;
      if (!item) throw new TypeError(`${config.name}: ficha Tiendanube inválida.`);
      return item;
    },
  };
}
