# Fase 2 — Diagnóstico inicial de existencias históricas y plan de consolidación

**Fecha:** 22 de noviembre de 2026.
**Estado:** Fase 2 iniciada, **solo análisis de lectura**. No se ha conciliado todavía con producción ni cambiado saldos.

## Nueva regla de autoridad

Por decisión del propietario, el stock cero o elevado de DESARROLLO es **dato no autoritativo**: en el despliegue se consolidarán los cambios validados del esquema y reglas con los **SKUs, precios y existencias propios de la base de producción**. Esta auditoría no acepta copiar `currentStock`, `stockMin`, costos o precios ficticios de desarrollo sobre los valores productivos.

### Hallazgos históricos en desarrollo

- 19 insumos; 13 insumos legacy tienen stock positivo, **sin movimiento INITIAL** para su saldo de apertura y sin compras registradas.
- Ejemplos de saldos sin apertura trazable en desarrollo: Servilletas 209.958 (diferencia stock menos movimientos netos **210.000**), Carne anterior CARNE-100 199.934 (apertura implícita **200.018**), Tomate Milano 19.958 (**20.000**), Empaque CAJA-HAMB 1.937 (**2.000**), QUESO-LONJA 1.926 (**2.000**), Pan antiguo 126 (**200**). Son **indicadores de datos de prueba**, no cifras a trasladar o corregir a ciegas.
- Cinco insumos nuevos de combos (`INS-CARNE-HAMB-100G`, `INS-PAN-HAMB-1U`, `INS-CENTURION-CHEDDAR-2270G-160U`, `INS-TOCINETA-AHUMADA-40U`, `INS-PAPAS-GRAMO`) están a cero en desarrollo, **lo cual no los invalida**.
- El SKU directo antiguo inactivo `porción de papitas ` tiene 1000 unidades sin movimientos, no equivale a 1000 g ni se transfiere a `INS-PAPAS-GRAMO`.
- Movimientos: **206 SALE antiguos sin referenceId**, más **14 RETURN** con referencias; no reconstruir enlaces de ventas inventados.
- No hay `purchases` ni `purchase_items` en desarrollo, por lo que el origen físico de esos saldos no se puede inferir.
- Los 21 productos directos ahora activos no tienen stock en DESARROLLO, pero sí reglas de descuento verificadas y no deben desactivarse por ello.

## Estrategia para la futura integración con producción

1. **Respaldo verificable del origen productivo** justo antes de la migración y permiso específico para usarlo; mantener desarrollo y producción separados durante la preparación.
2. **Inventario de identidades**: comparar códigos, nombres, presentaciones, unidades, categorías, `kind`, referencias, recetas, bundles y versiones; categorizar en MATCH EXACTO, NUEVO SKU, LEGADO A CONSERVAR y REQUIERE DECISIÓN.
3. **Fuente de verdad**: para productos/insumos existentes, conservar el saldo y Kardex que efectivamente mantiene producción, salvo ajuste físico autorizado. Los datos ficticios de desarrollo **nunca** sobrescriben inventario, precios ni costos reales.
4. **Nuevos SKUs**: crear faltantes con equivalencias y recetas aprobadas, stock 0/pendiente en el destino hasta que se reconcilie físicamente o mediante compra/conversión auditada. No duplicar stock de SKU antiguo y nuevo.
5. **Mapeo prudente, sin equivalencias inventadas**: CARNE-100 vs INS-CARNE-HAMB-100G y PAN-HAMB vs INS-PAN-HAMB-1U son candidatos que requieren confirmar unidad/presentación; QUESO-LONJA **no** se presume Centurion. Las papas antiguas no se igualan a gramos automáticamente.
6. **Prueba de dry-run sobre CLON productivo**, nunca en producción: comprobar duplicados, FKs, movimientos, idempotencia, reversión, facturación, combos, caja, compras y reportes.
7. **Corte operativo autorizado** y validación postmigración: comparación de saldos SKU a SKU, ledger por ID, tarifas reales y primeras transacciones con evidencia. No perder historial de ventas o compras.

## Límites

- La base de producción **no ha sido inspeccionada ni modificada** en esta fase.
- No se pueden conocer sus existencias, precios, compras o SKUs solo desde la base de desarrollo.
- La Fase 2 no equivale a dar de baja insumos legacy ni realizar conteos físicos.
- La completitud de consumibles de cada receta corresponde a Fase 3, aunque debe documentarse como dependencia para migrar los productos preparados.

**Siguiente paso dentro de Fase 2**: preparar inventario de equivalencias SKU/unidad y reglas de fusión preservando el estado de producción, y ejecutar una comparación de solo lectura sobre copia autorizada cuando esté disponible. No aplicar migraciones a producción sin autorización explícita.
