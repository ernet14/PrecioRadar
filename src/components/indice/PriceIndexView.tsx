import Link from "next/link";
import { Container } from "@/components/layout/Container";
import { Card } from "@/components/ui/Card";
import type { PublicPriceIndexState } from "@/services/dataRadarService";
import type { PriceIndexResult } from "@/services/priceIndexService";

function formatDate(dateStr: string) {
  const [year, month, day] = dateStr.split("-");
  return `${day}/${month}/${year}`;
}

function PriceChart({ points }: { points: PriceIndexResult["points"] }) {
  if (points.length === 0) return null;

  const values = points.map((p) => p.index);
  const max = Math.max(...values, 100);
  const min = Math.min(...values, 100);
  const span = max - min || 1;

  // Show date labels every N points so they don't overlap.
  const labelStep = points.length <= 14 ? 1 : points.length <= 30 ? 3 : 7;

  return (
    <div className="mt-2 overflow-x-auto">
      <div className="min-w-[360px]">
        <div className="flex items-end gap-0.5" style={{ height: 120 }}>
          {points.map((point) => (
            <div
              className="flex flex-1 flex-col items-center"
              key={point.date}
              title={`${point.date}: ${point.index} (n=${point.sampleSize})`}
            >
              <div
                className="w-full rounded-t bg-blue-500/70 transition-all hover:bg-blue-600"
                style={{ height: `${16 + ((point.index - min) / span) * 88}px` }}
              />
            </div>
          ))}
        </div>
        <div className="mt-1 flex items-start gap-0.5">
          {points.map((point, i) => (
            <div className="flex flex-1 justify-center" key={point.date}>
              {i % labelStep === 0 ? (
                <span className="text-[10px] leading-3 text-slate-400">
                  {point.date.slice(5)}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function StatusBadge({ state }: { state: PublicPriceIndexState }) {
  if (state.status === "read_error") {
    return (
      <span className="rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-800">
        falló la actualización
      </span>
    );
  }

  if (state.status === "empty") {
    return (
      <span className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700">
        sin datos todavía
      </span>
    );
  }

  if (state.updateStatus === "last_update_failed" || state.updateStatus === "stale") {
    return (
      <span className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
        último dato disponible
      </span>
    );
  }

  const mature = state.index.days >= 30;
  return (
    <span
      className={`rounded-full border px-3 py-1 text-xs font-semibold ${
        mature
          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
          : "border-amber-200 bg-amber-50 text-amber-800"
      }`}
    >
      {mature ? "serie activa" : "construyendo serie"}
    </span>
  );
}

export function PriceIndexView({ state }: { state: PublicPriceIndexState }) {
  const index = state.index;
  const hasData = state.status === "ready" && index.points.length > 0;
  const mature = hasData && index.days >= 30;

  const changeTone =
    index.totalChangePct === null
      ? "text-slate-950"
      : index.totalChangePct > 0
        ? "text-rose-700"
        : "text-emerald-700";

  return (
    <Container className="space-y-8">
      <nav className="text-sm text-slate-500">
        <Link className="hover:text-slate-900" href="/">Inicio</Link>
        <span className="mx-2">/</span>
        <span className="text-slate-900">Índice de precios</span>
      </nav>

      <section>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-bold tracking-tight md:text-4xl">
            Índice de precios · Argentina
          </h1>
          <StatusBadge state={state} />
        </div>
        <p className="mt-3 max-w-2xl text-base leading-7 text-slate-600">
          Seguimos la evolución real de los precios de electrónica y tecnología
          en Argentina, calculando un índice diario sobre precios efectivos de
          retailers — sin precios de lista, sin valores de tarjeta.
        </p>
      </section>

      {state.status === "ready" && state.updateStatus === "last_update_failed" ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-950">
          <strong>Último dato disponible:</strong> mostramos el último resumen
          guardado del{" "}
          {state.snapshotDate ? formatDate(state.snapshotDate) : "resumen previo"}
          {index.latestDate ? ` (serie hasta ${formatDate(index.latestDate)})` : ""}.
          La actualización más reciente
          {state.latestAttemptDate ? ` (${formatDate(state.latestAttemptDate)})` : ""}{" "}
          no pudo completarse con datos nuevos.
        </div>
      ) : null}

      {state.status === "ready" && state.updateStatus === "stale" ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-950">
          <strong>Último dato disponible:</strong> el último resumen guardado
          corresponde al{" "}
          {state.snapshotDate ? formatDate(state.snapshotDate) : "último corte"}
          {index.latestDate ? ` (precios hasta ${formatDate(index.latestDate)})` : ""}.
          La actualización diaria está demorada o falló recientemente.
        </div>
      ) : null}

      {!mature && hasData ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          <strong>Serie en construcción:</strong> llevamos{" "}
          {index.days} día{index.days === 1 ? "" : "s"} de historia. El índice
          gana representatividad con ~30+ días acumulados; por ahora refleja
          tendencia, no inflación estadísticamente robusta.
        </div>
      ) : null}

      {state.status === "read_error" ? (
        <Card className="border-rose-200 bg-rose-50/60 p-8 text-center shadow-none">
          <p className="text-base font-semibold text-rose-950">
            No pudimos leer el resumen del índice en este momento
          </p>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-rose-900/80">
            Falló temporalmente la consulta del resumen guardado en la base de
            datos. Esto no significa que se haya perdido el historial: volvé a
            intentar en unos minutos.
          </p>
        </Card>
      ) : state.status === "empty" || !hasData ? (
        <Card className="border-dashed border-slate-300 p-8 text-center shadow-none">
          <p className="text-base font-semibold text-slate-950">
            Todavía no hay datos publicados del índice
          </p>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-slate-500">
            Todavía no se guardó el primer resumen diario del índice en la base.
            Apenas se complete la próxima actualización con precios reales, la
            serie aparecerá acá.
          </p>
        </Card>
      ) : (
        <Card className="border-slate-200 p-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Índice actual
              </p>
              <p className="mt-2 text-3xl font-bold tracking-tight text-slate-950">
                {index.latestIndex}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                base 100 = {index.baseDate ? formatDate(index.baseDate) : "—"}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Variación acumulada
              </p>
              <p className={`mt-2 text-3xl font-bold tracking-tight ${changeTone}`}>
                {index.totalChangePct !== null
                  ? `${index.totalChangePct > 0 ? "+" : ""}${index.totalChangePct}%`
                  : "—"}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                desde {index.baseDate ? formatDate(index.baseDate) : "—"}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Productos rastreados
              </p>
              <p className="mt-2 text-3xl font-bold tracking-tight text-slate-950">
                {index.productsTracked}
              </p>
              <p className="mt-1 text-xs text-slate-400">con precios reales</p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Días de historia
              </p>
              <p className="mt-2 text-3xl font-bold tracking-tight text-slate-950">
                {index.days}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                hasta {index.latestDate ? formatDate(index.latestDate) : "—"}
              </p>
            </div>
          </div>

          {state.snapshotDate ? (
            <p className="mt-4 text-xs font-medium text-slate-500">
              Último resumen guardado: {formatDate(state.snapshotDate)}
              {index.latestDate ? ` · Último dato de precios: ${formatDate(index.latestDate)}` : ""}
            </p>
          ) : null}

          <div className="mt-6">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Evolución del índice
            </p>
            <PriceChart points={index.points} />
          </div>
        </Card>
      )}

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-slate-950">Metodología</h2>
        <Card className="border-slate-200 p-6">
          <div className="space-y-4 text-sm leading-6 text-slate-600">
            <div>
              <h3 className="font-semibold text-slate-800">Índice encadenado Jevons</h3>
              <p className="mt-1">
                Usamos la misma familia de índices que los IPC para agregar precios
                elementales: media geométrica de los relativos de precio (precio_t /
                precio_{"{t-1}"}) sobre los productos presentes en ambos días. Esto evita
                sesgos cuando la canasta de productos cambia con el tiempo.
              </p>
            </div>
            <div>
              <h3 className="font-semibold text-slate-800">Precio representativo por producto</h3>
              <p className="mt-1">
                Calculamos la <strong>mediana</strong> de todos los precios registrados
                ese día entre las tiendas monitoreadas. La mediana es robusta a outliers
                y a promociones puntuales de una sola tienda.
              </p>
            </div>
            <div>
              <h3 className="font-semibold text-slate-800">Fuente de datos</h3>
              <p className="mt-1">
                Precios reales de retailers VTEX (Frávega, Fravega.com, Cetrogar, Megatone,
                Musimundo y otros). Solo incluimos precios de venta al público efectivos;
                excluimos precios de lista y valores sin stock. La tabla{" "}
                <code className="rounded bg-slate-100 px-1 text-xs">PriceHistory</code>{" "}
                registra cada actualización con timestamp.
              </p>
            </div>
            <div>
              <h3 className="font-semibold text-slate-800">Base 100</h3>
              <p className="mt-1">
                El índice arranca en 100 el primer día con datos suficientes (
                {index.baseDate ? formatDate(index.baseDate) : "inicio de la serie"}
                ). Cada punto diario representa el nivel de precios relativo a ese día
                base: un valor de 110 significa que los precios subieron un 10% en
                promedio desde el inicio.
              </p>
            </div>
            <div>
              <h3 className="font-semibold text-slate-800">Actualización</h3>
              <p className="mt-1">
                El bot corre diariamente y actualiza la serie. El índice de esta página
                se publica desde el último snapshot diario disponible.
              </p>
            </div>
            {!mature ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-amber-800">
                <strong>Nota importante:</strong> Con menos de 30 días de historia, el
                índice refleja movimientos de precios pero no es estadísticamente
                representativo de la inflación general del rubro. A medida que la serie
                crece, la señal se vuelve más robusta.
              </div>
            ) : null}
          </div>
        </Card>
      </section>

      <section className="border-t border-slate-200 pt-6">
        <h2 className="text-lg font-semibold text-slate-950">Explorar más</h2>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link
            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-blue-300 hover:text-blue-700"
            href="/termometro"
          >
            Termómetro de ofertas
          </Link>
          <Link
            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-blue-300 hover:text-blue-700"
            href="/promos-hoy"
          >
            Promos de hoy
          </Link>
          <Link
            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-blue-300 hover:text-blue-700"
            href="/buscar"
          >
            Buscar productos
          </Link>
        </div>
      </section>
    </Container>
  );
}
