# Fase 3 — Cierre técnico de POS, caja, cocina, inventario y reportes

**Fecha:** 22 de noviembre de 2026 (Colombia).
**Rama:** `integration/preprod-unified-20261122` → PR #64 a `main`.
**Estado:** integración operativa validada en bases PostgreSQL efímeras; **no es aprobación de `main` ni despliegue**.

## Entorno de pruebas y seguridad

Las pruebas se ejecutaron mediante contenedores PostgreSQL 16 nuevos y efímeros, en puertos aleatorios restringidos a `127.0.0.1`, variables de autenticación exclusivamente sintéticas, `NODE_ENV=test` y SOFIA, envíos WhatsApp y proveedores externos desactivados. Se validaron las 42 migraciones antes de las transacciones. Cada ejecución destruyó solamente su propio contenedor; ningún contenedor local anterior fue detenido.

Para verificar los SKU reales se usó un `pg_dump` **de solo lectura** sobre `inventory_local_kds_clean_test`, se restauró en `inventory_approved_operations_phase3_test` efímera y se verificó la identidad explícita antes de toda escritura. La base local mostrada al propietario (Web 3301/preview 3310, API 4300) no se modificó durante las pruebas. Producción y `main` tampoco.

## Resultados reproducibles

| Puerta | Pruebas | Resultado |
|---|---:|---|
| Regresión crítica de compras, ventas, caja, órdenes y reportes sin SOFIA (selección estricta de `app.critical.spec.ts`) | 28 | **PASS** |
| Recorrido autenticado sobre los 96 SKU comerciales reales en clon: POS, receta sin completar, cocina, checkout, reversión e informes | 5 | **PASS** |
| Concurrencia: cierre de caja, movimientos manuales, rondas de cocina | 21 | **PASS** |
| Total probado específicamente para Fase 3 | **54** | **54 PASS, 0 FAIL** |
| Estado de esquema | 42 migraciones | **PASS** |

**Evidencias:** los logs de las dos primeras suites quedaron en el equipo autorizado bajo `/tmp/phase3-operations-20261122.log` y `/tmp/phase3-approved-catalog-operations-20261122.log`; la tercera en `/tmp/phase3-atomicity-20261122.log`. No se incorporaron respaldos, sesiones, credenciales ni datos personales a Git.

### Contratos operativos confirmados con el catálogo definitivo

1. `/products/sellable` devuelve exactamente **68** referencias activas aprobadas y ninguna histórica; `/products` conserva las 96 comerciales y 38 históricas inactivas (134 registros). Categorías, precios y nombres corresponden a la fuente comercial.
2. Coca-Cola Original 400 ml (SKU comercial `COC-COCA-COLA-ORIGINAL-400-ML-012`) se cobra a **$5.000 COP**; se descuenta exactamente una unidad y se genera recibo PDF; convertir la venta a comanda recupera una sola vez el inventario y rechaza reintentos indebidos.
3. `Hamburguesa Sencilla`, sin receta validada, no puede venderse; se rechaza sin movimientos de inventario, caja ni ventas.
4. La `Hamburguesa 2x1` (SKU `HMB-HAMBURGUESA-2X1-003`), con receta histórica verificada, funciona tras **ajustes exclusivamente sintéticos en el clon**: disponibilidad, cola KDS, preparación, listo, checkout, descuentos auditados y reversión uno a uno sin duplicados.
5. Los informes diario y operativo, stock y sugerencias de reposición responden con la identidad del catálogo comercial; se preservan los 19 insumos históricos.
6. Los tests adicionales verifican cierres de caja concurrentes, creación y revocación de sesiones, fallo atómico y reintento, caja manual y rondas de cocina.

### Reproducibilidad

- `bash infra/testing/phase3-approved-catalog-rehearsal.sh`: requiere el contenedor local identificado y los conteos exactos 134/19/68; solo clona, jamás importa datos de vuelta al origen.
- `bash infra/testing/phase3-atomicity-rehearsal.sh`: completamente sintético, base `pos_global_adjustment_phase3_ops_test`.
- `.github/workflows/phase3-operational-ci.yml`: regresiones sintéticas específicas en GitHub, sin activar SOFIA ni eliminar los controles del CI principal.

## Riesgos y dependencias que no se ocultan

- **22 preparados aún carecen de especificación de receta autorizada**; sus ventas deben seguir bloqueadas hasta que el propietario aporte las cantidades y combinaciones reales. Esta es una dependencia comercial de la **Fase 2**, no un error del motor de operaciones.
- El CI general en el commit `9f81b8f`, ejecución **45099439982**, finalizó en fallo en una de las 94 pruebas críticas, específicamente una aserción de sugerencia conversacional de **SOFIA** (93 PASS, 1 FAIL). No se rebajó ni omitió esa puerta para fusionar. No afecta los resultados de la batería específica de la Fase 3, pero **impide la autorización de `main`**.
- Los contactos reales y mensajes de WhatsApp están excluidos de estas pruebas.

**Decisión:** **FASE 3 CERRADA EN VALIDACIÓN TÉCNICA AISLADA**. Fase 4 se concentrará en WhatsApp operativo, sin cambios nuevos en SOFIA. Los gates de publicación `main`, restauración y producción permanecen **NO-GO** hasta resolver todos los bloqueos y recibir aprobación humana.
