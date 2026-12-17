import Link from "next/link";
import { SafeProductImage } from "@/components/ui/SafeProductImage";
import type { CommercialEvent } from "@/data/commercialEvents";
import { formatCurrencyARS } from "@/lib/utils";
import type { ModoHighlight, VerifiedStorePrice } from "@/services/promoHighlights";

const portals = [
  ["Cuenta DNI", "https://www.bancoprovincia.com.ar/cuentadni/contenidos/cdniBeneficios/"],
  ["Banco Nación", "https://www.bna.com.ar/Personas/DescuentosYPromociones"],
  ["Galicia", "https://beneficios.galicia.ar/catalogo"],
  ["MODO", "https://www.modo.com.ar/promos"],
];

function ExternalArrow() {
  return (
    <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M6 18 18 6M6 6h12v12" />
    </svg>
  );
}

export function BankPortals({ empty }: { empty: boolean }) {
  return (
    <section id="bancos" className="scroll-mt-24 space-y-3">
      <h2 className="text-xl font-bold tracking-tight">Consultá tu banco o billetera</h2>
      {empty && (
        <p className="text-sm leading-6 text-slate-600">
          Todavía no hay promociones confirmadas para hoy en PrecioRadar. Podés consultar directamente estas fuentes oficiales.
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {portals.map(([name, href]) => (
          <a key={name} href={href} target="_blank" rel="noreferrer"
            className="flex min-h-14 items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-indigo-700 transition hover:border-indigo-400 hover:bg-indigo-50">
            {name} <ExternalArrow />
          </a>
        ))}
      </div>
    </section>
  );
}

export function ModoHighlights({ promos, eventName }: { promos: ModoHighlight[]; eventName?: string }) {
  return (
    <section id="destacadas" className="scroll-mt-24">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-2xl font-bold tracking-tight">Destacadas de MODO</h2>
        <a href="https://www.modo.com.ar/promos" target="_blank" rel="noreferrer"
          className="inline-flex items-center gap-1 text-sm font-semibold text-indigo-700 hover:underline">
          Ver todas en MODO <ExternalArrow />
        </a>
      </div>
      <p className="mt-1.5 text-sm leading-6 text-slate-600">
        Verificá qué días, bancos, tarjetas y topes aplican antes de pagar.
      </p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {promos.map((promo) => (
          <a key={promo.url} href={promo.url} target="_blank" rel="noreferrer"
            className="group flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-indigo-400 hover:shadow-md focus-visible:outline-indigo-600">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
              <span className="rounded-md bg-emerald-50 px-2 py-1 text-emerald-800">MODO</span>
              {promo.seasonal && (promo.eventName || eventName) && (
                <span className="rounded-md bg-amber-50 px-2 py-1 text-amber-800">
                  {promo.eventName ?? eventName}
                </span>
              )}
            </div>
            <h3 className="mt-4 text-base font-semibold text-slate-700 [overflow-wrap:anywhere]">
              {promo.merchant === "Comercios adheridos" ? promo.title.replace(/\s+\d+\s*CSI$/i, "") : promo.merchant}
            </h3>
            <p className="mt-1 mb-4 text-xl font-bold leading-tight tracking-tight text-slate-950 [overflow-wrap:anywhere]">
              {promo.benefit}
            </p>
            <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs">
              <span className="text-slate-600">Hasta el <time dateTime={promo.until}>{promo.until.split("-").reverse().join("/")}</time></span>
              <span className="inline-flex items-center gap-1 font-semibold text-indigo-700 group-hover:underline">
                Ver condiciones <ExternalArrow />
              </span>
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}

const checkedTime = new Intl.DateTimeFormat("es-AR", {
  timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
});

export function RecentStorePrices({
  prices,
  event = null,
  matchedToEvent = false,
}: {
  prices: VerifiedStorePrice[];
  event?: CommercialEvent | null;
  matchedToEvent?: boolean;
}) {
  const heading = !prices.length
    ? "Compará precios por producto"
    : event && matchedToEvent
      ? `Precios verificados para ${event.shortName}`
      : "Precios de las últimas 24 horas";
  const quickTerms = event?.discoveryQueries.length
    ? event.discoveryQueries.slice(0, 5)
    : ["Celulares", "Notebooks", "Auriculares", "Smart TV", "Herramientas"];

  return (
    <section id="precios" className="scroll-mt-24">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-bold tracking-tight">{heading}</h2>
        <Link className="text-sm font-semibold text-indigo-700 hover:underline" href="/#buscar">Buscar un producto →</Link>
      </div>
      {prices.length ? (
        <>
          <p className="mt-1 text-sm text-slate-600">
            Valores publicados y verificados en las últimas 24 h (sin aplicar beneficios bancarios).
            Sin productos demo, agotados ni descuentos inflados.
          </p>
          {event && !matchedToEvent ? (
            <p className="mt-1 text-xs text-slate-500">
              Todavía no hay precios recientes específicos de {event.shortName}; mostramos los últimos productos verificados del catálogo.
            </p>
          ) : null}
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {prices.map(({ slug, imageUrl, name, store, storeCount, price, captured, dealVerdict, discountPct }) => (
              <Link key={slug} href={`/producto/${slug}`} prefetch={false}
                className="flex min-w-0 items-start gap-4 rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-indigo-400 hover:shadow-sm">
                {imageUrl && <div className="h-20 w-20 shrink-0"><SafeProductImage src={imageUrl} alt="" /></div>}
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex flex-wrap gap-1.5 text-[11px] font-semibold">
                    {dealVerdict === "REAL" && discountPct ? (
                      <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-emerald-800">
                        -{discountPct}% real vs. 60d
                      </span>
                    ) : dealVerdict === "MINOR" && discountPct ? (
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-slate-700">
                        -{discountPct}% vs. 60d
                      </span>
                    ) : null}
                    {storeCount >= 2 ? (
                      <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-indigo-800">
                        {storeCount} tiendas
                      </span>
                    ) : null}
                  </div>
                  <h3 className="line-clamp-2 text-sm font-semibold [overflow-wrap:anywhere]">{name}</h3>
                  <p className="my-1 text-xl font-bold">{formatCurrencyARS(price)}</p>
                  <p className="text-xs text-slate-600">{store} · <time dateTime={captured.toISOString()}>{checkedTime.format(captured)}</time></p>
                  <p className="mt-2 text-xs font-semibold text-indigo-700">Ver precio e historial →</p>
                </div>
              </Link>
            ))}
          </div>
        </>
      ) : (
        <p className="mt-1 text-sm text-slate-600">
          {event
            ? `Todavía no hay precios verificados en las últimas 24 h para ${event.shortName}. Probá una búsqueda en vivo:`
            : "Todavía no hay precios verificados en las últimas 24 h. Probá una búsqueda en vivo:"}
        </p>
      )}
      {(event || !prices.length) ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {quickTerms.map((term) => (
            <Link key={term} href={`/buscar?q=${encodeURIComponent(term)}`} prefetch={false}
              className="rounded-lg border border-indigo-200 bg-white px-4 py-2.5 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">
              {term}
            </Link>
          ))}
        </div>
      ) : null}
    </section>
  );
}
