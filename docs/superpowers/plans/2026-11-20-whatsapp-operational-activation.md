# WhatsApp transaccional independiente y activacion gobernada de SOFIA

## Objetivo y estado inicial

USER_DECISION: WhatsApp debe ser infraestructura del sistema, no depender de
que el agente SOFIA este habilitado. Separar facturas, comprobantes de pago,
recogida, domicilio, cierre y agente. No perder auditoria ni evidencia financiera.

VERIFIED: el control plane versionado y auditable esta implementado. Guarda
requested, no permisos efectivos. El sender actual NO esta desacoplado ni listo.
No se anuncia este plan como codigo ejecutado ni como autorizacion de I/O real.

## Fase A: autoridad compartida de canal

- Extraer la autoridad de canal del modo del agente, reutilizando providers,
  socket, binding, propiedad de sesion, leases y fencing existentes. No abrir
  otro socket ni reconectar las rutas legacy retiradas.
- Distinguir pausa/kill global del canal y pausa del agente. Deshabilitar SOFIA
  no debe bloquear comprobantes transaccionales; un kill global si bloquea todo.
- Efectivo por uso = requested + implementacion conectada + deployment aprobado
  + evidencia owner valida + binding/provider saludable + politica del dominio
  + ausencia de pausa/kill global. Desconocido o ausente significa BLOCK.
- La evidencia owner debe estar firmada, con raiz de confianza bajo custodia
  externa al editor de Settings y vinculada a entorno, release/digest, cuenta,
  uso, destinatario/limites, vigencia y nonce. Un JWT, checkbox o ownerApproved
  editable no constituye aprobacion. Deshabilitar debe ser inmediato y auditable.

## Fase B: comandos y productores existentes

- Conservar NotificationIntent/outbox, hashes, dedup, leases, limites y
  reconciliacion. Vincular uso, evento, version de politica, cuenta y destinatario
  al comando aprobado mediante datos persistidos, no contexto arbitrario cliente.
- Recogida: READY_FOR_PICKUP. Domicilio: IN_TRANSIT con evento persistido matching.
  No sustituirlo por DELIVERED ni inferir estados desde mensajes.
- Factura/comprobante: generar desde Sale/OrderTicket y renderer canonico.
  Crear el intent en la transaccion correspondiente a la evidencia comercial.
  Completar transporte de PDF privado/medios sin URL SSRF ni enlace sin control.
- Confirmacion de pago: solo desde evidencia financiera canonica y confirmada.
  UNKNOWN_RESULT no puede producir un comprobante que afirme pago aprobado.
  WhatsApp no confirma, cobra ni modifica pagos.
- Cierre: usar cierre persistido, renderer y observaciones existentes; grupo
  verificado y destino protegido. No usar un enlace de invitacion como transporte.
- Mantener SERVICE/MARKETING separado de la finalidad funcional. Prohibido usar
  una autorizacion transaccional para campanas, auto reply o Auto Safe.

## Fase C: controles de activacion y prueba

- Completar el ejecutor canary ya iniciado: fachada journal + PG, epoch externo,
  root enrolada, firma externa, TTL pre-I/O, cuota de intentos y cierre confiable.
- Probar caidas entre persistencia/envio, timeout, aceptacion desconocida,
  concurrencia, rollback/perdida del ledger, replay, expiracion y revocacion.
  Un UNKNOWN_RESULT requiere reconciliacion, nunca reenvio automatico.
- Binding fisico receive-only primero, con cuenta controlada. Validar allowlist
  positiva/negativa, duplicados, reconexion, consentimiento y handoff.
- Solo despues de evidencia completa: canary nuevo, hasta dos intentos, un
  destinatario controlado, 15 minutos y apagado automatico. Firma/ventana reales
  requieren interaccion owner; no reutilizar una autorizacion expirada.
- Validar por separado cada uso y su documento/plantilla, sin clientes reales.
  Mantener Bold, auto reply y Auto Safe apagados. No desplegar produccion.

## Fase D: SOFIA, despues del canal

- Corregir lectura de pagos de la fachada 410 a lectura canonica.
- Sustituir checks constantes por evidencia del candidato, y separar consultas
  de prompts de mutaciones de mantenimiento; conservar evidencia historica.
- Verificar prompt activo, catalogo/precios reales, Maxy Family, consentimiento,
  memoria y retencion. Probar IA dry-run y fronteras del guard/compositor comercial.
- Habilitar outbound supervisado como scope propio. Pedidos, pagos/Bold y
  automatizacion son fases independientes; no se habilitan por activar el canal.

## Aceptacion y entrega

Pruebas unitarias, contratos, seguridad/RBAC, integracion PG real, UI responsive,
escaneo de imagenes exactas, candidato reproducible y CI del SHA final. Ningun
gate pendiente se marca PASS. Si hace falta migracion nueva, detenerse y presentar
delta al owner antes de crearla. No resetear bases compartidas ni alterar historico.

Prompt de continuacion propuesto:

> Implementar las fases A y B del canal transaccional independiente usando las
> autoridades existentes y evidencia criptografica externa. Validar en laboratorio
> aislado sin enviar mensajes, vincular cuentas, activar automatizacion, crear pagos
> o pedidos productivos, desplegar ni migrar produccion. Completar pruebas de
> incertidumbre, cuotas, concurrencia y rollback; detenerse antes de cualquier
> I/O real o interaccion de custodia. Entregar el candidato y los gates pendientes
> sin presentar las preferencias guardadas como autorizacion efectiva.
