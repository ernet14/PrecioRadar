import type { Metadata } from "next";
import { Container } from "@/components/layout/Container";
import { Card } from "@/components/ui/Card";
import {
  getEngineTelemetry,
  getMonitorData,
  type EngineTelemetry,
  type MonitorEvent,
  type MonitorJob,
} from "@/services/monitorService";
import { computePriceIndex, type PriceIndexResult } from "@/services/priceIndexService";
import {
  formatDollarSourceLabel,
  formatDollarSourceShort,
} from "@/services/bnaDollarService";
import {
  computeBnaDataRadar,
  listDataRadarSnapshots,
  type DataRadarResult,
  type DataRadarSnapshotSummary,
} from "@/services/dataRadarService";
import {
  getLatestPhase3ReadinessReport,
  type LatestPhase3ReadinessReport,
} from "@/services/phaseReadinessService";
import type { PassThroughLagResult } from "@/services/passThroughService";
import { LiveMonitorControls } from "./LiveMonitorControls";

export const metadata: Metadata = { title: "Monitor del bot", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";
export const revalidate = 0;

const timeFormatter = new Intl.DateTimeFormat("es-AR", {
  timeZone: "America/Argentina/Buenos_Aires",
  day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

const shortArtFormatter = new Intl.DateTimeFormat("es-AR", {
  timeZone: "America/Argentina/Buenos_Aires",
  day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
});

function fmtShort(date: Date | null) {
  return date ? `${shortArtFormatter.format(date)} ART` : "—";
}

function fmt(date: Date | null) {
  return date ? timeFormatter.format(date) : "—";
}

function fmtDuration(ms: number | null) {
  if (ms === null) return "—";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function StatTile({ label, value, tone = "neutral", hint }: { label: string; value: string; tone?: "neutral" | "good" | "warn" | "bad"; hint?: string }) {
  const toneClass =
    tone === "good"
      ? "text-emerald-700"
      : tone === "bad"
        ? "text-rose-700"
        : tone === "warn"
          ? "text-amber-700"
          : "text-slate-950";
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-2 text-2xl font-bold tracking-tight ${toneClass}`}>{value}</p>
      {hint ? <p className="mt-1 text-[11px] text-slate-500">{hint}</p> : null}
    </div>
  );
}

function JobLine({ job }: { job: MonitorJob }) {
  const tone =
    job.status === "completed" ? "text-emerald-700" :
    job.status === "running" || job.status === "pending" ? "text-blue-700" :
    job.errors > 0 ? "text-rose-700" : "text-slate-700";
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
      <span className="font-mono text-slate-500">{fmt(job.startedAt)}</span>
      <span className={`font-semibold ${tone}`}>{job.provider} · {job.action} · {job.status}</span>
      <span className="font-mono text-slate-600">
        proc {job.processed} · upd {job.updated} · err {job.errors} · out {job.outliers} · {fmtDuration(job.durationMs)}
      </span>
    </div>
  );
}

function EventLine({ event }: { event: MonitorEvent }) {
  const isOutlier = event.action === "cron.outlierDetected";
  return (
    <li className="py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-slate-800">
          {event.storeName ?? event.provider} · {event.action}
        </span>
        <span className={`rounded-full px-2 py-0.5 font-semibold ${isOutlier ? "bg-amber-50 text-amber-700" : "bg-rose-50 text-rose-700"}`}>
          {isOutlier ? "outlier" : event.status}
        </span>
      </div>
      {event.errorMessage ? (
        <p className="mt-1 break-words font-mono text-[11px] text-slate-500">{event.errorMessage}</p>
      ) : null}
      <p className="mt-0.5 font-mono text-[11px] text-slate-400">{fmt(event.createdAt)}</p>
    </li>
  );
}

const REPORT_TONE: Record<string, string> = {
  ok: "border-emerald-200 bg-emerald-50 text-emerald-800",
  warn: "border-amber-200 bg-amber-50 text-amber-800",
  fail: "border-rose-200 bg-rose-50 text-rose-800",
  critical: "border-rose-300 bg-rose-100 text-rose-900",
};

function PriceIndexCard({ index }: { index: PriceIndexResult }) {
  const mature = index.days >= 30;
  const changeTone =
    index.totalChangePct === null ? "text-slate-950" :
    index.totalChangePct > 0 ? "text-rose-700" : "text-emerald-700";
  const max = Math.max(...index.points.map((p) => p.index), 100);
  const min = Math.min(...index.points.map((p) => p.index), 100);
  const span = max - min || 1;

  return (
    <Card className="border-slate-200 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-950">
          Índice de precios (Fase 3 · capa de datos)
        </h2>
        <span className="rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-800">
          {mature ? "serie activa" : "construyendo serie"}
        </span>
      </div>
      <p className="mt-1 text-xs text-slate-500">
        Índice encadenado (Jevons) sobre la mediana diaria de precios reales. Base 100 en {index.baseDate ?? "—"}.
        Gana sentido con ~30+ días de historia.
      </p>

      {index.points.length > 0 ? (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Índice actual</p>
              <p className="mt-2 text-2xl font-bold tracking-tight text-slate-950">{index.latestIndex}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Variación acumulada</p>
              <p className={`mt-2 text-2xl font-bold tracking-tight ${changeTone}`}>
                {index.totalChangePct !== null ? `${index.totalChangePct > 0 ? "+" : ""}${index.totalChangePct}%` : "—"}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Cobertura</p>
              <p className="mt-2 text-2xl font-bold tracking-tight text-slate-950">
                {index.days} d · {index.productsTracked} prod
              </p>
            </div>
          </div>

          <div className="mt-4 flex items-end gap-1" style={{ height: 64 }}>
            {index.points.map((point) => (
              <div className="flex flex-1 flex-col items-center gap-1" key={point.date} title={`${point.date}: ${point.index} (n=${point.sampleSize})`}>
                <div
                  className="w-full rounded-t bg-blue-500/70"
                  style={{ height: `${8 + ((point.index - min) / span) * 48}px` }}
                />
                <span className="text-[10px] text-slate-400">{point.date.slice(5)}</span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="mt-3 rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
          Sin datos de precios reales todavía para el índice.
        </p>
      )}
    </Card>
  );
}

function fmtSigned(value: number | null, suffix = "") {
  if (value === null) return "—";
  return `${value > 0 ? "+" : ""}${value}${suffix}`;
}

function fmtCompactDate(date: string | null) {
  if (!date) return "—";
  const [, month, day] = date.split("-");
  return `${day}/${month}`;
}

function RadarLagLine({ lag }: { lag: PassThroughLagResult }) {
  const betaTone =
    lag.beta === null ? "text-slate-500" :
    lag.beta > 0 ? "text-rose-700" : "text-emerald-700";

  return (
    <div className="grid grid-cols-[56px_1fr_1fr_1fr] gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
      <span className="font-semibold text-slate-700">lag {lag.lagDays}d</span>
      <span className="text-slate-600">n={lag.matchedDays}</span>
      <span className={betaTone}>beta {fmtSigned(lag.beta)}</span>
      <span className="text-slate-500">corr {fmtSigned(lag.correlation)}</span>
    </div>
  );
}

const SNAPSHOT_STATUS_TONE: Record<string, string> = {
  insufficient_data: "border-amber-200 bg-amber-50 text-amber-800",
  no_price_history: "border-slate-200 bg-slate-50 text-slate-600",
  no_radar: "border-slate-200 bg-slate-50 text-slate-600",
  ready: "border-emerald-200 bg-emerald-50 text-emerald-800",
};

function fmtTrendValue(value: number, fractionDigits = 2) {
  return value.toLocaleString("es-AR", { maximumFractionDigits: fractionDigits });
}

function TrendMiniChart({
  color,
  fractionDigits = 2,
  getValue,
  includeZero = false,
  snapshots,
  title,
}: {
  color: string;
  fractionDigits?: number;
  getValue: (snapshot: DataRadarSnapshotSummary) => number | null;
  includeZero?: boolean;
  snapshots: DataRadarSnapshotSummary[];
  title: string;
}) {
  const points = snapshots
    .map((snapshot) => ({ date: snapshot.snapshotDate, value: getValue(snapshot) }))
    .filter((point): point is { date: string; value: number } => point.value !== null);

  if (points.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-xs text-slate-500">
        Sin datos para {title.toLowerCase()}.
      </div>
    );
  }

  const width = 520;
  const height = 160;
  const padding = { bottom: 28, left: 46, right: 14, top: 14 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const values = points.map((point) => point.value);
  const rawMin = Math.min(...values, ...(includeZero ? [0] : []));
  const rawMax = Math.max(...values, ...(includeZero ? [0] : []));
  const rawSpan = rawMax - rawMin;
  const pad = rawSpan === 0 ? Math.max(Math.abs(rawMax) * 0.05, 1) : rawSpan * 0.12;
  const min = rawMin - pad;
  const max = rawMax + pad;
  const span = max - min || 1;
  const xFor = (index: number) => padding.left + (points.length === 1 ? chartWidth / 2 : (index / (points.length - 1)) * chartWidth);
  const yFor = (value: number) => padding.top + ((max - value) / span) * chartHeight;
  const path = points.map((point, index) => `${index === 0 ? "M" : "L"} ${xFor(index).toFixed(1)} ${yFor(point.value).toFixed(1)}`).join(" ");
  const first = points[0];
  const latest = points.at(-1)!;
  const zeroY = includeZero && min <= 0 && max >= 0 ? yFor(0) : null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
          <p className="mt-1 font-mono text-xl font-bold text-slate-950">
            {fmtTrendValue(latest.value, fractionDigits)}
          </p>
        </div>
        <p className="text-right font-mono text-[11px] leading-5 text-slate-500">
          {fmtCompactDate(first.date)} → {fmtCompactDate(latest.date)}
        </p>
      </div>
      <svg className="mt-3 h-44 w-full overflow-visible" role="img" viewBox={`0 0 ${width} ${height}`}>
        <title>{`${title} scope total`}</title>
        {[0, 0.5, 1].map((tick) => {
          const y = padding.top + tick * chartHeight;
          const label = fmtTrendValue(max - tick * span, fractionDigits);
          return (
            <g key={tick}>
              <line x1={padding.left} x2={width - padding.right} y1={y} y2={y} stroke="#e2e8f0" strokeDasharray="3 4" />
              <text fill="#64748b" fontSize="10" x="0" y={y + 3}>{label}</text>
            </g>
          );
        })}
        {zeroY !== null ? (
          <line x1={padding.left} x2={width - padding.right} y1={zeroY} y2={zeroY} stroke="#94a3b8" strokeDasharray="2 3" />
        ) : null}
        <path d={path} fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" />
        {points.map((point, index) => (
          <circle cx={xFor(index)} cy={yFor(point.value)} fill="white" key={point.date} r="3" stroke={color} strokeWidth="2">
            <title>{`${point.date}: ${fmtTrendValue(point.value, fractionDigits)}`}</title>
          </circle>
        ))}
        {points.map((point, index) => (
          <text fill="#94a3b8" fontSize="10" key={`${point.date}-label`} textAnchor="middle" x={xFor(index)} y={height - 8}>
            {point.date.slice(5)}
          </text>
        ))}
      </svg>
    </div>
  );
}

function DataRadarTotalTrendCard({ snapshots }: { snapshots: DataRadarSnapshotSummary[] }) {
  const totalSnapshots = snapshots
    .filter((snapshot) => snapshot.scope === "total")
    .sort((a, b) => a.snapshotDate.localeCompare(b.snapshotDate));
  const latest = totalSnapshots.at(-1);

  return (
    <Card className="border-slate-200 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-950">Tendencia scope total</h2>
          <p className="mt-1 text-xs text-slate-500">
            Evolución diaria guardada por el cron: índice total y beta lag 0 contra dólar oficial venta (BNA o respaldo).
          </p>
        </div>
        <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700">
          {latest ? `${totalSnapshots.length} puntos · ${fmtCompactDate(latest.snapshotDate)}` : "sin datos"}
        </span>
      </div>

      {totalSnapshots.length > 0 ? (
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <TrendMiniChart
            color="#2563eb"
            getValue={(snapshot) => snapshot.priceLatestIndex}
            snapshots={totalSnapshots}
            title="Índice total"
          />
          <TrendMiniChart
            color="#e11d48"
            fractionDigits={4}
            getValue={(snapshot) => snapshot.betaLag0}
            includeZero
            snapshots={totalSnapshots}
            title="Beta lag 0"
          />
        </div>
      ) : (
        <p className="mt-3 rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
          Todavía no hay snapshots para el scope total.
        </p>
      )}
    </Card>
  );
}

function DataRadarSnapshotsCard({ snapshots }: { snapshots: DataRadarSnapshotSummary[] }) {
  const latestDate = snapshots[0]?.snapshotDate ?? null;
  const latestCount = latestDate ? snapshots.filter((snapshot) => snapshot.snapshotDate === latestDate).length : 0;

  return (
    <Card className="border-slate-200 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-950">Historial radar dólar</h2>
          <p className="mt-1 text-xs text-slate-500">
            Snapshots guardados por el cron interno (BNA venta o respaldo dólar oficial); uso interno hasta 30+ días.
          </p>
        </div>
        <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700">
          {latestDate ? `${fmtCompactDate(latestDate)} · ${latestCount} scopes` : "sin snapshots"}
        </span>
      </div>

      {snapshots.length > 0 ? (
        <div className="mt-4 overflow-x-auto">
          <table className="min-w-[920px] w-full border-separate border-spacing-0 text-left text-xs">
            <thead>
              <tr className="text-slate-500">
                <th className="border-b border-slate-200 px-3 py-2 font-semibold">Fecha</th>
                <th className="border-b border-slate-200 px-3 py-2 font-semibold">Scope</th>
                <th className="border-b border-slate-200 px-3 py-2 font-semibold">Estado</th>
                <th className="border-b border-slate-200 px-3 py-2 font-semibold">Índice</th>
                <th className="border-b border-slate-200 px-3 py-2 font-semibold">Var.</th>
                <th className="border-b border-slate-200 px-3 py-2 font-semibold">Beta 0d</th>
                <th className="border-b border-slate-200 px-3 py-2 font-semibold">Corr 0d</th>
                <th className="border-b border-slate-200 px-3 py-2 font-semibold">Cobertura</th>
                <th className="border-b border-slate-200 px-3 py-2 font-semibold">FX</th>
              </tr>
            </thead>
            <tbody>
              {snapshots.map((snapshot) => (
                <tr className="odd:bg-white even:bg-slate-50/70" key={`${snapshot.source}-${snapshot.scope}-${snapshot.snapshotDate}`}>
                  <td className="border-b border-slate-100 px-3 py-2 font-mono text-slate-600">
                    {fmtCompactDate(snapshot.snapshotDate)}
                  </td>
                  <td className="border-b border-slate-100 px-3 py-2 font-semibold text-slate-800">
                    {snapshot.scope}
                  </td>
                  <td className="border-b border-slate-100 px-3 py-2">
                    <span className={`rounded-full border px-2 py-0.5 font-semibold ${SNAPSHOT_STATUS_TONE[snapshot.status] ?? SNAPSHOT_STATUS_TONE.no_radar}`}>
                      {snapshot.status}
                    </span>
                  </td>
                  <td className="border-b border-slate-100 px-3 py-2 text-slate-700">
                    {snapshot.priceLatestIndex ?? "—"}
                  </td>
                  <td className="border-b border-slate-100 px-3 py-2 text-slate-700">
                    {fmtSigned(snapshot.priceTotalChangePct, "%")}
                  </td>
                  <td className="border-b border-slate-100 px-3 py-2 text-slate-700">
                    {fmtSigned(snapshot.betaLag0)}
                  </td>
                  <td className="border-b border-slate-100 px-3 py-2 text-slate-700">
                    {fmtSigned(snapshot.correlationLag0)}
                  </td>
                  <td className="border-b border-slate-100 px-3 py-2 text-slate-700">
                    {snapshot.priceDays} d · {snapshot.productsTracked} prod
                  </td>
                  <td className="border-b border-slate-100 px-3 py-2 text-slate-700">
                    {snapshot.fxRates} cot. {snapshot.fxCarried > 0 ? `· cf ${snapshot.fxCarried}` : ""}
                    {snapshot.fxRates > 0 ? ` · ${formatDollarSourceShort(snapshot.source)}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="mt-3 rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
          Todavía no hay snapshots del radar guardados.
        </p>
      )}
    </Card>
  );
}

const READINESS_TONE: Record<string, string> = {
  building: "border-amber-200 bg-amber-50 text-amber-800",
  no_data: "border-slate-200 bg-slate-50 text-slate-600",
  partial: "border-blue-200 bg-blue-50 text-blue-800",
  ready: "border-emerald-200 bg-emerald-50 text-emerald-800",
};

function Phase3ReadinessCard({ readiness }: { readiness: LatestPhase3ReadinessReport | null }) {
  const report = readiness?.report;
  const total = report?.scopes.find((scope) => scope.label === "total");

  return (
    <Card className="border-slate-200 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-950">Semáforo Fase 3</h2>
          <p className="mt-1 text-xs text-slate-500">
            Gate automático para decidir cuándo publicar índice/radar sin señal inmadura.
          </p>
        </div>
        <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${READINESS_TONE[report?.status ?? "no_data"] ?? READINESS_TONE.no_data}`}>
          {report?.status ?? "sin datos"}
        </span>
      </div>

      {report ? (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-4">
            <StatTile
              label="Serie total"
              value={total ? `${total.days}/30 d` : "—"}
              tone={total?.publicable ? "good" : "warn"}
            />
            <StatTile
              label="Sample total"
              value={total ? String(total.latestSample) : "—"}
              tone={(total?.latestSample ?? 0) >= 20 ? "good" : "warn"}
            />
            <StatTile
              label="Comparables"
              value={`${report.comparableRate}%`}
              tone={report.comparableRate >= 45 ? "good" : "warn"}
            />
            <StatTile
              label="Long-tail"
              value={String(report.brandCategoryPages)}
              tone={report.brandCategoryPages >= 10 ? "good" : "neutral"}
            />
          </div>

          <div className="mt-4 overflow-x-auto">
            <table className="min-w-[760px] w-full border-separate border-spacing-0 text-left text-xs">
              <thead>
                <tr className="text-slate-500">
                  <th className="border-b border-slate-200 px-3 py-2 font-semibold">Scope</th>
                  <th className="border-b border-slate-200 px-3 py-2 font-semibold">Estado</th>
                  <th className="border-b border-slate-200 px-3 py-2 font-semibold">Días</th>
                  <th className="border-b border-slate-200 px-3 py-2 font-semibold">Productos</th>
                  <th className="border-b border-slate-200 px-3 py-2 font-semibold">Sample</th>
                  <th className="border-b border-slate-200 px-3 py-2 font-semibold">Falta</th>
                </tr>
              </thead>
              <tbody>
                {report.scopes.map((scope) => (
                  <tr className="odd:bg-white even:bg-slate-50/70" key={scope.label}>
                    <td className="border-b border-slate-100 px-3 py-2 font-semibold text-slate-800">
                      {scope.label}
                    </td>
                    <td className="border-b border-slate-100 px-3 py-2">
                      <span className={`rounded-full border px-2 py-0.5 font-semibold ${READINESS_TONE[scope.status] ?? READINESS_TONE.no_data}`}>
                        {scope.status}
                      </span>
                    </td>
                    <td className="border-b border-slate-100 px-3 py-2 text-slate-700">{scope.days}</td>
                    <td className="border-b border-slate-100 px-3 py-2 text-slate-700">{scope.productsTracked}</td>
                    <td className="border-b border-slate-100 px-3 py-2 text-slate-700">{scope.latestSample}</td>
                    <td className="border-b border-slate-100 px-3 py-2 text-slate-500">
                      {scope.missing.length > 0 ? scope.missing.join(", ") : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Próximas acciones</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-5 text-slate-600">
              {report.nextActions.map((action) => (
                <li key={action}>{action}</li>
              ))}
            </ul>
            <p className="mt-3 text-[11px] text-slate-400">
              Última medición: {readiness ? fmt(readiness.createdAt) : "—"}
            </p>
          </div>
        </>
      ) : (
        <p className="mt-3 rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
          Todavía no hay semáforo persistido. Se genera con el cron del radar o con `/api/internal/phase-readiness`.
        </p>
      )}
    </Card>
  );
}

function BnaRadarCard({ radar }: { radar: DataRadarResult | null }) {
  if (!radar) {
    return (
      <Card className="border-slate-200 p-5">
        <h2 className="text-base font-semibold text-slate-950">Radar dólar interno</h2>
        <p className="mt-2 rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
          Sin índice suficiente para cruzar contra Banco Nación.
        </p>
      </Card>
    );
  }

  const primary = radar.passThrough.lags.find((lag) => lag.lagDays === 0) ?? radar.passThrough.lags[0];

  return (
    <Card className="border-slate-200 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-950">Radar dólar interno</h2>
        <span className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
          no público
        </span>
      </div>
      <p className="mt-1 text-xs text-slate-500">
        Fuente: {formatDollarSourceLabel(radar.fx.actualSource ?? radar.source)}. Serie {radar.from}..{radar.to}; {radar.fx.rates.length} cotizaciones.
        {radar.fx.carried > 0 ? ` ${radar.fx.carried} día(s) completado(s) por carry-forward.` : ""}
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <StatTile label="Precio vs FX (lag 0)" value={fmtSigned(primary?.beta ?? null)} tone="neutral" />
        <StatTile label="Cambio precio" value={fmtSigned(primary?.priceChangePct ?? null, "%")} tone="neutral" />
        <StatTile label={radar.source === "bna" ? "Cambio BNA" : "Cambio dólar oficial"} value={fmtSigned(primary?.fxChangePct ?? null, "%")} tone="neutral" />
      </div>
      <div className="mt-4 space-y-2">
        {radar.passThrough.lags.map((lag) => (
          <RadarLagLine key={lag.lagDays} lag={lag} />
        ))}
      </div>
      <p className="mt-3 text-xs leading-5 text-slate-500">
        Con menos de 30 días de índice, esto es solo señal operativa: no usar como conclusión pública.
      </p>
    </Card>
  );
}

function fmtBytes(bytes: number | null) {
  if (bytes === null || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const OVERALL_TONE: Record<EngineTelemetry["overallStatus"], { label: string; cls: string }> = {
  ok: { label: "Operativo", cls: "border-emerald-200 bg-emerald-50 text-emerald-800" },
  degraded: { label: "Degradado", cls: "border-amber-200 bg-amber-50 text-amber-800" },
  stopped: { label: "Detenido / sin avance", cls: "border-rose-300 bg-rose-100 text-rose-900" },
};

const AUTO_HEALTH_TONE: Record<string, string> = {
  ok: "border-emerald-200 bg-emerald-50 text-emerald-800",
  warn: "border-amber-200 bg-amber-50 text-amber-800",
  fail: "border-rose-300 bg-rose-100 text-rose-900",
  unknown: "border-slate-200 bg-slate-100 text-slate-600",
};

function AutomationsOverviewSection({ telemetry }: { telemetry: EngineTelemetry }) {
  const badge = OVERALL_TONE[telemetry.overallStatus];
  const { alertsTelemetry, pushTelemetry, emailTelemetry, dueByTier } = telemetry;
  const nextRefresh = telemetry.automations.find((a) => a.id === "refresh-prices")?.nextRunAt ?? null;
  const emailReady = emailTelemetry.resendConfigured && emailTelemetry.fromConfigured;

  return (
    <Card className="border-slate-200 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-950">
            Automatizaciones, alertas y canales de aviso
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Horarios en hora argentina (ART). Detecta automáticamente procesos detenidos o sin avance real.
          </p>
        </div>
        <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${badge.cls}`}>
          Estado general: {badge.label}
        </span>
      </div>

      {telemetry.automationAlerts.length > 0 ? (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900"
        >
          <p className="font-semibold">Alertas detectadas ({telemetry.automationAlerts.length}):</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {telemetry.automationAlerts.map((msg) => (
              <li key={msg}>{msg}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Última actualización exitosa"
          value={fmtShort(telemetry.refreshLastSuccessAt)}
          hint={`Última captura: ${fmtShort(telemetry.lastCaptureAt)}`}
          tone={telemetry.refreshLastSuccessAt ? "good" : "bad"}
        />
        <StatTile
          label="Próxima ejecución prevista"
          value={fmtShort(nextRefresh)}
          hint="refresh-prices (GitHub Actions :23 UTC)"
        />
        <StatTile
          label="Productos actualizados (24h)"
          value={telemetry.distinctProductsUpdated24h.toLocaleString("es-AR")}
          hint={`${telemetry.offersUpdated24h.toLocaleString("es-AR")} ofertas · ${telemetry.captures24h.toLocaleString("es-AR")} capturas`}
          tone={telemetry.distinctProductsUpdated24h > 0 ? "good" : "warn"}
        />
        <StatTile
          label="Ofertas pendientes / atrasadas"
          value={dueByTier.totalDue.toLocaleString("es-AR")}
          hint={`+7d: ${dueByTier.starved7d.toLocaleString("es-AR")} (~${dueByTier.estimatedCatchUpHours} h est.) · 72h: ${dueByTier.longtail.toLocaleString("es-AR")} · seg: ${dueByTier.watchedDue}`}
          tone={dueByTier.starved7d >= 100 ? "warn" : "good"}
        />
        <StatTile
          label="Alertas (24h)"
          value={`${alertsTelemetry.evaluated24h} / ${alertsTelemetry.triggered24h} / ${alertsTelemetry.notifications24h}`}
          hint={`eval / disp / internas · ${alertsTelemetry.active} act, ${alertsTelemetry.paused} paus, ${alertsTelemetry.pendingRetries} reint.`}
          tone={alertsTelemetry.triggered24h > 0 ? "good" : "neutral"}
        />
        <StatTile
          label="Correos Resend (24h)"
          value={`${alertsTelemetry.emailSent24h} ok · ${alertsTelemetry.emailFailed24h} err`}
          hint={emailReady ? `Configurado · ${alertsTelemetry.emailSkipped24h} omit.` : "Falta RESEND_API_KEY o FROM"}
          tone={alertsTelemetry.emailFailed24h > 0 || !emailReady ? "warn" : "good"}
        />
        <StatTile
          label="Notificaciones Push"
          value={pushTelemetry.configured ? `${pushTelemetry.subscriptionsLinked} activas` : "Sin VAPID"}
          hint={`24h: ${alertsTelemetry.pushSent24h} ok · ${alertsTelemetry.pushFailed24h} err · usuarios activos (${pushTelemetry.subscriptionsTotal} total)`}
          tone={!pushTelemetry.configured || alertsTelemetry.pushFailed24h > 0 ? "warn" : "good"}
        />
        <StatTile
          label="Tiendas con problemas"
          value={`${telemetry.storesWithErrors24h.length + telemetry.blockedStoresCount}`}
          hint={`${telemetry.storesWithErrors24h.length} con errores 24h · ${telemetry.blockedStoresCount} bloqueadas`}
          tone={telemetry.blockedStoresCount > 0 ? "bad" : telemetry.storesWithErrors24h.length > 0 ? "warn" : "good"}
        />
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="min-w-[780px] w-full border-separate border-spacing-0 text-left text-xs">
          <thead>
            <tr className="text-slate-500">
              <th className="border-b border-slate-200 px-3 py-2 font-semibold">Tarea</th>
              <th className="border-b border-slate-200 px-3 py-2 font-semibold">Plataforma</th>
              <th className="border-b border-slate-200 px-3 py-2 font-semibold">Frecuencia</th>
              <th className="border-b border-slate-200 px-3 py-2 font-semibold">Última ejecución</th>
              <th className="border-b border-slate-200 px-3 py-2 font-semibold">Resultado real</th>
              <th className="border-b border-slate-200 px-3 py-2 font-semibold">Próxima prevista</th>
              <th className="border-b border-slate-200 px-3 py-2 font-semibold">Estado</th>
            </tr>
          </thead>
          <tbody>
            {telemetry.automations.map((row) => (
              <tr className="odd:bg-white even:bg-slate-50/70" key={row.id}>
                <td className="border-b border-slate-100 px-3 py-2 font-semibold text-slate-900">{row.label}</td>
                <td className="border-b border-slate-100 px-3 py-2 text-slate-600">{row.scheduler}</td>
                <td className="border-b border-slate-100 px-3 py-2 text-slate-600">{row.cadence}</td>
                <td className="border-b border-slate-100 px-3 py-2 font-mono text-slate-600">{fmtShort(row.lastRunAt)}</td>
                <td className="border-b border-slate-100 px-3 py-2 text-slate-700">{row.lastSummary}</td>
                <td className="border-b border-slate-100 px-3 py-2 font-mono text-slate-600">{fmtShort(row.nextRunAt)}</td>
                <td className="border-b border-slate-100 px-3 py-2">
                  <span className={`rounded-full border px-2 py-0.5 font-semibold ${AUTO_HEALTH_TONE[row.health]}`}>
                    {row.health}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(telemetry.storesWithErrors24h.length > 0 || telemetry.blockedStores.length > 0) ? (
        <div className="mt-4 grid gap-3 md:grid-cols-2 text-xs">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <h3 className="font-semibold text-slate-800">Proveedores con errores / outliers (24h)</h3>
            {telemetry.storesWithErrors24h.length > 0 ? (
              <ul className="mt-1.5 space-y-1 text-slate-600">
                {telemetry.storesWithErrors24h.map((s) => (
                  <li className="flex justify-between gap-2" key={s.provider}>
                    <span className="font-mono">{s.provider}</span>
                    <span className="font-mono font-semibold text-amber-800">{s.errors}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-slate-500">Ninguno.</p>
            )}
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <h3 className="font-semibold text-slate-800">Tiendas bloqueadas temporalmente</h3>
            {telemetry.blockedStores.length > 0 ? (
              <ul className="mt-1.5 space-y-1 text-slate-600">
                {telemetry.blockedStores.map((s) => (
                  <li className="flex justify-between gap-2" key={s.slug}>
                    <span className="truncate font-mono">{s.slug}</span>
                    <span className="font-mono text-rose-700">hasta {fmtShort(s.blockedUntil)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-slate-500">Ninguna tienda bloqueada.</p>
            )}
          </div>
        </div>
      ) : null}
    </Card>
  );
}

function EngineTelemetrySection({ telemetry }: { telemetry: EngineTelemetry }) {
  const { distribution, storeRegistry, learning, discoveryQueue } = telemetry;
  const totalQueued =
    (discoveryQueue?.byStatus.pending ?? 0) +
    (discoveryQueue?.byStatus.running ?? 0) +
    (discoveryQueue?.byStatus.failed ?? 0);

  return (
    <section className="space-y-4">
      <Card className="border-indigo-200 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-950">
              Motor de búsqueda v2 · Catálogo, tiendas y consumo
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Última captura real: {fmt(telemetry.lastCaptureAt)} · Último job exitoso: {fmt(telemetry.lastSuccessfulJobAt)}
            </p>
          </div>
          <span
            className={`rounded-full border px-3 py-1 text-xs font-semibold ${
              discoveryQueue?.enabled
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-slate-200 bg-slate-100 text-slate-600"
            }`}
          >
            Cola de descubrimiento: {discoveryQueue?.enabled ? "activa" : "desactivada"} ·{" "}
            hoy {discoveryQueue?.executedToday ?? 0}/{discoveryQueue?.dailyBudget ?? 20} tareas ({totalQueued} pendientes)
          </span>
        </div>

        {((telemetry.activeOffers > 0 && telemetry.refreshRuns24h === 0) ||
          telemetry.dueByTier.starved7d >= 100 ||
          (discoveryQueue?.enabled && (discoveryQueue.failedToday ?? 0) > 0 && (discoveryQueue.completedToday ?? 0) === 0)) ? (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900"
          >
            <strong className="font-semibold">Alerta de automatización:</strong>{" "}
            {telemetry.activeOffers > 0 && telemetry.refreshRuns24h === 0
              ? "0 corridas de refresh-prices en las últimas 24 h (verificá GitHub Actions y el secret CRON_SECRET). "
              : null}
            {telemetry.dueByTier.starved7d >= 100
              ? `${telemetry.dueByTier.starved7d} ofertas activas llevan 7+ días sin revisar. `
              : null}
            {discoveryQueue?.enabled && (discoveryQueue.failedToday ?? 0) > 0 && (discoveryQueue.completedToday ?? 0) === 0
              ? `Discovery falló ${discoveryQueue.failedToday} tarea(s) hoy con 0 completadas.`
              : null}
          </div>
        ) : null}

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Productos reales" value={telemetry.realProducts.toLocaleString("es-AR")} />
          <StatTile label="Ofertas activas" value={telemetry.activeOffers.toLocaleString("es-AR")} />
          <StatTile
            label="Altas / capturas (24h)"
            value={`+${telemetry.productsAdded24h} · ${telemetry.captures24h.toLocaleString("es-AR")}`}
            tone={telemetry.captures24h > 0 ? "good" : "warn"}
          />
          <StatTile
            label="Tamaño PostgreSQL"
            value={fmtBytes(telemetry.dbSizeBytes)}
            tone={telemetry.dbSizeBytes && telemetry.dbSizeBytes > 400 * 1024 * 1024 ? "warn" : "neutral"}
          />
          <StatTile
            label="Comparables (≥2 tiendas)"
            value={`${distribution.comparableRate}% (${distribution.twoStores + distribution.threePlusStores})`}
            tone={distribution.comparableRate >= 35 ? "good" : "neutral"}
          />
          <StatTile
            label="1 / 2 / 3+ tiendas"
            value={`${distribution.oneStore} / ${distribution.twoStores} / ${distribution.threePlusStores}`}
          />
          <StatTile
            label="Tiendas en registro"
            value={`${storeRegistry.activeCount} act · ${storeRegistry.partialCount} parc · ${storeRegistry.blockedCount + storeRegistry.robotsBlockedCount} bloq`}
            tone="good"
          />
          <StatTile
            label="Tiendas con error / bloq. DB"
            value={`${telemetry.storesWithErrors24h.length} / ${telemetry.blockedStoresCount}`}
            tone={telemetry.blockedStoresCount > 0 || telemetry.storesWithErrors24h.length > 0 ? "warn" : "good"}
          />
          <StatTile
            label="Ofertas refrescadas (24h)"
            value={`${telemetry.offersUpdated24h.toLocaleString("es-AR")} (${telemetry.refreshRuns24h} corr.)`}
            tone={telemetry.offersUpdated24h > 0 ? "good" : "warn"}
          />
          <StatTile
            label="Vencidas (hot/comp/+7d)"
            value={`${telemetry.dueByTier.hot} / ${telemetry.dueByTier.comparable} / ${telemetry.dueByTier.starved7d}`}
            tone={telemetry.dueByTier.starved7d >= 100 ? "warn" : "neutral"}
          />
          <StatTile
            label="Brave Search API"
            value={
              telemetry.braveSearch.disabled
                ? "desactivado"
                : telemetry.braveSearch.configured && telemetry.braveSearch.dailyLimit > 0
                  ? `activo (${telemetry.braveSearch.dailyLimit}/día)`
                  : telemetry.braveSearch.configured
                    ? "cupo 0/día"
                    : "sin clave"
            }
            tone={telemetry.braveSearch.configured && telemetry.braveSearch.dailyLimit > 0 && !telemetry.braveSearch.disabled ? "good" : "neutral"}
          />
          <StatTile
            label="Actualizadas por cron (24h)"
            value={telemetry.refreshUpdatedSum24h.toLocaleString("es-AR")}
          />
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs">
            <h3 className="font-semibold text-slate-800">Búsquedas sin resultados (30d)</h3>
            {learning && learning.zeroResults.length > 0 ? (
              <ul className="mt-2 space-y-1 text-slate-600">
                {learning.zeroResults.slice(0, 8).map((row) => (
                  <li className="flex items-center justify-between gap-2" key={row.query}>
                    <span className="truncate">{row.query}</span>
                    <span className="font-mono font-semibold text-slate-800">{row.count}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-slate-500">Sin registros todavía.</p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs">
            <h3 className="font-semibold text-slate-800">Más buscadas (30d)</h3>
            {learning && learning.topSearched.length > 0 ? (
              <ul className="mt-2 space-y-1 text-slate-600">
                {learning.topSearched.slice(0, 8).map((row) => (
                  <li className="flex items-center justify-between gap-2" key={row.query}>
                    <span className="truncate">{row.query}</span>
                    <span className="font-mono font-semibold text-slate-800">{row.count}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-slate-500">Sin registros todavía.</p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs">
            <h3 className="font-semibold text-slate-800">Comercios externos candidatos</h3>
            {learning && learning.discoveredMerchants.length > 0 ? (
              <ul className="mt-2 space-y-1 text-slate-600">
                {learning.discoveredMerchants.slice(0, 8).map((m) => (
                  <li className="flex items-center justify-between gap-2" key={m.host}>
                    <span className="truncate font-mono">{m.host}</span>
                    <span className="font-mono font-semibold text-slate-800">{m.seenCount}x</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-slate-500">Sin comercios externos nuevos detectados.</p>
            )}
          </div>
        </div>
      </Card>
    </section>
  );
}

export default async function MonitorPage() {
  const [data, telemetry, priceIndex, radarSnapshots, totalRadarSnapshots, phase3Readiness] = await Promise.all([
    getMonitorData(),
    getEngineTelemetry(),
    computePriceIndex(),
    listDataRadarSnapshots({ limit: 36 }),
    listDataRadarSnapshots({ limit: 90, scope: "total" }),
    getLatestPhase3ReadinessReport(),
  ]);
  const bnaRadar = await computeBnaDataRadar(priceIndex);

  if (!data) {
    return (
      <main className="bg-[#f4f7fb] py-10 text-slate-950">
        <Container>
          <p className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
            Base de datos no disponible para el monitor.
          </p>
        </Container>
      </main>
    );
  }

  const report = data.latestReport;

  return (
    <main className="bg-[#f4f7fb] py-10 text-slate-950">
      <Container className="space-y-6">
        <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight md:text-3xl">Monitor del bot · en vivo</h1>
            <p className="mt-1 text-sm text-slate-600">
              Qué está haciendo el bot ahora, separando lo sospechoso de lo normal.
            </p>
          </div>
          <LiveMonitorControls generatedAtIso={data.generatedAt} />
        </header>

        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            label="Estado del bot"
            value={data.running ? "Corriendo" : "En reposo"}
            tone={data.running ? "good" : "neutral"}
          />
          <StatTile
            label="Última corrida"
            value={data.lastJob ? data.lastJob.status : "—"}
            tone={data.lastJob?.status === "completed" ? "good" : data.lastJob && data.lastJob.errors > 0 ? "warn" : "neutral"}
          />
          <StatTile label="Precios actualizados (última hora)" value={String(data.priceUpdatesLastHour)} tone="good" />
          <StatTile
            label="Eventos sospechosos (24h)"
            value={String(data.suspicious.length)}
            tone={data.suspicious.length > 0 ? "warn" : "good"}
          />
        </section>

        {telemetry ? (
          <>
            <AutomationsOverviewSection telemetry={telemetry} />
            <EngineTelemetrySection telemetry={telemetry} />
          </>
        ) : null}

        <section className="grid gap-4 lg:grid-cols-2">
          <Card className="border-rose-200 p-5">
            <h2 className="flex items-center gap-2 text-base font-semibold text-rose-800">
              🚨 Sospechoso / a revisar
            </h2>
            <p className="mt-1 text-xs text-slate-500">Errores, 403 y precios atípicos (outliers) de las últimas 24h.</p>
            {data.suspicious.length > 0 ? (
              <ul className="mt-3 divide-y divide-slate-100">
                {data.suspicious.map((event) => <EventLine event={event} key={event.id} />)}
              </ul>
            ) : (
              <p className="mt-3 rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
                Nada sospechoso en las últimas 24h. 👌
              </p>
            )}
          </Card>

          <Card className="border-emerald-200 p-5">
            <h2 className="flex items-center gap-2 text-base font-semibold text-emerald-800">
              ✅ Operación normal
            </h2>
            <p className="mt-1 text-xs text-slate-500">Últimas corridas y actividad exitosa del bot.</p>
            <div className="mt-3 divide-y divide-slate-100">
              {data.recentJobs.length > 0 ? (
                data.recentJobs.map((job) => <JobLine job={job} key={job.id} />)
              ) : (
                <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
                  Sin corridas registradas todavía.
                </p>
              )}
            </div>
          </Card>
        </section>

        <section className="grid gap-4 lg:grid-cols-2">
          <PriceIndexCard index={priceIndex} />
          <BnaRadarCard radar={bnaRadar} />
        </section>

        <DataRadarTotalTrendCard snapshots={totalRadarSnapshots} />
        <Phase3ReadinessCard readiness={phase3Readiness} />
        <DataRadarSnapshotsCard snapshots={radarSnapshots} />

        <Card className="border-slate-200 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-950">Último reporte del bot (online)</h2>
            {report ? (
              <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${REPORT_TONE[report.status] ?? REPORT_TONE.warn}`}>
                {report.status.toUpperCase()} · {fmt(report.createdAt)}
              </span>
            ) : null}
          </div>
          {report ? (
            <div className="mt-3 space-y-3 text-sm">
              <p className="text-slate-700">{report.summary}</p>
              {report.issues.length > 0 ? (
                <div>
                  <p className="text-xs font-semibold text-slate-500">Problemas detectados</p>
                  <ul className="mt-1 list-disc pl-5 text-xs text-slate-600">
                    {report.issues.map((issue, index) => (
                      <li key={index}>
                        <span className="font-semibold">[{issue.severity}]</span> {issue.title} — {issue.detail}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-xs text-emerald-700">Sin problemas detectados en el último reporte.</p>
              )}
              {report.recommendations ? (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                  <span className="font-semibold">Recomendaciones:</span> {report.recommendations}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="mt-3 rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
              Todavía no hay reportes diarios registrados.
            </p>
          )}
        </Card>
      </Container>
    </main>
  );
}
