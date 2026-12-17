import type { OfferPriceBreakdown } from "@/types";

export type VtexInstallmentRaw = {
  Value?: unknown;
  InterestRate?: unknown;
  TotalValuePlusInterestRate?: unknown;
  NumberOfInstallments?: unknown;
  PaymentSystemName?: unknown;
  Name?: unknown;
};

export type EquivalentSavings = {
  amount: number;
  percentage: number;
  basis: "transfer" | "cash" | "published";
  basisLabel: string;
  lowestStoreName: string;
  comparedStoreName: string;
  lowestPrice: number;
  comparedPrice: number;
  uniqueStores: number;
};

function positiveFinite(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/**
 * Extrae las mejores cuotas desde `commertialOffer.Installments` de VTEX.
 * Nunca reemplaza el precio del producto por el importe de una cuota:
 * valida siempre que `count * amount >= basePrice * 0.9` y `count >= 2`.
 */
export function extractVtexPriceBreakdown(input: {
  price: number;
  listPrice?: unknown;
  installments?: unknown;
}): OfferPriceBreakdown {
  const basePrice = positiveFinite(input.price);
  if (!basePrice) return {};

  const rawList = positiveFinite(input.listPrice);
  const listPrice = rawList && rawList > basePrice * 1.005 ? rawList : null;

  let bestInterestFree: { count: number; amount: number; total: number } | null = null;
  let bestFinanced: { count: number; amount: number; total: number } | null = null;
  let bestTransfer: number | null = null;

  if (Array.isArray(input.installments)) {
    for (const entry of input.installments as VtexInstallmentRaw[]) {
      if (!entry || typeof entry !== "object") continue;
      const count = positiveFinite(entry.NumberOfInstallments);
      const amount = positiveFinite(entry.Value);
      const total = positiveFinite(entry.TotalValuePlusInterestRate) ?? (count && amount ? Math.round(count * amount * 100) / 100 : null);
      const rate = typeof entry.InterestRate === "number" ? entry.InterestRate : Number(entry.InterestRate ?? 0);
      const sysName = String(entry.PaymentSystemName ?? entry.Name ?? "").toLowerCase();

      if (count === 1 && amount && amount < basePrice && amount >= basePrice * 0.5 && /transfer|debito|efectivo|modo|bna/i.test(sysName)) {
        if (/transfer/i.test(sysName) && (bestTransfer === null || amount < bestTransfer)) {
          bestTransfer = amount;
        }
        continue;
      }

      if (!count || count < 2 || count > 36 || !amount || !total) continue;
      // Defensa contra cuotas mal informadas o descuentos rotos.
      if (total < basePrice * 0.9) continue;

      const isInterestFree = Number.isFinite(rate) && rate === 0 && total <= basePrice * 1.015;
      if (isInterestFree) {
        if (!bestInterestFree || count > bestInterestFree.count) {
          bestInterestFree = { count: Math.round(count), amount, total };
        }
      } else if (!bestFinanced || count > bestFinanced.count) {
        bestFinanced = { count: Math.round(count), amount, total };
      }
    }
  }

  const chosen = bestInterestFree ?? bestFinanced;
  return {
    listPrice,
    cashPrice: basePrice,
    transferPrice: bestTransfer,
    installmentsCount: chosen?.count ?? null,
    installmentAmount: chosen?.amount ?? null,
    installmentsInterestFree: chosen ? Boolean(bestInterestFree) : null,
    totalFinancedPrice: chosen?.total ?? null,
  };
}

/**
 * Valida que un importe candidato no sea accidentalmente el monto de una cuota
 * (ej. cuando existe `installmentsCount` y `candidate * count ≈ listPrice`).
 */
export function isLikelyInstallmentMistake(input: {
  candidatePrice: number;
  referencePrice?: number | null;
  installmentsCount?: number | null;
}): boolean {
  if (!(input.candidatePrice > 0)) return true;
  if (!input.referencePrice || !(input.referencePrice > 0)) return false;
  if (input.installmentsCount && input.installmentsCount >= 2) {
    const expectedInstallment = input.referencePrice / input.installmentsCount;
    if (Math.abs(input.candidatePrice - expectedInstallment) / expectedInstallment <= 0.05) {
      return true;
    }
  }
  return false;
}

export type ComparableOfferPrice = OfferPriceBreakdown & {
  storeSlug: string;
  storeName: string;
  price: number;
  available: boolean;
};

/**
 * Calcula el ahorro real entre tiendas únicas bajo condiciones equivalentes
 * (primero transferencia si >=2 tiendas la informan, luego contado, luego publicado).
 */
export function computeEquivalentSavings(
  offers: ComparableOfferPrice[],
): EquivalentSavings | null {
  const byStore = new Map<string, ComparableOfferPrice>();
  for (const offer of offers) {
    if (!offer.available || !(offer.price > 0)) continue;
    const prev = byStore.get(offer.storeSlug);
    if (!prev || offer.price < prev.price) {
      byStore.set(offer.storeSlug, offer);
    }
  }
  const unique = Array.from(byStore.values());
  if (unique.length < 2) return null;

  const tryBasis = (
    basis: EquivalentSavings["basis"],
    basisLabel: string,
    pick: (o: ComparableOfferPrice) => number | null | undefined,
  ): EquivalentSavings | null => {
    const valid = unique
      .map((o) => ({ o, val: pick(o) }))
      .filter((x): x is { o: ComparableOfferPrice; val: number } => typeof x.val === "number" && x.val > 0)
      .sort((a, b) => a.val - b.val);
    if (valid.length < 2) return null;
    const lowest = valid[0];
    const second = valid[1];
    const amount = Math.round((second.val - lowest.val) * 100) / 100;
    if (amount <= 0) return null;
    return {
      amount,
      percentage: Math.round((amount / second.val) * 1000) / 10,
      basis,
      basisLabel,
      lowestStoreName: lowest.o.storeName,
      comparedStoreName: second.o.storeName,
      lowestPrice: lowest.val,
      comparedPrice: second.val,
      uniqueStores: unique.length,
    };
  };

  return (
    tryBasis("transfer", "transferencia", (o) => o.transferPrice) ??
    tryBasis("cash", "contado", (o) => o.cashPrice) ??
    tryBasis("published", "precio publicado", (o) => o.price)
  );
}

/**
 * Devuelve el porcentaje de descuento real respecto al precio de lista si existe.
 */
export function getListDiscountPct(price: number, listPrice?: number | null): number | null {
  if (!listPrice || !(listPrice > price) || !(price > 0)) return null;
  const pct = Math.round(((listPrice - price) / listPrice) * 100);
  return pct >= 1 && pct <= 90 ? pct : null;
}
