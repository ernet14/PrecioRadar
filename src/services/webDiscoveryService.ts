import { acquireCronRunGuard } from "@/lib/cronRunGuard";
import { getPrismaClient } from "@/lib/prisma";
import { productSearchTerms } from "@/lib/productSearchEngines";
import { publicTerms } from "@/lib/searchTerms";
import { merchantPage } from "@/lib/webStores";
import { isBlockedHost } from "@/lib/utils/input";
import { normalizeProductName } from "@/lib/utils/text";
import { logger } from "@/lib/logger";
import { mercadoLibreProvider, providerByStoreSlug, type ProviderProduct } from "@/providers/stores";
import { compareMerchantPages, limitedText, readMerchant, webProviders } from "@/providers/stores/webProviders";

export type WebLink = { url: string; host: string };

export function externalLink(input: unknown): WebLink | null {
  if (typeof input !== "string" || input.length > 600) return null;
  try {
    const { protocol, hostname, username, password, port, origin, pathname } = new URL(input);
    if (protocol !== "https:" || username || password || port || isBlockedHost(hostname) ||
      !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(hostname) || /\.internal$|\.localhost$|xn--/.test(hostname) ||
      pathname === "/" || pathname.startsWith("//")) return null;
    return { url: origin + pathname, host: hostname };
  } catch { return null; }
}

// El buscador sólo aporta candidatos transitorios. No persistir títulos, snippets
// ni enlaces del índice. El precio y la URL canónica salen de la tienda.
async function webLinks(terms: string) {
  const key = process.env.BRAVE_SEARCH_API_KEY;
  const budget = Number(process.env.WEB_SEARCH_DAILY_LIMIT);
  if (!key || !Number.isInteger(budget) || budget <= 0) return [];
  const permit = await acquireCronRunGuard({
    enabled: true, jobName: "web-discovery", maxRunsPerDay: Math.min(budget, 200), minIntervalSeconds: 1,
  });
  if (!permit.allowed) return [];
  const params = new URLSearchParams({
    q: terms + " precio Argentina", country: "AR", search_lang: "es", count: "10", result_filter: "web",
  });
  const response = await fetch("https://api.search.brave.com/res/v1/web/search?" + params, {
    headers: { Accept: "application/json", "X-Subscription-Token": key },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(2500),
  });
  if (!response.ok) {
    logger.warn("Brave Search API returned non-OK status.", {
      route: "webDiscoveryService.webLinks",
      metadata: { status: response.status },
    });
    return [];
  }
  const data = await limitedText(response, 256_000);
  if (!data) return [];
  const results = JSON.parse(data)?.web?.results;
  const links = new Map<string, WebLink>();
  if (Array.isArray(results)) {
    for (const result of results.slice(0, 10)) {
      const link = externalLink(result?.url);
      if (link) links.set(link.url, link);
    }
  }
  return [...links.values()];
}

function isListing(link: WebLink) {
  return link.host === "articulo.mercadolibre.com.ar" && /^https:\/\/articulo\.mercadolibre\.com\.ar\/MLA-?\d{6,}(?:-|$)/i.test(link.url);
}

export function hardwareStores(query: string) {
  if (process.env.WEB_DISCOVERY_DISABLED === "true" || !isHardwareSearch(normalizeProductName(query))) return [];
  return webProviders.filter(provider => provider.name !== "deffo");
}

export async function discoverWeb(query: string, seed?: ProviderProduct) {
  const terms = publicTerms(query);
  if (terms.length < 3 || process.env.WEB_DISCOVERY_DISABLED === "true") return { products: [], links: [] };
  const [products, links] = await Promise.all([
    compareMerchantPages(terms, hardwareStores(terms).filter(provider => provider.name !== seed?.storeSlug)),
    productSearchTerms(query) ? webLinks(terms).catch(() => []) : [],
  ]);
  const known = new Set([...products, ...(seed ? [seed] : [])].map(p => p.productUrl));
  const candidates = links.filter(link => !known.has(link.url) &&
    (merchantPage(link.url) || isListing(link))).slice(0, 3);
  const verified = await Promise.all(candidates.map(link =>
    (isListing(link) ? mercadoLibreProvider.getProductByUrl(link.url) : readMerchant(link.url)).catch(() => null)));
  for (const item of verified) if (item) products.push(item);
  const checked = new Set([...known, ...products.map(p => p.productUrl)]);
  return { products, links: links.filter(link => !checked.has(link.url)).slice(0, 4) };
}

// Reusar capturas recientes, aun si hoy un proveedor tarda en responder.
// Mantener el slug persistido, el timestamp original y nunca crear historia al leer.
export async function recentOffers(
  query: string,
  now: Date,
  opts?: { maxAgeHours?: number; ean?: string | null },
): Promise<ProviderProduct[]> {
  const prisma = getPrismaClient();
  const maxAgeMs = (opts?.maxAgeHours ?? 24) * 3_600_000;
  const ean = opts?.ean ?? null;
  const tokens = [...new Set(normalizeProductName(query).replace(/\b(rtx|gtx|rx)(\d{4})/g, "$1 $2")
    .split(" ").filter(t => t.length >= 2))].slice(0, 8);
  if (!prisma || (!tokens.length && !ean)) return [];
  try {
    const rows = await prisma.productOffer.findMany({
      where: {
        isDemo: false, currency: "ARS", available: true, price: { gt: 0 }, externalId: { not: null },
        lastCheckedAt: { gte: new Date(now.getTime() - maxAgeMs), lte: now },
        store: { isDemo: false, active: true, deletedAt: null, slug: { in: [...providerByStoreSlug.keys()] } },
        product: { isDemo: false, deletedAt: null },
        ...(ean
          ? { OR: [{ ean }, { product: { ean } }, { product: { slug: `ean-${ean}` } }] }
          : {
              AND: tokens.map(token => ({ OR: [
                { product: { normalizedName: { contains: token } } }, { title: { contains: token, mode: "insensitive" } },
              ] })),
            }),
      },
      select: {
        title: true, externalId: true, lastCheckedAt: true, price: true, condition: true, productUrl: true,
        imageUrl: true, listPrice: true, cashPrice: true, transferPrice: true,
        installmentsCount: true, installmentAmount: true, installmentsInterestFree: true,
        totalFinancedPrice: true, shippingCost: true, freeShipping: true,
        ean: true, sku: true, matchConfidence: true, priceVerified: true,
        store: { select: { slug: true, name: true } },
        product: { select: { slug: true, normalizedName: true, name: true, brand: true, model: true,
          ean: true, imageUrl: true, category: { select: { slug: true } } } },
      },
      orderBy: [{ product: { searchHits: "desc" } }, { lastCheckedAt: "desc" }], take: 50,
    });
    const toNum = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    return rows.map(row => ({
      ...row.product,
      externalId: row.externalId!,
      storeName: row.store.name,
      storeSlug: row.store.slug,
      provider: row.store.slug,
      categorySlug: row.product.category.slug,
      title: row.title,
      imageUrl: row.imageUrl ?? row.product.imageUrl,
      productUrl: row.productUrl,
      price: Number(row.price),
      listPrice: toNum(row.listPrice),
      cashPrice: toNum(row.cashPrice),
      transferPrice: toNum(row.transferPrice),
      installmentsCount: row.installmentsCount ?? null,
      installmentAmount: toNum(row.installmentAmount),
      installmentsInterestFree: row.installmentsInterestFree ?? null,
      totalFinancedPrice: toNum(row.totalFinancedPrice),
      shippingCost: toNum(row.shippingCost),
      freeShipping: row.freeShipping ?? null,
      ean: row.ean ?? row.product.ean ?? null,
      sku: row.sku ?? null,
      matchConfidence: row.matchConfidence ?? 100,
      priceVerified: row.priceVerified ?? true,
      condition: row.condition,
      available: true,
      currency: "ARS",
      lastCheckedAt: row.lastCheckedAt!,
      isDemo: false,
    }));
  } catch {
    logger.warn("No se pudo leer el catálogo reciente.");
    return [];
  }
}

export function isHardwareSearch(terms: string) {
  return /\b(rtx|gtx|rx|amd|nvidia|geforce|radeon|intel|ryzen|logitech|gamer|gaming|monitor|teclado|mouse|notebook|placa|video|ram|ssd|nvme|auriculares|impresora|router|motherboard|mother|gpu|cpu|procesador|gabinete|disco|ddr[345]|asus|gigabyte|msi|zotac|corsair|kingston|razer|lenovo)(?:\d+)?\b/.test(terms);
}
