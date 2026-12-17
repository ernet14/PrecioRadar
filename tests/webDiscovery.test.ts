import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { comparisonTerms, linkTerms, loggedTerms } from "../src/lib/searchTerms";
import { merchantPage, webStores } from "../src/lib/webStores";
import { getCanonicalProductKey } from "../src/lib/utils/text";
import { isAllowedOutboundUrl } from "../src/lib/utils/input";
import { candidateLinks, limitedText, parseMerchantProduct, webProviders } from "../src/providers/stores/webProviders";
import { discoverWeb, externalLink } from "../src/services/webDiscoveryService";
import { mercadoLibreProvider } from "../src/providers/stores/mercadoLibreProvider";
import { searchProducts } from "../src/services/searchService";

const original = globalThis.fetch;
const vars = ["DATABASE_URL", "DIRECT_URL", "BRAVE_SEARCH_API_KEY", "WEB_SEARCH_DAILY_LIMIT",
  "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "MERCADOLIBRE_SEARCH_ENABLED",
  "MERCADOLIBRE_ACCESS_TOKEN", "WEB_DISCOVERY_DISABLED"];
const originalEnv = new Map(vars.map(k => [k, process.env[k]]));
test.beforeEach(() => { for (const k of vars) delete process.env[k]; });
afterEach(() => {
  globalThis.fetch = original;
  for (const [k, v] of originalEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const title = "Placa MSI GeForce RTX 5070 VENTUS 2X OC 12GB";
const url = "https://gezatek.com.ar/placas/msi-rtx-5070-ventus-2x-oc-12gb-8810.html";
const ml = "https://articulo.mercadolibre.com.ar/MLA-123456789-msi-rtx-5070-ventus-2x-oc-12gb-_JM";
const access = "https://access.com.ar/producto/vga-12gb-rtx-5070-msi-ventus-2x-oc/";
const accessPage = '<link rel="canonical" href="' + access + '"><h1>VGA 12GB RTX 5070 MSI VENTUS 2X OC</h1>' +
  '<meta property="og:type" content="product"><meta property="product:price:amount" content="2617682.1">' +
  '<meta property="product:price:currency" content="ARS"><meta property="product:availability" content="instock">';
const page = (fields = {}) => '<h1>' + title + '</h1><link rel="canonical" href="' + url + '">' +
  '<script type="application/ld+json">' + JSON.stringify({ "@type": "Product", name: title,
    offers: { "@type": "Offer", url, price: "1749990.00", priceCurrency: "ARS",
      availability: "https://schema.org/InStock", ...fields } }) + "</script>12 cuotas de $42";
const listing = (href: string) => '<a href="' + href + '">Ficha</a>';
const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });
const mlItem = { title, id: "MLA123456789", price: 1900000, condition: "new",
  currency_id: "ARS", available_quantity: 1, permalink: ml };

test("Sólo publica una ficha con precio total ARS y stock explícito", () => {
  assert.equal(parseMerchantProduct(url, page())?.price, 1749990);
  assert.equal(parseMerchantProduct(url, page({ availability: "OutOfStock" }))?.available, false);
  for (const bad of [{ availability: "" }, { price: "1.234,5" }, { price: 0 }, { priceCurrency: "USD" },
    { "@type": "AggregateOffer" }, { itemCondition: "UsedCondition" }, { url: access },
    { priceSpecification: { "@type": "UnitPriceSpecification", price: 42 } }]) {
    assert.equal(parseMerchantProduct(url, page(bad)), null);
  }
  assert.equal(parseMerchantProduct(url, page().replace('<h1>', '<h1>Otra ')), null);
  assert.equal(parseMerchantProduct(access, accessPage)?.price, 2617682.1);
});

test("No sigue enlaces arbitrarios, de carrito, subdominios o credenciales", async () => {
  const seen: string[] = [];
  globalThis.fetch = async input => { seen.push(String(input)); return html(""); };
  for (const value of ["http://127.0.0.1/abc", "https://[::1]/x", "https://me:pass@access.com.ar/producto/x/",
    "https://access.com.ar:9000/producto/x/", "https://access.com.ar.ejemplo.org/producto/x/",
    "https://access.com.ar/admin/ejemplo/", "https://access.com.ar/producto/%2Fetc/"]) {
    assert.equal(merchantPage(value), null);
    assert.equal(await webProviders[1].getProductByUrl(value), null);
  }
  assert.equal(externalLink("https://127.0.0.1/abc"), null);
  assert.equal(isAllowedOutboundUrl(url), true);
  assert.equal(isAllowedOutboundUrl(url + "?action=buy"), false);
  assert.equal(merchantPage(url + "?utm_source=test")?.url, url);
  assert.deepEqual(candidateLinks(webStores[0], listing(url) + listing(url) + listing(access) +
    listing(url + "?add-to-cart=2"), "RTX 5070"), [url]);
  assert.deepEqual(await webProviders[2].searchProducts("rtx 5070"), []);
  assert.deepEqual(seen, []);
  assert.equal(await limitedText(html("excede"), 3), "");
});

test("Conserva el modelo del enlace y descarta números de publicación y rastreo", () => {
  assert.equal(linkTerms(ml + "?token=privado#hash"), "msi rtx 5070 ventus 2x oc 12gb");
  assert.equal(linkTerms("https://www.mercadolibre.com.ar/p/MLA1234567"), "");
  assert.equal(loggedTerms("https://otra.com.ar/producto/ssd-kingston-1tb?sid=privado"), "ssd kingston 1tb");
  assert.equal(loggedTerms("correo@ejemplo.com"), "");
  assert.equal(comparisonTerms(title), "msi rtx 5070 ventus 2x oc 12gb");
});

test("El mismo modelo conserva una ficha. Otras variantes quedan separadas", () => {
  const key = (name: string) => getCanonicalProductKey({ name, brand: "MSI" });
  assert.ok(key(title));
  assert.equal(key(title), key("VGA 12GB RTX5070 MSI Ventus 2X OC"));
  for (const variant of ["3X", "Ti", "16GB", "White", "Sin OC", "Notebook"]) {
    const different = variant === "3X" ? title.replace("2X", "3X") :
      variant === "16GB" ? title.replace("12GB", "16GB") :
      variant === "Ti" ? title.replace("5070", "5070 Ti") :
      variant === "Sin OC" ? title.replace(" OC", "") : variant + " " + title;
    assert.notEqual(key(title), key(different));
  }
});

test("Un enlace de Mercado Libre suma ofertas del mismo producto sin activar la búsqueda general", async () => {
  process.env.MERCADOLIBRE_ACCESS_TOKEN = "test";
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    calls.push(u);
    if (u === "https://api.mercadolibre.com/items/MLA123456789") return Response.json(mlItem);
    if (u.startsWith("https://gezatek.com.ar/buscar/")) return html(listing(url));
    if (u === url) { assert.equal(init?.redirect, "error"); return html(page()); }
    if (u.startsWith("https://access.com.ar/?")) return html(listing(access));
    if (u === access) return html(accessPage);
    return Response.json([]);
  };
  const result = await searchProducts(ml + "?key=privado");
  assert.equal(result.total, 1);
  assert.equal(result.usedDemoFallback, false);
  assert.deepEqual(result.exactMatches[0].product.offers.map(o => o.store?.slug), ["gezatek", "mercadolibre", "access"]);
  assert.ok(!calls.some(u => u.includes("privado") || u.includes("/sites/") || u.includes("brave.com")));
  assert.throws(() => mercadoLibreProvider.normalizeProductData({ ...mlItem, currency_id: "USD" }));
});

test("Si falla Mercado Libre busca por modelo sin inventar un precio ni mostrar una demo", async () => {
  globalThis.fetch = async input => {
    if (String(input).startsWith("https://gezatek.com.ar/buscar/")) return html(listing(url));
    if (String(input) === url) return html(page());
    return Response.json([]);
  };
  const result = await searchProducts(ml);
  assert.equal(result.exactMatches[0]?.bestOffer?.store?.slug, "gezatek");
  assert.equal(result.usedDemoFallback, false);
  const none = await searchProducts("Samsung A55");
  assert.equal(none.usedDemoFallback, false);
  assert.equal(none.total, 0);
});

test("Brave sólo con clave y cupo. Un snippet inventado nunca se vuelve precio", async () => {
  process.env.BRAVE_SEARCH_API_KEY = "prueba";
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    requests.push(u);
    if (u === url) return html(page());
    if (u.startsWith("https://api.search.brave.com/")) {
      assert.equal(new Headers(init?.headers).get("X-Subscription-Token"), "prueba");
      return Response.json({ web: { results: [{ url, description: "$1" },
        { url: "https://otra.com.ar/producto/placa?ref=abc", description: "$10" }, { url: "http://localhost/x" }] } });
    }
    return Response.json([]);
  };
  await discoverWeb("tarjeta grafica");
  assert.equal(requests.length, 0);
  process.env.WEB_SEARCH_DAILY_LIMIT = "1";
  const result = await discoverWeb("tarjeta grafica");
  assert.equal(result.products[0]?.price, 1749990);
  assert.deepEqual(result.links.map(l => l.url), ["https://otra.com.ar/producto/placa"]);
  await discoverWeb("segundo producto");
  assert.equal(requests.length, 2);
  assert.equal(requests[1], url);
});

test("La tanda semanal prioriza sólo modelos repetidos y nunca propaga texto adicional", async () => {
  const { repeatedModels } = await import("../src/services/densifyService");
  assert.deepEqual(repeatedModels(["RTX5070", "mi correo privado rtx 5070", "Galaxy A55", "iphone 16 pro",
    "iphone 16 pro oferta", "https://ejemplo.com/cuenta", "un nombre", "un nombre"]),
    ["rtx 5070", "iphone 16 pro"]);
});

test("Una búsqueda amplia prioriza fichas comparables aunque estén al final de la lista", async () => {
  globalThis.fetch = async input => {
    const u = String(input);
    if (u.startsWith("https://gezatek.com.ar/buscar/")) return html(
      listing(url.replace("msi", "otro").replace("ventus", "turbo")) +
      listing(url.replace("msi", "asus").replace("ventus", "prime")) + listing(url));
    if (u.startsWith("https://access.com.ar/?")) return html(listing(access));
    if (u === access) return html(accessPage);
    if (u === url) return html(page());
    return Response.json([]);
  };
  const matches = await searchProducts("RTX 5070");
  assert.equal(matches.exactMatches[0].product.offers.length, 2);
});
