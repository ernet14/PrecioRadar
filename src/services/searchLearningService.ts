import { getPrismaClient } from "@/lib/prisma";
import { loggedTerms, publicTerms } from "@/lib/searchTerms";
import { findClosestTerm, levenshteinDistance, normalizeProductName } from "@/lib/utils/text";
import { getRegisteredStoreHosts } from "@/providers/stores/registry";
import type { InputType } from "@/types";
import { logger } from "@/lib/logger";

export const DEFAULT_POPULAR_QUERIES = [
  "RTX 5070",
  "Samsung Galaxy A55",
  "iPhone 16 Pro",
  "Ryzen 5 5600",
  "Notebook Lenovo",
  "Smart TV Samsung 55",
  "Taladro Bosch",
  "Heladera Whirlpool",
  "Aire acondicionado inverter",
  "SSD 1TB NVMe",
];

const BUILTIN_SYNONYMS: Record<string, string> = {
  celu: "celular",
  celus: "celular",
  smartphone: "celular",
  tele: "smart tv",
  televisor: "smart tv",
  tv: "smart tv",
  note: "notebook",
  laptop: "notebook",
  portatil: "notebook",
  plaquita: "placa de video",
  grafica: "placa de video",
  vga: "placa de video",
  proce: "procesador",
  micro: "procesador",
  microprocesador: "procesador",
  auri: "auriculares",
  auris: "auriculares",
  aire: "aire acondicionado",
  split: "aire acondicionado",
  "disco solido": "ssd",
  "estado solido": "ssd",
  zapas: "zapatillas",
  "play 5": "playstation 5",
  ps5: "playstation 5",
  "ps 5": "playstation 5",
  lavarropa: "lavarropas",
  pava: "pava electrica",
  "air fryer": "freidora de aire",
  airfryer: "freidora de aire",
  a55: "samsung galaxy a55",
  "galaxy a55": "samsung galaxy a55",
  s24: "samsung galaxy s24",
  "rtx 5070": "rtx 5070",
  "5070": "rtx 5070",
};

const KNOWN_CATALOG_TERMS = [
  ...DEFAULT_POPULAR_QUERIES,
  "Amoladora Makita",
  "Lavarropas Drean",
  "Microondas BGH",
  "PlayStation 5",
  "Nintendo Switch",
  "Logitech G29",
  "Monitor 144Hz",
  "Samsung Galaxy S24",
  "Samsung Galaxy S25",
  "iPhone 15",
  "Motorola Edge 50",
  "Ryzen 7 5700X",
  "RTX 4060",
  "RTX 5070 Ti",
  "Freidora de aire",
  "Cafetera Nespresso",
  "Auriculares Sony",
  "Zapatillas Nike",
  "Zapatillas Adidas",
];

const REGISTERED_HOSTS = new Set([
  ...getRegisteredStoreHosts(),
  "mercadolibre.com.ar",
  "google.com",
  "youtube.com",
  "facebook.com",
  "instagram.com",
  "wikipedia.org",
  "reddit.com",
  "amazon.com",
  "x.com",
  "twitter.com",
]);

let synonymCache: { loadedAt: number; map: Map<string, string> } | null = null;
const SYNONYM_CACHE_TTL_MS = 5 * 60_000;

async function getDbSynonymMap(): Promise<Map<string, string>> {
  if (synonymCache && Date.now() - synonymCache.loadedAt < SYNONYM_CACHE_TTL_MS) {
    return synonymCache.map;
  }
  const map = new Map<string, string>();
  const prisma = getPrismaClient();
  if (!prisma) return map;
  try {
    const rows = await prisma.searchSynonym.findMany({
      where: { active: true },
      orderBy: { hits: "desc" },
      select: { term: true, canonicalTerm: true },
      take: 300,
    });
    for (const row of rows) {
      map.set(normalizeProductName(row.term), row.canonicalTerm);
    }
    synonymCache = { loadedAt: Date.now(), map };
  } catch {
    // fail open
  }
  return map;
}

export function clearSynonymCache() {
  synonymCache = null;
}

/**
 * Resuelve sinónimos exactos o por token (ej. "celu a55" -> "celular a55",
 * "play 5" -> "playstation 5") sin alterar códigos EAN ni queries ya canónicas.
 */
export async function resolveQuerySynonym(
  query: string,
  opts?: { skipDb?: boolean },
): Promise<{ resolved: string; applied: string | null }> {
  const norm = normalizeProductName(query);
  if (!norm || /^\d{8,14}$/.test(norm)) return { resolved: query, applied: null };

  const dbMap = opts?.skipDb ? new Map<string, string>() : await getDbSynonymMap();
  const fullDb = dbMap.get(norm);
  if (fullDb && normalizeProductName(fullDb) !== norm) {
    return { resolved: fullDb, applied: `${norm} → ${fullDb}` };
  }
  const fullBuiltin = BUILTIN_SYNONYMS[norm];
  if (fullBuiltin && normalizeProductName(fullBuiltin) !== norm) {
    return { resolved: fullBuiltin, applied: `${norm} → ${fullBuiltin}` };
  }

  // Reemplazo de primer token coloquial (ej. "celu samsung a55", "zapas nike").
  const tokens = norm.split(" ");
  if (tokens.length >= 2) {
    const firstReplacement = dbMap.get(tokens[0]) ?? BUILTIN_SYNONYMS[tokens[0]];
    if (
      firstReplacement &&
      firstReplacement !== tokens[0] &&
      !norm.includes(firstReplacement) &&
      firstReplacement.split(" ").length <= 3
    ) {
      const next = [firstReplacement, ...tokens.slice(1)].join(" ");
      return { resolved: next, applied: `${tokens[0]} → ${firstReplacement}` };
    }
  }

  return { resolved: query, applied: null };
}

export function suggestTypoCorrection(query: string, extraCandidates: string[] = []): string | null {
  const norm = normalizeProductName(query);
  if (norm.length < 4 || /^\d+$/.test(norm)) return null;
  const pool = [...KNOWN_CATALOG_TERMS, ...Object.keys(BUILTIN_SYNONYMS), ...extraCandidates];
  return findClosestTerm(norm, pool);
}

export async function learnSynonym(term: string, canonicalTerm: string) {
  const cleanTerm = publicTerms(term);
  const cleanCanonical = publicTerms(canonicalTerm);
  if (!cleanTerm || !cleanCanonical || cleanTerm === cleanCanonical) return;
  if (cleanTerm.length < 2 || cleanCanonical.length < 2) return;

  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.searchSynonym.upsert({
      where: { term: cleanTerm },
      create: { term: cleanTerm, canonicalTerm: cleanCanonical, hits: 1, source: "learned" },
      update: { hits: { increment: 1 } },
    });
    synonymCache = null;
  } catch {
    // non-fatal
  }
}

export async function recordDiscoveredMerchants(hosts: string[], sampleQuery: string) {
  const cleanQuery = publicTerms(sampleQuery);
  const uniqueHosts = Array.from(
    new Set(
      hosts
        .map((h) => h.replace(/^www\./, "").toLowerCase().trim())
        .filter((h) => h && !REGISTERED_HOSTS.has(h) && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)),
    ),
  ).slice(0, 6);
  if (uniqueHosts.length === 0) return;

  const prisma = getPrismaClient();
  if (!prisma) return;

  for (const host of uniqueHosts) {
    try {
      const existing = await prisma.discoveredMerchant.findUnique({
        where: { host },
        select: { id: true, sampleQueries: true },
      });
      if (existing) {
        const samples = cleanQuery && !existing.sampleQueries.includes(cleanQuery)
          ? [cleanQuery, ...existing.sampleQueries].slice(0, 5)
          : existing.sampleQueries;
        await prisma.discoveredMerchant.update({
          where: { id: existing.id },
          data: { seenCount: { increment: 1 }, sampleQueries: samples, lastSeenAt: new Date() },
        });
      } else {
        await prisma.discoveredMerchant.create({
          data: {
            host,
            seenCount: 1,
            sampleQueries: cleanQuery ? [cleanQuery] : [],
            status: "candidate",
          },
        });
      }
    } catch {
      // non-fatal
    }
  }
}

export async function recordSearchSignals(input: {
  query: string;
  detectedType: InputType;
  resultsCount: number;
  categorySlug?: string | null;
  userId?: string | null;
  matchedSlugs?: string[];
  singleStoreSlugs?: Array<{ slug: string; name: string }>;
  externalHosts?: string[];
  appliedSynonym?: string | null;
  correctedFrom?: string | null;
}) {
  const cleanQuery = loggedTerms(input.query);
  const prisma = getPrismaClient();
  if (!prisma) return;

  const tasks: Promise<unknown>[] = [];

  if (cleanQuery) {
    tasks.push(
      prisma.searchLog
        .create({
          data: {
            query: cleanQuery,
            normalizedQuery: normalizeProductName(cleanQuery),
            resultsCount: Math.max(0, Math.floor(input.resultsCount)),
            detectedType: input.detectedType,
            userId: input.userId ?? null,
          },
        })
        .catch(() => null),
    );
  }

  const slugs = (input.matchedSlugs ?? []).slice(0, 8);
  if (slugs.length > 0) {
    tasks.push(
      prisma.product
        .updateMany({
          where: { slug: { in: slugs }, isDemo: false, deletedAt: null },
          data: { searchHits: { increment: 1 }, lastSearchedAt: new Date() },
        })
        .catch(() => null),
    );
  }

  // Encolar automáticamente reintento para búsquedas sin resultados válidas.
  if (input.resultsCount === 0 && cleanQuery.length >= 3 && !/^\d{15,}$/.test(cleanQuery)) {
    const dedupeKey = `retry_zero:${normalizeProductName(cleanQuery)}`;
    tasks.push(
      prisma.discoveryJob
        .upsert({
          where: { dedupeKey },
          create: {
            jobType: "retry_zero_results",
            dedupeKey,
            payload: { query: cleanQuery },
            priority: 65,
            runAfter: new Date(Date.now() + 2 * 60 * 60 * 1000),
          },
          update: {
            priority: 75,
          },
        })
        .catch(() => null),
    );
  }

  // Encolar enriquecimiento para productos consultados que hoy solo tienen 1 tienda.
  for (const single of (input.singleStoreSlugs ?? []).slice(0, 4)) {
    const dedupeKey = `enrich:${single.slug}`;
    tasks.push(
      prisma.discoveryJob
        .upsert({
          where: { dedupeKey },
          create: {
            jobType: "enrich_single_store",
            dedupeKey,
            payload: { slug: single.slug, query: publicTerms(single.name) || cleanQuery },
            priority: 70,
            runAfter: new Date(Date.now() + 30 * 60 * 1000),
          },
          update: { priority: 80 },
        })
        .catch(() => null),
    );
  }

  if (input.externalHosts && input.externalHosts.length > 0 && cleanQuery) {
    tasks.push(recordDiscoveredMerchants(input.externalHosts, cleanQuery));
  }

  // Persistir y reforzar sinónimos que devolvieron resultados reales.
  if (input.resultsCount > 0 && cleanQuery) {
    if (input.appliedSynonym && input.appliedSynonym.includes("→")) {
      const [rawTerm, rawCanonical] = input.appliedSynonym.split("→").map((s) => s.trim());
      if (rawTerm && rawCanonical) {
        tasks.push(learnSynonym(rawTerm, rawCanonical));
      }
    }
    if (input.correctedFrom) {
      const cleanFrom = publicTerms(input.correctedFrom);
      const normFrom = normalizeProductName(cleanFrom);
      const normTarget = normalizeProductName(cleanQuery);
      const looksSafe =
        normFrom.length >= 3 &&
        normFrom.length <= 50 &&
        !/^\d+$/.test(normFrom) &&
        !normFrom.includes("@") &&
        !normFrom.includes("http") &&
        normFrom !== normTarget;
      if (looksSafe && levenshteinDistance(normFrom, normTarget) <= 3) {
        tasks.push(learnSynonym(normFrom, cleanQuery));
      }
    }
  }

  try {
    await Promise.allSettled(tasks);
  } catch (error) {
    logger.warn("Search signals partially failed.", { error });
  }
}

export type SearchSuggestion = {
  text: string;
  kind: "product" | "popular" | "synonym";
  slug?: string;
  storeCount?: number;
  price?: number;
};

export async function getSearchSuggestions(rawQuery: string): Promise<{
  suggestions: SearchSuggestion[];
  didYouMean: string | null;
}> {
  const norm = normalizeProductName(rawQuery);
  const prisma = getPrismaClient();

  if (!norm) {
    const popular: SearchSuggestion[] = [];
    if (prisma) {
      try {
        const rows = await prisma.searchLog.groupBy({
          by: ["normalizedQuery"],
          where: {
            normalizedQuery: { not: null },
            resultsCount: { gt: 0 },
            createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) },
          },
          _count: { _all: true },
          orderBy: { _count: { normalizedQuery: "desc" } },
          take: 6,
        });
        for (const r of rows) {
          if (r.normalizedQuery) popular.push({ text: r.normalizedQuery, kind: "popular" });
        }
      } catch {
        // fallback to defaults
      }
    }
    if (popular.length < 6) {
      const seen = new Set(popular.map((p) => normalizeProductName(p.text)));
      for (const fallback of DEFAULT_POPULAR_QUERIES) {
        if (popular.length >= 8) break;
        if (!seen.has(normalizeProductName(fallback))) {
          popular.push({ text: fallback, kind: "popular" });
        }
      }
    }
    return { suggestions: popular, didYouMean: null };
  }

  const suggestions: SearchSuggestion[] = [];
  const seenText = new Set<string>();
  const add = (item: SearchSuggestion) => {
    const key = normalizeProductName(item.text);
    if (!key || seenText.has(key)) return;
    seenText.add(key);
    suggestions.push(item);
  };

  if (prisma) {
    const tokens = norm.split(" ").filter((t) => t.length >= 2).slice(0, 5);
    try {
      const [products, synonyms] = await Promise.all([
        tokens.length > 0
          ? prisma.product.findMany({
              where: {
                isDemo: false,
                deletedAt: null,
                AND: tokens.map((t) => ({ normalizedName: { contains: t } })),
                offers: { some: { isDemo: false, available: true } },
              },
              select: {
                name: true,
                slug: true,
                offers: {
                  where: { isDemo: false, available: true },
                  select: { storeId: true, price: true },
                  orderBy: { price: "asc" },
                  take: 10,
                },
              },
              orderBy: [{ searchHits: "desc" }, { updatedAt: "desc" }],
              take: 6,
            })
          : Promise.resolve([]),
        prisma.searchSynonym.findMany({
          where: {
            active: true,
            OR: [{ term: { startsWith: norm } }, { canonicalTerm: { contains: norm } }],
          },
          select: { canonicalTerm: true },
          orderBy: { hits: "desc" },
          take: 3,
        }),
      ]);

      for (const p of products) {
        const storeCount = new Set(p.offers.map((o) => o.storeId)).size;
        const price = p.offers[0] ? Number(p.offers[0].price) : undefined;
        add({ text: p.name, kind: "product", slug: p.slug, storeCount, price });
      }
      for (const s of synonyms) {
        add({ text: s.canonicalTerm, kind: "synonym" });
      }
    } catch {
      // fail open with curated terms
    }
  }

  for (const term of KNOWN_CATALOG_TERMS) {
    if (suggestions.length >= 8) break;
    if (normalizeProductName(term).includes(norm)) {
      add({ text: term, kind: "popular" });
    }
  }

  const didYouMean = suggestions.length === 0 ? suggestTypoCorrection(norm) : null;
  return { suggestions: suggestions.slice(0, 8), didYouMean };
}

export async function getSearchLearningAnalytics() {
  const prisma = getPrismaClient();
  if (!prisma) return null;
  const since30d = new Date(Date.now() - 30 * 86_400_000);
  try {
    const [topSearched, zeroResults, discoveredMerchants, lowCoverageRaw] = await Promise.all([
      prisma.searchLog.groupBy({
        by: ["normalizedQuery"],
        where: { normalizedQuery: { not: null }, createdAt: { gte: since30d } },
        _count: { _all: true },
        orderBy: { _count: { normalizedQuery: "desc" } },
        take: 12,
      }),
      prisma.searchLog.groupBy({
        by: ["normalizedQuery"],
        where: { normalizedQuery: { not: null }, resultsCount: 0, createdAt: { gte: since30d } },
        _count: { _all: true },
        orderBy: { _count: { normalizedQuery: "desc" } },
        take: 12,
      }),
      prisma.discoveredMerchant.findMany({
        where: { status: "candidate" },
        orderBy: { seenCount: "desc" },
        select: { host: true, seenCount: true, sampleQueries: true, lastSeenAt: true },
        take: 15,
      }),
      prisma.$queryRaw<Array<{ slug: string; name: string; count: number }>>`
        SELECT c.slug, c.name, COUNT(p.id)::int AS count
        FROM "Category" c
        LEFT JOIN "Product" p ON p."categoryId" = c.id AND p."isDemo" = false AND p."deletedAt" IS NULL
        WHERE c."deletedAt" IS NULL AND c.active = true
        GROUP BY c.id, c.slug, c.name
        HAVING COUNT(p.id) < 10
        ORDER BY count ASC, c.name ASC
        LIMIT 12
      `,
    ]);
    return {
      topSearched: topSearched.map((r) => ({ query: r.normalizedQuery ?? "", count: r._count._all })),
      zeroResults: zeroResults.map((r) => ({ query: r.normalizedQuery ?? "", count: r._count._all })),
      discoveredMerchants,
      lowCoverageCategories: lowCoverageRaw,
    };
  } catch {
    return null;
  }
}
