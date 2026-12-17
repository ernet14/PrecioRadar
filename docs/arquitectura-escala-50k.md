# Arquitectura de escala hacia 50.000 productos y 100 tiendas

Evaluación de capacidad real de **Supabase** y **Vercel** y plan progresivo para escalar PrecioRadar sin inventar productos ni disparar costos imprevistos.

## 1. Estimación de almacenamiento y egress en Supabase (PostgreSQL)

Basado en el esquema actual (`prisma/schema.prisma`) y los tamaños medidos en producción (`1.782` productos, `3.412` ofertas, `221.322` filas de `PriceHistory`):

| Entidad | Escenario actual (~1,8k) | Objetivo intermedio (10k / 40 tiendas) | Objetivo final (50k / 100 tiendas) |
| :--- | :---: | :---: | :---: |
| `Product` (~1,2 KB c/u con índices) | ~2 MB | ~12 MB | ~60 MB |
| `ProductOffer` (~1,5 KB c/u, prom. 2,5 ofertas/prod) | ~5 MB | ~38 MB | ~190 MB |
| `PriceHistory` (~180 B c/u, 1 captura/día, 90 días) | ~40 MB | ~200 MB | ~1,0 GB (sin compactar) |
| `PriceHistory` (365 días, 1 captura/día) | ~120 MB | ~800 MB | **~4,1 GB** (sin compactar) |
| Tablas auxiliares (`SearchLog`, `DiscoveryJob`, `ProviderLog`) | ~15 MB | ~60 MB | ~180 MB |
| **Total estimado (con 365d compactados)** | **~80 MB** | **~350 MB** | **~1,2–1,6 GB** |

### Cómo cabe con compactación eficiente
- **0–90 días:** resolución diaria (1 captura real por oferta por día calendario; solo se inserta si cambió el precio o pasó el umbral de refresco).
- **91–365 días:** compactar `PriceHistory` antiguo a **1 captura semanal** (mínimo/mediana real de la semana) o guardar solo cambios de precio (`price != prev_price`). Reduce el volumen anual ~70% sin inventar datos.
- **Limpieza de logs:** retener `ProviderLog` 14 días y `DiscoveryJob` completados 7 días.
- **Límite de plan:**
  - **Supabase Free (500 MB disco / 5 GB egress/mes):** suficiente hasta **~6.000–8.000 productos** con refresco acotado y `DataRadarSnapshot` persistido (sin lecturas de tabla completa por visita).
  - **Supabase Pro (US\$25/mes · 8 GB disco / 250 GB egress/mes):** necesario a partir de **~10.000 productos**; soporta cómodamente **50.000 productos y 100 tiendas** con compactación semanal del historial antiguo.

## 2. Límites de Vercel y conveniencia de separar el colector

### Cuándo alcanza Vercel Hobby (US\$0) / Pro (US\$20/mes)
- En **Vercel Hobby**, los crons son 1x/día con timeout de 10–60 s y las IPs son de datacenter US (lo que dispara 403 en **Frávega** y mayores tasas de bloqueo WAF).
- El frontend SSR + `/api/search` (búsqueda progresiva `catalog` → `core` → `all`) + `/api/search/suggest` funcionan de forma óptima en **Vercel** usando **Transaction Pooler (puerto 6543, `DATABASE_POOL_MAX=3`)**.

### Recomendación: separar el worker de recopilación/descubrimiento
A partir de **5.000+ productos** (o para habilitar Frávega y correr la cola `DiscoveryJob` de forma continua sin consumir `maxDuration` ni invocations de Vercel):

1. **Web y APIs interactivas → Vercel** (SSR, `/buscar`, `/producto/[slug]`, `/indice`, `/api/search`, `/api/search/suggest`, `/api/internal/health-watch`).
2. **Worker colector dedicado → VPS liviano en Argentina o región SA** (ej. 1–2 vCPU, 1–2 GB RAM, ~US\$5–10/mes en proveedor local/SA, o contenedor en Railway/Fly.io `gru`/`eze`; alternativa sin costo inicial: **GitHub Actions** cron cada 1–6 h para el descubrimiento básico).
   - Ejecuta `processDiscoveryQueue()` (con `DISCOVERY_QUEUE_ENABLED=true`) y `refresh-prices` por lotes contra el mismo PostgreSQL (vía pooler 6543).
   - Respeta `crawlDelaySeconds` por tienda (p. ej. 10 s en Deffo/Slot One) y backoffs exponenciales en `DiscoveryJob` sin expirar a los 60 s.
   - Con IP argentina legítima permite evaluar/habilitar `FRAVEGA_ENABLED=true` sin evadir WAF ni CAPTCHAs.
   - Aísla picos de red y CPU del tráfico de usuarios.

## 3. Controles de seguridad, costos e interruptores de emergencia

| Control | Mecanismo implementado |
| :--- | :--- |
| Kill switch de descubrimiento | `DISCOVERY_QUEUE_ENABLED="false"` por defecto; bloquea antes de tocar tiendas. |
| Presupuesto diario de cola | `DISCOVERY_DAILY_BUDGET="120"` respaldado por `acquireCronRunGuard` (Upstash Redis). |
| Búsqueda web Brave | Desactivada por defecto (`BRAVE_SEARCH_API_KEY` vacío y `WEB_SEARCH_DAILY_LIMIT=0`). |
| Caché de búsqueda | TTL configurable (`SEARCH_CACHE_TTL_SECONDS=60`) + `Cache-Control: s-maxage=60` en `/api/search/suggest`. |
| Rate limiting | `search` (25/min), `suggest` (60/min), `out` (30/min) en `src/lib/ratelimit.ts`. |
| SSRF y validación de URLs | Allowlist de hosts desde `storeRegistry`, bloqueo de IPs privadas/localhost, `redirect: "error"` en lectores HTML, rechazo de query/hash en enlaces de `webStores`. |
| Degradación sin datos falsos | Sin DB o con error, nunca se devuelven demos ni falsos «producto no encontrado»; `/api/internal/health-watch` y `/api/internal/daily-report` envían alertas con dedupe vía Upstash/memoria y responden HTTP `503`. |
