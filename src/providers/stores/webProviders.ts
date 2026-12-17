import { load } from "cheerio/slim";
import { createHash } from "node:crypto";
import { acquireCronRunGuard } from "@/lib/cronRunGuard";
import { isCircuitOpen, recordCircuitFailure, recordCircuitSuccess } from "@/lib/circuitBreaker";
import { getCanonicalProductKey, normalizeProductName } from "@/lib/utils/text";
import { merchantPage, webStores, type WebStore } from "@/lib/webStores";
import { publicTerms } from "@/lib/searchTerms";
import type { ProviderProduct, StoreProvider } from "./types";

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function one(value: unknown) {
  return object(Array.isArray(value) ? (value.length === 1 ? value[0] : null) : value);
}

function field(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function status(value: unknown) {
  return field(value).split("/").pop()?.toLowerCase() ?? "";
}

function amount(value: unknown) {
  const number = String(value);
  return /^\d{1,10}(?:\.\d{1,2})?$/.test(number) ? Number(number) : 0;
}

// Sólo se lee la ficha de la tienda. Nunca se toma el precio de un snippet,
// un plan de cuotas, un rango AggregateOffer ni un producto recomendado.
export function parseMerchantProduct(input: string, html: string): ProviderProduct | null {
  const page = merchantPage(input);
  if (!page) return null;
  const { store, url } = page;
  const $ = load(html);
  const meta = (key: string) => $('meta[property="product:' + key + '"]').attr("content");
  const prop = (key: string) => $('[itemprop="offers"] [itemprop="' + key + '"]').attr("content");
  const canonical = $('link[rel="canonical"]').attr("href") ?? $('meta[itemprop="url"]').attr("content");
  if (!canonical || canonical !== url) return null;
  const title = field($("h1").first().text());
  if (title.length < 4 || title.length > 220 || /\b(usad[oa]|reacondicionad[oa]|outlet|refurbished)\b/i.test(title)) return null;
  const records: Record<string, unknown>[] = [];
  for (const script of $('script[type="application/ld+json"]').toArray().slice(0, 16)) {
    try {
      const data = JSON.parse($(script).text());
      const nodes = Array.isArray(data) ? data : data?.["@graph"] ?? [data];
      if (Array.isArray(nodes)) {
        for (const node of nodes) if (node?.["@type"] === "Product") records.push(node);
      }
    } catch { /* Un bloque inválido no habilita estimar un precio. */ }
  }
  if (records.length > 1) return null;
  const product = records[0];
  const offer = one(product?.offers);
  const unit = one(offer.priceSpecification);
  if (product && (offer["@type"] !== "Offer" || offer.url !== url ||
    normalizeProductName(field(product.name)) !== normalizeProductName(title))) return null;
  if (!product && store.slug !== "mexx" && (store.slug !== "access" ||
    $('meta[property="og:type"]').attr("content") !== "product")) return null;
  const prices = [offer.price, unit.price, meta("price:amount"), prop("price")].filter(v => v != null).map(amount);
  const currencies = [offer.priceCurrency, unit.priceCurrency, meta("price:currency"), prop("priceCurrency")].filter(v => v != null);
  const stocks = [offer.availability, meta("availability"), prop("availability")].filter(v => v != null).map(status);
  const conditions = [offer.itemCondition, meta("condition"), prop("itemCondition")].filter(v => v != null).map(status);
  if (unit.price != null && (unit["@type"] !== "UnitPriceSpecification" || unit.priceType || unit.billingDuration)) return null;
  if (!prices[0] || new Set(prices).size !== 1 || !currencies.length || currencies.some(c => c !== "ARS") ||
    new Set(stocks).size !== 1 || !["instock", "outofstock"].includes(stocks[0]) ||
    conditions.some(c => !["new", "newcondition"].includes(c))) return null;
  const brand = field(object(product?.brand).name) || field(meta("brand")) ||
    title.match(/\b(msi|asus|gigabyte|palit|sapphire|zotac|intel|amd|logitech|kingston|samsung)\b/i)?.[0];
  const rawImage = product?.image;
  const imageUrl =
    (typeof rawImage === "string" ? rawImage : Array.isArray(rawImage) && typeof rawImage[0] === "string" ? rawImage[0] : null) ||
    $('meta[property="og:image"]').attr("content") ||
    null;
  const sku = field(product?.sku) || field(product?.mpn) || null;
  const rawGtin = field(product?.gtin13) || field(product?.gtin) || field(product?.gtin14) || null;
  const normalizedName = normalizeProductName(title);
  const externalId = createHash("sha256").update(url).digest("hex").slice(0, 32);
  return {
    externalId, storeSlug: store.slug, storeName: store.name, provider: store.slug,
    name: title, title, normalizedName, brand, sku, ean: rawGtin, imageUrl,
    productUrl: canonical, price: prices[0], cashPrice: prices[0], priceVerified: true, currency: "ARS",
    condition: conditions.length ? "NEW" : "UNKNOWN", available: stocks[0] === "instock",
    categorySlug: /\b(rtx|gtx|radeon|placa de video|vga)\s?\d*/.test(normalizedName) &&
      !/\b(notebook|laptop|pc gamer)\b/.test(normalizedName) ? "componentes-pc" : undefined,
    isDemo: false, lastCheckedAt: new Date(),
  };
}

export function candidateLinks(store: WebStore, html: string, query: string) {
  const $ = load(html);
  const links = new Map<string, number>();
  const tokens = normalizeProductName(query).replace(/\b(rtx|gtx|rx)(\d{4})/g, "$1 $2").split(" ").filter(t => t.length > 1);
  for (const a of $("a[href]").toArray().slice(0, 800)) {
    const raw = $(a).attr("href");
    if (!raw || /[?#]/.test(raw)) continue;
    const page = merchantPage(raw.startsWith("/") ? "https://" + store.host + raw : raw, store);
    if (!page || links.has(page.url)) continue;
    const slug = normalizeProductName(new URL(page.url).pathname);
    const hits = tokens.filter(t => slug.includes(t));
    if (!hits.length || tokens.some(t => /\d/.test(t) && !slug.includes(t))) continue;
    const penalty = /\b(ti|notebook|laptop)\b/.test(slug) && !/\b(ti|notebook|laptop)\b/.test(query) ? 2 : 0;
    links.set(page.url, hits.length - penalty);
  }
  return [...links].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([url]) => url);
}

export async function limitedText(response: Response, limit: number) {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    return "";
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return text + decoder.decode();
    total += chunk.value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return "";
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
}

export class MerchantCooldown extends Error {}

async function readPage(store: WebStore, url: string) {
  if (process.env.WEB_DISCOVERY_DISABLED === "true") return "";
  if (store.slug === "deffo") {
    // Su buscador excluye robots y las fichas requieren 10 s entre lecturas.
    const permit = await acquireCronRunGuard({
      enabled: true, jobName: "merchant-deffo", maxRunsPerDay: 300, minIntervalSeconds: 10,
    });
    if (!permit.allowed) {
      if (permit.reason === "guard_unavailable") return "";
      throw new MerchantCooldown();
    }
  }
  const key = "merchant-" + store.slug;
  if (isCircuitOpen(key)) return "";
  try {
    const response = await fetch(url, {
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3200),
      headers: { Accept: "text/html", "User-Agent": "PrecioRadar/1.0 (+https://www.precio-radar.com)" },
    });
    if (!response.headers.get("content-type")?.includes("text/html")) {
      await response.body?.cancel();
      throw new Error("No HTML");
    }
    const html = await limitedText(response, 1_500_000);
    if (html) recordCircuitSuccess(key);
    else recordCircuitFailure(key);
    return html;
  } catch {
    recordCircuitFailure(key);
    return "";
  }
}

const pending = new Map<string, Promise<ProviderProduct | null>>();
async function fetchProduct(input: string) {
  const page = merchantPage(input);
  if (!page) return null;
  let promise = pending.get(page.url);
  if (!promise) {
    promise = readPage(page.store, page.url).then(html => html ? parseMerchantProduct(page.url, html) : null)
      .finally(() => pending.delete(page.url));
    pending.set(page.url, promise);
  }
  return promise;
}

export function readMerchant(input: string) {
  return fetchProduct(input).catch(() => null);
}

async function findPages(store: WebStore, query: string) {
  const terms = publicTerms(query);
  if (!store.search || terms.length < 3) return [];
  const focus = terms.match(/\b(rtx|gtx|rx)\s?(\d{4})/);
  const words = focus ? focus[1] + " " + focus[2] : terms;
  const url = "https://" + store.host + store.search + encodeURIComponent(words).replaceAll("%20", "+");
  const html = await readPage(store, url);
  if (!html) return [];
  return candidateLinks(store, html, terms);
}

async function readCandidates(urls: string[]) {
  const products = await Promise.all(urls.map(readMerchant));
  return products.filter((p): p is ProviderProduct => p !== null);
}

// Priorizar modelos presentes en varios catálogos ANTES de gastar el cupo de fichas.
// Un indicio en una URL sólo ordena la lectura. La identidad sale del título verificado.
export async function compareMerchantPages(query: string, stores: StoreProvider[]) {
  const groups = await Promise.all(webStores
    .filter(store => stores.some(provider => store.slug === provider.name))
    .map(store => findPages(store, query).catch(() => [])));
  const frequency = new Map<string, number>();
  const identity = (url: string) => getCanonicalProductKey({ name: new URL(url).pathname }) ?? url;
  for (const group of groups) {
    for (const key of new Set(group.map(identity))) frequency.set(key, (frequency.get(key) ?? 0) + 1);
  }
  const rank = (url: string) => frequency.get(identity(url)) ?? 0;
  return readCandidates(groups.flatMap(group => group.sort((a, b) => rank(b) - rank(a)).slice(0, 2)));
}

function createWebProvider(store: WebStore): StoreProvider {
  const read = (input: string) => merchantPage(input, store) ? readMerchant(input) : Promise.resolve(null);
  return {
    name: store.slug,
    async searchProducts(query) {
      const urls = await findPages(store, query);
      return readCandidates(urls.slice(0, 2));
    },
    getProductByUrl: read,
    async getCurrentPrice({ url, externalId }) {
      const item = url && merchantPage(url, store) && await fetchProduct(url);
      return item && item.externalId === externalId ? item : null;
    },
    normalizeProductData(data) {
      const { url, html } = object(data);
      const item = merchantPage(field(url), store) && typeof html === "string" && parseMerchantProduct(field(url), html);
      if (!item) throw new TypeError("Ficha de tienda inválida.");
      return item;
    },
  };
}

export const webProviders = webStores.map(createWebProvider);
