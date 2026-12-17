# Decisiones recientes

> Bitácora de decisiones de producto/técnicas. La más nueva arriba. Esto es contexto del
> proyecto versionado en el repo (distinto de la memoria cross-sesión del agente, que vive
> fuera del repo).

## 2026-12-17 — Respaldo automático `health-watch`, tope admin, `ANY_DROP`, reintentos y FX
- `health-watch` agenda vía `after()` (Next.js 16) un respaldo de `refresh-prices` (`mode=catchup`, `limit=80`, `maxPerStore=25`, `maxMs=35000`) solo si pasaron `>= 90 min` sin avance real (`onlyIfStaleMinutes` corta antes del lock/cupo si está al día); responde `< 2 s` a `cron-job.org` y comparte lock Redis/PG (ver `docs/automatizacion-y-crons.md`).
- La cuenta admin verificada en servidor (`isAdmin`: `app_metadata.role === "ADMIN"` + `ADMIN_EMAILS`) eleva el límite de productos seguidos y alertas activas a un tope técnico de `100` (resto: `2`/`3`). Migración aditiva `20261217190000_alert_baseline_and_retry` suma `AlertType.ANY_DROP`, `Alert.referencePrice` y `AlertDelivery` (con RLS) para reintentar hasta 3 veces solo canales `EMAIL`/`PUSH` fallidos sin duplicar entregas; `computeSanitizedRecentMaxPrice` descarta outliers de 90 d y se filtran usuarios con `deletedAt != null`.
- `bnaDollarService` sondea hasta 3 días hábiles en BNA y, si devuelve formulario vacío, cae en 1 GET a `api.argentinadatos.com` + spot `dolarapi.com`, etiquetando cada cotización y `DataRadarSnapshot.source` con su fuente real (`bna`, `argentinadatos-oficial`, `dolarapi-oficial` o `argentinadatos+dolarapi-oficial`; `dataRadarService` lee cualquiera de las cuatro y `/admin/monitor` muestra la etiqueta real). `bankPromoFetcher` acepta `text/markdown`.
- `POST /api/admin/test-notification` permite probar 1 correo + 1 push exclusivamente para una única cuenta administradora activa (`deletedAt IS NULL` y en `ADMIN_EMAILS`, `requirePush: true` por defecto), sin usar endpoints globales ni persistir registros.

## 2026-12-17 — Auditoría de seguimiento, alertas inline y monitoreo (sin migración)
- `priceSnapshotService` prioriza al inicio del lote ofertas de productos seguidos o con alerta activa (no pausada) con cadencia acelerada (`1 h` disponibles, `24 h` agotadas), rechaza precios `<= 0` o no ARS y guarda cada cambio real intradía en `PriceHistory`. `refresh-prices` evalúa de inmediato las alertas de los productos que cambiaron (reutilizando la misma ejecución).
- `alertService` usa `getSiteUrl()` (corrige el fallback a `localhost:3000` cuando falta `NEXT_PUBLIC_APP_URL`), evalúa solo ofertas reales disponibles/verificadas (`matchConfidence >= 95`), calcula bajas porcentuales contra el máximo de los últimos `90` días, hace reserva atómica de `lastNotifiedAt` (anti-duplicados concurrentes) y persiste métricas en `SystemHealthLog` (`reportType: "alert-evaluation"`). `emailService` usa `Idempotency-Key` diario y timeout de `8 s`; `pushService` reporta `sent/failed/removed` y `PushToggle` re-sincroniza `userId` una vez por sesión.
- `scheduled-automation.yml` pasó a minutos impares fuera de pico (`23 * * * *`, `47 */6 * * *`, `11 6 * * *`), `concurrency.group` sin `*`/espacios y fallo explícito si el 100% de ofertas procesadas da error. `/admin/monitor` muestra las 7 automatizaciones en ART, próximas corridas, estado general, canales y tiendas con problemas.

## 2026-12-17 — Eventos comerciales automáticos (14 eventos, sync CACE en Redis, sin migración)
- `commercialEvents.ts` calcula dinámicamente los 14 eventos argentinos (fijos, móviles y bisiestos) en `America/Argentina/Buenos_Aires` con ventana de 21 días, prioridad en superposiciones y `dateStatus: "estimated"` para Hot Sale/CyberMonday sin confirmar (`bankPromoBotService` no autopublica promos con ventanas estimadas).
- `commercialEventSyncService.ts` guarda overrides oficiales de CACE en Upstash Redis (`price-radar:commercial-events:overrides:v1`, TTL 180 d, caché en memoria 1 h) desde el cron diario `evaluate-bank-promos` (0 migraciones de Postgres y 0 HTTP externos por visita); `promoHighlights.ts` filtra `INFLATED` y `seedDiscoveryJobs` prioriza hasta 6 búsquedas faltantes por evento (`priority: 75`) respetando `DISCOVERY_DAILY_BUDGET=20`. Ver [eventos-comerciales.md](../eventos-comerciales.md).

## 2026-12-17 — Promos y eventos
- El calendario sigue el día argentino. Los destacados de MODO enlazan a sus condiciones y no modifican precios, alertas ni BankPromo. Los precios recientes requieren una captura coincidente en las últimas 24 horas.

## 2026-12-17 — Fallo explícito sin `CRON_SECRET`, alerta visible y deduplicación intradía de discovery
- `scheduled-automation.yml` ahora falla con `exit 1` si falta `CRON_SECRET` (manteniendo `AUTOMATION_PAUSED="true"` como pausa silenciosa), escribe `$GITHUB_STEP_SUMMARY` y abre/cierra automáticamente un issue deduplicado (`automation-alert`) en GitHub Issues sin exponer cuerpos de respuesta ni secretos en el repo público; `/admin/monitor` suma banner de alerta si hay 0 corridas en 24 h, `starved7d >= 100` o discovery fallando.
- `enqueueDiscoveryJob` suma `skipIfCompletedSince` para que `seedDiscoveryJobs` no resetee jobs `done`/`failed`/`dead` del mismo día UTC (protegiendo el presupuesto diario de 20 tareas y el avance a nuevas tiendas), `maxCrawlPages` pasa a 20 y `discovery?action=both` no siembra si `DISCOVERY_QUEUE_ENABLED !== "true"`.

## 2026-12-17 — Integración de Google y Brave (sin claves por defecto)
- Google muestra su elemento oficial en una página independiente (`/buscar/google`) con CSP aislada y `noindex` solo si `NEXT_PUBLIC_GOOGLE_PSE_ID` está configurado al compilar; sin claves, `ExploreWeb` abre búsquedas públicas de Google y Brave orientadas a Argentina.
- Search Console (`googleDemandService.ts`) queda opcional y apagado por defecto (`GSC_DEMAND_ENABLED=false`), solo lectura para Argentina, y prioriza como máximo 3 modelos (≤ 20 % del lote) en tandas automáticas de `/api/internal/densify` sin `offset` ni `limit`. Cada precio sigue proviniendo de una tienda verificada. Ver [google-y-brave.md](../google-y-brave.md).

## 2026-12-17 — Scheduler en GitHub Actions, cuotas anti-inanición y alertas de estancamiento
- Se eligió `.github/workflows/scheduled-automation.yml` como scheduler principal (repo público = `ubuntu-latest` ilimitado y sin timeout de 30 s ni auto-desactivación a los 25 fallos de `cron-job.org`): `refresh-prices` c/1 h (`15 * * * *`), `discovery` c/6 h (`40 */6 * * *`, 20 tareas/día), `daily-report` `06:05 UTC`. En `cron-job.org` queda solo `health-watch`.
- `snapshotCurrentPrices` reserva cuotas por tier (`45% hot / 30% comparable / 20% longtail / 5% recovery`) + spillover para evitar inanición, prioriza `+7d` y aplica doble lock anti-solapamiento (Upstash + `ScrapeJob` en PG, `REFRESH_MAX_RUNS_PER_DAY=96`, respuesta `HTTP 200 skipped`).
- `monitoringService` suma alertas `history_stale`, `catalog_growth_stalled`, `discovery_queue_stalled` y `offers_starved`. Detalle en `docs/automatizacion-y-crons.md` y guía Brave en `docs/busqueda-web.md`.

## 2026-12-17 — Ajustes pre-publicación v2 (stock VTEX, relevancia, refresh progresivo, 20/día)
- `vtexProvider` dejó de asumir `available: true`: ahora lee `IsAvailable`/`AvailableQuantity` entre todos los sellers/items, infiere `condition` (`inferProductCondition`) y solo escribe `ProviderLog` en fallos, parciales o latencia ≥ 3 s (evitando la acumulación medida de 65.286 filas).
- `snapshotCurrentPrices` pasó de 500 ofertas secuenciales a selección por tiers (`hot` 6 h → `comparable` 24 h → `longtail` 72 h → `recovery` 7 d), round-robin por tienda, concurrencia configurable y corte por tiempo (`REFRESH_BATCH_LIMIT=120`, `REFRESH_CONCURRENCY=4`, `45s`). `compactPriceHistory` ahora poda `ProviderLog` > 30 d, `SystemHealthLog` > 90 d y `DiscoveryJob` > 14 d (máx. 5.000/tabla/corrida).
- `DISCOVERY_DAILY_BUDGET` bajó a `20` tareas reales ejecutadas por día UTC (default). Se documentaron consumo real, plan gradual y runbook de backup/migración/rollback en `docs/arquitectura-escala-50k.md` y `docs/runbook-publicacion-v2.md`.

## 2026-12-17 — Motor de búsqueda v2, 72 tiendas activas, aprendizaje y alertas DB-down
- Se registró una arquitectura modular (`VTEX`, `WooCommerce Store API`, `Shopify`, `Tiendanube`, `Schema.org`) en `src/providers/stores/registry.ts` (72 activas, 11 parciales, 5 bloqueadas, 2 `robots_blocked`) con enrutamiento por vertical (`catalog` → `core` → `all`) para no bloquear búsquedas.
- Migración aditiva `20261217000000_search_engine_v2`: suma desglose de precios/cuotas, `matchConfidence`, `SearchSynonym`, `DiscoveredMerchant` y cola `DiscoveryJob` (gateada por `DISCOVERY_QUEUE_ENABLED="false"`). Ver `docs/tiendas-compatibilidad.md` y `docs/arquitectura-escala-50k.md`.
- `health-watch` y `daily-report` ahora evalúan `SELECT 1` antes de tablas dependientes, usan `Promise.allSettled`, dedupe fallback (Upstash/memoria) y devuelven HTTP `503` si Postgres falla.

## 2026-12-16 — Búsquedas que amplían el catálogo (integración PrecioRadar-buscador)
- Sólo se incorporan ofertas de fuentes verificadas. Los enlaces web quedan separados y se reutilizan capturas de hasta 24 h sin alterar su fecha.
- La tanda semanal prioriza hasta tres modelos repetidos. Activación y límites en [Búsqueda web](../busqueda-web.md).

## 2026-12-16 — Identidad de variantes, persistencia previa a ficha y estados honestos
- La búsqueda espera la persistencia de los resultados visibles (con todas las ofertas del grupo)
  antes de habilitar «Ver comparación»; si la base falla, mantiene los enlaces directos a tiendas
  y `/producto/[slug]` distingue error temporal de base vs «no encontrado» sin sustituir con demo.
- `getCanonicalProductKey` y `groupByConsistentVariant` rechazan tokens de CPU/GPU/storage/chasis
  (`13620H`, `SSD512GB`, `RTX5070`, `15ARP9`), exigen compatibilidad de RAM/storage/GPU/CPU y no
  agrupan cross-store sin EAN/teléfono/SKU confiable; se preservan slugs válidos existentes en DB.
- `/indice` lee `DataRadarSnapshot` acotado (`priceDays > 0`) y diferencia «todavía no hay datos»,
  «último dato disponible» y «falló la actualización/lectura», conservando los topes de egress.

## 2026-08-31 — Deployment exacto del containment de egress
- Producción queda en el SHA funcional `89489c6`; el registro operativo posterior se mantiene
  como commit documental en la rama de misión para no reemplazar el artefacto verificado mediante
  el auto-deploy de `master`.

## 2026-08-31 — Presupuesto de egress para índices de precios
- Data Radar y Phase Readiness comparten un guard distribuido de una ejecución diaria y una única
  consulta acotada a 90.000 filas; `/indice` consume el snapshot persistido en producción. La cota
  conservadora queda en 0,639 GB/mes y el trabajo falla cerrado mediante kill switch y Upstash.

## 2026-06-09 — Auditoría de preparación para usuarios reales
- Las páginas demo y las búsquedas internas quedan fuera del índice; el sitemap publica solo
  productos reales. La ficha separa “momento de compra” de “validación del descuento” para
  evitar que dos métricas correctas parezcan contradictorias.
- Las imágenes OG de producto usan el detalle real y la app incorpora una 404 propia.
- La home muestra como máximo 8 destacados y la búsqueda renderiza 8 coincidencias exactas
  y 4 similares, informando siempre el total y el límite visible. El ranking y la captura de
  datos no cambian; la paginación queda como evolución posterior.
- El hero deja visible todo el contenido desde el primer frame, elimina métricas redundantes
  y texto degradado; el banner de cookies mobile se compacta sin perder opciones ni targets
  táctiles de 44 px para no tapar el CTA de búsqueda.
- Se sanitizan errores de auth/health, se habilita el dominio oficial de Vercel Analytics en
  CSP y se actualiza Hono de 4.12.18 a 4.12.24 por una vulnerabilidad moderada.

## 2026-05-29 — Auditoría de seguridad de server actions (cerrada, sin cambios)
- Revisados los 19 archivos con `"use server"`. Mutaciones de usuario (alertas, reseñas, votos,
  seguir-producto, reportes, notificaciones, account) validan con zod y exigen `getCurrentUser()`;
  el ownership se fuerza pasando `user.id` al servicio (anti-IDOR). Auth (login/registro) suma
  rate limit + audit. Admin (destacados, promos, bot, keys, importar, reportes) llaman
  `requireAdmin()` como 1ª línea; los `"use server"` inline en los `page.tsx` de admin solo
  delegan a esas actions. `isAdmin` exige rol `ADMIN` (app_metadata) **y** allowlist de email
  (obligatoria en prod). Conclusión: no hay action que mute sin auth ni IDOR; no se tocó código.
- Deuda menor (defensa en profundidad, no urgente): en `promos/bot`, `importar` y `reportes`
  algunos `id`/`status` se pasan al servicio como string sin zod (admin-only, bajo riesgo).

## 2026-05-29 — Hardening de seguridad: XSS en JSON-LD + validación
- **XSS almacenado (principal):** `JSON.stringify` embebido en `<script application/ld+json>`
  no escapa `< > &` ni separadores Unicode → contenido de usuario (reseñas: `authorName`/`body`,
  nombre de producto) podía cerrar la etiqueta con `</script>` e inyectar JS. Nuevo helper
  `src/lib/seo/safeJsonLd.ts` (escapa a `\uXXXX`), aplicado en las 6 páginas con
  `dangerouslySetInnerHTML` (producto, categoría, categoría/marca, guías, promos-hoy, termómetro).
- **API pública:** `/api/v1/products` clampa `limit` a `[1,100]` (antes aceptaba `limit=999999`).
- **Defensa en profundidad:** `registerSchema.name` ahora usa regex anclada
  (`^[\p{L}\p{M}][\p{L}\p{M}\s.'-]*[\p{L}\p{M}]$`) que rechaza `< > &`; `/api/cookies/consent`
  suma rate limit (bucket `out`, best-effort).
- Auditoría de rutas: SQL todo parametrizado (incl. único `$executeRawUnsafe` con binding `$1`);
  ninguna ruta que deba estar protegida quedó abierta (`debug/mercadolibre` cubierta por `CRON_SECRET`).
- Crons nuevos (`refresh-weekly-featured`, `densify`) ya disparándose por trigger externo
  (cron-job.org con header `X-Cron-Secret`); Vercel Hobby no garantiza los `crons` de `vercel.json`.

## 2026-05-28 — Ampliación de catálogo a verticales nuevas + ingesta automática
- Categorías nuevas (sin alimentos): pequeños electrodomésticos, hogar, deportes, indumentaria;
  herramientas ampliada a ferretería/construcción/jardín. Se guarda `isFoodProduct` para excluir
  comida (red de seguridad en `persistProductOfferView`). `normalizeCategorySlug` cae a fallback
  solo-por-keyword para clasificar productos de tiendas nuevas con categoría VTEX desconocida.
- Tiendas VTEX nuevas verificadas: Más Online (sc=1), Sportotal, Newsport, Grid, Mimo & Co,
  Desiderata, Portsaid. `searchLimit` 12→24; soporte `salesChannel` en el provider.
- Densify productizado: queries centralizadas en `src/data/densifyQueries.ts` (12 categorías,
  ~250 queries), core reutilizable en `src/services/densifyService.ts` (piso de precio + guarda de
  comida). Endpoint `/api/internal/densify` (CRON_SECRET, maxDuration 300, tanda rotativa semanal)
  + cron lunes 6am UTC. Buscador: `inferRelevantCategorySlugs` deriva categoría por keyword.

## 2026-05-28 — Matriz OWASP Top 10
- Se adopta `docs/seguridad-owasp-top-10.md` como matriz viva de seguridad basada en OWASP
  Top 10:2025, con nota separada para SSRF por compatibilidad/riesgo OWASP 2021.

## 2026-05-27 — Hardening de seguridad pro
- Admin ya no confía en `user_metadata`; en prod exige `ADMIN_EMAILS` + rol en `app_metadata`.
- Rate limit de auth/API falla cerrado en producción si falta Upstash; redirects/fetch/imports
  validan hosts permitidos; `/api/out` deja de redirigir a destinos no allowlisteados.
- `next` sube a 16.2.6 con overrides para transitive vulnerables; `npm audit` queda en 0.
- Nueva migración `20260527120000_harden_rls` habilita RLS global deny-all para tablas de app.

## 2026-05-27 — Refuerzo puntual Fase 1
- `auto-densify --apply --max-groups=80` persistió 4 grupos seguros / 13 ofertas y llevó
  comparableRate **43% → 44%** (163/374). Se bloquearon 5 sospechosos por dispersión.

## 2026-05-27 — `/api-docs` deja de ser referencia pública con código
- La página pública de API se orienta a negocio/operación: valor, datos disponibles, casos de
  uso y alta. La referencia técnica con ejemplos se entrega junto con la API key.

## 2026-05-27 — Google Analytics gateado por consentimiento
- Se instala GA4 (`G-95LPD91C5Y`, override por `NEXT_PUBLIC_GA_ID`) vía `next/script`
  `afterInteractive` en `components/analytics/GoogleAnalytics.tsx`, montado en el layout.
- Solo carga si el usuario aceptó analytics: usa `useSyncExternalStore` sobre `consent.ts`
  (lee la cookie `pr_cookie_consent` y reacciona a `CONSENT_EVENT` sin recargar).
- `CookieBanner` dejó su copia local de consent y ahora usa el helper compartido (así dispara
  el evento al guardar). CSP de `next.config.ts` habilita `googletagmanager.com` (script-src) y
  `*.google-analytics.com` / `*.analytics.google.com` (connect-src).

## 2026-05-27 — Cuarta tanda de densificación (ampliación de queries)
- Se ampliaron las `SEARCH_QUERIES` de `auto-densify.ts` (16 → 28) con familias electro/TV de
  alto solape aún sin cubrir (LG/Whirlpool en microondas/lavarropas/heladeras, Hisense/RCA en TV,
  freezers, cocinas, termotanques, anafes, lavavajillas, aires BGH).
- `auto-densify --apply --max-groups=120`: 34 grupos seguros / 100 ofertas, 8 sospechosos
  bloqueados (cocinas Domec con feed roto Carrefour + 2 lavarropas Samsung). comparableRate
  **39% → 43%** (159/367), auditoría limpia.

## 2026-05-26 — Revisión read-only de sospechosos Fase 1
- `scripts/auto-densify.ts --suspects-only` enfoca la salida en grupos bloqueados por dispersión
  y fuerza modo read-only para revisar Fase 1 sin riesgo de persistir ofertas.

## 2026-05-26 — Página pública "Cómo funciona"
- `/como-funciona` queda como explicación pública simple; `/como-funcionamos` redirige ahí para
  no mantener visible la versión técnica anterior.

## 2026-05-25 — Automatización pre-Fase 3
- No se automatiza `auto-densify --apply` dentro de Vercel Cron porque tarda ~150s y puede
  exceder límites; queda manual/operativo.
- Sí se automatiza el semáforo de madurez: `/api/internal/data-radar` persiste readiness diario
  en `SystemHealthLog`, `/api/internal/phase-readiness` lo recalcula bajo `CRON_SECRET` y
  `/admin/monitor` lo muestra.

## 2026-05-25 — Tercera tanda de densificación VTEX
- Se amplió `scripts/seed-catalog.ts` con modelos electro/TV de alto solape detectados en VTEX.
- El apply final se hizo con `auto-densify --apply --max-groups=80`: 19 grupos seguros / 57
  ofertas persistidas, 2 grupos bloqueados por dispersión, comparableRate **35% → 39%**
  (127/328), auditoría limpia.

## 2026-05-25 — SEO long-tail por marca/categoría
- Se agrega `/categoria/[slug]/marca/[brandSlug]` como faceta indexable mínima sobre dataset real.
- Solo entra al sitemap si hay 2+ productos o al menos 1 comparable; categorías y productos
  enlazan internamente a esas páginas para distribuir autoridad hacia TVs/electro con solape.

## 2026-05-24 — Tendencia total del radar en admin
- `/admin/monitor` muestra un gráfico interno del scope `total` con índice y beta lag 0 usando
  snapshots guardados; la tabla histórica sigue limitada para lectura operativa.

## 2026-05-24 — Radar BNA queda interno hasta madurar
- `scripts/run-data-radar.ts` y `/admin/monitor` cruzan el índice con dólar Banco Nación venta
  para operación diaria, pero la señal queda marcada como interna/no pública hasta tener 30+
  días de `PriceHistory`.
- `/api/internal/data-radar` corre como cron diario protegido y guarda snapshots idempotentes en
  `DataRadarSnapshot`; la tabla conserva métricas consultables + payload JSON completo.
- `/admin/monitor` lee snapshots guardados como historial operativo; la tarjeta de radar en vivo
  sigue calculando el estado actual, pero la evolución se toma de DB.

## 2026-05-24 — Radar dólar pass-through reproducible
- El radar dólar v0 no descarga cotizaciones automáticamente: `measure-pass-through.ts` exige
  CSV `date,rate`. Motivo: la fuente de dólar debe quedar explícita y reproducible antes de
  mezclarla con el índice propio o usarla en B2B.
- Fuente base elegida: dólar Banco Nación venta, exportado con `fetch-bna-dollar.ts` desde el
  histórico oficial de BNA. Los días sin cotización se completan con carry-forward por defecto.

## 2026-05-24 — Índice público sigue bloqueado por madurez temporal
- `scripts/measure-price-index.ts` mide el índice por categoría. La cobertura ya es útil en
  celulares/TV/electro, pero la serie tiene solo 4-5 días; la página pública queda diferida hasta
  30+ días para no mostrar inflación engañosa.

## 2026-05-24 — SEO interno prioriza comparables
- En categorías, el schema `ItemList` expone `AggregateOffer` cuando un producto compara en
  varias tiendas. En producto, los similares salen de la categoría curada y se ordenan poniendo
  comparables primero.

## 2026-05-24 — Densificación automática con gate conservador
- `scripts/auto-densify.ts` reemplaza el ciclo manual de buscar modelos, aplicar, medir y
  auditar. El modo `--apply` persiste solo grupos nuevos no sospechosos; los de dispersión alta
  quedan bloqueados salvo `--include-suspects` explícito.
- Primer apply completo: comparableRate **34%** (92/271), con 1 grupo bloqueado por dispersión
  alta y auditoría DB limpia.

## 2026-05-24 — Taxonomía curada sin migración inmediata
- Para destrabar SEO por categoría e índice segmentado, las categorías crudas VTEX se
  normalizan en lectura/escritura con `normalizeCategorySlug(slug + nombre)`: las páginas e
  índice incluyen aliases existentes, pero los slugs ambiguos quedan crudos si el nombre no
  alcanza para clasificarlos. No se migra la DB todavía.

## 2026-05-22 — Reposicionamiento a capa de datos
- PrecioRadar se reposiciona de "comparador" a **capa de datos de precios** (índice de
  inflación). El activo es la serie `PriceHistory`. Ver [negocio](../contexto/negocio.md).
- **Primer producto: extensión de navegador estilo CamelCamelCamel para MercadoLibre.** La
  extensión resuelve el bloqueo de search (los usuarios aportan los item IDs; se leen por
  `/items/{id}`, API oficial).
- Dedicación **part-time (~10–20h/sem)**, una iniciativa principal a la vez. Empezar lean
  (Hobby), invertir en infra si hay tracción.

## 2026-05-22 — Push automático
- Tras cada commit, hacer `git push` sin preguntar (con `-u origin <branch>` la primera vez
  en una branch nueva).

## 2026-05-22 — Fase 0 cerrada
- Compactación de `PriceHistory` ahora preserva **mín/máx por bucket** (no solo el punto más
  antiguo); se confirmó que ya hacía roll-up perpetuo (no borra a 180d).
- Contadores del resumen admin filtran `isDemo:false`.
- Nuevo `verdictService.buildVerdictAndStats` (puro, reusable) + helper `getMinPrice`.
- Diferido a Fase 1 (con su consumidor): multiget, circuit breaker distribuido, dedupe,
  endpoint `/api/ext/item/[mlId]`.
- Branch `etapa-19-extension`, commits `f516be9` (mín/máx + plan) y `f46f32e` (Fase 0).

## 2026-05-22 — Organización del contexto IA
- `CLAUDE.md` pasa a índice corto; contexto en `docs/contexto/`, bitácoras en `docs/memory/`.
- Las 13 reglas viven solo en `AGENTS.md` (CLAUDE.md las trae con `@AGENTS.md`).

## Anteriores (referencias)
- Decisiones de seguridad diferidas: `docs/etapa-3-decisiones.md` (CSP, AuditLog, IP salt).
- Decisiones de compliance diferidas: `docs/etapa-4-decisiones.md` (borrado de cuenta,
  Ley 25.326).
- Etapas 0–18 cerradas; UGC, resto de IA y cobro congelados hasta pedido explícito.
