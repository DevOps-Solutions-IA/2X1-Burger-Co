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
