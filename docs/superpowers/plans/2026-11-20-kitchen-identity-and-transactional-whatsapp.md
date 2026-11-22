# Cocina y transporte transaccional gobernado

USER_DECISION: retirar referencias redundantes en cocina, destacar cliente en
pedidos no mesa y completar facturas/avisos sobre el canal global, sin activar.

## Contrato y limites

Reutilizar OrderTicket, NotificationIntent/outbox y SecureCommand. La operacion
WHATSAPP_SEND_TRANSACTIONAL es distinta del agente, pero sigue siendo operacional,
con aprobacion, leases, auditoria, resultado desconocido y evidencia owner externa.
No convertir operational en false ni volver a abrir el provider legacy.

La firma externa se vincula a release/digest, cuenta, receptor, usos y ventana;
la preparacion local limita a dos intentos/15 minutos. Cuota durable fuera del
rollback de DB, root/epoch bajo custodia externa y permiso opaco de un solo uso
antes de I/O bajo fencing. Perder custodia/host obliga a revocar epoch; no rearmar.
No activar produccion, mensajes, auto reply, pagos, cuentas ni flags durante pruebas.
Ninguna migracion nueva esta autorizada.

## Frentes de implementacion

- [x] Cocina: nombres reales/etiquetas, sin IDs redundantes; preservar mesa,
  turno, mesero, FIFO, notas, burgers y papas. Solo proyeccion necesaria para cocina.
- [x] Autorizacion: firma externa estricta, TTL, release/cuenta/receptor/uso,
  journal durable no rearmable y permiso no falsificable de un solo uso.
- [x] Transporte: unico socket QR existente, identidad verificada y fencing,
  envio texto/PDF privado; nunca URL arbitraria ni exito sin ID proveedor.
- [x] Policy y comandos: scope transaccional separado de pausa SOFIA, sin
  debilitar los demas comandos ni requisitos financieros/consentimiento.
- [x] Productores: facturas, comprobantes y avisos con documentos/estados canonicos;
  UNKNOWN_RESULT no declara pago y no permite reenvio automatico.
- [x] Revision independiente, pruebas negativas, integracion DB/browser aislada,
  builds/escaneos exactos y actualizacion local sin reiniciar PostgreSQL.

## Criterio de entrega

Separar codigo conectado y validado de activacion externa. No declarar envio real
ni binding fisico sin evidencia. No modificar historico, owner files ni main.
Conservar disjuntos los scopes de agentes; lead integra archivos centrales.

## Estado de cierre 2026-11-21

VERIFIED: los seis frentes quedaron conectados y validados en local. Evidencia:
775 pruebas backend focalizadas, 663 Web PASS/una omitida, typechecks, builds,
lint, secret scan, audit prod y 8/8 checks PostgreSQL/HTTP aislados PASS.
Imagenes locales construidas y escaneadas (0 HIGH/CRITICAL); API y Web recreados
sin reiniciar PostgreSQL; readiness READY y 41/41 migraciones en la base correcta.
Informe: [transporte transaccional](../reports/2026-11-21-whatsapp-transactional-transport.md).

## Gates de activacion

- [x] Herramienta de ceremonia de clave del owner (interactiva, fuera de Git).
- [x] Herramienta offline prepare/assemble/verify/preflight con 6 pruebas PASS.
- [x] Journal montado en `/app/data/whatsapp-transactional-journal` (0700, uid 1000).
- [x] Runbook con comandos exactos y rollback.
- [ ] Release limpio: commit en rama y rebuild con `OCI_REVISION=<sha>`.
- [ ] Firma externa del owner y binding receive-only fisico.
- [ ] Canary: maximo 2 mensajes, 1 destinatario, 15 minutos.

El agente no genera ni usa la clave privada real. La activacion fisica queda en
manos del owner segun el runbook.

BLOCKED para activar: enrolar la clave publica owner en el runtime, verificar una
firma externa real, completar el binding fisico receive-only y validar el
destinatario controlado. Sin produccion, mensajes reales, cuentas, migraciones,
commit/push/merge ni cambios en `main`.
