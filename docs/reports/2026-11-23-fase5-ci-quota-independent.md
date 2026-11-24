# Fase 5 — Recuperación de CI sin cuota de GitHub Actions Artifacts

**Fecha:** 23 de noviembre de 2026. **Rama objetivo:** `integration/preprod-unified-20261122`. **Estado:** candidato de preproducción; NO-GO para `main` y producción.

## Fallo observado, no supuesto

El run [45217161332](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/actions/runs/45217161332) del commit `79d59ee` completó correctamente los primeros **44 pasos del job quality**, incluidos contratos API/Web, typecheck, compilaciones, migraciones, integridad, suites operativas, Chromium y generación de SBOM. Falló al ejecutar `actions/upload-artifact` con `Failed to CreateArtifact: Artifact storage quota has been hit`; las cuatro tareas dependientes se omitieron. El inventario del repositorio en la API de GitHub Actions informó **0 artefactos**, por lo que no hay archivos eliminables que liberen inmediatamente la cuota. Las cuotas pueden tardar en actualizarse.

## Cambio delimitado

- Se eliminó la dependencia de `upload-artifact` y `download-artifact` **solo en `.github/workflows/ci.yml`**.
- El job `artifact` conserva dos compilaciones limpias independientes, SBOM, hashes de runtime, pruebas de equivalencia y archivos locales Docker verificados.
- El job `artifact` emite una **identidad SHA-256 pequeña** mediante `GITHUB_OUTPUT` con commit, manifiesto, configuración, rootfs, contenido y SBOM.
- Los jobs `ephemeral-e2e`, `recovery-drill` y `canary-rollback` reconstruyen las imágenes desde el mismo SHA y validan esas huellas antes de ejecutarse; fallan ante divergencias o ausencia de evidencia.
- Next.js usa una semilla **privada de repositorio CI-only** (`PREPROD_CI_REPRODUCIBILITY_SEED`), protegida por GitHub Actions Secrets y **no incluida en git**. Una HMAC-SHA256 con `GITHUB_RUN_ID` y `GITHUB_SHA` deriva un secreto distinto por ejecución, igual para todos los jobs de esa ejecución; nunca se imprime ni se envía a producción.
- Las huellas de evidencia de E2E, restauración y rollback se registran en logs y en `GITHUB_STEP_SUMMARY`. La publicación manual firmada en GHCR mantiene sus puertas y autorizaciones independientes.
- La aprobación de integridad continúa encadenada al manifiesto anterior; la inversión exacta de las modificaciones recupera el SHA del workflow anteriormente aprobado. No existen exenciones amplias.

## Comprobaciones locales sobre la copia del repositorio

- **33/33** pruebas Node del guard de propietario, contratos nuevos de identidad cross-job y derivación de secreto: PASS, sin omisiones.
- YAML del workflow: sintaxis y los cinco jobs requeridos: PASS.
- Inversión exacta de los cambios CI a la versión anterior aprobada: PASS.
- Las suites de navegador, contenedores, migraciones y pruebas de integración previamente aprobadas **no se reejecutaron localmente** en este cambio; GitHub debe acreditarlas sobre el commit final.

## Límites y liberación

No se ha ejecutado ningún despliegue; `main`, catálogos productivos, POS, SOFIA, WhatsApp de salida y las bases reales permanecen intactos. Los logs y sus hashes son evidencia auditable del CI, pero **no son un ZIP descargable duradero** ni un sustituto de una publicación firmada en el registro. La Fase 5 continúa NO-GO hasta que todos los jobs de GitHub se ejecuten con éxito, se concilien inventario/SKU reales, se prueben roles y exista autorización humana para fusionar.

La solución evita depender de cuota de **Artifacts**, pero aún consume minutos de cómputo de Actions; no garantiza eliminar cualquier facturación o límite del plan.
