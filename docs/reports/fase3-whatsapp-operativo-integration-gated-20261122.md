# Fase 3 — WhatsApp operativo: integración segura en desarrollo y bloqueo de envío real

**Fecha:** 22 de noviembre de 2026
**Estado:** implementación Fases 2+3 instalada y validada en el desarrollo habitual; **envío real no autorizado / no probado**.
**Versión desarrollada y desplegada:** `0.1.0-8f28be2db3f9-1795381865`, **42 migraciones**.

## Objetivo y comportamiento instalado

- Una comanda **TAKEAWAY** marcada **SERVIDA** sale de cocina. La misma operación puede registrar el aviso `READY_FOR_PICKUP` **solo si el piloto se habilita de forma explícita**, con usuario autorizado, evento reciente y teléfono exacto permitido.
- Una comanda **DELIVERY** marcada **SERVIDA** sale de cocina, pero **no** dice «va en camino». Solo la transición real y verificada `IN_TRANSIT` puede crear ese aviso.
- El botón WhatsApp independiente de las tarjetas de comandas fue retirado, como se solicitó. La pantalla de cocina informa si un aviso sigue pendiente de aprobación o no pudo registrarse. No afirma que un aviso se envió sin prueba de entrega.
- Mensajes limpios y con primer nombre seguro: `¡Carlos! 🍔✨ Tu pedido ya está listo para recoger. ¡Te esperamos!` y `¡Carlos! 🛵💨 Tu pedido va en camino. ¡Muy pronto estará contigo!`.
- SOFIA y sus automatizaciones siguen desactivadas.

## Evidencia del bloqueo real del canal (sin mensajes)

**Al cierre de la Fase 3** la base de desarrollo habitual reporta:
- Sesión QR persistida: `QR_READY`, modo `receive_only`, sin fecha de conexión real verificada.
- **0 cuentas proveedoras verificadas**, **0 conversaciones** ligadas, **0 mensajes salientes**.
- 0 leases de propiedad de sesión QR actualmente vigentes.
- 8 intents históricos de notificación, 62 comandas, 17 ventas, 220 movimientos de inventario, todos preservados.
- La configuración actual de comandos transaccionales **exige aprobación administrativa adicional**. La acción SERVIDA todavía no equivale a una aprobación suficiente para liberar un mensaje real, y el trabajador de outbox está apagado.

**Conclusión precisa:** NO se ha demostrado envío real, recepción efectiva ni conexión activa del teléfono de pruebas. No es apropiado anunciar «autoenvío completo». Requiere primero conexión real, destinatario de prueba verificado y validación de un procedimiento de autorización operativa de un solo gesto que preserve las defensas de envío.

## Controles añadidos en Fase 3

1. **Piloto de un solo destinatario:** `WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256` debe contener el SHA-256 del número E.164 canónico sin `+`, formato Colombia `573xxxxxxxxx`. No se graba ni muestra el número en los diagnósticos. Cualquier otro número/JID/grupo/extensión falla de forma cerrada.
2. **Periodo autorizado:** `WHATSAPP_ORDER_EVENT_NOTICES_ENABLED=true` requiere además `WHATSAPP_ORDER_NOTICES_STARTED_AT` como fecha ISO-8601 con zona; el evento debe ser posterior a esa fecha y de edad máxima 15 minutos. Sin esas variables, los avisos se bloquean.
3. **Doble barrera contra envío inadecuado:** validación al preparar un aviso y, nuevamente **justo antes del transporte real**, contra el pedido vigente, destinatario, nombre canónico, estado `SERVED`/transición `IN_TRANSIT` y tiempo del evento. Impide enviar comandos históricos o mensajes con identidad modificada.
4. **Idempotencia y error incierto:** no reintentar a ciegas. Se mantienen las relaciones de `notification_intents`, evidencias de despacho, permisos y aprobación original. Los errores WhatsApp no deshacen el estado de cocina.
5. **Panel de Configuración → WhatsApp:** nuevo bloque de diagnóstico en modo solo lectura, con endpoint protegido `GET /settings/whatsapp/order-notices/readiness`, que expone únicamente booleanos y motivos de bloqueo, jamás QR, número, identidades o tokens. Informa expresamente que el envío automático no está activado y que se necesita aprobación.
6. **Separación total de SOFIA:** las funciones de IA, auto-reply, outbox, envío real, pagos y recuperación externa continúan desactivadas.

## Pruebas verificadas

- Copia aislada con PostgreSQL descartable creado desde respaldo real de desarrollo; migraciones esperadas **42**.
- **13 suites / 217 pruebas backend PASSED** (comandas, cocina, atomicidad, avisos, idempotencia, entrega, outbox y autorización).
- **3 suites / 29 pruebas adicionales PASSED** (compatibilidad de documentos transaccionales, guardia final de transporte y endpoint diagnóstico; hay suites compartidas con la batería anterior).
- **26/26 pruebas UI PASSED** (servir una vez, dobles clics, fallos, compatibilidad POS).
- TypeScript API/Web, ESLint de todos los archivos modificados y `git apply --check`: PASS.
- Nuevas imágenes API/Web probadas en canarios **solo con PostgreSQL aislado** y conectores de envío y SOFIA desactivados; `/health/ready` READY, `/version` coincide y rutas protegidas devuelven 401 sin sesión.
- **Browser Playwright real** posterior a despliegue: login carga 200, los controles renderizan y versión de la Web coincide.
- Estado final del desarrollo: API, Web, PostgreSQL en estado `healthy`; proxy, rutas seguras y 42 migraciones correctas.

## Respaldo e instalación

Backup predespliegue con `pg_restore -l` y hashes SHA-256 verificados:
`/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-whatsapp-phase3-operator-pilot/`

Incluye `development-before-phase3.dump`, estado Git, parche previo, manifiesto y configuración de la aplicación antes del cambio. El PostgreSQL original **no se sustituyó**; no hubo migración SQL ni inserción de comandas, avisos, ventas, compras o movimientos de prueba en la base habitual.

Patch acumulativo probado (22 archivos, Fases 2+3):
`/home/wundah/inventario-whatsapp-phase2-isolated-20261122/docs/reports/phase3-whatsapp-operator-pilot-safe-patch-20261122.patch`

Código habitual:
`/home/wundah/inventario-local-integration`

UI habitual:
`http://localhost:3301/login` → Configuración → WhatsApp.

**No se modificó producción. No se enviaron WhatsApp reales. No se desconectó ni cerró sesión intencionalmente.**

## Requisitos pendientes para probar el mensaje real

1. Un administrador debe entrar en **Configuración → WhatsApp**, verificar conexión **CONNECTED real** (no únicamente QR_READY) y completar la vinculación QR desde el teléfono autorizado **sin cerrar sesiones previas**. La interfaz contiene el flujo protegido para hacerlo.
2. Definir y verificar **el número receptor único de pruebas**; registrar su hash de forma protegida y comprobar una conversación/consentimiento real con ese mismo número y una cuenta proveedora vinculada.
3. Implementar y validar la **autorización operativa de un solo clic** para exclusivamente `READY_FOR_PICKUP` y `IN_TRANSIT`, ya que el pipeline transaccional actual aún exige la aprobación administrativa extra. Esto debe realizarse sin eludir arbitrariamente las protecciones de `SecureCommand`.
4. Realizar una prueba real supervisada con una comanda nueva de recoger y una de domicilio, verificar las dos recepciones, doble clic, reconexión, caducidad y error incierto. Solo entonces evaluar la activación de esos avisos en desarrollo.

**Estado final: código integrado y probado, piloto desactivado. Envío real pendiente por sesión no verificada, destinatario no vinculado y aprobación independiente.**

## Adenda — actualización posterior de UI de WhatsApp y cierre de caja (22-nov-2026, 17:39 COT)

Este informe recoge el estado **al cierre de la ejecución original de Fase 3**. Posteriormente se atendió la corrección de interfaz solicitada por el administrador:

- Se retiró de Configuración → WhatsApp el panel visible «Avisos operativos de comandas», sin eliminar las barreras internas ni su diagnóstico protegido.
- Se restauró debajo de «Cierre de caja» la UI «Grupo para cierre de caja», con lectura de grupos de la sesión WhatsApp verificada y selección persistida en Setting privada, sin autorización de envío.
- La Web nueva se comprobó desplegada en `localhost:3301` y la nueva API se instaló en `localhost:4300`, ambas `healthy`. PostgreSQL conserva su contenedor y producción no se tocó.
- El despliegue de la API reinició el socket QR; **la conexión viva posterior no quedó verificada** y debe comprobarse desde «Actualizar estado» en Configuración. Si aparece desconectado, administrador deberá usar «Conectar con QR» con el teléfono autorizado; no utilizar «Desconectar» ni «Cerrar sesión».
- El envío de cierre de caja, los envíos operativos a clientes y SOFIA siguen desactivados. El selector de grupo solo guarda el destinatario para un eventual flujo autorizado, no produce mensajes.

**Informe técnico completo de esta adenda:** `docs/reports/fase3-whatsapp-cierre-grupo-ui-validacion-20261122.md`.
