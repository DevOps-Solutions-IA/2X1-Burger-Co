# Fase 1 — Validación de descuentos de todos los productos activos

**Fecha:** 22 de noviembre de 2026.
**Entorno:** desarrollo habitual /home/wundah/inventario-local-integration (no producción).
**Estatus:** motor de descuento de catálogo **APROBADO** para los 27 productos activos. La revisión del contenido completo de recetas queda planificada para la Fase 3.

## Corrección del criterio de depuración

El propietario aclaró que el stock cero en desarrollo **no implica que el SKU deba estar inactivo**: cuando se despliegue a producción habrá que consolidar el código/esquema del entorno de desarrollo con **los productos y existencias reales de producción**. La ausencia de stock en esta base ficticia no debe usarse como motivo para borrar, suspender o declarar inválido un producto.

Se **revirtieron las 19 desactivaciones** realizadas únicamente por stock cero, mediante la transacción auditada de `infra/testing/phase1-reinstate-direct-products.ts`; se verificaron previamente en una base clonada. Se generaron 19 eventos de auditoría de la reversión. Se mantuvieron inactivos los cuatro productos de inventario directo previamente archivados por otros motivos: `ADICIÓN DE CARNE `, `PAPA FRANCESA`, `PEPSI` y `porción de papitas `. Sus sustitutos oficiales nuevos están activos.

Estado ahora: **38 productos totales, 27 activos = 21 DIRECT_STOCK + 6 PREPARED, 11 inactivos**. Ningún precio, stock, movimiento, costo o producto se eliminó ni se modificó al deshacer estas desactivaciones; 17 ventas, 62 comandas y 220 movimientos históricos conservados.

### Prueba sobre PostgreSQL clonado, simulación con rollback

En `phase1_catalog_undo_test` (puerto local 55492), para **cada uno de los 27 productos activos**:
1. Se verificó que **con stock cero** el motor de consumo rechaza la operación y no inventa una entrada.
2. Se simuló stock positivo únicamente dentro de una transacción descartable. `prelockSaleCartResources` bloqueó la unión de recursos, `consumeSaleItemStock` descontó el recurso real, creó movimientos de salida `SALE` con el saldo correcto, y cada cantidad coincidió con la receta y/o bundle activo.
3. Se **forzó ROLLBACK** de cada simulación, comprobando que quedaron iguales todos los stocks, ventas, evidencias y movimientos históricos del clon.

**Resultado: 27/27 PASS en ambos escenarios (0 stock / 1 unidad consumida con stock ficticio transaccional)**. Son pruebas del motor de descuentos bajo transacciones reales con PostgreSQL; no equivalen a 27 cobros completos por POS ni sustituyen la verificación de recetas completas.

## Matriz de consumo comprobada

| SKU | Tipo | Consumo por unidad | Movimientos de consumo por unidad |
|---|---|---|---:|
| Los 19 códigos de aguas/bebidas reactivados | DIRECT_STOCK | 1 unidad del **mismo SKU** | 1 |
| `PRD-COCA-ZERO-400ML` | DIRECT_STOCK | 1 Coca-Cola Zero de 400 ml | 1 |
| `PRD-PEPSI-1500ML` | DIRECT_STOCK | 1 Pepsi de 1,5 L | 1 |
| `CMB-UNO-ZERO400` | PREPARED | 1 carne100g + 1 pan + 1 cheddar + 1 tocineta + **120 g papas** + **1 Coca-Cola Zero 400 ml** | 6 |
| `CMB-DOS-POR-UNO` | PREPARED | 2 carnes100g + 2 panes + 2 cheddar + 2 tocinetas | 4 |
| `CMB-DOBLE-TODO` | PREPARED | 2 carnes100g + 1 pan + 2 cheddar + 2 tocinetas | 4 |
| `CMB-MAXY-FAMILY` | PREPARED | **6 carnes, 6 panes, 6 cheddar, 6 tocinetas + 120 g papas para todo el combo + 1 Pepsi 1,5 L** | 6 |
| `PRD-ADICION-CARNE-100G` | PREPARED | 1 carne 100g; no stock propio duplicado | 1 |
| `PRD-PORCION-PAPAS-120G` | PREPARED | 120 g del ingrediente `INS-PAPAS-GRAMO` | 1 |

Las dos bebidas de combo también pueden venderse directamente; el motor las descuenta una unidad por botella. El sistema impide saldos negativos en la venta y bloquea los recursos compartidos antes del consumo. `SalesService` registra la venta, líneas, movimientos y `sale_inventory_debits` dentro de la misma transacción; verificado por inspección de código de `sales.service.ts` y prueba del motor.

**Advertencia sobre completitud de recetas:** vegetales, empaques, bolsas, servilletas y salsas siguen pendientes de incorporar y validar en la Fase 3. La prueba aquí es de correspondencia exacta entre motor y recetas **actuales**, no de certificación gastronómica de cada receta.

### QA

- 27 productos probados con stock cero y stock transaccional de prueba; todos PASS, sin efectos persistentes en clon.
- Tests de catálogo, auditoría y Kardex: **37/37 PASS** en 3 suites.
- API/Web TypeScript `typecheck` PASS.
- ESLint de scripts PASS (advertencia de configuración no bloqueante de Pages directory no encontrada, sin errores de lint).
- Versiones Docker y BD habitual mantuvieron la migración 42, sin despliegue de código para esta reversión de catálogo.
- Backups guardados en `/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-phase1-catalog-restore/`: `dev-before-restore.dump`, `sha256.txt`, logs de test.
- `infra/testing/phase1-all-active-product-debits.ts` y `infra/testing/phase1-reinstate-direct-products.ts` rechazan bases distintas de la clonación explícita y del desarrollo habitual autorizado.
- **Producción no modificada.**

**Veredicto:** Fase 1 aprobada en cuanto a lógica de descuento, se puede comenzar Fase 2 de conciliación/mapeo sin exigencia de stock físico en desarrollo.
