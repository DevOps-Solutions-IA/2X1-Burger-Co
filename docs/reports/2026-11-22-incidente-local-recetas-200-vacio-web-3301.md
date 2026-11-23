# Incidente local: editor de recetas y componentes — corrección sin sustitución de base

**Fecha:** 22 de noviembre de 2026 (America/Bogota).
**Objetivo único:** corregir la UI de recetas de la aplicación local canónica en **127.0.0.1:3301**. No administrar vistas previas en otro puerto.

## Diagnóstico reproducido

- El sistema local canónico de desarrollo mantiene `inventory_local_kds_clean_test`: 134 registros técnicos, 96 SKU comerciales, 19 insumos, 9 recetas y 2 versiones de combos. El SKU `ADI-ADICION-DE-QUESO-008` existe como producto preparado **sin** receta registrada.
- NestJS `@Get('/recipes/:productId')` y `@Get('/recipes/:productId/bundle')` devuelven `null` cuando no existen receta/composición. Su `ExpressAdapter.reply()` convierte ese `null` en **HTTP 200 con cuerpo vacío**.
- La implementación anterior de `apiFetch()` llamaba a `response.json()` incondicionalmente. Un `200` vacío provoca `SyntaxError`, que React Query marca como error y dispara mensajes **«No fue posible cargar la receta. No se permite sobrescribirla»** / **«Error al cargar componentes»**.
- Los logs del API mostraron cientos de consultas a recetas con estado `200` y ninguna evidencia de que el fallo proviniera de las 19 materias primas o de pérdida de relaciones. El `401` de llamadas sin autenticación sigue correctamente protegido.

## Reparación

1. Nuevo lector especializado `apiFetchNullableRecipe()` + `parseOptionalJsonResponse()`; el cliente HTTP compartido permanece intacto y aprobado. El lector autentica, reintenta un 401 tras refresh y conserva 403/5xx como errores.
1. Nuevo lector `parseOptionalJsonResponse()`: `null` únicamente para cuerpo vacío/espacios de una respuesta exitosa, JSON normal sin cambios para contenido real y rechazo de JSON inválido.
2. Activación estricta solo en consultas GET explícitamente anulables de receta y componentes, después de la validación de `response.ok`; ninguna respuesta fallida, escritura, venta o autenticación se convierte en éxito.
3. `cache:'no-store'` para lectura de esas dos fichas; evita restaurar una respuesta vacía/304 cacheada.
4. Refuerzo de editor de componentes: deshabilita guardar, archivar, agregar y quitar mientras receta o catálogo estén cargando o en error. Botón para reintentar ambas lecturas sin sobrescribir datos previos.
5. Se mantienen bloqueados los preparados sin receta activa y completa; **no se crean fórmulas o cantidades ficticias**. No se modifican tablas, SKU, precios, stock, ventas, comandas ni sesiones.

## Aceptación

- `apps/web/tests/recipe-empty-body.test.mjs`: 6 pruebas de ausencia, JSON válido, JSON incorrecto, opt-in estricto y bloqueo de edición.
- Regresión de catálogo/POS `apps/web/tests/catalog-product-order.test.mjs`: 14 pruebas.
- TypeScript y ESLint Web: PASS.
- La única Web canónica debe quedar expuesta por Docker en **127.0.0.1:3301**; puerto de vista previa **3310** cerrado.
- Imagen nueva Web con identificador inmutable y respaldo de la anterior, reemplazando solo `2x1-local-integrated-web-1` mediante `docker compose --no-deps`, sin reiniciar PostgreSQL ni la API.
- Comprobar health, rutas `/recipes`, `/products`, `/api/health/ready` y registrar imágenes retenidas y eliminadas.

**No se declara resuelta la formulación de las 22 recetas pendientes.** Se resuelve el fallo de interfaz que impedía abrir sus fichas para introducirlas bajo autorización.
