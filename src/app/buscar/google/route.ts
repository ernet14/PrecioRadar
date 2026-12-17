import { googleEngineId, googleFallback, productSearchTerms } from "@/lib/productSearchEngines";

export const dynamic = "force-dynamic";

// Página independiente que no carga sesiones, analítica, Prisma ni resultados de otras fuentes.
// El único valor que llega al elemento oficial es un nombre de producto ya normalizado.
const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

export function GET(request: Request) {
  const parsed = new URL(request.url);
  const query = productSearchTerms(parsed.searchParams.get("q"));
  if (!query || parsed.searchParams.getAll("q").length !== 1) {
    return new Response("Escribí sólo la marca y el modelo del producto.", { status: 400, headers });
  }
  const canonical = new URLSearchParams({ q: query }).toString();
  if (parsed.search.slice(1) !== canonical) {
    return new Response(null, { status: 303, headers: { ...headers, Location: "/buscar/google?" + canonical } });
  }
  const cx = googleEngineId();
  if (!cx) {
    return new Response(null, { status: 303, headers: { ...headers, Location: googleFallback(query) } });
  }

  // Sólo letras minúsculas ASCII, números y espacios en query. CX tiene su propia lista de caracteres válidos.
  const html = `<!doctype html>
<html lang="es-AR"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Buscar ${query} en tiendas | PrecioRadar</title>
<style>
*{box-sizing:border-box} body{margin:0;background:#f6f8fc;color:#14203d;font:16px/1.55 system-ui,sans-serif}
main{max-width:960px;margin:auto;padding:clamp(16px,4vw,40px)}
nav{display:flex;gap:1rem;align-items:center;justify-content:space-between;flex-wrap:wrap}
strong{color:#272366;font-size:21px}strong span{color:#047857}
a{color:#4338ca;font-weight:600;text-underline-offset:3px}
h1{font-size:clamp(24px,4vw,34px);margin:30px 0 0;overflow-wrap:anywhere}
p{color:#475569;margin:8px 0 18px}
section{background:white;padding:8px;border:1px solid #e2e8f0;border-radius:14px;min-height:120px}
footer{margin-top:24px;font-size:14px}</style>
<script async src="https://cse.google.com/cse.js?cx=${encodeURIComponent(cx)}"></script>
</head><body><main>
<nav><strong>Precio<span>Radar</span></strong><a href="/buscar?${canonical}">← Volver al comparador</a></nav>
<h1>Buscar «${query}» en tiendas</h1>
<p>Resultados de Google en tiendas seleccionadas. Para verificar una oferta, copiá el enlace de la ficha y pegalo en el comparador.</p>
<section aria-label="Resultados externos de Google">
<div class="gcse-searchresults-only" data-queryParameterName="q" data-autoSearchOnLoad="true" data-enableHistory="false"></div>
<noscript>Para ver el buscador integrado necesitás activar JavaScript.</noscript>
</section>
<footer>Si no aparecen resultados, <a rel="noopener noreferrer nofollow" href="${googleFallback(query).replaceAll("&", "&amp;")}">probá la búsqueda general de Google</a>.</footer>
</main></body></html>`;
  return new Response(html, { headers });
}
