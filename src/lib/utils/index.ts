export { formatCurrencyARS, formatDate } from "@/lib/utils/format";
export { detectInputType, isMercadoLibreUrl } from "@/lib/utils/input";
export {
  areVariantSpecsCompatible,
  extractVariantSpecs,
  findClosestTerm,
  formatVariantSuffix,
  getCanonicalProductKey,
  groupByConsistentVariant,
  inferProductCondition,
  isNonIdentifyingSpecToken,
  levenshteinDistance,
  normalizeEan,
  normalizeProductName,
  resolveCanonicalKeyWithConfidence,
  resolveProductIdentity,
  slugify,
  type CanonicalKeyWithConfidence,
  type ConsistentVariantGroup,
  type ProductIdentityInput,
  type ResolvedProductIdentity,
  type VariantSpecs,
} from "@/lib/utils/text";
