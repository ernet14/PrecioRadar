import { cache, type CSSProperties } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { Container } from "@/components/layout/Container";
import { AlertFeedback } from "@/components/alerts/AlertFeedback";
import { CreateAlertPanel } from "@/components/product/CreateAlertPanel";
import { OfferPriceMeta } from "@/components/product/OfferPriceMeta";
import { PriceHistoryChart } from "@/components/product/PriceHistoryChart";
import { ReportFeedback } from "@/components/product/ReportFeedback";
import { ReportProblemForm } from "@/components/product/ReportProblemForm";
import { TrackProductButton } from "@/components/product/TrackProductButton";
import { TrackingFeedback } from "@/components/product/TrackingFeedback";
import {
  DealQualityPanel,
} from "@/components/product/DealQualityBadge";
import { OfferVotePanel } from "@/components/product/OfferVotePanel";
import { getVoteSummary } from "@/services/voteService";
import { ProductReviews } from "@/components/product/ProductReviews";
import {
  getReviewSummary,
  listProductReviews,
} from "@/services/reviewService";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { SafeProductImage } from "@/components/ui/SafeProductImage";
import { OutboundOfferLink } from "@/components/analytics/OutboundOfferLink";
import { TrackOnMount } from "@/components/analytics/TrackOnMount";
import { ShareButton } from "@/components/product/ShareButton";
import { PushToggle } from "@/components/pwa/PushToggle";
import { computeEquivalentSavings } from "@/lib/pricing";
import { formatCurrencyARS, formatDate, slugify } from "@/lib/utils";
import { getCurrentUser, isAdmin } from "@/lib/supabase/auth";
import { buildOfferClickHref } from "@/services/clickTrackingService";
import {
  getProductDetailResultBySlug,
  type ProductDetail,
  type ProductSummary,
} from "@/services/productService";
import { buildProductJsonLd } from "@/lib/seo/jsonLd";
import { getAbsoluteUrl } from "@/lib/seo/site";
import { safeJsonLd } from "@/lib/seo/safeJsonLd";
import { getCategoryDescriptorBySlug } from "@/data/categories";
import {
  getTrackingOverviewForUser,
  type TrackingOverview,
} from "@/services/trackedProductService";
import {
  getAlertOverviewForUser,
  type AlertOverview,
} from "@/services/alertService";
import {
  formatPromoBenefit,
  getActivePromosForToday,
  getTopBankPromoOptionsForOffers,
  type BankPromoPriceOption,
} from "@/services/bankPromoService";
import type { ProviderProduct } from "@/providers/stores";
import type { RecommendationLevel } from "@/types";

type ProductoPageProps = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{
    alert?: string | string[];
    report?: string | string[];
    reportOffer?: string | string[];
    tracking?: string | string[];
    review?: string | string[];
  }>;
};

const offerGridStyle = {
  "--offer-grid": "minmax(200px, 1fr) 175px 100px 115px 145px",
} as CSSProperties;

const loadProductDetail = cache((slug: string) =>
  getProductDetailResultBySlug(slug),
);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const result = await loadProductDetail(slug);

  if (result.status === "database_error") {
    return {
      title: "Ficha temporalmente no disponible",
      robots: { follow: false, index: false },
    };
  }

  if (result.status === "not_found") {
    return {
      title: "Producto no encontrado",
      robots: { follow: false, index: false },
    };
  }

  const product = result.product;
  const storeCount = new Set(product.offers.filter(o => o.available).map(o => o.storeSlug)).size;
  const title = `${product.name} - Mejor precio en Argentina`;
  const description =
    product.aiDescription?.trim() ||
    `Compará el precio de ${product.name} en ${storeCount} tienda${storeCount === 1 ? "" : "s"}. Mejor precio: ${new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 }).format(product.bestOffer.price)} en ${product.bestOffer.storeName}. Historial y alertas de precio gratis.`;
  const canonicalUrl = getAbsoluteUrl(`/producto/${slug}`);

  return {
    title,
    description,
    alternates: { canonical: canonicalUrl },
    robots: product.bestOffer.isDemo
      ? { follow: true, index: false }
      : undefined,
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      siteName: "PrecioRadar",
      locale: "es_AR",
      type: "website",
      ...(product.imageUrl ? { images: [{ url: product.imageUrl, alt: product.name }] } : {}),
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
    },
  };
}

function ProductImage({
  imageUrl,
  name,
  size = "large",
}: {
  imageUrl?: string | null;
  name: string;
  size?: "large" | "small";
}) {
  const isLarge = size === "large";

  if (!imageUrl) {
    return (
      <div
        className={
          isLarge
            ? "flex aspect-square items-center justify-center rounded-lg bg-slate-100 text-sm font-medium text-slate-400"
            : "flex h-20 w-20 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-xs font-medium text-slate-400"
        }
      >
        Sin imagen
      </div>
    );
  }

  return (
    <div className={isLarge ? "relative aspect-square" : "relative h-28 w-full"}>
      <SafeProductImage
        alt={name}
        className="rounded-lg"
        fallbackClassName="rounded-lg bg-slate-100"
        src={imageUrl}
      />
    </div>
  );
}

function NotFoundState() {
  return (
    <main className="bg-slate-50 py-12 text-slate-950">
      <Container>
        <Card className="mx-auto max-w-2xl p-8 text-center">
          <Badge variant="neutral">Producto no encontrado</Badge>
          <h1 className="mt-5 text-3xl font-semibold text-slate-950">
            No encontramos este producto
          </h1>
          <p className="mt-3 leading-7 text-slate-600">
            Puede que el enlace sea incorrecto o que el producto ya no esté
            disponible en las tiendas monitoreadas.
          </p>
          <Link
            className="mt-6 inline-flex h-12 items-center justify-center rounded-lg bg-slate-950 px-5 text-sm font-semibold text-white transition hover:bg-slate-800"
            href="/buscar"
          >
            Volver a buscar
          </Link>
        </Card>
      </Container>
    </main>
  );
}

function DatabaseErrorState({ slug }: { slug: string }) {
  return (
    <main className="bg-slate-50 py-12 text-slate-950">
      <Container>
        <Card className="mx-auto max-w-2xl border-amber-200 bg-white p-8 text-center">
          <Badge variant="neutral">Error temporal</Badge>
          <h1 className="mt-5 text-3xl font-semibold text-slate-950">
            No pudimos consultar esta ficha en este momento
          </h1>
          <p className="mt-3 leading-7 text-slate-600">
            La consulta a la base de datos falló temporalmente. Esto no significa
            que el producto no exista: reintentá en unos instantes o volvé a
            buscarlo para abrir la oferta directo en la tienda.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link
              className="inline-flex h-12 items-center justify-center rounded-lg bg-slate-950 px-5 text-sm font-semibold text-white transition hover:bg-slate-800"
              href={`/producto/${encodeURIComponent(slug)}`}
            >
              Reintentar
            </Link>
            <Link
              className="inline-flex h-12 items-center justify-center rounded-lg border border-slate-300 bg-white px-5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
              href="/buscar"
            >
              Volver a buscar
            </Link>
          </div>
        </Card>
      </Container>
    </main>
  );
}

function getQueryValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function ActionPanel({
  alertOverview,
  product,
}: {
  alertOverview: AlertOverview;
  product: ProductDetail;
}) {
  return (
    <Card className="border-slate-200 p-5 shadow-[0_18px_45px_rgba(15,23,42,0.06)]">
      <div className="border-b border-slate-100 pb-4">
        <p className="text-sm font-semibold uppercase tracking-normal text-blue-700">
          Seguimiento
        </p>
        <h2 className="mt-1 text-xl font-semibold text-slate-950">
          Alertas y acciones
        </h2>
        <p className="mt-2 text-sm leading-6 text-slate-500">
          Configurá avisos simples para este producto.
        </p>
      </div>
      <div className="mt-4 space-y-3">
        <CreateAlertPanel
          alertOverview={alertOverview}
          currentPrice={product.bestOffer.price}
          productSlug={product.slug}
          returnTo={`/producto/${product.slug}`}
        />
        <ShareButton
          className="w-full border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          title={`${product.name} — PrecioRadar`}
          text={`Mirá el precio de ${product.name} en PrecioRadar`}
        />
        <PushToggle className="w-full border border-slate-200 bg-white text-slate-700 hover:bg-slate-50" />
      </div>
      <p className="mt-4 rounded-lg bg-slate-50 px-3 py-2 text-xs font-medium leading-5 text-slate-500">
        {product.priceHistoryStats.lastUpdatedAt
          ? `Último dato histórico: ${formatDate(product.priceHistoryStats.lastUpdatedAt)}`
          : product.bestOffer.lastCheckedAt
            ? `Precio consultado en tienda: ${formatDate(product.bestOffer.lastCheckedAt)}`
            : "Sin capturas históricas registradas todavía."}
      </p>
    </Card>
  );
}

function BankPromosCard({ options }: { options: BankPromoPriceOption[] }) {
  if (options.length === 0) return null;

  return (
    <Card className="overflow-hidden border-emerald-100 bg-emerald-50 shadow-[0_18px_45px_rgba(5,150,105,0.07)]">
      <div className="px-5 py-4">
        <p className="text-xs font-semibold uppercase tracking-normal text-emerald-700">
          Mejores promos bancarias hoy
        </p>
        <div className="mt-3 space-y-3">
          {options.map((option) => (
            <div
              className="flex items-start justify-between gap-3 rounded-lg border border-emerald-100 bg-white px-4 py-3"
              key={`${option.promo.id}-${option.offer.storeSlug}-${option.offer.externalId}`}
            >
              <div>
                <p className="text-sm font-semibold text-slate-950">
                  {formatCurrencyARS(option.effectivePrice)} con {option.promo.entity}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {option.offer.storeName} - {formatPromoBenefit(option.promo)}
                  {option.savingsAmount > 0
                    ? ` - Ahorras ${formatCurrencyARS(option.savingsAmount)}`
                    : ""}
                </p>
                {option.promo.notes ? (
                  <p className="mt-1 text-xs text-slate-400">{option.promo.notes}</p>
                ) : null}
              </div>
              {option.promo.sourceUrl ? (
                <a
                  className="shrink-0 text-xs font-semibold text-emerald-700 hover:underline"
                  href={option.promo.sourceUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  Ver
                </a>
              ) : null}
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

function getRecommendationClass(level: RecommendationLevel) {
  if (level === "EXCELLENT_PRICE" || level === "GOOD_PRICE") {
    return "border-emerald-200 bg-emerald-50 text-emerald-800";
  }

  if (level === "INFLATED_OFFER") {
    return "border-red-200 bg-red-50 text-red-800";
  }

  if (level === "EXPENSIVE" || level === "WAIT") {
    return "border-amber-200 bg-amber-50 text-amber-800";
  }

  if (level === "INSUFFICIENT_DATA") {
    return "border-slate-200 bg-slate-100 text-slate-600";
  }

  return "border-slate-200 bg-slate-50 text-slate-700";
}

function RecommendationBadge({
  level,
  label,
}: {
  level: RecommendationLevel;
  label: string;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${getRecommendationClass(level)}`}
    >
      {label}
    </span>
  );
}

function getOfferKey(offer: ProviderProduct) {
  return `${offer.storeSlug}:${offer.externalId}`;
}

function OfferRow({
  offer,
  productSlug,
  trackingOverview,
  useDirectStoreLink = false,
}: {
  offer: ProviderProduct;
  productSlug: string;
  trackingOverview: TrackingOverview;
  useDirectStoreLink?: boolean;
}) {
  const offerKey = getOfferKey(offer);
  const offerHref = useDirectStoreLink
    ? offer.productUrl
    : buildOfferClickHref({ offerKey, productSlug });

  return (
    <div
      className="grid gap-4 bg-white p-4 lg:[grid-template-columns:var(--offer-grid)] lg:items-center lg:gap-3"
      style={offerGridStyle}
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-base font-semibold text-blue-700 ring-1 ring-blue-100">
          {offer.storeName.charAt(0)}
        </div>
        <div className="min-w-0">
          <p className="break-words text-base font-semibold leading-5 text-slate-950">
            {offer.storeName}
          </p>
          <p className="mt-1 line-clamp-2 text-xs font-medium leading-5 text-slate-500">
            {offer.title}
          </p>
          {typeof offer.matchConfidence === "number" && offer.matchConfidence < 95 ? (
            <p className="mt-0.5 text-[11px] font-medium text-indigo-700">
              Coincidencia estimada: {offer.matchConfidence}%
            </p>
          ) : null}
        </div>
      </div>

      <div className="rounded-lg bg-slate-50 px-4 py-3 lg:bg-transparent lg:px-0 lg:py-0 lg:text-right">
        <p className="text-xs font-semibold uppercase tracking-normal text-slate-500 lg:hidden">
          Precio
        </p>
        <OfferPriceMeta
          align="right"
          cashPrice={offer.cashPrice}
          compact
          condition={offer.condition}
          freeShipping={offer.freeShipping}
          installmentAmount={offer.installmentAmount}
          installmentsCount={offer.installmentsCount}
          installmentsInterestFree={offer.installmentsInterestFree}
          listPrice={offer.listPrice}
          price={offer.price}
          priceVerified={offer.priceVerified}
          shippingCost={offer.shippingCost}
          totalFinancedPrice={offer.totalFinancedPrice}
          transferPrice={offer.transferPrice}
        />
      </div>

      <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 lg:border-0 lg:bg-transparent lg:px-0 lg:py-0">
        <p className="text-xs font-semibold uppercase tracking-normal text-slate-500 lg:hidden">
          Estado
        </p>
        <p
          className={`text-sm font-semibold ${
            offer.available ? "text-emerald-700" : "text-slate-500"
          }`}
        >
          {offer.available ? "Disponible" : "Sin stock"}
        </p>
        <p className="mt-1 text-xs font-medium text-slate-500">
          {formatDate(offer.lastCheckedAt)}
        </p>
      </div>

      <div>
        <OutboundOfferLink
          className="inline-flex h-11 w-full items-center justify-center rounded-lg border border-blue-200 bg-white px-3 text-sm font-semibold text-blue-700 shadow-sm transition hover:border-blue-300 hover:bg-blue-50"
          href={offerHref}
          itemId={productSlug}
          store={offer.storeSlug}
          value={offer.price}
        >
          Ver oferta
        </OutboundOfferLink>
        <Link
          className="mt-2 inline-flex h-9 w-full items-center justify-center rounded-lg px-3 text-xs font-semibold text-slate-500 transition hover:bg-slate-50 hover:text-blue-700"
          href={`/producto/${productSlug}?reportOffer=${encodeURIComponent(
            offerKey,
          )}#reportar-problema`}
        >
          Reportar
        </Link>
      </div>

      <div className="min-w-0">
        <TrackProductButton
          className="h-11 !bg-blue-600 px-3 text-sm hover:!bg-blue-700 focus-visible:outline-blue-600"
          offerKey={offerKey}
          fullWidth
          productSlug={productSlug}
          returnTo={`/producto/${productSlug}`}
          trackingOverview={trackingOverview}
        />
      </div>
    </div>
  );
}

function SimilarProductCard({ product }: { product: ProductSummary }) {
  return (
    <Link href={`/producto/${product.slug}`}>
      <Card className="h-full overflow-hidden transition hover:border-blue-200 hover:shadow-[0_18px_45px_rgba(15,23,42,0.08)]">
        <div className="border-b border-slate-100 bg-slate-50 p-4">
        <ProductImage imageUrl={product.imageUrl} name={product.name} size="small" />
        </div>
        <div className="p-4">
          {product.comparable && product.storeCount ? (
            <span className="mb-2 inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-100">
              {product.storeCount} tiendas
            </span>
          ) : null}
          <h3 className="line-clamp-2 font-semibold leading-6 text-slate-950">
            {product.name}
          </h3>
          <p className="mt-2 text-sm text-slate-500">{product.storeName}</p>
          <p className="mt-3 text-xl font-semibold text-slate-950">
            {formatCurrencyARS(product.price)}
          </p>
          <p className="mt-1 text-sm font-semibold text-emerald-700">
            {product.recommendationLabel}
          </p>
        </div>
      </Card>
    </Link>
  );
}

export default async function ProductoPage({
  params,
  searchParams,
}: ProductoPageProps) {
  const { slug } = await params;
  const queryParams = await searchParams;
  const lookup = await loadProductDetail(slug);

  if (lookup.status === "database_error") {
    return <DatabaseErrorState slug={slug} />;
  }

  if (lookup.status === "not_found") {
    return <NotFoundState />;
  }

  const product = lookup.product;
  const useDirectStoreLink = lookup.source === "live";

  const user = await getCurrentUser();
  const admin = isAdmin(user);
  const [trackingOverview, alertOverview, allPromos, voteSummary, reviewSummary, reviews] =
    await Promise.all([
      getTrackingOverviewForUser(user?.id, { isAdmin: admin }),
      getAlertOverviewForUser(user?.id, { isAdmin: admin }),
      getActivePromosForToday(undefined, { categorySlug: product.categorySlug }),
      getVoteSummary({ slug: product.slug, userId: user?.id }),
      getReviewSummary(product.slug),
      listProductReviews(product.slug),
    ]);
  const promoOptions = getTopBankPromoOptionsForOffers({
    offers: product.offers,
    promos: allPromos,
  });
  const alertStatus = getQueryValue(queryParams.alert);
  const reportStatus = getQueryValue(queryParams.report);
  const selectedReportOfferKey = getQueryValue(queryParams.reportOffer);
  const trackingStatus = getQueryValue(queryParams.tracking);
  const reviewStatus = getQueryValue(queryParams.review);

  const storeCount = new Set(product.offers.filter(o => o.available).map(o => o.storeSlug)).size;
  const equivalentSavings = computeEquivalentSavings(
    product.offers.map((o) => ({
      storeSlug: o.storeSlug,
      storeName: o.storeName,
      price: o.price,
      listPrice: o.listPrice,
      cashPrice: o.cashPrice,
      transferPrice: o.transferPrice,
      available: o.available,
    })),
  );
  const jsonLd = buildProductJsonLd(product, { summary: reviewSummary, reviews });

  return (
    <main className="bg-[#f4f7fb] py-8 text-slate-950">
      {jsonLd.map((schema, i) => (
        <script
          key={i}
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd(schema) }}
        />
      ))}
      <TrackOnMount
        event="view_item"
        params={{
          item_id: product.slug,
          item_category: product.categorySlug ?? undefined,
          value: product.bestOffer.price,
          currency: "ARS",
        }}
      />
      <Container className="space-y-10">
        <Link
          className="inline-flex text-sm font-semibold text-blue-700 transition hover:text-blue-800"
          href="/buscar"
        >
          Volver a resultados
        </Link>

        <TrackingFeedback status={trackingStatus} />
        <AlertFeedback status={alertStatus} />
        <ReportFeedback status={reportStatus} />

        <section className="grid gap-6 lg:grid-cols-[minmax(280px,0.85fr)_minmax(0,1.15fr)_320px]">
          <Card className="overflow-hidden border-slate-200 bg-white shadow-[0_22px_70px_rgba(15,23,42,0.08)]">
            <div className="bg-slate-50 p-5">
              <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
                <ProductImage imageUrl={product.imageUrl} name={product.name} />
              </div>
            </div>
            <div className="border-t border-slate-100 px-5 py-4">
              <p className="text-xs font-semibold uppercase tracking-normal text-slate-500">
                Ofertas disponibles
              </p>
              <p className="mt-1 text-lg font-semibold text-slate-950">
                {storeCount} tienda{storeCount === 1 ? "" : "s"}
              </p>
            </div>
          </Card>

          <div className="space-y-5">
            <Card className="border-slate-200 p-6 shadow-[0_18px_45px_rgba(15,23,42,0.06)]">
              <div className="flex flex-wrap gap-2">
                {product.bestOffer.isDemo ? (
                  <Badge variant="brand">Demo</Badge>
                ) : (
                  <Badge variant="neutral">Precio real</Badge>
                )}
                {product.categorySlug ? (
                  (() => {
                    const descriptor = getCategoryDescriptorBySlug(
                      product.categorySlug,
                    );
                    return descriptor ? (
                      <Link
                        className="inline-flex items-center rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 transition hover:border-blue-300 hover:text-blue-700"
                        href={`/categoria/${descriptor.slug}`}
                      >
                        {descriptor.name}
                      </Link>
                    ) : (
                      <Badge variant="neutral">{product.categorySlug}</Badge>
                    );
                  })()
                ) : null}
                <RecommendationBadge
                  label={product.recommendation.label}
                  level={product.recommendation.level}
                />
              </div>
              <h1 className="mt-5 break-words text-3xl font-semibold leading-tight text-slate-950 sm:text-4xl">
                {product.name}
              </h1>
              <p className="mt-3 text-sm font-medium text-slate-500">
                {product.brand && product.categorySlug ? (
                  <Link
                    className="font-semibold text-blue-700 hover:underline"
                    href={`/categoria/${product.categorySlug}/marca/${slugify(product.brand)}`}
                  >
                    {product.brand}
                  </Link>
                ) : product.brand ? (
                  product.brand
                ) : (
                  ""
                )}{" "}
                {product.model ?? ""}
              </p>
              {product.aiDescription?.trim() ? (
                <div className="mt-5 border-t border-slate-100 pt-4">
                  <p className="text-xs font-semibold uppercase tracking-normal text-slate-500">
                    Sobre este producto
                  </p>
                  <p className="mt-2 text-sm leading-6 text-slate-600">
                    {product.aiDescription}
                  </p>
                </div>
              ) : null}
            </Card>

            <Card className="overflow-hidden border-blue-100 bg-blue-50 shadow-[0_18px_45px_rgba(37,99,235,0.08)]">
              <div className="p-6">
                <p className="text-xs font-semibold uppercase tracking-normal text-blue-700">
                  Precio actual
                </p>
                <p className="mt-2 text-5xl font-semibold leading-tight text-slate-950">
                  {formatCurrencyARS(product.bestOffer.price)}
                </p>
                <div className="mt-2">
                  <OfferPriceMeta
                    align="left"
                    cashPrice={product.bestOffer.cashPrice}
                    compact
                    condition={product.bestOffer.condition}
                    freeShipping={product.bestOffer.freeShipping}
                    hideMainPrice
                    installmentAmount={product.bestOffer.installmentAmount}
                    installmentsCount={product.bestOffer.installmentsCount}
                    installmentsInterestFree={product.bestOffer.installmentsInterestFree}
                    listPrice={product.bestOffer.listPrice}
                    price={product.bestOffer.price}
                    priceVerified={product.bestOffer.priceVerified}
                    shippingCost={product.bestOffer.shippingCost}
                    totalFinancedPrice={product.bestOffer.totalFinancedPrice}
                    transferPrice={product.bestOffer.transferPrice}
                  />
                </div>
                {equivalentSavings ? (
                  <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
                    Ahorrás {formatCurrencyARS(equivalentSavings.amount)} ({equivalentSavings.percentage}%) en{" "}
                    {equivalentSavings.basisLabel} frente a {equivalentSavings.comparedStoreName}
                  </p>
                ) : null}
                <p className="mt-3 text-sm font-semibold text-slate-700">
                  Mejor oferta en {product.bestOffer.storeName}
                </p>
              </div>

              <div className="border-t border-blue-100 bg-white/70 p-5">
                <p className="mb-1 text-xs font-bold uppercase tracking-wide text-slate-500">
                  Momento de compra
                </p>
                <p className="text-sm leading-6 text-slate-600">
                  <span className="font-semibold text-emerald-800">
                    {product.recommendation.label}
                  </span>
                  <span className="block text-slate-600">
                    {product.recommendation.reason}
                  </span>
                </p>
                <div className="mt-4 space-y-3">
                  <DealQualityPanel dealQuality={product.dealQuality} />
                  <OfferVotePanel
                    summary={voteSummary}
                    slug={product.slug}
                    returnTo={`/producto/${product.slug}`}
                    isLoggedIn={Boolean(user)}
                  />
                </div>
              </div>
            </Card>
          </div>

          <ActionPanel
            alertOverview={alertOverview}
            product={product}
          />
        </section>

        <section className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <div className="space-y-6">
            <Card className="border-slate-200 p-6 shadow-[0_18px_45px_rgba(15,23,42,0.06)]">
              <PriceHistoryChart
                currentPrice={product.bestOffer.price}
                history={product.priceHistory}
                storeHistory={product.storeHistory}
                historyStatus={product.historyStatus}
                initialStats={product.priceHistoryStats}
              />
              <div className="mt-5 rounded-lg border border-blue-100 bg-blue-50 p-4 text-sm leading-6 text-blue-900/80">
                {product.historyMessage}
              </div>
            </Card>

            <BankPromosCard options={promoOptions} />

            <Card className="overflow-hidden border-slate-200 shadow-[0_18px_45px_rgba(15,23,42,0.06)]">
              <div className="bg-slate-950 px-5 py-4 text-white">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
                  <div>
                    <h2 className="text-2xl font-semibold">
                      Ofertas disponibles
                    </h2>
                    <p className="mt-1 text-sm text-slate-300">
                      Ofertas disponibles para este producto.
                    </p>
                  </div>
                  <span className="text-sm font-semibold text-blue-200">
                    {product.offers.length} oferta
                    {product.offers.length === 1 ? "" : "s"}
                  </span>
                </div>
              </div>

              <div
                className="hidden border-b border-slate-200 bg-slate-50 px-4 py-3 text-xs font-semibold uppercase tracking-normal text-slate-500 lg:grid lg:[grid-template-columns:var(--offer-grid)] lg:items-center lg:gap-3"
                style={offerGridStyle}
              >
                <span>Tienda</span>
                <span className="text-right">Precio</span>
                <span>Estado</span>
                <span className="text-center">Oferta</span>
                <span className="text-center">Seguimiento</span>
              </div>

              <div className="divide-y divide-slate-100">
                {product.offers.map((offer) => (
                  <OfferRow
                    offer={offer}
                    key={`${offer.storeSlug}:${offer.externalId}`}
                    productSlug={product.slug}
                    trackingOverview={trackingOverview}
                    useDirectStoreLink={useDirectStoreLink}
                  />
                ))}
              </div>
            </Card>
          </div>

          <Card className="border-slate-200 p-5 shadow-[0_18px_45px_rgba(15,23,42,0.06)]">
            <h2 className="text-xl font-semibold text-slate-950">
              Acciones del producto
            </h2>
            <p className="mt-2 text-sm leading-6 text-slate-500">
              Ayudanos a mantener precios, relaciones y links confiables.
            </p>
            <ReportProblemForm
              product={product}
              returnTo={`/producto/${product.slug}`}
              selectedOfferKey={selectedReportOfferKey}
            />
          </Card>
        </section>

        <ProductReviews
          summary={reviewSummary}
          reviews={reviews}
          slug={product.slug}
          returnTo={`/producto/${product.slug}`}
          isLoggedIn={Boolean(user)}
          reviewStatus={reviewStatus}
        />

        <section>
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="text-2xl font-semibold text-slate-950">
              Productos similares
            </h2>
          </div>

          {product.similarProducts.length > 0 ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {product.similarProducts.map((similarProduct) => (
                <SimilarProductCard
                  key={similarProduct.slug}
                  product={similarProduct}
                />
              ))}
            </div>
          ) : (
            <Card className="border-dashed border-slate-300 bg-white p-8 text-center shadow-none">
              <p className="text-base font-semibold text-slate-950">
                Sin similares relevantes
              </p>
              <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-slate-500">
                No encontramos productos similares relevantes para esta comparación.
              </p>
            </Card>
          )}
        </section>
      </Container>
    </main>
  );
}
