import { normalizeProductName } from "@/lib/utils/text";
import { isMercadoLibreUrl, parseHttpUrl, isBlockedHost } from "@/lib/utils/input";

export function publicTerms(value: string) {
  const text = value.trim().replace(/(\d)\/(?=\d+\s?(?:gb|tb)\b)/gi, "$1 ");
  if (text.length > 180 || /[@=:?&#/\\]|\d{15,}/.test(text)) return "";
  return normalizeProductName(text)
    .replace(/^(?:mercado\s*libre|meli)\s+/, "")
    .replace(/\s+(?:en\s+)?mercado\s*libre$/, "")
    .trim().slice(0, 120);
}

// Sólo el título visible de una ficha, sin usuario, parámetros, tracking ni códigos de sesión.
export function linkTerms(input: string) {
  const url = parseHttpUrl(input);
  if (!url || url.username || url.password || url.port || isBlockedHost(url.hostname)) return "";
  let path = url.pathname;
  if (isMercadoLibreUrl(input)) {
    path = path.replace(/\/(?:p|up)\/MLA-?\d+.*$/i, "").replace(/MLA-?\d+-?/gi, "").replace(/-?_JM$/i, "");
  } else {
    path = path.replace(/\/+$/, "").split("/").pop() ?? "";
    if (!/^[\w-]+(?:\.html?)?$/i.test(path) || !/[-_]/.test(path)) return "";
    path = path.replace(/\.html?$/i, "");
    if (url.hostname === "compragamer.com") path = path.replace(/_\d+$/, "");
  }
  if (/[a-z0-9]{24,}/i.test(path)) return "";
  if (/(?:^|[\/_-])(password|auth|token|verify|invite|reset|login|private|account|activar|sesion)(?:$|[\/_-])/i.test(path)) return "";
  const hint = publicTerms(path.replaceAll("/", " "));
  return /[a-z]{2}/.test(hint) && hint.includes(" ") ? hint : "";
}

export function loggedTerms(value: string) {
  return parseHttpUrl(value) ? linkTerms(value) : publicTerms(value);
}

export function comparisonTerms(title: string) {
  const text = publicTerms(title.replace(/[/:]/g, " "));
  // La consulta corta mejora la recuperación sin omitir la variante en la comparación.
  const gpu = text.match(/\b(rtx|gtx|rx)\s?(\d{4})(?:\s?(ti|super|xt|xtx))?\b/);
  if (gpu && !/\b(notebook|laptop|gamer pc|pc gamer)\b/.test(text)) {
    return [text.match(/\b(msi|asus|gigabyte|zotac|palit|sapphire)\b/)?.[0], gpu[1], gpu[2], gpu[3], text.match(/\b(ventus|prime|shadow|aorus|tuf|eagle)\b/)?.[0],
      text.match(/\b[23]x\b/)?.[0], text.match(/\boc\b/)?.[0], text.match(/\b\d{1,2}gb\b/)?.[0]].filter(Boolean).join(" ");
  }
  return text;
}
