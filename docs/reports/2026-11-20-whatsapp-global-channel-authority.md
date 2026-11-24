# Configuracion como autoridad global del canal WhatsApp

## Solicitud y resultado

USER_DECISION: Configuracion, no SOFIA, debe gobernar WhatsApp para el sistema.
Trabajar en local sin activar envios ni produccion, conservando el trabajo previo.

VERIFIED: la autoridad de la sesion QR y de su elegibilidad de recepcion ya es
global. No se presenta esto como independencia transaccional end-to-end: envio,
productores documentales y ejecutor gobernado siguen pendientes de implementacion.

Rama: `fix/delivery-jamundi-address-discovery-20261108`.
HEAD base: `8f28be2db3f96cf7f09817dc02ac50de36c0cbb3`, con cambios previos sin commit.
No hubo commit/push/merge ni CI remoto. El SHA no identifica todo el arbol dirty.

## Codigo conectado

- `WhatsappChannelModule` registra la unica instancia del gateway/provider QR.
  `SofiaModule` la importa, no la vuelve a instanciar.
- El gateway depende de un puerto `WhatsappInboundConsumer`, no del servicio
  del agente. `SofiaWhatsappChannelConsumer` registra a SOFIA como consumidor.
  El modulo global compila sin cargar SofiaModule; sin consumidor no finge
  que un inbound fue procesado. El procesamiento de inbound existente se conserva.
- Se reutilizan socket, auth directory, ownership, leases y fencing. Nombres
  historicos de clase y claves de sesion siguen por compatibilidad; no representan
  propiedad del agente. No se creo un segundo transporte ni una segunda cola.
- Politica privada `whatsapp.channel.v1`: schemaVersion, revision, enabled,
  paused. Defaults deshabilitado/pausado; CAS y auditoria atomica. Una politica
  corrupta no habilita el canal. Los permisos de envio no estan en este documento.
- El gate QR consulta solo esa politica global y conserva requisitos de proveedor,
  entorno, almacenamiento, identidad y receive-only. No lee SOFIA_GLOBAL_PAUSED,
  SOFIA_KILL_SWITCH ni SOFIA_QR_REAL_ALLOWED como autoridad del canal. Esto no
  elimina los controles del agente ni habilita su automatizacion.
- Discovery no omite la pausa global. Una aprobacion SOFIA antigua no se promueve
  a aprobacion global. No se migro ni elimino historico de gobernanza.

## Operacion desde Configuracion

URL: http://localhost:3301/settings#whatsapp

| Endpoint | Acceso / efecto |
| --- | --- |
| GET /settings/whatsapp/channel/policy | Admin/supervisor con settings.read; politica propia |
| PATCH /settings/whatsapp/channel/policy | Admin con settings.update; expectedRevision y booleanos estrictos |
| GET /settings/whatsapp/channel/status | Admin/supervisor con settings.read; estado real del gateway |
| POST /settings/whatsapp/channel/connect | Admin con settings.update; inicia binding QR existente |
| POST /settings/whatsapp/channel/disconnect | Admin con settings.update; desconecta la unica sesion |
| POST /settings/whatsapp/channel/logout | Admin con settings.update; cierra la sesion y requiere nuevo binding |

VERIFIED: la tarjeta de Configuracion usa exclusivamente estos endpoints, sin
hooks ni endpoints admin/sofia. Cache aislada por actor/permisos, respuestas
acotadas, QR PNG validado y vigente, confirmacion explicita de cambios de sesion,
errores sanitizados y borrador preservado tras conflicto. Guardar politica no
inicia una conexion ni envia. Abrir Settings tampoco inicia una conexion.

La habilitacion/pausa de recepcion tiene efecto ejecutable; no es una preferencia
decorativa. El QR necesita una cuenta controlada, identidad verificada y las
condiciones de proveedor ya existentes. DISCOVERY_CAPTURED no equivale a CONNECTED.
No se escaneo ni conecto una cuenta durante esta entrega.

Los seis usos del panel anterior siguen siendo solicitudes, no habilitaciones de
envio: comprobantes, confirmacion de pago, recogida, despacho, cierre y SOFIA.

## Revision independiente

VERIFIED: participaron cinco agentes en politica, Web, analisis de envio,
regresion QR y revision de seguridad. El revisor encontro dos P2: mutaciones
legacy con permiso supervisor y QR sin no-store. Ambos corregidos y revalidados:
aliases y servicio ahora admin-only para mutaciones/custodia; lecturas QR y
respuestas de sesion no-store. UI legacy tambien bloquea mutacion a supervisor.
No se reabrieron rutas legacy de envio; la fachada retirada sigue sin socket.

No hay hallazgos nuevos en el delta revisado. Esto no es certificacion productiva
ni aprobacion de envio. Los tests HTTP focalizados usan identidad sustituida;
el laboratorio adicional prueba autenticacion JWT real.

## Evidencia ejecutada

| Verificacion | Resultado |
| --- | --- |
| RED inicial de independencia | Seis fallos observados antes del cambio de autoridad |
| Backend focalizado final, 16 suites | 270 PASS |
| Web completa | 647 PASS, cero fallos, una omitida |
| API/Web typecheck | PASS |
| API build y builds Docker API/Web | PASS |
| Web lint y lint API del delta | PASS |
| pnpm install --frozen-lockfile | PASS; lock consistente, sin upgrades |
| pnpm audit --prod --audit-level=low | PASS; cero vulnerabilidades conocidas |
| Secret scan y git diff --check | PASS |
| PostgreSQL/HTTP/browser aislados | Cinco grupos PASS |

El laboratorio uso una base nueva en tmpfs, solo loopback, con las 41 migraciones
existentes, sin reset. Pruebo CAS con dos escritores reales, rollback ante fallo
de auditoria, 401/403, rechazo de payload extra, pausa global bloqueando connect,
SOFIA pausada/kill ON sin apropiarse del canal, aislamiento de claves privadas,
guardado del panel en navegador, seis usos preservados y cero mensajes SENT en
esa base de pruebas. La excepcion 503 inyectada es esperada y acredita rollback;
no es un fallo normal del runtime. Contenedores temporales detenidos/eliminados.

La imagen Web final se probo en navegador; el API del laboratorio arranco desde
fuente. El smoke posterior valida el binario API instalado en el entorno normal.
La prueba omitida es geometria CSS de cocina condicionada por flag, no una
prueba WhatsApp declarada PASS. No se certifican altavoces fisicos ni binding real.

Evidencias: `test-results/whatsapp-channel-authority-20261120/`.

## Imagenes y runtime local

VERIFIED imagen API instalada:
`sha256:d114cc95df4052c09b946f1ee333bf274b7ea27c3c1cfa2e44c4c152e89b591b`.
VERIFIED imagen Web instalada:
`sha256:8012b061fe22e4e81c02a7f1d323004a7353d2ca0941d003a2c88d777ee9b246`.

VERIFIED: Trivy fijado por digest, OS y librerias, sin ignorar no corregidos:
cero HIGH/CRITICAL en ambas imagenes exactas. El scanner avisa que Alpine 3.24
no figura en su lista EOL; ejecuto los analisis Alpine/Node. SBOM runtime generado:
300 componentes API, 49 Web. No se publicaron estas imagenes ni se atestaron como
release remoto reproducible.

VERIFIED: API/Web normales saludables, health/readiness 200 y DB compatible 41/41.
PostgreSQL no reiniciado: StartedAt `2026-11-16T00:33:38.044280083Z`.
Base normal `inventory_local_kds_clean_test`; no se migro ni reseteo esa base.
VERIFIED smoke normal: nueve checks PASS y cero errores de navegador; endpoints
globales/alias QR rechazan anonimos con 401, Settings redirige a login, proxy
readiness responde 200 y accesos mesero/domiciliario conservan texto negro.
Se conservaron imagenes anteriores para rollback local:
API `sha256:301f29414d5f1e766a6645a898c089c0aafb830329128e1e927fc2f111fad8a2`,
Web `sha256:7a5884ef4ea8ee82b7b7aae2dd98915ac2c7d8fdfedfead25dac7d62b902339f`.

Sin cambios de schema/migraciones, POS, stock, caja, pagos, precios o catalogo en
esta intervencion. Los numerosos cambios anteriores del worktree se conservan.
Flags de envio QR, auto reply, Auto Safe, produccion y pagos operativos siguen OFF;
solo se cambiaron las referencias API_IMAGE/WEB_IMAGE del runtime local.

## Pendiente para envio transaccional independiente

BLOCKED: no afirmar que facturas/avisos ya se envian. SecureCommand, policy de
notificaciones, readiness POS y gateway de envio siguen ligados a SOFIA y bloqueados.
El provider QR aun no implementa envio aprobado. Faltan productores documentales,
transporte PDF privado y ejecutor con autorizacion externa/limites/revocacion.

Recomendacion tecnica concreta: nuevo tipo WHATSAPP_SEND_TRANSACTIONAL en el
motor existente, sin cambiar operational a false ni duplicar outbox; binding de
intent/cuenta/destinatario/hash/policy, firma externa antes del I/O, canal global
como gate y SOFIA como scope separado. Conservar UNKNOWN_RESULT/recovery y nunca
reactivar automaticamente intents suprimidos. Corregir primero evidencia de
preparacion para aviso de recogida y ventana de aprobacion frente al retry budget.

Este documento no autoriza esa activacion ni certifica independencia de envios.
Plan pendiente: [activacion gobernada](../superpowers/plans/2026-11-20-whatsapp-operational-activation.md).

ESTADO: GESTION_GLOBAL_DEL_CANAL_VALIDADA_LOCALMENTE; ENVIO_TRANSACCIONAL_PENDIENTE.
