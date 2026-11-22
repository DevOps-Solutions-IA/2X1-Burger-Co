# Fase 3 — Restauración UI del selector de grupo de cierre de caja

**Fecha:** 22 de noviembre de 2026
**Ámbito:** desarrollo local `/home/wundah/inventario-local-integration`; producción no intervenida.

## Hallazgo y fuente histórica

El selector para enlazar el grupo del cierre diario existía en la versión histórica de Configuración, donde se utilizaban nombre del grupo, enlace de invitación, identificador y botón de validación. En la versión actual se retiró la ruta legacy de grupos: `/whatsapp/groups`, `/whatsapp/daily-close-group/link` y `/select` están deshabilitadas en `WhatsappService` con HTTP 410. No era seguro restaurar esas llamadas.

La pantalla nueva conservaba seis usos separados de WhatsApp, incluyendo `cashClose`, pero **no contenía el selector**; tampoco debe incluir el bloque visible de diagnóstico de avisos de comandas.

## Solución implementada

- Nueva sección **«Grupo para cierre de caja»** inmediatamente después de la opción **«Cierre de caja»** y antes de **«Agente SOFIA»** en Configuración → WhatsApp.
- Consulta bajo roles autorizados de los grupos a los que pertenece **la sesión QR en memoria, conectada y verificada**. No abre socket, no acepta invitaciones, no cierra sesión y no envía mensajes.
- El navegador recibe nombres de grupos e identificadores opacos SHA-256. Los JID, integrantes y enlaces no se exponen.
- Selección restringida a un grupo presente en la consulta viva; guardado en Setting **privada**, con revisión CAS y auditoría sin JID en el registro.
- Cambiar de cuenta, perder el grupo o perder la conexión obliga a revalidar la selección.
- **Seleccionar grupo NO autoriza enviar cierres**: el productor actual de `CASH_CLOSE` sigue bloqueado mientras falte autoridad externa verificable; no se habilitan flags de envío, el worker ni SOFIA.
- Se retiró de `WhatsAppSettingsPanel` el bloque UI «Avisos operativos de comandas». Se mantuvo el endpoint diagnóstico protegido y las defensas internas.

## Evidencias de validación

- TypeScript API: PASS.
- TypeScript Web: PASS.
- ESLint focalizado y `git diff --check`: PASS.
- Jest: 3 suites, **14/14** pruebas de selector/guardias/canal.
- Tests UI focalizados: **12/12**.
- Batería general de Web: **667 aprobadas, 0 fallidas, 1 omitida** (668 total).
- Sin WhatsApp enviado, sin operaciones de caja, sin migraciones de DB, sin producción.

## Comprobaciones tras despliegue

**DESPLEGADO EN DESARROLLO (22-nov-2026, 17:39 COT)**.

- API nueva: imagen `sha256:1ec2afadc038885bcbbeb05d772c18659d159bdb33001c363ad20f3488078034`, release `0.1.0-8f28be2db3f9-1795386105`. Docker `healthy`; `/health/ready` HTTP 200.
- Web activa: imagen `sha256:eba1badcee87a0ec3d492c9725ccae6a0fe61326f86eafd59a5ce09f2d0cc119`, release `0.1.0-8f28be2db3f9-1795385972`. Publicada por proceso concurrente con un snapshot de los **mismos archivos UI** (hash SHA-256 idéntico del panel y del selector); se conservó sin recrearla.
- Los bundles Web activos contienen `Grupo para cierre de caja` y ya no contienen `Avisos operativos de comandas`. `localhost:3301/login` HTTP 200; proxy `/api/health/ready` HTTP 200.
- La ruta `GET /settings/whatsapp/channel/closing-group` devuelve HTTP 401 sin autenticación tanto directamente como detrás del proxy, comprobando su registro y protección. No se hizo una selección con sesión administrativa real.
- PostgreSQL preservó imagen, ID de contenedor y estado `healthy`; API/Web se validaron saludables. El primer intento API dio una falsa condición prematura del healthcheck Docker y se revirtió automáticamente; el segundo esperó por HTTP 200 + Docker `healthy` + ruta 401 y terminó `API_ONLY_DEPLOY_OK_WEB_AND_DB_UNCHANGED`.
- Configuración API validada: `WHATSAPP_MODE=receive_only`; `WHATSAPP_QR_ALLOW_REAL_SEND=false`, `NOTIFICATION_OUTBOX_WORKER_ENABLED=false`, `SOFIA_AUTO_REPLY_ENABLED=false`, `SOFIA_AUTO_SAFE_ENABLED=false`, `SOFIA_AI_MODE=disabled`, `SOFIA_PRODUCTION_ENABLED=false`.
- **PENDIENTE de comprobación operativa:** al recrear la API se reinicia el socket QR. No hay evidencia de reconexión activa en los logs posteriores al despliegue. El gateway no inicia el socket automáticamente en arranque; requiere `Conectar con QR` por administrador autorizado si `Actualizar estado` muestra desconectado. No forzar inicio interno ni reutilizar un token administrativo. La cuenta debe pertenecer al grupo para que aparezca en el selector.

**Prueba pendiente con administrador autenticado:** Configuración → WhatsApp → bajo «Cierre de caja» → «Grupo para cierre de caja» → «Actualizar grupos» → seleccionar grupo autorizado → «Guardar grupo». Confirmar persistencia y que `sendingAuthorized=false`, sin enviar cierre ni activar SOFIA.

## Archivos principales

- `apps/api/src/modules/sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service.ts`
- `apps/api/src/modules/whatsapp-channel/whatsapp-closing-group.service.ts`
- `apps/api/src/modules/whatsapp-channel/whatsapp-closing-group.controller.ts`
- `apps/api/src/modules/whatsapp-channel/whatsapp-channel.module.ts`
- `apps/web/src/features/settings/WhatsAppClosingGroupSelector.tsx`
- `apps/web/src/features/settings/WhatsAppSettingsPanel.tsx`
- Pruebas `whatsapp-closing-group.*.spec.ts` y `apps/web/tests/whatsapp-closing-group.test.mjs`.

**Límites:** la regresión Web automatizada no certifica visualmente todas las pantallas de todas las fases anteriores. La autorización real de grupo y el envío de cierres continúan pendientes de un flujo formal separado.

## Verificación adicional de endpoints publicados — 22/11/2026 17:47 COT

Por petición del propietario se revisó nuevamente el entorno habitual ya actualizado. La API desplegada es `sha256:1ec2afadc038885bcbbeb05d772c18659d159bdb33001c363ad20f3488078034` y la Web `sha256:eba1badcee87a0ec3d492c9725ccae6a0fe61326f86eafd59a5ce09f2d0cc119`. Ambos contenedores y PostgreSQL están `healthy`.

- GET `/settings/whatsapp/channel/closing-group`: HTTP 401 sin autenticación, ruta presente y protegida.
- POST `/settings/whatsapp/channel/closing-group`: HTTP 401 sin autenticación, ruta presente y protegida.
- GET `/settings/whatsapp/channel/status`, GET `/settings/whatsapp/approvals`, PATCH `/settings/whatsapp/requested` y GET `/settings/whatsapp/order-notices/readiness`: HTTP 401 sin credenciales, rutas presentes y protegidas.
- Web `/login` HTTP 200, proxy `/api/health/ready` HTTP 200 y API `/health/ready` HTTP 200.
- 3 suites de backend para canal y selector de grupos: 14/14 aprobadas. Typecheck API y Web correcto.
- PostgreSQL habitual `inventory_local_kds_clean_test` consultada en modo lectura: 38 productos, 19 insumos, 17 ventas, 62 comandas y 42 migraciones; sin cambios de esta verificación.
- `WHATSAPP_QR_ALLOW_REAL_SEND=false`, `NOTIFICATION_OUTBOX_WORKER_ENABLED=false`, `SOFIA_AUTO_REPLY_ENABLED=false`, `SOFIA_AUTO_SAFE_ENABLED=false`, `SOFIA_PRODUCTION_ENABLED=false`.

**Límite de comprobación:** en los logs posteriores al reinicio de API no apareció evidencia de un evento nuevo de conexión viva de WhatsApp. No se invocó una sesión de administrador ni se envió mensaje; la recepción real y el listado autenticado de grupos requieren que un administrador compruebe `CONNECTED` desde la pantalla y vuelva a vincular mediante el flujo oficial si hace falta. Los HTTP 401 de prueba no certifican respuesta autenticada ni envío operativo. Producción no se tocó.
