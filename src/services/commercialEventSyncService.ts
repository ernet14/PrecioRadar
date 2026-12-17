import { Redis } from "@upstash/redis";
import {
  argentinaDay,
  daysBetweenIso,
  formatIsoDate,
  getCommercialEventsForYear,
  getRelevantEvent,
  getRelevantEvents,
  isValidIsoDate,
  normalizeEventText,
  overrideKey,
  type CommercialEvent,
  type CommercialEventFamily,
  type CommercialEventOverride,
  type CommercialEventOverridesMap,
} from "@/data/commercialEvents";
import { acquireCronRunGuard } from "@/lib/cronRunGuard";
import { logger } from "@/lib/logger";
import { isBlockedHost } from "@/lib/utils/input";
import { limitedText } from "@/providers/stores/webProviders";

const REDIS_KEY = "price-radar:commercial-events:overrides:v1";
const REDIS_TTL_SECONDS = 180 * 24 * 60 * 60; // 180 días (se renueva con el cron diario)
const MEMORY_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hora por instancia serverless
const MAX_HTML_BYTES = 300_000;

type OfficialSource = {
  family: CommercialEventFamily;
  url: string;
  allowedMonths: readonly number[];
  requiredTerms: readonly string[];
};

export const OFFICIAL_EVENT_SOURCES: readonly OfficialSource[] = [
  {
    family: "hot-sale",
    url: "https://www.hotsale.com.ar/",
    allowedMonths: [4, 5, 6],
    requiredTerms: ["hot sale", "hotsale"],
  },
  {
    family: "cybermonday",
    url: "https://www.cybermonday.com.ar/",
    allowedMonths: [10, 11, 12],
    requiredTerms: ["cybermonday", "cyber monday"],
  },
];

const SPANISH_MONTHS: Record<string, number> = {
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  septiembre: 9,
  setiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12,
};

let memoryCache: { expiresAt: number; overrides: CommercialEventOverridesMap } | null = null;

function createRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;
  return new Redis({ url, token });
}

function isSafeOfficialUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
    if (isBlockedHost(u.hostname)) return false;
    return OFFICIAL_EVENT_SOURCES.some((src) => new URL(src.url).hostname === u.hostname);
  } catch {
    return false;
  }
}

function validateCandidate(
  family: CommercialEventFamily,
  start: string,
  end: string,
  targetYears: number[],
  allowedMonths: readonly number[],
  sourceUrl: string,
  now: Date,
): CommercialEventOverride | null {
  if (!isValidIsoDate(start) || !isValidIsoDate(end)) return null;
  const startYear = Number(start.slice(0, 4));
  const endYear = Number(end.slice(0, 4));
  const startMonth = Number(start.slice(5, 7));
  if (startYear !== endYear || !targetYears.includes(startYear)) return null;
  if (!allowedMonths.includes(startMonth)) return null;
  const span = daysBetweenIso(start, end);
  if (span < 0 || span > 14) return null;
  return {
    family,
    year: startYear,
    start,
    end,
    peakDate: start,
    sourceUrl,
    confirmedAt: now.toISOString(),
  };
}

function extractFromJsonLd(html: string): Array<{ start: string; end: string; name: string }> {
  const found: Array<{ start: string; end: string; name: string }> = [];
  const regex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const nodes = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.["@graph"])
          ? parsed["@graph"]
          : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== "object") continue;
        const type = String(node["@type"] ?? "").toLowerCase();
        if (!type.includes("event")) continue;
        const startRaw = String(node.startDate ?? "").slice(0, 10);
        const endRaw = String(node.endDate ?? startRaw).slice(0, 10);
        const name = String(node.name ?? "");
        if (isValidIsoDate(startRaw) && isValidIsoDate(endRaw)) {
          found.push({ start: startRaw, end: endRaw, name });
        }
      }
    } catch {
      // Ignorar JSON-LD malformado.
    }
  }
  return found;
}

/**
 * Extrae fechas confirmadas desde HTML de una fuente oficial (JSON-LD o texto explícito en español).
 * Devuelve null si el texto es ambiguo, no menciona el evento o cae fuera de la ventana válida.
 */
export function parseOfficialEventDates(
  html: string,
  family: CommercialEventFamily,
  targetYears: number[],
  sourceUrl: string,
  now: Date = new Date(),
): CommercialEventOverride | null {
  const source = OFFICIAL_EVENT_SOURCES.find((s) => s.family === family);
  if (!source || !html || html.length > MAX_HTML_BYTES || targetYears.length === 0) return null;

  // 1) JSON-LD schema.org/Event (fuente más confiable)
  for (const entry of extractFromJsonLd(html)) {
    const normalizedName = normalizeEventText(entry.name);
    if (normalizedName && !source.requiredTerms.some((t) => normalizedName.includes(t))) continue;
    const valid = validateCandidate(
      family,
      entry.start,
      entry.end,
      targetYears,
      source.allowedMonths,
      sourceUrl,
      now,
    );
    if (valid) return valid;
  }

  // 2) Texto visible plano (sin scripts ni estilos)
  const plain = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const normalized = normalizeEventText(plain);
  if (!source.requiredTerms.some((t) => normalized.includes(t))) return null;

  // Patrón A: "del 10 al 16 de mayo de 2027" o "10 11 y 12 de mayo de 2027" o "10 al 12 de mayo 2027"
  const monthNames = Object.keys(SPANISH_MONTHS).join("|");
  const spanishRange = new RegExp(
    `\\b(\\d{1,2})(?:\\s*,\\s*\\d{1,2}|\\s+\\d{1,2})*\\s+(?:al|y|a)\\s+(\\d{1,2})\\s+de\\s+(${monthNames})(?:\\s+de)?\\s+(20\\d{2})\\b`,
    "g",
  );
  let m: RegExpExecArray | null;
  while ((m = spanishRange.exec(normalized)) !== null) {
    const d1 = Number(m[1]);
    const d2 = Number(m[2]);
    const month = SPANISH_MONTHS[m[3]];
    const year = Number(m[4]);
    const start = formatIsoDate(year, month, d1);
    const end = formatIsoDate(year, month, d2);
    const valid = validateCandidate(family, start, end, targetYears, source.allowedMonths, sourceUrl, now);
    if (valid) return valid;
  }

  // Patrón B: "29 de abril al 5 de mayo de 2027"
  const crossMonth = new RegExp(
    `\\b(\\d{1,2})\\s+de\\s+(${monthNames})\\s+al\\s+(\\d{1,2})\\s+de\\s+(${monthNames})(?:\\s+de)?\\s+(20\\d{2})\\b`,
    "g",
  );
  while ((m = crossMonth.exec(normalized)) !== null) {
    const start = formatIsoDate(Number(m[5]), SPANISH_MONTHS[m[2]], Number(m[1]));
    const end = formatIsoDate(Number(m[5]), SPANISH_MONTHS[m[4]], Number(m[3]));
    const valid = validateCandidate(family, start, end, targetYears, source.allowedMonths, sourceUrl, now);
    if (valid) return valid;
  }

  // Patrón C numérico: "10 05 al 16 05 2027" / "10/05/2027 al 16/05/2027"
  const numericRange = /\b(\d{1,2})\s+(\d{1,2})(?:\s+(20\d{2}))?\s+al\s+(\d{1,2})\s+(\d{1,2})\s+(20\d{2})\b/g;
  while ((m = numericRange.exec(normalized)) !== null) {
    const y2 = Number(m[6]);
    const y1 = m[3] ? Number(m[3]) : y2;
    const start = formatIsoDate(y1, Number(m[2]), Number(m[1]));
    const end = formatIsoDate(y2, Number(m[5]), Number(m[4]));
    const valid = validateCandidate(family, start, end, targetYears, source.allowedMonths, sourceUrl, now);
    if (valid) return valid;
  }

  return null;
}

export function clearCommercialEventOverridesCache(): void {
  memoryCache = null;
}

/**
 * Lee fechas confirmadas cacheadas (sin hacer nunca requests HTTP a sitios externos).
 * Máximo 1 lectura a Upstash Redis por hora por instancia serverless.
 */
export async function getCommercialEventOverrides(): Promise<CommercialEventOverridesMap> {
  if (memoryCache && memoryCache.expiresAt > Date.now()) {
    return memoryCache.overrides;
  }
  const redis = createRedis();
  if (!redis) return {};
  try {
    const raw = await redis.get<CommercialEventOverridesMap | string>(REDIS_KEY);
    const parsed = typeof raw === "string" ? (JSON.parse(raw) as CommercialEventOverridesMap) : raw;
    const overrides = parsed && typeof parsed === "object" ? parsed : {};
    memoryCache = { expiresAt: Date.now() + MEMORY_CACHE_TTL_MS, overrides };
    return overrides;
  } catch {
    return memoryCache?.overrides ?? {};
  }
}

export async function getResolvedRelevantEvents(
  now: Date = new Date(),
  windowDays = 21,
): Promise<CommercialEvent[]> {
  const overrides = await getCommercialEventOverrides();
  return getRelevantEvents(now, windowDays, overrides);
}

export async function getResolvedRelevantEvent(
  now: Date = new Date(),
  windowDays = 21,
): Promise<CommercialEvent | null> {
  const overrides = await getCommercialEventOverrides();
  return getRelevantEvent(now, windowDays, overrides);
}

export type SyncOfficialEventsResult = {
  status: "ok" | "skipped" | "up_to_date";
  reason?: string;
  checked: number;
  updated: string[];
  failed: string[];
};

/**
 * Consulta fuentes oficiales (CACE) para confirmar fechas de Hot Sale y CyberMonday.
 * Pensado para ejecutarse únicamente desde el cron diario existente (evaluate-bank-promos),
 * nunca durante visitas de usuarios.
 */
export async function syncOfficialCommercialEvents(
  now: Date = new Date(),
  opts?: { bypassGuard?: boolean },
): Promise<SyncOfficialEventsResult> {
  const currentYear = Number(argentinaDay(now).slice(0, 4));
  const targetYears = [currentYear, currentYear + 1];
  const existing = { ...(await getCommercialEventOverrides()) };

  const pendingSources = OFFICIAL_EVENT_SOURCES.filter((src) =>
    targetYears.some((year) => {
      const ev = getCommercialEventsForYear(year, existing).find((e) => e.family === src.family);
      return ev?.dateStatus !== "confirmed";
    }),
  );

  if (pendingSources.length === 0) {
    return { status: "up_to_date", checked: 0, updated: [], failed: [] };
  }

  if (!opts?.bypassGuard) {
    const permit = await acquireCronRunGuard({
      enabled: true,
      jobName: "commercial-events-sync",
      maxRunsPerDay: 1,
      minIntervalSeconds: 12 * 3600,
    });
    if (!permit.allowed) {
      return { status: "skipped", reason: permit.reason, checked: 0, updated: [], failed: [] };
    }
  }

  let checked = 0;
  const updated: string[] = [];
  const failed: string[] = [];

  for (const src of pendingSources) {
    if (!isSafeOfficialUrl(src.url)) continue;
    checked += 1;
    try {
      const response = await fetch(src.url, {
        headers: { "User-Agent": "PrecioRadarBot/1.0 (+https://www.precio-radar.com)" },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) {
        failed.push(`${src.family}:http_${response.status}`);
        continue;
      }
      const html = await limitedText(response, MAX_HTML_BYTES);
      if (!html) {
        failed.push(`${src.family}:empty_or_too_large`);
        continue;
      }
      const unconfirmedYears = targetYears.filter((year) => {
        const ev = getCommercialEventsForYear(year, existing).find((e) => e.family === src.family);
        return ev?.dateStatus !== "confirmed";
      });
      const parsed = parseOfficialEventDates(html, src.family, unconfirmedYears, src.url, now);
      if (parsed) {
        const key = overrideKey(parsed.family, parsed.year);
        existing[key] = parsed;
        updated.push(key);
      }
    } catch {
      failed.push(`${src.family}:fetch_error`);
    }
  }

  if (updated.length > 0) {
    const redis = createRedis();
    if (redis) {
      await redis.set(REDIS_KEY, JSON.stringify(existing), { ex: REDIS_TTL_SECONDS }).catch((error) => {
        logger.warn("No se pudieron persistir fechas oficiales de eventos en Redis.", { error });
      });
    }
    memoryCache = { expiresAt: Date.now() + MEMORY_CACHE_TTL_MS, overrides: existing };
  }

  return { status: "ok", checked, updated, failed };
}
