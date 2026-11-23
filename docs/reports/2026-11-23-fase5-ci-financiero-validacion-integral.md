# Fase 5 — Reparación del CI financiero sin alterar producción

**Fecha:** 2026-11-23. **Repositorio:** DevOps-Solutions-IA/2X1-Burger-Co. **Rama:** `integration/preprod-unified-20261122`. **PR:** #64, en borrador. **Entorno productivo:** NO TOCADO. **SOFIA:** desactivada.

## Diagnóstico comprobado en GitHub Actions

Ejecución fallida: [CI #45186383012](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/actions/runs/45186383012), paso 40 `POS adjustment integrity (isolated job-local database)`. De 14 suites financieras, 12 pasaron y 2 fallaron, con **4/252 casos fallidos**.

- `orders.recovery-financial-safety.spec.ts` (2 fallos): Prisma `Timed out fetching a new connection from the connection pool` (límite **3**, espera **10 s**) en la consulta a `pg_stat_activity` que observa dos transacciones con bloqueo de fila. Se necesitaba una conexión adicional para liberar la transacción retenedora.
- `sales.global-adjustment.integration.spec.ts` (2 fallos): la transacción retenedora expiró después de **10 s** cuando el observador no pudo obtener una conexión, provocando `Transaction already closed`.
- Las suites previas de concurrencia, pagos canónicos, 94 pruebas críticas, seguridad PR#40 y la prueba de tres comandas simultáneas sí habían pasado en esta ejecución de GitHub.

**Causa:** agotamiento del pool de la base temporal de prueba durante la propia instrumentación de la carrera. **No se justifica** omitir los asserts, incrementar los tiempos productivos ni modificar la semántica de reversión financiera.

## Solución de alcance mínimo

`infra/testing/pos-adjustment-ci.mjs` deriva **exclusivamente** de la identidad estrictamente aprobada del job de GitHub un `TEST_DATABASE_URL` para la base `pos_global_adjustment_quality_test` y añade `connection_limit=12&pool_timeout=30`. Se mantienen los controles que rechazan máquina, usuario, puerto, nombre de base o URL productiva/ajena.

`infra/testing/pos-adjustment-ci.test.mjs` valida por igualdad los tres únicos parámetros autorizados (`schema=public`, `connection_limit=12` y `pool_timeout=30`), además de los controles de identidad originales.

No cambia `OrdersService`, `SalesService`, los DTO, stock, caja, inventario ni los contenedores operativos.

## Pruebas ejecutadas

| Evidencia | Resultado |
|---|---|
| PostgreSQL 16 aislado, base descartable con nombre `*_test` | PASS |
| 42 migraciones Prisma desde cero | PASS |
| Mismas 14 suites financieras completas del CI con `--runInBand --detectOpenHandles` | **14/14 PASS** |
| Casos individuales del bloque financiero | **252/252 PASS** |
| Guardas de identidad y migración del ejecutor POS | **11/11 PASS** |
| Paridad de propietario con enmiendas encadenadas | **21/21 PASS** |
| API TypeScript, compilación y ESLint | PASS, 13 advertencias existentes sin errores |
| Web TypeScript | PASS |
| Escaneo de secretos y `git diff --check` | PASS |

Evidencia local: `/tmp/2x1-phase5-pos-full-isolated-701514.log`, final `PHASE5_POS_ALL_SUITES_ISOLATED_PASS` / `PHASE5_POS_EXIT=0`. El contenedor PostgreSQL y su base temporal se eliminaron al terminar.

## Protección histórica de 176 archivos

El guard conservó sin modificar el manifiesto original de release (SHA256 `946f613cf7d68e8d239c186d419f675c03584552faa6423d0cc0bcd7b9d3ef98`) y su enmienda inicial de fase 5 (SHA256 `7c90fb50babbc50d26f35b2d7eb2671047ff2b76a57f0bd0b8e7ee23c9303a90`). La nueva enmienda `infra/testing/owner-parity.phase5-financial-20261123.json`, con módulo `owner-parity.phase5-financial.mjs`, enlaza el segundo manifiesto mediante SHA256, declara como base el commit `41f03f67d34703f94db12b86f69eb76152c75f19`, y acepta hashes exactos de **solo dos archivos** del arnés financiero. Las nuevas pruebas rechazan ausencia de archivos, cambios no autorizados, comodines, duplicados, alteración de hashes, cadenas rotas o pruebas no validadas.

## Puertas obligatorias para cierre

1. GitHub Actions debe aprobar de verdad todos los flujos independientes y el `CI/quality` del nuevo commit, incluida la regresión POS completa.
2. Deben ejecutarse y aprobar **artifact**, **ephemeral-e2e**, **recovery-drill** y **canary-rollback**. Un job omitido sigue siendo pendiente; no se considera verde.
3. Validar alertas de Dependabot y conciliar inventario real con catálogo comercial antes de cualquier producción.
4. Mantener PR #64 en borrador hasta revisión/autorización humana explícita para `main`, producción y WhatsApp real. SOFIA es una fase separada y permanece OFF.

**Estado:** NO-GO hasta la validación completa de GitHub; este informe confirma las pruebas locales, no predice un resultado de CI aún no ejecutado.
