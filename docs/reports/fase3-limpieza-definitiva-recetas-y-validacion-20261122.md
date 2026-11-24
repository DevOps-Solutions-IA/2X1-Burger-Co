# Fase 3 — Limpieza definitiva de recetas antiguas y validación de las nuevas

**Fecha:** 22 de noviembre de 2026. **Entorno autorizado:** desarrollo habitual `/home/wundah/inventario-local-integration`; URL `http://localhost:3301/login`. **Producción no se modificó**.

## Decisión y resultado

El propietario ordenó eliminar por completo las recetas antiguas incorrectas y dejar únicamente las nuevas. Tras respaldar y ensayar sobre un PostgreSQL aislado se **eliminaron físicamente los cinco registros antiguos de `recipes` y sus 33 `recipe_items` dependientes**. La eliminación afecta únicamente a esos registros de desarrollo; no a productos históricos ni a ventas/comandas.

**Resultado final de base:** 6 recetas activas, 0 recetas antiguas, 20 líneas de receta correctas. 38 productos y 19 insumos conservados; 17 ventas, 62 comandas y 220 movimientos de Kardex preservados. Migraciones: 42.

## Recetas nuevas conservadas

| Código | Contenido comprobado por unidad de venta |
|---|---|
| `CMB-UNO-ZERO400` | 1 carne100g + 1 pan + 1 cheddar + 1 tocineta + 120 g papas + 1 Coca-Cola Zero 400 ml como componente directo |
| `CMB-DOS-POR-UNO` | 2 carnes100g + 2 panes + 2 cheddar + 2 tocinetas |
| `CMB-DOBLE-TODO` | 2 carnes100g + 1 pan + 2 cheddar + 2 tocinetas |
| `CMB-MAXY-FAMILY` | 6 carnes100g + 6 panes + 6 cheddar + 6 tocinetas + 120 g papas totales + 1 Pepsi 1,5 L como componente directo |
| `PRD-ADICION-CARNE-100G` | 1 carne100g, sin descuento de stock propio |
| `PRD-PORCION-PAPAS-120G` | 120 g de `INS-PAPAS-GRAMO` |

Las seis recetas están activas y pertenecen a productos activos `PREPARED`. Las dos composiciones de bebida de combo siguen activas. Ninguna línea de receta vigente incluye tomate, lechuga, Batavia, cebolla, palillos, empaques, vasos, bolsas, servilletas o salsas de consumo variable, cumpliendo el criterio del propietario de **no calcular rodajas ni materiales imposibles de determinar por unidad**. Estos insumos siguen en Inventario para el control que el negocio decida llevar.

## Eliminación y protección de historial

- Las eliminaciones afectaron `DOBLE CARNE ` (7 líneas), `HAMB-2X1` (10), `HAMB-2X1💈` (7), `HAMBURGESA SAENCILLA` (4), `MAXY-FAMILY` (5).
- Todas las recetas estaban archivadas e inactivas, y sus SKUs históricos también estaban inactivos.
- Se comprobó que otras tablas de ventas y comandas no tienen FK directa a `recipes`; por tanto, las ventas conservan sus productos y movimientos. No se reconstruyeron consumos anteriores ni se modificó la lógica para reversar operaciones heredadas sin evidencia.
- **Respaldo PostgreSQL anterior a eliminación**: `/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-phase3-clean-recipes/development-before-delete.dump` (índice y SHA-256 verificados).
- **Composición original completa exportada**: `.../legacy-recipe-snapshots-development.json`, con ID, insumo, cantidad y merma de las 33 líneas, además del recuento de referencias históricas.
- Se dejaron **cinco eventos de auditoría DELETE**, cada uno con evidencia y hash del respaldo, sin borrar el AuditLog anterior.
- Ensayo previo en contenedor PostgreSQL aislado `2x1-phase3-clean-recipes-pg-20261122`, DB `phase3_clean_recipe_test` (localhost:55489): PASS, verificó preservación de stocks, Kardex, ventas, comandas, compras, dinero, productos e insumos.

## Limpieza de interfaz

`apps/web/src/app/(app)/recipes/page.tsx` ahora filtra el selector de recetas para mostrar **solo productos PREPARED activos**, y no los productos antiguos que quedaron inactivos y sin receta. Se comprobó `typecheck` y ESLint.

Se regeneró el manifiesto de desarrollo con migración 42 y se reconstruyeron las imágenes API/Web de desarrollo para actualizar la interfaz sin confundir versiones. No se tocó el esquema PostgreSQL. El acceso sigue siendo `http://localhost:3301/login`.

## Próximo tramo

El siguiente tramo debe abordar el **inventario y las conversiones de compra** de los SKUs nuevos sobre una copia, manteniendo los saldos ficticios de desarrollo separados de los saldos reales de producción. No hay que insertar valores de stock ficticios en la base productiva ni copiar precios de desarrollo sobre ella.

**Nota:** la depuración aquí terminada no significa que el despliegue a producción esté autorizado.

## Cierre de QA y despliegue

- API y Web recompiladas con un mismo manifiesto de desarrollo `0.1.0-8f28be2db3f9-1795359687`, con 42 migraciones.
- Verificación de Web `/login` (200), `/version` (42 migraciones) y API proxied `/api/health/ready` (READY) PASS.
- Filtros del selector `PREPARED && isActive`: quedan solo seis productos actuales; compila y pasa ESLint.
- Contenedor PostgreSQL original conservó su ID; solo se recrearon los servicios API y Web.
- Auditoría SQL: 6 recetas, 6 activas, 20 líneas, **0 recetas inválidas**, **0 consumibles variables** en recetas vigentes, 2 composiciones de bebidas activas y 5 auditorías DELETE.
- Prueba de compra en clon, inicio de Fase 4: 1 bloque cheddar `BLOQUE160` acreditó 160 tajadas; 2 paquetes tocineta `PACK40` acreditaron 80 tiras; 3 Coca-Cola Zero y 4 Pepsi ingresaron por SKU directo, con **4 movimientos vinculados** a compra. Ninguna de esas compras de ensayo se hizo en desarrollo ni producción.
