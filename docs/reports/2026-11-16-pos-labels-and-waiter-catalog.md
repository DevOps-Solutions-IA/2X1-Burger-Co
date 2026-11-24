# POS y carta de meseros: verificacion local

## Alcance

- Worktree integrado: `/home/wundah/inventario-local-integration`.
- Base Git: `8f28be2db3f96cf7f09817dc02ac50de36c0cbb3`; cambios locales sin commit.
- Sin acceso a produccion, migraciones nuevas ni activaciones externas.
- Backend, Prisma, precios, recetas y datos historicos sin modificaciones por esta tarea.

## POS

- Las tarjetas abiertas y pagadas pendientes de entrega conservan su etiqueta de tipo y colores; no muestran el identificador redundante.
- Los IDs, numeros canonicos, testids y acciones de seleccion permanecen intactos.
- Las pagadas conservan mesa, fecha y resumen de productos para distinguirlas sin recuperar el identificador visual.
- Estado operativo es un indicador no interactivo: Abierta rojo, Servida verde. No contiene el texto explicativo anterior.
- La entrega se deriva de `servedAt`/`SERVED`, nunca de `PAID`. Pagar sin servir sigue mostrando Abierta.

## Meseros

El endpoint existente `/products/sellable` entrega todos los productos activos, sin paginacion ni filtro por tipo. No se creo otra API.

Hallazgos y correcciones:

- Categorias fijas omitian opciones de filtro nuevas: ahora se derivan del catalogo real.
- La lista completa usaba scroll oculto: ahora permite desplazamiento visible, foco por teclado y muestra cantidad de productos.
- Un filtro anterior persistia al abrir otra mesa: vuelve a Todos; categorias retiradas no ocultan el catalogo.
- El catalogo no se revalidaba periodicamente: query por usuario, sin cache HTTP, refresco cada 30 segundos, al reconectar y recuperar foco; conserva estado de error y reintento automatico.
- Por decision posterior del owner, no hay botones Actualizar catalogo ni Ver todos. Se conserva la categoria Todos.
- Buscador superior con Input corporativo etiquetado: nombre o codigo sin distinguir mayusculas ni acentos, combinado con categoria; se limpia al abrir otra mesa y no altera el carrito.
- Productos DIRECT_STOCK sin control de existencias se bloqueaban por stock cero: ahora se respeta `trackStock=false`. Los productos con stock controlado mantienen sus restricciones.
- Una bajada de stock no impide reducir una cantidad existente; los incrementos siguen limitados por disponibilidad.

Consulta de solo lectura de la base local `inventory_local_kds_clean_test`: 29 productos, 27 activos. MAXY FAMILY y COMBO 1 permanecen inactivos. No se activaron borradores ni se modificaron recetas para forzar su aparicion.

## Evidencia ejecutada

- Instalacion frozen/offline sin cambiar lockfile: PASS.
- Web lint y typecheck: PASS.
- Build Web final dentro del Dockerfile existente: PASS.
- Suite frontend: 489 pruebas, 488 PASS, 1 omitida, 0 fallos.
- POS: 11 pruebas especificas PASS. Catalogo meseros: 8 pruebas PASS.
- Revision independiente: dos hallazgos corregidos y revalidados (identificacion de pagadas y reduccion tras cambio de stock).
- Browser real, API real y PostgreSQL desechable: 20 verificaciones PASS; sin excepciones de pagina ni HTTP 500 detectados.
- Browser incluye login de mesero, 12 productos en categoria nueva, adicion, combo activo, seleccion y catalogo superior a diez productos.
- Browser agrega un producto adicional a esa base desechable con la pantalla abierta y verifica su aparicion automatica sin navegar, recargar ni pulsar controles. Valida tambien busqueda por nombre acentuado y por codigo.
- Browser comprueba el estado rojo y verde de una comanda servida sin pago, conservando ventas, pagos, caja y stock.
- Secret scan de los ocho archivos ejecutables/tests afectados: PASS.
- Trivy sobre imagen final: HIGH=0, CRITICAL=0.

## Runtime local

- Web: `sha256:f014893567807b223dc70729f319ab35895ce1e3e995b6f4a05b75fd745cc12c`.
- API preservada: `sha256:f61e7f8a283bcb3e3a98c8d049c845601c0ccd4ebb2786307a877640b157fb36`.
- Solo se recreo el servicio Web; PostgreSQL y API no se reiniciaron.
- `http://localhost:3301/pos` y `http://localhost:3301/waiter`.
- Login, Web readiness y API health/readiness: HTTP 200.
- WhatsApp deshabilitado; auto reply, Auto Safe, produccion y orquestacion de pagos reales OFF; sin llave Bold.
- Imagen de desarrollo con arbol dirty: no representa un release limpio de main ni CI remoto.

Capturas y resumen sanitizado de pruebas aisladas: `test-results/pos-module-review/` (ignorado por Git). No contienen datos del negocio.
