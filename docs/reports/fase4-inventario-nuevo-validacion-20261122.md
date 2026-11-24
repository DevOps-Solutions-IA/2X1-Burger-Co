# Fase 4 — Inventario nuevo, compras por presentación y controles de integridad

**Fecha:** 22 de noviembre de 2026. **Entorno:** desarrollo habitual `/home/wundah/inventario-local-integration`, en Kali: `http://localhost:3301/login`. **Producción: intacta y no inspeccionada.**

## Dictamen

**Fase 4 técnicamente aprobada en desarrollo habitual.** Se corrigió el flujo de Compras para que no ingrese stock directo a productos PREPARED o inactivos, y se cerró la misma inconsistencia en Ajustes y Conteos físicos. Se validaron siete recursos nuevos, los paquetes confirmados, sus movimientos y consumos de seis recetas actuales. No se registró mercancía ficticia en la base de desarrollo.

La base de desarrollo **tiene inventario cero en los cinco insumos y dos bebidas nuevos**. Es deliberado: sus existencias y costos reales se conservarán/conciliarán cuando exista un plan autorizado de migración a producción.

## Recursos configurados

| SKU | Unidad de inventario | Presentación de compra | Conversión |
|---|---|---|---|
| `INS-CARNE-HAMB-100G` | unidad de carne nominal de 100g | unidad base | 1 |
| `INS-PAN-HAMB-1U` | unidad de pan | unidad base | 1 |
| `INS-CENTURION-CHEDDAR-2270G-160U` | tajada | `BLOQUE160` | **1 bloque = 160 tajadas**, verificado |
| `INS-TOCINETA-AHUMADA-40U` | tira | `PACK40` | **1 paquete = 40 tiras**, verificado |
| `INS-PAPAS-GRAMO` | gramo | unidad base | 1g |
| `PRD-COCA-ZERO-400ML` | botella | compra directa | 1 |
| `PRD-PEPSI-1500ML` | botella | compra directa | 1 |

Las bebidas se descuentan individualmente por venta directa o como componentes de Combo 1/Maxy Family. Las papas se consumen en gramos a través de recetas de 120g; **no existe un SKU de papas crudas vendible por gramo**. Los consumibles variables (rodajas de tomate, hojas de lechuga, palillos, empaques) no forman parte de las seis recetas vigentes por decisión del propietario.

## Fallos detectados y corregidos

1. **Compras admitía productos preparados**: se podía elegir un combo desde el selector Producto y acreditar stock al registro `products.currentStock`, aunque realmente depende de sus insumos. Solución: la API acepta como productos comprables únicamente `DIRECT_STOCK` con `trackStock=true` e `isActive=true`; los insumos deben estar activos. La UI de Compras oculta las opciones inactivas y preparadas, manteniendo la historia de compras sin modificar.
2. **Compras admitía productos directos inactivos y no controlaba su saldo máximo**: se añadió un rechazo explícito si el resultado excede `9.999.999,999`. Los errores se producen dentro de la transacción, que revierte proveedor temporal, compra, stock y Kardex.
3. **Ajustes manuales y conteos físicos admitían SKU preparado por API**: la interfaz de Inventario ya mostraba solo productos con `trackStock`, pero la API permitía alterar un saldo ficticio de combo. Ahora ambos endpoints solo aceptan productos directos, activos y con stock; los preparados se cuentan/ajustan mediante sus insumos.

**Archivos de aplicación modificados**:
- `apps/api/src/modules/purchases/purchases.service.ts`
- `apps/api/src/modules/inventory/inventory.service.ts`
- `apps/web/src/app/(app)/purchases/page.tsx`
- `apps/api/src/modules/purchases/purchases.cash-session-fence.spec.ts` (actualización de fixture a `Product` realista).
- `infra/testing/phase4-stock-purchases-and-debits-acceptance.ts` (ensayo aislado de protección y equivalencias).

No fue necesario migrar esquema: se mantienen **42 migraciones**.

## Pruebas reproducibles en PostgreSQL clonado

Origen: backup custom PostgreSQL restaurable desde `inventory_local_kds_clean_test`.
Clon de código: `/home/wundah/inventario-phase4-stock-qa-isolated-20261122`.
Clon PostgreSQL: `phase4_stock_qa_test` en 127.0.0.1:55488, sin comunicación con producción.

**Prueba de aceptación (PASS):**
- Catálogo inicial de 38 productos, 19 insumos y **6 recetas nuevas (20 líneas)**.
- Rechazo atómico de compra de Combo 1 PREPARED; producto Pepsi antiguo inactivo; transacción de compra mixta que empieza con línea válida y termina en SKU preparado; conversión de paquete inexistente o no verificada; desbordamiento de stock de producto directo.
- Una compra ficticia de **7 líneas** en clon aumentó: carne 20 unidades; pan 20; 1 `BLOQUE160` → cheddar **160 tajadas**; 2 `PACK40` → tocineta **80 tiras**; papas **2.000 gramos**; Zero **5 botellas**; Pepsi **4 botellas**. Siete movimientos de tipo PURCHASE vinculados a la compra.
- Rechazo de ajuste/stock count sobre Combo 1, sin crear sesiones ni movimientos parciales.
- Conteo real sobre el **clon** de Pepsi 4→6 (+2 y movimiento `CONTEO_FISICO`), ajuste de carne 20→19 (−1 auditado).
- Venta simulada de las **seis recetas nuevas en una sola transacción reversible**: **22 débitos** exactos: carnes12, panes10, cheddar11, tocineta11, papas360g, 1 Coca-Cola Zero y 1 Pepsi. Se forzó **ROLLBACK** y las existencias quedaron idénticas.
- Rechazo atómico de Combo 1 + Adición de carne al tener solo una carne, sin saldos negativos ni movimientos parciales.
- Resultados de la prueba del clon: 1 compra, 1 conteo, 1 ajuste y 9 movimientos nuevos, con 17 ventas/62 comandas históricas preservadas. **Estos registros existen solo en el clon y NO en desarrollo habitual**.

**Regresión general (PASS):** **7 suites / 47 tests** de compras, concurrencia, caja, visibilidad de credenciales, inventario, productos, insumos y contratos de disponibilidad. API/Web `typecheck` PASS y ESLint de archivos modificados PASS. Un primer intento de Jest sin las variables JWT obligatorias no pudo cargar el entorno; se reran con variables de **solo prueba** y las 47 pruebas pasaron. Las suites con reinicio de base se ejecutaron **exclusivamente contra el clon**.

**Canary de imágenes API/Web (PASS):** nuevas imágenes construidas desde el código corregido; `/health/ready` READY con 42 migraciones y política de seguridad compatible; `POST /purchases` sin token devuelve HTTP 401; Web canary `/login` HTTP 200, `/version` migración 42 y proxy Web→API READY. Proveedores externos y WhatsApp/SOFIA deshabilitados en todos los ensayos.

## Despliegue controlado a desarrollo habitual

- Backups verificados SHA-256 y `pg_restore -l`: `/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-phase4-stock-qa/development-before-phase4.dump`, además del estado Git y `app-env-before-phase4-images.env`.
- Parche reproducible del clon: `/home/wundah/inventario-phase4-stock-qa-isolated-20261122/docs/reports/phase4-stock-qa-approved-fixes-20261122.patch`; `git apply --check` aprobó su aplicación al proyecto habitual sin conflicto.
- Imágenes nuevas `2x1-local-api:phase4-inventory-verified-20261122` y `2x1-local-web:phase4-inventory-verified-20261122`, con manifiesto común `0.1.0-8f28be2db3f9-1795372008`, 42 migraciones y `dirtyBuild=true`.
- Configuración de desarrollo mantuvo los envíos WhatsApp, SOFIA y trabajos externos deshabilitados. Solamente se actualizaron los digest inmutables de API/Web. PostgreSQL original **no se reinició ni recreó**.
- Interfaz habitual en `http://localhost:3301/login`. La pantalla Compras muestra como opciones únicamente insumos activos y productos directos activos. Caja, ventas y reportes históricos se mantuvieron intactos.

## Consolidación futura con producción y límites

- Al migrar, **producción es fuente de verdad** para productos/insumos ya existentes (stock, precios, costos y Kardex). Nunca sobrescribir automáticamente desde desarrollo ni inventar entradas.
- Para SKUs nuevos se necesita comparación de códigos/presentaciones con la base productiva, evitar doble alta y mapa explícito. No asumir que `QUESO-LONJA` equivale a cheddar Centurion, ni que la vieja porción de papitas equivale a 120 gramos.
- No se ingresaron cantidades ficticias al desarrollo habitual ni se inició consolidación con producción.
- La **Fase 5** requiere completar la revisión transversal autenticada POS→Caja→KDS→Ventas→Reversión→SOFIA→Reportes con casos representativos. Esta Fase 4 prueba compras, conversiones, conteos, ajustes y consumo transaccional en clon; no simula una operación productiva real.

**Dictamen: fase 4 aprobada en desarrollo. Producción pendiente de integración autorizada, con datos reales.**
