# Cocina incremental sobre la comanda original

## Decision del owner

USER_DECISION: el mesero guarda la comanda por el flujo habitual. No existe una accion nueva de adicion. POS, meseros y factura mantienen todos los productos. Solo la TV debe mostrar las cantidades de preparacion aun no servidas para la misma mesa.

Ejemplo de aceptacion: dos combos ya servidos; el mesero aumenta a tres. La TV muestra un combo para la misma mesa, no los tres. La comanda completa conserva tres. Bebidas no generan trabajo de cocina.

## Diagnostico verificado

VERIFIED: `markOrderServed` guarda estado, revision y `servedAt` de toda la orden. No guarda composicion ni cantidades servidas. `replaceItems` y `syncWaiterOrder` borran/recrean renglones; sus identidades y timestamps no prueban que un producto sea nuevo. Limpiar solamente `servedAt` reenviaria lo ya preparado.

VERIFIED: la TV ordena por `openedAt` y el sonido deduplica por `order.id`. Una ronda nueva de la misma comanda requiere identidad y hora propias, no una comanda duplicada ni una revision financiera como senal de sonido.

VERIFIED: auditor independiente Zeno confirmo la falta de persistencia suficiente. Ejecutado por el revisor: 39/39 pruebas actuales de audio/cola. Esas pruebas NO demuestran la funcionalidad incremental propuesta.

## Cambio autorizado exclusivamente en local

MIGRATION_REQUIRED=true. Frontera local actual: 40. Nombre propuesto: `kds_incremental_preparation` para una futura migracion 41.

Delta aditivo propuesto en `OrderTicket`, sin backfill ni defaults que inventen evidencia:

```prisma
kitchenServedSnapshot Json?     @map("kitchen_served_snapshot")
kitchenPendingSince   DateTime? @map("kitchen_pending_since")
```

El snapshot versionado conserva cantidades decimales exactas por producto/notas/modificadores canonicos, sin precios. `null` es evidencia desconocida, nunca cero servido. No se usa frontend, timestamps de items ni auditoria historica para fabricar este dato.

## Integracion despues de autorizacion

1. Guardado y SERVIDA usan el mismo lock de orden, revision esperada y evidencia durable. Clientes actuales envian revision; las APIs antiguas conservan compatibilidad mediante revision capturada en servidor ANTES del lock y CAS obligatorio. No equivale a versionado del carrito legacy. Ajustes de total siguen exigiendo revision/requestId explicitos. No cambian el cobro ni crean otra comanda.
2. La proyeccion de TV calcula actual menos servido por firma de preparacion. POS/meseros/factura siguen recibiendo la composicion completa.
3. Al pasar de cero pendiente a pendiente nuevo se fija hora de ronda; nuevas cantidades mientras ya hay pendiente se acumulan sin cambiar su prioridad. Audio deduplica la ronda, no cada refresh, nota o cobro.
4. SERVIDA captura bajo lock exactamente la composicion vigente. Una solicitud vieja no puede retirar cantidades agregadas posteriormente.
5. Reducir cantidades pendientes no debe modificar lo ya servido. Cambiar/eliminar una firma ya servida requiere conflicto explicito, no reenviar ni rebajar silenciosamente el baseline.
6. Preservar notas/modificadores en hidratacion, DTO y reemplazo; actualmente el recorrido de edicion puede perderlos. No duplicar autoridad financiera ni permitir editar PAID fuera del flujo de reapertura existente.
7. Legado sin baseline: tratamiento explicito pendiente de autorizacion. No backfill, no borrado ni inferencia desde la comanda actual.

## Pruebas requeridas

- Servida mas combo nuevo; mismo producto 2 a 3 muestra 1; comanda completa sigue 3.
- Adicion mientras existe pendiente, firmas/notas distintas, reduccion pendiente y rechazo de alteracion de lo servido.
- Guardar/servir concurrentes en ambos ordenes, revisiones obsoletas y reintentos sin duplicacion.
- Reapertura/cobro independientes; bebidas sin trabajo ni alarma de cocina.
- Nueva ronda FIFO/audio, reload/restart/reconexion, snapshots duplicados y legado desconocido.
- POS, meseros, factura, stock, caja, pagos, auditoria y permisos sin regresiones.

## Estado y limites

USER_DECISION: autorizacion explicita recibida mediante respuesta "Autorizar unicamente en local". Migracion 41 aditiva autorizada para pruebas y aplicacion SOLO LOCAL; sin modificar datos historicos ni produccion. Implementacion en curso, todavia no instalada en el runtime.

USER_DECISION: produccion fuera de alcance. Sin activacion de Bold, WhatsApp outbound o auto reply. Sin commit, push o merge.

## Cierre verificado

VERIFIED: implementado y probado sobre migracion41, aplicada solo a bases locales nuevas/desechables. Backend578/578, Web275/275, E2E46/46 y helpers41/41 PASS. Las mismas imagenes ae46 fueron instaladas en localhost3301/4300 mediante switch guardado. Nueva base local41 vacia, base original40 y sus92 tablas preservadas. No se transformaron registros historicos ni se invento baseline para null. El tratamiento legacy continua fail-closed y no se autoriza reparacion automatica.

VERIFIED: /TV muestra solo preparacion pendiente, meseros/POS/factura conservan comanda completa. Nueva ronda de la misma mesa probada mediante guardado real del mesero, audio una vez por ronda y reconexion silenciosa. Nota operativa: nueva base sin saldos ni caja abierta requiere carga inicial legitima antes de consumir inventario. Puesta en marcha fisica de altavoz/TV y jornada de8h no certificadas por pruebas digitales.

Fuente actual de evidencia: .engineering/reports/kitchen-tv-2026-11-04/RESULTADO_KDS_INCREMENTAL.md. No commit/push/merge ni acceso/activacion productiva.
