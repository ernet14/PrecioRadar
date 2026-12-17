function removeAccents(text: string) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export function normalizeProductName(name: string) {
  return removeAccents(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function slugify(text: string) {
  return normalizeProductName(text).replace(/\s+/g, "-");
}

// Largo mínimo de un token para considerarlo SKU del fabricante. Pedimos >= 6
// para quedarnos con identificadores específicos de variante ("82XQ00TCAR",
// "55UP7750PSB") y descartar familias/medidas cortas ("A55", "128GB") que
// agruparían productos DISTINTOS (ej. 128GB vs 256GB).
const MIN_CANONICAL_TOKEN_LENGTH = 6;

// Tokens alfanuméricos de >= 6 caracteres que describen componentes, capacidades,
// familias o especificaciones genéricas — NO identifican una variante única del
// producto y mezclarían configuraciones distintas (ej. CPU "13620H" juntando
// notebooks Gigabyte de 1 TB, 1,5 TB y 2 TB, o "SSD512GB" juntando Lenovo LOQ
// con ThinkBook).
const NON_IDENTIFYING_TOKEN_PATTERNS: RegExp[] = [
  // Unidades físicas, memorias, pantallas y frecuencias
  /^\d+(gb|tb|mb|kb|g|mhz|ghz|hz|mah|wh|w|watts|v|a|btu|lt|lts|l|ml|cc|kg|gr|cm|mm|m|px|mp|fps|rpm|p|k|nits|db)$/i,
  /^(ssd|hdd|nvme|ram|rom|ddr\d?[a-z]*|lpddr\d?[a-z]*|emmc|ufs|sdxc|microsd|m2)\d*[a-z0-9]*$/i,
  /\d+(gb|tb|ssd|hdd|ram|ghz|mhz|hz|mah|w10|w11|win10|win11)$/i,
  /^\d+(ssd|hdd|ram|gb|tb|g|w11|w10)[a-z0-9]*$/i,
  // Procesadores Intel (Core i3/i5/i7/i9, Core Ultra, Celeron/Pentium N-series)
  /^(i[3579]|ci[3579])?\d{4,5}(h|hx|hs|hk|hq|u|p|g\d|k|kf|ks|f|t|te|e|y|mq|qm|xe)$/i,
  /^(ultra\d+[a-z]*|core\d+[a-z]*|n\d{3,4}[a-z]?|celeron\d*[a-z]*|pentium\d*[a-z]*|\d{3}(h|hx|hs|u|v|t))$/i,
  // Procesadores AMD (Ryzen, Athlon, A-series) y SoCs móviles
  /^(r[3579]|ryzen\d|athlon|a\d)?\d{4}(u|h|hs|hx|x|xt|x3d|g|ge|gt|f|e|pro|s|c)$/i,
  /^(ryzen\d+[a-z0-9]*|athlon\d*[a-z0-9]*|a[469]\d{4})$/i,
  /^(snapdragon|dimensity|helio|exynos|kirin|tensor|bionic)\d+[a-z0-9]*$/i,
  // Chipsets de placas de video (NVIDIA/AMD/Intel) — compartidos por múltiples modelos
  /^(rtx|gtx|gt|mx|rx|arc|radeon|geforce|quadro|vega)\d{3,4}[a-z0-9]*$/i,
  // Códigos de chasis / familia Lenovo (comparten múltiples RAM/SSD/CPU)
  /^(13|14|15|16|17)(amn|arp|abr|ian|iax|irh|iml|alc|itl|ada|igl|ijl|iwc|ahp|ill|ast|iil|ikb|isk|api|iapi|igm|gen)\d{1,2}[a-z]?$/i,
  // Prefijos de línea/serie con número corto
  /^(ips|idp|ip|loq|ideapad|thinkpad|thinkbook|legion|yoga|aorus|aero|nitro|predator|victus|pavilion|envy|inspiron|vostro|latitude|xps|tuf|rog|vivobook|zenbook|aspire|swift|katana|cyborg|thin|stealth|modern|prestige|galaxy|redmi|poco|moto|edge|iphone|ipad|macbook)\d{1,3}[a-z]?$/i,
  // Sistema operativo, conectividad y etiquetas de panel/marketing
  /^(win|w)(10|11)[a-z]*$/i,
  /^(wifi\d+[a-z]*|bt\d+[a-z]*|usb\d+[a-z]*|hdmi\d+[a-z]*|pcie\d+[a-z]*|gen\d+|fhd\d*|uhd\d*|qhd\d*|wuxga\d*|wquxga\d*|4k\d*|oled\d*|ips\d*|hdr\d*|2in1|5g\d*|4g\d*)$/i,
];

export function isNonIdentifyingSpecToken(token: string): boolean {
  return NON_IDENTIFYING_TOKEN_PATTERNS.some((pattern) => pattern.test(token));
}

// Token de modelo/SKU "fuerte": mezcla letras y dígitos y no es un componente,
// unidad, procesador, GPU ni familia de chasis. Devuelve el más largo (el más
// específico) o null si no hay ninguno confiable.
function getStrongModelToken(text: string): string | null {
  let best: string | null = null;

  for (const token of normalizeProductName(text).split(" ")) {
    if (token.length < MIN_CANONICAL_TOKEN_LENGTH) continue;
    if (!/[a-z]/.test(token) || !/[0-9]/.test(token)) continue;
    if (isNonIdentifyingSpecToken(token)) continue;
    if (!best || token.length > best.length) best = token;
  }

  return best;
}

export type VariantSpecs = {
  storageGb: number | null;
  ramGb: number | null;
  gpu: string | null;
  cpu: string | null;
};

const PLAUSIBLE_RAM_GB = new Set([2, 3, 4, 6, 8, 12, 16, 20, 24, 32, 36, 40, 48, 64, 96, 128]);
const PLAUSIBLE_STORAGE_GB = new Set([32, 64, 128, 250, 256, 500, 512, 1000, 1024, 1500, 2000, 2048, 4000, 4096]);
const GPU_CARD_RE = /\b(placa de video|tarjeta grafica|gpu|vga)\b/i;

function normalizeStorageSizeGb(gb: number): number {
  if (gb === 1024) return 1000;
  if (gb === 2048) return 2000;
  if (gb === 4096) return 4000;
  return gb;
}

export function extractVariantSpecs(text: string): VariantSpecs {
  const lowered = removeAccents(text).toLowerCase();
  const isDedicatedGpuCard = GPU_CARD_RE.test(lowered);

  let gpu: string | null = null;
  const gpuMatch = lowered.match(/\b(rtx|gtx|rx)\s*-?\s*(\d{3,4}(?:\s*(?:ti|super|xt|xtx))?)\b/i);
  if (gpuMatch) {
    gpu = `${gpuMatch[1]}${gpuMatch[2].replace(/\s+/g, "")}`.toLowerCase();
  }

  let cpu: string | null = null;
  const intelLongMatch = lowered.match(
    /\b(?:i[3579]|ci[3579]|core\s*i[3579])?\s*-?\s*(\d{4,5}(?:hx|hs|hk|hq|h|u|p|g\d|kf|ks|k|f|t))\b/i,
  );
  const intelSeriesMatch = lowered.match(
    /\b(?:ultra|core|i[3579]|ci[3579])\s*[3579]?\s*-?\s*(\d{3}(?:hx|hs|h|u|v))\b/i,
  );
  const amdRyzenMatch = lowered.match(
    /\b(?:r[3579]|ryzen\s*[3579])\s*-?\s*(\d{3,4}(?:hx|hs|h|u|x3d|xt|x|g)?)\b/i,
  );
  const intelNMatch = lowered.match(/\b(n\d{3,4})\b/i);
  if (intelLongMatch) {
    cpu = intelLongMatch[1].toLowerCase();
  } else if (amdRyzenMatch) {
    cpu = amdRyzenMatch[1].toLowerCase();
  } else if (intelSeriesMatch) {
    cpu = intelSeriesMatch[1].toLowerCase();
  } else if (intelNMatch) {
    cpu = intelNMatch[1].toLowerCase();
  }

  let storageGb: number | null = null;
  let ramGb: number | null = null;

  // Quitar VRAM asociada a la GPU ("rtx5070-8gb", "rtx 5070 8gb") para no
  // confundir memoria de video con RAM del sistema.
  const withoutGpuVram = lowered.replace(
    /\b(?:rtx|gtx|rx)\s*-?\s*\d{3,4}(?:\s*(?:ti|super|xt|xtx))?\s*[-/]?\s*\d{1,2}\s*gb\b/gi,
    " ",
  );

  // 1) Capacidad en TB (soporta decimales "1.5TB", "1,5 TB", "2TB").
  for (const match of withoutGpuVram.matchAll(/\b(\d+(?:[.,]\d+)?)\s*tb\b/gi)) {
    const tb = Number(match[1].replace(",", "."));
    if (Number.isFinite(tb) && tb >= 0.5 && tb <= 16) {
      const gb = Math.round(tb * 1000);
      if (storageGb === null || gb > storageGb) storageGb = gb;
    }
  }

  // 2) Pares con barra: "16/1TB", "8/512GB", "12/256 GB", "256/8GB".
  for (const match of withoutGpuVram.matchAll(/\b(\d{1,2})\s*\/\s*(\d+(?:[.,]\d+)?)\s*tb\b/gi)) {
    const ram = Number(match[1]);
    const tb = Number(match[2].replace(",", "."));
    if (PLAUSIBLE_RAM_GB.has(ram) && ramGb === null) ramGb = ram;
    if (Number.isFinite(tb) && tb >= 0.5 && tb <= 16) {
      const gb = Math.round(tb * 1000);
      if (storageGb === null || gb > storageGb) storageGb = gb;
    }
  }
  for (const match of withoutGpuVram.matchAll(/\b(\d{1,4})\s*\/\s*(\d{1,4})\s*(?:gb|g)\b/gi)) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    if (first <= 64 && second >= 64) {
      if (PLAUSIBLE_RAM_GB.has(first) && ramGb === null) ramGb = first;
      if (PLAUSIBLE_STORAGE_GB.has(second) && storageGb === null) {
        storageGb = normalizeStorageSizeGb(second);
      }
    } else if (first >= 64 && second <= 32) {
      if (PLAUSIBLE_STORAGE_GB.has(first) && storageGb === null) {
        storageGb = normalizeStorageSizeGb(first);
      }
      if (PLAUSIBLE_RAM_GB.has(second) && ramGb === null) ramGb = second;
    }
  }

  // 3) Almacenamiento explícito con SSD/HDD/NVMe ("SSD512GB", "256GB SSD", "512 SSD").
  for (const match of withoutGpuVram.matchAll(
    /(?:ssd|hdd|nvme|emmc|disco)\s*-?\s*(\d{2,4})\s*(?:gb|g)?\b|\b(\d{2,4})\s*(?:gb|g)?\s*(?:ssd|hdd|nvme)\b/gi,
  )) {
    const raw = Number(match[1] ?? match[2]);
    if (PLAUSIBLE_STORAGE_GB.has(raw)) {
      const normalized = normalizeStorageSizeGb(raw);
      if (storageGb === null || normalized > storageGb) storageGb = normalized;
    }
  }

  // 4) RAM explícita ("RAM 16GB", "16GB RAM", "16GB de RAM").
  if (!isDedicatedGpuCard) {
    for (const match of withoutGpuVram.matchAll(
      /\bram\s*-?\s*(\d{1,3})\s*(?:gb|g)?\b|\b(\d{1,3})\s*(?:gb|g)\s*(?:de\s*)?ram\b/gi,
    )) {
      const raw = Number(match[1] ?? match[2]);
      if (PLAUSIBLE_RAM_GB.has(raw) && ramGb === null) {
        ramGb = raw;
      }
    }
  }

  // 5) Tokens sueltos "<N>GB" / "<N>G" restantes.
  const gbMatches = Array.from(
    withoutGpuVram.matchAll(/\b(\d{1,4})\s*(?:gb|g)\b/gi),
    (match) => Number(match[1]),
  ).filter((value) => Number.isFinite(value));

  if (storageGb === null) {
    const storageCandidates = gbMatches.filter((value) => value >= 128 && PLAUSIBLE_STORAGE_GB.has(value));
    if (storageCandidates.length > 0) {
      storageGb = normalizeStorageSizeGb(Math.max(...storageCandidates));
    }
  }

  if (ramGb === null && !isDedicatedGpuCard) {
    const isComputingDevice = /\b(notebook|laptop|macbook|pc|all in one|mini pc|ultrabook|chromebook|celular|smartphone|tablet|ipad)\b/i.test(lowered);
    const ramCandidates = gbMatches.filter((value) => {
      if (!PLAUSIBLE_RAM_GB.has(value)) return false;
      if (storageGb !== null && normalizeStorageSizeGb(value) === storageGb && gbMatches.filter((v) => v === value).length === 1) {
        return false;
      }
      return storageGb !== null ? value <= 64 : isComputingDevice && value <= 64;
    });
    if (ramCandidates.length > 0) {
      ramGb = ramCandidates[0];
    }
  }

  return { storageGb, ramGb, gpu, cpu };
}

export function areVariantSpecsCompatible(a: VariantSpecs, b: VariantSpecs): boolean {
  if (a.storageGb !== null && b.storageGb !== null && a.storageGb !== b.storageGb) {
    return false;
  }
  if (a.ramGb !== null && b.ramGb !== null && a.ramGb !== b.ramGb) {
    return false;
  }
  if (a.gpu !== null && b.gpu !== null && a.gpu !== b.gpu) {
    return false;
  }
  if (a.cpu !== null && b.cpu !== null && a.cpu !== b.cpu) {
    return false;
  }
  return true;
}

export function mergeVariantSpecs(a: VariantSpecs, b: VariantSpecs): VariantSpecs {
  return {
    storageGb: a.storageGb ?? b.storageGb,
    ramGb: a.ramGb ?? b.ramGb,
    gpu: a.gpu ?? b.gpu,
    cpu: a.cpu ?? b.cpu,
  };
}

export function formatVariantSuffix(specs: VariantSpecs): string {
  const parts: string[] = [];
  if (specs.cpu) parts.push(specs.cpu);
  if (specs.ramGb !== null) parts.push(`${specs.ramGb}gb`);
  if (specs.storageGb !== null) {
    if (specs.storageGb >= 1000 && specs.storageGb % 500 === 0) {
      const tb = specs.storageGb / 1000;
      parts.push(`${String(tb).replace(".", "-")}tb`);
    } else {
      parts.push(`${specs.storageGb}gb`);
    }
  }
  if (specs.gpu) parts.push(specs.gpu);
  return parts.join("-");
}

// --- Celulares: clave por marca + modelo + almacenamiento (tolera color) ---
// Para teléfonos el EAN suele ser por-variante (cada color su propio EAN) y
// muchas tiendas no lo exponen, así que agrupar por EAN FRAGMENTA: el mismo
// modelo aparece en 5 tiendas pero con 5 EANs distintos → 0 comparables.
// Acá derivamos una clave a nivel "modelo + capacidad" ignorando solo el color,
// que sí agrupa el mismo teléfono entre tiendas. Mantiene distintas las
// capacidades (128 != 256), coherente con la regla de precisión sobre cobertura.

// Palabras que delatan un accesorio/wearable, NO un teléfono: si aparecen,
// no derivamos clave de celular (evita agrupar fundas/relojes con el teléfono).
const PHONE_ACCESSORY_WORDS = new Set([
  "funda", "fundas", "vidrio", "templado", "protector", "protectores", "cable",
  "cargador", "auricular", "auriculares", "buds", "repuesto", "repuestos",
  "pantalla", "modulo", "bateria", "bandeja", "soporte", "carcasa", "case",
  "cover", "film", "glass", "holster", "smartwatch", "watch", "reloj", "tablet",
  "tab", "parlante", "fit", "fit3",
]);

// Capacidades de almacenamiento plausibles (GB). RAM (3/4/6/8/12) queda afuera
// para no confundir "128GB 8GB" (storage 128, ram 8).
const PHONE_STORAGE_GB = new Set([16, 32, 64, 128, 256, 512, 1024]);

function getPhoneStorage(normalized: string): string | null {
  let bestGb = 0;
  // Formato "256/8gb" (almacenamiento/RAM con el sufijo "gb" solo en la RAM):
  // tras normalizar queda "256 8gb", así que el almacenamiento (256) no lleva
  // su propio "gb" y el patrón de abajo no lo vería. Capturamos el primer
  // número de un par "<storage> <ram>gb" cuando es una capacidad plausible.
  for (const match of normalized.matchAll(/(\d{1,4})\s+\d{1,3}\s?gb\b/g)) {
    const value = Number(match[1]);
    if (PHONE_STORAGE_GB.has(value) && value > bestGb) bestGb = value;
  }
  for (const match of normalized.matchAll(/(\d{1,4})\s?(gb|tb)/g)) {
    const value = Number(match[1]);
    if (match[2] === "tb") return `${value}tb`;
    if (PHONE_STORAGE_GB.has(value) && value > bestGb) bestGb = value;
  }
  return bestGb > 0 ? String(bestGb) : null;
}

function detectPhoneBrand(haystack: string): "samsung" | "motorola" | "xiaomi" | "apple" | null {
  if (/\bsamsung\b/.test(haystack)) return "samsung";
  if (/\bmotorola\b|\bmoto\b/.test(haystack)) return "motorola";
  if (/\bxiaomi\b|\bredmi\b|\bpoco\b/.test(haystack)) return "xiaomi";
  if (/\bapple\b|\biphone\b/.test(haystack)) return "apple";
  return null;
}

// Modelo por marca a partir de los tokens del nombre normalizado. Devuelve un
// token estable ("a55", "s24-ultra", "g24", "edge-50-fusion", "redmi-note-13",
// "iphone-15-pro-max") o null si no se reconoce con confianza.
function getPhoneModelToken(
  brand: "samsung" | "motorola" | "xiaomi" | "apple",
  tokens: string[],
): string | null {
  const after = (i: number) => tokens[i + 1] ?? "";
  const withSuffix = (base: string, allowed: string[], i: number) =>
    allowed.includes(after(i)) ? `${base}-${after(i)}` : base;

  if (brand === "samsung") {
    const i = tokens.findIndex((t) => /^(a|s|m|f|j)\d{1,3}[a-z]?$/.test(t));
    if (i >= 0) return withSuffix(tokens[i], ["ultra", "plus", "fe", "pro", "edge"], i);
    const n = tokens.indexOf("note");
    if (n >= 0 && /^\d{1,3}$/.test(after(n))) {
      return withSuffix(`note${after(n)}`, ["ultra", "plus"], n + 1);
    }
    return null;
  }

  if (brand === "motorola") {
    const e = tokens.indexOf("edge");
    if (e >= 0 && /^\d{1,3}$/.test(after(e))) {
      return withSuffix(`edge-${after(e)}`, ["fusion", "neo", "pro", "ultra"], e + 1);
    }
    const r = tokens.indexOf("razr");
    if (r >= 0 && /^\d{1,3}$/.test(after(r))) return `razr${after(r)}`;
    const g = tokens.findIndex((t) => /^(g|e|c)\d{1,3}$/.test(t));
    if (g >= 0) return withSuffix(tokens[g], ["power", "play", "plus", "neo"], g);
    return null;
  }

  if (brand === "xiaomi") {
    const rn = tokens.indexOf("redmi");
    if (rn >= 0 && after(rn) === "note" && /^\d{1,3}$/.test(tokens[rn + 2] ?? "")) {
      return withSuffix(`redmi-note-${tokens[rn + 2]}`, ["pro"], rn + 2);
    }
    if (rn >= 0 && /^\d{1,3}[a-z]?$/.test(after(rn))) {
      return withSuffix(`redmi-${after(rn)}`, ["pro", "power"], rn + 1);
    }
    const p = tokens.indexOf("poco");
    if (p >= 0 && /^[a-z]\d{1,2}$/.test(after(p))) return withSuffix(`poco-${after(p)}`, ["pro"], p + 1);
    return null;
  }

  // apple
  const ip = tokens.indexOf("iphone");
  if (ip >= 0 && /^\d{1,2}$/.test(after(ip))) {
    if (after(ip + 1) === "pro" && tokens[ip + 3] === "max") return `iphone-${after(ip)}-pro-max`;
    return withSuffix(`iphone-${after(ip)}`, ["pro", "plus", "mini"], ip + 1);
  }
  return null;
}

export function getPhoneCanonicalKey(input: { name: string; brand?: string | null }): string | null {
  const normalized = normalizeProductName(input.name);
  const tokens = normalized.split(" ");
  if (tokens.some((t) => PHONE_ACCESSORY_WORDS.has(t))) return null;

  const brand = detectPhoneBrand(`${normalizeProductName(input.brand ?? "")} ${normalized}`);
  if (!brand) return null;

  const model = getPhoneModelToken(brand, tokens);
  if (!model) return null;

  const storage = getPhoneStorage(normalized);
  if (!storage) return null; // sin capacidad confiable: que decida el EAN.

  return `phone-${brand}-${model}-${storage}`;
}

// Normaliza un código de barras (EAN-8/UPC-12/EAN-13/GTIN-14). Devuelve solo
// dígitos si el largo es plausible y no es todo ceros; si no, null.
export function normalizeEan(ean: string | null | undefined): string | null {
  if (!ean) return null;

  const trimmed = ean.trim();
  if (!trimmed || /[a-z]/i.test(trimmed)) return null;
  // Algunos retailers agregan sufijos de configuración al EAN base
  // (ej. "810162142902-32-2000" o "81016214-16-512" para RAM-SSD). Eso NO es un
  // EAN estándar y nunca debe agrupar variantes distintas.
  if (/^\d+-\d{1,3}-\d{3,4}$/.test(trimmed)) return null;

  let digits = trimmed.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 14) return null;
  if (/^0+$/.test(digits)) return null;

  // El padding GTIN-14 a la izquierda no cambia el producto: "07796962002314"
  // (como lo expone una tienda) y "7796962002314" (como lo expone otra) son el
  // MISMO EAN. Quitamos los ceros de relleno sin bajar de 12 dígitos, para no
  // tocar UPC-A/EAN-8 (que no se rellenan así).
  while (digits.length > 12 && digits.startsWith("0")) digits = digits.slice(1);

  return digits;
}

// Clave canónica cross-store, por prioridad:
//   1) Celular reconocido → marca+modelo+almacenamiento (el EAN por-variante
//      fragmentaría, ver getPhoneCanonicalKey).
//   2) Código de barras (EAN/GTIN) — el identificador más confiable para el resto.
//   3) Marca + SKU fuerte del fabricante (token alfanumérico largo).
//   4) null (sin agrupar) — preferimos precisión sobre cobertura.
export function getCanonicalProductKey(input: {
  name: string;
  brand?: string | null;
  ean?: string | null;
}): string | null {
  // No alcanza con "RTX5070". Sólo unir fichas con fabricante, línea,
  // configuración de ventiladores, memoria y edición identificados.
  const text = normalizeProductName(input.name);
  const card = text.match(/\brtx\s?(\d{4})(?:\s?(ti))?(?:\s?(super))?\b/);
  const memory = text.match(/\b(\d{1,2})\s?gb\b/);
  const model = text.match(/\b(ventus|shadow|inspire)\s?([23]x)\b/);
  if (card && model && memory && /\bmsi\b/.test(text) &&
      !/\b(notebook|laptop|pc|equipo|combo|cooler|soporte|repuesto|fan|waterblock)\b/.test(text)) {
    const edition = ["oc", "plus", "white", "black", "compact", "sff", "v2", "v3"].filter(t => text.split(" ").includes(t));
    return ["msi", "rtx" + card[1], card[2], card[3], model[1], model[2], memory[1] + "gb", ...edition].filter(Boolean).join("-");
  }
  const phone = getPhoneCanonicalKey(input);
  if (phone) return phone;

  const ean = normalizeEan(input.ean);
  if (ean) return `ean-${ean}`;

  if (card || /\b(?:gtx|rx)\s?\d{4}|\b(?:notebook|laptop)\b.*\d+\s?(?:gb|tb)\b/.test(text)) return null;
  const token = getStrongModelToken(input.name);

  if (!token) return null;

  const brandSlug = input.brand ? slugify(input.brand) : "";

  return brandSlug ? `${brandSlug}-${token}` : token;
}

export type ProductIdentityInput = {
  name: string;
  title?: string | null;
  brand?: string | null;
  ean?: string | null;
  slug?: string | null;
  storeSlug?: string | null;
};

export type ResolvedProductIdentity = {
  canonicalKey: string | null;
  slug: string;
  specs: VariantSpecs;
};

// Identidad única y consistente para búsqueda, ficha, ofertas y persistencia.
export function resolveProductIdentity(
  input: ProductIdentityInput,
): ResolvedProductIdentity {
  const canonicalKey = getCanonicalProductKey({
    name: input.name,
    brand: input.brand,
    ean: input.ean,
  });
  const specs = extractVariantSpecs(
    input.title && input.title !== input.name
      ? `${input.name} ${input.title}`
      : input.name,
  );
  const slug = canonicalKey ?? input.slug ?? slugify(input.name);

  return { canonicalKey, slug, specs };
}

export type ConsistentVariantGroup<T> = {
  slug: string;
  canonicalKey: string | null;
  specs: VariantSpecs;
  items: T[];
};

// Agrupa ofertas respetando variantes:
// - Solo agrupa entre tiendas cuando existe un identificador canónico confiable
//   (EAN válido, celular modelo+capacidad o SKU real de fabricante).
// - Nunca mezcla variantes con distinto almacenamiento, RAM, GPU o CPU, incluso
//   si una tienda reutilizó un mismo EAN o código de modelo.
// - Sin identificador canónico confiable, mantiene separadas las tiendas (no
//   fusiona cross-store por similitud o coincidencia genérica de nombre).
export function groupByConsistentVariant<T>(
  items: T[],
  getInput: (item: T) => ProductIdentityInput,
): ConsistentVariantGroup<T>[] {
  type Bucket = {
    baseSlug: string;
    canonicalKey: string | null;
    storeSlug: string | null;
    specs: VariantSpecs;
    items: T[];
  };

  const bucketsByKey = new Map<string, Bucket[]>();

  for (const item of items) {
    const input = getInput(item);
    const identity = resolveProductIdentity(input);
    const storeSlug = input.storeSlug ?? null;
    const bucketKey = identity.canonicalKey
      ? `canon:${identity.canonicalKey}`
      : `store:${storeSlug ?? "unknown"}:${identity.slug}`;

    const candidates = bucketsByKey.get(bucketKey) ?? [];
    const compatible = candidates.find((bucket) =>
      areVariantSpecsCompatible(bucket.specs, identity.specs),
    );

    if (compatible) {
      compatible.items.push(item);
      compatible.specs = mergeVariantSpecs(compatible.specs, identity.specs);
    } else {
      candidates.push({
        baseSlug: identity.slug,
        canonicalKey: identity.canonicalKey,
        storeSlug,
        specs: identity.specs,
        items: [item],
      });
      bucketsByKey.set(bucketKey, candidates);
    }
  }

  // Contar si dos tiendas distintas colisionan en el mismo baseSlug sin clave canónica.
  const baseSlugStoreCounts = new Map<string, Set<string>>();
  for (const buckets of bucketsByKey.values()) {
    for (const bucket of buckets) {
      if (bucket.canonicalKey) continue;
      const stores = baseSlugStoreCounts.get(bucket.baseSlug) ?? new Set<string>();
      stores.add(bucket.storeSlug ?? "unknown");
      baseSlugStoreCounts.set(bucket.baseSlug, stores);
    }
  }

  const groups: ConsistentVariantGroup<T>[] = [];
  for (const buckets of bucketsByKey.values()) {
    const splitByVariant = buckets.length > 1;
    const usedSlugs = new Set<string>();

    for (let index = 0; index < buckets.length; index += 1) {
      const bucket = buckets[index];
      let slug = bucket.baseSlug;

      if (splitByVariant) {
        const suffix = formatVariantSuffix(bucket.specs);
        slug = suffix ? `${bucket.baseSlug}-${suffix}` : slugify(getInput(bucket.items[0]).name);
      } else if (
        !bucket.canonicalKey &&
        bucket.storeSlug &&
        (baseSlugStoreCounts.get(bucket.baseSlug)?.size ?? 0) > 1
      ) {
        slug = `${bucket.baseSlug}-${bucket.storeSlug}`;
      }

      if (usedSlugs.has(slug)) {
        slug = `${slug}-v${index + 1}`;
      }
      usedSlugs.add(slug);

      groups.push({
        slug,
        canonicalKey: splitByVariant ? null : bucket.canonicalKey,
        specs: bucket.specs,
        items: bucket.items,
      });
    }
  }

  return groups;
}
