import { argentinaDay, getRelevantEvent } from "@/data/commercialEvents";
import { logger } from "@/lib/logger";
import { getPrismaClient } from "@/lib/prisma";
import { detectBankPromoEvents } from "@/services/bankPromoBotService";

const DAY = 86_400_000;
const MODO_FEED = "https://www.modo.com.ar/promos/llms.txt";

export type ModoHighlight = {
  url: string;
  title: string;
  benefit: string;
  merchant: string;
  until: string;
  seasonal: boolean;
};

// El resumen oficial no indica todos los días, tarjetas o topes. Nunca se
// transforma en BankPromo ni se aplica al precio final o a las alertas.
export function parseModoHighlights(source: string, now: Date): ModoHighlight[] {
  const published = Date.parse(/^Actualizado:\s*(\S+)/m.exec(source)?.[1] ?? "");
  const age = now.getTime() - published;
  if (!Number.isFinite(age) || age < -300_000 || age > DAY) return [];

  const today = argentinaDay(now);
  const event = getRelevantEvent(now);
  const seen = new Set<string>();
  const highlights: ModoHighlight[] = [];
  for (const line of source.split(/\r?\n/)) {
    const match = /^- \[([^\]]{1,100})\]\((https:\/\/www\.modo\.com\.ar\/promos\/[a-z0-9_-]{1,180})\): ([^·]{1,100}) · ([^·]{1,100}) · vigente hasta (\d{4}-\d{2}-\d{2})$/i.exec(line.trim());
    if (!match) continue;
    const [, title, url, benefit, merchant, until] = match;
    const expiry = Date.parse(until);
    if (!Number.isFinite(expiry) || new Date(expiry).toISOString().slice(0, 10) !== until ||
        until < today || seen.has(url)) continue;
    seen.add(url);
    const seasonal = !!event && detectBankPromoEvents(title).some((e) => e.slug === event.slug);
    highlights.push({ title, url, benefit, merchant, until, seasonal });
  }

  return highlights.sort((a, b) => Number(b.seasonal) - Number(a.seasonal));
}

export async function getModoHighlights(now: Date): Promise<ModoHighlight[]> {
  try {
    const response = await fetch(MODO_FEED, {
      next: { revalidate: 3600 },
      redirect: "error",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok || Number(response.headers.get("content-length")) > 100_000) return [];
    const source = await response.text();
    return source.length <= 100_000 ? parseModoHighlights(source, now) : [];
  } catch {
    logger.warn("No se pudieron consultar los destacados de MODO.", { route: "/promos-hoy" });
    return [];
  }
}

export async function getRecentStorePrices(now: Date) {
  const prisma = getPrismaClient();
  if (!prisma) return [];
  const recent = { gte: new Date(now.getTime() - DAY), lte: now };
  try {
    // El cron también toca lastCheckedAt al descartar un valor atípico.
    // Exigir una captura real del mismo importe, en la misma oferta.
    const offers = await prisma.productOffer.findMany({
      where: {
        isDemo: false, available: true, priceVerified: true,
        currency: "ARS", price: { gt: 0 }, consecutiveFailures: 0, lastError: null,
        lastCheckedAt: recent, matchConfidence: { gte: 95 },
        product: { isDemo: false, deletedAt: null },
        store: { isDemo: false, active: true, deletedAt: null },
      },
      select: {
        price: true, imageUrl: true,
        product: { select: { slug: true, name: true, imageUrl: true } },
        store: { select: { name: true } },
        priceHistory: {
          where: { isDemo: false, currency: "ARS", recordedAt: recent },
          select: { price: true, recordedAt: true },
          orderBy: { recordedAt: "desc" }, take: 1,
        },
      },
      orderBy: [{ lastCheckedAt: "desc" }, { id: "asc" }],
      take: 24,
    });
    const seen = new Set<string>();
    return offers.flatMap(({ product, store, priceHistory, price, imageUrl }) => {
      const snapshot = priceHistory[0];
      if (!snapshot || !price.equals(snapshot.price) || seen.has(product.slug)) return [];
      seen.add(product.slug);
      return [{
        name: product.name, slug: product.slug, imageUrl: imageUrl || product.imageUrl,
        store: store.name, price: Number(price), captured: snapshot.recordedAt,
      }];
    }).slice(0, 4);
  } catch (error) {
    logger.error("No se pudieron consultar los precios recientes.", { route: "/promos-hoy", error });
    return [];
  }
}
