export type DollarRateSource =
  | "bna"
  | "argentinadatos-oficial"
  | "dolarapi-oficial";

export type DollarSeriesSource =
  | DollarRateSource
  | "argentinadatos+dolarapi-oficial"
  | "none";

export const OFFICIAL_DOLLAR_SNAPSHOT_SOURCES = [
  "bna",
  "argentinadatos-oficial",
  "dolarapi-oficial",
  "argentinadatos+dolarapi-oficial",
] as const;

export function formatDollarSourceLabel(source: string | null | undefined): string {
  switch (source) {
    case "bna":
      return "Banco Nación (BNA) venta";
    case "argentinadatos-oficial":
      return "Dólar oficial venta (ArgentinaDatos, respaldo)";
    case "dolarapi-oficial":
      return "Dólar oficial venta (DolarApi, respaldo)";
    case "argentinadatos+dolarapi-oficial":
      return "Dólar oficial venta (ArgentinaDatos + DolarApi, respaldo)";
    case "none":
      return "Sin cotizaciones disponibles";
    default:
      return source || "Fuente desconocida";
  }
}

export function formatDollarSourceShort(source: string | null | undefined): string {
  switch (source) {
    case "bna":
      return "BNA";
    case "argentinadatos-oficial":
      return "ArgentinaDatos";
    case "dolarapi-oficial":
      return "DolarApi";
    case "argentinadatos+dolarapi-oficial":
      return "ArgDatos+DolarApi";
    default:
      return source || "—";
  }
}

export type BnaDollarRate = {
  buy: number;
  date: string; // YYYY-MM-DD
  sell: number;
  source: DollarRateSource;
};

export type BnaDollarSeriesResult = {
  carried: number;
  missing: string[];
  rates: BnaDollarRate[];
  /** Fuente real efectiva usada para la serie. */
  actualSource?: DollarSeriesSource;
};

const BNA_HISTORICAL_URL = "https://www.bna.com.ar/Cotizador/HistoricoPrincipales";
const ARGENTINADATOS_OFICIAL_URL = "https://api.argentinadatos.com/v1/cotizaciones/dolares/oficial";
const DOLARAPI_OFICIAL_URL = "https://dolarapi.com/v1/dolares/oficial";

function toBnaDate(date: string) {
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year}`;
}

export function buildBnaHistoricalUrl(date: string) {
  const url = new URL(BNA_HISTORICAL_URL);
  url.searchParams.set("id", "billetes");
  url.searchParams.set("fecha", toBnaDate(date));
  url.searchParams.set("filtroDolar", "1");
  return url.toString();
}

export function parseArsNumber(raw: string): number | null {
  const normalized = raw
    .replace(/[^\d.,-]/g, "")
    .replace(/\./g, "")
    .replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function stripTags(html: string) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseBnaDollarHistoricalHtml(html: string, date: string): BnaDollarRate | null {
  const text = stripTags(html);
  const match = text.match(/D[oó]lar\s+U\.?S\.?A\.?\s+([\d.,]+)\s+([\d.,]+)/i);
  if (!match) return null;

  const buy = parseArsNumber(match[1]);
  const sell = parseArsNumber(match[2]);
  if (buy === null || sell === null) return null;

  return { buy, date, sell, source: "bna" };
}

export function eachIsoDate(from: string, to: string): string[] {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return [];

  const dates: string[] = [];
  for (let ms = start; ms <= end; ms += 24 * 60 * 60 * 1000) {
    dates.push(new Date(ms).toISOString().slice(0, 10));
  }
  return dates;
}

function withDate(rate: BnaDollarRate, date: string): BnaDollarRate {
  return { ...rate, date };
}

export async function fetchBnaDollarRate(date: string): Promise<BnaDollarRate | null> {
  try {
    const response = await fetch(buildBnaHistoricalUrl(date), {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "PrecioRadar/1.0 (+https://www.precio-radar.com)",
      },
      signal: AbortSignal.timeout(4_000),
    });

    if (!response.ok) return null;
    return parseBnaDollarHistoricalHtml(await response.text(), date);
  } catch {
    return null;
  }
}

function buildSeriesFromMap(
  dates: string[],
  byDate: Map<string, BnaDollarRate>,
  seedRate: BnaDollarRate | null,
  carryForward: boolean,
  actualSource: DollarSeriesSource,
): BnaDollarSeriesResult {
  const rates: BnaDollarRate[] = [];
  const missing: string[] = [];
  let carried = 0;
  let lastRate: BnaDollarRate | null = seedRate;

  for (const date of dates) {
    const rate = byDate.get(date);
    if (rate) {
      rates.push(rate);
      lastRate = rate;
    } else if (carryForward && lastRate) {
      rates.push(withDate(lastRate, date));
      carried += 1;
    } else {
      missing.push(date);
    }
  }

  return { carried, missing, rates, actualSource };
}

async function fetchOfficialFallbackSeries(
  dates: string[],
  from: string,
  to: string,
  carryForward: boolean,
): Promise<BnaDollarSeriesResult> {
  const byDate = new Map<string, BnaDollarRate>();
  let seedRate: BnaDollarRate | null = null;
  let seedDate = "";
  let usedArgentinaDatos = false;
  let usedDolarApi = false;

  try {
    const res = await fetch(ARGENTINADATOS_OFICIAL_URL, {
      headers: { Accept: "application/json", "User-Agent": "PrecioRadar/1.0 (+https://www.precio-radar.com)" },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const payload: unknown = await res.json().catch(() => null);
      if (Array.isArray(payload)) {
        for (const item of payload) {
          if (!item || typeof item !== "object") continue;
          const row = item as { fecha?: unknown; compra?: unknown; venta?: unknown };
          const date = typeof row.fecha === "string" ? row.fecha.slice(0, 10) : "";
          const buy = Number(row.compra);
          const sell = Number(row.venta);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !(buy > 0) || !(sell > 0)) continue;
          if (date < from) {
            if (date > seedDate) {
              seedDate = date;
              seedRate = { buy, date, sell, source: "argentinadatos-oficial" };
            }
          } else if (date <= to) {
            byDate.set(date, { buy, date, sell, source: "argentinadatos-oficial" });
            usedArgentinaDatos = true;
          }
        }
      }
    }
  } catch {
    // Seguir a dolarapi si argentinadatos no respondió.
  }

  if (!byDate.has(to)) {
    try {
      const res = await fetch(DOLARAPI_OFICIAL_URL, {
        headers: { Accept: "application/json", "User-Agent": "PrecioRadar/1.0 (+https://www.precio-radar.com)" },
        signal: AbortSignal.timeout(3_000),
      });
      if (res.ok) {
        const row = (await res.json().catch(() => null)) as
          | { compra?: unknown; venta?: unknown; fechaActualizacion?: unknown }
          | null;
        const buy = Number(row?.compra);
        const sell = Number(row?.venta);
        const updatedDate =
          typeof row?.fechaActualizacion === "string" ? row.fechaActualizacion.slice(0, 10) : "";
        if (buy > 0 && sell > 0 && updatedDate === to) {
          byDate.set(to, { buy, date: to, sell, source: "dolarapi-oficial" });
          usedDolarApi = true;
        }
      }
    } catch {
      // Ignorar fallo del spot del día.
    }
  }

  const series = buildSeriesFromMap(dates, byDate, seedRate, carryForward, "none");
  const fromArg =
    usedArgentinaDatos ||
    series.rates.some((r) => r.source === "argentinadatos-oficial");
  const fromDolarApi =
    usedDolarApi ||
    series.rates.some((r) => r.source === "dolarapi-oficial");
  series.actualSource =
    fromArg && fromDolarApi
      ? "argentinadatos+dolarapi-oficial"
      : fromArg
        ? "argentinadatos-oficial"
        : fromDolarApi
          ? "dolarapi-oficial"
          : "none";
  return series;
}

export async function fetchBnaDollarSeries(
  from: string,
  to: string,
  opts?: { carryForward?: boolean; enableFallback?: boolean },
): Promise<BnaDollarSeriesResult> {
  const carryForward = opts?.carryForward ?? true;
  const enableFallback = opts?.enableFallback ?? true;
  const dates = eachIsoDate(from, to);
  if (dates.length === 0) {
    return { carried: 0, missing: [], rates: [], actualSource: "none" };
  }

  // Sondear hasta 3 días hábiles recientes en BNA antes de disparar cientos de requests.
  // Si BNA devuelve el formulario vacío o bloquea IPs externas, cortar rápido y usar respaldo.
  const weekdays = dates.filter((d) => {
    const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
    return dow >= 1 && dow <= 5;
  });
  const probeSource = weekdays.length > 0 ? weekdays : dates;
  const probeDates = probeSource.slice(-Math.min(3, probeSource.length)).reverse();
  const byDate = new Map<string, BnaDollarRate>();
  const probed = new Set<string>();

  for (const date of probeDates) {
    probed.add(date);
    const rate = await fetchBnaDollarRate(date);
    if (rate) byDate.set(date, rate);
  }

  if (byDate.size === 0 && enableFallback) {
    return fetchOfficialFallbackSeries(dates, from, to, carryForward);
  }

  const remaining = dates.filter((d) => !probed.has(d));
  let cursor = 0;
  const worker = async () => {
    while (cursor < remaining.length) {
      const date = remaining[cursor++];
      const rate = await fetchBnaDollarRate(date);
      if (rate) byDate.set(date, rate);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, remaining.length) }, () => worker()));

  return buildSeriesFromMap(
    dates,
    byDate,
    null,
    carryForward,
    byDate.size > 0 ? "bna" : "none",
  );
}
