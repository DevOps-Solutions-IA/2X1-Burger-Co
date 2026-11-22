# Reinicio completo de API y Web — 22 de noviembre de 2026

**Entorno:** desarrollo habitual `/home/wundah/inventario-local-integration`, URL `http://localhost:3301/login`. **Producción no intervenida.**

## Acción ejecutada

- Inspección previa: imágenes activas coincidentes con `API_IMAGE` y `WEB_IMAGE` fijadas en `/home/wundah/.local/state/2x1-local-integrated/app.env`. Sintaxis de Docker Compose válida.
- Respaldo restaurable de PostgreSQL en formato custom y verificación de índice `pg_restore -l`; respaldo privado de configuración, imágenes e ID del contenedor PostgreSQL.
- Recreación completa, con carga de `db.env` y `app.env`, únicamente de los servicios **API y Web** mediante `docker compose ... up -d --no-deps --no-build --force-recreate api web`.
- **PostgreSQL no fue recreado ni reiniciado**. Se confirmó que conservó el mismo ID.
- Imágenes preservadas, sin nuevo build ni cambio de código:
  - API: `sha256:1ec2afadc038885bcbbeb05d772c18659d159bdb33001c363ad20f3488078034`.
  - Web: `sha256:eba1badcee87a0ec3d492c9725ccae6a0fe61326f86eafd59a5ce09f2d0cc119`.

## Validación posterior

- Docker API / Web / PostgreSQL: los tres **healthy**.
- API `/health` y `/health/ready`: HTTP 200.
- Web `/login`, `/version`, proxy `/api/health/ready`: HTTP 200.
- Endpoints WhatsApp con acceso restringido: `/settings/whatsapp/channel/status`, `/settings/whatsapp/channel/closing-group`, `/settings/whatsapp/approvals`, `/settings/whatsapp/order-notices/readiness`: HTTP 401 sin sesión, no 404. Lo mismo para la ruta de grupo vía proxy Web.
- Base correcta `inventory_local_kds_clean_test` sin alteraciones detectadas: 42 migraciones, 38 productos, 19 insumos, seis recetas activas, 17 ventas, 62 comandas.
- Bundle Web compilado: **ausente** «Avisos operativos de comandas»; **presente** «Grupo para cierre de caja».
- Directorio persistente de la sesión WhatsApp presente en `/app/data/whatsapp-local-canary/local-owner-canary`.
- Variables efectivas después del reinicio: `WHATSAPP_QR_ALLOW_REAL_SEND=false`, `SOFIA_AUTO_REPLY_ENABLED=false`, `SOFIA_AUTO_SAFE_ENABLED=false`, `SOFIA_PRODUCTION_ENABLED=false`, `NOTIFICATION_OUTBOX_WORKER_ENABLED=false`; `WHATSAPP_QR_ALLOW_RECEIVE=true`.

## Límite pendiente

No se detectaron eventos inequívocos de conexión nueva del socket WhatsApp en los logs posteriores a este reinicio. **No puede certificarse que el dispositivo esté CONNECTED** sin validación autenticada. Ingresar como administrador a Configuración → WhatsApp, pulsar «Actualizar estado». Si aparece desconectado, usar «Conectar con QR» sin cerrar la sesión manualmente. Después actualizar los grupos y seleccionar uno autorizado. **No se enviaron mensajes ni se habilitaron automatizaciones de SOFIA.**

**Respaldo privado:** `/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-full-api-web-refresh/`.

**Resultado:** actualización de configuración de runtime completa para API y Web en desarrollo; PostgreSQL preservado; verificación en navegador con administrador de sesión WhatsApp/grupos pendiente.
