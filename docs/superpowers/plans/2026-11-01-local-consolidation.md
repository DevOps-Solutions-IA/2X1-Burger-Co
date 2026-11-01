# Consolidacion local y GitHub

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Una linea de trabajo verificable y una aplicacion local coherente, preservando bases y trabajo de otros agentes.

**Architecture:** PR #59 concentra CRM y correcciones verificadas. Los PR sustituidos se cierran sin borrar ramas. API/Web locales deben compartir SHA; conservar bases y rollback local.

**Tech Stack:** pnpm, Next.js, NestJS, PostgreSQL, Docker, GitHub Actions.

**Spec:** Decision owner en esta sesion: cerrar lineas redundantes, validar local y GitHub, conservar usuario local existente.

## Global Constraints

- Sin produccion, activacion, mensajes, cobros ni migraciones nuevas.
- No eliminar worktrees, archivos owner, evidencia, ramas ni volumenes.
- Una sola autoridad de integracion; subagentes de auditoria solo lectura.
- No llamar PASS a gates pendientes o no ejecutados.

## Review Focus

- Cambios unicos de PR cerrados deben quedar identificados y recuperables.
- No mezclar SHA API/Web.
- Conservar identidad y password del usuario local, sin imprimir hashes.
- Preservar RuntimeSafety, RBAC y datos de otros agentes.
- Detener instancias antiguas solo despues de validar el reemplazo y conservar rollback.

## Tasks

- [x] Auditar PRs, CI, stacks y presencia del usuario local con subagentes.
- [ ] Cerrar PR redundantes con comentario y ramas intactas; conservar #59 como integracion.
- [ ] Reparar fallos reales en #59 y revisar diff de forma independiente.
- [ ] Ejecutar gates locales y CI completo del SHA final.
- [ ] Preparar stack localhost coherente conservando datos y usuario.
- [ ] Validar health, readiness, navegador, contratos y flags OFF.
- [ ] Retirar del uso stacks duplicados sin borrar bases ni evidencia.
- [ ] Entregar URL unica, estado GitHub y reporte de limitaciones verificadas.

## Evidencia previa al candidato final

- VERIFIED: #38 y #42 cerrados con trazabilidad, sin borrar ramas.
- VERIFIED: expediente de #58 y cobertura CI de #57 incorporados en rama candidata.
- VERIFIED: cuenta owner localizada en copia local de inventario_postgres_data; no se imprimieron hashes ni passwords.
- VERIFIED: DB final aislada reconciliada 92 tablas / 27354 filas, frontera 38, sin seed/reset.
- VERIFIED: auth original falla con pool=3; fix test-only pasa dos veces, sin cambiar assertions/timeouts.
- VERIFIED: 116 suites / 1004 ejecuciones de pruebas pasan en bloques locales; no equivale a casos unicos ni CI completa.
- VERIFIED: nuevos harness de #39 preservan escenarios y bloquean envios reales; 10+5 tests pasan.
- VERIFIED: auditoria dependencias y secret scan pasan; contratos Node 95/95 antes de agregar regression backlink.
- BLOCKED: CI anterior falla; falta corrida completa del SHA final.
- BLOCKED: responsive CRM bajo correccion; API/Web finales aun no arrancados.
