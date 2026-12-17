import type { CurrencyCode } from "@/types";

export type PriceHistoryRangeDays = 7 | 30 | 90 | 180 | 365 | "all";
export type PriceHistoryWindowDays = 7 | 30 | 90 | 180 | 365;
export type PriceTrend = "down" | "up" | "stable" | "insufficient_data";

export type PriceHistoryPoint = {
  date: string;
  recordedAt: string;
  price: number;
  currency: CurrencyCode;
  source: string;
  isDemo: boolean;
  storeSlug?: string;
  storeName?: string;
};

export type PriceHistoryWindowStats = {
  days: PriceHistoryWindowDays;
  pointsCount: number;
  minPrice: number;
  maxPrice: number;
  averagePrice: number;
  medianPrice: number;
  changePct: number | null;
};

export type PriceHistoryStats = {
  currentPrice: number;
  minPrice: number;
  maxPrice: number;
  averagePrice: number;
  medianPrice: number;
  variationPercent: number | null;
  trend: PriceTrend;
  pointsCount: number;
  isSufficient: boolean;
  firstRecordedAt: string | null;
  lastUpdatedAt: string | null;
  windows: Record<PriceHistoryWindowDays, PriceHistoryWindowStats | null>;
};

export type StorePriceHistorySeries = {
  storeSlug: string;
  storeName: string;
  points: PriceHistoryPoint[];
};

const WINDOW_DAYS: PriceHistoryWindowDays[] = [7, 30, 90, 180, 365];

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function computeTrend(sortedPrices: number[]): PriceTrend {
  if (sortedPrices.length < 3) return "insufficient_data";
  const bucket = Math.max(1, Math.min(3, Math.ceil(sortedPrices.length / 3)));
  const firstAvg =
    sortedPrices.slice(0, bucket).reduce((sum, value) => sum + value, 0) / bucket;
  const lastAvg =
    sortedPrices.slice(-bucket).reduce((sum, value) => sum + value, 0) / bucket;
  if (firstAvg <= 0) return "insufficient_data";
  const pct = ((lastAvg - firstAvg) / firstAvg) * 100;
  if (pct <= -2) return "down";
  if (pct >= 2) return "up";
  return "stable";
}

function emptyWindows(): Record<PriceHistoryWindowDays, PriceHistoryWindowStats | null> {
  return { 7: null, 30: null, 90: null, 180: null, 365: null };
}

// Consolida capturas reales de una o más ofertas del MISMO producto tomando el
// precio mínimo real registrado por día calendario, sin inventar fechas ni precios.
export function aggregateDailyMinPriceHistory(
  points: PriceHistoryPoint[],
): PriceHistoryPoint[] {
  if (points.length === 0) return [];

  const byDay = new Map<string, PriceHistoryPoint>();
  for (const point of points) {
    if (!Number.isFinite(point.price) || point.price <= 0) continue;
    const dayKey = point.date || point.recordedAt.slice(0, 10);
    const existing = byDay.get(dayKey);
    if (
      !existing ||
      point.price < existing.price ||
      (point.price === existing.price &&
        point.recordedAt.localeCompare(existing.recordedAt) > 0)
    ) {
      byDay.set(dayKey, {
        ...point,
        date: dayKey,
      });
    }
  }

  return Array.from(byDay.values()).sort((left, right) =>
    left.recordedAt.localeCompare(right.recordedAt),
  );
}

export function getAveragePrice(history: PriceHistoryPoint[], days: number): number | null {
  if (history.length === 0) return null;

  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const filtered = history.filter(
    (point) => new Date(point.recordedAt).getTime() >= cutoff,
  );

  if (filtered.length < 3) return null;

  return filtered.reduce((total, point) => total + point.price, 0) / filtered.length;
}

export function getMinPrice(
  history: PriceHistoryPoint[],
  days?: number,
): number | null {
  if (history.length === 0) return null;

  const points =
    days === undefined
      ? history
      : history.filter(
          (point) =>
            new Date(point.recordedAt).getTime() >=
            Date.now() - days * 24 * 60 * 60 * 1000,
        );

  if (points.length === 0) return null;

  return Math.min(...points.map((point) => point.price));
}

export function groupHistoryByStore(
  points: PriceHistoryPoint[],
): StorePriceHistorySeries[] {
  const byStore = new Map<string, { storeName: string; raw: PriceHistoryPoint[] }>();
  for (const point of points) {
    if (!point.storeSlug) continue;
    const entry = byStore.get(point.storeSlug) ?? {
      storeName: point.storeName || point.storeSlug,
      raw: [],
    };
    entry.raw.push(point);
    byStore.set(point.storeSlug, entry);
  }
  return Array.from(byStore.entries())
    .map(([storeSlug, entry]) => ({
      storeSlug,
      storeName: entry.storeName,
      points: aggregateDailyMinPriceHistory(entry.raw),
    }))
    .filter((series) => series.points.length > 0)
    .sort((a, b) => a.storeName.localeCompare(b.storeName, "es-AR"));
}

export function getPriceHistoryForRange(
  history: PriceHistoryPoint[],
  rangeDays: PriceHistoryRangeDays,
) {
  if (history.length === 0) {
    return [];
  }

  const sortedHistory = [...history].sort((left, right) =>
    left.recordedAt.localeCompare(right.recordedAt),
  );
  if (rangeDays === "all") {
    return sortedHistory;
  }
  const latestTime = new Date(
    sortedHistory[sortedHistory.length - 1].recordedAt,
  ).getTime();
  const minTime = latestTime - (rangeDays - 1) * 24 * 60 * 60 * 1000;

  return sortedHistory.filter(
    (point) => new Date(point.recordedAt).getTime() >= minTime,
  );
}

export function calculatePriceHistoryStats(
  history: PriceHistoryPoint[],
  currentPrice: number,
  nowMs: number = Date.now(),
): PriceHistoryStats {
  if (history.length === 0) {
    return {
      currentPrice,
      minPrice: currentPrice,
      maxPrice: currentPrice,
      averagePrice: currentPrice,
      medianPrice: currentPrice,
      variationPercent: null,
      trend: "insufficient_data",
      pointsCount: 0,
      isSufficient: false,
      firstRecordedAt: null,
      lastUpdatedAt: null,
      windows: emptyWindows(),
    };
  }

  const sortedHistory = [...history].sort((left, right) =>
    left.recordedAt.localeCompare(right.recordedAt),
  );
  const prices = sortedHistory.map((point) => point.price);
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const averagePrice =
    prices.reduce((total, price) => total + price, 0) / prices.length;
  const medianPrice = computeMedian(prices);
  const firstPrice = prices[0];
  const variationPercent =
    firstPrice > 0 ? ((currentPrice - firstPrice) / firstPrice) * 100 : null;
  const windows = emptyWindows();

  for (const days of WINDOW_DAYS) {
    const cutoff = nowMs - days * 24 * 60 * 60 * 1000;
    const inWindow = sortedHistory.filter((point) => {
      const ts = new Date(point.recordedAt).getTime();
      return ts >= cutoff && ts <= nowMs + 60_000;
    });
    if (inWindow.length === 0) {
      windows[days] = null;
      continue;
    }
    const wPrices = inWindow.map((point) => point.price);
    const wFirst = wPrices[0];
    windows[days] = {
      days,
      pointsCount: inWindow.length,
      minPrice: Math.min(...wPrices),
      maxPrice: Math.max(...wPrices),
      averagePrice: wPrices.reduce((sum, p) => sum + p, 0) / wPrices.length,
      medianPrice: computeMedian(wPrices),
      changePct: wFirst > 0 ? ((currentPrice - wFirst) / wFirst) * 100 : null,
    };
  }

  return {
    currentPrice,
    minPrice,
    maxPrice,
    averagePrice,
    medianPrice,
    variationPercent,
    trend: computeTrend(prices),
    pointsCount: sortedHistory.length,
    isSufficient: sortedHistory.length >= 14,
    firstRecordedAt: sortedHistory[0].recordedAt,
    lastUpdatedAt: sortedHistory[sortedHistory.length - 1].recordedAt,
    windows,
  };
}
