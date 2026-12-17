# Google y Brave en PrecioRadar

## Qué hace cada parte

| Función | Cuándo interviene | Qué queda en PrecioRadar |
| --- | --- | --- |
| Accesos a Google, Brave y Mercado Libre | Al elegir el enlace en «Buscar en más tiendas» | Ningún resultado se guarda por hacer clic. Se puede pegar la ficha en el comparador. |
| Google en tiendas | Si hay un identificador público de motor, al abrir /buscar/google | Se muestra el elemento oficial en una página separada. No se extrae contenido de Google. |
| Brave Search API | Si ya está habilitado en el servidor y queda cupo | Aporta enlaces transitorios. Sólo se intenta verificar una ficha compatible con los lectores existentes. |
| Google Search Console | En una tanda automática autorizada de densify, si se habilitó el acceso | Hasta tres consultas de producto tienen prioridad. Sólo se agregan ofertas si el motor de tiendas las valida y acepta. |

La búsqueda de «RTX 5070» en el comparador puede ofrecer un enlace a Google. Si el usuario encuentra una publicación, puede volver y pegarla. La tienda debe confirmar la variante, el precio en ARS y el stock. La captura tiene la fecha de esa verificación. Abrir Google, reutilizar el catálogo o leer una estadística nunca agrega una captura histórica por sí solo.

Search Console muestra datos de búsquedas en las que apareció esta propiedad. La muestra puede ser escasa en un sitio con poco tráfico. Las búsquedas internas sin resultado y los conectores directos de las tiendas siguen siendo esenciales para ampliar el catálogo. El sitio no recibe el historial personal de Google ni lo que se busca por fuera en Mercado Libre.

## Configuración gradual

1. Dejar vacíos NEXT_PUBLIC_GOOGLE_PSE_ID, GSC_SERVICE_ACCOUNT_EMAIL y GSC_PRIVATE_KEY. Mantener GSC_DEMAND_ENABLED=false. Los enlaces públicos funcionan sin claves. Para probar sin consumo de Brave, usar WEB_SEARCH_DAILY_LIMIT=0 y dejar BRAVE_SEARCH_API_KEY vacía en el entorno de prueba.
2. Para mostrar Google en una página de PrecioRadar, crear un motor en el [panel de Google](https://programmablesearchengine.google.com/controlpanel/all) con «Sitios donde buscar». Elegir hasta 50 dominios de comercios relevantes para Argentina. Empezar por aquellos cuyas fichas ya se pueden comprobar. Configurar los resultados para el elemento de búsqueda y copiar el identificador público cx a NEXT_PUBLIC_GOOGLE_PSE_ID antes de compilar. Mantener el marcado y los enlaces originales de Google. No hace falta la antigua API JSON.
3. Para priorizar modelos, habilitar la API Search Console en el proyecto de Google Cloud correspondiente, dar a una cuenta de servicio acceso de lectura a la propiedad verificada y probar la consulta de rendimiento. Usar GSC_SITE_URL=sc-domain:precio-radar.com o el prefijo URL exacto verificado, https://precio-radar.com/ o https://www.precio-radar.com/. Configurar en el servidor GSC_SERVICE_ACCOUNT_EMAIL y GSC_PRIVATE_KEY en formato PEM, con saltos de línea reales o escapados. Nunca compartir el JSON, la clave o un token en el chat. Mantener los secretos fuera de Git, el cliente y Preview. Cambiar GSC_DEMAND_ENABLED a true sólo cuando se haya validado el acceso y la guarda compartida de Upstash.
4. Para descubrimiento externo automático, revisar [el plan de Brave](https://brave.com/search/api/) y [sus condiciones](https://api-dashboard.search.brave.com/terms-of-service) desde la cuenta antes de habilitar cualquier consumo. El botón funciona sin contratar la API. Si se aprueba habilitarla, reutilizar el proveedor existente, con BRAVE_SEARCH_API_KEY privada, WEB_SEARCH_DAILY_LIMIT explícito y guarda distribuida operativa. El límite de consultas no garantiza un precio de facturación. No usar fragmentos del buscador para completar el historial.

Este cambio no necesita nuevas dependencias, tablas, cron ni permisos de escritura de Google. La versión V2 tiene sus propios requisitos de migración y despliegue. Configurar en producción es un paso separado que requiere autorización.

## Cómo se priorizan las consultas

- Se reutiliza la ejecución de /api/internal/densify sin offset ni limit, después de validar el acceso al cron. Las ejecuciones manuales con esos parámetros mantienen su selección normal. No depende de ejecutar un nuevo workflow de GitHub. La cola de descubrimiento y el refresco de precios son procesos separados.
- Se piden hasta 500 filas de tipo web con datos finales de Argentina, agrupadas por consulta. La ventana es de 28 días, desde 30 días atrás hasta 3 días atrás inclusive. Los resultados que devuelve Google son una selección de sus datos.
- Se extraen modelos reconocidos o frases de una lista comercial. Se descartan términos sospechosos y varios patrones de repuestos. Se exige un mínimo de cinco impresiones por modelo y se ordena por impresiones más tres veces los clics. Es un criterio inicial de prioridad, no una prueba de que haya stock o se trate de la misma variante.
- Se mantienen los primeros tres lugares locales. Se sustituyen como máximo tres términos del final y nunca más del 20 % del lote. Se conserva el número de consultas. En un lote de 30 podría haber 3 de Google y 27 locales. Los términos originales de Search Console no se guardan en SearchLog, SearchSynonym ni en el historial de precios.
- Guarda por día UTC, un intento máximo por día. El intercambio OAuth y la lectura comparten 5,5 segundos de tiempo de red. Si la guarda compartida falta en producción, no se consulta Google. Ante fallos de la API, lista vacía o credenciales ausentes, continúa la tanda local.
- La respuesta del cron incluye googleDemand.status e included. «ok» con cero significa que no se incorporaron consultas nuevas. «skipped» indica una tanda excluida, «disabled» la función apagada, «unconfigured» configuración incompleta, «limited» límite agotado y «unavailable» una falla de lectura o de guarda. included cuenta consultas seleccionadas, no productos guardados.

## Comprobaciones y reversión

- En local, probar sin cx y con uno ficticio, interceptando la carga de cse.js. Verificar que el script se cargue sólo en /buscar/google al abrir ese destino, que un bloqueo deje accesibles el regreso y el enlace alternativo y que la política de seguridad general permanezca igual. Una simulación no confirma la configuración real de Google, el comportamiento de anuncios o los dominios finales. Con un motor real autorizado, validar la consola del navegador y las preferencias de privacidad antes de habilitarlo públicamente.
- Usar respuestas de prueba para Search Console y Brave. Una respuesta 503 no debe interrumpir el lote local. Comprobar variantes de capacidad, ofertas sin stock, consultas repetidas y ausencia de nuevas capturas al abrir un enlace. Las cadenas con teléfonos, correos y URLs no deben salir como búsquedas externas. Los códigos numéricos se conservan en el flujo interno.
- Medir el crecimiento con productos reales nuevos y consultas antes vacías que ahora encuentran al menos una oferta. Para la actualización usar ofertas distintas revisadas en 24 horas y vencidas por prioridad. No confundir esas métricas con el número de ejecuciones del cron ni con la suma de ofertas procesadas.
- Para retirar sólo Search Console, volver a GSC_DEMAND_ENABLED=false. Para volver a los enlaces externos, vaciar NEXT_PUBLIC_GOOGLE_PSE_ID y volver a compilar. WEB_SEARCH_DAILY_LIMIT=0 detiene el consumo de la API de Brave. WEB_DISCOVERY_DISABLED=true también suspende otras búsquedas automáticas del módulo, además de las señales de Google. Ninguna de estas acciones requiere borrar datos.

## Referencias oficiales

- [Límite de dominios y cambios de Google](https://programmablesearchengine.googleblog.com/2026/01/updates-to-our-web-search-products.html)
- [Elemento de búsqueda de Google](https://developers.google.com/custom-search/docs/element)
- [Consultas de rendimiento de Search Console](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)
- [Autenticación de cuenta de servicio](https://developers.google.com/identity/protocols/oauth2/service-account)
