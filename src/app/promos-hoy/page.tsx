import type { Metadata } from "next";
import { Container } from "@/components/layout/Container";
import { CommercialEventBanner } from "@/components/commercial/CommercialEventBanner";
import { BankPortals, ModoHighlights, RecentStorePrices } from "@/components/commercial/PromoHighlights";
import { argentinaDay, getRelevantEvent } from "@/data/commercialEvents";
import { getModoHighlights, getRecentStorePrices } from "@/services/promoHighlights";
import { Card } from "@/components/ui/Card";
import { formatDate } from "@/lib/utils";
import { getAbsoluteUrl } from "@/lib/seo/site";
import { safeJsonLd } from "@/lib/seo/safeJsonLd";
import {
  formatDayOfWeek,
  formatPromoBenefit,
  getActivePromosForDate,
  getPromoEntityLogoUrl,
} from "@/services/bankPromoService";

// Resolver el día y el catálogo en cada visita. Sólo MODO se cachea por hora.
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Promos bancarias hoy en Argentina",
  description:
    "Calendario diario de descuentos, reintegros y cuotas sin interés para comprar online en Argentina.",
  alternates: { canonical: getAbsoluteUrl("/promos-hoy") },
};

function scopeLabel(promo: {
  categorySlug: string | null;
  commerceChannel: string;
  storeSlug: string | null;
}) {
  const parts = [
    promo.storeSlug ? `Tienda: ${promo.storeSlug}` : "Todas las tiendas",
    promo.categorySlug ? `Categoría: ${promo.categorySlug}` : "Todas las categorías",
    promo.commerceChannel === "both"
      ? "Online y física"
      : promo.commerceChannel === "physical"
        ? "Física"
        : "Online",
  ];

  return parts.join(" - ");
}

export default async function PromosHoyPage() {
  const now = new Date();
  const today = new Date(`${argentinaDay(now)}T12:00:00`);
  const event = getRelevantEvent(now);
  const [promos, highlights, prices] = await Promise.all([
    getActivePromosForDate({ date: today }),
    getModoHighlights(now),
    getRecentStorePrices(now),
  ]);
  const sources = new Set(promos.map((promo) => promo.sourceUrl));
  const modo = highlights.filter((promo) => !sources.has(promo.url)).slice(0, 6);
  const action = modo.some((promo) => promo.seasonal)
    ? { href: "#destacadas", label: "Ver promos del evento" }
    : promos.length
      ? { href: "#confirmadas", label: "Ver promos de hoy" }
      : modo.length
        ? { href: "#destacadas", label: "Ver promos de MODO" }
        : { href: "#bancos", label: "Consultar bancos" };
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    itemListElement: promos.map((promo, index) => ({
      "@type": "ListItem",
      item: {
        "@type": "Offer",
        description: `${promo.entity} - ${formatPromoBenefit(promo)}`,
        validFrom: promo.validFrom.toISOString(),
        ...(promo.validUntil ? { validThrough: promo.validUntil.toISOString() } : {}),
      },
      position: index + 1,
    })),
    name: "Promos bancarias de hoy",
  };

  return (
    <main className="bg-[#f4f7fb] pb-10 text-slate-950">
      {promos.length > 0 && <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }}
      />}
      <CommercialEventBanner now={now} action={action} />
      <Container className="space-y-6 pt-4 sm:space-y-8 sm:pt-6">
        <section className="bg-hero-glow rounded-3xl p-5 text-white shadow-lg sm:p-6 md:px-8">
          <p className="text-sm font-semibold text-emerald-200">
            Argentina · {formatDate(today)}
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl md:text-4xl">
            Promos bancarias hoy
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-200 md:text-base">
            Revisá los beneficios de tu banco antes de comprar.
          </p>
          <nav aria-label="Secciones de promociones" className="mt-4 flex flex-wrap gap-x-5 gap-y-3 text-sm font-semibold text-indigo-100">
            <a href="#bancos" className="hover:underline">Ver bancos ↓</a>
            <a href="#precios" className="hover:underline">Comparar precios ↓</a>
          </nav>
        </section>

        {promos.length > 0 && (
          <section id="confirmadas" className="grid scroll-mt-24 gap-4 md:grid-cols-2 xl:grid-cols-3">
            <h2 className="col-span-full text-2xl font-bold tracking-tight">Confirmadas para hoy</h2>
            {promos.map((promo) => (
              <Card
                className="flex h-full flex-col justify-between border-slate-200 p-5 shadow-[0_14px_34px_rgba(15,23,42,0.05)]"
                key={promo.id}
              >
                <div>
                  <p className="text-sm font-semibold text-emerald-700">
                    {formatDayOfWeek(promo.dayOfWeek)}
                  </p>
                  <div className="mt-2 flex items-center gap-2.5">
                    {getPromoEntityLogoUrl(promo) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        alt={`Logo ${promo.entity}`}
                        className="h-7 w-7 shrink-0 rounded-md border border-slate-200 bg-white object-contain p-0.5"
                        height={28}
                        loading="lazy"
                        src={getPromoEntityLogoUrl(promo) as string}
                        width={28}
                      />
                    ) : null}
                    <h3 className="text-xl font-bold text-slate-950">
                      {promo.entity}
                    </h3>
                  </div>
                  <p className="mt-2 text-sm font-semibold text-slate-700">
                    {formatPromoBenefit(promo)}
                  </p>
                  <p className="mt-3 text-sm leading-6 text-slate-500">
                    {scopeLabel(promo)} - Pago: {promo.paymentType}
                  </p>
                  {promo.notes ? (
                    <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-500">
                      {promo.notes}
                    </p>
                  ) : null}
                </div>
                <div className="mt-5 flex items-center justify-between gap-3 text-xs font-semibold text-slate-500">
                  <span>
                    Hasta {promo.validUntil ? formatDate(promo.validUntil) : "nuevo aviso"}
                  </span>
                  {promo.sourceUrl ? (
                    <a
                      className="text-emerald-700 hover:underline"
                      href={promo.sourceUrl}
                      rel="noreferrer"
                      target="_blank"
                    >
                      Fuente
                    </a>
                  ) : null}
                </div>
              </Card>
            ))}
          </section>
        )}
        {modo.length > 0 && <ModoHighlights promos={modo} eventName={event?.name} />}
        <BankPortals empty={!promos.length && !modo.length} />
        <RecentStorePrices prices={prices} />
        <p className="text-xs leading-5 text-slate-500">
          PrecioRadar no emite estas promociones ni tiene relación con las entidades mencionadas.
          Los beneficios pueden cambiar. Verificá la vigencia y las condiciones en la fuente oficial antes de comprar.
        </p>
      </Container>
    </main>
  );
}
