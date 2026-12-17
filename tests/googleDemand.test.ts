import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import test, { afterEach, beforeEach } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GET } from "../src/app/buscar/google/route";
import { GET as densify } from "../src/app/api/internal/densify/route";
import { ExploreWeb } from "../src/components/search/ExploreWeb";
import { googleEngineId, productSearchEngines } from "../src/lib/productSearchEngines";
import { getCanonicalProductKey } from "../src/lib/utils/text";
import { mixGoogleDemand, rankGoogleDemand, readGoogleDemand } from "../src/services/googleDemandService";
import { discoverWeb } from "../src/services/webDiscoveryService";
import type { SearchResult } from "../src/types";

const fetchOriginal = globalThis.fetch;
const envKeys = ["GSC_DEMAND_ENABLED", "GSC_SITE_URL", "GSC_SERVICE_ACCOUNT_EMAIL", "GSC_PRIVATE_KEY",
  "NEXT_PUBLIC_GOOGLE_PSE_ID", "WEB_DISCOVERY_DISABLED", "CRON_SECRET",
  "BRAVE_SEARCH_API_KEY", "WEB_SEARCH_DAILY_LIMIT", "DATABASE_URL", "DIRECT_URL",
  "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "NODE_ENV"];
const initial = new Map(envKeys.map(key => [key, process.env[key]]));
beforeEach(() => {
  for (const key of envKeys) delete process.env[key];
  globalThis.fetch = async () => { throw Error("Red no permitida en prueba"); };
});
afterEach(() => {
  for (const [key, value] of initial) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.fetch = fetchOriginal;
});

const request = (q: string) => new Request("https://www.precio-radar.com/buscar/google?" + q);
const googleId = "abcdef01234567890";
const row = (query: string, impressions: number, clicks = 0) => ({ keys: [query], impressions, clicks });

test("Sin credenciales hay accesos a Google y Brave, sin llamados de servidor", () => {
  const sites = productSearchEngines("RTX 5070");
  assert.deepEqual(sites.map(s => new URL(s.url).hostname), ["www.google.com", "search.brave.com"]);
  assert.equal(new URL(sites[0].url).searchParams.get("q"), "rtx 5070 precio Argentina");
  const response = GET(request("q=rtx+5070"));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("Location"), sites[0].url);
  process.env.NEXT_PUBLIC_GOOGLE_PSE_ID = 'abc"><script>';
  assert.equal(googleEngineId(), "");
});

test("Google integrado usa sólo la consulta normalizada, separado de los precios", async () => {
  process.env.NEXT_PUBLIC_GOOGLE_PSE_ID = googleId;
  assert.equal(productSearchEngines("RTX 5070")[0].url, "/buscar/google?q=rtx+5070");
  const clean = GET(request("q=RTX%205070&utm_medium=extra"));
  assert.equal(clean.status, 303);
  assert.equal(clean.headers.get("Location"), "/buscar/google?q=rtx+5070");
  const response = GET(request("q=rtx+5070"));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  assert.match(response.headers.get("x-robots-tag") ?? "", /noindex/);
  const html = await response.text();
  assert.ok(html.includes("https://cse.google.com/cse.js?cx=" + googleId));
  assert.match(html, /gcse-searchresults-only/);
  assert.doesNotMatch(html, /ut[m]_|access_token|BRAVE_SEARCH|GSC_PRIVATE/);
});

test("URLs, correos, teléfonos, consultas duplicadas e inyección no pasan a los motores", () => {
  for (const term of ["https://example.com/p?token=abc", "nombre@empresa.com", "mi dni 12345678",
    "llamame al 11 4444 5555", "<script>hola</script>", "clave privada"]) {
    assert.deepEqual(productSearchEngines(term), []);
    assert.equal(GET(request("q=" + encodeURIComponent(term))).status, 400);
  }
  assert.equal(GET(request("q=rtx+5070&q=otra")).status, 400);
});

test("Demanda agregada por modelo y variante, sin transmitir el texto de origen", () => {
  assert.deepEqual(rankGoogleDemand([
    row("RTX5070 precio", 3), row("comprar rtx 5070", 4, 1), row("rtx 5070 ti", 9),
    row("funda iphone 16", 200), row("para ana@example.com heladera whirlpool", 99),
    row("iphone 16 pro 256 gb precio", 13, 3), row("iphone 16 pro 128gb", 4),
    row("taladro Bosch precio", 6), row("OFERTA FALSA XYZ", 50), row("heladera whirlpool", 1, 50),
  ]), ["iphone 16 pro 256gb", "rtx 5070", "rtx 5070 ti", "taladro bosch"]);
});

test("La tanda conserva sus tres primeros términos y su cupo, evita modelos duplicados", () => {
  const list = ["RTX5070", "notebook", "heladera", ...Array.from({ length: 27 }, (_, i) => "base " + i)];
  const models = ["rtx 5070", "iphone 16", "iphone 16", "ryzen 5 5600", "heladera whirlpool", "galaxy a55"];
  const mixed = mixGoogleDemand(list, models);
  assert.equal(mixed.length, list.length);
  assert.deepEqual(mixed.slice(0, 6), ["RTX5070", "notebook", "heladera", "iphone 16", "ryzen 5 5600", "heladera whirlpool"]);
  assert.equal(mixGoogleDemand(list.slice(0, 5), models)[3], "iphone 16");
  assert.deepEqual(mixGoogleDemand(list.slice(0, 4), models), list.slice(0, 4));
  assert.deepEqual(mixGoogleDemand(list, []), list);
});

test("Faltan claves o sitio permitido, o cron sin autorización, no se abre ninguna conexión", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({}); };
  assert.equal((await readGoogleDemand()).status, "disabled");
  process.env.GSC_DEMAND_ENABLED = "true";
  process.env.GSC_SITE_URL = "https://otro.com/";
  process.env.GSC_PRIVATE_KEY = "invalid";
  process.env.GSC_SERVICE_ACCOUNT_EMAIL = "a@b.iam.gserviceaccount.com";
  assert.equal((await readGoogleDemand()).status, "unconfigured");
  process.env.GSC_SITE_URL = "sc-domain:precio-radar.com";
  process.env.CRON_SECRET = "prueba";
  const response = await densify(new Request("https://www.precio-radar.com/api/internal/densify"));
  assert.equal(response.status, 401);
  process.env.WEB_DISCOVERY_DISABLED = "true";
  assert.equal((await readGoogleDemand()).status, "disabled");
  assert.equal(calls, 0);
});

test("Search Console usa únicamente lectura para Argentina y evita una segunda ejecución", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.GSC_DEMAND_ENABLED = "true";
  process.env.GSC_SITE_URL = "sc-domain:precio-radar.com";
  process.env.GSC_SERVICE_ACCOUNT_EMAIL = "test@ejemplo.iam.gserviceaccount.com";
  process.env.GSC_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString().replaceAll("\n", "\\n");
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    if (url === "https://oauth2.googleapis.com/token") {
      const jwt = new URLSearchParams(String(init.body)).get("assertion")!;
      const [head, body, signature] = jwt.split(".");
      assert.ok(verify("RSA-SHA256", Buffer.from(head + "." + body), publicKey, Buffer.from(signature, "base64url")));
      const claim = JSON.parse(Buffer.from(body, "base64url").toString());
      assert.equal(claim.scope, "https://www.googleapis.com/auth/webmasters.readonly");
      return Response.json({ access_token: "test" });
    }
    assert.equal(url, "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aprecio-radar.com/searchAnalytics/query");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer test");
    const payload = JSON.parse(String(init.body));
    assert.equal(payload.dimensionFilterGroups[0].filters[0].expression, "arg");
    assert.equal(payload.dataState, "final");
    assert.deepEqual(payload.dimensions, ["query"]);
    assert.equal(payload.rowLimit, 500);
    return Response.json({ rows: [row("precio galaxy a55 128 gb", 10)] });
  };
  assert.deepEqual(await readGoogleDemand(), { status: "ok", models: ["galaxy a55 128gb"] });
  assert.equal((await readGoogleDemand()).status, "limited");
  assert.equal(calls, 2);
});

function withMockUpstash(opts: { cooldownOk?: boolean; dailyCount?: number; fail?: boolean } = {}) {
  process.env.UPSTASH_REDIS_REST_URL = "https://mock-upstash.test";
  process.env.UPSTASH_REDIS_REST_TOKEN = "mock-upstash-token-secret";
  const reply = (args: unknown[]) => {
    const cmd = String(args[0] ?? "").toUpperCase();
    if (cmd === "SET") return { result: opts.cooldownOk === false ? null : "OK" };
    if (cmd === "EVAL") return { result: opts.dailyCount ?? 1 };
    return { result: "OK" };
  };
  return (url: string, init?: RequestInit): Response | null => {
    if (!url.startsWith("https://mock-upstash.test")) return null;
    if (opts.fail) return new Response("redis down", { status: 500 });
    const body = typeof init?.body === "string" ? init.body : "[]";
    const parsed = JSON.parse(body);
    if (url.endsWith("/pipeline") && Array.isArray(parsed)) {
      return Response.json(parsed.map((item) => reply(Array.isArray(item) ? item : [])));
    }
    return Response.json(reply(Array.isArray(parsed) ? parsed : []));
  };
}

function captureLogs() {
  const lines: string[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  const record = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  console.log = record;
  console.warn = record;
  console.error = record;
  return {
    lines,
    restore() {
      console.log = orig.log;
      console.warn = orig.warn;
      console.error = orig.error;
    },
  };
}

test("Search Console y OAuth manejan 401, 429, 503, timeout, lista vacía, cupo y guarda caída sin filtrar secretos", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const setupGsc = () => {
    process.env.GSC_DEMAND_ENABLED = "true";
    process.env.GSC_SITE_URL = "sc-domain:precio-radar.com";
    process.env.GSC_SERVICE_ACCOUNT_EMAIL = "svc@ejemplo.iam.gserviceaccount.com";
    process.env.GSC_PRIVATE_KEY = pem;
  };
  const secretToken = "ya29.super-secret-oauth-token";
  const logs = captureLogs();
  try {
    // 1. Guarda no disponible en producción sin Upstash
    setupGsc();
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    assert.deepEqual(await readGoogleDemand(), { status: "unavailable", models: [] });

    // 2. Guarda Upstash con error 500
    let redis = withMockUpstash({ fail: true });
    globalThis.fetch = async (u, init) => redis(String(u), init) ?? new Response("unexpected", { status: 500 });
    assert.deepEqual(await readGoogleDemand(), { status: "unavailable", models: [] });

    // 3. Límite diario agotado
    redis = withMockUpstash({ dailyCount: 2 });
    assert.deepEqual(await readGoogleDemand(), { status: "limited", models: [] });

    // 4. OAuth 401 y 503
    redis = withMockUpstash();
    for (const status of [401, 503]) {
      globalThis.fetch = async (u, init) => {
        const r = redis(String(u), init);
        if (r) return r;
        return new Response(`error ${status} sensitive-ana@example.com`, { status });
      };
      assert.deepEqual(await readGoogleDemand(), { status: "unavailable", models: [] });
    }

    // 5. Search Console 401, 429, 503, timeout y lista vacía
    for (const mode of [401, 429, 503, "timeout", "empty"] as const) {
      globalThis.fetch = async (u, init) => {
        const url = String(u);
        const r = redis(url, init);
        if (r) return r;
        if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: secretToken });
        if (mode === "timeout") throw new DOMException("The operation timed out", "TimeoutError");
        if (mode === "empty") return Response.json({});
        return new Response(`gsc ${mode} private-query@example.com`, { status: mode });
      };
      const res = await readGoogleDemand();
      if (mode === "empty") assert.deepEqual(res, { status: "ok", models: [] });
      else assert.deepEqual(res, { status: "unavailable", models: [] });
    }

    const joined = logs.lines.join("\n");
    assert.doesNotMatch(joined, /PRIVATE KEY|super-secret-oauth-token|mock-upstash-token-secret|@example\.com/);
  } finally {
    logs.restore();
  }
});

test("Brave Search API maneja 401, 429, 503, timeout, vacío, cupo, guarda caída y rechaza datos sensibles", async () => {
  const braveSecret = "BSA-super-secret-test-key";
  const logs = captureLogs();
  try {
    process.env.BRAVE_SEARCH_API_KEY = braveSecret;
    process.env.WEB_SEARCH_DAILY_LIMIT = "30";

    // Guarda no disponible en producción sin Upstash
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    let braveCalls = 0;
    globalThis.fetch = async (u) => {
      if (String(u).startsWith("https://api.search.brave.com/")) braveCalls++;
      return Response.json({});
    };
    assert.deepEqual((await discoverWeb("cafetera expreso")).links, []);
    assert.equal(braveCalls, 0);

    // Términos no permitidos (EAN, URL, correo, teléfono) no salen a Brave
    let redis = withMockUpstash();
    globalThis.fetch = async (u, init) => {
      const r = redis(String(u), init);
      if (r) return r;
      if (String(u).startsWith("https://api.search.brave.com/")) braveCalls++;
      return Response.json({ web: { results: [] } });
    };
    for (const blocked of ["7891129576698", "https://tienda.com.ar/p/x?token=1", "ana@example.com", "11 5555 6666"]) {
      assert.deepEqual((await discoverWeb(blocked)).links, []);
    }
    assert.equal(braveCalls, 0);

    // Límite diario agotado
    redis = withMockUpstash({ dailyCount: 31 });
    assert.deepEqual((await discoverWeb("cafetera expreso")).links, []);
    assert.equal(braveCalls, 0);

    // 401, 429, 503, timeout y lista vacía
    redis = withMockUpstash({ dailyCount: 1 });
    for (const mode of [401, 429, 503, "timeout", "empty"] as const) {
      globalThis.fetch = async (u, init) => {
        const url = String(u);
        const r = redis(url, init);
        if (r) return r;
        if (url.startsWith("https://api.search.brave.com/")) {
          braveCalls++;
          if (mode === "timeout") throw new DOMException("Timed out", "TimeoutError");
          if (mode === "empty") return Response.json({ web: { results: [] } });
          return new Response(`brave ${mode} ${braveSecret}`, { status: mode });
        }
        return Response.json({});
      };
      const out = await discoverWeb("cafetera expreso");
      assert.deepEqual(out.links, []);
      assert.deepEqual(out.products, []);
    }
    assert.equal(braveCalls, 5);

    const joined = logs.lines.join("\n");
    assert.doesNotMatch(joined, /BSA-super-secret-test-key|mock-upstash-token-secret/);
    assert.match(joined, /401/);
    assert.match(joined, /429/);
    assert.match(joined, /503/);
  } finally {
    logs.restore();
  }
});

test("densify con offset o limit no consulta Google Search Console", async () => {
  process.env.CRON_SECRET = "cron-local-test";
  process.env.GSC_DEMAND_ENABLED = "true";
  process.env.GSC_SITE_URL = "sc-domain:precio-radar.com";
  process.env.GSC_SERVICE_ACCOUNT_EMAIL = "svc@ejemplo.iam.gserviceaccount.com";
  process.env.GSC_PRIVATE_KEY = "placeholder";
  let googleCalls = 0;
  globalThis.fetch = async (u) => {
    const url = String(u);
    if (url.includes("googleapis.com")) googleCalls++;
    return Response.json([]);
  };
  for (const qs of ["offset=0", "limit=10"]) {
    const resp = await densify(new Request(`https://www.precio-radar.com/api/internal/densify?${qs}`, {
      headers: { Authorization: "Bearer cron-local-test" },
    }));
    const body = await resp.json();
    assert.equal(body.googleDemand?.status, "skipped");
    assert.equal(body.googleDemand?.included, 0);
  }
  assert.equal(googleCalls, 0);
});

test("ExploreWeb deriva consulta segura sin filtrar URLs, correos ni EANs crudos y distingue procedencia Brave", () => {
  const baseResult = (overrides: Partial<SearchResult>): SearchResult => ({
    query: "",
    detectedType: "text",
    status: "ready",
    total: 0,
    exactMatches: [],
    similarMatches: [],
    usedDemoFallback: false,
    searchedAt: new Date("2026-12-17T00:00:00.000Z"),
    ...overrides,
  });

  // URL pegada sin modelo identificado -> no renderiza nada
  assert.equal(renderToStaticMarkup(createElement(ExploreWeb, {
    result: baseResult({ detectedType: "mercadolibre_url", query: "https://articulo.mercadolibre.com.ar/MLA-1?token=privado" }),
  })), "");

  // EAN sin coincidencia -> no envía dígitos a Google/Brave
  assert.equal(renderToStaticMarkup(createElement(ExploreWeb, {
    result: baseResult({ query: "7891129576698", comparisonQuery: "7891129576698" }),
  })), "");

  // EAN con producto real validado -> deriva el nombre comercial seguro
  const matchedEan = renderToStaticMarkup(createElement(ExploreWeb, {
    result: baseResult({
      query: "7891129576698",
      comparisonQuery: "7891129576698",
      total: 1,
      exactMatches: [{
        matchType: "exact",
        score: 100,
        bestOffer: { id: "o1", productId: "p1", storeId: "s1", title: "Heladera Whirlpool WRM45B1", price: 900000, currency: "ARS", condition: "NEW", productUrl: "https://cetrogar.com.ar/p", available: true, isDemo: false },
        product: { id: "p1", slug: "ean-7891129576698", name: "Heladera Whirlpool WRM45B1", normalizedName: "heladera whirlpool wrm45b1", categoryId: "c1", isDemo: false, offers: [] },
      }],
    }),
  }));
  assert.match(matchedEan, /heladera\+whirlpool\+wrm45b1/i);
  assert.doesNotMatch(matchedEan, /7891129576698/);

  // EAN con coincidencia solo demo -> no deriva ni renderiza enlaces externos
  assert.equal(renderToStaticMarkup(createElement(ExploreWeb, {
    result: baseResult({
      query: "7891129576698",
      comparisonQuery: "7891129576698",
      total: 1,
      exactMatches: [{
        matchType: "exact",
        score: 100,
        bestOffer: { id: "o-demo", productId: "p-demo", storeId: "s-demo", title: "Heladera Demo", price: 1000, currency: "ARS", condition: "NEW", productUrl: "https://demo.invalid/p", available: true, isDemo: true },
        product: { id: "p-demo", slug: "demo", name: "Heladera Demo", normalizedName: "heladera demo", categoryId: "c1", isDemo: true, offers: [] },
      }],
    }),
  })), "");

  // Texto sin comparisonQuery + enlace de Brave -> muestra Google, Brave Search, links V2 y etiqueta Brave
  const withBrave = renderToStaticMarkup(createElement(ExploreWeb, {
    result: baseResult({
      query: "RTX 5070",
      webLinks: [{ url: "https://comercio-ejemplo.com.ar/placa/rtx-5070", host: "comercio-ejemplo.com.ar" }],
    }),
  }));
  assert.match(withBrave, /www\.google\.com\/search\?q=rtx\+5070\+precio\+Argentina/);
  assert.match(withBrave, /search\.brave\.com\/search\?q=rtx\+5070\+precio\+Argentina/);
  assert.match(withBrave, /Compra Gamer en Google/);
  assert.match(withBrave, /Enlaces de Brave sin precio verificado/);

  // Con NEXT_PUBLIC_GOOGLE_PSE_ID -> enlace interno /buscar/google
  process.env.NEXT_PUBLIC_GOOGLE_PSE_ID = googleId;
  const withPse = renderToStaticMarkup(createElement(ExploreWeb, {
    result: baseResult({ query: "RTX 5070", comparisonQuery: "rtx 5070" }),
  }));
  assert.match(withPse, /href="\/buscar\/google\?q=rtx\+5070"/);
  assert.match(withPse, /Google en tiendas/);
});

test("Variantes y accesorios clave permanecen separados en identidad y en demanda", () => {
  assert.notEqual(
    getCanonicalProductKey({ name: "Placa MSI RTX 5070 Ventus 2X 12GB", brand: "MSI" }),
    getCanonicalProductKey({ name: "Placa MSI RTX 5070 Ti Ventus 2X 16GB", brand: "MSI" }),
  );
  assert.notEqual(
    getCanonicalProductKey({ name: "Apple iPhone 16 Pro 128 GB", brand: "Apple" }),
    getCanonicalProductKey({ name: "Apple iPhone 16 Pro 256 GB", brand: "Apple" }),
  );
  assert.deepEqual(
    rankGoogleDemand([
      row("taladro bosch gsb 13", 12),
      row("mecha para taladro bosch 8mm", 80),
      row("iphone 16 pro 128 gb", 10),
      row("iphone 16 pro 256 gb", 10),
    ]),
    ["taladro bosch", "iphone 16 pro 128gb", "iphone 16 pro 256gb"],
  );
});
