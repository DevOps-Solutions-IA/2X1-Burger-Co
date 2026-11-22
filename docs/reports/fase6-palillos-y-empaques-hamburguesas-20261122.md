# Fase 6 — Palillos por hamburguesa y empaques para llevar/domicilio

**22 de noviembre de 2026. Estado: integrada a desarrollo habitual y validada en PostgreSQL aislado.**

Proyecto: `/home/wundah/inventario-local-integration`
Web habitual: `http://localhost:3301/login`
Base habitual: `inventory_local_kds_clean_test` (PostgreSQL Docker de desarrollo, NO producción).

## Reglas aprobadas por el propietario

- **Palillos:** exactamente **1 palillo por hamburguesa armada**, siempre: MESA, MOSTRADOR, PARA_LLEVAR y DOMICILIO. Una hamburguesa de doble carne es una hamburguesa; un combo de varias hamburguesas descuenta un palillo por cada una.
- **Empaque individual de hamburguesa:** exactamente **1 empaque por hamburguesa**, **solo** PARA_LLEVAR y DOMICILIO. No se descuenta para MESA ni MOSTRADOR.
- Los adicionales independientes de carne, papas y bebidas no se cuentan como hamburguesas adicionales. Se usa la cantidad **de panes de hamburguesa** por receta vigente para determinar cuántas hamburguesas completas salen; no se usa el número de carnes, ni el número de combos.
- Si los palillos no alcanzan, ninguna venta de hamburguesa puede cobrar sin stock. Si no alcanzan empaques, se bloquea solo PARA_LLEVAR/DOMICILIO (con validación para MESA/MOSTRADOR independiente). La verificación de disponibilidad es orientativa; el cobro vuelve a comprobar con bloqueos de filas en PostgreSQL, evitando saldos negativos y operaciones parciales.
- La reversión de ventas utiliza evidencia inmutable del consumo original, incluyendo palillos y empaques, y la reapertura no debe duplicar restituciones.

## Insumos históricos reutilizados, sin duplicados

Antes de iniciar, la base habitual **ya contenía** los siguientes insumos activos, con existencias y Kardex históricos:

| Código conservado | Insumo | Existencia histórica en desarrollo | Presentación compra | Factor |
|---|---|---:|---|---:|
| `PALILLOS ` (tiene espacio final) | Palillos para hamburguesa — unidad | **68 unidades** | `PACK100` | **100** |
| `PALILLOS ` (mismo código) | Palillos para hamburguesa — unidad | Sin cambio | `CAJA1000` | **1.000** |
| `CAJA-HAMB` | Empaque hamburguesa para llevar — unidad | **1.937 unidades** | `PACK100` | **100** |

Los nombres y descripciones se actualizaron con auditoría; **NO se cambió ningún SKU histórico**, unidad, saldo, precio, costo o movimiento. La base continúa con **19 insumos** y **220 movimientos antiguos**. El script reutiliza `PALILLOS ` y `CAJA-HAMB` deliberadamente para no duplicar partidas ni romper la futura conciliación con producción. Los valores 68 y 1.937 pertenecen al **desarrollo**, NO constituyen conteos reales de producción.

**Equivalencias de compra verificadas**: palillos paquete100, palillos caja1000, empaque paquete100. Se registran como `ingredient_package_conversions`; las compras aumentan existencias en unidades individuales y registran un movimiento de Kardex por línea.

La base no necesitó migración de esquema: **42 migraciones antes y después**. Sí se aplicó la migración **de datos y comportamiento** de la Fase 6 mediante `infra/testing/phase6-register-burger-consumables.ts` bajo modo `authorized-development`, con verificación de identidad de base, ausencia de caja/comandas activas, requisitos de unicidad y sin sobrescritura de stocks. No repetir el script sobre base ya migrada.

## Regla por receta vigente

| Producto | Hamburguesas por unidad de venta | Palillos por venta (todos los canales) | Empaques por venta para llevar/domicilio |
|---|---:|---:|---:|
| `CMB-UNO-ZERO400` | 1 | 1 | 1 |
| `CMB-DOS-POR-UNO` | 2 | 2 | 2 |
| `CMB-DOBLE-TODO` (doble carne y un pan) | 1 | 1 | 1 |
| `CMB-MAXY-FAMILY` | 6 | 6 | 6 |
| `PRD-ADICION-CARNE-100G` | 0 | 0 | 0 |
| `PRD-PORCION-PAPAS-120G` | 0 | 0 | 0 |

Un pedido MESA/MOSTRADOR no consume empaques. Una bebida directa tampoco consume palillos/empaques.

## Integración operativa

Se actualizó el motor de inventario, el cierre de ventas, la disponibilidad POS, la interfaz POS y la validación de disponibilidad que usa SOFIA:

- `apps/api/src/modules/inventory/burger-consumables.ts` contiene las reglas centralizadas de consumo según pan de receta y canal.
- `apps/api/src/modules/sales/sale-stock-evidence.ts` bloquea recursos antes del cobro y registra los consumos en el Kardex/debitos inmutables que también se usan para devoluciones.
- `apps/api/src/modules/sales/sales.service.ts` transfiere el canal efectivo de venta a bloqueos y consumos.
- `apps/api/src/modules/inventory/product-availability.adapter.ts`, `apps/api/src/application/catalog-availability.controller.ts`, contratos de disponibilidad y `apps/web/src/app/(app)/pos/page.tsx` verifican los consumibles según el canal elegido; cambia la disponibilidad al elegir MESA vs PARA_LLEVAR vs DOMICILIO.
- `apps/api/src/modules/sofia/catalog/sofia-commercial-catalog.service.ts` verifica conservadoramente pedidos DOMICILIO antes de ofrecer disponibilidad comercial. No se activó el envío real de mensajes o cobros.
- Compras e Inventario continúan usando las rutas existentes de insumos y presentaciones; no se crea un SKU de producto preparado para palillos o empaques.

## Pruebas en base PostgreSQL desechable

Código aislado `/home/wundah/inventario-phase6-isolated-20261122`, Postgres `phase6_integration_test`, puerto 55487. Se restauró desde backup del desarrollo habitual. La primera estrategia de crear SKUs nuevos fue **descartada** al detectar los dos SKUs históricos; la base clonada se restauró a su estado inicial y se validó de nuevo reutilizando los registros reales.

1. **Migración ensayada**: dos insumos históricos reutilizados con mismos saldos y 220 movimientos; tres presentaciones verificadas, cero insumos duplicados.
2. **Compra ficticia de 10 líneas**, todo únicamente en el clon: 1 paquete de 100 palillos + 1 caja de 1.000 (total **1.100 entradas**), 2 paquetes de 100 empaques (total **200 entradas**) más insumos de receta y bebidas, creando diez movimientos PURCHASE vinculados.
3. **Mesa**: Combo 2×1 + Doble Todo descuenta 3 palillos y **0 empaques**.
4. **Stock agotado del empaque**: venta para llevar bloqueada sin movimiento parcial; la venta de mesa conserva disponibilidad.
5. **Para llevar**: Maxy Family + Combo 1 + adición carne + papas extra consume **7 palillos y 7 empaques** (ningún extra ficticio por carnes/papas).
6. **Conversión/reapertura/reventa**: reversión de palillos/empaques por evidencia, sin duplicar restituciones; al convertirse a COUNTER ya no consume empaque; caja final con diferencia **$0**.
7. **Domicilio real por flujo de comanda** en otra caja **solo clonada**: Maxy Family descontó exactamente **6 palillos y 6 empaques**; reapertura restituyó ambas cantidades; el nuevo cobro descontó exactamente una vez y la caja cerró con diferencia **$0**.
8. **Regresiones**: **22 suites / 222 tests PASSED**, incluyendo disponibilidad POS, caja, ventas, cocina, devoluciones, reportes, compras, SOFIA y reglas unitarias específicas de los consumibles.
9. **Compilación y lint**: API/Web `typecheck` y ESLint PASS en copia y desarrollo habitual. La versión empaquetada se probó en canary aislado con API READY, 42 migraciones, controles de autenticación y Web/Proxy funcional.

Logs: `.phase6-runtime/phase6-e2e-reuse.log`, `.phase6-runtime/regression-after-legacy-reuse.log` y ejecución directa de `run-delivery-tests.sh` sobre el PostgreSQL aislado.

## Seguridad, backup e instalación

- Backup restaurable **anterior a Fase 6**: `/home/wundah/inventario-phase6-isolated-20261122/.phase6-runtime/dev-before-phase6.dump`, `pg_restore -l` y SHA-256 verificados.
- Copia del estado Git anterior en `.phase6-runtime/worktree-before.patch`, sin reemplazar las cerca de 195 modificaciones previas del repositorio.
- Parche unificado: `/home/wundah/inventario-phase6-isolated-20261122/docs/reports/phase6-burger-picks-and-takeaway-packaging-20261122.patch` (12 archivos), validado con `git apply --check` antes de integrar.
- **Desarrollo habitual actualizado** con las tres equivalencias y descripciones; sin compras, ventas, movimientos, ajustes ni conteos ficticios. API/Web reconstruidos con un único manifiesto de desarrollo y 42 migraciones. PostgreSQL no se reinició ni se recreó.
- Producción, precios/costos reales, WhatsApp, SOFIA autoenvíos y pagos externos no fueron modificados/habilitados.

**Pendiente separado para producción:** consolidar contra los SKUs existentes y saldos reales de producción y validar existencia física, sin copiar las cifras de desarrollo.
