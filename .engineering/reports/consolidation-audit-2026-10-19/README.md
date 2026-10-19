# Inventario / SOFIA — punto de consolidación del 19 de octubre de 2026

**Estado: inventario remoto verificado; recuperación local y cierre de Macro Phase 8 pendientes.**

Este expediente centraliza la evidencia recuperada de GitHub y la lista de material local que debe inspeccionarse. No sustituye el dossier del owner ni presenta la auditoría del PC como realizada.

## 1. Decisión y alcance

El owner solicitó reanudar SOFIA Macro Phase 8, auditar los trabajos de `inventario` y Claude Code dentro y fuera del repositorio, consolidar los resultados, integrarlos con validación y preparar el canary receive-only y el release frontend seguro.

La auditoría confirmó el repositorio privado [DevOps-Solutions-IA/2X1-Burger-Co](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co), las 135 ramas remotas preexistentes y el estado de sus PRs relevantes. La revisión documental abarcó 275 documentos recuperados sin error; el árbol Git contiene 1.943 entradas y no fue truncado. Esto no equivale a una auditoría funcional exhaustiva de todas las líneas de código o a una nueva ejecución de pruebas.

El acceso al PC no pudo comenzar: el dispositivo registrado aparecía online, pero el conector informó cuota mensual agotada antes de ejecutar el primer comando. Tras el cambio de cuenta comunicado por el owner, la comprobación de identidad del conector seguía correspondiendo a la cuenta anterior, sin cuota, y el nuevo dispositivo no figuraba en su inventario. Debe completarse la vinculación de la cuenta correcta en ChatGPT antes de inspeccionar WSL. Este informe no copia identidades de cuenta, tokens ni credenciales.

La continuación de esta auditoría no administra la meta local `/goal`: su estado persistido y las sesiones de Claude Code siguen sin verificar. La solicitud de reanudar está registrada; no se afirma que la aplicación local la haya marcado activa.

## 2. Baseline remoto verificado

| Elemento | Evidencia |
| --- | --- |
| `main` auditado | [`c06db9454a2081f7acb40526dff7b9d2f28ae0a5`](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/commit/c06db9454a2081f7acb40526dff7b9d2f28ae0a5) |
| Árbol de producto | `2423023a0d577092de5889656653f39c5446437c` |
| CI existente | [38097296593](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/actions/runs/38097296593), evento `push`, intento 1, mismo SHA |
| Resultado CI | `quality`, `artifact`, `ephemeral-e2e`, `recovery-drill`, `canary-rollback`: 5/5 SUCCESS |
| Fecha de esa ejecución | 2026-10-11, 00:06:29–00:50:41 UTC; consultada de nuevo el 2026-10-19 |
| Migraciones en source | 39 archivos `migration.sql`; migraciones aplicadas en el PC o producción: no verificadas |
| Dossier aportado | `.engineering/reports/development-dossier-2026-10-19`, ausente del árbol de este main; contenido local no leído |

La referencia SHA/CI aportada por el owner coincide con GitHub. La integridad y el contenido del dossier todavía requieren lectura local. Los cinco jobs acreditan sus suites sobre ese commit; no prueban qué versión ejecuta el restaurante hoy ni que todos los specs del repositorio estén incluidos.

## 3. Trabajo ya integrado y cambios de dirección

| Trabajo | Trazabilidad | Interpretación vigente de la fuente |
| --- | --- | --- |
| Macro Phase 8 / núcleo CRM | [#23](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/23) | Fusionado. La presentación original tuvo cambios posteriores. |
| Reversión y reinicio de presentación | [#26](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/26), [#27](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/27) | Explican por qué el frontend original de Phase 8 no debe restaurarse completo. |
| Sugerencias supervisadas de IA y correlación | [#31](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/31) | Implementación fusionada; la operación física conserva sus gates. |
| Seguridad A64–A74 y dependencias de autorización | [#40](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/40) | Correcciones consolidadas; el guard de 19 suites permanece en CI. No certifica todo el catálogo histórico Round 5. |
| Reintegración SOFIA / CRM / SecureCommand admin | [#45](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/45) | Torre de Control y CRM reintegrados, con validación histórica en laboratorio aislado. |
| Descubrimiento de identidad WhatsApp | [#52](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/52) | Discovery implementado, deshabilitado por defecto y prohibido en producción. QR físico y canary actual aún no certificados aquí. |
| Protección de reasignación de repartidor | [#53](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/53) | Rescate revisado de un trabajo histórico. |
| Ejecución de comandos de notificación | [#55](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/55) | Wiring rescatado y corregido tras revisión. Mantiene deuda de presupuesto temporal antes de outbound. |
| Tema, jerarquía y controles WhatsApp | [#56](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/56) | Es el contenido del main auditado. Incluye controles conectados a los endpoints existentes. |

Se preserva la diferencia entre integración de código, publicación de artefactos, despliegue y activación física. Ninguna de esas transiciones se deduce automáticamente de la anterior.

## 4. Inventario de ramas y decisiones de recuperación

| Relación Git con el main fijo | Cantidad |
| --- | ---: |
| Idéntica (`main`) | 1 |
| Ancestro / detrás | 45 |
| Delante sin divergencia | 0 |
| Divergente | 89 |
| Total auditado | 135 |

Las cantidades corresponden al corte previo a las ramas de esta auditoría. No representan porcentajes de avance del producto. Las 89 divergencias no son 89 implementaciones pendientes: Git conserva historias anteriores a squashes y rescates selectivos.

Pruebas de equivalencia que evitan regresiones:

- El árbol completo del HEAD de #56 es idéntico al árbol de main. No debe reintegrarse su rama otra vez.
- El árbol de #42 es idéntico al HEAD final de #40, que es ancestro de main.
- Las 17 suites originales A63/A65/A67/A69/A71/A73 presentes en el tip A74 coinciden 17/17 por blob con main. Es verificación de conservación, no una nueva ejecución.
- Los cuatro archivos de `docs/repository-professionalization` coinciden con main.
- La rama antigua `feat/sofia-a-ux-architecture` conserva 48 blobs iguales, 33 diferentes y un componente retirado (`console-theme.ts`) entre 82 archivos comparados. Las diferencias deben evaluarse contra las reintegraciones #45/#56; no sustituir la UI actual con ese árbol antiguo.

La clasificación completa, con SHA, merge-base, ahead/behind, PRs y límites, está en [branches.json](branches.json). Las [equivalencias de árboles](branch-equivalence-evidence.json) y [comparaciones de blobs](priority-branch-reconciliation.json) conservan la evidencia detallada. No se borraron ramas ni se reescribió historia.

### PRs que permanecían abiertas al iniciar la auditoría

| PR | Situación comprobada | Tratamiento |
| --- | --- | --- |
| [#38](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/38) | Corrección principal recuperada por #53; no mergeable contra su base actual informada por GitHub | Reconciliar evidencia y cobertura; no fusionar la implementación antigua. |
| [#39](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/39) | Wiring recuperado y corregido por #55; dos harness antiguos ausentes de main | Revisar y adaptar únicamente cobertura útil. Un harness espera `FAILED` durante aprobación pendiente, contrario al contrato corregido por #55. |
| [#42](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/42) | Draft deliberado de validación; equivalente ya integrado por #40/#41 | Preservar trazabilidad. No tratarlo como una funcionalidad pendiente ni fusionarlo por estar verde. |

Estas PRs no fueron cerradas o modificadas durante el inventario. Sus CI históricos no validan un nuevo candidato de integración.

## 5. Hallazgos con trabajo concreto pendiente

### Cobertura de las regresiones rescatadas — GH-AUD-006

En el CI del baseline faltan dos suites existentes:

- `apps/api/src/modules/notifications/notification-command-execution.service.spec.ts`.
- `apps/api/src/modules/delivery-operations/delivery-workflow.lifecycle.integration.spec.ts`.

Se comprobó su ausencia en la enumeración de [ci.yml](../../../.github/workflows/ci.yml) del baseline, en el conjunto adicional del runner E2E y en los logs de `quality`. Como control, `delivery-assignment-command.handler.spec.ts` sí está enumerado y se ejecutó. La corrección independiente se publicó en borrador como [PR #57](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/57), HEAD `b58ddafbb840d2f5146948765672a46a91fec539`, para descubrir y ejecutar exactamente ambos specs en PostgreSQL efímero. Su revisión independiente y validación estática pasaron.

El primer [CI del candidato, 39331533371](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/actions/runs/39331533371), terminó en `FAILURE` el 19 de octubre a las 21:58:08 UTC, cinco segundos después de crearse. `quality` devolvió cero pasos y ningún runner identificado; los otros cuatro jobs quedaron `SKIPPED`. El check anuncia dos anotaciones, pero el conector no permite leer ese endpoint y no hay logs recuperables (`404 BlobNotFound`). La causa concreta sigue sin determinarse: no se atribuye a código, cuota o facturación. Las dos suites no llegaron a ejecutarse. El hallazgo permanece abierto y la PR en borrador hasta resolver el diagnóstico, obtener CI satisfactorio e integrar el candidato.

### Presupuesto de aprobación humana — GH-AUD-007

[#55](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/55) documenta una limitación pendiente: hasta cinco minutos de ventana de aprobación humana frente a tres intentos y cinco segundos de espera genérica. Un intent puede quedar en `UNKNOWN_RESULT` alrededor de diez segundos y requerir reconciliación manual si la aprobación llega después. No fue reproducido de nuevo durante esta auditoría. Debe resolverse antes de activar outbound; por sí solo no impide preparar el canary receive-only.

### Protección de main — GH-AUD-001

La API de [main](https://api.github.com/repos/DevOps-Solutions-IA/2X1-Burger-Co/branches/main) devuelve `protected:false`, enforcement `off` y cero contexts requeridos. La consulta de rulesets devuelve 403 e indica una limitación del plan. El workflow valida código, pero la política no está impuesta por una protección efectiva de rama observada. Este trabajo no cambia plan, visibilidad, permisos o protecciones; el release necesita resolver o decidir ese control mediante el proceso del owner, sin omitir CI.

### Publicación y runtime — GH-AUD-008

La última publicación GHCR exitosa observada es [37551929545](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/actions/runs/37551929545), del 7 de octubre, para `b7c4766cdaa864e659b9e860acecc177c98d16ed`. Las siete ejecuciones manuales retornadas no muestran publicación de `c06db945` ni ejecución de CD Staging. Esto no excluye despliegues por otra vía. La identidad de los contenedores debe obtenerse del PC antes de proponer promoción o rollback.

### Coordinación histórica desactualizada

`docs/sofia-current-state.md` se encabezaba con el candidato del 6 de octubre; `phase-08/phase-result.json` conserva CI pendiente; `master-status.json` conserva el corte de agosto; `GLOBAL_STATUS.md` y `ROADMAP.md` todavía relatan ausencia de remote y CI en julio. El nuevo encabezado del estado enlaza este corte sin cambiar los resultados históricos.

El PRD de Ralph tiene 7 historias abiertas, 2 en curso y 1 terminada. El reporte Claude Direct del 9 de julio declara que completó el trabajo de Ralph sin actualizar deliberadamente ese PRD; después hubo más rediseños. Por eso esas casillas no son nueve tareas nuevas del producto. La fuente y el criterio de cada historia deben compararse con el código y las PRs actuales antes de reanudarla. Véanse las ocho discrepancias de [recovery-map.json](recovery-map.json).

## 6. Mapa de recuperación del PC

[recovery-map.json](recovery-map.json) enumera 17 objetivos y 47 familias históricas de evidencia temporal. Todos los objetivos locales están marcados con su procedencia y estado de existencia no verificado.

Prioridad inicial:

1. Leer `/home/wundah/inventario`, sus instrucciones, HEAD, rama, upstream, estado tracked/untracked, stashes, reflogs y worktrees asociados, antes de cualquier consolidación.
2. Leer y verificar el dossier `.engineering/reports/development-dossier-2026-10-19`, incluidos hashes, fuentes y ausencia de secretos.
3. Localizar directorios relacionados fuera del checkout por identidad de repositorio y referencias: canary QR, revisiones de Phase A, Phase 5/6, artefactos de auditoría y sesiones Claude/Ralph de este proyecto.
4. Registrar cada unidad de trabajo con ruta, autor/procedencia, baseline, cambios, pruebas y relación con main. Separar contenido ya integrado, equivalente, obsoleto, recuperable y aún sin validar.
5. Revisar el estado de la meta local y de procesos existentes antes de reactivarlos; no lanzar un segundo implementador sobre el mismo worktree.
6. Preparar cambios únicos y completos por dominio en ramas aisladas, con pruebas aplicables, revisión independiente y CI. Conservar cambios del owner y evidencia original.

`sofia-phase2-preprod-20261006` está documentado como destruido, y los worktrees Phase 1/2 como eliminados tras sus merges. La falta de esos recursos no demuestra pérdida. Las rutas `/tmp` son pistas históricas; no se asume que sigan existiendo. Los logs crudos, secretos, QR y autenticación de sesión se mantienen privados; GitHub recibe únicamente código y evidencia sanitizados.

## 7. Secuencia hasta el cierre solicitado

| Paso | Condición de salida |
| --- | --- |
| Recuperación local | Mapa real completo de worktrees, cambios y sesiones; dossier revisado |
| Consolidación | Ningún cambio único omitido; ninguna implementación obsoleta reintroducida |
| Validación | Pruebas relevantes, regresión y CI sobre el candidato exacto; fallos resueltos o gate concreto documentado |
| Merge | Scope revisado, main y head revalidados, checks vigentes, sin fuerza ni omisión de controles |
| Canary receive-only | Artefacto exacto, cuenta/sesión vinculadas, QR físico del owner, allowlist, inbound real controlado, `SENT=0`, sin acciones financieras |
| Release frontend | Identidad de fuente/artefacto/runtime, compatibilidad de migraciones observada, canary, health, reconciliación y rollback verificables |

La implementación de discovery #52 permite preparar la obtención de identidad sin inventar el `@lid`. La interacción física no puede sustituirse con pruebas simuladas. Outbound, respuestas automáticas, pagos reales y otras capacidades sensibles conservan sus gates propios definidos por [AGENTS.md](../../../AGENTS.md) y [CLAUDE.md](../../../CLAUDE.md).

## 8. Archivos de este expediente

| Archivo | Contenido |
| --- | --- |
| [manifest.json](manifest.json) | Baseline, alcance, estados verificables, límites y hashes SHA-256 de los archivos acompañantes |
| [branches.json](branches.json) | 135 ramas preexistentes y su clasificación contra el main fijo |
| [branch-equivalence-evidence.json](branch-equivalence-evidence.json) | Equivalencia de árboles y fuentes Git |
| [priority-branch-reconciliation.json](priority-branch-reconciliation.json) | Blobs comparados de seguridad, UX histórico y documentación |
| [github-evidence.json](github-evidence.json) | Checks exactos, ocho hallazgos, PRs y límites del inventario remoto |
| [github-prs-audit.json](github-prs-audit.json) | Metadatos sanitizados de 33 PRs consultadas; sin cuerpos, identidades ni enlaces de sesión |
| [recovery-map.json](recovery-map.json) | Objetivos locales, diferencias documentales, fuentes y orden de recuperación |

No se declara GO global, canary formal aprobado, despliegue completado ni auditoría del PC realizada. El punto de control permite continuar desde evidencia verificable y conservar íntegro el trabajo pendiente de recuperar.
