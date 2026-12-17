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

Antes de publicar, probar en una base vacía y aislada el primer clic, recarga, falta de stock, agrupación de variantes y consulta por enlace. Verificar acceso desde la región real del servidor, tiempos de respuesta, límites de los proveedores y redirecciones de salida. El ritmo de crecimiento dependerá también de la capacidad del cron, actualmente limitado a 500 ofertas por ejecución. No se modificaron los secretos ni se autorizaron costos.
