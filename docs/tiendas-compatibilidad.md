# Matriz de compatibilidad de tiendas argentinas

Auditoría técnica y de `robots.txt` (`User-agent: *`) realizada el **2026-12-16**, y verificación en vivo de las 72 tiendas inicialmente activas el **2026-12-17** (productos en stock real `IsAvailable`/`AvailableQuantity`, precio ARS válido y enlace HTTP `200`). **71/71 activas** pasaron con stock real; **Asics AR** fue reclasificada a **parcial** porque su API pública informa `IsAvailable=false` y `AvailableQuantity=0` en todos los ítems consultados (sin stock verificable vía catálogo).
Fuente de verdad en código: `src/providers/stores/registry.ts`.

No se incluyen integraciones simuladas ni resultados ficticios. Toda tienda que devuelve desafío WAF/Cloudflare o prohíbe rastreo en `robots.txt` queda marcada explícitamente y nunca se elude.

## Resumen

| Estado | Cantidad | Descripción |
| :--- | :---: | :--- |
| **Activa** | 71 | Consulta automatizada verificada en ARS con stock real y enlace HTTP 200 (API pública o Schema.org HTML permitido). |
| **Parcial** | 12 | Lectura directa de ficha, catálogo sin stock verificable (`asics`), OAuth restringido o solo enlace externo seguro. |
| **Bloqueada** | 5 | Bloqueo persistente por WAF/Cloudflare o 403 desde IPs de datacenter US. |
| **Bloqueada por `robots.txt`** | 2 | `robots.txt` prohíbe rastrear el sitio o su API de catálogo para `User-agent: *`. |
| **Total auditadas en registro** | **90** | Seleccionadas de un sondeo de ~176 dominios argentinos. |

### Distribución por plataforma

| Plataforma | Activas | Parciales | Bloqueadas | `robots_blocked` |
| :--- | :---: | :---: | :---: | :---: |
| VTEX Catalog Search API | 58 | 1 (`asics`) | 1 (`fravega`) | 1 (`sporting`) |
| WooCommerce Store API v1 | 10 | 0 | 0 | 0 |
| Shopify (`/products.json`) | 1 | 0 | 0 | 0 |
| HTML / Schema.org (`webProviders`) | 2 | 2 | 0 | 0 |
| Tiendanube (JSON-LD ficha) | 0 | 1 | 0 | 0 |
| API oficial (Mercado Libre) | 0 | 1 | 0 | 0 |
| Solo enlace externo | 0 | 7 | 4 | 1 |

## 1. Tiendas activas (71)

### VTEX existentes (16)
Cetrogar, Naldo, OnCity, Easy, Coppel, Carrefour, Jumbo, Vea, Día, Más Online (`sc=1`), Sportotal, Newsport, Grid, Mimo & Co, Desiderata, Portsaid.

### Nuevas VTEX verificadas (42)
- **Electro / Tech / General / Hogar:** Provincia Compras, Pardo, Castillo, Diamond System, Shipin, Samsung AR, Sony Store AR, Motorola AR, BGH Store, Philips AR, Whirlpool AR, Electrolux AR, Liliana, Oster AR, Disco, Toledo, Blaisten, Colorshop, Arredo, Simmons, La Cardeuse, Norauto.
- **Deportes:** Megasports, Sportline, Dash Deportes (`crawl-delay: 1s`), Chelsea (`crawl-delay: 1s`), Seven Sport, Topper, Fila AR, Under Armour AR.
- **Farma y perfumería:** Farmacity, Simplicity, Farmaonline, Farmaplus, Get The Look, Juleriaque, Pigmento, Rouge.
- **Libros, juguetes y mascotas:** SBS Librería, El Mundo del Juguete (`crawl-delay: 1s`), Jugueterías Cebra, Puppis.

### WooCommerce Store API v1 (10)
Hardloots, Katech, SCP Hardstore, Liontech Gaming, Goldentech, Xiaomi Store AR, Cúspide, Bazar Chef, Valenziana\*, Volcom AR\*.

\* `Valenziana` y `Volcom AR` tienen `searchDisallowedByRobots: true`: no se envían búsquedas en vivo; solo se consultan fichas/catálogo permitido por Store API.

### Shopify público (1)
Crocs AR.

### HTML / Schema.org (2)
- **Gezatek** (`gezatek.com.ar`): búsqueda y lectura directa de ficha.
- **Access** (`access.com.ar`): búsqueda y lectura directa de ficha vía `webProviders` (conserva `externalId` estable; además expone WooCommerce Store API pública).

## 2. Tiendas parcialmente compatibles (12)

| Tienda | Plataforma | Estado / motivo |
| :--- | :--- | :--- |
| Asics AR | VTEX Catalog Search API | Devuelve precios ARS y enlaces HTTP 200, pero `IsAvailable=false` y `AvailableQuantity=0` en todos los ítems públicos (sin stock verificable vía catálogo). Se excluye del enrutamiento/crawl automático; se conserva lectura directa de ficha. |
| Mercado Libre | API oficial | `/sites/MLA/search` y `/items` de terceros bloqueados con 403; OAuth queda bajo `MERCADOLIBRE_SEARCH_ENABLED` y se soporta resolución de términos desde el enlace pegado. |
| Mexx | HTML / Schema.org | Lectura directa de ficha por microdatos verificada; el listado de búsqueda puede no devolver todas las fichas. |
| Deffo | HTML / Schema.org | `robots.txt` bloquea búsqueda (`*s=*`) y exige `Crawl-delay: 10s`; solo lectura directa de ficha. |
| Slot One | Tiendanube | Preparada para lectura directa de ficha JSON-LD con `Crawl-delay: 10s`. |
| Compra Gamer | Solo enlace externo | SPA sin API pública documentada; enlace externo y extracción de términos desde URL. |
| Gaming City | Solo enlace externo | Catálogo HTML custom; `robots.txt` bloquea `productos.php?`. |
| Dexus | Solo enlace externo | `robots.txt` restringe `/api`; sin Search API JSON estándar. |
| Logg | Solo enlace externo | HTML custom sin API JSON pública verificada. |
| HyperGaming | Solo enlace externo | HTML custom sin endpoint JSON público verificado. |
| Musimundo | Solo enlace externo | Sin API VTEX pública; HTML custom. |
| Sodimac | Solo enlace externo | Sin API pública JSON estándar. |

## 3. Tiendas bloqueadas (5)

| Tienda | Motivo | Cómo habilitarla |
| :--- | :--- | :--- |
| Frávega | La Search API VTEX responde desde IP residencial AR pero devuelve `403` persistente desde IPs de Vercel US. | Configurar `FRAVEGA_ENABLED=true` solo cuando el worker corra desde un nodo/IP en Argentina (ver `docs/arquitectura-escala-50k.md`). |
| FullH4rd | Protección Cloudflare/WAF en endpoints automáticos. | Requiere feed/API oficial acordado con el comercio. |
| Venex | HTTP `403` por WAF. | Requiere feed/API oficial acordado con el comercio. |
| Maximus Gaming | Protección Cloudflare/WAF. | Requiere feed/API oficial acordado con el comercio. |
| Mercado Sitio | Protección Cloudflare/WAF + `Crawl-delay: 10s`. | Requiere feed/API oficial acordado con el comercio. |

## 4. Excluidas por `robots.txt` (2)

- **Megatone** (`megatone.net`): `Disallow: /` para `User-agent: *`.
- **Sporting** (`sporting.com.ar`): bloquea `/api/catalog_system` para `User-agent: *`.

## Enrutamiento inteligente en búsqueda

Para evitar consultar 72 tiendas en cada búsqueda interactiva (lo que saturaría funciones serverless y aumentaría latencia), `selectActiveStoreSlugs` en `src/providers/stores/registry.ts` detecta los verticales de la consulta (`tech`, `electro`, `hogar`, `deportes`, `indumentaria`, `farma`, `libros`, `juguetes`, `mascotas`, `automotor`) y consulta primero el bloque `core` (~12–18 tiendas relevantes). El usuario puede ampliar a todas las tiendas compatibles del vertical con el botón **«Buscar en más tiendas»** (`scope=all`).
