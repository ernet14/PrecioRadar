import { sign } from "node:crypto";
import { ALL_DENSIFY_QUERIES } from "@/data/densifyQueries";
import { acquireCronRunGuard } from "@/lib/cronRunGuard";
import { productSearchTerms } from "@/lib/productSearchEngines";

const scope = "https://www.googleapis.com/auth/webmasters.readonly";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const allowedSites = new Set(["sc-domain:precio-radar.com", "https://precio-radar.com/", "https://www.precio-radar.com/"]);
const catalogTerms = [...new Set([...ALL_DENSIFY_QUERIES, "taladro bosch", "amoladora makita"]
  .map(productSearchTerms).filter(x => x.includes(" ")))]
  .sort((a, b) => b.length - a.length);

type Signal = { keys?: unknown; clicks?: unknown; impressions?: unknown };
type Readout = { status: "ok" | "disabled" | "unconfigured" | "unavailable" | "limited"; models: string[] };

// Sólo nombres de modelos reconocidos o consultas comerciales curadas. Nunca reenviar
// texto libre de Search Console ni insertarlo en el historial de búsquedas internas.
function productPhrase(value: unknown) {
  const terms = productSearchTerms(value);
  if (!terms || /\b(funda|vidrio|compatible|soporte|repuesto|manual|reparacion|usados?|usadas?|reacondicionad[oa]s?|bateria|cargador|filtro|mecha|cable|carcasa)\b/.test(terms)) return "";
  const model = terms.match(/\b(?:(?:rtx|gtx|rx)\s?\d{4}(?:\s?(?:ti super|ti|super|xtx|xt))?|(?:samsung (?:galaxy )?|galaxy )[asm]\d{2}(?: (?:ultra|plus|fe))?|iphone \d{2}(?: (?:pro max|pro|plus|mini|air))?|ryzen [3579] \d{4}(?:x3d|xt|x|g|f)?|playstation 5(?: (?:pro|slim))?)\b/);
  if (!model) return catalogTerms.find(t => (" " + terms + " ").includes(" " + t + " ")) ?? "";
  const name = model[0].replace(/^(rtx|gtx|rx)(\d)/, "$1 $2").replace(/^samsung (?:galaxy )?/, "galaxy ");
  const size = terms.match(/\b(64|128|256|512|1024)\s?gb\b/);
  if (size && /^(iphone|galaxy) /.test(name)) return name + " " + size[1] + "gb";
  return name;
}

export function rankGoogleDemand(rows: Signal[]) {
  const scores = new Map<string, { views: number; clicks: number }>();
  for (const row of rows.slice(0, 500)) {
    if (!Array.isArray(row?.keys) || row.keys.length !== 1) continue;
    const model = productPhrase(row.keys[0]);
    const views = row.impressions;
    const clicks = row.clicks;
    if (!model || typeof views !== "number" || typeof clicks !== "number" ||
      !Number.isSafeInteger(views) || !Number.isSafeInteger(clicks) || clicks < 0 || views < clicks) continue;
    const count = scores.get(model) ?? { views: 0, clicks: 0 };
    scores.set(model, { views: count.views + views, clicks: count.clicks + clicks });
  }
  return [...scores].filter(([, s]) => s.views >= 5)
    .sort(([a, x], [b, y]) => (y.views + y.clicks * 3) - (x.views + x.clicks * 3) || a.localeCompare(b))
    .map(([model]) => model);
}

function jwtPart(value: object) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

// Un token de sólo lectura por ejecución. Sin archivos de claves en el repositorio.
async function googleToken(email: string, key: string, signal: AbortSignal) {
  const iat = Math.floor(Date.now() / 1000);
  const claim = jwtPart({ alg: "RS256", typ: "JWT" }) + "." +
    jwtPart({ iss: email, scope, aud: tokenEndpoint, iat, exp: iat + 600 });
  const assertion = claim + "." + sign("RSA-SHA256", Buffer.from(claim), key.replace(/\\n/g, "\n")).toString("base64url");
  const response = await fetch(tokenEndpoint, {
    method: "POST", cache: "no-store", redirect: "error", signal,
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!response.ok) throw new Error("oauth");
  const data = await response.json();
  if (typeof data?.access_token !== "string" || !data.access_token) throw new Error("oauth");
  return data.access_token as string;
}

export async function readGoogleDemand(): Promise<Readout> {
  if (process.env.GSC_DEMAND_ENABLED !== "true" || process.env.WEB_DISCOVERY_DISABLED === "true") {
    return { status: "disabled", models: [] };
  }
  const site = process.env.GSC_SITE_URL?.trim();
  const email = process.env.GSC_SERVICE_ACCOUNT_EMAIL?.trim();
  const key = process.env.GSC_PRIVATE_KEY;
  if (!site || !allowedSites.has(site) || !email?.endsWith(".gserviceaccount.com") || !key) {
    return { status: "unconfigured", models: [] };
  }
  try {
    const permit = await acquireCronRunGuard({
      jobName: "google-search-console-demand", enabled: true, maxRunsPerDay: 1, minIntervalSeconds: 300,
    });
    if (!permit.allowed) return { status: permit.reason === "guard_unavailable" ? "unavailable" : "limited", models: [] };
    const signal = AbortSignal.timeout(5500);
    const token = await googleToken(email, key, signal);
    const base = Date.now();
    const date = (days: number) => new Date(base - days * 86_400_000).toISOString().slice(0, 10);
    const response = await fetch("https://www.googleapis.com/webmasters/v3/sites/" +
      encodeURIComponent(site) + "/searchAnalytics/query", {
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      method: "POST", cache: "no-store", redirect: "error", signal,
      body: JSON.stringify({
        startDate: date(30), endDate: date(3), dimensions: ["query"], type: "web", rowLimit: 500,
        dataState: "final", dimensionFilterGroups: [{ filters: [
          { dimension: "country", operator: "equals", expression: "arg" },
        ] }],
      }),
    });
    if (!response.ok) throw new Error("analytics");
    const data = await response.json();
    if (!data || (data.rows != null && !Array.isArray(data.rows))) throw new Error("analytics");
    return { status: "ok", models: rankGoogleDemand(data.rows ?? []) };
  } catch {
    // La respuesta de OAuth y los errores de Google podrían incluir datos sensibles.
    return { status: "unavailable", models: [] };
  }
}

export function mixGoogleDemand(queries: string[], models: string[]) {
  // Preservar prioridades locales y tamaño de la tanda. Sustituir como máximo
  // tres términos del final, con un máximo del 20 % del lote.
  const limit = Math.min(Math.floor(queries.length / 5), 3);
  if (!limit) return queries;
  const used = new Set(queries.map(q => productPhrase(q) || productSearchTerms(q)));
  const added: string[] = [];
  for (const model of models) {
    if (!model || used.has(model)) continue;
    used.add(model);
    added.push(model);
    if (added.length === limit) break;
  }
  if (!added.length) return queries;
  return [...queries.slice(0, 3), ...added, ...queries.slice(3, queries.length - added.length)];
}
