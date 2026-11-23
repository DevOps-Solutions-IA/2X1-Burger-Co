# Cierre de depuración de Productos, Insumos, Inventario y POS — base de desarrollo 3301

**Fecha:** 22 de noviembre de 2026 (zona America/Bogota).
**Único entorno autorizado:** Docker local `2x1-local-integrated`, Web 127.0.0.1:3301, API 127.0.0.1:4300 y PostgreSQL `inventory_local_kds_clean_test`.
**Rama:** `integration/preprod-unified-20261122`; no cambios en `main` ni en producción.

## Prioridad y autoridad del catálogo

El documento `catalogo_productos_final(1).pdf` y la transcripción de **96 referencias** (68 activas, 28 inactivas) se conservan intactos como **fuente original auditada**. La instrucción posterior del propietario exige eliminar redundancias, de modo que el catálogo **operativo** queda con **89 referencias comerciales únicas**: **68 activas y 21 inactivas**.

Se eliminaron siete referencias comerciales inactivas que duplicaban exactamente nombres de productos activos; se conservaron sus respectivos SKU canónicos:

| Producto | SKU eliminado | SKU único conservado |
|---|---|---|
| Bretaña | `GRE-BRETANA-077` | `GAS-BRETANA-034` |
| Quatro – 400 ml | `GRE-QUATRO-400-ML-078` | `QUA-QUATRO-400-ML-019` |
| Naranja Postobón – 1,5 L | `GRE-NARANJA-POSTOBON-1-5-L-080` | `P15-NARANJA-POSTOBON-1-5-L-027` |
| Powerade Rojo | `JBE-POWERADE-ROJO-083` | `HID-POWERADE-ROJO-061` |
| Jugo Hit | `JBE-JUGO-HIT-084` | `JEN-JUGO-HIT-055` |
| Gatorade | `JBE-GATORADE-086` | `HID-GATORADE-059` |
| Cerveza Budweiser | `CRF-CERVEZA-BUDWEISER-094` | `CER-CERVEZA-BUDWEISER-067` |

**No son duplicados** las bebidas de diferente tamaño, sabores o presentaciones: 400 ml, 1 L, 1,5 L, 3 L, versiones Zero, agua/leche, etc.

## Depuración histórica sin corrupción referencial

Se borraron **24 productos antiguos de desarrollo sin ventas, comandas, recetas, bundles, compras ni recuentos asociados**, junto con **5 movimientos iniciales vinculados a productos comerciales duplicados inactivos**, sin mezclar sus cantidades con el inventario de referencias activas.

Otros **14 productos históricos inactivos** quedaron registrados en base de datos porque están referenciados por **17 ventas, 29 líneas de venta, 63 comandas y 101 líneas de comanda**, o por recetas y componentes históricos. No se cambiaron referencias de ventas anteriores ni se borraron sus datos. La Web de Productos **no ofrece estos históricos en el catálogo comercial**, y POS e Inventario solamente muestran los productos activos. Dos coincidencias de nombres permanecen exclusivamente en estos registros internos protegidos; ninguno crea un segundo artículo vendible.

## Verificación antes/después

| Contrato | Antes | Después |
|---|---:|---:|
| Registros de productos en PostgreSQL | 134 | **103** |
| Referencias comerciales únicas | 96 | **89** |
| Productos activos en POS | 68 | **68** |
| Referencias comerciales inactivas | 28 | **21** |
| Históricos con referencias, no vendibles | 38 | **14** |
| Duplicados de nombre entre activos | 0 | **0** |
| Insumos conservados tras limpieza anterior | 6 | **6** |
| Recetas registradas (activas) | 13 (9) | **13 (9)** |
| Ventas y comandas | 17 y 63 | **17 y 63** |
| Movimientos de inventario | 97 | **92** |

El respaldo `pg_dump -Fc` está guardado fuera de Git en `/home/wundah/.local/share/2x1-backups/inventory_local_kds_clean_test-before-products-dedup-20261122.dump`, con permisos 0600 y SHA-256 `60c7c96ef3320e7e1bd8c4651d612b9bac9e21733440826386fe0031f605fbc5`. Se validó con `pg_restore --list` y se restauró en PostgreSQL 16 efímero para probar la operación antes de aplicarla.

El procedimiento de código es `infra/catalogo/deduplicate-development-products.mjs`. Requiere modalidad explícita, base local permitida, integridad del respaldo, conteos/identidades exactas, control de FKs, bloqueo transaccional e idempotencia. Resultado: **31 eliminaciones**, una entrada de auditoría y segunda ejecución sin cambios.

La verificación `infra/catalogo/verify-approved-catalog.mjs` comprueba los 89 SKU presentes contra los 96 del documento, incluidos los 7 excluidos por la instrucción posterior. El recorrido E2E sobre una **copia** del estado depurado aprobó **5/5**, incluyendo descuentos y reversiones de inventario, cocina y POS.

## Alcance visual

- **Productos:** pantalla del único sistema del puerto 3301; se muestran artículos comerciales únicos, activos o inactivos, y ya no se ofrece seleccionar los productos históricos con transacciones.
- **Punto de venta:** solamente 68 productos activos, sin duplicados de nombre; SKU, cantidades y precios aprobados conservados.
- **Inventario:** 45 artículos de stock directo activos más 6 insumos activos; sin sumar existencias de duplicados inactivos.
- **Insumos y recetas:** seis insumos de la limpieza aprobada. No recrear los trece eliminados ni fórmulas pendientes; las recetas incompletas permanecen no vendibles.

## Prohibiciones y pendientes

No se modificó SOFIA, WhatsApp, `main` ni producción. No se forzaron referencias históricas a un SKU nuevo, no se mezclaron cantidades de presentaciones distintas y no se fabricó stock. Los preparados **sin receta válida** y los componentes de papas expresamente retirados siguen requiriendo definición comercial antes de habilitar su venta. Este cierre **no autoriza** todavía el despliegue de producción.
