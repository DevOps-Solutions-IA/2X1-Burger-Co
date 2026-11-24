# Fase 5 — Remediación acotada de CI integral PR #64

## Evidencia de la ejecución fallida

- GitHub Actions: https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/actions/runs/45285620341
- PR: https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/64
- Commit anterior: `345ef491467a0a416c62099ed07d14b8c4f66675`
- Resultado: quality PASS, artifact PASS, recovery-drill PASS, ephemeral-e2e FAIL, canary-rollback FAIL.

### Causa 1 — distinta imagen de ejecutor

Los registros prueban que artifact y recovery-drill construyeron en Ubuntu 26.04.1 (ubuntu-latest), mientras que ephemeral-e2e construyó en Ubuntu 24.04.5; ese trabajo rechazó el SHA256 de identidad cruzada. Los cinco trabajos pasan ahora por ubuntu-24.04, que es también el ejecutor ya validado para la instalación de Chromium. El control SHA256 de contenido, configuración, RootFS y SBOM se conserva íntegro. No hay desactivación, downgrade ni excepciones para hashes divergentes.

### Causa 2 — seed del candidato sobre migraciones de baseline

La primera instalación de canary-migrate aplica el esquema del release baseline 4156efdf27097463aacd6b5a73c3e103404c849c. Inmediatamente después, el script anterior ejecutaba el seed moderno y su cliente Prisma generado del esquema moderno. El cliente consultó `Product.requiresBundle`, columna que el baseline no incluía, produciendo P2022.

El script `seed-versioned-canary.sh` extrae por SHA exacto el esquema Prisma, seed y catálogo del release que se está desplegando, genera temporalmente su cliente, siembra exclusivamente la base de pruebas `inventory_fastfood_system_canary*_test`, y restaura el cliente Prisma del candidato por un trap EXIT tanto en éxito como en fallo. Los archivos originales de aplicación, migraciones y catálogo no se reescriben. Los envíos reales de WhatsApp y SOFIA siguen desactivados.

### Protección de alcance

El encadenamiento de aprobación original del propietario y sus 176 rutas permanece vigente. Un overlay de aprobación estricto incluye SHA256 de los cinco archivos modificados/añadidos, rechaza alteraciones no revisadas y comprueba que revertir exactamente los cuatro cambios de CI recupera el workflow previamente aprobado. El nuevo overlay se prueba con mutaciones deliberadas.

### Evidencia local

- 37/37 tests Node PASS, sin omitidos: owner parity, runtime candidate, secret derivation, seed histórico.
- `bash -n` y `git diff --check`: PASS.
- Pruebas reales Docker/PostgreSQL/Playwright/rollback: NO ejecutadas localmente, requieren validación del nuevo GitHub Actions integral.

### Criterio de aceptación

Solo si quality, artifact, ephemeral-e2e, recovery-drill y canary-rollback terminan en success podrá calificarse el CI técnico como verde. Fase 5 permanece NO-GO antes de esa comprobación, y la reconciliación comercial y la autorización humana siguen siendo gates independientes. Este cambio no autoriza merge a main, producción, SOFIA ni envíos reales.
