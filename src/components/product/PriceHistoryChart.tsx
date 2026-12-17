"use client";

import { useMemo, useState } from "react";
import { formatCurrencyARS, formatDate } from "@/lib/utils";
import type {
  PriceHistoryPoint,
  PriceHistoryRangeDays,
  PriceHistoryStats,
  PriceHistoryWindowDays,
  PriceTrend,
} from "@/services/priceHistoryService";
import {
  calculatePriceHistoryStats,
  getPriceHistoryForRange,
  groupHistoryByStore,
} from "@/services/priceHistoryService";

type PriceHistoryChartProps = {
  currentPrice: number;
  history: PriceHistoryPoint[];
  storeHistory?: PriceHistoryPoint[];
  historyStatus?: "ready" | "empty" | "error";
  initialStats: PriceHistoryStats;
};

type ChartPoint = PriceHistoryPoint & {
  label: string;
};

const ranges: Array<{ label: string; value: PriceHistoryRangeDays }> = [
  { label: "7d", value: 7 },
  { label: "30d", value: 30 },
  { label: "90d", value: 90 },
  { label: "180d", value: 180 },
  { label: "1 año", value: 365 },
  { label: "Todo", value: "all" },
];

const windowLabels: Array<{ days: PriceHistoryWindowDays; label: string }> = [
  { days: 7, label: "7 días" },
  { days: 30, label: "30 días" },
  { days: 90, label: "90 días" },
  { days: 180, label: "180 días" },
  { days: 365, label: "365 días" },
];

const trendBadge: Record<PriceTrend, { label: string; className: string }> = {
  down: { label: "Tendencia a la baja", className: "border-emerald-200 bg-emerald-50 text-emerald-800" },
  up: { label: "Tendencia al alza", className: "border-rose-200 bg-rose-50 text-rose-800" },
  stable: { label: "Precio estable", className: "border-blue-200 bg-blue-50 text-blue-800" },
  insufficient_data: { label: "Pocos datos para tendencia", className: "border-slate-200 bg-slate-100 text-slate-600" },
};

function formatPercent(value: number | null) {
  if (value === null) {
    return "Sin datos";
  }

  const sign = value > 0 ? "+" : "";

  return `${sign}${value.toFixed(1)}%`;
}

function createChartGeometry(history: ChartPoint[]) {
  if (history.length === 0) {
    return {
      areaPoints: "",
      linePoints: "",
    };
  }

  const prices = history.map((point) => point.price);
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const range = maxPrice - minPrice || 1;
  const points = history.map((point, index) => {
    const x = history.length === 1 ? 50 : (index / (history.length - 1)) * 100;
    const y = 88 - ((point.price - minPrice) / range) * 72;

    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });

  return {
    areaPoints: `0,100 ${points.join(" ")} 100,100`,
    linePoints: points.join(" "),
  };
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-normal text-slate-500">
        {label}
      </p>
      <p className="mt-2 text-xl font-semibold text-slate-950">{value}</p>
    </div>
  );
}

export function PriceHistoryChart({
  currentPrice,
  history,
  storeHistory,
  historyStatus = history.length > 0 ? "ready" : "empty",
  initialStats,
}: PriceHistoryChartProps) {
  const [rangeDays, setRangeDays] = useState<PriceHistoryRangeDays>(30);
  const [selectedStore, setSelectedStore] = useState<string>("all");

  const storeSeries = useMemo(
    () => groupHistoryByStore(storeHistory ?? history),
    [history, storeHistory],
  );
  const activeSeries = useMemo(() => {
    if (selectedStore === "all") return history;
    return storeSeries.find((s) => s.storeSlug === selectedStore)?.points ?? history;
  }, [history, selectedStore, storeSeries]);

  const rangeHistory = useMemo(
    () => getPriceHistoryForRange(activeSeries, rangeDays),
    [activeSeries, rangeDays],
  );
  const stats = useMemo(() => {
    if (rangeHistory.length === 0) return initialStats;
    const computed = calculatePriceHistoryStats(rangeHistory, currentPrice);
    return { ...computed, isSufficient: rangeHistory.length >= 7 };
  }, [currentPrice, initialStats, rangeHistory]);
  const windowStats = initialStats.windows;
  const chartData: ChartPoint[] = useMemo(
    () =>
      rangeHistory.map((point) => ({
        ...point,
        label: formatDate(point.recordedAt),
      })),
    [rangeHistory],
  );
  const chartGeometry = useMemo(
    () => createChartGeometry(chartData),
    [chartData],
  );
  const hasRealPoints = historyStatus !== "error" && stats.pointsCount > 0;
  const hasChartableSeries = hasRealPoints && chartData.length >= 7;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-sm font-semibold uppercase tracking-normal text-blue-700">
            Evolución del precio
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h2 className="text-2xl font-semibold text-slate-950">
              Historial de precio
            </h2>
            {hasRealPoints ? (
              <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${trendBadge[stats.trend].className}`}>
                {trendBadge[stats.trend].label}
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {selectedStore === "all"
              ? "Precio mínimo diario registrado."
              : `Serie diaria registrada en ${storeSeries.find((s) => s.storeSlug === selectedStore)?.storeName ?? selectedStore}.`}
          </p>
        </div>

        <div className="flex flex-col items-stretch gap-2 sm:items-end">
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1 sm:grid-cols-6">
            {ranges.map((range) => {
              const countInRange = getPriceHistoryForRange(activeSeries, range.value).length;
              const disabled = activeSeries.length > 0 && countInRange === 0;
              return (
                <button
                  className={`h-9 rounded-md px-2.5 text-xs font-semibold transition sm:text-sm ${
                    rangeDays === range.value
                      ? "bg-blue-600 text-white shadow-sm"
                      : disabled
                        ? "cursor-not-allowed text-slate-400"
                        : "text-slate-600 hover:bg-white hover:text-slate-950"
                  }`}
                  disabled={disabled}
                  key={range.value}
                  onClick={() => setRangeDays(range.value)}
                  type="button"
                >
                  {range.label}
                </button>
              );
            })}
          </div>
          {storeSeries.length >= 2 ? (
            <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
              <span>Tienda:</span>
              <select
                className="h-9 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800"
                onChange={(event) => setSelectedStore(event.target.value)}
                value={selectedStore}
              >
                <option value="all">Todas (mínimo diario)</option>
                {storeSeries.map((series) => (
                  <option key={series.storeSlug} value={series.storeSlug}>
                    {series.storeName} ({series.points.length})
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="Mínimo"
          value={hasRealPoints ? formatCurrencyARS(stats.minPrice) : "Sin datos"}
        />
        <StatCard
          label="Máximo"
          value={hasRealPoints ? formatCurrencyARS(stats.maxPrice) : "Sin datos"}
        />
        <StatCard
          label="Promedio"
          value={hasRealPoints ? formatCurrencyARS(stats.averagePrice) : "Sin datos"}
        />
        <StatCard
          label="Mediana"
          value={hasRealPoints ? formatCurrencyARS(stats.medianPrice) : "Sin datos"}
        />
        <StatCard
          label="Variación"
          value={hasRealPoints ? formatPercent(stats.variationPercent) : "Sin datos"}
        />
      </div>

      {historyStatus === "error" ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-5 text-sm leading-6 text-amber-950">
          No pudimos leer el historial de precios en este momento por un fallo temporal de lectura.
        </div>
      ) : hasChartableSeries ? (
        <div className="h-80 w-full rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>{formatCurrencyARS(stats.maxPrice)}</span>
              <span>{formatCurrencyARS(stats.minPrice)}</span>
            </div>
            <div className="relative mt-3 min-h-0 flex-1 overflow-hidden rounded-lg bg-slate-50">
              <svg
                aria-label="Gráfico de historial de precio"
                className="h-full w-full"
                preserveAspectRatio="none"
                role="img"
                viewBox="0 0 100 100"
              >
                <defs>
                  <linearGradient id="priceHistoryFill" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity="0.28" />
                    <stop offset="95%" stopColor="#10b981" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <line stroke="#e2e8f0" strokeWidth="0.5" x1="0" x2="100" y1="25" y2="25" />
                <line stroke="#e2e8f0" strokeWidth="0.5" x1="0" x2="100" y1="50" y2="50" />
                <line stroke="#e2e8f0" strokeWidth="0.5" x1="0" x2="100" y1="75" y2="75" />
                <polygon fill="url(#priceHistoryFill)" points={chartGeometry.areaPoints} />
                <polyline
                  fill="none"
                  points={chartGeometry.linePoints}
                  stroke="#059669"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.8"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            </div>
            <div className="mt-3 flex items-center justify-between text-xs font-medium text-slate-500">
              <span>{chartData[0]?.label}</span>
              <span>{chartData[chartData.length - 1]?.label}</span>
            </div>
          </div>
        </div>
      ) : hasRealPoints ? (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-5 text-sm leading-6 text-slate-700">
          <p className="font-semibold text-slate-900">
            Serie en construcción ({stats.pointsCount} captura
            {stats.pointsCount === 1 ? "" : "s"} real{stats.pointsCount === 1 ? "" : "es"})
          </p>
          <p className="mt-1 text-slate-600">
            Necesitamos al menos 7 días con capturas reales para graficar la tendencia.
          </p>
          <ul className="mt-3 space-y-1 text-xs text-slate-600">
            {chartData.map((point) => (
              <li className="flex items-center justify-between" key={point.recordedAt}>
                <span>{point.label}</span>
                <span className="font-semibold text-slate-900">
                  {formatCurrencyARS(point.price)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-5 text-sm leading-6 text-slate-600">
          Todavía no hay datos históricos registrados para este producto. Guardaremos las próximas capturas diarias.
        </div>
      )}

      {hasRealPoints && windowStats && Object.values(windowStats).some(Boolean) ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {windowLabels.map(({ days, label }) => {
            const win = windowStats[days];
            return (
              <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs" key={days}>
                <p className="font-semibold text-slate-500">{label}</p>
                {win ? (
                  <>
                    <p className="mt-1 font-semibold text-slate-900">
                      {formatPercent(win.changePct)}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Med {formatCurrencyARS(win.medianPrice)} · {win.pointsCount}d
                    </p>
                  </>
                ) : (
                  <p className="mt-1 text-slate-400">Sin datos</p>
                )}
              </div>
            );
          })}
        </div>
      ) : null}

      <p className="text-sm text-slate-500">
        {historyStatus === "error"
          ? "Último dato histórico: no disponible por error de lectura."
          : stats.lastUpdatedAt
            ? `Último dato disponible: ${formatDate(stats.lastUpdatedAt)}`
            : "Sin capturas históricas registradas todavía."}
      </p>
    </div>
  );
}
