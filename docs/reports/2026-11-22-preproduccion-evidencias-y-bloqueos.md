# Versión unificada de preproducción — validación local y bloqueos

**Fecha:** 22 de noviembre de 2026.
**Rama:** `integration/preprod-unified-20261122`
**Ámbito:** worktree aislado; **no se modificó el proyecto de desarrollo ejecutándose, main ni producción**.
**Criterio:** la aprobación de esta rama para GitHub como PR preliminar no es autorización de despliegue.

## Fuente de verdad comercial

El archivo definitivo entregado por el propietario es `catalogo_productos_final(1).pdf`, SHA-256 `5c38c214a770607785fd946c5def8ae3fe14af91474449867ad8090d48ba6de2`.

El contrato `docs/catalogo/catalogo-comercial-final-aprobado.json` contiene 68 activos, 28 inactivos, cinco excluidos y tres referencias compartidas, con nombres y precios del documento. Todos los SKU permanecen `null` hasta aprobar equivalencias; valores `Compartido`, `Por asignar` y `—` no se convierten a cero ni se duplican. El catálogo de desarrollo **no representa el comercial real**. Los insumos existentes se conservan.

**NO-GO datos productivos:** faltan la tabla de equivalencia SKU ↔ artículo productivo, la política de recetas/combos por referencia, los saldos reales y la conciliación de datos productivos con autorización. No se ejecutó seed de catálogo real ni migración de datos.

## Git y seguridad

- Fase 1: consolidación de 481 archivos clasificados en siete commits por dominio, más los commits de auditoría y del catálogo aprobado. Las fuentes corresponden al snapshot previo, con dos limpiezas de lint y endurecimiento de un script de demostración.
- Examen de secretos sobre el índice temporal de todos los archivos: **PASS**; repetido sobre la rama consolidada. No se copiaron `.env`, credenciales, respaldos ni sesiones WhatsApp.
- Un script heredado que utilizaba contraseña fija de demostración ahora genera contraseña aleatoria en runtime protegido; prueba estática correspondiente: PASS.
- Prueba de restricción a bases locales de scripts históricos: PASS; son **scripts de ensayo**, nunca migraciones productivas.
- Dependencias `pnpm audit --prod --audit-level=low`: **sin vulnerabilidades conocidas** al momento del chequeo.
- `git diff --check`: PASS.

## Compilaciones y pruebas en la rama

| Control | Resultado |
|---|---|
| `pnpm install --frozen-lockfile --offline --ignore-scripts` | PASS |
| `prisma generate`, validación de esquema y TypeScript API/Web | PASS |
| ESLint Web y API | PASS; API conserva 13 advertencias no bloqueantes |
| Build API + Web con Next.js 15 | PASS |
| Web Node tests y contratos del catálogo/scripting | 679 PASS, 1 omitido, 0 fallos |
| WhatsApp/Baileys/canal/comandas | 27 suites, 493 PASS |
| E2E lint, TypeScript y 9 guardas de aislamiento | PASS |
| Migración limpia 1→42 | PASS |
| Migración de base antigua 1→41 y upgrade a 42 | PASS |
| Reejecución de migraciones (idempotencia) | PASS |
| Vulnerabilidad de dependencias de producción | Sin hallazgos |

**Advertencia sobre Jest global:** ejecutar las 307 suites API en una sola base de pruebas no es compatible con los candados de aislamiento por fase. El primer intento sin variables de entorno fue rechazado por ausencia de `ADMIN_PASSWORD`; el segundo usó una base efímera y fue suspendido al comprobar que ciertas suites exigen nombres/puertos únicos. Estas negativas **no son pruebas aprobadas** ni implican un bug de producción. La ejecución exhaustiva deberá seguir los jobs aislados de `.github/workflows/ci.yml`; no desactivar candados.

## Restricciones que permanecen para fusionar a main

1. CI completo de GitHub (quality, artefactos, E2E efímero, recuperación, rollback) con todos los jobs verdes y revisión humana del PR.
2. Conciliación completa del catálogo definitivo contra SKU, insumos, recetas y saldos productivos, **sin importar datos de desarrollo**.
3. Smoke funcional autenticado y pruebas E2E completas en candidato inmutable y contenedores efímeros.
4. Comprobación de continuidad WhatsApp, idempotencia, roles, destinatarios y permisos; SOFIA y envíos automáticos siempre apagados en pruebas.
5. Aprobación explícita del corte, backups verificados, procedimiento de reversión, fecha y ventana de despliegue.

**Estado de liberación:** permite proponer una rama en GitHub como **draft PR para CI y revisión**, pero **NO autoriza merge a main ni despliegue de producción**.
