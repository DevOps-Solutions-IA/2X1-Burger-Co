# Cierre y catalogo - actualizacion 2026-11-16

Estado actual para este alcance. El reporte operational-polish-20261116.md se conserva
como evidencia de la entrega anterior, no como identidad de las imagenes actuales.

## Implementado y verificado

- Worktree integrado: `/home/wundah/inventario-local-integration`.
- Rama actual: `fix/delivery-jamundi-address-discovery-20261108`, base `8f28be2db3f96cf7f09817dc02ac50de36c0cbb3`, cambios locales sin commit.
- Cierre: cuatro familias COMBO 2X1, DOBLE TODO, MAXY FAMILY, COMBO 1 con sus cantidades.
- Detalle completo de productos vendidos, incluyendo presentaciones y futuras adiciones/bebidas. No usa rankings ni limites Top-N.
- Cantidades e importes agregados con Decimal; pruebas de 0.1 + 0.2 = 0.3.
- Carnes/panes: receta actual activa, incluido producto DIRECT_STOCK con receta, rendimiento y cantidades fraccionarias; sin sumar merma.
- Maxy: una porcion personal de papitas segun regla owner, sin duplicarla cuando la receta la expresa.
- Jugo preparado con receta mango/leche: cuenta como bebida; no inventa hamburguesas ni papas.
- La ausencia de receta/equivalencias no se transforma en una composicion inventada. Diagnosticos permanecen en el contrato, no en parrafos del PDF.
- PDF: identidad existente, logo y observaciones preservados; textos tecnicos y aviso generico de observaciones retirados.
- Cierres guardados: no se reescriben ni se recalculan sus snapshots.
- Compatibilidad SOFIA: busqueda legacy `Hamburguesa 2x1` mantiene el producto activo con codigo `HAMB-2X1` y su precio.

## Catalogo local autorizado

Se normalizaron los nombres de los dos SKUs 2x1 existentes a COMBO 2X1 y el doble a
DOBLE TODO, conservando IDs, codigos, precios, recetas y stocks. Se registraron dos
borradores de catalogo con datos expresamente autorizados por el owner:

| Codigo | Nombre | Precio COP | Composicion | Estado |
| --- | --- | ---: | --- | --- |
| MAXY-FAMILY | MAXY FAMILY | 85000 | 6 hamburguesas + 1 porcion de papitas + 1 Pepsi 1,5 L | Inactivo, integracion de componentes pendiente |
| COMBO-1 | COMBO 1 | 24000 | 1 hamburguesa + 1 porcion de papas + 1 Coca-Cola 400 ml | Inactivo, integracion de componentes pendiente |

Configuracion idempotente auditada: NORMALIZE_LOCAL_PRODUCT_COMMERCIAL_NAME y
CREATE_LOCAL_COMBO_DRAFT. No se ejecuto seed sobre datos del owner.
Los borradores se consultan en Productos con el filtro de estado Todos.
No se habilitaron como productos vendibles ni se crearon recetas incompletas para simular soporte.

## Validacion

- Web: 443 pruebas PASS, una omitida; typecheck, lint y build PASS.
- API: nueve suites focalizadas, 127 pruebas PASS; typecheck, lint de archivos afectados y build PASS.
- Integracion PostgreSQL/reportes/catalogo: cuatro suites, 54 pruebas PASS en base desechable distinta de la normal.
- Revision independiente del alcance de cierre: sin hallazgos abiertos.
- Audit produccion nivel low: sin vulnerabilidades conocidas. Gitleaks diff PASS.
- Schema Prisma, migraciones y lockfile: sin modificaciones.
- API final: `sha256:e18eb2fb07890135e2dfb3dc1276d26b007bc86581bd6e4f374e6af7eba0643e`.
- Web final: `sha256:f9f480dd8a6e4a38cc6cc1460902b9443bb2e3566b7b1249e8082e27da96dd6d`.
- Trivy de ambas imagenes: cero HIGH y cero CRITICAL.
- Contenedores normales API/Web renovados; PostgreSQL no reiniciado.
- Readiness local: READY, base activa inventory_local_kds_clean_test, 41/41.
- Runtime: PDF generado, logo presente, cuatro etiquetas comerciales y ausencia de parrafos tecnicos verificados.
- Hashes antes/despues iguales en sales, sale_items, order_tickets, sale_payments, inventory_movements y recipes de la base activa.
- Sin produccion, pagos de proveedor, envio WhatsApp, migracion normal, push o merge.

## Bloqueo separado: venta de los nuevos combos

El cierre esta entregado. Los nuevos combos NO estan listos para venderse: RecipeItem
solo relaciona insumos, no los productos directos de papas y bebidas. El ciclo actual
de reapertura reconstruye recetas vigentes y carece de debitos por linea vinculados a
la venta. No se introdujo un bundle mutable en Settings ni se duplicaron bebidas como insumos.

La propuesta de migracion aditiva 42 se describe en el runbook enlazado. Esta
propuesta NO es autorizacion y NO se creo ni aplico una migracion nueva.

## Revision local

- Caja y cierre: http://localhost:3301/cash
- Productos: http://localhost:3301/products
- POS: http://localhost:3301/pos

La revision de navegador sin credenciales comprobo carga/proteccion, no una sesion
manual del owner. Impresion fisica y WhatsApp quedan para la validacion final.
