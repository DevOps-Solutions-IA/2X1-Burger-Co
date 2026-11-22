# Integración aprobada en desarrollo habitual — 22/11/2026

## Dictamen

**APROBADA TÉCNICAMENTE EN EL DESARROLLO HABITUAL. No es un despliegue de producción.**

El propietario autorizó cancelar/cerrar las comandas y caja históricas de PRUEBA del entorno habitual, y adoptar los SKUs y las Fases 1–3 ya validadas. Se ejecutó solo sobre:

- Código: `/home/wundah/inventario-local-integration`
- Base habitual: `inventory_local_kds_clean_test`, contenedor `2x1-local-integrated-postgres-1`, puerto 127.0.0.1:55451
- API habitual: `2x1-local-integrated-api-1`, puerto 4300
- Web habitual: `2x1-local-integrated-web-1`, **http://localhost:3301/login**
- Rama original: `fix/delivery-jamundi-address-discovery-20261108`, HEAD `8f28be2`, con 171 modificaciones rastreadas previas que se conservaron.

**No se modificó producción ni otra base de datos**, ni se habilitaron envíos WhatsApp, pagos externos ni respuestas automáticas de SOFIA.

## Respaldo verificado y recuperación

Directorio privado (permisos restringidos):

`/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-phase4-approved`

Contiene:
- `original-code-before-integration.tar.gz` (4.136.982 bytes), código previo y metadatos Git excepto objetos Git y dependencias pesadas.
- `development-db-before-integration.dump` (1.186.710 bytes), pg_dump en formato custom de la base habitual antes de las modificaciones; índice validado con `pg_restore -l`.
- `development-db-after-migration-before-new-catalog.dump`, punto de control después de cancelar las comandas, cerrar técnicamente caja y migrar, antes de los nuevos SKUs.
- `tracked-preexisting-changes.patch`, `git-status-before.txt`, `git-head-before.txt`, `sha256sum.txt` (checksums verificados).
- `app-env-before-images.env` y `release-manifest-before-integration.json`; identificadores previos de imágenes API/Web para recuperación controlada.
- Bitácoras de construcción de imágenes API y Web, y Dockerfiles adaptados **solo para desarrollo** (omiten normalización costosa de marcas de tiempo, no la lógica ejecutable).

El despliegue se hizo con imágenes Docker inmutables fijadas por `sha256` en el fichero protegido `app.env`. No se recreó el contenedor PostgreSQL.

## Resolución auditada de bloqueos de prueba

- `MOSTRADOR-059`, estado anterior SERVED → CANCELLED.
- `MOSTRADOR-062`, estado anterior OPEN → CANCELLED.
- Ambas actualizaciones mediante `OrdersService.update`, con actor admin existente, control de revisión, motivo de cancelación y AuditLog; sin borrar relaciones históricas.
- La caja antigua `cmw2uhrj00005qu019jqxs8ag` quedó CERRADA usando `CashRegisterService.close`, con snapshot `cash-close-cmw2uhrj00005qu019jqxs8ag` y auditoría.
- El reconciliador de esa caja **mostró esperado −COP 140.000** (datos heredados de pruebas), sin arqueo físico del propietario. Se guardó un **cierre técnico** con valor declarado 0 y **diferencia +COP 140.000**, dejando nota expresa de que NO es un arqueo real ni una caja cuadrada. No se inventaron pagos ni movimientos históricos.
- Resultado: 0 comandas abiertas/servidas/en preparación/pago pendiente, 0 cajas abiertas.

## Código, migración e imágenes

- Se aplicó exclusivamente al código habitual el parche integrado de las tres fases: `/home/wundah/inventario-phase4-integration-rehearsal-20261122/docs/reports/phase4-integrated-three-phases-candidate-20261122.patch`.
- Compilación TypeScript API y Web: PASS, luego se regeneró `Prisma Client` para esquema 42.
- Migración `20261122030000_product_bundle_inventory_evidence` aplicada mediante Prisma a la **base habitual autorizada**, tras backup y ensayo sobre copia; esquema 42 al día.
- Nuevo manifiesto de **desarrollo** con 42 migraciones, `dirtyBuild=true`; NO equivale a un artefacto de producción firmado/verificado por release staging.
- Imágenes nuevas: API `sha256:768a81d7fb5de83d820e3d277af16d51dd0ece29f8f4f82a8daff5d0461a976b`; Web `sha256:c0a10eff42530b7852c0d73595b733bdaeab294eb9a6ca3e17d5d9a1e8ca1af0`.
- Canary previo aislado: nueva API y Web correctas, proxy Web→API correcto, PostgreSQL de ensayo con migración 42, proveedores externos deshabilitados.
- API habitual `/health/ready`: 200, `READY`, 42 migraciones, `MIGRATION_STATE_COMPATIBLE` y seguridad compatible.
- Web habitual `/version`: 42 migraciones, `development`, nueva identidad de imagen.
- Contenedores API y Web finales `running` + `healthy`, PostgreSQL original con **exactamente el mismo ID** antes y después.
- Navegador real Playwright: `http://localhost:3301/login` renderiza correctamente, y `/version` y el proxy `/api/health/ready` devuelven valores correctos. La comprobación de la interfaz autenticada corresponde al usuario con su propia sesión/contraseña; no se extrajeron credenciales de usuarios.

## Catálogo nuevo que ya está en desarrollo habitual

**7 productos nuevos**:
- `CMB-UNO-ZERO400`: COMBO 1, carne 1, pan 1, cheddar 1, tocino 1, papas 120g, Coca-Cola Zero **400 ml** ×1. Precio inicial heredado de `COMBO-1`: COP 24.000.
- `CMB-DOS-POR-UNO`: COMBO 2X1, carne 2, panes 2, cheddar 2, tocineta 2. Precio inicial del código antiguo: COP 20.000.
- `CMB-DOBLE-TODO`: carne 2, pan 1, cheddar 2, tocino 2. Precio inicial del antiguo: COP 23.000.
- `CMB-MAXY-FAMILY`: **6 hamburguesas**, 6 carnes, 6 panes, 6 cheddar, 6 tocinetas, **120 g de papas para toda la familia**, **1 Pepsi 1,5 L**. Precio inicial del antiguo: COP 85.000.
- `PRD-PORCION-PAPAS-120G`: producto preparado vendible como porción; receta consume 120 g de insumo. Precio antiguo: COP 5.000.
- `PRD-COCA-ZERO-400ML`: inventario directo, botella de 400 ml. Precio **provisional** COP 4.000, tomado de Coca-Cola Original de 400 ml, no confirmado específicamente para Zero.
- `PRD-PEPSI-1500ML`: botella Pepsi 1,5 L; precio inicial antiguo COP 8.000.

**5 insumos nuevos**: `INS-CENTURION-CHEDDAR-2270G-160U`, `INS-TOCINETA-AHUMADA-40U`, `INS-CARNE-HAMB-100G`, `INS-PAN-HAMB-1U`, `INS-PAPAS-GRAMO`.

**Conversiones verificadas**: cheddar Centurion PriceSmart 2,27 kg `BLOQUE160=160 tajadas`; tocineta `PACK40=40 tiras`. Referencia de propietario: https://www.pricesmart.com/es-co/producto/centurion-queso-tipo-cheddar-2-27-kg-1-lb-516542/516542

**IMPORTANTE:** absolutamente todos los SKUs nuevos empiezan con stock **0**. No se inventó inventario ni se transfirió automáticamente el stock de SKU antiguo sin conciliación física. El siguiente paso es una compra real o un conteo/ajuste auditado de las existencias iniciales.

Los **10 SKUs anteriores** que duplicaban combos, pan/papas y Pepsi fueron **desactivados, no borrados**. Se mantuvieron otras bebidas y registros del catálogo legado que no eran duplicados directos.

## Integridad histórica comprobada

- Antes: 30 productos, 14 insumos, 5 recetas, 220 movimientos, 17 ventas, 62 comandas y 41 migraciones.
- Después: **37 productos, 19 insumos, 10 recetas, 220 movimientos, 17 ventas, 62 comandas, 42 migraciones**, 2 bundles, 2 equivalencias de compra.
- Las ventas y los movimientos anteriores se conservaron, sin inventar backfill para los **206 movimientos de venta antiguos sin referenceId**. El ledger nuevo aplica solo a transacciones nuevas bajo la nueva versión.
- El cierre histórico técnico queda visiblemente con diferencia de 140.000 COP. NO es una conciliación física aprobada para producción.

## Dictamen y continuación

**Listo para validación visual del dueño en http://localhost:3301/login.** La compilación, la migración, el despliegue y la salud de contenedores están aprobados. **No está autorizado para producción**, ni los precios derivados automáticamente deben asumirse como definitivos.

Para comenzar ventas con los nuevos combos, ingresar stock legítimo de carne, pan, cheddar, tocineta, papas y bebidas mediante Compras o un conteo/ajuste trazable; confirmar precios comerciales. La Fase 3 aislada en el puerto 3304 sigue disponible para operaciones ficticias si se desean probar ventas sin tocar inventario habitual.
