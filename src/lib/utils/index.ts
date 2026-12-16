export { formatCurrencyARS, formatDate } from "@/lib/utils/format";
export { detectInputType, isMercadoLibreUrl } from "@/lib/utils/input";
export {
  areVariantSpecsCompatible,
  extractVariantSpecs,
  formatVariantSuffix,
  getCanonicalProductKey,
  groupByConsistentVariant,
  isNonIdentifyingSpecToken,
  normalizeEan,
  normalizeProductName,
  resolveProductIdentity,
  slugify,
  type ConsistentVariantGroup,
  type ProductIdentityInput,
  type ResolvedProductIdentity,
  type VariantSpecs,
} from "@/lib/utils/text";
