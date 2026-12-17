import { normalizeProductName } from "@/lib/utils/text";

export type StorePlatform =
  | "vtex"
  | "woocommerce"
  | "shopify"
  | "tiendanube"
  | "schema_html"
  | "api"
  | "external_only";

export type StoreIntegrationStatus =
  | "active"
  | "partial"
  | "blocked"
  | "robots_blocked";

export type StoreVertical =
  | "tech"
  | "electro"
  | "hogar"
  | "deportes"
  | "indumentaria"
  | "farma"
  | "general"
  | "libros"
  | "juguetes"
  | "mascotas"
  | "automotor";

export type StoreTier = "core" | "extended";

export type StoreRegistryEntry = {
  slug: string;
  name: string;
  baseUrl: string;
  platform: StorePlatform;
  status: StoreIntegrationStatus;
  verticals: StoreVertical[];
  tier: StoreTier;
  salesChannel?: number;
  crawlDelaySeconds?: number;
  searchDisallowedByRobots?: boolean;
  supportsEan?: boolean;
  supportsCatalogCrawl?: boolean;
  reason?: string;
};

/**
 * Registro central y honesto de tiendas argentinas auditadas (2026-12-16).
 * Cada entrada refleja verificación real de API pública, moneda ARS y robots.txt
 * (`User-agent: *`). Nunca incluir integraciones simuladas.
 */
export const storeRegistry: StoreRegistryEntry[] = [
  // ── API oficial ────────────────────────────────────────────────────────────
  {
    slug: "mercadolibre",
    name: "Mercado Libre",
    baseUrl: "https://www.mercadolibre.com.ar",
    platform: "api",
    status: "partial",
    verticals: ["general", "tech", "electro", "hogar", "deportes", "indumentaria", "automotor"],
    tier: "core",
    reason: "Búsqueda /sites/MLA/search y /items de terceros bloqueados con 403 por plataforma; se mantiene OAuth/API bajo MERCADOLIBRE_SEARCH_ENABLED y resolución por título del enlace.",
  },

  // ── VTEX existentes (16 activas + Frávega gateado por 403 desde Vercel US) ─
  {
    slug: "fravega",
    name: "Frávega",
    baseUrl: "https://www.fravega.com",
    platform: "vtex",
    status: "blocked",
    verticals: ["electro", "tech", "hogar"],
    tier: "core",
    supportsEan: true,
    supportsCatalogCrawl: true,
    reason: "Search API VTEX responde desde IP residencial AR pero devuelve 403 persistente desde IPs de Vercel US; habilitar solo con FRAVEGA_ENABLED=true desde worker AR.",
  },
  { slug: "cetrogar", name: "Cetrogar", baseUrl: "https://www.cetrogar.com.ar", platform: "vtex", status: "active", verticals: ["electro", "tech", "hogar"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "naldo", name: "Naldo", baseUrl: "https://www.naldo.com.ar", platform: "vtex", status: "active", verticals: ["electro", "tech", "hogar"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "oncity", name: "OnCity", baseUrl: "https://www.oncity.com", platform: "vtex", status: "active", verticals: ["electro", "tech", "hogar"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "easy", name: "Easy", baseUrl: "https://www.easy.com.ar", platform: "vtex", status: "active", verticals: ["hogar", "electro"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "coppel", name: "Coppel", baseUrl: "https://www.coppel.com.ar", platform: "vtex", status: "active", verticals: ["electro", "tech", "hogar", "deportes", "indumentaria"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "carrefour", name: "Carrefour", baseUrl: "https://www.carrefour.com.ar", platform: "vtex", status: "active", verticals: ["general", "electro", "tech", "hogar"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "jumbo", name: "Jumbo", baseUrl: "https://www.jumbo.com.ar", platform: "vtex", status: "active", verticals: ["general", "electro", "tech", "hogar"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "vea", name: "Vea", baseUrl: "https://www.vea.com.ar", platform: "vtex", status: "active", verticals: ["general", "electro", "tech", "hogar"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "dia", name: "Día", baseUrl: "https://diaonline.supermercadosdia.com.ar", platform: "vtex", status: "active", verticals: ["general", "electro", "hogar"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "masonline", name: "Más Online", baseUrl: "https://www.masonline.com.ar", platform: "vtex", status: "active", verticals: ["general", "electro", "hogar"], tier: "core", salesChannel: 1, supportsEan: true, supportsCatalogCrawl: true },
  { slug: "sportotal", name: "Sportotal", baseUrl: "https://www.sportotal.com.ar", platform: "vtex", status: "active", verticals: ["deportes"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "newsport", name: "Newsport", baseUrl: "https://www.newsport.com.ar", platform: "vtex", status: "active", verticals: ["deportes"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "grid", name: "Grid", baseUrl: "https://www.grid.com.ar", platform: "vtex", status: "active", verticals: ["deportes", "indumentaria"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "mimo", name: "Mimo & Co", baseUrl: "https://www.mimo.com.ar", platform: "vtex", status: "active", verticals: ["indumentaria"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "desiderata", name: "Desiderata", baseUrl: "https://www.desiderata.com.ar", platform: "vtex", status: "active", verticals: ["indumentaria"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "portsaid", name: "Portsaid", baseUrl: "https://www.portsaid.com.ar", platform: "vtex", status: "active", verticals: ["indumentaria"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },

  // ── Nuevas tiendas VTEX verificadas (2026-12-16, ARS + robots.txt OK) ──────
  { slug: "provinciacompras", name: "Provincia Compras", baseUrl: "https://www.provinciacompras.com.ar", platform: "vtex", status: "active", verticals: ["electro", "tech", "hogar", "deportes", "general"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "pardo", name: "Pardo", baseUrl: "https://www.pardo.com.ar", platform: "vtex", status: "active", verticals: ["electro", "tech", "hogar"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "castillo", name: "Castillo", baseUrl: "https://www.castillo.com.ar", platform: "vtex", status: "active", verticals: ["electro", "tech", "hogar"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "diamondcomputacion", name: "Diamond System", baseUrl: "https://www.diamondcomputacion.com.ar", platform: "vtex", status: "active", verticals: ["tech"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "shipin", name: "Shipin", baseUrl: "https://www.shipin.ar", platform: "vtex", status: "active", verticals: ["tech", "electro"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "samsungar", name: "Samsung AR", baseUrl: "https://shop.samsung.com.ar", platform: "vtex", status: "active", verticals: ["tech", "electro"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "sony", name: "Sony Store AR", baseUrl: "https://store.sony.com.ar", platform: "vtex", status: "active", verticals: ["tech"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "motorola", name: "Motorola AR", baseUrl: "https://www.motorola.com.ar", platform: "vtex", status: "active", verticals: ["tech"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "bgh", name: "BGH Store", baseUrl: "https://www.bgh.com.ar", platform: "vtex", status: "active", verticals: ["electro"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "philips", name: "Philips AR", baseUrl: "https://www.tienda.philips.com.ar", platform: "vtex", status: "active", verticals: ["electro"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "whirlpool", name: "Whirlpool AR", baseUrl: "https://www.whirlpool.com.ar", platform: "vtex", status: "active", verticals: ["electro"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "electrolux", name: "Electrolux AR", baseUrl: "https://www.electrolux.com.ar", platform: "vtex", status: "active", verticals: ["electro"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "liliana", name: "Liliana", baseUrl: "https://www.liliana.com.ar", platform: "vtex", status: "active", verticals: ["electro"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "oster", name: "Oster AR", baseUrl: "https://www.osterargentina.com", platform: "vtex", status: "active", verticals: ["electro"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "disco", name: "Disco", baseUrl: "https://www.disco.com.ar", platform: "vtex", status: "active", verticals: ["general", "electro", "hogar"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "toledo", name: "Toledo", baseUrl: "https://www.toledodigital.com.ar", platform: "vtex", status: "active", verticals: ["general", "electro"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "blaisten", name: "Blaisten", baseUrl: "https://www.blaisten.com.ar", platform: "vtex", status: "active", verticals: ["hogar"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "colorshop", name: "Colorshop", baseUrl: "https://www.colorshop.com.ar", platform: "vtex", status: "active", verticals: ["hogar"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "arredo", name: "Arredo", baseUrl: "https://www.arredo.com.ar", platform: "vtex", status: "active", verticals: ["hogar"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "simmons", name: "Simmons", baseUrl: "https://www.simmons.com.ar", platform: "vtex", status: "active", verticals: ["hogar"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "lacardeuse", name: "La Cardeuse", baseUrl: "https://www.lacardeuse.com.ar", platform: "vtex", status: "active", verticals: ["hogar"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "norauto", name: "Norauto", baseUrl: "https://www.norauto.com.ar", platform: "vtex", status: "active", verticals: ["automotor", "hogar"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "megasports", name: "Megasports", baseUrl: "https://www.megasports.com.ar", platform: "vtex", status: "active", verticals: ["deportes"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "sportline", name: "Sportline", baseUrl: "https://www.sportline.com.ar", platform: "vtex", status: "active", verticals: ["deportes"], tier: "core", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "dash", name: "Dash Deportes", baseUrl: "https://www.dashdeportes.com.ar", platform: "vtex", status: "active", verticals: ["deportes"], tier: "extended", crawlDelaySeconds: 1, supportsEan: true, supportsCatalogCrawl: true },
  { slug: "chelsea", name: "Chelsea", baseUrl: "https://www.chelsea.com.ar", platform: "vtex", status: "active", verticals: ["deportes"], tier: "extended", crawlDelaySeconds: 1, supportsEan: true, supportsCatalogCrawl: true },
  { slug: "sevensport", name: "Seven Sport", baseUrl: "https://www.sevensport.com.ar", platform: "vtex", status: "active", verticals: ["deportes"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "topper", name: "Topper", baseUrl: "https://www.topper.com.ar", platform: "vtex", status: "active", verticals: ["deportes"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "fila", name: "Fila AR", baseUrl: "https://www.fila.com.ar", platform: "vtex", status: "active", verticals: ["deportes"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "asics", name: "Asics AR", baseUrl: "https://www.asics.com.ar", platform: "vtex", status: "partial", verticals: ["deportes"], tier: "extended", supportsEan: true, supportsCatalogCrawl: false, reason: "API VTEX devuelve precios ARS y enlaces HTTP 200, pero informa IsAvailable=false y AvailableQuantity=0 en todas las consultas públicas (sin stock verificable vía catálogo)." },
  { slug: "underarmour", name: "Under Armour AR", baseUrl: "https://www.underarmour.com.ar", platform: "vtex", status: "active", verticals: ["deportes"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "farmacity", name: "Farmacity", baseUrl: "https://www.farmacity.com", platform: "vtex", status: "active", verticals: ["farma"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "simplicity", name: "Simplicity", baseUrl: "https://www.simplicity.com.ar", platform: "vtex", status: "active", verticals: ["farma"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "farmaonline", name: "Farmaonline", baseUrl: "https://www.farmaonline.com", platform: "vtex", status: "active", verticals: ["farma"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "farmaplus", name: "Farmaplus", baseUrl: "https://www.farmaplus.com.ar", platform: "vtex", status: "active", verticals: ["farma"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "getthelook", name: "Get The Look", baseUrl: "https://www.getthelook.com.ar", platform: "vtex", status: "active", verticals: ["farma"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "juleriaque", name: "Juleriaque", baseUrl: "https://www.juleriaque.com.ar", platform: "vtex", status: "active", verticals: ["farma"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "pigmento", name: "Pigmento", baseUrl: "https://www.perfumeriaspigmento.com.ar", platform: "vtex", status: "active", verticals: ["farma"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "rouge", name: "Rouge", baseUrl: "https://www.perfumeriasrouge.com", platform: "vtex", status: "active", verticals: ["farma"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "sbs", name: "SBS Librería", baseUrl: "https://www.sbs.com.ar", platform: "vtex", status: "active", verticals: ["libros"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "elmundodeljuguete", name: "El Mundo del Juguete", baseUrl: "https://www.elmundodeljuguete.com.ar", platform: "vtex", status: "active", verticals: ["juguetes"], tier: "extended", crawlDelaySeconds: 1, supportsEan: true, supportsCatalogCrawl: true },
  { slug: "cebra", name: "Jugueterías Cebra", baseUrl: "https://www.cebra.com.ar", platform: "vtex", status: "active", verticals: ["juguetes"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },
  { slug: "puppis", name: "Puppis", baseUrl: "https://www.puppis.com.ar", platform: "vtex", status: "active", verticals: ["mascotas"], tier: "extended", supportsEan: true, supportsCatalogCrawl: true },

  // ── WooCommerce Store API públicas verificadas (hardware/PC, tech, hogar) ──
  { slug: "hardloots", name: "Hardloots", baseUrl: "https://hardloots.com.ar", platform: "woocommerce", status: "active", verticals: ["tech"], tier: "core", supportsCatalogCrawl: true },
  { slug: "katech", name: "Katech", baseUrl: "https://www.katech.com.ar", platform: "woocommerce", status: "active", verticals: ["tech"], tier: "core", supportsCatalogCrawl: true },
  { slug: "scphardstore", name: "SCP Hardstore", baseUrl: "https://www.scphardstore.com", platform: "woocommerce", status: "active", verticals: ["tech"], tier: "core", supportsCatalogCrawl: true },
  { slug: "liontech", name: "Liontech Gaming", baseUrl: "https://www.liontech-gaming.com", platform: "woocommerce", status: "active", verticals: ["tech"], tier: "core", supportsCatalogCrawl: true },
  { slug: "goldentech", name: "Goldentech", baseUrl: "https://www.goldentechstore.com.ar", platform: "woocommerce", status: "active", verticals: ["tech"], tier: "core", supportsCatalogCrawl: true },
  { slug: "xiaomi", name: "Xiaomi Store AR", baseUrl: "https://xiaomistore.com.ar", platform: "woocommerce", status: "active", verticals: ["tech"], tier: "core", supportsCatalogCrawl: true },
  { slug: "cuspide", name: "Cúspide", baseUrl: "https://www.cuspide.com", platform: "woocommerce", status: "active", verticals: ["libros"], tier: "extended", supportsCatalogCrawl: true },
  { slug: "bazarchef", name: "Bazar Chef", baseUrl: "https://www.bazarchef.com.ar", platform: "woocommerce", status: "active", verticals: ["hogar"], tier: "extended", supportsCatalogCrawl: true },
  { slug: "valenziana", name: "Valenziana", baseUrl: "https://www.valenziana.com", platform: "woocommerce", status: "active", verticals: ["hogar"], tier: "extended", searchDisallowedByRobots: true, supportsCatalogCrawl: true },
  { slug: "volcom", name: "Volcom AR", baseUrl: "https://www.volcom.com.ar", platform: "woocommerce", status: "active", verticals: ["deportes", "indumentaria"], tier: "extended", searchDisallowedByRobots: true, supportsCatalogCrawl: true },

  // ── Shopify públicas verificadas ───────────────────────────────────────────
  { slug: "crocs", name: "Crocs AR", baseUrl: "https://www.crocs.com.ar", platform: "shopify", status: "active", verticals: ["deportes", "indumentaria"], tier: "extended", supportsCatalogCrawl: true },

  // ── Lectores HTML / Schema.org verificados (webProviders.ts) ───────────────
  { slug: "gezatek", name: "Gezatek", baseUrl: "https://gezatek.com.ar", platform: "schema_html", status: "active", verticals: ["tech"], tier: "core" },
  { slug: "access", name: "Access", baseUrl: "https://access.com.ar", platform: "schema_html", status: "active", verticals: ["tech"], tier: "core", reason: "Lectura HTML verificada en webProviders (conserva externalId estable); también expone WooCommerce Store API pública." },
  { slug: "mexx", name: "Mexx", baseUrl: "https://www.mexx.com.ar", platform: "schema_html", status: "partial", verticals: ["tech"], tier: "core", reason: "Lectura directa de ficha por microdatos verificada; su listado de búsqueda puede no devolver todas las fichas." },
  { slug: "deffo", name: "Deffo", baseUrl: "https://www.deffo.com.ar", platform: "schema_html", status: "partial", verticals: ["tech"], tier: "core", crawlDelaySeconds: 10, searchDisallowedByRobots: true, reason: "robots.txt bloquea búsqueda (*s=*) y exige Crawl-delay: 10s; solo lectura directa de ficha." },

  // ── Parcialmente compatibles (solo enlace externo / sin API pública estable)
  { slug: "compragamer", name: "Compra Gamer", baseUrl: "https://compragamer.com", platform: "external_only", status: "partial", verticals: ["tech"], tier: "core", reason: "SPA sin API pública documentada; se ofrece acceso externo y resolución de términos al pegar URL." },
  { slug: "gamingcity", name: "Gaming City", baseUrl: "https://www.gamingcity.com.ar", platform: "external_only", status: "partial", verticals: ["tech"], tier: "extended", crawlDelaySeconds: 1, reason: "Catálogo custom HTML sin endpoint JSON público; robots.txt bloquea productos.php?." },
  { slug: "dexus", name: "Dexus", baseUrl: "https://dexus.com.ar", platform: "external_only", status: "partial", verticals: ["tech"], tier: "extended", reason: "robots.txt restringe /api y no expone Search API JSON estándar." },
  { slug: "logg", name: "Logg", baseUrl: "https://logg.com.ar", platform: "external_only", status: "partial", verticals: ["tech"], tier: "extended", reason: "HTML custom sin API JSON pública verificada." },
  { slug: "hypergaming", name: "HyperGaming", baseUrl: "https://hypergaming.com.ar", platform: "external_only", status: "partial", verticals: ["tech"], tier: "extended", reason: "HTML custom sin endpoint JSON público verificado." },
  { slug: "musimundo", name: "Musimundo", baseUrl: "https://www.musimundo.com", platform: "external_only", status: "partial", verticals: ["electro", "tech"], tier: "core", reason: "Sin API VTEX pública; HTML custom." },
  { slug: "sodimac", name: "Sodimac", baseUrl: "https://www.sodimac.com.ar", platform: "external_only", status: "partial", verticals: ["hogar"], tier: "core", reason: "Sin API pública JSON estándar; requiere lectura custom." },
  { slug: "slotone", name: "Slot One", baseUrl: "https://www.slot-one.com.ar", platform: "tiendanube", status: "partial", verticals: ["tech"], tier: "extended", crawlDelaySeconds: 10, reason: "Tiendanube con Crawl-delay: 10s; preparado para lectura directa vía tiendanubeProvider." },

  // ── Bloqueadas por WAF / Cloudflare / 403 / robots.txt ─────────────────────
  { slug: "fullh4rd", name: "FullH4rd", baseUrl: "https://fullh4rd.com.ar", platform: "external_only", status: "blocked", verticals: ["tech"], tier: "core", reason: "Protección Cloudflare/WAF en endpoints automáticos; enlace externo." },
  { slug: "venex", name: "Venex", baseUrl: "https://www.venex.com.ar", platform: "external_only", status: "blocked", verticals: ["tech"], tier: "core", reason: "HTTP 403 WAF; enlace externo." },
  { slug: "maximus", name: "Maximus Gaming", baseUrl: "https://www.maximus.com.ar", platform: "external_only", status: "blocked", verticals: ["tech"], tier: "core", reason: "Protección Cloudflare/WAF; enlace externo." },
  { slug: "mercadositio", name: "Mercado Sitio", baseUrl: "https://www.mercadositio.com", platform: "external_only", status: "blocked", verticals: ["tech"], tier: "extended", reason: "Protección Cloudflare/WAF + Crawl-delay 10s; enlace externo." },
  { slug: "megatone", name: "Megatone", baseUrl: "https://www.megatone.net", platform: "external_only", status: "robots_blocked", verticals: ["electro"], tier: "core", reason: "robots.txt establece Disallow: / para User-agent: *." },
  { slug: "sporting", name: "Sporting", baseUrl: "https://www.sporting.com.ar", platform: "vtex", status: "robots_blocked", verticals: ["deportes"], tier: "extended", reason: "robots.txt bloquea /api/catalog_system para User-agent: *." },
];

export const registryBySlug = new Map(storeRegistry.map((entry) => [entry.slug, entry]));

export function getRegisteredStoreHosts(): string[] {
  const hosts = new Set<string>();
  for (const entry of storeRegistry) {
    try {
      hosts.add(new URL(entry.baseUrl).hostname.replace(/^www\./, "").toLowerCase());
    } catch {
      // ignore invalid
    }
  }
  return Array.from(hosts);
}

const VERTICAL_PATTERNS: Array<[StoreVertical, RegExp]> = [
  [
    "tech",
    /\b(rtx|gtx|rx|gpu|cpu|ryzen|intel|core\s?i[3579]|placa|video|geforce|radeon|notebook|laptop|macbook|iphone|ipad|samsung\s?galaxy|galaxy\s?[asmf]\d|motorola|moto\s?[eg]|xiaomi|redmi|poco|celular|smartphone|tablet|monitor|teclado|mouse|auricular|auriculares|parlante|jbl|ssd|nvme|hdd|disco|ram|ddr[345]|mother|motherboard|fuente|gabinete|cooler|watercooler|impresora|router|wifi|webcam|microfono|joystick|playstation|ps5|xbox|nintendo|switch|consola|gamer|gaming|logitech|razer|corsair|kingston|asus|msi|gigabyte|zotac|sapphire|lenovo|hp|dell|acer|apple|sony)\b/,
  ],
  [
    "electro",
    /\b(heladera|freezer|lavarropas|lavasecarropas|secarropas|lavavajillas|aire\s?acondicionado|split|inverter|calefactor|estufa|ventilador|microondas|horno|cocina|anafe|campana|termotanque|calefon|pava|cafetera|licuadora|tostadora|batidora|procesadora|freidora|airfryer|aspiradora|plancha|smart\s?tv|televisor|\btv\b|qled|oled|uhd|afeitadora|depiladora|secador|planchita|whirlpool|drean|bgh|philips|electrolux|gafa|patrick|philco|noblex|atma|liliana|oster|tcl|hisense|bosh)\b/,
  ],
  [
    "hogar",
    /\b(taladro|amoladora|sierra|atornillador|herramienta|bosch|makita|dewalt|stanley|black\s?decker|colchon|sommier|almohada|sabana|toalla|acolchado|silla|mesa|escritorio|sillon|placard|pintura|latex|esmalte|griferia|inodoro|bacha|porcelanato|ceramica|olla|sarten|cacerola|bazar|vaso|plato|lampara|cortina|simmons|arredo)\b/,
  ],
  [
    "deportes",
    /\b(zapatilla|zapatillas|botin|botines|ojota|ojotas|crocs|running|camiseta|short|calza|buzo|campera|mochila|pelota|bicicleta|raqueta|nike|adidas|puma|topper|fila|asics|reebok|new\s?balance|under\s?armour|vans|converse|salomon|volcom|deport)\b/,
  ],
  [
    "indumentaria",
    /\b(remera|jean|pantalon|camisa|vestido|pollera|sweater|saco|tapado|abrigo|chomba|cartera|bolso|billetera|ropa|indumentaria|bebe|infantil)\b/,
  ],
  [
    "farma",
    /\b(perfume|fragancia|eau\s?de|shampoo|acondicionador|crema|protector\s?solar|maquillaje|labial|serum|dermocosmetica|desodorante|pañal|panal|farmacia|vitamina)\b/,
  ],
  ["libros", /\b(libro|novela|manga|comic|editorial|autor|diccionario)\b/],
  ["juguetes", /\b(juguete|lego|playmobil|barbie|hot\s?wheels|muñeca|muneca|rompecabezas|puzzle|juego\s?de\s?mesa)\b/],
  ["mascotas", /\b(perro|gato|mascota|royal\s?canin|pro\s?plan|piedritas|correa\s?perro|rascador)\b/],
  ["automotor", /\b(neumatico|cubierta|bateria\s?auto|aceite\s?motor|escobilla|auto|moto|pirelli|bridgestone|michelin|goodyear)\b/],
];

export function inferRelevantVerticals(query: string): StoreVertical[] {
  const norm = normalizeProductName(query);
  const matched = new Set<StoreVertical>();
  for (const [vertical, re] of VERTICAL_PATTERNS) {
    if (re.test(norm)) matched.add(vertical);
  }
  if (matched.size === 0) {
    return ["tech", "electro", "hogar", "general"];
  }
  return Array.from(matched);
}

/**
 * Selecciona los slugs de tiendas a consultar en vivo según el vertical de la
 * query y el alcance (`core` = rápido/interactivo; `all` = todas las compatibles).
 */
export function selectActiveStoreSlugs(opts: {
  query: string;
  scope: "core" | "all";
  isEan?: boolean;
  includeFravega?: boolean;
}): { selected: string[]; totalAvailable: number } {
  const fravegaAllowed = opts.includeFravega ?? process.env.FRAVEGA_ENABLED === "true";
  const candidates = storeRegistry.filter((entry) => {
    if (entry.platform === "external_only" || entry.platform === "api") return false;
    if (entry.status === "robots_blocked") return false;
    if (entry.status === "blocked") {
      return entry.slug === "fravega" && fravegaAllowed;
    }
    if (entry.status === "partial" && entry.platform !== "schema_html") return false;
    if (entry.searchDisallowedByRobots) return false;
    if (opts.isEan && !entry.supportsEan) return false;
    return true;
  });

  if (opts.isEan) {
    const coreEan = opts.scope === "core"
      ? candidates.filter((c) => c.tier === "core")
      : candidates;
    return { selected: coreEan.map((c) => c.slug), totalAvailable: candidates.length };
  }

  const verticals = new Set(inferRelevantVerticals(opts.query));
  const matchingVertical = candidates.filter((entry) =>
    entry.verticals.some((v) => verticals.has(v)),
  );
  const pool = matchingVertical.length > 0 ? matchingVertical : candidates;

  if (opts.scope === "all") {
    return { selected: pool.map((c) => c.slug), totalAvailable: pool.length };
  }

  // En modo interactivo ("core"), priorizamos tier core + hasta 6 tiendas
  // extended del vertical para mantener respuestas rápidas sin saturar serverless.
  const core = pool.filter((c) => c.tier === "core");
  const extended = pool.filter((c) => c.tier === "extended");
  const selected = core.length >= 12 ? core : [...core, ...extended.slice(0, 12 - core.length)];
  return { selected: selected.map((c) => c.slug), totalAvailable: pool.length };
}

export function getStoreRegistrySummary() {
  const active = storeRegistry.filter((s) => s.status === "active");
  const partial = storeRegistry.filter((s) => s.status === "partial");
  const blocked = storeRegistry.filter((s) => s.status === "blocked");
  const robotsBlocked = storeRegistry.filter((s) => s.status === "robots_blocked");
  return {
    total: storeRegistry.length,
    activeCount: active.length,
    partialCount: partial.length,
    blockedCount: blocked.length,
    robotsBlockedCount: robotsBlocked.length,
    byPlatform: storeRegistry.reduce<Record<string, number>>((acc, s) => {
      acc[s.platform] = (acc[s.platform] ?? 0) + 1;
      return acc;
    }, {}),
    stores: storeRegistry,
  };
}
