import { webProviders } from "./webProviders";
import { createWooCommerceProvider } from "@/providers/stores/woocommerceProvider";
import { createShopifyProvider } from "@/providers/stores/shopifyProvider";
import { createTiendanubeProvider } from "@/providers/stores/tiendanubeProvider";
import { storeRegistry } from "@/providers/stores/registry";
import { mercadoLibreProvider } from "@/providers/stores/mercadoLibreProvider";
import { vtexProviders } from "@/providers/stores/vtexStores";
import type { StoreProvider } from "@/providers/stores/types";

export { mercadoLibreProvider } from "@/providers/stores/mercadoLibreProvider";
export { mockProvider } from "@/providers/stores/mockProvider";
export {
  storeRegistry,
  registryBySlug,
  getStoreRegistrySummary,
  selectActiveStoreSlugs,
  inferRelevantVerticals,
  getRegisteredStoreHosts,
} from "@/providers/stores/registry";
export {
  vtexProviders,
  fravegaProvider,
  cetrogarProvider,
  naldoProvider,
  oncityProvider,
  easyProvider,
  coppelProvider,
  carrefourProvider,
  jumboProvider,
  veaProvider,
  diaProvider,
} from "@/providers/stores/vtexStores";
export { createWooCommerceProvider } from "@/providers/stores/woocommerceProvider";
export { createShopifyProvider } from "@/providers/stores/shopifyProvider";
export { createTiendanubeProvider } from "@/providers/stores/tiendanubeProvider";

export const wooCommerceProviders: StoreProvider[] = storeRegistry
  .filter((entry) => entry.platform === "woocommerce" && entry.status === "active")
  .map((entry) =>
    createWooCommerceProvider({
      slug: entry.slug,
      name: entry.name,
      baseUrl: entry.baseUrl,
      crawlDelaySeconds: entry.crawlDelaySeconds,
      searchDisallowedByRobots: entry.searchDisallowedByRobots,
    }),
  );

export const shopifyProviders: StoreProvider[] = storeRegistry
  .filter((entry) => entry.platform === "shopify" && entry.status === "active")
  .map((entry) =>
    createShopifyProvider({
      slug: entry.slug,
      name: entry.name,
      baseUrl: entry.baseUrl,
    }),
  );

export const tiendanubeProviders: StoreProvider[] = storeRegistry
  .filter((entry) => entry.platform === "tiendanube" && entry.status !== "blocked")
  .map((entry) =>
    createTiendanubeProvider({
      slug: entry.slug,
      name: entry.name,
      baseUrl: entry.baseUrl,
      crawlDelaySeconds: entry.crawlDelaySeconds,
    }),
  );

// Todos los providers con datos reales (MercadoLibre + VTEX + WooCommerce + Shopify + Tiendanube + Schema.org HTML)
// y el índice por store slug que usan búsqueda y crons.
export const realProviders: StoreProvider[] = [
  mercadoLibreProvider,
  ...vtexProviders,
  ...wooCommerceProviders,
  ...shopifyProviders,
  ...tiendanubeProviders,
  ...webProviders,
];
export const providerByStoreSlug = new Map(
  realProviders.map((provider) => [provider.name, provider]),
);

// Proveedores que exponen búsqueda por catálogo API JSON (VTEX, WooCommerce, Shopify).
export const catalogApiProviders: StoreProvider[] = [
  ...vtexProviders,
  ...wooCommerceProviders,
  ...shopifyProviders,
];

export type {
  ProviderPrice,
  ProviderPriceInput,
  ProviderProduct,
  StoreProvider,
} from "@/providers/stores/types";
