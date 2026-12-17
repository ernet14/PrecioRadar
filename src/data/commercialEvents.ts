// Calendario dinámico de eventos comerciales de Argentina (2026, 2027, 2028+).
// Calcula fechas fijas y móviles en zona horaria America/Argentina/Buenos_Aires.
// Las fechas que dependen de anuncios oficiales (p. ej. CACE) se marcan como
// "estimated" hasta que una fuente oficial las confirme.

export type CommercialEventFamily =
  | "ano-nuevo"
  | "reyes-magos"
  | "san-valentin"
  | "vuelta-al-colegio"
  | "pascuas"
  | "hot-sale"
  | "dia-del-padre"
  | "dia-del-amigo"
  | "dia-del-nino"
  | "dia-de-la-primavera"
  | "dia-de-la-madre"
  | "cybermonday"
  | "black-friday"
  | "navidad";

export type CommercialEventDateStatus = "confirmed" | "estimated";
export type CommercialEventPhase = "upcoming" | "active" | "ended";
export type CommercialEventTheme = "indigo" | "violet" | "emerald" | "amber" | "rose" | "sky";

export type CommercialEvent = {
  slug: string;
  family: CommercialEventFamily;
  year: number;
  name: string;
  shortName: string;
  /** Inicio de la ventana comercial (inclusive), YYYY-MM-DD (Argentina). */
  start: string;
  /** Fin de la ventana comercial (inclusive), YYYY-MM-DD (Argentina). */
  end: string;
  /** Fecha principal o celebración (YYYY-MM-DD). */
  peakDate: string;
  /** "confirmed" si es fija/regla oficial estable o confirmada; "estimated" si requiere anuncio oficial. */
  dateStatus: CommercialEventDateStatus;
  /** Nota breve sobre confirmación (solo informativa, nunca inventa fechas). */
  dateNote?: string;
  /** URL de la fuente oficial si la fecha fue confirmada por un organizador. */
  sourceUrl?: string;
  /** Mayor número = mayor prioridad cuando dos eventos están activos a la vez. */
  priority: number;
  theme: CommercialEventTheme;
  icon: CommercialEventFamily;
  headline: string;
  subheadline: string;
  /** Nombres, palabras clave, variantes y sinónimos normalizados (sin tildes, minúsculas). */
  aliases: string[];
  /** Categorías del catálogo (src/data/categories.ts) asociadas al evento. */
  categorySlugs: string[];
  /** Palabras clave de producto para complementar el filtro por categoría. */
  productKeywords: string[];
  /** Si es true (Hot Sale / CyberMonday), prioriza bajas reales de cualquier categoría. */
  anyCategoryDeals?: boolean;
  /** Búsquedas curadas para chips rápidos y descubrimiento autónomo previo al evento. */
  discoveryQueries: string[];
};

export type CommercialEventOverride = {
  family: CommercialEventFamily;
  year: number;
  start: string;
  end: string;
  peakDate?: string;
  sourceUrl: string;
  confirmedAt: string;
};

export type CommercialEventOverridesMap = Record<string, CommercialEventOverride>;

const DAY_MS = 24 * 60 * 60 * 1000;

const argentinaCalendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Argentina/Buenos_Aires",
});

/** Día comercial en Argentina, YYYY-MM-DD, incluso si el servidor corre en UTC. */
export function argentinaDay(now: Date): string {
  return argentinaCalendar.format(now);
}

export function normalizeEventText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatIsoDate(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T12:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function addDaysIso(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T12:00:00Z`) + days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

export function daysBetweenIso(fromIso: string, toIso: string): number {
  return Math.round(
    (Date.parse(`${toIso}T12:00:00Z`) - Date.parse(`${fromIso}T12:00:00Z`)) / DAY_MS,
  );
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Domingo de Pascua gregoriano (algoritmo de Meeus/Jones/Butcher). */
export function gregorianEaster(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = marzo, 4 = abril
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return formatIsoDate(year, month, day);
}

/**
 * Devuelve el N-ésimo día de la semana de un mes (month 1..12, weekday 0=Dom..6=Sáb, nth >= 1).
 */
export function nthWeekdayOfMonth(
  year: number,
  month: number,
  weekday: number,
  nth: number,
): string {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const offset = (weekday - firstDow + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return formatIsoDate(year, month, day);
}

export function overrideKey(family: CommercialEventFamily, year: number): string {
  return `${family}-${year}`;
}

// Fechas de eventos CACE ya publicadas/confirmadas para 2026.
// Años posteriores (2027+) quedan como "estimated" hasta que una fuente oficial las confirme.
const KNOWN_CONFIRMED_OVERRIDES: CommercialEventOverridesMap = {
  "hot-sale-2026": {
    family: "hot-sale",
    year: 2026,
    start: "2026-05-11",
    end: "2026-05-17",
    peakDate: "2026-05-11",
    sourceUrl: "https://www.hotsale.com.ar/",
    confirmedAt: "2026-05-01T00:00:00.000Z",
  },
  "cybermonday-2026": {
    family: "cybermonday",
    year: 2026,
    start: "2026-11-02",
    end: "2026-11-08",
    peakDate: "2026-11-02",
    sourceUrl: "https://www.cybermonday.com.ar/",
    confirmedAt: "2026-10-15T00:00:00.000Z",
  },
};

type EventDefinition = Omit<
  CommercialEvent,
  "slug" | "year" | "name" | "start" | "end" | "peakDate" | "dateStatus" | "sourceUrl"
> & {
  resolveWindow: (year: number) => {
    start: string;
    end: string;
    peakDate: string;
    dateStatus: CommercialEventDateStatus;
    sourceUrl?: string;
  };
};

const EVENT_DEFINITIONS: EventDefinition[] = [
  {
    family: "ano-nuevo",
    shortName: "Año Nuevo",
    priority: 70,
    theme: "indigo",
    icon: "ano-nuevo",
    headline: "Comenzá el año comparando precios reales",
    subheadline: "Revisá el historial antes de aprovechar las últimas promos de fin de año.",
    aliases: ["ano nuevo", "fin de ano", "feliz ano", "happy new year", "brindis"],
    categorySlugs: ["televisores", "audio", "pequenos-electrodomesticos", "electrodomesticos", "hogar"],
    productKeywords: ["parlante", "smart tv", "aire acondicionado", "cafetera", "heladera", "auriculares"],
    discoveryQueries: ["parlante bluetooth", "smart tv 55", "aire acondicionado", "auriculares inalambricos", "cafetera expreso"],
    resolveWindow: (year) => ({
      start: formatIsoDate(year - 1, 12, 26),
      end: formatIsoDate(year, 1, 1),
      peakDate: formatIsoDate(year, 1, 1),
      dateStatus: "confirmed",
    }),
  },
  {
    family: "reyes-magos",
    shortName: "Reyes Magos",
    priority: 80,
    theme: "violet",
    icon: "reyes-magos",
    headline: "Regalos de Reyes sin pagar de más",
    subheadline: "Compará juguetes, consolas, bicicletas y tecnología en tiendas argentinas.",
    aliases: ["reyes magos", "dia de reyes", "reyes", "jugueterias reyes"],
    categorySlugs: ["consolas-videojuegos", "deportes", "audio", "celulares"],
    productKeywords: ["juguete", "lego", "muneca", "playstation", "nintendo", "xbox", "joystick", "bicicleta", "monopatin", "tablet", "patines", "pelota"],
    discoveryQueries: ["bicicleta rodado 20", "playstation 5", "nintendo switch", "juguete lego", "tablet infantil"],
    resolveWindow: (year) => ({
      start: formatIsoDate(year, 1, 2),
      end: formatIsoDate(year, 1, 6),
      peakDate: formatIsoDate(year, 1, 6),
      dateStatus: "confirmed",
    }),
  },
  {
    family: "san-valentin",
    shortName: "San Valentín",
    priority: 65,
    theme: "rose",
    icon: "san-valentin",
    headline: "Ideas para San Valentín con precio verificado",
    subheadline: "Chequeá si el descuento en perfumes, audio y regalos es real antes de comprar.",
    aliases: ["san valentin", "dia de los enamorados", "enamorados", "valentin"],
    categorySlugs: ["audio", "indumentaria", "celulares", "pequenos-electrodomesticos"],
    productKeywords: ["perfume", "fragancia", "eau de parfum", "reloj", "smartwatch", "auriculares", "cafetera", "secador", "planchita"],
    discoveryQueries: ["perfume importado", "smartwatch", "auriculares bluetooth", "cafetera nespresso", "planchita de pelo"],
    resolveWindow: (year) => ({
      start: formatIsoDate(year, 2, 7),
      end: formatIsoDate(year, 2, 14),
      peakDate: formatIsoDate(year, 2, 14),
      dateStatus: "confirmed",
    }),
  },
  {
    family: "vuelta-al-colegio",
    shortName: "Vuelta al colegio",
    priority: 72,
    theme: "sky",
    icon: "vuelta-al-colegio",
    headline: "Prepará la vuelta a clases al mejor precio",
    subheadline: "Notebooks, mochilas, útiles, impresoras y zapatillas comparadas entre tiendas.",
    aliases: [
      "vuelta al colegio",
      "vuelta al cole",
      "vuelta a clases",
      "regreso a clases",
      "back to school",
      "escolar",
      "escolares",
      "utiles escolares",
      "librerias",
    ],
    categorySlugs: ["notebooks", "componentes-pc", "deportes", "indumentaria", "hogar"],
    productKeywords: ["notebook", "mochila", "cartuchera", "carpeta", "cuaderno", "impresora", "tablet", "escritorio", "silla", "zapatillas", "calculadora"],
    discoveryQueries: ["notebook lenovo", "mochila escolar", "impresora multifuncion", "escritorio juvenil", "zapatillas colegiales"],
    resolveWindow: (year) => ({
      start: formatIsoDate(year, 2, 15),
      end: formatIsoDate(year, 2, isLeapYear(year) ? 29 : 28),
      peakDate: formatIsoDate(year, 2, 23),
      dateStatus: "confirmed",
    }),
  },
  {
    family: "pascuas",
    shortName: "Pascuas",
    priority: 68,
    theme: "amber",
    icon: "pascuas",
    headline: "Pascuas y Semana Santa: compará antes de comprar",
    subheadline: "Seguí promociones bancarias vigentes y precios verificados de cocina, hogar y regalos.",
    aliases: ["pascuas", "pascua", "semana santa", "huevo de pascua", "huevos de pascua"],
    categorySlugs: ["pequenos-electrodomesticos", "hogar", "consolas-videojuegos"],
    productKeywords: ["batidora", "horno electrico", "cafetera", "licuadora", "freidora de aire", "juguete", "vajilla"],
    discoveryQueries: ["batidora planetaria", "horno electrico", "freidora de aire", "cafetera filtro", "licuadora"],
    resolveWindow: (year) => {
      const easter = gregorianEaster(year);
      return {
        start: addDaysIso(easter, -6),
        end: easter,
        peakDate: easter,
        dateStatus: "confirmed",
      };
    },
  },
  {
    family: "hot-sale",
    shortName: "Hot Sale",
    priority: 100,
    theme: "emerald",
    icon: "hot-sale",
    headline: "Detectá ofertas reales durante el Hot Sale",
    subheadline: "Comparamos cada precio contra su promedio de 60 días para filtrar subas previas.",
    dateNote: "Ventana típica de mayo; la fecha oficial la anuncia CACE.",
    aliases: ["hot sale", "hotsale", "hot week", "hotweek"],
    categorySlugs: [
      "celulares",
      "notebooks",
      "televisores",
      "electrodomesticos",
      "componentes-pc",
      "audio",
      "pequenos-electrodomesticos",
      "herramientas",
      "consolas-videojuegos",
      "deportes",
      "hogar",
      "indumentaria",
    ],
    productKeywords: [],
    anyCategoryDeals: true,
    discoveryQueries: ["smart tv 55 samsung", "samsung galaxy a55", "heladera whirlpool", "lavarropas automatico", "rtx 5070", "notebook 16gb"],
    resolveWindow: (year) => {
      // Ventana típica de CACE: segundo lunes de mayo (7 días incluyendo Hot Week).
      const start = nthWeekdayOfMonth(year, 5, 1, 2);
      return {
        start,
        end: addDaysIso(start, 6),
        peakDate: start,
        dateStatus: "estimated",
        sourceUrl: "https://www.hotsale.com.ar/",
      };
    },
  },
  {
    family: "dia-del-padre",
    shortName: "Día del Padre",
    priority: 85,
    theme: "indigo",
    icon: "dia-del-padre",
    headline: "Regalos para el Día del Padre con historial real",
    subheadline: "Herramientas, tecnología, perfumes y café comparados en tiendas oficiales.",
    aliases: ["dia del padre", "especial padre", "regalo papa", "para papa"],
    categorySlugs: ["herramientas", "celulares", "audio", "componentes-pc", "televisores"],
    productKeywords: ["taladro", "amoladora", "atornillador", "perfume", "afeitadora", "cortadora de pelo", "smartwatch", "parlante", "auriculares", "cafetera", "termo", "parrilla"],
    discoveryQueries: ["taladro bosch", "amoladora makita", "afeitadora philips", "perfume hombre", "smartwatch garmin"],
    resolveWindow: (year) => {
      // En Argentina: tercer domingo de junio.
      const sunday = nthWeekdayOfMonth(year, 6, 0, 3);
      return {
        start: addDaysIso(sunday, -7),
        end: sunday,
        peakDate: sunday,
        dateStatus: "confirmed",
      };
    },
  },
  {
    family: "dia-del-amigo",
    shortName: "Día del Amigo",
    priority: 65,
    theme: "violet",
    icon: "dia-del-amigo",
    headline: "Día del Amigo: compará regalos y promos bancarias",
    subheadline: "Auriculares, parlantes, gaming y detalles con precio verificado.",
    aliases: ["dia del amigo", "semana de la amistad", "amigos"],
    categorySlugs: ["audio", "consolas-videojuegos", "deportes", "indumentaria"],
    productKeywords: ["auriculares", "parlante", "termo", "mate", "mouse gamer", "teclado", "joystick", "zapatillas", "perfume"],
    discoveryQueries: ["parlante jbl", "auriculares gamer", "mouse logitech", "termo stanley", "teclado mecanico"],
    resolveWindow: (year) => ({
      start: formatIsoDate(year, 7, 13),
      end: formatIsoDate(year, 7, 20),
      peakDate: formatIsoDate(year, 7, 20),
      dateStatus: "confirmed",
    }),
  },
  {
    family: "dia-del-nino",
    shortName: "Día del Niño",
    priority: 85,
    theme: "sky",
    icon: "dia-del-nino",
    headline: "Día del Niño y de las Infancias sin sobreprecios",
    subheadline: "Compará juguetes, videojuegos, bicicletas y tablets antes de comprar.",
    aliases: ["dia del nino", "dia de la ninez", "dia de las infancias", "infancias", "ninez", "mes de las infancias"],
    categorySlugs: ["consolas-videojuegos", "deportes", "audio", "celulares"],
    productKeywords: ["juguete", "lego", "muneca", "playstation", "nintendo", "xbox", "joystick", "bicicleta", "monopatin", "tablet", "pelota", "patines", "auriculares"],
    discoveryQueries: ["bicicleta infantil", "consola playstation 5", "nintendo switch", "tablet samsung", "monopatin plegable"],
    resolveWindow: (year) => {
      // En Argentina: tercer domingo de agosto (regla CAJI habitual).
      const sunday = nthWeekdayOfMonth(year, 8, 0, 3);
      return {
        start: addDaysIso(sunday, -7),
        end: sunday,
        peakDate: sunday,
        dateStatus: "confirmed",
      };
    },
  },
  {
    family: "dia-de-la-primavera",
    shortName: "Día de la Primavera",
    priority: 60,
    theme: "emerald",
    icon: "dia-de-la-primavera",
    headline: "Llegó la Primavera: deportes, aire libre y audio",
    subheadline: "Zapatillas, bicicletas, parlantes y jardín con precios verificados.",
    aliases: ["dia de la primavera", "dia del estudiante", "primavera", "mes de la primavera"],
    categorySlugs: ["deportes", "indumentaria", "audio", "herramientas", "hogar"],
    productKeywords: ["bicicleta", "zapatillas", "parlante", "carpa", "conservadora", "reposera", "bordeadora", "cortadora de cesped", "patines"],
    discoveryQueries: ["bicicleta mountain bike", "zapatillas running", "parlante portatil", "bordeadora electrica", "conservadora"],
    resolveWindow: (year) => ({
      start: formatIsoDate(year, 9, 14),
      end: formatIsoDate(year, 9, 21),
      peakDate: formatIsoDate(year, 9, 21),
      dateStatus: "confirmed",
    }),
  },
  {
    family: "dia-de-la-madre",
    shortName: "Día de la Madre",
    priority: 88,
    theme: "rose",
    icon: "dia-de-la-madre",
    headline: "Regalos para el Día de la Madre al precio justo",
    subheadline: "Electrodomésticos, tecnología, perfumes y cuidado personal comparados.",
    aliases: ["dia de la madre", "especial madre", "regalo mama", "para mama", "mes de mama"],
    categorySlugs: ["pequenos-electrodomesticos", "electrodomesticos", "celulares", "audio", "hogar"],
    productKeywords: ["perfume", "fragancia", "cafetera", "freidora de aire", "aspiradora robot", "secador", "planchita", "smartwatch", "celular", "tablet", "auriculares", "batidora"],
    discoveryQueries: ["cafetera expreso", "freidora de aire", "aspiradora robot", "perfume mujer", "celular samsung galaxy"],
    resolveWindow: (year) => {
      // En Argentina: tercer domingo de octubre.
      const sunday = nthWeekdayOfMonth(year, 10, 0, 3);
      return {
        start: addDaysIso(sunday, -7),
        end: sunday,
        peakDate: sunday,
        dateStatus: "confirmed",
      };
    },
  },
  {
    family: "cybermonday",
    shortName: "CyberMonday",
    priority: 100,
    theme: "indigo",
    icon: "cybermonday",
    headline: "Verificá cada descuento del CyberMonday",
    subheadline: "Separamos bajas reales de precios inflados usando el historial de 60 días.",
    dateNote: "Ventana típica de noviembre; la fecha oficial la anuncia CACE.",
    aliases: ["cybermonday", "cyber monday", "cyber week", "cyberweek"],
    categorySlugs: [
      "celulares",
      "notebooks",
      "televisores",
      "electrodomesticos",
      "componentes-pc",
      "audio",
      "pequenos-electrodomesticos",
      "herramientas",
      "consolas-videojuegos",
      "deportes",
      "hogar",
      "indumentaria",
    ],
    productKeywords: [],
    anyCategoryDeals: true,
    discoveryQueries: ["smart tv 55", "aire acondicionado inverter", "iphone 16 pro", "notebook lenovo", "lavarropas inverter", "ryzen 5 5600"],
    resolveWindow: (year) => {
      // Ventana típica de CACE: primer lunes de noviembre (7 días incluyendo Cyber Week).
      const start = nthWeekdayOfMonth(year, 11, 1, 1);
      return {
        start,
        end: addDaysIso(start, 6),
        peakDate: start,
        dateStatus: "estimated",
        sourceUrl: "https://www.cybermonday.com.ar/",
      };
    },
  },
  {
    family: "black-friday",
    shortName: "Black Friday",
    priority: 92,
    theme: "violet",
    icon: "black-friday",
    headline: "Black Friday: chequeá el historial antes de comprar",
    subheadline: "Comparamos el precio publicado hoy frente al promedio real de las tiendas.",
    aliases: ["black friday", "blackfriday", "black week", "blackweek"],
    categorySlugs: [
      "celulares",
      "notebooks",
      "televisores",
      "componentes-pc",
      "audio",
      "electrodomesticos",
      "consolas-videojuegos",
      "pequenos-electrodomesticos",
    ],
    productKeywords: [],
    anyCategoryDeals: true,
    discoveryQueries: ["placa de video rtx", "smart tv 65", "auriculares sony", "monitor gamer", "ssd nvme 1tb"],
    resolveWindow: (year) => {
      // Viernes posterior al cuarto jueves de noviembre.
      const thanksgiving = nthWeekdayOfMonth(year, 11, 4, 4);
      const friday = addDaysIso(thanksgiving, 1);
      return {
        start: friday,
        end: addDaysIso(friday, 2),
        peakDate: friday,
        dateStatus: "confirmed",
      };
    },
  },
  {
    family: "navidad",
    shortName: "Navidad",
    priority: 95,
    theme: "emerald",
    icon: "navidad",
    headline: "Regalos de Navidad con precio verificado",
    subheadline: "Tecnología, juguetes, electrodomésticos y regalos comparados entre tiendas.",
    aliases: ["navidad", "navideno", "navidena", "navidenos", "navidenas", "fiestas", "nochebuena", "papa noel", "arbolito"],
    categorySlugs: [
      "celulares",
      "consolas-videojuegos",
      "audio",
      "notebooks",
      "televisores",
      "pequenos-electrodomesticos",
      "deportes",
      "indumentaria",
    ],
    productKeywords: ["juguete", "lego", "perfume", "bicicleta", "playstation", "nintendo", "auriculares", "parlante", "smartwatch", "tablet", "celular"],
    discoveryQueries: ["playstation 5", "auriculares inalambricos", "parlante bluetooth", "perfume importado", "bicicleta", "celular motorola"],
    resolveWindow: (year) => ({
      start: formatIsoDate(year, 12, 10),
      end: formatIsoDate(year, 12, 24),
      peakDate: formatIsoDate(year, 12, 24),
      dateStatus: "confirmed",
    }),
  },
];

export const OFFICIAL_SYNC_FAMILIES: readonly CommercialEventFamily[] = [
  "hot-sale",
  "cybermonday",
];

function isValidOverride(override: CommercialEventOverride | undefined): override is CommercialEventOverride {
  if (!override) return false;
  if (!isValidIsoDate(override.start) || !isValidIsoDate(override.end)) return false;
  if (override.end < override.start) return false;
  if (daysBetweenIso(override.start, override.end) > 21) return false;
  return true;
}

/** Genera todos los eventos comerciales de Argentina para un año dado. */
export function getCommercialEventsForYear(
  year: number,
  overrides?: CommercialEventOverridesMap,
): CommercialEvent[] {
  return EVENT_DEFINITIONS.map((def) => {
    const key = overrideKey(def.family, year);
    const dynamicOverride = overrides?.[key];
    const knownOverride = KNOWN_CONFIRMED_OVERRIDES[key];
    const appliedOverride = isValidOverride(dynamicOverride)
      ? dynamicOverride
      : isValidOverride(knownOverride)
        ? knownOverride
        : undefined;
    const baseWindow = def.resolveWindow(year);
    const start = appliedOverride?.start ?? baseWindow.start;
    const end = appliedOverride?.end ?? baseWindow.end;
    const peakDate =
      appliedOverride?.peakDate && isValidIsoDate(appliedOverride.peakDate)
        ? appliedOverride.peakDate
        : appliedOverride
          ? start
          : baseWindow.peakDate;
    const dateStatus: CommercialEventDateStatus = appliedOverride
      ? "confirmed"
      : baseWindow.dateStatus;
    const sourceUrl = appliedOverride?.sourceUrl ?? baseWindow.sourceUrl;

    return {
      slug: key,
      family: def.family,
      year,
      name: `${def.shortName} ${year}`,
      shortName: def.shortName,
      start,
      end,
      peakDate,
      dateStatus,
      dateNote: dateStatus === "estimated" ? def.dateNote : undefined,
      sourceUrl,
      priority: def.priority,
      theme: def.theme,
      icon: def.icon,
      headline: def.headline,
      subheadline: def.subheadline,
      aliases: def.aliases,
      categorySlugs: def.categorySlugs,
      productKeywords: def.productKeywords,
      anyCategoryDeals: def.anyCategoryDeals,
      discoveryQueries: def.discoveryQueries,
    };
  });
}

/** Eventos del año argentino actual (export de compatibilidad). */
export const commercialEvents: CommercialEvent[] = getCommercialEventsForYear(
  Number(argentinaDay(new Date()).slice(0, 4)),
);

export function getEventPhase(event: Pick<CommercialEvent, "start" | "end">, now: Date = new Date()): CommercialEventPhase {
  const today = argentinaDay(now);
  if (today > event.end) return "ended";
  if (today >= event.start) return "active";
  return "upcoming";
}

export function daysUntilEvent(event: Pick<CommercialEvent, "start">, now: Date = new Date()): number {
  return daysBetweenIso(argentinaDay(now), event.start);
}

/**
 * Devuelve todos los eventos activos o próximos dentro de `windowDays`, ordenados por:
 * 1) Activos antes que próximos.
 * 2) Entre activos: mayor prioridad, luego el que termina antes, luego el que empezó antes.
 * 3) Entre próximos: el que empieza antes, luego mayor prioridad.
 */
export function getRelevantEvents(
  now: Date = new Date(),
  windowDays = 21,
  overrides?: CommercialEventOverridesMap,
): CommercialEvent[] {
  const today = argentinaDay(now);
  const year = Number(today.slice(0, 4));
  const lastDay = addDaysIso(today, Math.max(0, windowDays));

  const seen = new Set<string>();
  const candidates: CommercialEvent[] = [];
  for (const y of [year - 1, year, year + 1]) {
    for (const event of getCommercialEventsForYear(y, overrides)) {
      if (seen.has(event.slug)) continue;
      seen.add(event.slug);
      if (event.end >= today && event.start <= lastDay) {
        candidates.push(event);
      }
    }
  }

  return candidates.sort((a, b) => {
    const aActive = a.start <= today;
    const bActive = b.start <= today;
    if (aActive !== bActive) return aActive ? -1 : 1;
    if (aActive) {
      return (
        b.priority - a.priority ||
        a.end.localeCompare(b.end) ||
        a.start.localeCompare(b.start) ||
        a.slug.localeCompare(b.slug)
      );
    }
    return (
      a.start.localeCompare(b.start) ||
      b.priority - a.priority ||
      a.slug.localeCompare(b.slug)
    );
  });
}

/** Devuelve el evento comercial principal (activo o próximo dentro de `windowDays`). */
export function getRelevantEvent(
  now: Date = new Date(),
  windowDays = 21,
  overrides?: CommercialEventOverridesMap,
): CommercialEvent | null {
  return getRelevantEvents(now, windowDays, overrides)[0] ?? null;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function textMatchesAlias(normalizedText: string, alias: string): boolean {
  const cleanAlias = normalizeEventText(alias);
  if (!cleanAlias) return false;
  if (cleanAlias.includes(" ")) {
    return normalizedText.includes(cleanAlias);
  }
  return new RegExp(`(?:^|\\s)${escapeRegex(cleanAlias)}(?:$|\\s)`).test(normalizedText);
}

/**
 * Detecta eventos comerciales mencionados en un texto (promoción, título o nota).
 * Evalúa el año argentino actual (y el próximo si el evento se nombra con ese año o
 * ya finalizó y está cerca del cambio de año).
 */
export function matchCommercialEvents(
  text: string,
  now: Date = new Date(),
  overrides?: CommercialEventOverridesMap,
): CommercialEvent[] {
  const normalizedText = normalizeEventText(text);
  if (!normalizedText) return [];
  const today = argentinaDay(now);
  const currentYear = Number(today.slice(0, 4));
  const explicitYearMatch = /\b(20\d{2})\b/.exec(normalizedText);
  const targetYear = explicitYearMatch ? Number(explicitYearMatch[1]) : currentYear;
  const years = targetYear === currentYear ? [currentYear] : [targetYear, currentYear];

  const matched = new Map<CommercialEventFamily, CommercialEvent>();
  for (const year of years) {
    for (const event of getCommercialEventsForYear(year, overrides)) {
      if (matched.has(event.family)) continue;
      // En diciembre tardío sin año explícito, "Año Nuevo" / "Reyes" corresponde al año siguiente.
      const resolvedEvent =
        !explicitYearMatch &&
        year === currentYear &&
        (event.family === "ano-nuevo" || event.family === "reyes-magos") &&
        today >= `${currentYear}-12-15`
          ? getCommercialEventsForYear(currentYear + 1, overrides).find((e) => e.family === event.family) ?? event
          : event;
      const aliases = [resolvedEvent.name, resolvedEvent.shortName, ...resolvedEvent.aliases];
      if (aliases.some((alias) => textMatchesAlias(normalizedText, alias))) {
        matched.set(resolvedEvent.family, resolvedEvent);
      }
    }
  }
  return Array.from(matched.values());
}

/** Verifica si un texto coincide con alguno de los alias/nombres de un evento concreto. */
export function textMatchesEvent(text: string, event: Pick<CommercialEvent, "name" | "shortName" | "aliases">): boolean {
  const normalized = normalizeEventText(text);
  if (!normalized) return false;
  return [event.name, event.shortName, ...event.aliases].some((alias) =>
    textMatchesAlias(normalized, alias),
  );
}

const shortDateFormatter = new Intl.DateTimeFormat("es-AR", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
});

export function formatEventDateRange(event: Pick<CommercialEvent, "start" | "end">): string {
  const s = shortDateFormatter.format(new Date(`${event.start}T12:00:00Z`)).replace(/\.$/, "");
  const e = shortDateFormatter.format(new Date(`${event.end}T12:00:00Z`)).replace(/\.$/, "");
  if (event.start === event.end) return s;
  return `${s} al ${e}`;
}
