# ADR FC05 · Avisos transaccionales automáticos

Estado: adaptador QR integrado; candidato aislado, NO-GO para producción hasta aceptación real. Base `414ba72af208ab02436e1d4627e06d0ce082de62`.

## Inventario

| Frontera | Base inspeccionada | Cambio FC05 |
| --- | --- | --- |
| POS y liquidación de pedido | `SalesService.createInTransaction`, `OrdersService`, `WhatsappPaidSaleNotifications`; la venta PAID reconcilia sus pagos | Dos usos independientes. Compra adjunta el PDF canónico; pago confirma el pago con texto fijo. Si ambos están activos son dos contenidos explícitos, con una sola copia del PDF y una confirmación por venta, incluso con pagos divididos. |
| Cocina | `markOrderServed` confirma SERVIDA mediante CAS y mantiene el estado financiero cuando corresponde; `onTakeawayServed` y `onDeliveryServed` son posteriores al commit | Mostrador y domicilio capturan en la transición de cocina. Para el aviso de domicilio, SERVIDA es salida de cocina y no afirma asignación, transporte físico ni entrega. |
| Domicilio | `PrismaDeliveryWorkflowRepository` persiste el evento IN_TRANSIT; Orders tiene consecuencias históricas diferidas | IN_TRANSIT conserva su significado logístico y no genera un aviso FC05. Dedup de salida de cocina por pedido. La cuenta, el cálculo logístico y el contrato Phase A conservan su comportamiento. |
| Caja | `CashRegisterService.close` captura el snapshot canónico y el grupo para la ruta V4 | Captura del snapshot y de la selección del grupo para la nueva ruta. |
| Autoridad | Control plane, política global del canal y selección de grupo son settings privados. SecureCommand, handlers y sender QR amarran ejecución y firma V1–V4 a aprobación, lease, payload y cuenta. | Contrato FC05_AUTOMATIC_V1 independiente. Settings administrativos determinan preferencias, cupos y destinatarios. Se exige autorización externa de despliegue con vigencia, ámbito, cuenta, política y época. |
| Destinatario | El flujo anterior usa conversación y evidencia inbound/outbound. CRM conserva identidades y versiones de consentimiento. | Identidad verificada, coincidencia inequívoca, consentimiento SERVICE/WHATSAPP y cuenta verificada. La outbox guarda la vinculación transaccional, con su versión de consentimiento. |
| Outbox, QR y evidencia | `NotificationIntent` materializa comandos; QR diferencia incertidumbre y mantiene eventos de proveedor. | Tabla y máquina de estados propias. Aceptación y entrega son estados diferentes. La transición anterior al I/O queda duradera. Un proceso que muere con intento abierto deja un resultado desconocido y consume su clave. |

## Decisión operativa

Capturar solo desde transiciones comerciales nuevas y dentro de su transacción. El capturador obtiene los hechos desde Prisma; ninguna API recibe cuerpo, número, grupo o fuente arbitrarios para enviarlos. La configuración y la autorización son independientes. La selección de destinatario, fuente y su hash quedan fijados. Una clave estable distingue cada evento, y un recordatorio usa una clave separada bajo el mismo pedido. Se revalida todo antes del proveedor; se conserva el estado terminal y se rechaza cualquier nuevo intento ante incertidumbre.

La reserva externa debe consumir de forma irreversible la clave y cuota antes del I/O, incluso si se restaura la DB. El transporte debe vincular la misma reserva con la sesión QR actualmente verificada, mantener el fencing hasta completar el I/O y exponer evidencia autenticada de proveedor. El adaptador QR está registrado, usa archivos privados de autorización y un journal externo con reserva exclusiva, fsync y bloqueo fail-closed. Se mantiene desactivado por defecto. El canal original y el lector de evidencia V1–V4 conservan su frontera.

## Migración y reversión

1. Aplicar solo en PostgreSQL descartable para validar el cambio. Migración aditiva con dos tablas, índices y restricciones; sin actualizaciones de datos existentes, backfill ni creación de autorización o política inicial.
2. El despliegue exige autorización inicial de instalación, custodia externa de reserva y revocación, decisión de activación separada y evidencia de integración. La configuración administrativa sola no concede permiso de envío.
3. Para revertir, revocar la época externamente, detener el worker automático y conservar las tablas y las evidencias. Los intentos con I/O posible se conservan como desconocidos. Restaurar la aplicación anterior conserva las preferencias y el historial anteriores; no se eliminan tablas ni se vuelven a encolar registros FC05.

## Integración del transporte QR
- FC05_AUTOMATIC_TRANSPORT_ENABLED=false por defecto. No puede coexistir con la activación transaccional V1–V4 ni con el sender legacy.
- La autoridad de despliegue lee solo clave pública fijada por huella, epoch y grant firmado; la identidad del despliegue deriva del SHA del candidato, digest de imagen e identidad del journal externo. La firma inicial autoriza el canal para los eventos definidos, no cada mensaje. La vigencia máxima actual del contrato es 90 días; revocación por cambio de época.
- En alcance acotado, el grant vincula también IDs de clientes y hashes de teléfonos normalizados, grupo y máximos de negocio/destinatario. La selección administrativa no amplía una concesión restringida.
- El sender revalida hechos comerciales, consentimiento, selección del grupo, cuenta, lease, documento y payload; reserva cuota e idempotencia fuera de la DB antes de llamar a Baileys. Una reserva incierta nunca se reintenta automáticamente.
- Los recibos individuales provienen de messages.update; los de grupo provienen de message-receipt.update autenticado, excluyendo el propio dispositivo. Un recibo de grupo acredita al menos un miembro, no a todos.
- La operación diaria solo necesita las preferencias y conexión ya habilitadas. La aceptación real se realiza en un laboratorio aislado, sin copiar sesiones privadas ni reutilizar permisos V4 vencidos.

## Operación normal y cierre de inventario V2
- La modalidad de aceptación firmada se conserva para laboratorios acotados. En la instalación normal, FC05_AUTOMATIC_TRANSPORT_ENABLED=true y FC05_AUTOMATIC_OPERATIONAL_ENABLED=true seleccionan una autoridad administrativa permanente, derivada de la política auditada de configuración y de la cuenta QR verificada. No se solicitan firmas, grants temporales, aprobaciones por mensaje ni ventanas de autorización.
- El modo normal conserva la verificación del destinatario, consentimiento de servicio, canal/grupo configurado, revisión de política, fencing del propietario QR, idempotencia externa duradera, límites técnicos de protección y tratamiento de resultados inciertos. No activa ni reutiliza el sender legacy. Los eventos terminales no se reenvían. El journal se conserva entre versiones.
- Caja crea una captura de stock contable (INVENTORY_OPENING) en la transacción de apertura o reapertura. El cierre diario captura el inventario principal y bebidas según el ledger de descuentos de venta no revertidos de la sesión y las cantidades de jugos/batidos de líneas pagadas, con componentes de bundle versionados si existen. Las entradas, ajustes, mermas y otros movimientos son globales al intervalo; el saldo registrado no es conteo físico. Las cantidades no disponibles no se convierten en cero de apertura. Se conserva el último conteo físico efectivamente registrado, sin confundirlo con el saldo.
- La captura de cierre permanece inmutable; el PDF histórico enviado previamente no se reemplaza ni se reenvía. La vista previa de este cierre antiguo es una reconstrucción de consulta, separada del informe firmado/capturado originalmente.
- El modo operativo no se activa en producción por el mero hecho de superar un laboratorio; se requiere aceptación del candidato exacto y despliegue controlado.
