# AVISO: DECISIÓN SUPERADA — 22/11/2026

**No utilizar este informe anterior como estado vigente.** El propietario aclaró que el stock de desarrollo no determina si un SKU debe estar activo. Las 19 desactivaciones descritas abajo **fueron revertidas íntegramente y auditadas** en desarrollo; los productos vuelven a estar activos. El inventario y las ventas históricas quedaron intactos.

**Estado vigente y pruebas de consumo de los 27 productos activos:** `docs/reports/fase1-validacion-descuentos-productos-20261122.md`.

---

# Fase 1 — Depuración de productos de stock directo agotados

**Fecha:** 22 de noviembre de 2026 (Colombia).
**Instalación:** desarrollo habitual — `http://localhost:3301/login`.
**BD:** `inventory_local_kds_clean_test`, PostgreSQL local `127.0.0.1:55451`.
**Producción:** NO modificada.

## Dictamen

**Fase 1 implementada y verificada técnicamente; pendiente aceptación visual del propietario antes de iniciar la Fase 2.**

El reporte de la fase anterior decía **22 productos activos sin stock**. El recuento real antes de este cambio fue **21** productos con `kind=DIRECT_STOCK`, `isActive=true`, `trackStock=true` y `currentStock=0`. No se corrigieron cifras inventando filas: se analizó el universo real de 21.

Todos los 21 pertenecían a `aguas` o `bebidas`. Se comprobó que los 19 productos tradicionales carecían de relaciones con ventas, pedidos, compras, movimientos de Kardex, conteos, recetas, versiones/composiciones de combo y evidencias de débito. Solo los dos productos nuevos tenían componentes de combo vigentes, por lo que se conservaron activos.

**Resultado: se desactivaron reversiblemente 19 artículos sin uso, y se preservaron activos 2 componentes de combo.** No se eliminó ningún producto ni se cambió el precio, costo, stock, unidad, código o stock mínimo. Se crearon 19 eventos de auditoría de actualización en una única transacción. Tres nombres mostrados se normalizaron eliminando espacios al final.

## Clasificación y acción — 21 de 21

| Nº | SKU (exacto) | Nombre mostrado | Grupo | Stock | Acción | Observación |
|---:|---|---|---|---:|---|---|
| 1 | `ABLU-600` | Agua Blu 600 ml | Aguas | 0 | Desactivado reversible | No tiene referencias; reactivar tras recibir stock |
| 2 | `AIN-LIM-600` | Agua INN Limón 600 ml | Aguas | 0 | Desactivado reversible | No tiene referencias |
| 3 | `BRISA` | Agua Maracuyá | Aguas | 0 | Desactivado reversible | Se eliminó espacio final del nombre |
| 4 | `BETRAÑA MICHELLADA ` | Betraña Michellada | Bebidas | 0 | Desactivado reversible | SKU con espacio final; **no se cambió el código** |
| 5 | `Betraña` | Betraña | Bebidas | 0 | Desactivado reversible | Stock mínimo heredado 1000 sin justificar; revisar al reactivar |
| 6 | `CACA2.5` | Coca-Cola Original 2.5 L | Bebidas | 0 | Desactivado reversible | Sin referencias; tamaño identificado |
| 7 | `CC-ORG-1500` | Coca-Cola Original 1.5 L | Bebidas | 0 | Desactivado reversible | Sin referencias |
| 8 | `CC-ORG-400` | Coca-Cola Original 400 ml | Bebidas | 0 | Desactivado reversible | Es **Original**, NO sustituye la Zero del Combo 1 |
| 9 | `CLUBCOL-269` | Cerveza Club Colombia 269 ml | Bebidas | 0 | Desactivado reversible | Sin referencias |
| 10 | `COLAPOLA-330` | Cola & Pola 330 ml | Bebidas | 0 | Desactivado reversible | Sin referencias |
| 11 | `Coca-Cola` | Coca-Cola 1.L | Bebidas | 0 | Desactivado reversible | Presentación «1.L» ambigua; confirmar antes de activar |
| 12 | `EGO-FRU-355` | Ego Frutas 355 ml | Bebidas | 0 | Desactivado reversible | Sin referencias |
| 13 | `GATORADE ` | Gatorade | Bebidas | 0 | Desactivado reversible | Se eliminó espacio final del nombre; SKU intacto |
| 14 | `HIT` | Hit | Bebidas | 0 | Desactivado reversible | Se eliminó espacio final del nombre; variedad/tamaño por definir |
| 15 | `OMNI-FXMAN-355` | OMNILIFE FX Manzana 355 ml | Bebidas | 0 | Desactivado reversible | Sin referencias |
| 16 | `OMNI-FXNAR-355` | OMNILIFE FX Naranja 355 ml | Bebidas | 0 | Desactivado reversible | Sin referencias |
| 17 | `POKER-330` | Cerveza Poker 330 ml | Bebidas | 0 | Desactivado reversible | Sin referencias |
| 18 | `POSTOBON` | POSTOBON 1.5L | Bebidas | 0 | Desactivado reversible | Falta precisar sabor, si aplica |
| 19 | `SODA` | soda | Bebidas | 0 | Desactivado reversible | SKU genérico y stock mínimo 1000 sin justificar; confirmar |
| 20 | `PRD-COCA-ZERO-400ML` | Coca-Cola Zero 400 ml | Bebidas | 0 | **Conservar activo** | Componente de COMBO 1; 1 botella por combo |
| 21 | `PRD-PEPSI-1500ML` | Pepsi 1,5 L | Bebidas | 0 | **Conservar activo** | Componente de MAXY FAMILY; 1 botella por combo |

**Nota sobre el conteo:** después del cambio hay 22 productos DIRECT_STOCK inactivos con stock cero, porque ya existían **tres archivados antes**: `ADICIÓN DE CARNE `, `PAPA FRANCESA` y `PEPSI`. Solo 19 desactivaciones corresponden a esta fase.

## Verificaciones y trazabilidad

- Antes: 38 productos, **21 DIRECT_STOCK activos y sin stock**.
- Después: 38 productos, **2 DIRECT_STOCK activos y sin stock**, 19 suspendidos adicionales, 0 productos eliminados.
- No hubo cambio de precios o costos, unidades, `stockMin`, stock de productos o insumos, ventas ni Kardex.
- Persistieron **17 ventas**, **62 comandas**, **220 movimientos de inventario** y **0 compras**.
- 19 eventos `AuditLog UPDATE` con SKU, estado anterior/nuevo, justificación y fecha.
- Prueba previa en clon PG `phase1_direct_zero_audit_test` (contenedor `2x1-phase1-zero-direct-audit-pg-20261122`, puerto 55493), **PASS**. Pruebas de visibilidad del catálogo administrativo y POS, reactivación/desactivación reversible y bloqueo de ventas sin stock, **PASS**.
- Respaldo restaurable previo, checksum validado: `/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-phase1-direct-stock/development-before-direct-stock-phase1.dump`.
- Scripts de aplicación y prueba: `infra/testing/phase1-direct-zero-catalog-cleanup.ts`, `infra/testing/phase1-direct-zero-regression.ts`; ambos rechazan bases fuera de los destinos autorizados.
- El desarrollo habitual conserva **migración 42**, API y Web operativas. No requirió reconstruir imágenes porque fueron modificaciones de catálogo (datos), no de código ejecutable.

## Cómo validar en la interfaz

1. En Kali, abrir `http://localhost:3301/login` e iniciar sesión con credenciales habituales.
2. Ir a **Productos**, seleccionar **Estado: Inactivos** y **Tipo: Directo**. Buscar `ABLU-600`, `CC-ORG-400`, `BRISA` y `SODA`. Deben figurar inactivos, con existencias cero y conservando código.
3. En **Productos**, elegir **Estado: Activos** y **Tipo: Directo**. Deben quedar solo `PRD-COCA-ZERO-400ML` y `PRD-PEPSI-1500ML`. Tienen stock cero porque todavía no se han registrado compras reales.
4. En **POS**, las 19 bebidas suspendidas no deben aparecer como vendibles. Coca-Cola Zero y Pepsi nuevas pueden seguir visibles, pero el botón de venta directa debe indicar **Sin stock** y no permitir su cobro mientras exista stock cero.
5. El botón **Activar** dentro de Productos permite reactivar individualmente un producto suspendido si el propietario decide reincorporarlo; no requiere recrear SKU ni borrar su historia.

## Elementos pendientes de confirmación (no bloquean esta Fase 1)

- Definir cuáles de las 19 bebidas volverán al surtido; de momento permanecen **inactivas** y se pueden reactivar.
- Al reactivar, confirmar presentación y mínimos correctos: `Betraña` y `SODA` tienen `stockMin=1000`; `Coca-Cola` tiene `stockMin=100`; otros tienen mínimos entre 2 y 12.
- Los precios de desarrollo NO son reales, por indicación del propietario, y no se han usado para depurar ni para valorar el inventario.
- No se cargó mercancía ni se modificaron saldos: eso pertenece al proceso posterior de compras/conteos y a las Fases 2–4.

**No iniciar Fase 2 hasta que el propietario revise/apruebe visualmente la lista de Productos.**

## QA ampliada, incidentes y resolución

Pruebas específicas **37 de 37 aprobadas** en 3 suites: `products.phase5-catalog-visibility.spec.ts`, `products.stock-ledger.phase1.spec.ts` y `catalog-read.adapter.spec.ts`, usando variables de entorno de clon y sin restablecer la base habitual. API y Web pasaron `typecheck`; scripts de migración/reversibilidad pasaron ESLint con 0 errores y 0 advertencias.

La batería ampliada inicial incluyó una prueba ajena a esta fase: `sales.conversion-baseline.spec.ts`. **Falló 1 de 39 pruebas** porque su mock antiguo de transacción no incluye `saleInventoryDebit.findMany`. Este resultado **no se cuenta como aprobación**; no modificamos las ventas o sus pruebas fuera del alcance aprobado. Se recomienda corregir la fixture de ese test en una fase de mantenimiento específica.

Los cambios aplicados a la base de desarrollo fueron exclusivamente 19 actualizaciones reversibles de catálogo y 3 ajustes cosméticos de nombre dentro de esas mismas actualizaciones; **no se introdujeron migraciones ni se requirió desplegar imagen Docker nueva**.

**Estado de Fase 2:** no iniciada.
