import { getListDiscountPct } from "@/lib/pricing";
import { formatCurrencyARS } from "@/lib/utils";
import type { OfferPriceBreakdown, ProductCondition } from "@/types";

type OfferPriceMetaProps = OfferPriceBreakdown & {
  price: number;
  condition?: ProductCondition;
  priceVerified?: boolean | null;
  align?: "left" | "right";
  compact?: boolean;
  hideMainPrice?: boolean;
};

export function OfferPriceMeta({
  price,
  listPrice,
  cashPrice,
  transferPrice,
  installmentsCount,
  installmentAmount,
  installmentsInterestFree,
  totalFinancedPrice,
  shippingCost,
  freeShipping,
  condition,
  priceVerified,
  align = "right",
  compact = false,
  hideMainPrice = false,
}: OfferPriceMetaProps) {
  const discountPct = getListDiscountPct(price, listPrice);
  const alignClass = align === "right" ? "lg:items-end lg:text-right" : "items-start text-left";
  const showTransfer = typeof transferPrice === "number" && transferPrice > 0 && transferPrice < price * 0.995;
  const showCash = !showTransfer && typeof cashPrice === "number" && cashPrice > 0 && Math.abs(cashPrice - price) > 1;
  const showInstallments =
    typeof installmentsCount === "number" &&
    installmentsCount >= 2 &&
    typeof installmentAmount === "number" &&
    installmentAmount > 0;

  return (
    <div className={`flex flex-col gap-1 ${alignClass}`}>
      {listPrice && discountPct ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-slate-400 line-through">{formatCurrencyARS(listPrice)}</span>
          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-bold text-emerald-800">
            -{discountPct}%
          </span>
        </div>
      ) : null}

      {!hideMainPrice ? (
        <p className={`${compact ? "text-xl" : "text-2xl"} font-semibold leading-tight text-slate-950`}>
          {formatCurrencyARS(price)}
        </p>
      ) : null}

      {showTransfer ? (
        <p className="text-xs font-semibold text-emerald-700">
          Transferencia {formatCurrencyARS(transferPrice)}
        </p>
      ) : showCash ? (
        <p className="text-xs font-medium text-slate-600">
          Contado {formatCurrencyARS(cashPrice)}
        </p>
      ) : null}

      {showInstallments ? (
        <p
          className={`text-xs font-medium ${
            installmentsInterestFree ? "text-emerald-700" : "text-slate-500"
          }`}
        >
          {installmentsCount}x {formatCurrencyARS(installmentAmount)}
          {installmentsInterestFree
            ? " sin interés"
            : totalFinancedPrice
              ? ` (total ${formatCurrencyARS(totalFinancedPrice)})`
              : ""}
        </p>
      ) : null}

      <div className="mt-0.5 flex flex-wrap gap-1">
        {freeShipping ? (
          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
            Envío gratis
          </span>
        ) : typeof shippingCost === "number" && shippingCost > 0 ? (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
            + envío {formatCurrencyARS(shippingCost)}
          </span>
        ) : null}
        {priceVerified ? (
          <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700 ring-1 ring-blue-200">
            Verificado
          </span>
        ) : null}
        {condition && condition !== "NEW" ? (
          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200">
            {condition === "USED" ? "Usado" : "Reacondicionado"}
          </span>
        ) : null}
      </div>
    </div>
  );
}
