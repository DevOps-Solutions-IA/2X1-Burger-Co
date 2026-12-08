# Validación de laboratorio: avisos transaccionales e inventario móvil

Base del cambio: `8225d38`. No hay migraciones nuevas ni cambios a la caja o al receptor de cierre.

- En operación normal, los cuatro avisos se vinculan al número normalizado del pedido o, en una venta sin pedido, al número de la venta. El mismo número en la cuenta conectada apunta al mismo chat de WhatsApp. No se lee el CRM, el consentimiento ni el historial de conversaciones para decidir el envío.
- Se mantienen la política del canal, las barreras del proveedor, el aislamiento de la lista restringida de laboratorio, los límites, los registros y la deduplicación. Si se modifica el destino después de la captura, el aviso no se envía al destino anterior ni se reenvía automáticamente. No se reprocesan avisos históricos por instalar la corrección.
- Se ajustó el texto del estado automático y el historial de salida de cocina del domicilio. En Productos e Insumos, el botón principal puede ampliar su altura y ocupa una fila propia en móvil.

Evidencia: pruebas de API, PostgreSQL aislado, adaptador QR y journal reales con socket simulado, pruebas UI de WhatsApp y pantallas de Chromium de 320, 375, 390, 430 y 1440 px. La corrida amplia del navegador conserva tres fallos de altura de listas ajenas al cambio (390, 430 y 844 px), reproducidos con la prueba anterior en rutas sin cambios. No se ha verificado Safari en un iPhone ni la recepción real en WhatsApp. No se activó ni se publicó esta revisión.
