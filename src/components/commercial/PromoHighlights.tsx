import Link from "next/link";
import { SafeProductImage } from "@/components/ui/SafeProductImage";
import { formatCurrencyARS } from "@/lib/utils";
import type { getRecentStorePrices, ModoHighlight } from "@/services/promoHighlights";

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
              {promo.seasonal && <span className="rounded-md bg-amber-50 px-2 py-1 text-amber-800">{eventName}</span>}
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

export function RecentStorePrices({ prices }: { prices: Awaited<ReturnType<typeof getRecentStorePrices>> }) {
  return (
    <section id="precios" className="scroll-mt-24">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-bold tracking-tight">{prices.length ? "Precios de las últimas 24 horas" : "Compará precios por producto"}</h2>
        <Link className="text-sm font-semibold text-indigo-700 hover:underline" href="/#buscar">Buscar un producto →</Link>
      </div>
      {prices.length ? (
        <>
          <p className="mt-1 text-sm text-slate-600">Valores publicados por las tiendas, sin aplicar beneficios bancarios.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {prices.map(({ slug, imageUrl, name, store, price, captured }) => (
              <Link key={slug} href={`/producto/${slug}`} prefetch={false}
                className="flex min-w-0 items-center gap-4 rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-indigo-400 hover:shadow-sm">
                {imageUrl && <div className="h-20 w-20 shrink-0"><SafeProductImage src={imageUrl} alt="" /></div>}
                <div className="min-w-0">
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
        <div className="mt-4 flex flex-wrap gap-2">
          {["Celulares", "Notebooks", "Auriculares", "Smart TV", "Herramientas"].map((term) => (
            <Link key={term} href={`/buscar?q=${encodeURIComponent(term)}`} prefetch={false}
              className="rounded-lg border border-indigo-200 bg-white px-4 py-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">
              {term}
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
