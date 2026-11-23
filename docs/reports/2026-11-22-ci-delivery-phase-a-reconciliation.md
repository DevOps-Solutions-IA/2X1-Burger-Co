# CI del PR #64 — conciliación del test de comprobantes de domicilio

**Fecha de validación:** 22/11/2026, hora Colombia.
**Rama:** `integration/preprod-unified-20261122`.
**CI observado:** GitHub Actions, run `45086896743`, quality.
**Resultado anterior:** pasó el control de integridad del propietario y compilaciones API/Web; falló `Delivery Phase A` con 10/11 tests porque una prueba esperaba el transporte heredado retirado.

## Comparación del código anterior y el actual

El test `apps/api/src/tests/delivery-receipt-phase-a.spec.ts` esperaba que `WhatsappService.sendDeliveryOrderSummary()` rechazara con `WHATSAPP_LEGACY_TRANSPORT_RETIRED`. El código consolidado ahora delega en `WhatsappTransactionalDocumentProducer.enqueueOrderReceipt()`, que no abre sockets ni envía mensajes: primero evalúa identidad de destinatario, política y documento canónico; registra una intención gobernada (`SUPPRESSED` o `PENDING`) y devuelve siempre `sent: false`. La interfaz de compatibilidad tampoco declara `success: true` por aceptar una solicitud.

La expectativa de rechazo absoluto era la de la implementación anterior y dejó de representar el contrato nuevo. **No se cambió el servicio de producción** para hacer pasar la prueba.

## Revisión y corrección

Se sustituyó exclusivamente ese caso por una validación del comportamiento autorizado:

- El resultado de dos solicitudes sucesivas indica `success:false`, `sent:false`, estado gobernado y nunca una entrega confirmada.
- Las solicitudes quedan bloqueadas o sujetas a aprobación, o se reconcilian como ya solicitadas/resultado incierto, sin conferir autoridad para enviar.
- Como máximo una intención de documento por orden; no aumenta el número de registros de mensajes WhatsApp salientes.
- Ningún evento `DELIVERY_RECEIPT_INITIAL_SENT` es registrado.
- Se conservan `revision` y `status` de la comanda.
- El test no invoca Baileys ni un proveedor externo.

## Evidencia reproducida en entorno aislado

- PostgreSQL 16-alpine temporal, puerto loopback separado `55543`, credenciales efímeras, nombre de base `preprod_delivery_phasea_test`.
- Aplicación de migraciones Prisma a esa base: PASS. La base/contendor de QA se desmontó tras las pruebas.
- `delivery-receipt-phase-a.spec.ts`: **11/11 PASS**.
- `whatsapp-transactional-document-producer.spec.ts` + `whatsapp-outbound-safety.spec.ts`: **24/24 PASS**.
- Typecheck API: PASS.
- ESLint focalizado: PASS.
- `git diff --check`: PASS.

**Pendiente:** publicar esta corrección en la rama del PR y repetir GitHub Actions. No se ha autorizado fusionar a `main` ni modificar producción. El catálogo comercial definitivo continúa siendo la referencia, y sus SKU/stock productivos requieren conciliación separada.
