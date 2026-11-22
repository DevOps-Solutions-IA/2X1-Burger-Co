# Reservas, busqueda de comandas y avisos al cliente

## Alcance y estado

VERIFICADO en el worktree integrado `/home/wundah/inventario-local-integration`, sin commit, push, merge ni despliegue productivo. Esta evidencia describe el runtime local posterior al informe `2026-11-16-pos-labels-and-waiter-catalog.md`.

No se modificaron schema Prisma, migraciones, precios, recetas, reglas financieras ni flags de activacion. La base normal local sigue en 41/41, sin migraciones incompletas o revertidas.

## Mesas reservadas

- Meseros confundia ausencia de comanda con mesa libre. Ahora RESERVED no aparece como mesa asignable ni se cuenta como libre.
- Enlaces antiguos, seleccion obsoleta, guardado y reenvio de pendientes no autorizan una nueva comanda en una reserva.
- El servidor comprueba la reserva bajo el bloqueo existente de la fila de mesa. Rechaza nuevas comandas y traslados con TABLE_RESERVED.
- Una comanda legitima que ya pertenece a esa mesa conserva su servicio e historial. Reservar no borra pedidos existentes.
- POS tampoco permite evadir esa restriccion conservando una seleccion local: exige evidencia de la comanda actual en la misma mesa.

## Tarjetas y busqueda POS

- Buscador local por mesa, nombre del cliente y numero canonico de comanda, insensible a mayusculas y acentos. La busqueda no se envia en URLs ni altera carrito/seleccion.
- Domicilios y mostrador muestran Cliente y el nombre registrado. Todas las tarjetas muestran mesero o responsable segun evidencia real, sin atribuir el rol de cajero al mero creador.
- Las comandas pagadas pendientes de entrega tambien son buscables por cliente. Su contexto se obtiene desde GET /orders/pos-pending-service, restringido a admin/cashier/supervisor con orders.read.
- Esa proyeccion minima no contiene telefono, costos ni credenciales. No se amplio la proyeccion privada del televisor de cocina.
- Los codigos siguen ocultos en las tarjetas y conservados internamente para identificacion, busqueda e historial.

## Avisos gobernados

- Boton independiente a la derecha, fuera del boton de seleccion: TAKEAWAY para recogida y DELIVERY para salida.
- GET /orders/:id/customer-notification-readiness entrega plantilla del servidor, revision, destinatario enmascarado y bloqueos reales.
- POST /orders/:id/customer-notifications exige orders.read + orders.update, rol autorizado, evento compatible, revision vigente y confirmed=true. No acepta como autoridad un telefono, texto, precio o estado aportado por el navegador.
- Recogida requiere confirmacion expresa del operador; no exige pago ni marca SERVIDA. Domicilio requiere evento IN_TRANSIT persistido, version de despacho, repartidor y fecha de salida.
- La vista previa usa marca, negrillas y dos emojis discretos; no HTML arbitrario. Los motivos se traducen al lenguaje operativo.
- Runtime Safety, politica SecureCommand, binding de cuenta/conversacion, destinatario, consentimiento y handoff permanecen fail-closed. No hay wa.me, envio directo al proveedor, endpoint de activacion ni bypass por JWT admin.
- Con los gates actuales OFF: BLOCKED, sent=false y, si el operador registra la solicitud, solo SUPPRESSED terminal. No queda trabajo PENDING esperando una activacion futura.
- Solo con todos los gates verificables satisfechos se permite solicitar el circuito existente de aprobacion. APPROVAL_PENDING no significa enviado; esta capacidad no ejecuta ni envia mensajes por si misma.
- Solicitud, intent y ambas auditorias comparten transaccion. Un fallo de auditoria no deja intents huerfanos.
- Avisos manuales y automaticos de domicilio comparten la identidad del evento DELIVERY_WORKFLOW_EVENT y el bloqueo de la misma fila. SUPPRESSED no se reabre; UNKNOWN_RESULT no se reintenta ciegamente.
- TTL de solicitudes manuales: 15 minutos. La vista previa exige revision y frescura antes de solicitar.

## Evidencia ejecutada

- Frontend: 532 pruebas, 531 PASS, una omitida y cero fallos.
- API: 209 pruebas relevantes en 15 suites PASS; incluye notificaciones, outbox, idempotencia, reservas y contratos de entrega.
- PostgreSQL desechable: 107 regresiones financieras/servicio PASS y cinco pruebas de atomicidad, orden manual/automatico, concurrencia e incertidumbre PASS.
- Revision independiente: los dos hallazgos sobre transaccion e identidad duplicada fueron corregidos y revalidados. El revisor ejecuto 148 pruebas mock; no se atribuye al revisor la ejecucion PostgreSQL del lider.
- Browser real con Web de imagen candidata, API TestApp de fuente actual y PostgreSQL desechable: 23 verificaciones PASS, sin excepciones de pagina ni HTTP 500 detectados.
- Incluye reserva oculta, POST reservado rechazado, deep-link obsoleto, RBAC 403, busqueda de pagada, aviso de recogida suprimido y domicilio bloqueado antes de disponer de evidencia IN_TRANSIT.
- API y Web: typecheck, build, lint focalizado/API y lint completo/Web PASS. diff --check PASS. Secret scan de 20 archivos fuente PASS.
- Trivy de ambas imagenes exactas: HIGH=0, CRITICAL=0.

## Runtime local verificado

- API: `sha256:74342be75fcbfd2d08c0f01aff7524f3ad46ba28e03993896a494c4314c2124a`.
- Web: `sha256:4cd230f90ad54c74fba9cf7052bd25433215289ba613049d70c6894f53a8646b`.
- Imagenes locales de desarrollo con arbol dirty; no son un release aprobado de main ni evidencia de CI remoto.
- Solo se recrearon API/Web del proyecto 2x1-local-integrated. PostgreSQL y recursos de otros proyectos permanecieron fuera del reinicio.
- http://localhost:3301/pos y http://localhost:3301/waiter. API http://localhost:4300.
- Login, login mesero, Web readiness, API health/readiness: HTTP 200. Endpoints privados sin autenticacion: 401.
- WHATSAPP_PROVIDER=none; WHATSAPP_MODE=disabled. Envio real, auto reply, Auto Safe y produccion OFF; sin llave Bold.

**Pendiente externo:** vinculacion controlada y autorizacion/gates formales de envio. No se enviaron WhatsApp reales, no hubo cobros externos ni acceso a produccion. No se declara probado un envio fisico al cliente.

Capturas y resumen sanitizado de fixtures aislados: `test-results/pos-module-review/`, ignorado por Git. La base de pruebas se elimina; no se trasladan sus datos al negocio.
