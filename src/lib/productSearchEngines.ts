// Utilizable en servidor o cliente. CX es el identificador público del elemento Google.
export function googleEngineId() {
  const id = process.env.NEXT_PUBLIC_GOOGLE_PSE_ID?.trim() ?? "";
  return /^(?:[a-f0-9]{10,32}|\d{10,24}:[a-z0-9_-]{5,40})$/i.test(id) ? id : "";
}

export function productSearchTerms(input: unknown) {
  if (typeof input !== "string" || input.length > 120 ||
    /[\/\\#@=?&:%<>]|(?:^|\s)www\.|(?:\d[ .()+-]*){9}|[\w-]+\.(?:ar|com|net|org|io|app)\b/i.test(input)) return "";
  const terms = input.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (terms.length < 3 || !/[a-z]{2}/.test(terms) ||
    /\b(?:password|passwd|contrasena|clave|token|dni|cuit|cuil|telefono|celular particular|email|domicilio|whatsapp)\b/.test(terms)) return "";
  return terms;
}

export function googleFallback(query: string) {
  return "https://www.google.com/search?" + new URLSearchParams({
    q: query + " precio Argentina", hl: "es", gl: "ar",
  });
}

export function productSearchEngines(input: unknown) {
  const query = productSearchTerms(input);
  if (!query) return [];
  const custom = googleEngineId();
  return [
    { label: custom ? "Google en tiendas" : "Google", url: custom
      ? "/buscar/google?" + new URLSearchParams({ q: query }) : googleFallback(query) },
    { label: "Brave Search", url: "https://search.brave.com/search?" +
      new URLSearchParams({ q: query + " precio Argentina" }) },
  ];
}
