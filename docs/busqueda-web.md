# Búsqueda web y catálogo compartido

## Qué cambia para quien busca

Escribí un producto en PrecioRadar o pegá el enlace público de una ficha. El buscador combina las ofertas que acaba de consultar con las que verificó en las últimas 24 horas. Si una tienda responde que ya no tiene stock se descarta su copia anterior. Cada tarjeta muestra tiendas distintas, precio publicado y fecha. Comprobá el costo de envío y el medio de pago en la tienda antes de comprar.

La búsqueda sucede dentro de PrecioRadar. No hay acceso a lo que una persona escribe en Google, Mercado Libre u otras aplicaciones. Al abrir una búsqueda externa, la persona tiene que volver y pegar el enlace si quiere que PrecioRadar lo evalúe.

## Qué se consulta

| Fuente | Tratamiento |
| --- | --- |
| Catálogos VTEX existentes | Se conservan las integraciones y sus bloqueos. |
| Mercado Libre | Se consulta una publicación mediante la API de artículos. Para un enlace de catálogo o una consulta sin respuesta se aprovecha el título si está disponible. El permiso de búsqueda general continúa desactivado por defecto. |
| Gezatek, Access y Mexx | Se consultan páginas públicas de resultados de tecnología y hasta dos fichas por tienda. La prueba de Mexx validó una ficha directa, su listado no aportó enlaces a la RTX 5070. |
| Deffo | Sólo fichas. Se respeta el intervalo de diez segundos entre lecturas mediante la guarda compartida. |
| Compra Gamer, FullH4rd, Venex y Maximus | Accesos a búsquedas externas por dominio. No se importan sus precios automáticamente. |
| Brave Search, opcional | Aporta enlaces. Sólo se leen automáticamente fichas de los comercios admitidos y publicaciones identificables de Mercado Libre. Los demás enlaces son referencias externas y se muestran por separado. |

Una tienda nueva requiere verificar sus permisos, formato, dominios y condiciones de venta. El servidor no navega direcciones arbitrarias. Los nuevos lectores de HTML usan HTTPS, límite de tamaño, timeout y rechazo de redirecciones. Se rechazan importes contradictorios, monedas distintas de ARS, falta de stock explícito o precio ambiguo. El valor principal de una ficha no garantiza igualdad de condiciones de pago entre comercios.

## Qué queda guardado

- Cada oferta válida conserva la tienda, el enlace canónico, la fecha y el precio en las tablas existentes. Se prioriza una oferta por ficha visible y se guardan hasta 30 por búsqueda. Se mantienen las exclusiones de alimentos y de demostraciones.
- Una lectura del catálogo no actualiza fechas ni crea otra captura. El guardado por búsqueda toma hasta una primera captura diaria por oferta en UTC. El proceso de actualización periódica conserva su propia ventana de cuatro horas y su detección de valores atípicos.
- SearchLog recibe el texto normalizado o el nombre deducido del enlace, sin parámetros de rastreo. El buscador externo sólo recibe palabras de búsqueda y no el identificador de cuenta. Se conserva el comportamiento de asociación de SearchLog a cuentas conectadas. No se guardan fragmentos de Brave.
- El proceso semanal de ampliación toma hasta tres modelos repetidos entre las últimas 300 consultas de texto de siete días, sin ampliar el tamaño de la tanda. El reconocimiento inicial contempla RTX, GTX, RX, Samsung Galaxy, iPhone y Ryzen. Con offset explícito se conserva la rotación manual. Se exige coincidencia entre tiendas para dar de alta grupos en ese proceso.
- Este mecanismo aumenta los productos y las observaciones con actividad real. No reconstruye días sin datos. Las tareas se incorporan al cron existente, sin crear otro.

## Configuración y validación

No hacen falta migraciones. El modo de consulta directa no requiere Brave. El proveedor externo opcional se activa sólo con BRAVE_SEARCH_API_KEY del lado del servidor y WEB_SEARCH_DAILY_LIMIT positivo. Se aplican un máximo de 200 consultas diarias y un intervalo global mínimo de un segundo. En producción se necesita la guarda compartida de Upstash. Si falla o falta configuración, se omite esa consulta. Revisar condiciones y costos del plan antes de activarla. Para desactivar los nuevos lectores y la búsqueda remota usar WEB_DISCOVERY_DISABLED=true. El catálogo previamente registrado sigue disponible.

Antes de publicar, probar en una base vacía y aislada el primer clic, recarga, falta de stock, agrupación de variantes y consulta por enlace. Verificar acceso desde la región real del servidor, tiempos de respuesta, límites de los proveedores y redirecciones de salida. No se modificaron los secretos ni se autorizaron costos.

## Cómo obtener y configurar Brave Search API (2026)

La integración ya está terminada en `src/services/webDiscoveryService.ts` y desactivada por defecto. Los enlaces descubiertos de comercios no registrados alimentan automáticamente `DiscoveredMerchant` para identificar futuras tiendas a integrar.

### Precios y límites vigentes (verificados diciembre 2026)
- **Modelo:** crédito prepago sin suscripción fija.
- **Crédito gratuito mensual:** **US\$5/mes** (se renueva al inicio de cada mes y **no** se acumula).
- **Tarifa estándar (Search plan):** **US\$5 por cada 1.000 consultas** → el crédito gratuito cubre **1.000 consultas gratis por mes**.
- **Excedente:** pay-as-you-go a US\$5 / 1.000 consultas si superás las 1.000/mes.
- **Requisito importante:** Brave exige asociar una **tarjeta de crédito válida** para verificar y activar la cuenta (incluso para usar solo el crédito gratuito).
- **Límite de velocidad (QPS):** hasta 50 req/s en Search plan (nuestro código aplica un límite conservador de **1 req/s** mediante Upstash Redis).

### Paso a paso para obtener la clave
1. Ingresá a https://brave.com/search/api/ y hacé clic en **Get Started** (o directo a https://api-dashboard.search.brave.com/).
2. Creá/iniciá sesión en tu cuenta y suscribite al plan **Search** (con el crédito gratuito mensual de US\$5).
3. En el panel de Brave → **API Keys** → **Add API Key**, generá una clave nueva y copiala (nunca la subas a git).
4. *(Recomendado)* En el panel de facturación de Brave, verificá límites de gasto/alertas de uso para evitar excedentes accidentales.
5. Cargá estas variables en **Vercel → Project → Settings → Environment Variables (Production)**:
   - `BRAVE_SEARCH_API_KEY` = la clave copiada.
   - `WEB_SEARCH_DAILY_LIMIT` = **`30`** (30 × 31 = **930 consultas/mes ≤ 1.000 gratis → US\$0/mes**).
   - `WEB_DISCOVERY_DISABLED` = **`false`**.
   - *(Ya configuradas en tu Vercel)* `UPSTASH_REDIS_REST_URL` y `UPSTASH_REDIS_REST_TOKEN` (obligatorias en producción para el contador diario).
6. Redesplegá Production y confirmá en `/admin/monitor` que la tarjeta **Brave Search API** muestre **`activo (30/día)`**.
7. Para desactivar de emergencia: poner `WEB_SEARCH_DAILY_LIMIT="0"` (o `WEB_DISCOVERY_DISABLED="true"`).
