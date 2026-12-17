import { storeRegistry } from "@/providers/stores/registry";
import { createVtexProvider, type VtexStoreConfig } from "@/providers/stores/vtexProvider";

// Tiendas argentinas sobre VTEX derivadas del registro central verificado
// (`src/providers/stores/registry.ts`). Sporting queda excluida por robots.txt
// (`robots_blocked`); Frávega queda bloqueada por defecto por 403 desde Vercel US.
const vtexStoreConfigs: VtexStoreConfig[] = storeRegistry
  .filter((entry) => entry.platform === "vtex" && entry.status !== "robots_blocked")
  .map((entry) => ({
    name: entry.slug,
    storeSlug: entry.slug,
    storeName: entry.name,
    baseUrl: entry.baseUrl,
    blocked:
      entry.status === "blocked" &&
      !(entry.slug === "fravega" && process.env.FRAVEGA_ENABLED === "true"),
    salesChannel: entry.salesChannel,
  }));

export const vtexProviders = vtexStoreConfigs.map(createVtexProvider);

const bySlug = new Map(vtexProviders.map((provider) => [provider.name, provider]));

// Export nombrado por compatibilidad / acceso directo.
export const fravegaProvider = bySlug.get("fravega")!;
export const cetrogarProvider = bySlug.get("cetrogar")!;
export const naldoProvider = bySlug.get("naldo")!;
export const oncityProvider = bySlug.get("oncity")!;
export const easyProvider = bySlug.get("easy")!;
export const coppelProvider = bySlug.get("coppel")!;
export const carrefourProvider = bySlug.get("carrefour")!;
export const jumboProvider = bySlug.get("jumbo")!;
export const veaProvider = bySlug.get("vea")!;
export const diaProvider = bySlug.get("dia")!;
