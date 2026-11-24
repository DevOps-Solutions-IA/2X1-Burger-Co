# Aprobacion externa del canary local

Estado: preparacion, no activacion. No ejecutar envios con estas herramientas.

## Limites

- Solo local; un destinatario controlado y dos plantillas marcadas como prueba.
- Maximo dos intentos, no dos exitos mas reintentos. Un resultado desconocido o
  una reserva sin reconciliar detienen nuevos intentos.
- Ventana maxima de 900 segundos; expirar nunca devuelve cupo.
- No clientes reales, pedidos, pagos, produccion ni outbound general.

## Custodia del propietario

Este paso lo ejecuta personalmente el propietario en su terminal local:

```bash
bash /home/wundah/inventario-local-integration/infra/scripts/sofia-local-canary-owner-key.sh
```

La clave privada queda cifrada fuera de Git y del contenedor API. La contrasena
se introduce solo en OpenSSL, nunca en chat, argumentos ni variables de entorno.
El script no sobrescribe un directorio existente y no inicia la ventana canary.
El agente no ejecuta este paso ni utiliza una clave de backups como sustituto.
Un TTY por si solo no demuestra presencia del propietario.

El fingerprint publico debe confirmarse por un canal externo al flujo admin y
fijarse en configuracion protegida que el JWT admin no pueda modificar. La clave
publica incluida por un solicitante no puede autoenrolarse. Generar una clave no
es evidencia suficiente de enrolamiento ni de aprobacion de un envio.

## Preparacion pendiente antes de firmar

No crear todavia una solicitud con TTL: primero completar la integracion de
SecureCommand, auditoria del gateway y binding receive-only controlado. Verificar
cuenta, destinatario, operador activo/RBAC, DB local, pausa y kill switch, SHA e
imagen exactos. Sin estos controles, permanecer bloqueado.

La solicitud final incorpora esas identidades hasheadas, un identificador de
canary fijado por configuracion confiable, dos hashes de contenido y expiracion.
La firma Ed25519 cubre bytes con dominio `LOCAL_WHATSAPP_CANARY_GRANT_V1`.
Las herramientas offline preparan/verifican firmas, pero no autorizan el runtime,
no conectan al proveedor y no envian mensajes.

## Apagado y evidencia

El ledger impide nuevas reservas al expirar, agotar cupo, revocar o encontrar
incertidumbre si conserva su historial. Perder o restaurar totalmente ese historial
puede reabrir cuota: el ledger por si solo NO autoriza una ejecucion real. Es
obligatorio un journal monotono fuera de la DB, sin reinicializacion automatica,
y bloquear ante perdida/rollback de ambos estados. Nunca publicar settlement como
endpoint admin que permita declarar resultados del proveedor.

Esto no prueba aun apagado del transporte: la comprobacion de TTL
inmediatamente anterior al I/O y el cierre del canary siguen pendientes de wiring
y prueba. No afirmar canary terminado hasta verificar esos controles.

Conservar auditoria sanitizada de cada intento y comprobar recepcion en el
destinatario controlado. Aceptacion del proveedor no equivale a recepcion fisica.
Nunca reintentar ciegamente tras timeout. Mantener bloqueado el tercer intento,
auto reply, Auto Safe, Bold y produccion.
