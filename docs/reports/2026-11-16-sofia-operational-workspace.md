# SOFIA: alineacion operativa y verificacion local

## Alcance y fuente

VERIFIED sobre `/home/wundah/inventario-local-integration`, rama
`fix/delivery-jamundi-address-discovery-20261108`, HEAD
`8f28be2db3f96cf7f09817dc02ac50de36c0cbb3` con cambios locales preservados.
No se trabajo sobre main ni se revirtieron cambios anteriores. Sin commit,
push, merge ni CI remoto nuevo. No se tocaron otros worktrees.

## Inventario de rutas

| Ruta | Resultado |
| --- | --- |
| `/sofia` | Resumen, datos reales y restricciones explicitas; supervision no equivale a permiso de enviar. |
| `/sofia/performance` | Actividad y alcance de metricas; aprobacion de una decision no implica ejecucion. |
| `/sofia/validation` | Revisiones de solicitudes y casos; acciones originales, versionado y aprobaciones preservados. |
| `/sofia/conversations` | Bandeja y detalle compactos, filtros/paginacion de la muestra disponible e identidad protegida. |
| `/sofia/safety` | Controles, pausas, parada de emergencia, alertas y registro. |
| `/sofia/whatsapp-qr` | Conexion junto al QR, permisos/confirmaciones originales y bloqueo efectivo de envio. |
| `/sofia/crm` | Resumen de relaciones y seguimientos. |
| `/sofia/crm/customers` | Directorio real y busqueda. |
| `/sofia/crm/customers/[customerId]` | Ficha y paneles, notas, tareas, etiquetas, consentimientos e historial. |
| `/sofia/crm/pipeline` | Oportunidades, seleccion de cliente/etapa y transiciones. |
| `/sofia/crm/tasks` | Alta, estado, filtros y seguimientos. |
| `/sofia/crm/segments` | Segmentos y creacion. |
| `/sofia/crm/campaigns` | Borradores y bloqueo de envio comprobado, nunca exito ficticio. |
| `/sofia/customers` y detalle | Redirecciones canonicas conservadas; ID codificado en la ruta de detalle. |

## Correcciones funcionales

- Nueve contratos de escritura CRM separados de los modelos completos de lectura.
  Se validan los wrappers CREATED/UPDATED/DETERMINISTIC_REPLAY reales y sus
  entidades; no se inventan relaciones ni conteos ausentes.
- Aprobacion de comando: la respuesta es una aprobacion, no un comando. Se exige
  estado APPROVED antes de confirmar el resultado.
- Estado QR deshabilitado aceptado como dato valido, sin flexibilizar flags de
  produccion/envio/automatizacion.
- Cache particionada por actor y permisos. La respuesta QR se aplica a la clave
  del iniciador capturada al comenzar, incluso si cambia la cuenta despues.
- Relaciones y timeline se invalidan al guardar; consultas activas con intervalos
  acotados. Reintentar errores solo reconsulta, nunca repite mutaciones.
- Origen/motivos compatibles con DTO; referencias estables por borrador y nuevas
  referencias tras guardar otra nota. Recuperacion de asignacion de etiqueta sin
  crearla de nuevo tras un fallo parcial.
- El navegador detecto una regresion del candidato: formulario y tablero de
  oportunidades compartian clave React. Se separaron claves create/board, sin
  forzar estado de exito. El mismo flujo que fallaba guardo y cerro correctamente
  despues de reconstruir. La evidencia previa `failure.*` es diagnostico resuelto,
  no resultado vigente.
- Encabezados y navegacion con tokens existentes; errores de permisos diferenciados,
  estados vacios reales, foco y navegacion por teclado en ficha del cliente.

## Evidencia ejecutada

| Verificacion | Resultado |
| --- | --- |
| `node --test apps/web/tests/*.test.mjs` | 604 PASS, una omitida, cero fallos. |
| Arquitectura/seguridad SOFIA existentes | 17 PASS. |
| Backend CRM, RuntimeSafety, QR y separacion de funciones | 77 PASS. |
| Web lint/typecheck | PASS. |
| Web Docker build | PASS, imagen final indicada abajo. |
| API HTTP real + PostgreSQL real + navegador | 33 comprobaciones PASS. |
| Dependencias produccion `pnpm audit --prod --audit-level=low` | Sin vulnerabilidades conocidas. |
| Secret scan del repositorio y `git diff --check` | PASS. |
| Trivy aprobado en el repositorio, DB actualizada | HIGH=0, CRITICAL=0, imagen exacta validada. |
| SBOM instalado | CycloneDX, 49 componentes. |

Las 33 comprobaciones incluyen 13 rutas a 1440 y 390 px, validacion de escrituras
contra respuestas HTTP reales, creacion de tarea/oportunidad desde la UI, dos
notas consecutivas persistidas, tabs por teclado, redirecciones y error/reintento.
Sin excepciones JS ni desbordamiento horizontal detectados.

Runner: `infra/testing/sofia-operations-browser-review.cjs`.
Evidencia local: `test-results/sofia-operations-review/` con `report.json`, 26
capturas, scan y SBOM. Datos sinteticos solo en DB desechable en tmpfs, puerto
loopback 55469. No se reseteo una base existente. Ese contenedor fue eliminado
al detenerlo; no se conservaron datos ni servicios de prueba activos.

Trivy emitio advertencia de version Alpine ausente en su lista EOL. Se conserva
esa limitacion del scanner aprobado; no hubo excepcion ni allowlist de CVEs.

## Runtime instalado

- Web LOCAL: `sha256:ab8dba47a936de77e1a7d0888a853143b44aef842a23821757067daf4c14b091`.
- Baseline Web retenida: `sha256:4cd230f90ad54c74fba9cf7052bd25433215289ba613049d70c6894f53a8646b`.
- API preservada: `sha256:74342be75fcbfd2d08c0f01aff7524f3ad46ba28e03993896a494c4314c2124a`.
- Solo se cambio WEB_IMAGE y se recreo Web con `--no-deps`. API y PostgreSQL
  mantuvieron sus instantes de inicio; sus contenedores estan healthy.
- Web login HTTP 200. API readiness READY con frontera local 41/41.
- Revision: `http://localhost:3301/sofia`, CRM `/sofia/crm`, canal `/sofia/whatsapp-qr`.

## Limites vigentes

La bandeja muestra la muestra acotada entregada por la API, no un historial
ilimitado. Las metricas agregadas pueden incluir pruebas y no se etiquetan como
operacion productiva. No se agrego una autoridad de negocio ni un sistema paralelo.

Canal QR local preparado para descubrimiento receive-only; vinculacion fisica y
envios del canary no acreditados. El ejecutor criptografico canary sigue pendiente.
Canal conectado, envio autorizado y automatizacion son estados distintos.

PRODUCTION_ACCESSED=false. PRODUCTION_MODIFIED=false. REAL_MESSAGES_SENT=0.
Bold, envio general, auto reply, Auto Safe y ejecucion productiva permanecen
bloqueados por politica. Sin cambios de backend, schema, migraciones, POS,
Caja ni identidad visual global en esta intervencion.

Estado: PANEL_SOFIA_VALIDADO_E_INSTALADO_SOLO_LOCAL.
