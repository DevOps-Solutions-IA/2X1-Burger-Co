# WhatsApp — Diagnóstico de vinculación, corrección del handshake y despliegue seguro

**Fecha:** 22 de noviembre de 2026, hora Colombia.
**Entorno:** `/home/wundah/inventario-local-integration`, desarrollo habitual.
**Estado:** **causa raíz corregida, regresiones y despliegue verificados; conexión real postparche pendiente de reconexión administrativa**. No es una certificación de entrega de mensajes ni autorización de envíos.

## 1. Incidente real observado

Tras el reinicio del desarrollo, el administrador ejecutó `POST /settings/whatsapp/channel/connect` correctamente (HTTP 201) a las 22:57:22 UTC. Baileys generó QR real. El emparejamiento devolvió «pairing configured successfully» a las 22:57:37 UTC y el error de stream 515 «restart required», habitual en la transición posterior al escaneo. Baileys inició una nueva conexión e ingresó a `AwaitingInitialSync`.

La falla determinante está acreditada por la auditoría persistente: **22:57:40.510 UTC**, acción `SOFIA_QR_INBOUND_BLOCKED` con motivo `WHATSAPP_VERIFIED_BINDING_MISSING`, durante la sincronización preliminar. A las **22:57:40.512 UTC** el socket registró `connection closed`. El código trataba cualquier evento entrante previo a `connection=open` como un incidente fatal y ejecutaba cierre y liberación de la sesión, aun cuando Baileys todavía estaba verificando la identidad. Los mensajes prematuros no llegaron al procesador, pero el teardown destruyó el handshake legítimo.

Comprobaciones complementarias sin exponer identidades: cuenta esperada, LID de identidad comercial y nombre de propietario de sesión coinciden con los datos guardados. El directorio de credenciales persiste con permisos restringidos; el estado de registro de las credenciales quedó **incompleto** después del fallo. El registro de sesión anterior permaneció como `QR_READY`, pero ese valor persistido **no prueba un socket conectado**. La concesión de propiedad QR se liberó.

## 2. Corrección aplicada

Archivo: `apps/api/src/modules/sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service.ts`.

- Los eventos `messages.upsert` y `messages.update` llegados mientras el socket propio está en `CONNECTING`, `WAITING_QR`, `QR_READY` o `RECONNECTING` y todavía no existe `verifiedBinding` se **descartan**, sin procesarlos, responder, auditar teléfonos ni desconectar la sesión en formación. Se emite una advertencia saneada como máximo una vez por socket.
- Los eventos de estado vacíos se ignoran.
- Después de `CONNECTED`, la ausencia de identidad verificada **sigue siendo fatal**, con bloqueo, auditoría y cierre. La revocación de la política global de recepción continúa forzando el cierre incluso durante el emparejamiento.
- `getStatus()` conserva el resultado `FAILED` del proceso activo aunque el socket se haya desmontado; ya no lo transforma silenciosamente en un estado histórico de la base.
- No se modificaron números esperados, LID, claves, sesiones, autorizaciones transaccionales, SOFIA ni flags de envío.

## 3. Pruebas

- Test nuevo `sofia-whatsapp-qr-handshake.spec.ts`: eventos entrantes y confirmaciones prematuras, estados QR/reconexión, lotes vacíos, fallo cerrado después de `CONNECTED` y política de recepción revocada.
- Tres suites focalizadas: **49/49 PASS**.
- Regresión ampliada de QR, canal transaccional y avisos de comandas: **27 suites / 493 pruebas PASS**, cero fallidas.
- TypeScript API, ESLint focalizado y `git diff --check`: PASS.
- Imagen Docker candidata probada en canario aislado con copia restaurada de la base, QR y envío deshabilitados: API `/health/ready` HTTP 200, rutas protegidas HTTP 401 sin credenciales, flags seguros y 42 migraciones en la base de ensayo. Contenedores temporales y archivos de entorno temporal eliminados.

## 4. Respaldo, instalación y comprobación posterior

Respaldo privado con dump PostgreSQL verificado mediante `pg_restore -l`, copia de credenciales del canal, configuración anterior y sumas SHA-256:

`/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-whatsapp-handshake-repair/`

Se reconstruyó **solo la API**, con Dockerfile de desarrollo adaptado en un snapshot aislado (sin alterar el Dockerfile original), y se publicó en desarrollo la imagen:

`sha256:0066595e91cc6d55edc362b09c31f283383ab5d64d337575475cfcd77cd6e569`

La publicación usó `docker compose ... up -d --no-deps --no-build --force-recreate api` y guardó respaldo de `app.env` para reversión. API, Web y PostgreSQL quedaron `healthy`; Web y PostgreSQL conservaron sus IDs de contenedor. La API `/health/ready`, Web `/login`, Web proxy `/api/health/ready` y `/version` responden HTTP 200; los endpoints de WhatsApp responden HTTP 401 sin autenticación (ruta presente, acceso protegido). El código compilado de la API instalada contiene la corrección.

La base correcta `inventory_local_kds_clean_test` conserva 42 migraciones y sus registros principales previos: 38 productos, 19 insumos, 17 ventas y 62 comandas. Política del canal: `enabled=true`, `paused=false`. Se conservan las credenciales persistentes. Los flags efectivos `WHATSAPP_QR_ALLOW_REAL_SEND`, `SOFIA_AUTO_REPLY_ENABLED`, `SOFIA_AUTO_SAFE_ENABLED`, `SOFIA_PRODUCTION_ENABLED` y `NOTIFICATION_OUTBOX_WORKER_ENABLED` siguen en `false`.

## 5. Último paso necesario para verificar conectividad real

**Al cierre de esta ejecución no hay un `CONNECTED` nuevo ni una concesión activa de socket QR.** No se ha invocado la ruta de conexión sin la autorización administrativa del usuario, ni se ha borrado la sesión. El sistema no inicia automáticamente el socket al arrancar, por diseño.

El administrador debe abrir `http://localhost:3301/settings#whatsapp`, recargar con `Ctrl + Shift + R`, pulsar `Actualizar estado` y, si figura desconectado, `Conectar con QR` con la cuenta autorizada (escaneo si se solicita). **No usar «Desconectar» ni «Cerrar sesión»**. Una vez que muestre `Conectado`, verificar en los logs la transición `WhatsApp QR Gateway CONNECTED` y el `GET /settings/whatsapp/channel/closing-group` autenticado, sin enviar mensajes. Si el enlace anterior aparece en el teléfono pero la API no completa la sesión, conservar las credenciales y revisar nuevamente la causa concreta antes de cualquier eliminación o reemparejamiento forzado.

**Producción intacta; ningún WhatsApp real enviado.** La corrección técnica está instalada y probada, pero **la prueba de conexión real posterior al parche está pendiente**.
