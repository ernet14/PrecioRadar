# Automatización, crons y capacidad (3.000 / 10.000 / 50.000 productos)

Diseño operativo para mantener el catálogo actualizado y en crecimiento desde el primer día de publicación de PrecioRadar V2, sin duplicaciones, sin solapamientos y sin contratar servicios pagos en la etapa inicial.

## 1. Por qué elegir GitHub Actions como scheduler principal

Comparativa verificada contra los límites vigentes (diciembre 2026):

| Servicio | Frecuencia | Timeout HTTP | Cuota gratuita | Riesgo principal |
| :--- | :--- | :---: | :--- | :--- |
| **GitHub Actions** (`ernet14/PrecioRadar` **público**) | hasta cada 5 min | **Sin límite** (el runner usa `--max-time 65`) | **Ilimitado** en `ubuntu-latest` (si fuera privado: US\$12/mes ≈ 2.000 min Linux) | Se pausa tras 60 días sin commits en el repo (reactivable en 1 clic). |
| **cron-job.org** (free) | hasta cada 1 min | **30 segundos** | Sin tope fijo (fair usage) | Auto-desactiva el job tras **25 fallos consecutivos** (incluye timeouts > 30 s). |
| **Vercel Cron** (Hobby) | **máx. 1 vez/día** | hasta 300 s (Fluid Compute) | Hasta 100 crons; 1M invocaciones/mes, 360 GB-h RAM, 4 h Active CPU/mes | No permite horarios sub-diarios (falla el deploy). |

**Decisión:**
- **GitHub Actions** ([scheduled-automation.yml](../.github/workflows/scheduled-automation.yml)) ejecuta los trabajos frecuentes y/o > 25 s: `refresh-prices` (cada hora), `discovery` (cada 6 h) y `daily-report` (diario).
- **`vercel.json`** conserva los 6 crons diarios/semanales existentes (`evaluate-alerts`, `evaluate-bank-promos`, `data-radar`, `refresh-weekly-featured`, `densify` y `refresh-prices` a las 09:00 UTC, que se deduplica automáticamente por el lock si coincide con GitHub Actions).
- **`cron-job.org`** se mantiene **solo** para `health-watch` (cada 30 min, rápido < 3 s) — o como respaldo con `&maxMs=22000`.

## 2. Auditoría de tareas existentes en `cron-job.org` (sin duplicaciones)

> Nota: no tenemos acceso API a tu cuenta personal de `cron-job.org`. Esta tabla se reconstruyó a partir de la evidencia real registrada en `ScrapeJob` y `SystemHealthLog` de Supabase el `2026-12-17` y `docs/contexto/arquitectura.md`.

| Tarea detectada | Horario observado (UTC) | Estado real actual | Acción en `cron-job.org` al publicar V2 |
| :--- | :--- | :--- | :--- |
| `/api/internal/health-watch` | Cada 30 min (`:01` y `:31`) | **ACTIVO** (volvió a loguear el 16/12 21:31Z) | **Mantener** (verificar que tenga aviso por email; si querés evitar auto-desactivación por 25×503 tras >12 h caído, revisarlo en el panel). |
| `/api/internal/refresh-prices` | Cada 4 h (`00, 04, 08, 12, 16, 20`) | **Inactivo / auto-desactivado** (no corrió a las 00:00Z del 17/12; antes tardaba 42–77 s) | **Opcional como respaldo** (`:53` horario con `&maxMs=22000`; deduplicado por lock). Principal: GitHub Actions `23 * * * *`. |
| `/api/internal/daily-report` | Diario `06:00` | **Inactivo / auto-desactivado** (último `2026-09-07T06:00Z`) | **Eliminar o dejar pausado** (pasa a GitHub Actions `11 6 * * *`). |
| `/api/internal/densify` / `refresh-weekly-featured` / `generate-descriptions` | Semanal (si existen en tu panel) | Sin registros recientes | **Revisar en el panel:** no duplicar si ya están en `vercel.json` (lunes 06:00 y 08:00 UTC). |

### Redundancia en 4 capas y respaldo automático (costo US\$0)
1. **GitHub Actions** (`23 * * * *`): principal horario (`limit=120`).
2. **`cron-job.org` opcional** (`:53` horario): respaldo preventivo con `?tier=all&limit=120&maxMs=20000&onlyIfStaleMinutes=70` (si el principal corrió en los últimos 70 min, sale en ~5 ms sin consumir cupo ni proveedores).
3. **`health-watch` automático** (`:01` y `:31`): si pasaron `>= 90 min` (`MONITOR_REFRESH_FALLBACK_MINUTES`) desde la última corrida con avance real, no hay corrida activa y existen ofertas vencidas, agenda en segundo plano con `after()` de Next.js una corrida `mode=catchup&limit=80&maxPerStore=25&maxMs=35000` (y responde al monitor en `< 2 s`). Desactivable con `REFRESH_FALLBACK_DISABLED="true"`.
4. **Vercel Cron** (`09:00 UTC` / `06:00 ART`): respaldo diario nativo.

En `mode=catchup`, las cuotas pasan a **45% `hot` / 20% `comparable` / 30% `longtail` / 5% `recovery`** (priorizando `+7d` antes que 25 h en `comparable`) y `maxPerStore` (default `25` en `catchup`, `40` en `normal`, sin restringir ofertas seguidas) evita concentrar demasiadas consultas sobre una misma tienda durante la recuperación de backlog.

Si disparás `discovery` desde `cron-job.org`, agregá **siempre** `&maxMs=22000`:
- `https://www.precio-radar.com/api/internal/discovery?action=both&limit=5&maxMs=22000` (header `X-Cron-Secret: <CRON_SECRET>`)

## 3. Cómo funcionan las protecciones anti-inanición y anti-solapamiento

1. **Cuotas reservadas por tier (`allocateTierQuotas` en `priceSnapshotService.ts`):**
   - En `tier=all` (p. ej. `limit=120`): **45% `hot`** (54, cada 6 h), **30% `comparable`** (36, cada 24 h), **20% `longtail`** (24, cada 72 h) y **5% `recovery`** (6, cada 7 días).
   - **Anti-inanición garantizada:** incluso si hay 1.500 ofertas `hot` vencidas, `longtail` siempre recibe al menos 20% del lote (y prioriza primero las que llevan `>= 7 días` sin revisar).
   - **Spillover:** los cupos sobrantes de un tier sin vencidas se redistribuyen automáticamente al resto del lote en una segunda pasada.
2. **Doble lock anti-solapamiento + tope de costo:**
   - **Upstash Redis** (`acquireCronRunGuard`, clave `refresh-prices-lock`): cooldown `>= max(60 s, maxMs + 15 s)` y tope diario `REFRESH_MAX_RUNS_PER_DAY` (default `96`).
   - **PostgreSQL:** verifica si ya existe un `ScrapeJob` `refreshPrices` en estado `running` (< 15 min) y marca automáticamente como `error` cualquier corrida trabada > 15 min.
   - Si una corrida se solapa, responde **HTTP 200** con `{ status: "skipped", reason: "already_running" | "cooldown" }` (sin falsas alertas).
   - **GitHub Actions** suma `concurrency: { cancel-in-progress: false }`.
3. **Presupuesto de descubrimiento (20 tareas/día):**
   - `scheduled-automation.yml` llama `47 */6 * * *` con `limit=5` (4 × 5 = 20 tareas/día).
   - En servidor, `processDiscoveryQueue` cuenta los `DiscoveryJob` ejecutados hoy (UTC, estados `done`/`completed`/`failed`/`dead`/`running`) y recorta/detiene exactamente al llegar a `DISCOVERY_DAILY_BUDGET` (default `20`).
   - Gateado por `DISCOVERY_QUEUE_ENABLED` (default `"false"`).
4. **Alertas automáticas nuevas (`monitoringService.ts`):**
   - `history_stale` (`fail`): > `MONITOR_HISTORY_STALE_HOURS` (36 h) sin capturas reales en `PriceHistory`.
   - `catalog_growth_stalled` (`fail` con discovery activo > `MONITOR_CATALOG_STALL_DAYS` = 3 d; `warn` con discovery apagado > 7 d): 0 productos reales nuevos.
   - `discovery_queue_stalled` (`fail` con discovery activo): tareas pendientes vencidas > 24 h y 0 completadas en 36 h.
   - `offers_starved` (`warn`): ≥ `MONITOR_STARVED_OFFERS_WARN` (100) ofertas activas sin revisar en 7+ días.
5. **Alertas visibles en GitHub Actions y `/admin/monitor`:**
   - Si falta `CRON_SECRET` (sin `AUTOMATION_PAUSED="true"`), o si un endpoint responde error HTTP/timeout, `scheduled-automation.yml` falla con **`exit 1`**, emite `::error::`, escribe el motivo en `$GITHUB_STEP_SUMMARY` y abre (o actualiza como máximo cada 6 h) un issue deduplicado con etiqueta **`automation-alert`** (sin incluir cuerpos de respuesta, tokens ni trazas en el repo público). Al volver a responder `2xx`, el mismo workflow cierra el issue automáticamente.
   - `/admin/monitor` muestra un banner de alerta cuando hay `0` corridas de `refresh-prices` en 24 h (con ofertas activas), `starved7d >= 100`, o discovery fallando con `0` tareas completadas.
   - *Nota de capacidad:* 24 tandas × hasta 120 equivalen como máximo a **2.880 intentos diarios** (las ofertas `hot` se repiten cada 6 h; no garantiza 2.880 ofertas distintas).
6. **Medición diaria en `/admin/monitor`:**
   - **Ofertas refrescadas (24h):** ofertas distintas con `lastCheckedAt >= 24 h` y cantidad de corridas.
   - **Actualizadas por cron (24h):** suma de `ScrapeJob.updated` en 24 h.
   - **Vencidas (`hot/comp/+7d`):** muestra al instante si algún tier o `+7d` acumula atraso.

## 4. Capacidad real: hoy, 3.000, 10.000 y 50.000 productos

Supuesto de mezcla por oferta: 5% `hot` (4×/día), 30% `comparable` (1×/día), 55% `longtail` (0,33×/día), 10% `recovery` (0,14×/día) → promedio **`~0,70` consultas/oferta/día**. (Relación actual medida: ~1,8 ofertas/producto; objetivo: ~2,5.)

| Escala | Ofertas activas (1,8×–2,5×) | Consultas/día | Corridas/día (`limit=120`) | Frecuencia sugerida | Disco est. Supabase | Vercel Hobby (invoc. / GB-h / mes) | Costo mensual est. |
| :--- | :---: | :---: | :---: | :--- | :---: | :---: | :---: |
| **Hoy (~1,8k prod.)** | ~2.900 | **~2.030** | 17 | **Cada 1 h** (24/día, cap 2.880) | ~133–177 MB (bajando tras poda) | 720 / ~6 GB-h | **US\$0** |
| **3.000 productos** | 5.400–7.500 | **3.780–5.250** | 32–44 | **Cada 30 min** (48/día, cap 5.760) | ~160–220 MB | 1.440 / ~12 GB-h | **US\$0** |
| **10.000 productos** | 18.000–25.000 | **12.600–17.500** | 105–146 (o 50–70 con `limit=250`) | Worker en GitHub Actions c/20–30 min o `limit=250` | ~320–450 MB | ~2.160 / ~22 GB-h (o 0 con worker) | **US\$0–25** (Pro si >350 MB) |
| **50.000 productos** | 90.000–125.000 | **63.000–87.500** | Worker continuo (~46–61/min) | **VPS AR/SA** (`limit=400`, `conc=8`) | ~1,2–1,6 GB (compactado) | 0 (colector fuera de Vercel) | **~US\$30–35** (Supabase Pro US\$25 + VPS US\$5–10) |

> Para pasar de 24/día (`23 * * * *`) a 48/día al llegar a ~3.000 productos, basta cambiar una línea en `scheduled-automation.yml` a `23,53 * * * *` (o subir `limit=200` manteniendo `maxMs=45000`).

## 5. Activación desde el Día 1

1. **GitHub → Settings → Secrets and variables → Actions → New repository secret (hacerlo *antes* de pushear `master`):**
   - Nombre: `CRON_SECRET`
   - Valor: el mismo `CRON_SECRET` ya cargado en Vercel Production (si falta, la corrida fallará y abrirá un issue `automation-alert`; para pausar sin alertas usar la variable `AUTOMATION_PAUSED="true"`).
   - *(Opcional)* Variable `APP_URL` si cambiás el dominio (default `https://www.precio-radar.com`).
2. **Al hacer `git push` del workflow:** el token local de `gh` no incluye el scope `workflow` (`gist, read:org, repo`). Antes de pushear `.github/workflows/scheduled-automation.yml`, ejecutar `gh auth refresh -s workflow` (o pushear vía SSH / PAT con permiso `workflow`).
   - **Migración aditiva previa al merge:** `prisma/migrations/20261217190000_alert_baseline_and_retry/migration.sql` (idempotente, agrega `AlertType.ANY_DROP`, `Alert.referencePrice` y `AlertDelivery` con RLS habilitado).
3. **Limpiar duplicados en `cron-job.org`:** pausar/eliminar `refresh-prices` viejo y `daily-report`; dejar `health-watch` (opcionalmente sumar el respaldo `:53` con `&onlyIfStaleMinutes=70&maxMs=20000`).
4. **Activar descubrimiento cuando autorices:** cambiar `DISCOVERY_QUEUE_ENABLED` de `"false"` a `"true"` en Vercel Production (manteniendo `DISCOVERY_DAILY_BUDGET="20"`).
