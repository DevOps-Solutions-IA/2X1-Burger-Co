# Ajuste definitivo: papas por porciones, no por gramos

**23 de noviembre de 2026 — desarrollo local Web 3301, PostgreSQL `inventory_local_kds_clean_test`.**

## Regla aprobada por el propietario

Una porción vendida equivale a **120 g de papas** físicamente, pero el **inventario se lleva en unidades de porción**. Si hay 15 porciones, el inventario marca 15; una venta descuenta 1 y dos ventas descuentan 2. No es un combo, no requiere componentes de combo y no crea un segundo producto comercial.

El producto es `ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011`, `PREPARED`, con receta activa de rendimiento 1. El único insumo que consume es `INS-PAPA-FRANCESA-PORCION`, unidad `unit`, cantidad **1 por venta**, merma 0 %. La etiqueta explica el peso comercial **120 g**.

## Migración auditada y sin stock ficticio

La base tenía 100 **gramos** registrados por un ajuste anterior, no 100 porciones. Antes del cambio se creó respaldo PostgreSQL privado: `/home/wundah/.local/share/2x1-backups/inventory_local_kds_clean_test-before-potato-portions-20261123.dump`. Se validó la integridad del respaldo y se restauró en un clon aislado.

La conversión `infra/catalogo/migrate-potato-portions-unit.sql` conserva el movimiento original de 100 g y añade su contrapartida -100 g **antes** del cambio de unidad; registra ambas operaciones en auditoría, deja el saldo inicial en **0 porciones**, migra la unidad de `gram` a `unit` y cambia la cantidad de receta de 120 a 1. No crea ni modifica ventas. La referencia histórica de papa cruda eliminada no reaparece.

Si el responsable dispone realmente de 10 o 15 porciones, debe registrar el **conteo físico** de 10 o 15 unidades en Inventario. No convertir el valor histórico de 100 g en unidades.

## Pruebas y alcance

- Ensayo PostgreSQL aislado y doble ejecución SQL: aprobado e idempotente.
- Integración autenticada: **4/4**. Con 0 porciones venta bloqueada. Ajuste sintético de **15 porciones exclusivamente en clon**; venta de 2 descuenta 2, deja 13 y reversión recupera exactamente 2 una sola vez.
- Misma conversión aplicada en la base local de desarrollo y verificación SQL de la unidad, una sola línea de receta y ausencia del insumo antiguo.
- Web 3301: mantiene un solo artículo comercial de papas; selector de acompañamientos sigue filtrando únicamente los productos directos vigentes, y su texto explica porciones, no gramos.
- API, PostgreSQL, WhatsApp y SOFIA no se reinician ni activan.

**Nota de alcance:** el verificador general del catálogo detectó cambios concurrentes en metadatos de cinco productos distintos de las papas. No fueron revertidos ni atribuidos a esta conversión; deben reconciliarse separadamente con los precios y el catálogo aprobado.
