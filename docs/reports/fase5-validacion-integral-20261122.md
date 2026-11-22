# Fase 5 — Validación operativa integral de ventas, inventario, caja y SOFIA

**Fecha:** 22 de noviembre de 2026, Colombia. **Entorno:** desarrollo habitual `/home/wundah/inventario-local-integration`, `http://localhost:3301/login`. **Producción no se modificó ni inspeccionó.**

## Dictamen

**Fase 5 funcionalmente aprobada mediante pruebas reales sobre clones PostgreSQL y regresiones automatizadas; correcciones instaladas en desarrollo habitual.** El ciclo Compras → Inventario → Disponibilidad POS → Venta → Comanda → Cocina → Cobro → Comprobante → Cierre de caja → Reportes funcionó en una base restaurada desde el desarrollo. También se probó conversión de venta a comanda, reversión de débito original, reapertura, cobro repetido y arqueo sin doble contabilización, y se corrigió un hallazgo crítico de caja. Los cambios de SOFIA hacen que los combos actuales usen SKUs canónicos y se ofrezcan solo si el stock autoritativo está disponible.

### Regla de datos

Los precios, costos y existencias del desarrollo son **ficticios/no autoritativos**. El traslado futuro a producción **debe preservar las existencias, precios, costos y Kardex reales** de producción. No se registró ninguna compra, venta, movimiento o conteo ficticio en desarrollo habitual ni se alteró producción.

## 1. Recorrido completo de una jornada (HTTP Nest real en PostgreSQL aislado)

Fuente de prueba: `apps/api/src/tests/phase5-operational-e2e.ts`. Clon `phase5_e2e_test`, puerto 127.0.0.1:55487, desde backup íntegro de desarrollo.

| Paso | Evidencia |
|---|---|
| Antes de comprar | Combo 1 y Maxy Family no disponibles por stock cero |
| Compra (7 líneas) | Carne25u, pan25u, cheddar 1 BLOQUE160→160 tajadas, tocineta 2 PACK40→80 tiras, papas2500g, Coca-Cola Zero8 botellas, Pepsi6 botellas; siete entradas de Kardex vinculadas |
| Disponibilidad después de compra | Los dos combos pasan a disponibles; un carrito con exceso de carne compartida se rechaza |
| Apertura caja | Efectivo de inicio $50.000 ficticios |
| Venta mostrador | Combo 1 $24.000 + adición carne $8.000 → $32.000, siete débitos exactos; una carne extra consume exactamente una carne adicional |
| Devolución de ensayo | `restoreSaleStockFromEvidence` restauró los siete consumos desde evidencia original dentro de una transacción forzada a rollback, no desde receta vigente |
| Comanda cocina | Maxy Family $85.000: creada → incluida en TV/KDS → marcada SERVED → cobrada PAID; seis débitos correctos (cinco insumos, una Pepsi) |
| Comprobante | PDF de venta generado correctamente |
| Reportes | Reporte diario, más vendidos e inventario respondieron; checklist habilitó cierre |
| Cierre | Efectivo esperado **$167.000**, arqueo simulado **$167.000**, diferencia **$0**; instantánea inmutable de cierre |
| SOFIA original | Catálogo legible, pero oferta vendible inicial **0** por vínculos obsoletos; se corrigió por separado |

Log: `/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-phase5-e2e/full-http-e2e.log`.

## 2. Corrección SOFIA: catálogo activo y stock real

Antes, ofertas anteriores apuntaban a nombres antiguos o carecían de enlace. Ahora se vinculan por **código canónico estable**, no por nombre:
- `maxi-family` → `CMB-MAXY-FAMILY`;
- `2x1-hamburguesas` → `CMB-DOS-POR-UNO`;
- `doble-todo` → `CMB-DOBLE-TODO`;
- `carne-extra` → `PRD-ADICION-CARNE-100G`;
- `papitas-adicionales` → `PRD-PORCION-PAPAS-120G`.

Una oferta solo pasa a `AVAILABLE` si tiene SKU activo, precio persistido positivo (el de desarrollo sigue siendo ficticio) y **disponibilidad real de insumos/composición verificada** por la autoridad de inventario. Con carne agotada las tres ofertas quedan `STOCK_UNAVAILABLE`, precio y opción de compra nulos; al agotar Coca-Cola Zero se excluye de las bebidas disponibles. Las referencias `hamburguesa-sencilla`, `tocineta`, `queso` sin un SKU actual aprobado continúan solo informativas y NO comprables, para no fabricar ofertas.

Resultados prueba real contra clon: **3 ofertas vendibles, 2 adiciones vendibles, 3 referencias informativas**, todas verificadas; fail-closed al agotar recursos y restauración al reabastecer (solo clon). Log `.../phase5-e2e/sofia-canonical-stock-test.log`.

No se habilitaron WhatsApp, mensajes automáticos, DeepSeek, pagos externos ni órdenes productivas SOFIA.

## 3. Hallazgo financiero crítico y corrección

**Detectado durante prueba de conversión y reapertura encadenadas:** después de una venta $32.000, conversión a comanda, segundo cobro, reapertura y tercer cobro, quedaba solo **una venta final PAID ($32.000)**. El cálculo del arqueo tomaba únicamente ventas PAID, pero también restaba dos ajustes automáticos de reversiones $−32.000 cada uno de ventas ya CANCELLED. Resultado incorrecto: $50.000 apertura + $32.000 venta vigente − $64.000 reversiones = **$18.000**, cuando el efectivo correcto es **$82.000**.

**Causa exacta:** `CashReconciliationService.calculateManualCash()` incluía `CashMovementType.ADJUSTMENT` con `referenceType=sale_conversion|order_reopen|sale_reopen` como si fueran movimientos manuales adicionales. Pero esos movimientos anulan ventas que el agregado ya excluye por CANCELLED. Esto duplicaba las devoluciones en proyección.

**Corrección mínima:** excluir solo los tres ajustes AUTOMÁTICOS de reversión de la suma de `manualCash.adjustment`; preservar ajustes manuales auténticos y sus informes. Se conservan físicamente TODOS los registros de caja y reversión en Kardex. No se elimina ni reescribe evidencia financiera.

Prueba HTTP real `apps/api/src/tests/phase5-reversal-recheckout-e2e.ts` usando otra base clonada `phase5_reversal_test`: siete débitos de venta → siete reversiones → siete débitos de nuevo cobro → siete reversiones en reapertura → siete débitos del último cobro; reapertura duplicada rechazada; **cierre final $82.000, diferencia $0**, sin perder movimientos. Test `phase5-reversal-fixed-e2e.log` **PASS**.

Prueba unitaria dedicada `cash-reconciliation.automatic-sale-reversal.spec.ts`: cubre dobles reversas, los tres tipos de reversión y ajustes manuales auténticos/digitales. **5 pruebas nuevas + 2 existentes (7/7) PASS**.

## 4. QA, seguridad, despliegue

- Suite ampliada después del arreglo financiero: **20 suites / 209 pruebas PASS**, incluyendo ventas con ajustes, KDS servido, caja y cierres, compras, SOFIA, permisos y reportes. Log `.../phase5-e2e/phase5-financial-fix-20-suite-regression.log`.
- API y Web TypeScript y ESLint código modificado PASS.
- Solo bases con nombres `*_test` bajo host local en Docker efímero; los scripts HTTP rechazan explícitamente la conexión a otras bases y requieren integraciones externas desactivadas.
- Backup anterior: `/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-phase5-e2e/dev-before-phase5.dump`, SHA256 verificado y contenido `pg_restore -l` inspeccionado.
- Clon de código para SOFIA y corrección financiera: `/home/wundah/inventario-phase5-sofia-isolated-20261122`. Parches aplicados al código habitual únicamente después de `git apply --check`.
- Servidores habituales conservan **42 migraciones**, PostgreSQL mismo contenedor. Solo API/Web son reconstruidas y actualizadas con manifiesto de desarrollo para la nueva versión.
- **Estado intencional de la base habitual:** 38 productos, 19 insumos, seis recetas vigentes (20 líneas), 17 ventas, 62 comandas, 220 movimientos, cero compras, caja antigua cerrada, ningún stock nuevo ficticio (cinco insumos nuevos y dos bebidas en 0).
- Producción e integraciones externas siguen sin tocarse.

## 5. Límites y próximos pasos

La Fase 5 confirma la lógica comercial y contable en entornos aislados representativos; no es un permiso para desplegar a producción. La **consolidación con la base productiva real** necesita auditoría de compatibilidad y mapeo de SKUs, copia/backup productivo autorizado, dry-run completo, reconciliación de saldos sin sobreescritura de valores reales, revisión comercial de precios, y validación después del corte.

**Nota operativa:** si faltan stock y precios reales para productos nuevos en producción, se deben dar de alta y conciliar por compras o conteos autorizados; nunca transferir cantidades ficticias de desarrollo.

## Cierre efectivo de despliegue y validación visual

- **Versión final dev:** `0.1.0-8f28be2db3f9-1795374716`, migraciones **42/42**.
- **Imágenes finales:** API `sha256:dc723c3159fbf8561d36004ffea8d548b21e45be72c492ba71d855e977577296`, Web `sha256:410e68855e4b6b53422cb0f9e92bda3912b29e7490de08e3642d4398461ec086`.
- **Canary de imágenes:** Web `/login` HTTP200, `/version` build coincidente, proxy API READY; API seguridad y autenticación sin token HTTP401. Pruebas contra PostgreSQL desechable, sin integraciones externas.
- **Despliegue:** cambió únicamente `API_IMAGE` y `WEB_IMAGE` en configuración del desarrollo habitual; contenedor PostgreSQL **mismo ID** y sin restaurar/recrear.
- **Auditoría postdespliegue de solo lectura:** 38 productos, 19 insumos, 6 recetas y 20 líneas, 17 ventas históricas, 62 comandas, 220 movimientos, cero compras, cero conteos nuevos, 1 caja cerrada y 0 cajas abiertas; todos los cinco insumos nuevos y dos bebidas en 0; 0 stocks propios indebidos de PREPARED; 0 borradores SOFIA en desarrollo.
- **Prueba real de navegador:** página `/login` renderizada con controles de acceso, build/42 migraciones y proxy API READY. Todas las rutas sensibles comprobadas sin token respondieron HTTP401.
- **Salud final:** API/Web/PostgreSQL HEALTHY. Finalizadas las pruebas se detuvieron **únicamente** los contenedores canary y el PostgreSQL desechable `2x1-phase5-e2e-pg-20261122`; los servicios habituales siguieron saludables.
- **Scripts y regresión conservados:** `apps/api/src/tests/phase5-operational-e2e.ts`, `apps/api/src/tests/phase5-reversal-recheckout-e2e.ts`, `apps/api/src/tests/phase5-sofia-inventory-contract.ts`, `apps/api/src/modules/cash-register/cash-reconciliation.automatic-sale-reversal.spec.ts`.
- **No hay autorización implícita de producción.** Falta por separado el trabajo de compatibilidad/migración con los datos reales y una verificación humana comercial/operativa de la interfaz autenticada con roles.

**Resultado definitivo: Fase 5 funcional y técnicamente aprobada en desarrollo; producción sigue intacta.**
