# Catálogo comercial definitivo — contrato para integración

**Fuente aprobada:** `catalogo_productos_final(1).pdf` (7 páginas, SHA-256 `5c38c214a770607785fd946c5def8ae3fe14af91474449867ad8090d48ba6de2`).

El JSON `catalogo-comercial-final-aprobado.json` transcribe exclusivamente el documento aprobado: 68 productos **activos**, 28 **inactivos**, cinco **excluidos** y tres **referencias compartidas**. No incluye productos ficticios ni precios o cantidades derivados de PostgreSQL de desarrollo. Las denominaciones conservan tildes, unidades y marcas del documento original.

## Semántica sin ambigüedades

- `priceCop`: precio comercial en pesos colombianos; es un dato aprobado para la oferta, no una orden de modificar directamente producción.
- `stock.state=recorded`: stock numérico explícito en el PDF, incluido el cero real; `quantity` refleja exactamente ese número.
- `not_recorded`: el PDF utiliza `—`; **no significa cero**.
- `shared`: el documento marca `Compartido`; **no crear nuevas unidades por sabor**.
- `unassigned`: el PDF marca `Por asignar`; **requiere conciliación**, no stock cero.
- `sharedReferences`: los valores de la columna «Precio (COP)» del PDF están preservados como tal; **no reinterpretar 95, 99 o 5 como un conteo de botellas ni como un costo de insumo**.
- `sku=null`: el PDF no establece códigos SKU canónicos. Deben mapearse a productos históricos o a códigos nuevos aprobados antes de cualquier escritura.
- Los nombres repetidos entre activo e inactivo son filas deliberadamente separadas del documento; no fusionarlos automáticamente.

## Prohibiciones operativas y criterios de Fase 2

No ejecutar un seed automático de catálogo en producción; no importar usuarios, ventas, caja, costos ni existencias ficticias del desarrollo. No borrar referencias históricas que aparezcan en ventas, compras o comandas. Conservar los insumos existentes y el consumo de palillos/empaques. Separar **migración estructural Prisma** de **conciliación comercial**.

Para implementar el catálogo en el sistema se necesita generar una matriz de equivalencia por producto: nombre aprobado, SKU nuevo o heredado, categoría, estado, receta/insumo, modalidad de stock, cantidad autorizada, fuente del saldo y regla de conciliación histórica. Validar la matriz en una base clon aislada y mediante la interfaz autenticada. Se requieren aprobaciones antes de modificar la base real.

**El JSON es una especificación comercial de solo lectura, no una instrucción de despliegue de datos.**

## Actualización Fase 2 — SKU comerciales asignados y desarrollo adoptado

El JSON de transcripción del PDF permanece inmutable con `sku=null` porque el documento original no contenía códigos. Los **96 SKU nuevos y únicos** asignados por autorización posterior del propietario están en `catalogo-skus-aprobados.json`; ver también el listado legible `catalogo-comercial-con-sku.md`.

El catálogo se aplicó únicamente a la base de desarrollo `inventory_local_kds_clean_test`, previa copia verificada y ensayo de restauración. Quedaron 68 productos nuevos activos y 28 nuevos inactivos; se conservaron los 38 registros históricos como inactivos, sin reescribir ventas, y los 19 insumos. Todos los precios, nombres y categorías comerciales provienen del PDF aprobado.

**Importante:** se preserva la cantidad documental de productos preparados en el manifiesto y la descripción, pero su stock físico se descuenta por receta, no como un segundo depósito de unidades. Quedan 22 recetas por completar con fórmulas autorizadas (`recetas-pendientes-fase2.md`); ventas sin receta activa deben permanecer bloqueadas. Este cambio **no autoriza producción**, copiar stocks productivos ni ejecutar el script fuera del entorno de desarrollo local permitido. Informe y respaldo: `../reports/2026-11-22-fase2-catalogo-skus-adopcion-desarrollo.md`.

## Ajuste posterior autorizado: eliminación de duplicados (noviembre 22, 2026)

El PDF original sigue documentado íntegramente con **96 filas** y 96 identificadores de origen. La orden posterior del propietario de retirar **7 duplicados comerciales inactivos** se ejecutó **solo en la base local de desarrollo**, donde quedan **89 productos comerciales únicos** (68 activos, 21 inactivos). Otros 24 registros históricos sin relaciones se eliminaron. Los 14 registros históricos con relaciones se conservan únicamente para auditar ventas/comandas y **se ocultan del catálogo operativo de Productos y POS**. Las bebidas de distinto sabor, tamaño o presentación no se fusionaron. Ver el informe `../reports/2026-11-22-depuracion-inventario-productos-pos-3301.md` y el script protegido `../../infra/catalogo/deduplicate-development-products.mjs`. Este ajuste no modifica los precios, nombres, existencias ni fórmulas del catálogo aprobado.
