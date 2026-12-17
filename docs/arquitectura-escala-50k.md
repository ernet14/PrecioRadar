# Arquitectura de escala hacia 50.000 productos y 100 tiendas

Evaluación basada en el **consumo real medido en producción (`2026-12-17T02:10Z`)**, el plan de **actualización progresiva de precios** y el **arranque gradual de descubrimiento** antes de recomendar ningún servicio pago.

## 1. Consumo real medido en producción (Supabase `iucg…qrow`)

Lectura exacta vía PostgREST (`HEAD count=exact`) y muestreo de 10 filas reales por tabla (`2026-12-17`):

| Tabla | Filas reales | Tamaño JSON prom. | JSON bruto estimado | Disco estimado (heap + índices) | Observación |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `PriceHistory` | 221.374 (`220.654` reales) | 305 B | 67,5 MB | ~75–95 MB | 2026-05-20 → 2026-12-16 (~2.000 filas/día activas). |
| `ProviderLog` | **65.286** | 220 B | 14,4 MB | ~18–25 MB | **Sin poda previa** desde 2026-05-15 (principal foco de limpieza). |
| `DataRadarSnapshot` | 1.306 | 8.172 B | 10,7 MB | ~2–4 MB (TOAST) | ~12 scopes/día; último `2026-09-07` (espera cron 11:00 UTC). |
| `SystemHealthLog` | 5.603 | 513 B | 2,9 MB | ~4 MB | Acumulado histórico. |
| `ProductOffer` | 3.425 (`2.909` disp.) | 516 B | 1,8 MB | ~3 MB | +13 filas nuevas tras recuperar DB. |
| `Product` | 1.792 (`1.645` reales) | 467 B | 0,8 MB | ~2 MB | +10 filas nuevas tras recuperar DB. |
| `ClickTracking` | 2.517 | 353 B | 0,9 MB | ~1,5 MB | — |
| `SearchLog` | 1.167 | 205 B | 0,2 MB | ~0,5 MB | — |
| Resto (`ScrapeJob` 893, `Store` 19, `Category` 37, `AuditLog` 70, `User` 5) | 1.024 | — | < 1 MB | ~2 MB | — |
| **Subtotal tablas de aplicación** | **303.591** | — | **~99 MB** | **~108–137 MB** | + ~25–40 MB base Supabase (auth/WAL). |

- **Total estimado actual:** **~133–177 MB de 500 MB** del plan Supabase Free (**~27–35%**).
- **Qué falta confirmar directamente en el panel:** PostgREST no expone el egress facturado del mes, y desde esta PC `pg_database_size()` no pudo consultarse porque el `.env` local conservaba la contraseña anterior (solo se actualizó Vercel Production). Antes de decidir cualquier upgrade, confirmar en **Supabase Dashboard → Settings → Usage** (Database size + Cached/Uncached Egress) y ejecutar en SQL Editor (solo lectura):

```sql
SELECT pg_size_pretty(pg_database_size(current_database())) AS db_total;
SELECT relname AS tabla,
       pg_size_pretty(pg_total_relation_size(relid)) AS total,
       pg_size_pretty(pg_relation_size(relid)) AS datos,
       pg_size_pretty(pg_indexes_size(relid)) AS indices,
       n_live_tup AS filas_est
FROM pg_stat_user_tables
ORDER BY pg_total_relation_size(relid) DESC
LIMIT 12;
```

- **Ahorro inmediato incorporado en v2:**
  1. `vtexProvider.ts` ya **no escribe `ProviderLog`** en búsquedas exitosas rápidas (< 3 s y sin errores), reduciendo ~95% el crecimiento de esa tabla.
  2. `priceCompactionService.ts` conserva el compactado de `PriceHistory` (diario 30–90d, semanal 90–365d, mensual > 365d; 3 filas clave/bucket: ancla + mín + máx) **y ahora poda por lotes** (hasta 5.000 filas/corrida/tabla): `ProviderLog` > 30d, `SystemHealthLog` > 90d y `DiscoveryJob` terminados > 14d.
  3. `priceSnapshotService.ts` ya no duplica `PriceHistory` cada 4 h si el precio no cambió (1 captura por día UTC cuando es igual; 4 h si cambió).

### Recomendación actual de plan
**NO contratar servicios pagos todavía.** Supabase Free + Vercel Hobby/actual alcanzan con holgura para la etapa inicial (`1,8k → ~6k–8k` productos). Evaluar **Supabase Pro (US\$25/mes · 8 GB disco / 250 GB egress)** recién cuando el panel real supere **350 MB de disco (70%)** o **3,5 GB/mes de egress (70%)**.

## 2. Actualización progresiva de precios (de 500/corrida a 50.000 productos)

El esquema anterior tomaba `500` ofertas secuenciales 1 vez por día: con 2.909 ofertas tardaba ~6 días por ciclo y corría riesgo de superar el timeout serverless de 60 s; con 50.000 productos (~125.000 ofertas) habría tardado **250 días**.

`snapshotCurrentPrices()` en `src/services/priceSnapshotService.ts` ahora aplica **selección por niveles (tiers)**, intercalado **round-robin por tienda** (evita ráfagas al mismo comercio), concurrencia acotada (`REFRESH_CONCURRENCY`, default `4`) y corte seguro por tiempo (`REFRESH_MAX_DURATION_MS`, default `45.000 ms`):

| Tier | Criterio | Frecuencia objetivo | % típico a 50k (125k of.) | Consultas/día a 50k |
| :--- | :--- | :---: | :---: | :---: |
| `hot` | `searchHits > 0`, seguidos (`TrackedProduct`) o con `Alert` activa | cada **6 h** | ~4% (5.000 of.) | ~20.000/día |
| `comparable` | Productos con `>= 2` tiendas activas distintas | cada **24 h** | ~30% (37.500 of.) | ~37.500/día |
| `longtail` | Resto de ofertas disponibles (1 tienda) | cada **72 h** | ~56% (70.000 of.) | ~23.300/día |
| `recovery` | `available = false` y `consecutiveFailures < 5` | cada **7 días** | ~10% (12.500 of.) | ~1.800/día |
| **Total** | `tier=all` (llena en orden `hot → comparable → longtail → recovery`) | — | **100%** | **~82.600/día** (~57/min) |

- **Cómo ejecutarlo según escala:**
  - **Hasta ~3.500 ofertas (hoy):** Vercel Cron / `cron-job.org` cada 2–4 h con `REFRESH_BATCH_LIMIT=120` y `REFRESH_CONCURRENCY=4` (~720–1.440 ofertas/día, cada corrida < 20 s).
  - **3.500–15.000 ofertas:** Cron externo cada 30–60 min o GitHub Actions (`limit=180–250`, ~4.000–8.000/día).
  - **15.000–125.000 ofertas (50k productos):** Separar un **worker dedicado** (VPS en Argentina/SA 1–2 vCPU, 1–2 GB RAM, ~US\$5–10/mes) con `REFRESH_BATCH_LIMIT=400`, `REFRESH_CONCURRENCY=8`, `maxDurationMs=300000` (5 min) en loop continuo — además habilita `FRAVEGA_ENABLED=true` desde IP argentina legítima.

## 3. Plan de activación y crecimiento gradual del descubrimiento

`DISCOVERY_QUEUE_ENABLED` arranca en `"false"` y el tope por defecto es **`DISCOVERY_DAILY_BUDGET="20"` tareas reales ejecutadas por día UTC** (verificado en `processDiscoveryQueue` contra la tabla `DiscoveryJob` y respaldado por Upstash Redis).

| Fase | `DISCOVERY_DAILY_BUDGET` | Cron sugerido (`/api/internal/discovery?action=both&limit=5`) | Altas estimadas/día | Criterio para pasar de fase (tras ≥ 7 días) |
| :--- | :---: | :--- | :---: | :--- |
| **0 (Deploy inicial)** | `20` (apagado) | Sin cron | 0 | Verificar 48 h sin errores tras publicar v2. |
| **1 (Conservadora)** | `20` | 4 veces/día (cada 6 h, `limit=5`) | ~100–300 | Disco < 250 MB, egress < 2 GB/mes, tasa de error < 5%. |
| **2 (Moderada)** | `50` | cada 2 h (`limit=5`) | ~300–700 | Disco < 350 MB, egress < 3,5 GB/mes, comparables en alza. |
| **3 (Crecimiento)** | `100` | cada 1 h (`limit=5`) o worker | ~600–1.200 | Evaluar Supabase Pro antes de superar 350 MB. |
| **4 (Escala 50k)** | `200–500` | Worker dedicado AR | ~1.500–3.500 | Supabase Pro + worker dedicado activos. |

Monitorear diariamente desde `/admin/monitor` (muestra `hoy X/Y tareas`, pendientes, errores 24 h y `pg_database_size`) o vía `GET /api/internal/discovery?action=stats`.

## 4. Controles de seguridad y costos

| Control | Mecanismo implementado |
| :--- | :--- |
| Kill switch de descubrimiento | `DISCOVERY_QUEUE_ENABLED="false"` por defecto. |
| Presupuesto diario de tareas | `DISCOVERY_DAILY_BUDGET="20"` (cuenta `DiscoveryJob` ejecutados en el día UTC + Upstash guard). |
| Búsqueda web Brave | Desactivada por defecto (`BRAVE_SEARCH_API_KEY` vacío, `WEB_SEARCH_DAILY_LIMIT=0`). |
| Caché y rate limit | `SEARCH_CACHE_TTL_SECONDS=60`, `s-maxage=60` en `/api/search/suggest`, `search` 25/min, `suggest` 60/min. |
| Stock y condición reales | `vtexProvider` valida `IsAvailable` / `AvailableQuantity` y condición (`NEW`/`USED`/`REFURBISHED`). |
| SSRF y URLs | Allowlist desde `storeRegistry`, rechazo de IPs privadas y query/hash en `webStores`, `redirect: "error"`. |
| Alertas DB-down | `health-watch` y `daily-report` alertan aun sin Postgres (dedupe Upstash/memoria) y devuelven HTTP `503`. |
