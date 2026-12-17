# Sistema automático de eventos comerciales (Argentina)

Reemplaza el listado fijo de 2026 por un calendario dinámico que calcula cada año (`2026, 2027, 2028+`) en zona horaria `America/Argentina/Buenos_Aires`, sin editar código ni agregar migraciones de PostgreSQL.

## 1. Calendario de 14 eventos (`src/data/commercialEvents.ts`)

| Evento | Regla de cálculo | Estado por defecto | Prioridad |
| --- | --- | --- | ---: |
| Año Nuevo | 26 dic (año-1) al 1 ene | `confirmed` | 70 |
| Reyes Magos | 2 al 6 ene | `confirmed` | 80 |
| San Valentín | 7 al 14 feb | `confirmed` | 65 |
| Vuelta al colegio | 15 al 28 feb (29 en bisiesto) | `confirmed` | 72 |
| Pascuas | Domingo de Pascua (Meeus/Jones/Butcher) y 6 días previos | `confirmed` | 68 |
| Hot Sale | 2.º lunes de mayo, 7 días (2026 confirmado) | `estimated` (2027+) | 100 |
| Día del Padre | 3.er domingo de junio y 7 días previos | `confirmed` | 85 |
| Día del Amigo | 13 al 20 jul | `confirmed` | 65 |
| Día del Niño / Infancias | 3.er domingo de agosto y 7 días previos (CAJI) | `confirmed` | 85 |
| Día de la Primavera | 14 al 21 sep | `confirmed` | 60 |
| Día de la Madre | 3.er domingo de octubre y 7 días previos | `confirmed` | 88 |
| CyberMonday | 1.er lunes de noviembre, 7 días (2026 confirmado) | `estimated` (2027+) | 100 |
| Black Friday | Viernes posterior al 4.º jueves de nov (3 días) | `confirmed` | 92 |
| Navidad | 10 al 24 dic | `confirmed` | 95 |

- **Ventana y retiro:** `getRelevantEvents(now, 21, overrides)` evalúa `[year - 1, year, year + 1]`, muestra cada evento hasta 21 días antes y lo oculta al vencer su `end`.
- **Superposición:** activos antes que próximos; entre activos gana mayor `priority`, luego menor `end`; entre próximos gana menor `start`, luego mayor `priority`.

## 2. Sincronización de fuentes oficiales (`src/services/commercialEventSyncService.ts`)

- Solo consulta orígenes oficiales en allowlist (`https://www.hotsale.com.ar/` y `https://www.cybermonday.com.ar/`) desde el cron diario ya existente (`/api/internal/evaluate-bank-promos`), nunca durante visitas de usuarios.
- Extrae fechas desde JSON-LD `schema.org/Event` o rangos explícitos en español/numéricos, validando mes esperado, duración `0..14` días y mención al evento. Si es ambiguo o falla la red, el evento permanece `estimated` y `bankPromoBotService` nunca autopublica promos usando ventanas estimadas.
- Guarda overrides en Upstash Redis bajo `price-radar:commercial-events:overrides:v1` (TTL 180 días) con caché en memoria de 1 hora por instancia serverless. Protegido por `acquireCronRunGuard` (`commercial-events-sync`, máx. 1 corrida/día, 12 h mínimo) y `AbortSignal.timeout(4000)`, `redirect: "error"`, tope `300 KB`.

## 3. Carteles, promociones y productos (`CommercialEventBanner`, `promoHighlights.ts`)

- **Carteles:** 6 paletas armonizadas con la identidad azul/violeta/verde de PrecioRadar y 14 íconos SVG propios. Muestra fase (`Evento activo`, `Comienza mañana`, `Próximo · en X días`), pill `Fecha estimada · a confirmar` cuando aplica, eventos secundarios superpuestos y `currentPath` para omitir botones que enlacen a la misma ruta.
- **Promos:** `parseModoHighlights` (resumen MODO cacheado 1 h) y `rankBankPromosForEvent` cruzan nombres, variantes y sinónimos contra todos los eventos relevantes sin inventar descuentos ni vigencias.
- **Productos:** `getEventStorePrices` ejecuta como máximo 3 consultas acotadas a PostgreSQL (≤ 80 ofertas, ≤ 4.000 capturas de 60 días ordenadas descendente para no perder la captura reciente, y tiendas activas hermanas). `filterAndRankEventOffers` descarta demo, agotados, no verificados, no ARS, `matchConfidence < 95`, sin captura coincidente en 24 h y veredicto `INFLATED` de `detectDealQuality`. Prioriza `REAL > MINOR > NO_DATA`, coincidencia por palabra clave/categoría y multi-tienda. Si no hay coincidencias del evento, informa un fallback honesto con precios recientes generales y chips de búsqueda en vivo.

## 4. Descubrimiento previo (`src/services/discoveryQueueService.ts`)

- `seedDiscoveryJobs` revisa `getRelevantEvents(now, 21, overrides)` (usando solo caché, sin HTTP externos) y encola hasta 6 jobs `search_query` (`priority: 75`, `dedupeKey: event:<slug>:<query>`, deduplicados 7 días) para búsquedas del evento con `< 2` productos reales disponibles en el catálogo.
- Mantiene intactos `DISCOVERY_QUEUE_ENABLED` y `DISCOVERY_DAILY_BUDGET` (`20` tareas/día).

## 5. Consumo estimado y limitaciones

- **Costo adicional:** \$0 (0 migraciones, 0 crons nuevos, 0 APIs pagas). Máximo 2 `GET` HTTP/día a CACE cuando hay ediciones `estimated`; 1 lectura a Upstash Redis/hora/instancia; ≤ 3 queries acotadas en `/promos-hoy`.
- **Limitaciones:** si CACE renderiza las fechas solo por JS o bloquea el `GET`, el evento sigue mostrándose como `estimated` hasta poder confirmarlo; los corrimientos excepcionales del Día del Niño en años electorales no se scrapean automáticamente; el badge `-X% real vs. 60d` exige ≥ 14 capturas en 60 días.
