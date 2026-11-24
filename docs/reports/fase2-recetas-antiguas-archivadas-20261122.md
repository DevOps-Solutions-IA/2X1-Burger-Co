# Fase 2 — Recetas antiguas retiradas del uso operativo

**22 de noviembre de 2026 · desarrollo habitual, NO producción.**

## Decisión del propietario

Los vegetales por rodaja/hoja, palillos, empaques, bolsas, servilletas y salsas no tienen una cantidad fiable por venta. El propietario solicitó expresamente modificar o eliminar las recetas antiguas y evitar complicar el motor de inventario.

Por tanto, se adoptó el enfoque **mínimo y reversible**:

- Las seis recetas nuevas permanecen activas. Ya contienen únicamente cantidades confirmadas de carnes, panes, cheddar, tocineta, papas y bebidas de los combos.
- Las **cinco recetas históricas** de SKUs inactivos quedaron **archivadas (`isActive=false`)**, con cinco eventos de auditoría.
- **No se borraron** las fichas, las 33 líneas históricas de receta, productos, movimientos, compras, comandas o ventas. Cuatro de esas recetas poseen referencias históricas y el servicio impide su eliminación permanente.
- **No se han cambiado** existencias de tomate, lechuga, Batavia, cebolla, palillos, empaques, bolsas, servilletas, salsas o vasos, ni sus precios y costos.
- La alternativa experimental de añadir una columna `autoDeductOnSale` y una migración número 43 se desarrolló y probó **únicamente en clon aislado**; **NO** se aplicó al sistema de desarrollo habitual, porque archivar las recetas antiguas satisface el objetivo sin más complejidad. La instalación habitual se mantiene en 42 migraciones.

## Relación de recetas archivadas

| SKU anterior | Líneas conservadas | Líneas de venta históricas | Líneas de comandas históricas |
|---|---:|---:|---:|
| `DOBLE CARNE ` | 7 | 0 | 4 |
| `HAMB-2X1` | 10 | 9 | 41 |
| `HAMB-2X1💈` | 7 | 12 | 30 |
| `HAMBURGESA SAENCILLA` | 4 | 8 | 17 |
| `MAXY-FAMILY` | 5 | 0 | 0 |

La suma de relaciones históricas no representa ventas únicas: son referencias de líneas a los SKUs antiguos, que pueden repetirse entre documentos.

## Recetas nuevas activas

1. `CMB-UNO-ZERO400`: carne, pan, cheddar, tocineta, **120 g papas**, **Coca-Cola Zero 400 ml**.
2. `CMB-DOS-POR-UNO`: dos carnes, dos panes, dos cheddar, dos tocinetas.
3. `CMB-DOBLE-TODO`: dos carnes, un pan, dos cheddar, dos tocinetas.
4. `CMB-MAXY-FAMILY`: seis carnes, seis panes, seis cheddar, seis tocinetas, **120 g papas totales**, **una Pepsi 1,5 L**.
5. `PRD-ADICION-CARNE-100G`: una carne 100 g.
6. `PRD-PORCION-PAPAS-120G`: 120 g de papas.

Ninguna receta moderna contiene insumos variables de la lista antigua (tomates, lechugas, palillos, empaques, servilletas y salsas); por ello **no producen descuentos automáticos de esos insumos**. Estos continúan en Insumos para control administrativo y compras, sin ajustes de saldo en esta fase.

## Verificación y seguridad

- Backup reciente restaurable `/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-phase2-legacy-recipes-archive/development-before-archive.dump`, comprobado con `pg_restore -l` y SHA-256.
- Ensayo previo en base PostgreSQL aislada `phase2_legacy_archive_test` sobre clon del desarrollo original: **PASS**. Guardas de SKU, estado previo, receta única y bloqueo por filas de producto; conservación de todas las existencias y conteos.
- Script aplicado solamente a la base local de desarrollo `inventory_local_kds_clean_test`: `infra/testing/phase2-archive-legacy-recipes.ts`, con lista cerrada de cinco códigos y un único transaction/audit.
- Recuento final: 11 recetas en total; **6 activas y 5 inactivas**; 53 líneas de receta conservadas; 17 ventas; 62 comandas; 220 movimientos; 42 migraciones.
- Producción, integraciones externas, cajas, precios, compras, existencias y contenedores no modificados.

## Punto importante para la Fase 2

No equivale a reconciliar las existencias reales con producción: **la base de producción no ha sido consultada ni modificada**. La política acordada sigue siendo conservar los saldos y precios reales de producción cuando se autorice una consolidación separada; el stock ficticio de desarrollo no será la fuente de verdad.

**Acción visual del propietario:** entrar en `http://localhost:3301/login` y abrir **Recetas**. Los nuevos combos y adiciones deben seguir activos y las recetas correspondientes a SKUs antiguos deben aparecer inactivas. No se necesita comprar ni ajustar stock ficticio para validar esta depuración.
