# Autoridad del canal WhatsApp desde Configuracion

USER_DECISION: Configuracion es la autoridad del canal; SOFIA es consumidor,
no propietario. Continuar en el worktree de integracion sin commits ni produccion.

## Diseno y limites

Reutilizar el socket Baileys, leases/fencing y archivos de sesion existentes.
Un modulo WhatsApp global registra esa unica instancia. SOFIA se registra como
consumidor de inbound mediante puerto, sin que el modulo de canal importe SOFIA.
La politica del canal usa clave privada propia, revision CAS y auditoria atomica;
no lee ni convierte aprobaciones/pausas del agente en permisos globales.

Configuracion administra habilitacion de recepcion, pausa, conexion, QR,
desconexion y cierre de sesion mediante endpoints globales protegidos.
Habilitar canal no significa habilitar outbound, IA o pagos. Se conservan
invariantes de identidad verificada, entorno, recepcion y autorizacion externa
de envio; no se afirma que el transporte de envio ya este implementado.

## Ejecucion

- [x] RED: pruebas de independencia de pausa/flags SOFIA, rechazo sin politica
  global y rechazo de politica corrupta.
- [x] Servicio/controller de politica global versionada con CAS/auditoria.
- [x] Puerto de inbound, unica instancia registrada fuera de SofiaModule y
  bridge del consumidor SOFIA. Sin nuevas sesiones ni sockets.
- [x] Endpoints globales de gestion de canal; tarjeta Settings sin hooks ni
  llamadas admin/sofia. No exponer discovery-result ni session auth.
- [x] Cambiar el gate QR a politica global y conservar las pruebas funcionales
  de identidad, ownership, fencing, almacenamiento y receive-only.
- [x] Revisor independiente, tests API/Web, lint/typechecks/builds y laboratorio
  PostgreSQL/browser. No escanear un QR ni enviar durante las pruebas.
- [x] Documentar que operaciones ya funcionan y que falta para envio real;
  no repetir una entrega de preferencias como si fuera activacion.

Los archivos de Prisma, migraciones, pagos, POS y release no son parte del delta.
No activar flags, no configurar secretos, no generar una nueva raiz de confianza.
