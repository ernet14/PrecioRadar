import {
  argentinaDay,
  getRelevantEvents,
  normalizeEventText,
  textMatchesEvent,
  type CommercialEvent,
  type CommercialEventOverridesMap,
} from "@/data/commercialEvents";
import { logger } from "@/lib/logger";
import { getPrismaClient } from "@/lib/prisma";
import { detectDealQuality, type DealVerdict } from "@/services/fakeDiscountService";
import type { PriceHistoryPoint } from "@/services/priceHistoryService";
import type { CurrencyCode } from "@/types";

const DAY = 86_400_000;
const HISTORY_WINDOW_DAYS = 60;
const MODO_FEED = "https://www.modo.com.ar/promos/llms.txt";

export type ModoHighlight = {
  url: string;
  title: string;
  benefit: string;
  merchant: string;
  until: string;
  seasonal: boolean;
  eventSlug?: string;
  eventName?: string;
};

export type VerifiedStorePrice = {
  name: string;
  slug: string;
  imageUrl: string | null;
  store: string;
  storeCount: number;
  price: number;
  captured: Date;
  dealVerdict: DealVerdict;
  /** Porcentaje entero de baja real vs promedio de 60 días; null si no hay baja verificada. */
  discountPct: number | null;
};

export type EventStorePricesResult = {
  items: VerifiedStorePrice[];
  matchedToEvent: boolean;
};

function findMatchingEventIndex(text: string, events: CommercialEvent[]): number {
  for (let i = 0; i < events.length; i += 1) {
    if (textMatchesEvent(text, events[i])) return i;
  }
  return -1;
}

// El resumen oficial no indica todos los días, tarjetas o topes. Nunca se
// transforma en BankPromo ni se aplica al precio final o a las alertas.
export function parseModoHighlights(
  source: string,
  now: Date,
  overrides?: CommercialEventOverridesMap,
): ModoHighlight[] {
  const published = Date.parse(/^Actualizado:\s*(\S+)/m.exec(source)?.[1] ?? "");
  const age = now.getTime() - published;
  if (!Number.isFinite(age) || age < -300_000 || age > DAY) return [];

  const today = argentinaDay(now);
  const relevantEvents = getRelevantEvents(now, 21, overrides);
  const seen = new Set<string>();
  const rows: Array<{ highlight: ModoHighlight; eventRank: number }> = [];

  for (const line of source.split(/\r?\n/)) {
    const match =
      /^- \[([^\]]{1,100})\]\((https:\/\/www\.modo\.com\.ar\/promos\/[a-z0-9_-]{1,180})\): ([^·]{1,100}) · ([^·]{1,100}) · vigente hasta (\d{4}-\d{2}-\d{2})$/i.exec(
        line.trim(),
      );
    if (!match) continue;
    const [, title, url, benefit, merchant, until] = match;
    const expiry = Date.parse(until);
    if (
      !Number.isFinite(expiry) ||
      new Date(expiry).toISOString().slice(0, 10) !== until ||
      until < today ||
      seen.has(url)
    ) {
      continue;
    }
    seen.add(url);

    const idx = findMatchingEventIndex(`${title} ${merchant} ${benefit}`, relevantEvents);
    const matched = idx >= 0 ? relevantEvents[idx] : null;
    rows.push({
      highlight: {
        title,
        url,
        benefit,
        merchant,
        until,
        seasonal: Boolean(matched),
        ...(matched ? { eventSlug: matched.slug, eventName: matched.name } : {}),
      },
      eventRank: idx >= 0 ? relevantEvents.length - idx : 0,
    });
  }

  return rows
    .sort((a, b) => b.eventRank - a.eventRank)
    .map((entry) => entry.highlight);
}

/**
 * Ordena promociones bancarias vigentes priorizando las vinculadas al evento activo/próximo
 * (primero coincidencia explícita por nombre/alias, luego por categoría del evento).
 */
export function rankBankPromosForEvent<
  T extends { entity: string; notes?: string | null; categorySlug?: string | null },
>(
  promos: T[],
  events: CommercialEvent[],
): Array<{ promo: T; matchedEvent: CommercialEvent | null; matchStrength: number }> {
  const primary = events[0] ?? null;
  return promos
    .map((promo, index) => {
      const text = `${promo.notes ?? ""} ${promo.entity}`;
      const aliasIdx = findMatchingEventIndex(text, events);
      if (aliasIdx === 0 && primary) {
        return { promo, matchedEvent: primary, matchStrength: 3, index };
      }
      if (aliasIdx > 0) {
        return { promo, matchedEvent: events[aliasIdx], matchStrength: 2, index };
      }
      if (
        primary &&
        !primary.anyCategoryDeals &&
        promo.categorySlug &&
        primary.categorySlugs.includes(promo.categorySlug)
      ) {
        return { promo, matchedEvent: primary, matchStrength: 1, index };
      }
      return { promo, matchedEvent: null, matchStrength: 0, index };
    })
    .sort((a, b) => b.matchStrength - a.matchStrength || a.index - b.index)
    .map(({ promo, matchedEvent, matchStrength }) => ({ promo, matchedEvent, matchStrength }));
}

export async function getModoHighlights(
  now: Date,
  overrides?: CommercialEventOverridesMap,
): Promise<ModoHighlight[]> {
  try {
    const response = await fetch(MODO_FEED, {
      next: { revalidate: 3600 },
      redirect: "error",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok || Number(response.headers.get("content-length")) > 100_000) return [];
    const source = await response.text();
    return source.length <= 100_000 ? parseModoHighlights(source, now, overrides) : [];
  } catch {
    logger.warn("No se pudieron consultar los destacados de MODO.", { route: "/promos-hoy" });
    return [];
  }
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getEventProductMatchScore(
  item: { categorySlug?: string | null; normalizedName: string },
  event: CommercialEvent,
): number {
  if (event.anyCategoryDeals) return 1;
  const normalized = normalizeEventText(item.normalizedName);
  const keywordMatch = event.productKeywords.some((kw) => {
    const clean = normalizeEventText(kw);
    if (!clean) return false;
    return clean.includes(" ")
      ? normalized.includes(clean)
      : new RegExp(`(?:^|\\s)${escapeRegex(clean)}(?:$|\\s)`).test(normalized);
  });
  if (keywordMatch) return 2;
  if (item.categorySlug && event.categorySlugs.includes(item.categorySlug)) return 1;
  return 0;
}

export type OfferCandidateInput = {
  slug: string;
  name: string;
  normalizedName: string;
  categorySlug: string | null;
  imageUrl: string | null;
  store: string;
  storeCount: number;
  searchHits: number;
  isDemo: boolean;
  available: boolean;
  priceVerified: boolean;
  currency: string;
  price: number;
  consecutiveFailures: number;
  lastError: string | null;
  matchConfidence: number;
  /** Última captura real de la misma oferta; debe coincidir con `price` y estar dentro de 24 h. */
  latestSnapshot: { price: number; recordedAt: Date } | null;
  history: PriceHistoryPoint[];
};

const VERDICT_RANK: Record<DealVerdict, number> = {
  REAL: 3,
  MINOR: 2,
  NO_DATA: 1,
  INFLATED: 0,
};

/**
 * Filtra ofertas demo, agotadas, sin captura coincidente en 24 h y descuentos inflados,
 * y ordena priorizando bajas reales (detectDealQuality), relevancia al evento y comparación multi-tienda.
 */
export function filterAndRankEventOffers(
  candidates: OfferCandidateInput[],
  event: CommercialEvent | null,
  now: Date,
  limit = 6,
): EventStorePricesResult {
  const minTime = now.getTime() - DAY;
  const maxTime = now.getTime();

  const evaluated: Array<{
    item: VerifiedStorePrice;
    verdictRank: number;
    discountFraction: number;
    eventScore: number;
    searchHits: number;
  }> = [];

  for (const c of candidates) {
    if (
      c.isDemo ||
      !c.available ||
      !c.priceVerified ||
      c.currency !== "ARS" ||
      c.price <= 0 ||
      c.consecutiveFailures > 0 ||
      c.lastError !== null ||
      c.matchConfidence < 95
    ) {
      continue;
    }
    const snap = c.latestSnapshot;
    if (!snap) continue;
    const snapMs = snap.recordedAt.getTime();
    if (snapMs < minTime || snapMs > maxTime) continue;
    if (Math.abs(snap.price - c.price) > 0.005) continue;

    const quality = detectDealQuality({
      currentPrice: c.price,
      history: c.history,
      categorySlug: c.categorySlug,
      now,
    });
    // Nunca promocionar ofertas marcadas como infladas.
    if (quality.verdict === "INFLATED") continue;

    const discountPct =
      (quality.verdict === "REAL" || quality.verdict === "MINOR") &&
      quality.discountPercent !== null &&
      quality.discountPercent > 0
        ? Math.round(quality.discountPercent * 100)
        : null;

    evaluated.push({
      item: {
        name: c.name,
        slug: c.slug,
        imageUrl: c.imageUrl,
        store: c.store,
        storeCount: Math.max(1, c.storeCount),
        price: c.price,
        captured: snap.recordedAt,
        dealVerdict: quality.verdict,
        discountPct,
      },
      verdictRank: VERDICT_RANK[quality.verdict],
      discountFraction: quality.discountPercent ?? 0,
      eventScore: event ? getEventProductMatchScore(c, event) : 0,
      searchHits: c.searchHits,
    });
  }

  const sortAndDedupe = (list: typeof evaluated): VerifiedStorePrice[] => {
    const sorted = [...list].sort(
      (a, b) =>
        b.verdictRank - a.verdictRank ||
        b.discountFraction - a.discountFraction ||
        b.eventScore - a.eventScore ||
        Number(b.item.storeCount >= 2) - Number(a.item.storeCount >= 2) ||
        b.searchHits - a.searchHits ||
        b.item.captured.getTime() - a.item.captured.getTime() ||
        a.item.price - b.item.price,
    );
    const seen = new Set<string>();
    const out: VerifiedStorePrice[] = [];
    for (const entry of sorted) {
      if (seen.has(entry.item.slug)) continue;
      seen.add(entry.item.slug);
      out.push(entry.item);
      if (out.length >= limit) break;
    }
    return out;
  };

  if (event) {
    const matching = evaluated.filter((entry) => entry.eventScore > 0);
    if (matching.length > 0) {
      return { items: sortAndDedupe(matching), matchedToEvent: true };
    }
  }

  return { items: sortAndDedupe(evaluated), matchedToEvent: false };
}

export async function getEventStorePrices(
  now: Date,
  event: CommercialEvent | null = null,
  limit = 6,
): Promise<EventStorePricesResult> {
  const prisma = getPrismaClient();
  if (!prisma) return { items: [], matchedToEvent: false };
  const recent = { gte: new Date(now.getTime() - DAY), lte: now };
  const since60d = new Date(now.getTime() - HISTORY_WINDOW_DAYS * DAY);

  try {
    // El cron también toca lastCheckedAt al descartar un valor atípico.
    // Exigir una captura real del mismo importe, en la misma oferta, dentro de 24 h.
    const offers = await prisma.productOffer.findMany({
      where: {
        isDemo: false,
        available: true,
        priceVerified: true,
        currency: "ARS",
        price: { gt: 0 },
        consecutiveFailures: 0,
        lastError: null,
        lastCheckedAt: recent,
        matchConfidence: { gte: 95 },
        product: { isDemo: false, deletedAt: null },
        store: { isDemo: false, active: true, deletedAt: null },
      },
      select: {
        id: true,
        productId: true,
        price: true,
        imageUrl: true,
        matchConfidence: true,
        consecutiveFailures: true,
        lastError: true,
        priceVerified: true,
        available: true,
        isDemo: true,
        currency: true,
        product: {
          select: {
            slug: true,
            name: true,
            normalizedName: true,
            imageUrl: true,
            searchHits: true,
            category: { select: { slug: true } },
          },
        },
        store: { select: { name: true } },
      },
      orderBy: [{ product: { searchHits: "desc" } }, { lastCheckedAt: "desc" }, { id: "asc" }],
      take: 80,
    });

    if (offers.length === 0) return { items: [], matchedToEvent: false };

    const offerIds = offers.map((o) => o.id);
    const productIds = Array.from(new Set(offers.map((o) => o.productId)));

    const [historyRows, siblingOffers] = await Promise.all([
      prisma.priceHistory.findMany({
        where: {
          offerId: { in: offerIds },
          isDemo: false,
          currency: "ARS",
          recordedAt: { gte: since60d, lte: now },
        },
        select: { offerId: true, price: true, recordedAt: true, source: true },
        orderBy: { recordedAt: "desc" },
        take: 4000,
      }),
      prisma.productOffer.findMany({
        where: {
          productId: { in: productIds },
          isDemo: false,
          available: true,
          store: { isDemo: false, active: true, deletedAt: null },
        },
        select: { productId: true, storeId: true },
      }),
    ]);

    const historyByOffer = new Map<string, PriceHistoryPoint[]>();
    const latestByOffer = new Map<string, { price: number; recordedAt: Date }>();
    for (const row of historyRows) {
      if (!row.offerId) continue;
      const numericPrice = Number(row.price);
      const list = historyByOffer.get(row.offerId) ?? [];
      list.push({
        date: row.recordedAt.toISOString().slice(0, 10),
        recordedAt: row.recordedAt.toISOString(),
        price: numericPrice,
        currency: "ARS" as CurrencyCode,
        source: row.source,
        isDemo: false,
      });
      historyByOffer.set(row.offerId, list);
      if (!latestByOffer.has(row.offerId)) {
        latestByOffer.set(row.offerId, { price: numericPrice, recordedAt: row.recordedAt });
      }
    }
    for (const list of historyByOffer.values()) {
      list.reverse();
    }

    const storesByProduct = new Map<string, Set<string>>();
    for (const row of siblingOffers) {
      const set = storesByProduct.get(row.productId) ?? new Set<string>();
      set.add(row.storeId);
      storesByProduct.set(row.productId, set);
    }

    const candidates: OfferCandidateInput[] = offers.map((offer) => ({
      slug: offer.product.slug,
      name: offer.product.name,
      normalizedName: offer.product.normalizedName,
      categorySlug: offer.product.category?.slug ?? null,
      imageUrl: offer.imageUrl || offer.product.imageUrl,
      store: offer.store.name,
      storeCount: storesByProduct.get(offer.productId)?.size ?? 1,
      searchHits: offer.product.searchHits,
      isDemo: offer.isDemo,
      available: offer.available,
      priceVerified: offer.priceVerified,
      currency: offer.currency,
      price: Number(offer.price),
      consecutiveFailures: offer.consecutiveFailures,
      lastError: offer.lastError,
      matchConfidence: offer.matchConfidence,
      latestSnapshot: latestByOffer.get(offer.id) ?? null,
      history: historyByOffer.get(offer.id) ?? [],
    }));

    return filterAndRankEventOffers(candidates, event, now, limit);
  } catch (error) {
    logger.error("No se pudieron consultar los precios recientes.", { route: "/promos-hoy", error });
    return { items: [], matchedToEvent: false };
  }
}

export async function getRecentStorePrices(now: Date): Promise<VerifiedStorePrice[]> {
  const { items } = await getEventStorePrices(now, null, 4);
  return items;
}
