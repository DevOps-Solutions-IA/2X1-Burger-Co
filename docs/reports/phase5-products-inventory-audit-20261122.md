# Auditoría integral — Productos, Inventario y dependencias

**Fecha:** 22 de noviembre de 2026. **Entorno:** desarrollo habitual, no producción.
**Ruta:** /home/wundah/inventario-local-integration
**Acceso:** http://localhost:3301/login
**Migración:** 42.

## 1. Alcance y precios

El propietario aclaró que **los precios de esta base de desarrollo son ficticios** y autorizó descartarlos o sustituirlos. No se han tratado como precios comerciales definitivos. El esquema actual exige que `products.salePrice` NO sea nulo; poner todos los precios a cero provocaría ventas gratuitas y no es una limpieza segura del catálogo. Se han preservado los importes de ventas/caja históricas como evidencia, pero los precios actuales del catálogo pueden reajustarse más adelante sin preservar importes ficticios.

Se revisaron: productos (CRUD, activos/inactivos, categorías, unidades, stock, precios), insumos, recetas y sus ítems, bundles, equivalencias de compra, compras/proveedores, inventario, ajustes/conteos, Kardex, POS, ventas, pedidos/cocina, caja, devoluciones, reportes y adaptadores de disponibilidad de SOFIA.

## 2. Inventario del sistema en la auditoría de entrada

- 37 productos; 19 insumos; 10 recetas activas; 52 líneas de recetas; 2 bundles; 2 equivalencias verificadas.
- 22 productos de `DIRECT_STOCK` activos con **stock cero**; no deben venderse hasta tener entradas verificables.
- Los cinco insumos nuevos de los combos (carne100, pan, cheddar Centurion, tocineta y papas en gramos) están **todos a cero**; los combos preparados no están realmente disponibles.
- 220 movimientos de inventario (206 SALE con `referenceId=null`, 14 RETURN heredados); no hay movimientos nuevos desde la creación de los SKUs.
- 17 ventas, 62 comandas, cero compras en la base habitual; una caja antigua cerrada técnicamente y cero cajas abiertas.
- Números históricos anómalos que no deben presentarse como conteo físico: carne anterior `CARNE-100=199934`, servilletas `SERVILLETAS=209958`, tomate Milano `19958`; inventarios iniciales antiguos fueron inyectados como datos de prueba. No se alteraron ni se transfirieron al inventario nuevo.

## 3. Hallazgos corregidos

### 3.1 Adición de carne — CRÍTICO, corregido y auditado
- Antes: SKU `ADICIÓN DE CARNE ` (espacio final), tipo DIRECT_STOCK, categoría Hamburguesas, stock0, sin receta. Venderlo descontaría un producto ficticio en vez de una carne real.
- Ahora: SKU `PRD-ADICION-CARNE-100G`, categoría Adiciones, tipo PREPARED, sin stock propio, receta activa de **1 × `INS-CARNE-HAMB-100G`**, stock inicial 0.
- El antiguo se desactivó sin borrarlo, con registro de auditoría. No tenía ventas, pedidos, compras, movimientos ni conteos asociados. El precio de ejemplo $8000 procede del viejo catálogo y **NO ES OFICIAL**.
- Prueba de inventario real aislada: sin carne no se permite consumo; Combo1+adición consume **2 carnes** y 7 movimientos trazables en una transacción; si solo hay una carne disponible, la venta combinada se revierte por completo. Las simulaciones hicieron rollback y no persistieron stock.

### 3.2 Productos inactivos ocultos en Administración — ALTO, corregido
`ProductsService.findAll()` omitía bebidas y aguas desactivadas salvo excepciones basadas en nombre, impidiendo administrar/rehabilitar el catálogo completo. Ahora devuelve **todos los SKUs activos/inactivos** en la vista administrativa; el POS continúa filtrando activos. Los precios de costo siguen ocultos a roles no autorizados. Dos pruebas específicas PASS.

### 3.3 POS preparado y stock compartido — ALTO, corregido
Antes el POS deshabilitaba solamente productos directos con stock0. Los combos preparados seguían aparentando estar disponibles aun con ingredientes agotados. Se añadieron dos endpoints autenticados bajo `/catalog/availability`:
- `POST /catalog/availability/individual`: calcula disponibilidad de cada SKU preparado por separado, sin sumar recetas de productos no comprados entre sí.
- `POST /catalog/availability`: analiza las cantidades agregadas del carrito, detectando recursos compartidos (ej. combo + adición consumen ambos carne).
La pantalla muestra `Sin ingredientes` en preparados no disponibles, deshabilita el botón y advierte cuando el carrito supera stock. No devuelve precios de costo ni cantidades internas al cliente; al confirmar, el motor de venta valida nuevamente con bloqueos transaccionales.
Verificación en imagen Docker sobre clon: rutas registradas y protegidas contra acceso no autenticado; compilaciones API/Web y pruebas unitarias PASS.

## 4. Hallazgos abiertos que requieren modelado o datos autorizados

| Prioridad | Hallazgo | Riesgo y tratamiento |
|---|---|---|
| ALTA | Ingredientes nuevos y bebidas con existencia0 | Todos los combos nuevos deben aparecer agotados. Registrar entradas mediante Compras, conteo o ajuste auditado: **nunca transferir stocks antiguos a ciegas**. |
| ALTA | Recetas nuevas simplificadas | Están bien las cantidades confirmadas de carne, pan, queso, tocineta, papas y bebidas, pero no descuentan empaques/bolsas/servilletas, verduras, salsas ni otros consumibles habituales. Definir cantidades reales antes de activación operativa. |
| ALTA | Stock legado potencialmente ficticio | Carne antigua, servilletas y otros contienen cifras exageradas no ligadas a entradas históricas verificables. Hacer corte y conciliación; no fabricar Kardex ni editar retrospectivamente. |
| MEDIA | Hamburguesa Sencilla quedó archivada | No existe todavía un SKU canónico nuevo para sencilla. No recrear automáticamente una receta antigua incompleta (sin pan) sin confirmar su preparación comercial. |
| MEDIA | SKUs históricos con espacios/duplicados | Hay cinco códigos y cinco nombres de productos con espacios extremos y al menos un código de insumo similar; combos 2X1/Maxy tienen antiguos nombres duplicados. Mantener historial y evitar fusiones/destrucciones. |
| MEDIA | Edición manual de stock desde catálogo | El sistema ya genera movimiento de ajuste auditado, pero la pantalla permite cambiar saldos como parte del formulario. Recomendar entradas/salidas por Kardex con motivo específico y permisos. |
| MEDIA | Reportes de costos y márgenes no concluyentes | Costos y precios en desarrollo no son reales. No usar reportes financieros como rentabilidad de producción. |
| MEDIA | Disponibilidad de preparados en momentos de alta carga | Los nuevos avisos son orientativos y se actualizan; la venta final mantiene la comprobación transaccional. Probar en sesiones autenticadas de varios usuarios. |
| HISTÓRICO | 206 salidas antiguas sin referenceId | La migración 42 no puede reconstruir venta-item-consumo exactos. No crear una evidencia ficticia ni revertir las transacciones antiguas automáticamente. |

## 5. Flujo de dependencias auditado

- Insumos + unidades + conversiones -> Compras -> `inventory_movements` -> Stock actual / Kardex -> disponibilidad de productos.
- Productos PREPARED -> Recetas -> consumo de insumos; bundles -> consumo directo de bebidas. Cada unidad vendida deja evidencia `sale_inventory_debits` unida a venta y línea.
- POS -> venta/caja o comanda -> Cocina/KDS -> cobro -> movimientos y evidencias -> reportes.
- Reapertura/cancelación comercial -> reembolso/reversión desde evidencia original, no desde receta modificada. El historial sin evidencia nueva sigue separado.
- SOFIA -> lectura de catálogo, receta y disponibilidad usando contratos autoritativos. No se habilitaron envíos reales de WhatsApp, pagos ni servicios externos.

## 6. Pruebas y aislamiento

- Clon de código: `/home/wundah/inventario-phase5-products-audit-20261122`.
- Clon PostgreSQL aislado: `phase5_products_audit_test` en contenedor `2x1-phase5-audit-pg-20261122`, puerto 127.0.0.1:55494.
- 49 pruebas de API (6 suites) PASS, 3 pruebas puras de UI PASS, typechecks API+Web PASS, ESLint de código tocado PASS.
- Pruebas SQL reales de receta de Adición, consumo compartido y rollback PASS; simulaciones ejecutadas con rollback intencional.
- Imagen API/Web Fase5 + migración42 construidas. API canary en PostgreSQL aislado READY; endpoints de disponibilidad registrados y protegidos con JWT (401 sin token). Canary Web login, /version y proxy de salud pasaron.
- Un intento de Jest HTTP completo en el clon no pudo arrancar por ausencia de las variables JWT de entorno; **no se cuenta como prueba aprobada**. Las pruebas SQL reales y de controladores se ejecutaron sin utilizar credenciales de producción.
- Backup verificado del código y base previo a los cambios, en `/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-phase5-products-audit`.
- Archivo de parche validado antes de aplicar: `/home/wundah/inventario-phase5-products-audit-20261122/docs/reports/phase5-products-inventory-fixes-20261122.patch` (12 archivos).
- Instalación habitual autorizada: API/Web actualizadas con nuevo manifiesto de desarrollo, PostgreSQL original conservado, 42 migraciones. **Producción no fue modificada**.

## 7. Estado final y decisiones necesarias

**Correcciones del bloque 1 listas y desplegadas en desarrollo habitual.** Al finalizar: **38 productos, 19 insumos, 11 recetas, 2 bundles, 2 conversiones, 17 ventas, 62 comandas, 220 movimientos**, migración42.

NO se puede declarar una auditoría funcional 100% cerrada hasta que se:
1. Completen las recetas con cantidades confirmadas de insumos indirectos;
2. Reconcilien o desactiven los stocks de prueba históricos;
3. Registren existencias nuevas con procedimientos auditados;
4. Validén en la interfaz autenticada todos los roles, compras y ventas representativas;
5. Configuren precios comerciales únicamente al pasar a un entorno real.

Los precios ficticios de desarrollo no son bloqueantes para corrección de código y no se conservarán como reglas comerciales de producción.
