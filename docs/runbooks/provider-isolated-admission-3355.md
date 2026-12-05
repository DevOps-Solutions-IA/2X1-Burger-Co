# Admisión de proveedores, 3355 aislado

Este procedimiento no autoriza producción ni sustituye la firma del propietario.
La rama original y sus pruebas se preservan. No ejecutar contra el servidor remoto.

## Google Maps
El nuevo operador offline reutiliza el reconciliador compilado en la imagen API exacta.
No expone un endpoint, no abre puertos, no imprime DATABASE_URL ni modifica flags.
Admite únicamente la topología local 3355 fijada por los seis identificadores del
manifiesto de destino (apiId, apiImage, dbId, dbImage, networkId, releaseSha).
El manifiesto debe proceder de una instalación verificada y aprobación exacta,
no de una identidad elegida arbitrariamente. Se comprueban Docker local, nombres,
IDs, imagen, revisión, red interna, ausencia de publicación DB, base, IP y DNS.
El fichero de evidencia conserva el esquema del reconciliador existente. Su SHA
debe coincidir con los bytes del informe de billing original, obtenido de forma
autorizada, que debe acreditar consumo completo de los cuatro SKU y exclusividad.
Un hash no demuestra por sí mismo que el informe sea auténtico ni completo.
Preparar y revisar esos tres archivos privados fuera del repositorio.
Comando de validación sin mutación:
```bash
node infra/scripts/reconcile-google-budget-isolated.mjs --target /ruta/privada/target.json --input /ruta/privada/evidence.json --billing-report /ruta/privada/report.json
```
Solo con evidencia vigente y autorización de aplicación, agregar --apply
--confirm-account-usage; --raise-only si el documento es RAISE_ONLY.
Mantener todos los proveedores externos deshabilitados durante el procedimiento.
Ante error o timeout después de aplicar, consultar ledger y auditoría antes de
reintentar. La conciliación no activa Google ni certifica uso externo real.
El procedimiento legacy continúa disponible sin cambios.
## WhatsApp
El diagnóstico autenticado distingue permiso firmado de piloto y autorización
comercial. inspect() no reserva ni envía. La cuenta verificada, el socket y
los flags no prueban autorización de envío ni entrega.
El permiso firmado local admite NODE_ENV=development o test solo con el nuevo
interruptor WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED=true y
WHATSAPP_QR_ALLOW_REAL_SEND=false. Producción sigue prohibida. environment=local,
firma vinculada a release/digest/epoch/recipient, máximo 2 mensajes/15 minutos.
El 3355 vigente está en NODE_ENV=test, con QR real send deshabilitado.
No cambiar NODE_ENV ni habilitar un permiso QR genérico. El nuevo interruptor
no sustituye ninguna verificación de firma, destinatario, aprobación o journal.
Una vez fijada la imagen final, preparar el piloto autorizado mediante el runbook
existente y verificar la firma del propietario, el journal y la recepción real.
El nuevo perfil comercial de código (pendiente de certificación del sucesor y de activación)
es independiente del piloto: NODE_ENV=production, WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED=true,
WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED=false y WHATSAPP_QR_ALLOW_REAL_SEND=false.
El contexto offline exige environment=production, recipientIdentityHash=null, usages limitados
a orderReady/deliveryDispatch y maxMessages entre 1 y 500; vigencia máxima 24 horas.
La firma Ed25519 usa el dominio WHATSAPP_TRANSACTIONAL_COMMERCIAL_V2 y fija release, digest,
cuenta, epoch y journal. No se promueve ningún permiso V1. Cada envío conserva su aprobación
individual, comprobación de estado, identidad exacta, consentimiento, revocación y journal
de command/outbound. Solo pedidos creados después del inicio explícito y eventos recientes.
El máximo de 500 y 24 horas es una propuesta de política, no autorización efectiva.
No activar producción ni interpretar el preflight como entrega comprobada.
