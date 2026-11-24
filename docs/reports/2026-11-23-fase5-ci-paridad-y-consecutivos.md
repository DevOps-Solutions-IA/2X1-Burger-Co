# Fase 5 — Continuación del CI crítico y paridad inmutable

**Fecha:** 23 de noviembre de 2026. **Rama:** `integration/preprod-unified-20261122`. **PR:** #64, en borrador. **Entorno operativo:** desarrollo local 3301; ninguna acción sobre producción, `main`, API, PostgreSQL, WhatsApp real ni SOFIA.

## Evidencia de reparación operativa

- Commit `34babf150c860883a476af9e6015648ee892ff77`: límite de espera transaccional de creación de comandas ampliado, sin cambiar bloqueo consultivo PostgreSQL ni consecutivo global.
- `apps/api/src/modules/orders/orders.consecutive-lock.integration.spec.ts`: una transacción retiene el bloqueo durante 7 segundos; tres altas concurrentes MOSTRADOR/MESA/DOMICILIO devuelven HTTP 201, numeración 001–003 sin duplicados y tres filas, exclusivamente en PostgreSQL 16 desechable.
- `apps/api/src/tests/app.critical.spec.ts`: una prueba SANDBOX usa un SKU sintético comercial `CMB-DOS-POR-UNO` con una receta que copia la fixture previamente existente de `HAMB-2X1`, en DB `*_test`. No introduce datos ni recetas ficticias en inventario operativo, ni modifica reglas/activación SOFIA.
- Evidencia ejecutada en aislamiento: **94/94 pruebas críticas PASS**, **2/2 bloqueantes iniciales PASS**, prueba nueva de concurrencia **1/1 PASS**. TypeScript y ESLint sin errores (advertencias preexistentes), escaneo de secretos y política de workflow PASS.
- `pnpm audit --prod --audit-level=low` local: `No known vulnerabilities found`. Las alertas de Dependabot de la rama predeterminada requieren su propia evaluación; no se han ocultado.

## Bloqueante posterior del CI: paridad de propietario

GitHub Actions del commit `34babf1` aprobó `Approved Commercial Catalog` y `Phase 4 WhatsApp Receive Only`. En `CI` y `Phase 3 Operations`, el guard de 176 rutas detectó `HASH_MISMATCH` exclusivamente en los dos archivos esperados:
- `.github/workflows/ci.yml`: SHA256 anterior aprobado `daf3e2d2680835c3ef4271f1929c06fdf1493cf01f2ea01e7a8e2e70383b1b61`; nuevo `ea99b695f54fffd493180fa79f30d42cc667e7b2d1ab76a8dddd3dec73aee07b`.
- `apps/api/src/modules/orders/orders.service.ts`: SHA256 anterior aprobado `ca1a075324913c12f735b8940f185bb3665af02435f2c2e978b25fca60acfecb`; nuevo `85bdc14196f73603cfe9c63415ec8d91137594970ae0220aa2fde9b8f8460a09`.

En lugar de relajar o eliminar el guard, se agregó una **enmienda estricta para exactamente estos dos archivos**: `infra/testing/owner-parity.phase5-amendment-20261123.json` + `infra/testing/owner-parity.phase5-amendment.mjs`, encadenada criptográficamente al registro inicial `owner-parity.release-20261122.json` (SHA256 `946f613cf7d68e8d239c186d419f675c03584552faa6423d0cc0bcd7b9d3ef98`), el cual conserva sus 75 aprobaciones. La enmienda se ancla al commit fuente `34babf1` y a pruebas específicas, sin exenciones por patrones. La prueba existente se extendió para preservar 176 rutas y rechazar cambios posteriores o no relacionados. Resultado local **19/19 PASS** (incluye 14 mutaciones maliciosas de la enmienda y verificación de cambios no autorizados).

## Puertas restantes

1. Verificar CI de GitHub completo con este nuevo hash, incluyendo E2E, SBOM/artefactos reproducibles, restauración y rollback reales. El guard no reemplaza estas pruebas.
2. Mantener catálogo comercial y saldos reales sin intervención automática; las recetas pendientes necesitan formulación aprobada.
3. Verificar recepción/avisos WhatsApp con autorización específica; SOFIA sigue apagada.
4. Revisión humana final y autorización explícita antes de tocar `main` o producción.

**Dictamen:** integración aún `NO-GO` para `main` y producción hasta cerrar todos los trabajos de GitHub y las conciliaciones de datos.
