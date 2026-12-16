import type { Metadata } from "next";
import { PriceIndexView } from "@/components/indice/PriceIndexView";
import { computePriceIndex } from "@/services/priceIndexService";
import {
  getPublicPriceIndexState,
  type PublicPriceIndexState,
} from "@/services/dataRadarService";
import { getAbsoluteUrl, getSiteUrl } from "@/lib/seo/site";
import { safeJsonLd } from "@/lib/seo/safeJsonLd";

// El índice cambia con el snapshot diario; regenerarlo más seguido releía todo
// el historial sin aportar frescura visible.
export const revalidate = 86_400;

const canonical = getAbsoluteUrl("/indice");
const title = "Índice de precios Argentina — PrecioRadar";
const description =
  "Seguí la evolución de los precios de electrónica y tecnología en Argentina. Índice encadenado Jevons calculado diariamente sobre precios reales de retailers, sin precios de lista.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical },
  openGraph: {
    title,
    description,
    url: canonical,
    siteName: "PrecioRadar",
    locale: "es_AR",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
  },
};

export default async function IndicePage() {
  // El cron diario ya persiste este resultado. La consulta histórica completa
  // queda solo como fallback local en desarrollo cuando no existe snapshot;
  // producción falla cerrada para no reabrir egress en Supabase.
  const isProduction = process.env.NODE_ENV === "production";
  let state: PublicPriceIndexState = await getPublicPriceIndexState("total");

  if (!isProduction && state.status === "empty") {
    const devIndex = await computePriceIndex();
    if (devIndex.points.length > 0) {
      state = {
        status: "ready",
        index: devIndex,
        snapshotDate: devIndex.latestDate,
        generatedAt: null,
        updateStatus: "current",
        latestAttemptDate: null,
        latestAttemptStatus: null,
        source: "live_dev",
      };
    }
  }

  const index = state.index;

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Dataset",
    name: "Índice de precios de electrónica y tecnología — Argentina (PrecioRadar)",
    description:
      "Índice encadenado tipo Jevons calculado diariamente sobre la mediana de precios reales de retailers VTEX en Argentina. Base 100 en el primer día con datos.",
    url: canonical,
    inLanguage: "es-AR",
    creator: {
      "@type": "Organization",
      name: "PrecioRadar",
      url: getSiteUrl(),
    },
    temporalCoverage:
      index.baseDate && index.latestDate
        ? `${index.baseDate}/${index.latestDate}`
        : undefined,
    spatialCoverage: {
      "@type": "Place",
      name: "Argentina",
    },
    isPartOf: {
      "@type": "WebSite",
      url: getSiteUrl(),
      name: "PrecioRadar",
    },
  };

  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Inicio", item: getSiteUrl() },
      { "@type": "ListItem", position: 2, name: "Índice de precios", item: canonical },
    ],
  };

  return (
    <main className="bg-[#f4f7fb] py-10 text-slate-950">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbLd) }}
      />

      <PriceIndexView state={state} />
    </main>
  );
}
