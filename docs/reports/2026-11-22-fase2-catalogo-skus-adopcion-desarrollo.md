# Fase 2 — Adopción técnica del catálogo comercial definitivo (2026-11-22)

## Alcance y autorización

Fuente definitiva aprobada: `catalogo_productos_final(1).pdf`, catalogado sin modificación de nombres ni precios en `docs/catalogo/catalogo-comercial-final-aprobado.json`. Se asignó SKU comercial **a cada una de las 96 referencias** en `docs/catalogo/catalogo-skus-aprobados.json` (68 activas, 28 inactivas). Las cinco exclusiones y tres referencias de stock compartido no se convierten en productos adicionales.

**Destino realmente actualizado:** PostgreSQL local de desarrollo `inventory_local_kds_clean_test`, Docker `2x1-local-integrated-postgres-1` expuesto únicamente por `127.0.0.1:55451`. La API local tiene configurada esta misma base; el despliegue de Web desde la rama del PR será posterior a CI. La segunda base `inventory_local_integrated_test` contiene 26 registros históricos y 8 comandas activas: **no se modificó**. No se tocó `main`, ninguna base externa ni producción.

## Copia de seguridad y simulación

- Antes de modificar, respaldo de PostgreSQL en formato `pg_dump -Fc` con acceso `0600` y directorio privado `0700`, fuera de Git, más verificación de `pg_restore --list`.
- Archivo: `/home/wundah/.local/share/2x1-backups/inventory_local_kds_clean_test-before-approved-catalog-20261122.dump`.
- SHA-256: `028e251a1b58d57068714933f3770ce467f03e9a02d6530c75da2c15fde7c45a`.
- Restauración en contenedor PostgreSQL 16 efímero con base `inventory_catalog_phase2_test`; 42 migraciones preexistentes en estado correcto, ensayo aprobado y contenedor eliminado.
- El procedimiento está protegido contra producción: base de datos local explícitamente permitida, comprobación del respaldo y autorización, y transacción con lock. Repetición idempotente validada sin nuevas escrituras.

## Resultado comprobado en ensayo y desarrollo

| Métrica | Antes | Después |
|---|---:|---:|
| Productos totales técnicos | 38 | 134 |
| SKU comerciales definitivos | 0 | 96 |
| Productos activos | 27 | 68 |
| Productos históricos preservados, ahora inactivos | 38 (11 ya inactivos) | 38 |
| Insumos registrados | 19 | 19 |
| Recetas totales | 6 | 9 |
| Movimientos de inventario | 220 | 271 |
| Movimientos iniciales nuevos auditados | 0 | 51 |

Los 134 registros técnicos son **96 del catálogo definitivo + 38 históricos conservados**. Solo 68 de los 96 del catálogo comercial quedan activos. Ninguna venta ni relación histórica se reescribe y los saldos de los productos históricos no se trasladan artificialmente a los nuevos SKU.

- Los **71 productos directos** almacenan en `currentStock` la cifra documentada únicamente cuando es explícita. El resto conserva cero precautorio, con el estado `shared`, `unassigned` o `not_recorded` preservado sin atribuir saldos.
- Los **25 preparados** mantienen `currentStock=0` y `trackStock=false`; su cifra comercial del PDF se conserva en el manifiesto y descripción, no se hace pasar por stock físico independiente de la receta.
- Tres preparados copiaron ingredientes y cantidades existentes con equivalencia identificada: `Hamburguesa 2x1`, `Adición de Carne` y `Porción de Papas a la Francesa`.
- Las **22 recetas restantes** requieren fórmula/composición aprobada, detalladas en `docs/catalogo/recetas-pendientes-fase2.md`. El validador transaccional de ventas rechaza preparados sin receta activa completa; no inventar insumos para desbloquearlos.
- Se corrigió la visualización de nombres: para los SKU comerciales nuevos la Web muestra **el nombre exacto aprobado**, no alias antiguos (`DOBLE TODO`, `COMBO 2X1`, etc.).
- Se agregaron Postobón y Hit como marcas visibles en el catálogo Web; cantidades documentales de preparados separadas de existencias por receta.

## Validaciones

- `infra/catalogo/verify-approved-catalog.mjs` contra la base de desarrollo: **PASS**, 96 SKU comprobados uno por uno (nombre, precio, categoría, marca, estado, tipo, stock directo, estado de stock documental, identidad y receta).
- Repetición de `apply-approved-catalog.mjs`: **sin cambios ni duplicados**.
- Node: 8 pruebas de integridad y aislamiento comercial y 13 pruebas de nombres/orden POS: **PASS**.
- TypeScript Web y ESLint de archivos modificados: **PASS**.
- La candidata incorpora una nueva puerta de CI para probar generación determinista de SKU, integridad contra PDF, exclusiones y prohibición de bases productivas.

## Cierre y límites

**Subfase de SKU y catálogo comercial: FINALIZADA en desarrollo.** No equivale a certificación final de disponibilidad, recetas ni producción: **22 preparados tienen fórmula pendiente**, y el despliegue de esta rama de interfaz/CI en una candidata inmutable aún requiere las fases 3–7. Mantener **NO-GO para `main` y producción** hasta CI integral, conciliación productiva y aprobación humana.
