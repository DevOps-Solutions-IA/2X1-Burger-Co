# Activacion del transporte transaccional WhatsApp

Runbook para habilitar el envio transaccional (facturas, comprobantes y avisos)
sobre el canal global ya validado. El codigo esta conectado y probado; esta guia
cubre el gate externo que falta.

## Alcance y reglas

- El agente prepara, verifica y documenta. **El owner firma y escanea el QR.**
- La clave privada del owner nunca entra al repositorio, al contenedor API ni al chat.
- Sin firma valida, `authorization.inspect()` devuelve bloqueado y no se envia nada.
- La ventana maxima es de 15 minutos y `maxMessages` es 1 o 2.
- Perder el host o la custodia obliga a revocar el epoch externamente; no se rearma.

## Orden obligatorio

El grant se ata a la cuenta verificada y al destinatario. Por eso el binding QR
real va **antes** de preparar la solicitud:

1. Ceremonia de clave.
2. Binding receive-only fisico (crea la cuenta verificada y la conversacion).
3. Resolver `accountId` y `recipientIdentityHash` desde la base.
4. Preparar la solicitud.
5. Firmar.
6. Ensamblar y verificar.
7. Configurar el runtime y preflight.
8. Recrear API.
9. Canary.

## Prerrequisitos

1. Imagenes construidas y escaneadas (0 HIGH/CRITICAL).
2. Runtime local saludable y base con 41/41 migraciones.
3. **Release limpio**: el grant se ata al commit y al digest de la imagen. Si el
   arbol esta sucio, primero hay que commitear en una rama y reconstruir la imagen
   con `OCI_REVISION=<sha>`. No usar una imagen "dirty" para un canary real.
4. Directorio de journal creado una sola vez, con modo `0700` y uid `1000`:

```bash
mkdir -p /home/wundah/.local/state/2x1-local-integrated/whatsapp-transactional-journal
chmod 700 /home/wundah/.local/state/2x1-local-integrated/whatsapp-transactional-journal
```

El volumen ya esta montado en `/app/data/whatsapp-transactional-journal`.

## Paso 1 - Ceremonia de clave (solo owner, interactivo)

```bash
! bash infra/scripts/whatsapp-transactional-owner-key.sh
```

Crea en `~/.local/share/2x1-owner-transactional/`:

- `owner-private.encrypted.pem` (cifrada con contrasena; nunca compartir),
- `owner-public.pem`,
- `owner-public.sha256` (fingerprint publico).

Anota el fingerprint. Esto no activa nada.

## Paso 2 - Binding receive-only fisico (solo owner)

1. Abre `http://localhost:3301/settings#whatsapp`.
2. Confirma que el canal esta habilitado y que la pausa global esta OFF.
3. Pulsa conectar y escanea el QR con la cuenta controlada.
4. Espera a que la cuenta quede en `VERIFIED_RECEIVE_ONLY`.

Verifica en la base:

```bash
docker exec 2x1-local-integrated-postgres-1 psql -U inventory_local_admin \
  -d inventory_local_integrated_test \
  -c "select id, provider, status from whatsapp_provider_accounts order by id;"
```

Debe haber exactamente una fila con `status = VERIFIED_RECEIVE_ONLY`.

## Paso 3 - Resolver cuenta y destinatario

Con la cuenta ya verificada, usa el helper. Resuelve `accountId`, normaliza el
telefono, calcula `recipientIdentityHash` y escribe `context.json` con permisos
`0600`:

```bash
./infra/scripts/whatsapp-transactional-resolve-context.sh \
  --phone '+573XXXXXXXXX' \
  --release-digest 'sha256:<64 hex del digest de la imagen API>' \
  --journal-hash '<64 hex del journal>' \
  --usages '["invoice"]' \
  --max-messages 1
```

El helper falla si no hay exactamente una cuenta `VERIFIED_RECEIVE_ONLY` o si el
telefono no tiene conversacion. No imprime el telefono completo.

## Paso 4 - Preparar la solicitud (sin firma)

El helper del Paso 3 ya escribio `context.json` con esta forma y permisos `0600`:

```json
{
  "releaseSha": "<40 hex del commit>",
  "releaseDigest": "sha256:<64 hex del digest de la imagen API>",
  "epoch": "<identificador del epoch>",
  "accountId": "<id de la cuenta verificada>",
  "recipientIdentityHash": "<64 hex del hash del destinatario>",
  "usages": ["invoice"],
  "maxMessages": 1,
  "journalIdentityHash": "<64 hex del journal>"
}
```

Si lo editas a mano, conserva exactamente esas claves y el modo `0600`.

El `journalIdentityHash` se calcula **dentro del contenedor**, porque el inodo del
bind mount difiere del host:

```bash
docker exec 2x1-local-integrated-api-1 node -e '
const fs=require("fs"),c=require("crypto");
const s=fs.lstatSync("/app/data/whatsapp-transactional-journal");
process.stdout.write(c.createHash("sha256").update(JSON.stringify({dev:s.dev,ino:s.ino,uid:s.uid})).digest("hex"))'
```

Genera la solicitud:

```bash
cd apps/api
./node_modules/.bin/tsx ../../infra/scripts/whatsapp-transactional-grant.ts prepare \
  --context /ruta/externa/context.json \
  --output /ruta/externa/request
```

Produce `request.json` y `request.signing.bin`. Estado: `UNSIGNED_NOT_AUTHORIZED`.

## Paso 5 - Firmar (solo owner, interactivo)

```bash
openssl pkeyutl -sign -rawin \
  -inkey ~/.local/share/2x1-owner-transactional/owner-private.encrypted.pem \
  -in /ruta/externa/request/request.signing.bin \
  -out /ruta/externa/request/signature.bin
```

OpenSSL pedira la contrasena. No la escribas en el chat.

## Paso 6 - Ensamblar y verificar

```bash
cd apps/api
./node_modules/.bin/tsx ../../infra/scripts/whatsapp-transactional-grant.ts assemble \
  --request /ruta/externa/request/request.json \
  --signature /ruta/externa/request/signature.bin \
  --output /ruta/externa/approval.json
```

Estado: `SIGNED_NOT_ACTIVATED`. Luego verifica offline:

```bash
./node_modules/.bin/tsx ../../infra/scripts/whatsapp-transactional-grant.ts verify \
  --context /ruta/externa/context.json \
  --approval /ruta/externa/approval.json \
  --owner-public-key ~/.local/share/2x1-owner-transactional/owner-public.pem \
  --fingerprint <fingerprint>
```

Estado esperado: `SIGNATURE_VALID_ONLY`. No activa nada.

## Paso 7 - Configurar el runtime y preflight

Agrega a `app.env` (respalda antes):

```text
WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED=true
WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED=false
WHATSAPP_QR_ALLOW_REAL_SEND=false
RELEASE_COMMIT_SHA=<40 hex>
RELEASE_IMAGE_DIGEST=sha256:<64 hex>
WHATSAPP_TRANSACTIONAL_EPOCH=<epoch>
WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256=<fingerprint>
WHATSAPP_TRANSACTIONAL_OWNER_PUBLIC_KEY_FILE=/app/data/whatsapp-transactional-journal/owner-public.pem
WHATSAPP_TRANSACTIONAL_APPROVAL_FILE=/app/data/whatsapp-transactional-journal/approval.json
WHATSAPP_TRANSACTIONAL_JOURNAL_ROOT=/app/data/whatsapp-transactional-journal
```

Copia la clave publica y la aprobacion al directorio del journal en el host (el
mismo que esta montado en el contenedor) y deja permisos `0600`:

```bash
cp ~/.local/share/2x1-owner-transactional/owner-public.pem \
  /home/wundah/.local/state/2x1-local-integrated/whatsapp-transactional-journal/
cp /ruta/externa/approval.json \
  /home/wundah/.local/state/2x1-local-integrated/whatsapp-transactional-journal/
chmod 600 /home/wundah/.local/state/2x1-local-integrated/whatsapp-transactional-journal/owner-public.pem \
  /home/wundah/.local/state/2x1-local-integrated/whatsapp-transactional-journal/approval.json
```

Luego ejecuta el preflight:

```bash
cd apps/api
./node_modules/.bin/tsx ../../infra/scripts/whatsapp-transactional-grant.ts preflight \
  --context /ruta/externa/context.json \
  --approval /ruta/externa/approval.json \
  --owner-public-key ~/.local/share/2x1-owner-transactional/owner-public.pem \
  --fingerprint <fingerprint> \
  --env-file /home/wundah/.local/state/2x1-local-integrated/app.env
```

Estado esperado: `READY` y `blockers: []`.

## Paso 8 - Recrear API y confirmar el gate

```bash
cd /home/wundah/.local/state/2x1-local-integrated
docker compose --env-file ./db.env --env-file ./app.env \
  -f ./compose.yml -f ./app-compose.yml --profile app up -d --no-deps api
```

Verifica que el envio sigue bloqueado hasta que todo este correcto. Un intento de
envio sin aprobacion vigente debe devolver bloqueo, no exito.

## Paso 9 - Canary

- Maximo 2 mensajes, 1 destinatario controlado, ventana de 15 minutos.
- Usa una factura o comprobante de prueba, no un pedido real.
- Confirma `sent=true` solo con ID de proveedor; `queued` no es enviado.
- Si algo falla, detente y revoca el epoch.

## Cambio de cuenta de prueba a oficial

El grant esta atado a `accountId` y `recipientIdentityHash`. Al cambiar de cuenta
hay que emitir un grant nuevo; el anterior deja de ser valido.

1. Desconecta y cierra sesion de la cuenta de prueba desde Configuracion.
2. Saca la cuenta de prueba de `VERIFIED_RECEIVE_ONLY`. No borres la fila: conserva
   auditoria y evita romper FKs. El equivalente seguro a "eliminarla" es:

```bash
docker exec 2x1-local-integrated-postgres-1 psql -U inventory_local_admin \
  -d inventory_local_integrated_test \
  -c "update whatsapp_provider_accounts set status='DISCONNECTED' where id='<id_prueba>';"
```

3. Conecta la cuenta oficial por QR y espera `VERIFIED_RECEIVE_ONLY`.
4. Repite los pasos 3 a 8 con el telefono de la cuenta oficial y un `epoch` nuevo.
5. Reemplaza `approval.json` y la clave publica en el journal; no reutilices el
   grant de prueba.

No borres el journal root entre cuentas: su inodo esta atado al grant. El cupo es
por `grantId`, asi que el grant nuevo tiene su propio cupo.

## Cierre o rollback

- Exito: documenta evidencia, deja el epoch y la aprobacion como historico.
- Rollback: restaura `app.env` desde el respaldo, elimina las variables
  transaccionales y recrea la API. Si hubo incertidumbre, revoca el epoch
  externamente; no rearmes el journal.

## Notas de seguridad

- No commitear claves, aprobaciones ni `context.json`.
- No reutilizar el journal root: su inodo esta atado al grant.
- No ampliar `maxMessages` ni la ventana sin una nueva firma.
- No presentar `UNKNOWN_RESULT` como exito ni reintentar automaticamente.

Para el perfil comercial separado V2, consultar provider-isolated-admission-3355.md. No reutilizar el permiso local.
