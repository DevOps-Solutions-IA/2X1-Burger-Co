# Local WhatsApp Governed Canary Implementation Plan

> For agentic workers: use isolated file ownership and evidence-backed verification. Do not commit, merge or activate production.

**Goal:** Preparar una prueba local de hasta dos mensajes reales, un destinatario controlado y una ventana maxima de 900 segundos, con autorizacion externa verificable.

**Architecture:** Capacidad firmada Ed25519 independiente de JWT admin, vinculada a operador, destinatario, cuenta, base local, imagen inmutable y contenido de dos plantillas de prueba. Cuota durable y fail-closed antes de efectos externos; el envio general y sus restricciones permanecen apagados. SecureCommand sigue siendo la autoridad de ejecucion; no se llama directamente al proveedor para saltar sus gates.

**Tech Stack:** TypeScript, NestJS, Node crypto, Zod, PostgreSQL y el QR gateway existente. Sin dependencias nuevas ni migraciones.

## Autorizacion y limites

- USER_DECISION: el owner autoriza implementar el canary y probar hasta dos mensajes reales, solo a un destinatario controlado, por 15 minutos y con aprobacion externa verificable.
- Prohibidos produccion, clientes reales, automatizacion, pagos y cambios financieros.
- No convertir effective=false en effective=envFlag ni activar el outbound general.
- VERIFIED al iniciar: no habia una clave de firma del owner enrolada para activacion. La firma de backups no se reutiliza.
- USER_DECISION posterior: el owner confirma que ejecuto personalmente el script y establecio la contrasena. VERIFIED: publica Ed25519, fingerprint coincidente, carpeta 0700 y archivos 0600, propietario local correcto y sin symlinks; privada no abierta por el agente. Falta prueba de posesion por firma externa y enrolamiento protegido.
- La clave privada de aprobacion debe ser creada/custodiada por el owner fuera del agente; no aceptar una publica aportada por el propio grant como raiz de confianza.
- El QR necesita interaccion fisica del owner. No publicar QR, tokens, telefonos completos ni material privado.

## Fases

1. [x] Releer politica actual y auditar runtime, SecureCommand, gateway y provider QR.
2. [x] Implementar verificador puro y tests adversariales de firma, TTL, esquema estricto y bindings.
3. [x] Implementar registro durable de apertura, reserva, resultado y revocacion, sin modificar schema. Verificados 19 unit tests y ocho pruebas con PostgreSQL desechable real. No cubre por si solo perdida/restauracion total del ledger.
4. [x] Preparar comandos offline de solicitud/verificacion, sin generar ni firmar como owner desde el agente.
5. [ ] Revisar integracion acotada con SecureCommand y verificar que ningun JWT admin pueda autorizar envio por si solo.
6. [ ] Enrolar identidad criptografica externa y preparar binding local receive-only sin identidades inventadas.
7. [ ] Interaccion fisica QR y comprobacion de cuenta/destinatario controlados.
8. [ ] Crear/firma externa del grant sobre la imagen final, con vigencia de 15 minutos desde ese momento.
9. [ ] Ejecutar los dos mensajes solo despues de pasar todos los gates; incertidumbre consume cupo y detiene el canary.
10. [ ] Verificar recepcion real, auditoria, expiracion/revocacion y bloqueo del tercer intento.

## Verificacion

- Firma equivocada/alterada, clave no confiable, campos desconocidos, expiracion y cambios de contexto: BLOCK.
- Grant falsificado como objeto o reserializado: no recibe autoridad interna.
- Dos procesos/reinicio no reinician el presupuesto; un template no se reenvia.
- UNKNOWN_RESULT o reserva sin reconciliar: sin retry automatico ni devolucion del cupo.
- Fallo de auditoria revierte la reserva; kill switch/pausa permanecen vigentes.
- BLOCKED para envio real: la revision independiente demostro que perder todas las filas del ledger permite reutilizar un grant vigente. Se requiere journal monotono externo a la DB y ejecucion que obligue a usarlo antes del proveedor.
- VERIFIED: journal offline implementado, 41 tests adversariales PASS. Reserva exclusiva y fsync; no recupera locks huerfanos. Finalizacion deshabilitada hasta tener un ejecutor confiable; por tanto no acredita capacidad para dos envios reales. Falta fachada obligatoria journal + PG y epoch/custodia externa contra rollback total del host.
- Settlement solo desde ejecutor/reconciliacion confiable, nunca resultado declarado por un endpoint admin normal.
- Tokens de unit tests y mocks no se montan ni se convierten en autorizacion del runtime local.
- No declarar PASS de envio, binding, firma owner ni recepcion sin evidencia fisica.

## Gates externos

- OWNER_KEY_CUSTODY_GATE: publica local comprobada tras ceremonia declarada por el owner; faltan firma externa verificable y enrolamiento protegido. No se solicita ni lee su privada/contrasena.
- OWNER_PHYSICAL_QR_GATE: falta vincular y verificar una cuenta controlada.
- OWNER_CONTROLLED_RECIPIENT_GATE: falta verificar el destinatario local sin exponerlo en chat.
- Los gates humanos no se sustituyen por una firma generada por el agente ni por aprobaciones ordinarias de base de datos.

## Preparacion local de QR, sin conexion iniciada

- VERIFIED: API normal en 127.0.0.1:4300 preparada en `qr_gateway`,
  `receive_only`, discovery local y reconexion automatica desactivada. No se llamo
  a connect, no se genero un QR real ni se envio ningun mensaje.
- Se recreo solo el contenedor API local, sin reiniciar Postgres ni Web. La
  primera carga uso por error db.env despues de app.env y apunto a una base local
  anterior; readiness rechazo esa combinacion. Se corrigio el orden a db.env y
  luego app.env. No se ejecutaron migraciones ni acciones de proveedor.
- VERIFIED tras corregir: DB `inventory_local_kds_clean_test`, readiness READY,
  41/41; Web login 200 y QR status sin autenticacion 401.
- `WHATSAPP_QR_ALLOW_REAL_SEND`, auto reply, Auto Safe, produccion y pagos
  permanecen false. Las credenciales de sesion usaran un directorio privado local
  separado. La clave privada del owner no se monta en API.
- El descubrimiento fisico captura identidad, nunca declara CONNECTED definitivo
  y cierra la sesion; binding normal y canary de envio siguen pendientes.
