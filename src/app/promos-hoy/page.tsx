import type { Metadata } from "next";
import { Container } from "@/components/layout/Container";
import { CommercialEventBanner } from "@/components/commercial/CommercialEventBanner";
import { BankPortals, ModoHighlights, RecentStorePrices } from "@/components/commercial/PromoHighlights";
import { argentinaDay, getRelevantEvents } from "@/data/commercialEvents";
import { getCommercialEventOverrides } from "@/services/commercialEventSyncService";
import { getEventStorePrices, getModoHighlights, rankBankPromosForEvent } from "@/services/promoHighlights";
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
  const overrides = await getCommercialEventOverrides();
  const relevantEvents = getRelevantEvents(now, 21, overrides);
  const event = relevantEvents[0] ?? null;
  const [promos, highlights, priceResult] = await Promise.all([
    getActivePromosForDate({ date: today }),
    getModoHighlights(now, overrides),
    getEventStorePrices(now, event, 6),
  ]);
  const rankedPromos = rankBankPromosForEvent(promos, relevantEvents);
  const sources = new Set(promos.map((promo) => promo.sourceUrl));
  const modo = highlights.filter((promo) => !sources.has(promo.url)).slice(0, 6);
  const prices = priceResult.items;
  const hasEventBankPromo = rankedPromos.some((entry) => entry.matchStrength >= 2);
  const action = hasEventBankPromo
    ? { href: "#confirmadas", label: "Ver promos del evento" }
    : modo.some((promo) => promo.seasonal)
      ? { href: "#destacadas", label: "Ver promos del evento" }
      : promos.length
        ? { href: "#confirmadas", label: "Ver promos de hoy" }
        : modo.length
          ? { href: "#destacadas", label: "Ver promos de MODO" }
          : prices.length
            ? { href: "#precios", label: "Ver precios verificados" }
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
      <CommercialEventBanner currentPath="/promos-hoy" events={relevantEvents} now={now} action={action} />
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
            {rankedPromos.map(({ promo, matchedEvent, matchStrength }) => (
              <Card
                className="flex h-full flex-col justify-between border-slate-200 p-5 shadow-[0_14px_34px_rgba(15,23,42,0.05)]"
                key={promo.id}
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-emerald-700">
                      {formatDayOfWeek(promo.dayOfWeek)}
                    </p>
                    {matchedEvent && matchStrength >= 2 ? (
                      <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-800">
                        {matchedEvent.shortName}
                      </span>
                    ) : null}
                  </div>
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
        <RecentStorePrices prices={prices} event={event} matchedToEvent={priceResult.matchedToEvent} />
        <p className="text-xs leading-5 text-slate-500">
          PrecioRadar no emite estas promociones ni tiene relación con las entidades mencionadas.
          Los beneficios pueden cambiar. Verificá la vigencia y las condiciones en la fuente oficial antes de comprar.
        </p>
      </Container>
    </main>
  );
}
