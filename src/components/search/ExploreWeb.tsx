import { productSearchEngines, productSearchTerms } from "@/lib/productSearchEngines";
import { comparisonTerms } from "@/lib/searchTerms";
import type { SearchResult } from "@/types";

export function ExploreWeb({ result }: { result: SearchResult }) {
  const validatedTitle =
    result.exactMatches.find((item) => !item.bestOffer?.isDemo)?.product.name ??
    result.similarMatches.find((item) => !item.bestOffer?.isDemo)?.product.name;
  const query =
    productSearchTerms(result.comparisonQuery) ||
    (result.detectedType === "text" ? productSearchTerms(result.query) : "") ||
    productSearchTerms(validatedTitle ? comparisonTerms(validatedTitle) : "");
  if (!query) return null;

  const sites = [
    { label: "Mercado Libre", url: "https://listado.mercadolibre.com.ar/" + encodeURIComponent(query.replaceAll(" ", "-")) },
    ...productSearchEngines(query),
  ];
  if (/\b(?:rtx|gtx|ryzen|intel|gpu|geforce|radeon|procesador|ssd|nvme|notebook|gamer|ram|ddr[45]|mother|monitor)\d*\b/i.test(query)) {
    for (const [label, domain] of [
      ["Compra Gamer", "compragamer.com"],
      ["FullH4rd", "fullh4rd.com.ar"],
      ["Venex", "venex.com.ar"],
      ["Maximus", "maximus.com.ar"],
      ["Gaming City", "gamingcity.com.ar"],
      ["Dexus", "dexus.com.ar"],
      ["Logg", "logg.com.ar"],
      ["HyperGaming", "hypergaming.com.ar"],
    ]) {
      sites.push({
        label: label + " en Google",
        url: "https://www.google.com/search?q=" + encodeURIComponent("site:" + domain + " " + query),
      });
    }
  } else if (/\b(?:heladera|lavarropas|aire|tv|smart|microondas|cocina|celular|samsung|iphone|motorola|taladro|amoladora|herramienta)\b/i.test(query)) {
    for (const [label, domain] of [
      ["Frávega", "fravega.com"],
      ["Musimundo", "musimundo.com"],
      ["Sodimac", "sodimac.com.ar"],
    ]) {
      sites.push({
        label: label + " en Google",
        url: "https://www.google.com/search?q=" + encodeURIComponent("site:" + domain + " " + query),
      });
    }
  }
  const links = result.webLinks ?? [];
  return (
    <section className="rounded-2xl border border-indigo-100 bg-white p-5 md:p-6" aria-labelledby="explorar-web">
      <h2 className="text-lg font-bold text-slate-950" id="explorar-web">Buscar en más tiendas</h2>
      <p className="mt-1 break-words text-sm leading-6 text-slate-600">
        Buscá «{query}» y pegá el enlace de la publicación en PrecioRadar para comparar.
        Los resultados externos son referencias. Confirmamos el precio y el stock en comercios compatibles.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {sites.map(site => {
          const isInternal = site.url.startsWith("/");
          return (
            <a
              key={site.label}
              href={site.url}
              target={isInternal ? undefined : "_blank"}
              rel={isInternal ? "noreferrer nofollow" : "noopener noreferrer nofollow"}
              className="rounded-lg bg-indigo-50 px-4 py-3 text-sm font-semibold text-indigo-800 hover:bg-indigo-100"
            >
              {site.label} {isInternal ? "→" : "↗"}
            </a>
          );
        })}
      </div>
      {links.length > 0 && (
        <div className="mt-4 border-t border-slate-100 pt-4 text-sm">
          <h3 className="font-semibold text-slate-800">Enlaces de Brave sin precio verificado</h3>
          <ul className="mt-2 space-y-2">
            {links.map(link => (
              <li key={link.url}>
                <a href={link.url} className="block truncate text-indigo-700 underline" target="_blank" rel="noopener noreferrer nofollow">
                  {link.host}{new URL(link.url).pathname} ↗
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
