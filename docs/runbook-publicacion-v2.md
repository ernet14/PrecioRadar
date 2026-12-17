# Runbook definitivo de publicación — PrecioRadar V2 (`feat/google-brave-v2`)

Procedimiento paso a paso para publicar V2 (motor de búsqueda, 71 tiendas activas, automatización en GitHub Actions, e integración Google/Brave sin claves por defecto) sin pérdida de datos, con respaldo previo, reversión segura y validación posterior. **No ejecutar `prisma migrate dev` ni `prisma migrate reset` contra producción.**

## 0. Pre-requisitos
- Producción saludable: `GET https://www.precio-radar.com/api/health` responde `HTTP 200` con `database.status = "ok"`.
- Herramientas locales verificadas: `pg_dump.exe` / `pg_restore.exe` / `psql.exe` (PostgreSQL 17.10 en `C:\Program Files\PostgreSQL\17\bin`).
- `DIRECT_URL` vigente de Supabase (puerto `5432`, tomada desde Vercel Production; el `.env` local todavía tiene la contraseña anterior `28P01` — nunca mostrarla en chat ni guardarla en git).
- Permiso `workflow` en GitHub CLI: si `gh auth status` no lista `workflow`, ejecutar `gh auth refresh -s workflow` antes de pushear `.github/workflows/scheduled-automation.yml`.
- Confirmar en **Supabase Dashboard → Settings → Usage** el tamaño actual de disco y egress del mes.

## 1. Respaldo previo obligatorio
Generar un backup lógico completo antes de tocar el esquema (y tomar un snapshot manual en Supabase si el plan lo ofrece):

```powershell
# Cargar DIRECT_URL vigente solo en esta sesión (no commitear ni pegar en chat)
$env:PG_BACKUP_URL = "<DIRECT_URL>"
New-Item -ItemType Directory -Force -Path "D:\backups" | Out-Null
$dump = "D:\backups\precioradar-pre-v2-$(Get-Date -Format 'yyyyMMdd-HHmm').dump"
& "C:\Program Files\PostgreSQL\17\bin\pg_dump.exe" `
  --dbname="$env:PG_BACKUP_URL" `
  --format=custom `
  --no-owner `
  --no-privileges `
  --file="$dump"
Remove-Item Env:PG_BACKUP_URL

# Verificar tamaño (> 1 MB en producción) e índice interno
(Get-Item $dump).Length
(& "C:\Program Files\PostgreSQL\17\bin\pg_restore.exe" --list "$dump").Count
```

> Verificado en PostgreSQL 17.10 aislado sobre el esquema `89489c6` (230 entradas TOC en `pg_restore --list`).

## 2. Aplicar migración aditiva e idempotente (antes del deploy)
La migración `prisma/migrations/20261217000000_search_engine_v2/migration.sql` solo agrega columnas `NULL`/con `DEFAULT`, índices y 3 tablas nuevas con RLS habilitado. Es **100% compatible hacia atrás** con el código actual (`89489c6`), y fue probada dos veces seguidas sobre `89489c6` en PG17 aislado (`prisma migrate diff`: 0 diferencias de tablas, columnas, tipos ni índices; solo `DEFAULT` de respaldo `gen_random_uuid()` y `CURRENT_TIMESTAMP` en `id`/`updatedAt` de las 3 tablas nuevas).

```powershell
$env:DIRECT_URL = "<DIRECT_URL>"

# 2a. Ejecutar SQL con corte inmediato ante error
& "C:\Program Files\PostgreSQL\17\bin\psql.exe" `
  -v ON_ERROR_STOP=1 `
  -d "$env:DIRECT_URL" `
  -f "d:\Proyectos\PrecioRadar\prisma\migrations\20261217000000_search_engine_v2\migration.sql"

# 2b. Registrar la migración como aplicada en Prisma (sin regenerar ni resetear)
$env:DATABASE_URL = $env:DIRECT_URL
npx prisma migrate resolve --applied 20261217000000_search_engine_v2
```

Verificación rápida (solo lectura):
```sql
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('SearchSynonym','DiscoveredMerchant','DiscoveryJob');
-- Esperado: 3 filas
```

## 3. Variables de entorno en Vercel Production (Fase 0 segura)
Mantener todos los switches costosos **apagados** en el primer deploy (agregar solo si no existen; no cambiar `DATABASE_URL` ni `DIRECT_URL`):
- `DISCOVERY_QUEUE_ENABLED="false"`
- `DISCOVERY_DAILY_BUDGET="20"`
- `REFRESH_BATCH_LIMIT="120"`
- `REFRESH_CONCURRENCY="4"`
- `REFRESH_MAX_DURATION_MS="45000"`
- `REFRESH_MAX_RUNS_PER_DAY="96"`
- `FRAVEGA_ENABLED="false"`
- `WEB_SEARCH_DAILY_LIMIT="0"` (subir a `"30"` solo cuando cargues `BRAVE_SEARCH_API_KEY`; ver `docs/busqueda-web.md`)
- `GSC_DEMAND_ENABLED="false"`

## 4. Secret en GitHub, merge, push y deploy
1. **Antes de pushear `master`**, en **GitHub → Settings → Secrets and variables → Actions**, cargar el secret **`CRON_SECRET`** (el mismo valor de Vercel Production). *Si falta al dispararse el workflow, `scheduled-automation.yml` falla (`exit 1`) y abre un issue de alerta.*
   - *(Opcional)* Si querés pausar el cron durante el despliegue sin alertas, crear la variable `AUTOMATION_PAUSED="true"` y borrarla tras validar.
2. Si `git push` rechaza `.github/workflows/scheduled-automation.yml` por falta de scope `workflow`, ejecutar `gh auth refresh -s workflow`.
3. Sincronizar `master` local (`f2acb93` está 1 commit detrás de `origin/master` `89489c6`), fusionar `feat/google-brave-v2` y pushear:

```powershell
git checkout master
git pull --ff-only origin master
git merge --no-ff feat/google-brave-v2 -m "merge: PrecioRadar V2 (motor de búsqueda, automatización y Google/Brave)"
git push origin master
```
4. Esperar que el deploy de Vercel Production quede en estado `Ready`.
5. En **`cron-job.org`**, pausar/eliminar `refresh-prices` y `daily-report` (evita duplicados) y mantener solo `health-watch` (ver `docs/automatizacion-y-crons.md`).

## 5. Validación posterior al deploy
Ejecutar en orden (desde navegador/celular y PowerShell):

1. **Salud:** `GET https://www.precio-radar.com/api/health` → `HTTP 200`, `database.status = "ok"`.
2. **Autocompletado:** `GET https://www.precio-radar.com/api/search/suggest?q=` → `200`, 6–8 sugerencias populares.
3. **Búsqueda y ficha (desktop + celular):**
   - Abrir `/buscar?q=RTX+5070+MSI+Ventus+2X+OC` → confirmar carga progresiva, sin demo fallback, primer clic en «Ver comparación», recarga (`F5`) y apertura directa de URL.
   - Abrir `/buscar?q=Heladera+Whirlpool` y `/buscar?q=Aire+acondicionado` → confirmar que los primeros resultados son equipos principales en stock (sin precios fantasma ni `REACONDICIONADO` / `Kit de Instalación` / `Cubre Aire`).
   - Probar una URL de Mercado Libre pegada y un EAN (`884942526060`).
   - Probar una URL inválida (`/producto/no-existe-xyz-999`) → debe decir «producto no encontrado».
4. **Índice público:** abrir `/indice` → confirma último snapshot guardado o estado honesto sin error 500.
5. **Monitoreo y kill switch (con `CRON_SECRET` en sesión):**
   - `GET /api/internal/health-watch` → `HTTP 200` (o `503` si hay alerta crítica real).
   - `GET /api/internal/discovery?action=stats` → `200`, `enabled: false`, `dailyBudget: 20`.
   - `GET /api/internal/discovery?action=both&limit=5` → `200`, `seed.status: "disabled"`, `run.status: "disabled"`.
   - `GET /buscar/google?q=rtx+5070` (sin seguir redirección) → `HTTP 303` a `https://www.google.com/search?...`; confirmar que `/buscar` no incluye `cse.google.com` en su header `Content-Security-Policy`.
6. **Panel admin:** iniciar sesión en `/admin/monitor` → verificar recuento de productos reales, ofertas activas, `pg_database_size`, 71 tiendas activas (12 parciales) y `hoy 0/20 tareas`.
7. **Datos intactos:** confirmar que `Product` (≥ 1.792), `ProductOffer` (≥ 3.425) y `PriceHistory` (≥ 221.374) siguen presentes y que repetir una búsqueda no duplica productos.

## 6. Procedimiento de reversión (rollback sin pérdida de datos)
Si surge algún problema grave en producción:

1. **Primero revertir el código en Vercel (instantáneo, < 30 s):**
   - En **Vercel Dashboard → Deployments**, elegir el último deploy estable previo (`89489c6`) y hacer **Promote to Production** (o `git revert -m 1 HEAD && git push origin master`).
   - Como la migración fue 100% aditiva, **`89489c6` funciona sin tocar la base** mientras se investiga.
2. **Opcional — solo si querés retirar las columnas/tablas nuevas de Postgres** (después de confirmar que el deploy anterior está activo; **no borra** ningún producto, oferta ni historial existente):

```sql
BEGIN;

DROP TABLE IF EXISTS "DiscoveryJob";
DROP TABLE IF EXISTS "DiscoveredMerchant";
DROP TABLE IF EXISTS "SearchSynonym";

ALTER TABLE "SearchLog"
  DROP COLUMN IF EXISTS "resultsCount",
  DROP COLUMN IF EXISTS "normalizedQuery";

ALTER TABLE "ProductOffer"
  DROP COLUMN IF EXISTS "consecutiveFailures",
  DROP COLUMN IF EXISTS "lastError",
  DROP COLUMN IF EXISTS "priceVerified",
  DROP COLUMN IF EXISTS "matchConfidence",
  DROP COLUMN IF EXISTS "sku",
  DROP COLUMN IF EXISTS "ean",
  DROP COLUMN IF EXISTS "freeShipping",
  DROP COLUMN IF EXISTS "shippingCost",
  DROP COLUMN IF EXISTS "totalFinancedPrice",
  DROP COLUMN IF EXISTS "installmentsInterestFree",
  DROP COLUMN IF EXISTS "installmentAmount",
  DROP COLUMN IF EXISTS "installmentsCount",
  DROP COLUMN IF EXISTS "transferPrice",
  DROP COLUMN IF EXISTS "cashPrice",
  DROP COLUMN IF EXISTS "listPrice";

ALTER TABLE "Product"
  DROP COLUMN IF EXISTS "nextDiscoveryAt",
  DROP COLUMN IF EXISTS "lastSearchedAt",
  DROP COLUMN IF EXISTS "searchHits",
  DROP COLUMN IF EXISTS "variantKey",
  DROP COLUMN IF EXISTS "mpn",
  DROP COLUMN IF EXISTS "ean";

DELETE FROM "_prisma_migrations"
WHERE migration_name = '20261217000000_search_engine_v2';

COMMIT;
```

## 7. Restauración completa desde respaldo (solo en emergencia grave)
```powershell
$env:PG_RESTORE_URL = "<DIRECT_URL>"
& "C:\Program Files\PostgreSQL\17\bin\pg_restore.exe" `
  --dbname="$env:PG_RESTORE_URL" `
  --clean --if-exists --no-owner --no-privileges `
  "D:\backups\precioradar-pre-v2-<FECHA>.dump"
Remove-Item Env:PG_RESTORE_URL
```

## 8. Activación del descubrimiento (Fase 1, tras ≥ 48 h estables)
Cambiar `DISCOVERY_QUEUE_ENABLED="true"` en Vercel Production manteniendo `DISCOVERY_DAILY_BUDGET="20"`. **No hace falta crear un cron nuevo:** `.github/workflows/scheduled-automation.yml` ya dispara `/api/internal/discovery?action=both&limit=5&maxMs=45000` cada 6 horas (`40 */6 * * *` UTC → máximo 20 tareas/día).
- Para apagar de emergencia: volver `DISCOVERY_QUEUE_ENABLED="false"` (detiene tanto la siembra como la ejecución en `action=both`).

## 9. Configuración opcional posterior (Google y Brave)
Activar de a uno solo si decidís usarlos (detalles en `docs/google-y-brave.md` y `docs/busqueda-web.md`):
- **Google integrado (`/buscar/google`):** configurar `NEXT_PUBLIC_GOOGLE_PSE_ID` en Vercel Production y redesplegar; validar consola, anuncios y cookies antes de dejarlo activo.
- **Google Search Console (`densify`):** cargar `GSC_SITE_URL`, `GSC_SERVICE_ACCOUNT_EMAIL`, `GSC_PRIVATE_KEY` (solo servidor/Production, con Upstash activo) y `GSC_DEMAND_ENABLED="true"`.
- **Brave Search API:** cargar `BRAVE_SEARCH_API_KEY` y `WEB_SEARCH_DAILY_LIMIT="30"` (≤ 930 consultas/mes dentro del crédito gratis de 1.000/mes) con Upstash activo.
