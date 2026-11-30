# Documentos transaccionales privados

## Contratos de integracion

`WhatsappTransactionalDocumentService(prisma, moduleRef)`:

```ts
generateForIntent(intent: NotificationIntent): Promise<{
  bytes: Buffer;
  fileName: string;
  sha256: string;
} | null>
```

`WhatsappTransactionalDocumentProducer(prisma, audit, outbox, documents, policy)`:

```ts
enqueueSaleReceipt(saleId, actorId, client?: Prisma.TransactionClient,
  options?: { recipientPhone?: string }): Promise<TransactionalDocumentRequestResult>
enqueuePaymentReceipt(saleId, actorId, client?: Prisma.TransactionClient): Promise<TransactionalDocumentRequestResult>
enqueueOrderReceipt(orderId, actorId, client?: Prisma.TransactionClient): Promise<TransactionalDocumentRequestResult>
enqueueCashClose(cashSessionId, actorId): Promise<TransactionalDocumentRequestResult>
```

Todos los resultados llevan `sent: false`. `APPROVAL_PENDING` significa intent
persistido para aprobacion posterior, nunca mensaje enviado. Con `client` se usan
exactamente la transaccion del caller, su outbox y auditoria, sin transaccion anidada.
Sin `client` se abre una transaccion. Los errores de auditoria se propagan.
Los callers financieros deben esperar el productor dentro de su transaccion y no
silenciar errores de persistencia. No se cambia ningun importe ni estado financiero.

El telefono explicito solo existe en `enqueueSaleReceipt`: si contradice el
almacenado, se bloquea antes del enqueue; si falta el almacenado, exige conversacion
unica con cuenta vinculada verificada y politica autorizada. Nunca modifica Sale.
Tambien se bloquea si contradice el telefono del pedido canonico vinculado.

El wiring de providers, hooks Sales/Orders, facade y transporte corresponde al agente
principal. Este directorio no activa workers ni configura modulos centrales.

## Mapeo canonico verificado en codigo

| Evento | Uso | Fuente / renderer |
| --- | --- | --- |
| SALE_RECEIPT | invoice | Sale pagada / SalesService.generateReceiptPdf(id) |
| PAYMENT_RECEIPT | paymentReceipt | Sale pagada / SalesService.generateReceiptPdf(id) |
| INVOICE | invoice | Sale pagada o cuenta Delivery vigente / renderer correspondiente |
| READY_FOR_PICKUP | orderReady | Sin documento: null |
| IN_TRANSIT | deliveryDispatch | Sin documento: null |
| CASH_CLOSE | cashClose | Bloqueado: CASH_CLOSE_VERIFIED_GROUP_AUTHORITY_UNAVAILABLE |

`INVOICE` es el nombre del evento de negocio, no evidencia de factura fiscal.
No se encontro entidad/renderizador fiscal independiente. No se inventa esa relacion.
No existe modelo `OrderPaymentSale`: la relacion es `OrderTicket.sale`,
`Sale.orderTicketId`, `Sale.payments` y `SalePayment.paymentIntent` cuando corresponde.

Ambos metodos canonicos devuelven `Promise<Buffer>`. La resolucion es lazy mediante
import dinamico y `ModuleRef.get(..., { strict: false })`, sin inyectar Sales/Orders
en constructores. Se usa `renderCanonicalDeliveryReceiptForIntent`, cuyo `skipAudit: true`
evita registrar una nueva generacion historica al obtener el documento vigente.

## Invariantes

- Fact envelope: `usage`, `documentSource: { kind: SALE | DELIVERY_ORDER, id, version }`,
  `documentBindingHash`, body fijo y su SHA-256, identidad/cuenta/version de conversacion.
- Namespace del intent: `TRANSACTIONAL_DOCUMENT`; aggregate ID = source ID;
  source event = `wa-document:{kind}:{id}:v{version}:{eventType}`.
- Sale tiene version documental 1 mas binding hash de sus datos canonicos actuales;
  no se inventa un contador de versiones de ventas inexistente.
- Delivery usa `1 + count(DELIVERY_ORDER_UPDATED_RECEIPT_REFRESHED)` con filtros
  canonicos de modulo/entidad. No usa revision tecnica, ubicacion, updatedAt ni
  numero de mutaciones historicas arbitrarias. No recalcula ni suma otra vez tarifa.
- El binding hash cubre snapshot comercial canonico y se verifica antes/despues
  del renderer. Intent obsoleto se bloquea: no se transforma silenciosamente en otro PDF.
- `sha256` es el hash de los bytes efectivamente generados, no el binding hash.
  El renderer Delivery incluye hora de generacion y PDF metadata; no se promete
  igualdad binaria entre renderizados de una misma version comercial.
- Solo Sale PAID no cancelada/reembolsada con SalePayments positivos y balanceados
  contra el total puede acreditar pago. PaymentIntent vinculado debe ser SUCCEEDED,
  COP, mismo importe y pedido. UNKNOWN_RESULT/FINANCIAL_REVIEW_REQUIRED del checkout
  bloquean. Estado PAID aislado, SofiaPaymentEvent o cuerpo de cliente no prueban pago.
- Pedido pagado resuelve su Sale; sin esa relacion no se inventa recibo de pago.
  Cuenta Delivery sin pago no acredita pago y PAYMENT_RECEIPT no acepta esa fuente.
- Intent persistido, factHash integro, policyOutcome ALLOWED, cuerpo canonico y
  binding de fuente son obligatorios para generar. UNKNOWN_RESULT y terminales
  no generan. UNKNOWN_RESULT tambien bloquea nuevos intents en la pareja pedido/venta.
- SALE_RECEIPT y PAYMENT_RECEIPT se deduplican entre usos por venta/version bajo
  el mismo lock. Incluso SUPPRESSED o un cambio de requested no autorizan reenvio.
- No hay fetch de URL, media publica, almacenamiento de PDF, schema/outbox nuevo,
  mutacion financiera, envio ni dependencia de SofiaRuntimeSafetyService activo.
- No hay cuerpo libre en los productores. Eventos desconocidos son rechazados.

## Identidad y politica

`resolveTransactionalRecipient` primero usa los links persistidos del pedido.
Si no existen, los productores admiten busqueda por representaciones exactas del
telefono canonico/explicito; exige una unica conversacion. CustomerNotificationService
conserva su requisito de link de conversacion persistido. Nunca se busca la ultima
cuenta global ni se elige entre conversaciones ambiguas.

Cuenta: union de links outbound existentes y eventos inbound que coinciden con
providerMessageId de mensajes inbound persistidos de ESA conversacion, proveedor y
telefono exactos, con processedAt y accountId. Una sola cuenta; discrepancia bloquea.
La cuenta debe tener proveedor coincidente y estado VERIFIED_RECEIVE_ONLY.
Eso solo prueba binding persistido, no health/session ownership actual: el transporte
debe volver a verificar la sesion/cuenta real antes de enviar.

Readiness y request usan `WhatsappTransactionalPolicyService.evaluate`:
global channel policy + requested/per-usage + authorization.inspect + consentimiento
canonico + handoff/version. Sin gate Sofia activo ni operational=false.
RBAC/confirmacion/revision/idempotencia/auditoria del request se conservan.

## Validacion sin BD

Las suites `*.spec.ts` de este directorio y
`orders/customer-notifications/customer-notification.spec.ts` se ejecutan mediante
Jest directo, sin wrapper de migraciones/reset y con dependencias de persistencia
aisladas. Los mocks prueban codigo, no constituyen evidencia de envio o produccion.

El test PostgreSQL adicional `orders.customer-notifications.integration.spec.ts`
se adapto al constructor nuevo, pero NO se ejecuta en esta tarea porque utiliza
resetDatabase. La validacion de concurrencia PostgreSQL real y wiring final queda
para fase aislada autorizada del agente principal. No se declara CI ni produccion GO.

Evidencia local 2026-11-20:

- VERIFIED: 7 suites / 138 tests PASS: documento, productor, destinatario,
  CustomerNotificationService, Sale renderer, Sale financials y Delivery adjustments.
- VERIFIED: `pnpm --filter @inventory-fastfood/api typecheck` PASS despues de dedupe
  entre usos. `git diff --check` sin hallazgos en el alcance.
- VERIFIED: build Nest local PASS antes del ultimo ajuste de dedupe; recompilacion
  central final coordinada en serie con el agente principal para no competir por dist.
- USER_DECISION: no ejecutar BD, reset, migraciones, envio, produccion ni commit.
