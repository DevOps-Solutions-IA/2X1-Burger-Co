# SOFIA Operational Workspace Implementation Plan

**Goal:** Alinear todas las rutas SOFIA/CRM con la identidad de Caja/POS y su uso operativo, sin activar proveedores ni degradar controles.

**Architecture:** Conservar rutas, queries tipadas, contratos y autoridades backend. Reutilizar Card/Button/campos y tokens actuales; encabezados compactos y mensajes operativos. Separar actividad de pruebas de operacion real, estado de canal de permiso para enviar y errores de ausencia de datos.

**Tech Stack:** Next.js, React, TypeScript, React Query, Tailwind y componentes actuales.

## Limites

- Sin produccion, migraciones, pagos, envio, automatizacion, activacion ni cambios de POS/Caja.
- Sin commits/push/merge en este alcance. Preservar todo trabajo previo del worktree integrado.
- No reemplazar endpoints ni agregar estado financiero/autorizacion local.
- Cero datos de negocio ficticios en rutas activas; fixtures solo en tests aislados.

## Responsabilidades

- Lead: inventario de rutas, resumen, componentes SOFIA compartidos, navegacion, queries y contratos si un hallazgo lo requiere.
- Noether: controles y vinculacion WhatsApp, sin llamar connect ni enviar.
- Harvey: CRM y formularios, conservando identidad protegida y bloqueo de campanas.
- Goodall: conversaciones y su detalle, sin envio.
- Sagan: actividad, revisiones/comandos y casos.
- Mencius: auditoria independiente de seguridad/contratos, solo lectura.
- Kepler: cobertura y navegador con datos sinteticos en DB desechable.

## Tareas

- [x] Leer politica y levantar inventario de paginas, componentes y queries.
- [x] Corregir estado operativo del resumen y copy de navegacion sin cambiar rutas.
- [x] Unificar encabezados y estados de carga/error/permiso/reintento.
- [x] Revisar controles/WhatsApp y poner vinculacion operativa junto al QR.
- [x] Revisar conversaciones, CRM, actividad, aprobaciones y casos.
- [x] Verificar contratos contra rutas reales y resolver hallazgos sin reducir seguridad.
- [x] Ejecutar pruebas, lint, typecheck/build y revision independiente.
- [x] Validar navegador desktop/mobile y publicar imagen exclusivamente local.

## Resultado verificado

- 604 pruebas Web PASS, una omitida; 17 pruebas de arquitectura y 77 regresiones backend PASS.
- 33 comprobaciones con API/PG/navegador reales PASS, incluidas 13 rutas a 1440/390 px, escrituras y dos notas consecutivas. Fixtures exclusivamente en PostgreSQL desechable tmpfs, eliminado al terminar.
- Corregidas respuestas de nueve escrituras CRM, aprobacion de comandos, actualizacion QR por actor y colision de claves entre formulario/tablero de oportunidades.
- Imagen local `sha256:ab8dba47a936de77e1a7d0888a853143b44aef842a23821757067daf4c14b091`; scan de esa identidad exacta: cero HIGH/CRITICAL. SBOM instalado de 49 componentes.
- Solo Web local actualizado. API y PostgreSQL normales conservaron sus instantes de inicio; readiness READY, 41/41. Sin produccion, envios ni pagos.
- Informe: `docs/reports/2026-11-16-sofia-operational-workspace.md`.

## Criterios

- La ausencia de pausa nunca se etiqueta como envio/automatizacion activa.
- Las metricas agregadas que incluyen pruebas no se presentan como ventas/clientes reales.
- Error de consulta no se presenta como cero resultados; 401/403 tienen estado propio.
- Confirmar acciones solo tras respuesta valida; no inventar exito ni ocultar UNKNOWN_RESULT.
- Respetar PII y mantener vigentes todos los controles de proveedor y autorizacion.
