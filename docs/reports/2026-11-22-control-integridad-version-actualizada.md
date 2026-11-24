# Control de integridad: versión revisada de preproducción

**Fecha:** 22 de noviembre de 2026.
**Rama:** `integration/preprod-unified-20261122`, PR #64, base `main`.
**Fotografía histórica inmutable:** `owner-source-snapshot-20261108` (176 archivos propietario + suplementos protegidos).
**Manifest de revisión nuevo:** `infra/testing/owner-parity.release-20261122.json`.
**Implementación de verificación:** `infra/testing/owner-parity.release-approval.mjs`.
**Decisión solicitada:** permitir que código más reciente supere el snapshot anterior **cuando existe comparación, pruebas y huella exacta aprobada**. No retirar protección ni hacer bypass global.

## Diagnóstico y comparación

- El CI del PR #64 falló correctamente por **74 diferencias de huella** respecto a una fotografía de noviembre 8. Posteriormente se corrigió un mock de pruebas de cocina, incorporando una diferencia adicional: **75 archivos individualmente revisados**.
- Se analizaron los diffs de la rama contra `main` por área, rutas, magnitud del cambio, puntos nuevos de control y pruebas disponibles, sin reemplazar automáticamente los hashes históricos.
- Clasificación de los 75 cambios aprobados: **31 cocina/comandas**, **13 domicilios**, **12 caja/recibos**, **9 POS**, **4 configuración**, **4 dependencias**, **1 esquema Prisma** y **1 informes financieros**.
- El manifiesto nuevo registra para cada archivo: ruta exacta, SHA-256 **anterior**, SHA-256 **nuevo**, clasificación, razón del cambio y una lista de evidencias. Ningún comodín, directorio completo ni excepción sin hash está permitido.
- El manifiesto queda adicionalmente anclado al SHA-256 `946f613cf7d68e8d239c186d419f675c03584552faa6423d0cc0bcd7b9d3ef98` dentro del test. Cambiar una sola aprobación requiere actualizar deliberadamente tanto el manifiesto como su verificación.
- El commit original comparado es `95753cc844d1b36042b182ab7d3093f294aeb37b` (revisión posterior: un mock en el worktree, también protegido).
- El archivo `infra/testing/owner-parity.fixture.json` **no fue modificado**; se preservan su baseline y su fingerprint histórico.

## Comportamiento de seguridad comprobado

La nueva función `inspectReviewedRelease` **ejecuta primero el control heredado**, nunca lo omite. Un desajuste puede aceptarse solo cuando coincide exactamente con uno de los 75 SHA-256 previamente documentados y tiene una clasificación/evidencia válida.

- Archivos nuevos, rutas fuera del repositorio, comodines, hashes incorrectos, motivos insuficientes o pruebas inventadas: **rechazados**.
- Si falta un archivo, cambia su contenido tras la aprobación, se duplica una excepción o se cambia la fotografía histórica: **rechazado**.
- Cada uno de los 75 archivos fue sometido a mutación simulada: **75 rechazos correctos**.
- Las pruebas históricas de límites y errores del control anterior continúan funcionando.
- **Pruebas del control:** 17/17 PASS, sin alterar las condiciones del baseline 176.

## Pruebas que respaldan la nueva revisión

- Comandas y cocina: **166/166 PASS**, incluidas transiciones SERVIDA, separación financiera, snapshots y roles.
- Domicilios/proveedores: **75/75 PASS**, incluidos presupuestos de Google y proveedores.
- Caja/reportes: **113/113 PASS**, incluida la prueba de concurrencia en PostgreSQL aislado.
- Versión consolidada previa: Web/contratos **679 PASS**, WhatsApp/backend **493 PASS**, TypeScript y lint API/Web PASS, build API/Web PASS.
- Migraciones Prisma: **42 instaladas desde cero**, **41→42** e idempotencia PASS en contenedores temporales.
- `pnpm audit --prod --audit-level=low`: sin avisos locales; no reemplaza análisis de GitHub.
- Los endpoints reales, SOFIA y WhatsApp no se tocaron; no hubo envíos ni operaciones de compra/venta.

## Requisitos pendientes antes de producción

1. Publicar el commit de revisión y hacer que GitHub Actions reejecute el **control completo** y el resto de pipelines en la misma rama.
2. Ejecutar y corregir las pruebas que CI pueda revelar tras superar la barrera inicial.
3. Conciliar el catálogo comercial definitivo con las claves SKU, recetas e inventario **productivos reales**; no derivarlos de los datos de desarrollo ni ejecutar seeds automáticos.
4. E2E autenticado y respaldo/restauración productivos ensayados en staging, aprobación humana, revisión del PR y GO/NO-GO.

**Conclusión:** la regla antigua deja de bloquear cambios nuevos comparados y aprobados, pero sigue fallando ante cualquier cambio ulterior no autorizado. Esto **no autoriza una fusión automática** ni un despliegue productivo.
