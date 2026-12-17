// Lista cerrada para las lecturas del servidor. Un enlace del buscador no amplía esta lista.
export const webStores = [
  { slug: "gezatek", name: "Gezatek", host: "gezatek.com.ar",
    path: /^\/[\w/-]+-\d+\.html$/, search: "/buscar/?q=" },
  { slug: "access", name: "Access", host: "access.com.ar",
    path: /^\/producto\/[\w-]+\/$/, search: "/?post_type=product&s=" },
  { slug: "deffo", name: "Deffo", host: "www.deffo.com.ar",
    path: /^\/producto\/[\w-]+\/$/, search: null },
  { slug: "mexx", name: "Mexx", host: "www.mexx.com.ar",
    path: /^\/productos-rubro\/[\w,+-]+\/\d+-[\w,+-]+\.html$/, search: "/buscar/?p=" },
] as const;

export type WebStore = typeof webStores[number];

export function merchantPage(input: string, expected?: WebStore) {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    const store = webStores.find(s => url.hostname === s.host && s.path.test(url.pathname));
    if (!store || (expected && store.slug !== expected.slug) || url.pathname.length > 340) return null;
    return { store, url: url.origin + url.pathname };
  } catch {
    return null;
  }
}
