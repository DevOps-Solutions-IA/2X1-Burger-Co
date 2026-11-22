# Fase 1 — Higiene de Git, catálogo comercial aprobado y control de seguridad

**Fecha:** 22 de noviembre de 2026.
**Rama local:** `integration/preprod-unified-20261122`
**Worktree:** `/home/wundah/inventario-preprod-unified-20261122`
**Estado:** ejecución inicial verificada, **gate de incorporación de cambios de aplicación todavía abierto**.

## 1. Decisión del propietario y autoridad de datos

El archivo adjunto al chat `catalogo_productos_final(1).pdf` es el **CATÁLOGO COMERCIAL DEFINITIVO**. Se aplicará como fuente de verdad en la Fase 2 para nombres profesionales, categorías, precios, estados de venta y stock autorizado, distinguiendo cantidades compartidas y sin asignar. **La base local de desarrollo no es el catálogo real ni una fuente autorizada de precios y existencias.**

Los insumos existentes y sus identificadores, recetas e historial deberán conservarse durante el diseño de la consolidación; las reglas de palillos y empaques no se desactivarán. No se copiarán a producción datos, ventas, stocks o precios ficticios de desarrollo. No se ha modificado ningún producto o insumo en esta Fase 1.

## 2. Inventario de cambios

La fotografía original del entorno habitual comprendía **197 archivos de Git modificados y 283 nuevos**, total **480 archivos individuales**. `git status --short` resumía los 283 nuevos en aproximadamente 176 entradas; ambas cifras representan cosas diferentes.

Se creó un worktree aislado con igualdad SHA-256 del diff tracked frente al origen. Un informe de planificación se añadió posteriormente, por lo que el inventario adjunto en CSV registra **481 archivos (197 modificados y 284 nuevos)** antes de incluir el propio CSV y este informe.

Archivo individual de inventario: `docs/reports/2026-11-22-fase1-inventario-de-archivos.csv`. Cada fila incluye ruta, estado, fase responsable, tamaño, SHA-256 del contenido y señales de revisión. Los grupos incluyen catálogo/migraciones, API comercial, operaciones/caja/cocina, Web, WhatsApp/SOFIA, QA, scripts de administración y documentación.

Se repararon en el **worktree** dos símbolos importados/declarados sin uso de las pruebas aisladas `phase5-operational-e2e.ts` y `phase6-burger-consumables-e2e.ts`, sin cambiar lógica. El desarrollo habitual permanece intacto.

Los archivos con señal `NEVER_AUTO_EXECUTE_DB_SCRIPT` no son instrucciones de migración para producción; son herramientas de ensayo que requerirán revisión independiente antes de uso. Los archivos con `MANUAL_AUTHORITY_REVIEW` necesitan verificación de permisos y manejo de claves, sin ejecutar grants administrativos de manera involuntaria.

## 3. Seguridad de archivos (resultado preliminar favorable)

- Se construyó un **índice temporal de Git independiente** con los 481 archivos candidatos y se ejecutó `infra/release/secret-scan.sh`, el scanner invocado por CI. **PASS**. El índice Git real no recibió staging.
- Se escanearon adicionalmente las rutas de los 481 archivos con patrones para claves privadas, tokens de GitHub y asignaciones sospechosas. Aparecieron **13 coincidencias de variables de entorno en 11 archivos** de pruebas/scripts que, en la revisión inicial, referencian entornos o placeholders; no hubo coincidencias con patrones de tokens GitHub o material PEM.
- Esta lectura **no es todavía una certificación integral de secretos**: revisar contexto de los 11 archivos, hacer scan definitivo tras agrupar los commits, y dejar pasar la puerta CI en GitHub.
- `.gitignore` excluye `.env`, `creds.json`, sesiones, dumps y respaldos. Ninguno de los 283 archivos nuevos copiados desde el origen coincidía con los nombres sensibles prohibidos por el filtro del snapshot.
- El archivo de audio nuevo (`front-desk-bell.mp3`) acompaña un archivo de atribución CC BY 3.0. Su procedencia y licencia han sido documentadas por el proyecto; se comprobará su conformidad final al publicar el release.

## 4. Pruebas locales en el worktree aislado

| Puerta | Resultado |
|---|---|
| `pnpm install --frozen-lockfile --offline --ignore-scripts` | PASS |
| Generar Prisma Client v6.19.2 | PASS |
| Typecheck API | PASS |
| Typecheck Web | PASS |
| `prisma validate` con URL de esquema ficticia, sin DB real | PASS |
| Node Web: **673 pruebas** | **672 PASS, 1 omitida, 0 fallidas** |
| Contratos de seguridad/publicación: 14 pruebas | PASS |
| Contratos de protección DB, imágenes y publicación: 18 pruebas | PASS |
| `git diff --check` | PASS |
| Lint Web | PASS, 0 errores |
| Lint API | PASS después de retirar 2 símbolos sin uso en 2 pruebas aisladas; 13 advertencias existentes toleradas por configuración |
| Validación sintáctica de scripts Shell y Node nuevos | PASS |

Las pruebas se hicieron sin enviar WhatsApp, sin activar SOFIA, sin compras, ventas, cambios de stock ni migraciones de base. La base y los contenedores habituales permanecen fuera de este worktree.

## 5. Riesgos y acciones que aún impiden cerrar Fase 1

1. Revisar contextualmente los 11 archivos detectados por heurísticas y todos los scripts que tienen autoridad sobre bases de datos, grants y llaves.
2. Dividir los cambios en **commits por dominio**, con comprobaciones de dependencias cruzadas antes de incorporar la aplicación. Ningún commit debe romper la compilación de la rama candidata.
3. Mantener la migración 42 como cambio pendiente de la Fase 2, con dry-run de instalación inicial y actualización de la versión anterior de base en PostgreSQL aislado.
4. Validar el catálogo final sin contaminarlo con registros del desarrollo: el PDF es la especificación comercial. Las equivalencias de SKU y reglas de recetas necesitan pruebas en Fase 2.
5. Revisar en fases posteriores los 233 archivos con señales funcionales en el primer inventario (principalmente módulos WhatsApp/SOFIA y documentación); las señales son **requisitos de revisión**, no problemas confirmados.
6. Ejecutar CI completo, pruebas operativas, seguridad, staging y migración ensayada antes de PR, merge o cualquier producción.

## 6. Política de publicación

**No hacer push a `main`; no aplicar migraciones en producción; no usar datos ficticios; no enviar WhatsApp a clientes; no activar SOFIA.**

La Fase 1 genera evidencia y permite commits locales de documentación de auditoría. Los cambios de aplicación todavía deben pasar su clasificación y puertas funcionales antes de consolidarlos. GitHub, pull request, fusión a `main` y despliegue productivo están explícitamente en fases posteriores.

**Resultado de Fase 1 al registrar este informe: seguridad inicial y tipado aprobados; clasificación de archivos registrada; consolidación de código en commits por dominio y revisión de scripts pendientes.**
