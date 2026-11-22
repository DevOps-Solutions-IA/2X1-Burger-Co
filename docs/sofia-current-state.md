# Sofia - Estado actual

## Transporte transaccional WhatsApp - ultimo corte 2026-11-21

VERIFIED: el circuito de facturas, comprobantes y avisos quedo conectado y
validado en local sobre el canal global, con autorizacion externa Ed25519,
aprobacion humana, fencing, revalidacion documental pre-I/O y reconciliacion.
El handler solo acepta `WHATSAPP_SEND_TRANSACTIONAL`; no crea outbox, comando,
intent ni pago. `assertExecutionState` y `assertCurrentForIntent` bloquean
settings, conversacion, cliente, consentimiento y fuente canonica dentro de la
transaccion del transporte. `CASH_CLOSE` sigue bloqueado sin autoridad de grupo.

VERIFIED: 775 pruebas backend focalizadas, 663 Web PASS y una omitida; typechecks,
builds, lint, secret scan, `git diff --check` y audit prod PASS. La integracion
PostgreSQL/HTTP aislada paso 8/8 sobre base nueva en tmpfs, sin reset: DI real,
RBAC, CAS de aprobacion, firma/journal/cuota, envio de PDF canonico a socket
mockeado, replay sin reenvio y reconciliacion. `realMessagesSent=0`.

BLOCKED: no se declara envio real ni binding fisico. Falta enrolar la clave
publica owner en el runtime, verificar una firma externa real, completar el
binding receive-only y validar el destinatario controlado. La restauracion total
del host exige revocar el epoch externo. Sin produccion, mensajes, cuentas,
migraciones, commit/push/merge ni cambios en `main`.
Informe: [transporte transaccional](reports/2026-11-21-whatsapp-transactional-transport.md).
Plan: [cocina y transporte](superpowers/plans/2026-11-20-kitchen-identity-and-transactional-whatsapp.md).

## Autoridad global desde Configuracion - corte 2026-11-20

VERIFIED: la sesion QR se registra una sola vez en WhatsappChannelModule,
fuera de SofiaModule. SOFIA consume inbound mediante puerto/bridge. La politica
privada whatsapp.channel.v1 tiene revision CAS, auditoria y habilitacion/pausa de
recepcion efectivas desde `/settings#whatsapp`. No depende de la pausa, kill ni
aprobacion del agente. Discovery no omite la pausa del canal.

VERIFIED: controles globales de estado, QR, conexion/desconexion/logout conectados;
no se conecto ninguna cuenta. Mutaciones/custodia admin-only, aliases con no-store.
270 pruebas backend y 647 Web PASS, una omitida; cinco grupos HTTP/PG/browser PASS.
Lint/typechecks/builds, audit prod y secret scan PASS. Revision independiente sin
hallazgos abiertos en el delta; no equivale a aprobacion productiva.

VERIFIED: imagenes locales instaladas, ambas cero HIGH/CRITICAL:
API `sha256:d114cc95df4052c09b946f1ee333bf274b7ea27c3c1cfa2e44c4c152e89b591b`;
Web `sha256:8012b061fe22e4e81c02a7f1d323004a7353d2ca0941d003a2c88d777ee9b246`.
API/Web saludables, DB normal 41/41 sin migracion/reinicio de PostgreSQL.
Sin produccion, envio real, activacion, commit/push/merge.

BLOCKED: independencia TRANSACCIONAL end-to-end y envios reales siguen pendientes.
No confundir autoridad de la sesion/recepcion con productores y ejecutor de envio.
Los seis usos siguen siendo solicitudes y sus efectivos no estan habilitados.
Informe: [canal global](reports/2026-11-20-whatsapp-global-channel-authority.md).
Los cortes inferiores son historicos; sus imagenes ya no son las instaladas.

## WhatsApp global y auditoria SOFIA - corte 2026-11-20 posterior

VERIFIED: configuracion por seis usos en `/settings#whatsapp`, revision CAS,
RBAC y auditoria atomica. Persiste preferencias, NO activa envios. El transporte
y binding siguen acoplados a SOFIA; la independencia operacional solicitada y
los productores de facturas/pagos/cierre siguen PENDIENTES. No es un nuevo sender.

VERIFIED: textos de acceso mesero/domiciliario corregidos y campana con licencia
integrada a cocina conservando dedup. Effect 3.22.1 y Next 15.5.29 remediados;
audit prod nivel low: cero vulnerabilidades conocidas. 187 pruebas backend y
639 Web PASS, una Web omitida; lint/typechecks/builds PASS. Cuatro grupos de
integracion HTTP/PG/browser PASS y cinco checks del runtime normal PASS.

VERIFIED: imagenes locales instaladas y escaneadas, cero HIGH/CRITICAL cada una:
API `sha256:301f29414d5f1e766a6645a898c089c0aafb830329128e1e927fc2f111fad8a2`;
Web `sha256:7a5884ef4ea8ee82b7b7aae2dd98915ac2c7d8fdfedfead25dac7d62b902339f`.
API/Web saludables; DB normal 41/41, PostgreSQL no reiniciado ni migrado.
Sin produccion, binding fisico, envio real, activacion, commit/push/merge.

BLOCKED: auditoria SOFIA confirma canary sin ejecutor integrado, lectura de pagos
legacy 410 y checks constantes que no acreditan readiness. No se corrigieron
silenciosamente ni se declararon PASS. El HIGH historico Effect de los cortes
inferiores esta remediado por este parche; los demas gates siguen pendientes.

Informe: [configuracion y validacion](reports/2026-11-20-whatsapp-settings-and-operational-readiness.md).
Auditoria: [SOFIA completa](reports/2026-11-20-sofia-complete-operational-audit.md).
Plan: [canal y activacion](superpowers/plans/2026-11-20-whatsapp-operational-activation.md).
Los cortes inferiores conservan evidencia historica; sus imagenes ya no son
las instaladas. No hubo CI remoto del arbol dirty actual.

## Referencia de imagen local - corte 2026-11-20

VERIFIED: Web local actualizado por mejoras exclusivas de visualizacion de cocina.
SOFIA/CRM conserva la navegacion del corte 2026-11-19. Imagen Web actual:
`sha256:efdd2fed5f3a4d48a62a802635fac84129aa7329149eb05145dacfd01b2892fe`.
Web healthy, API READY y DB local 41/41. API/PostgreSQL no reiniciados.
Sin activacion, produccion, envio real, commit/push/merge. Los cortes inferiores
conservan evidencia historica; sus imagenes ya no son la instalada.
Informe: [cocina](reports/2026-11-20-kitchen-complete-cards.md).

## Navegacion integrada local - corte 2026-11-19

VERIFIED: Clientes Sofia integrado como pestana de SOFIA. Se elimina su entrada
duplicada en el menu general; se conserva la navegacion dentro de la ficha del
cliente. Resumen operativo simplificado sin metricas tecnicas de validacion.
Revisiones/Actividad siguen accesibles como enlaces secundarios. Backend,
contratos, Prisma, permisos y controles de envio no se cambian en esta tarea.

VERIFIED: 609 pruebas Web PASS/una omitida, 17 arquitectura, 77 backend,
33 checks de navegador/API/PG aislados PASS. Lint/typecheck/build Web y secret
scan PASS. Imagen Web LOCAL instalada en :3301:
`sha256:e314df72740d8946128606a5ba52a2e6f964f264d67225af366a9c52dc08f5e5`.
Escaneo de esta imagen: cero HIGH/CRITICAL. API READY, DB local 41/41; solo Web
recreado. Sin produccion, envio real, activacion, commits, push ni merge.

BLOCKED: audit global de dependencias detecta un HIGH en
`prisma > @prisma/config > effect` (GHSA-7589-6fvf-x4pw); no se suprime ni
remedia en este cambio de presentacion. No equivale a CI o release aprobado.
El canary pendiente permanece separado y no habilitado.

Informe: [navegacion integrada](reports/2026-11-19-sofia-integrated-navigation.md).
Los cortes inferiores son evidencia historica de sus respectivas fechas;
la imagen del corte 2026-11-16 ya no es la instalada.

## Panel operativo local - corte 2026-11-16

VERIFIED: se revisaron 13 rutas canonicas SOFIA/CRM y dos redirecciones heredadas
en `inventario-local-integration`. El panel conserva la identidad general de
Caja/POS, presenta estados operativos y mantiene las restricciones efectivas.
La vinculacion de WhatsApp ahora tiene sus controles existentes junto al QR.
Se corrigieron contratos de escritura, cache por actor/permisos y el cierre del
formulario de oportunidades. No se cambiaron backend, schema ni migraciones en
esta intervencion.

VERIFIED: 604 pruebas Web PASS/una omitida, 17 arquitectura, 77 backend y 33
validaciones reales API/PG/navegador. Imagen Web LOCAL instalada y healthy:
`sha256:ab8dba47a936de77e1a7d0888a853143b44aef842a23821757067daf4c14b091`.
Escaneo de esa imagen: cero HIGH/CRITICAL. Web login 200; API readiness READY,
DB local 41/41. Solo se recreo Web; API y PostgreSQL normales no se reiniciaron.

Este es un candidato local sucio sobre `8f28be2db3f96cf7f09817dc02ac50de36c0cbb3`,
no un nuevo SHA publicado ni un CI remoto aprobado. No hubo commit/push/merge,
acceso productivo, envio real ni activacion. El canary criptografico de abajo
sigue siendo un trabajo separado, incompleto y no habilitado para envio.

Informe: [panel operativo](reports/2026-11-16-sofia-operational-workspace.md).

## Canary local autorizado - corte 2026-11-16

USER_DECISION: se autoriza preparar y probar hasta dos mensajes reales, solo en
local, a un destinatario controlado, durante un maximo de 15 minutos y con
aprobacion externa verificable. Esto no autoriza outbound general, automatizacion,
clientes reales, pagos ni produccion.

VERIFIED en el worktree `inventario-local-integration`: verificador Ed25519 y
ledger de cupo implementados sin registro en el runtime; 74 pruebas unitarias,
typecheck y build API pasan. Las herramientas offline tienen cinco pruebas
adicionales aprobadas. Ninguna de estas pruebas acredita envio ni binding real.
Tambien pasan ocho pruebas de ledger con PostgreSQL real desechable, incluyendo
conexiones concurrentes y rollback de auditoria. La revision independiente detecto
reapertura de cuota tras perdida total del ledger: el envio sigue NO-GO hasta
proteger tambien ese caso con estado fuera de la DB y su integracion obligatoria.
VERIFIED posteriormente: journal offline con 41 pruebas adicionales PASS. Su
finalizacion esta bloqueada hasta revisar el ejecutor confiable; no acredita dos
envios ni reemplaza la fachada journal + PG pendiente. La perdida/rollback total
del host requiere custodia/epoch externo, no una recuperacion automatica.

USER_DECISION posterior: el owner confirma creacion interactiva de una clave
cifrada exclusiva. VERIFIED: publica Ed25519, fingerprint coincidente y permisos
locales restrictivos; el agente no abrio la privada. Esto no prueba todavia una
firma externa ni constituye por si solo enrolamiento del runtime.

BLOCKED para activar: falta enrolar la publica y verificar una firma externa,
completar el binding fisico y verificar el destinatario. Tambien falta
la integracion acotada de ejecucion mediante SecureCommand y el gateway existente.
La firma de backups no se reutiliza. Una sesion admin o un contexto JSON aportado
por el solicitante no establecen por si solos una raiz de confianza.

No se han enviado mensajes ni iniciado la ventana real. El envio general sigue
bloqueado. La API local fue preparada para descubrimiento QR receive-only, sin
llamar a connect ni iniciar binding fisico. Readiness READY sobre DB local de
41/41; produccion, auto reply, Auto Safe y pagos siguen deshabilitados.
Plan: [canary local gobernado](superpowers/plans/2026-11-16-local-whatsapp-governed-canary.md).
Los cortes siguientes se conservan como evidencia de sus fechas, no como prueba
de activacion del canary actual.

## Consolidacion - corte inicial 2026-11-01 22:25 UTC

La linea candidata unica es PR #59, rama `feat/phase8-crm-workspace-rebuild`,
basada en `main` `c06db9454a2081f7acb40526dff7b9d2f28ae0a5` al iniciar este corte.
Concentra el workspace CRM, remediacion de dependencias y cobertura CI rescatada
de #57. El expediente de #58 se conserva sin reescribir su evidencia historica.
Las correcciones de #38 y #39 ya fueron rescatadas por #53 y #55; no deben
fusionarse sus implementaciones antiguas por encima de esos rescates.

Estado en este corte: VALIDACION EN CURSO, no release aprobado. El CI `41356371795` paso audit,
secret scan, Prisma y builds, pero fallo en concurrencia de refresh tokens por
agotamiento del pool en la orquestacion del test. No acredita los jobs posteriores.
La reparacion debe preservar el comportamiento productivo de autenticacion.

Se identificaron dos stacks Docker locales con frontera 39: uno con API/Web de
distinto SHA y otro coherente pero anterior a main. No certifican el candidato.
El usuario local solicitado no se encontro en esas dos bases activas; no se ha
creado un sustituto ni restablecido su password. Localizar su base y validar una
pareja API/Web del mismo SHA es trabajo pendiente, no evidencia de exito.

Produccion no se consulta ni modifica en esta consolidacion. Bold real,
outbound WhatsApp, auto reply y auto safe siguen fuera del alcance de activacion.
Los cortes siguientes conservan el contexto y limites de sus fechas.

## Reconciliación de fuente y CI — 2026-10-19

La fuente publicada revisada es `main` en `c06db9454a2081f7acb40526dff7b9d2f28ae0a5`. La [ejecución CI 38097296593](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/actions/runs/38097296593) terminó en `success` sobre ese SHA el 2026-10-11. Este corte verifica GitHub y su CI; no recertifica el runtime de WSL, los contenedores del owner, las migraciones aplicadas, el canary físico ni un despliegue productivo.

La implementación de Macro Phase 8/CRM ya fue fusionada en [PR #23](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/23). Su presentación atravesó la reversión [#26](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/26) y el reinicio de presentación [#27](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/27); la Torre de Control y el CRM se reintegraron con [#45](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/45) y recibieron la actualización visual y de controles WhatsApp de [#56](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/56). El wiring supervisado de IA y la migración 39 de [#31](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/31) también están fusionados. Estos hechos no certifican su activación física.

El modo de descubrimiento incorporado en [PR #52](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/52), deshabilitado por defecto y prohibido en producción, aborda la circularidad del binding descrita en la validación del 2026-10-06. Obtener la identidad, escanear el QR y completar el canary receive-only formal siguen requiriendo evidencia del entorno y la interacción física correspondiente. La evidencia aislada del 2026-08-17 no se convierte por esta reconciliación en aprobación del canary actual.

Los apartados siguientes conservan los resultados de sus fechas y candidatos. Las menciones históricas a CI pendiente, ausencia de remote, frontend revertido, frontera de 37 migraciones o ramas sin fusionar deben contrastarse con este corte y con sus PRs; no definen por sí solas trabajo pendiente actual. El alcance, las fuentes y la recuperación local todavía no ejecutada se detallan en [el expediente de consolidación](../.engineering/reports/consolidation-audit-2026-10-19/README.md).

Ultima validacion runtime documentada en este archivo: 2026-10-06 (Fase 2 del programa "SOFIA operational reintegration").

Este archivo es la fuente de verdad vigente para agentes. Los reportes historicos solo son evidencia de capacidad anterior y no certifican el runtime actual.

## Estado demostrado en el candidato Fase 2 (2026-10-06)

Candidato: rama `fix/sofia-operational-reintegration-20261005`, HEAD
`5fc0fe75b2f6e39b087384fc4c4aa08f1045f060` (base `08fe398c456d8d5da9f98ddff7a5fbbc644c75ab`).
Imagenes probadas: `inventory-fastfood-api:0.1.0-5fc0fe75b2f6-1791253207` /
`inventory-fastfood-web:0.1.0-5fc0fe75b2f6-1791253207`, sin reconstruir, exactamente
las compiladas desde ese HEAD.

Todo lo siguiente fue verificado en un laboratorio de preproduccion NUEVO y aislado
(`sofia-phase2-preprod-20261006`: red/volumenes propios, Postgres sintetico en tmpfs,
HTTPS real via nginx con CA local efimera y perfil Chromium/Playwright con su propia
base NSS confiando en esa CA, sin `ignoreHTTPSErrors`), destruido por completo al
terminar (contenedores, red y secretos efimeros eliminados). No se toco
`inventario-api-1`/`inventario-web-1`/`inventario-postgres-1` ni ningun laboratorio
previo (`inventario-sofia-qr-canary-*`, `inventario-sofia-phase-a-review-*`): quedaron
`Up` sin reinicio antes y despues.

- UI: `/sofia`, `/sofia/performance`, `/sofia/validation`, `/sofia/conversations`,
  `/sofia/safety`, `/sofia/whatsapp-qr` cargan datos reales tipados desde el backend
  (verificado desde un navegador real; capturas y log de llamadas de red en el
  laboratorio efimero, no conservadas tras la destruccion salvo JSON sanitizado).
- CRM: `customers`, `pipeline`/`pipelines`, `segments`, `campaigns`, `tasks` y
  Customer 360 responden 200 con datos reales del backend (se creo un unico cliente
  sintetico via la API real de CRM para poder probar Customer 360; resto de colas
  legitimamente vacias, nunca fabricadas).
- Envio de campanas: permanece bloqueado de forma incondicional. Prueba real: crear
  campana -> intentar enviar (desde la UI y via API) -> respuesta
  `{"status":"BLOCKED","reason":"BAILEYS_PROACTIVE_OUTREACH_DISABLED","sent":false}`.
- Monitoreo de red del navegador durante toda la sesion (67 llamadas `/api/` reales
  observadas): ninguna mutacion de POS/Caja/Stock/Checkout/Pagos se origino desde la
  UI de SOFIA. Las unicas llamadas fuera de `/sofia/*` fueron lecturas (`GET`) de
  `cash-register/current`, `inventory/movements` y `reports/operational` que alimentan
  un widget compartido del shell de la app (no SOFIA), todas de solo lectura.
- SecureCommand/RBAC: `GET/POST /admin/secure-commands*` protegido por
  `@Roles('admin','supervisor')` + permisos; confirmado con credenciales sinteticas
  reales: admin -> 200, cashier -> 403, sin token -> 401. No existe ruta de creacion
  de comandos (solo listar/detalle/aprobar/rechazar).
- Governance/Runtime Safety: `control/pause-global`, `control/resume-global`,
  `control/kill-switch/activate`, `control/kill-switch/deactivate` ejercidos en el
  laboratorio aislado y revertidos al estado seguro documentado
  (`globalPaused:false`, `killSwitchActive:false`, `qrRealAllowed:false`,
  `deepSeekRealAllowed:false`, `autoSafeProductionAllowed:false`) antes de destruirlo.
- DeepSeek: credencial aprobada ya presente en configuracion protegida del host
  (`.env` del checkout de trabajo, permisos 600), habilitada solo para este
  laboratorio aislado con `SOFIA_AI_MODE=dry_run`. `admin/sofia/ai/status` real:
  `deepseekEnabled:true`, `deepseekConfigured:true`, `apiKeyExposed:false`,
  `backendOnly:true`. `admin/sofia/ai/health-check` real:
  `ok:true, message:"DeepSeek respondio correctamente al sondeo acotado."` (HTTP real
  a DeepSeek, no mock). Un caso de analisis dry-run end-to-end (mensaje -> sugerencia
  IA -> SafetyGuard) **no** se pudo ejercitar en esta imagen de produccion: las rutas
  `agent/process`, `sandbox/*` y `ai/test` estan protegidas por `SofiaTestOnlyGuard`,
  que exige `NODE_ENV=test` (deliberadamente no se activo, para no degradar el
  candidato bajo prueba) y la unica otra via de entrada real es un inbound WhatsApp
  autentico, bloqueado por el punto de corte fisico descrito abajo. SafetyGuard sigue
  siendo arquitectonicamente la autoridad final: ninguna ruta de sugerencia de IA
  aplica una accion sin pasar por el, y las rutas que la bypasean para pruebas estan
  deshabilitadas en modo produccion.
- WhatsApp QR receive-only: arranque del contenedor en modo `WHATSAPP_QR_ENABLED=true`
  sin `WHATSAPP_EXPECTED_ACCOUNT_ID/BUSINESS_IDENTITY/SESSION_OWNER` fue rechazado al
  boot con `SOFIA_PROD_WHATSAPP_ACCOUNT_BINDING_REQUIRED` (invariante permanente
  confirmado activo). Con bindings sinteticos de laboratorio (no un numero/`@lid`
  real) y `WHATSAPP_QR_ALLOW_RECEIVE=true`, `WHATSAPP_QR_SANDBOX_ONLY=false`,
  `WHATSAPP_MODE=receive_only`, `WHATSAPP_QR_ALLOW_REAL_SEND=false`,
  `SOFIA_AUTO_REPLY_ENABLED=false`, `SOFIA_AUTO_SAFE_ENABLED=false`: el endpoint de
  estado respondio `status:"DISABLED"`, `reason:"QR_GOVERNANCE_NOT_APPROVED"`, y el
  intento explicito de aprobar `qrRealAllowed:true` via
  `POST admin/sofia/governance/settings` fue rechazado con
  `{"status":"BLOCKED","reason":"PHASE_NOT_READY"}` porque el gate exige que
  `WHATSAPP_EXPECTED_ACCOUNT_ID` tenga formato de numero real y
  `WHATSAPP_EXPECTED_BUSINESS_IDENTITY` tenga formato `@lid` (identidad que solo se
  observa tras una conexion fisica real previa). **Punto de corte**: generar un QR
  real escaneable requiere que el owner fisico conecte primero una cuenta de WhatsApp
  Business real para obtener su `@lid`, configure ese binding exacto, y solo entonces
  el gate de gobernanza puede aprobarse. No se fabrico ni se simulo ese binding.
  `whatsappOutbound`, `boldMutation` y `orderExecution` se mantuvieron
  `DISABLED_BY_POLICY` durante toda la prueba.

Matriz de capacidades (estado real demostrado, no inferido, al cierre de Fase 2):

| Capacidad | Estado |
| --- | --- |
| UI SOFIA (overview/performance/validation/conversations/safety/whatsapp-qr) | GO (datos reales) |
| CRM (customers/pipeline/segments/campaigns/tasks/360) | GO (datos reales) |
| SecureCommand (listar/detalle/aprobar/rechazar, sin creacion) | GO (RBAC confirmado) |
| Gobernanza (pause/resume/kill-switch) | GO (ejercido y revertido) |
| Safety/Runtime Safety | GO (estado real, sin gates debilitados) |
| DeepSeek dry-run (conectividad/health) | GO (HTTP real, sin mock) |
| DeepSeek dry-run (caso conversacional end-to-end) | BLOCKED (ver nota arriba) |
| QR receive-only (arquitectura y guards) | GO (bindings/guard enforcement reales) |
| QR receive-only (conexion real/CONNECTED) | BLOCKED_PHYSICAL_OWNER_ACTION_REQUIRED |
| Envio real WhatsApp | OFF (bloqueado, confirmado) |
| Auto Reply | OFF (confirmado) |
| Auto Safe productivo | OFF (confirmado) |
| Produccion | NO activada (fuera de alcance de esta fase) |

## Decision vigente (HISTORICO / OBSOLETO respecto al candidato Fase 2 de arriba)

La seccion siguiente describe el estado de un release anterior
(`291d541f408d14b3c9b66942583dc6a8c7522bcb`, 2026-08-12) y se conserva como evidencia
forense. No certifica el runtime del candidato `5fc0fe75` descrito arriba, que
restaura la Torre de Control SOFIA y el CRM sobre ese mismo main seguro.

**El core backend de Phases 3 a 7 esta desplegado en produccion. Las capacidades operativas Sofia, Bold real y WhatsApp automatico permanecen desactivadas y requieren activacion controlada separada.**

El release candidate `291d541f408d14b3c9b66942583dc6a8c7522bcb` paso CI completa en el run `31643203916` y se publico, firmo, atesto y escaneo en GHCR mediante el run `31645550036`. Produccion ejecuta exactamente los digests API `sha256:e32088d15bc8ed385fb4942315e60dff94aa1dd0c5a07ca195a33dccf0a0e62d` y Web `sha256:59445f98eec492c99e5ecdf3065a3c901fef0d736e8b85e6844e4ba3a7b841ac`. La base productiva fue migrada secuencialmente de 33 a 37 y quedo saludable en 37/37. Real Bold, creacion de pedidos/pagos/cocina, envio WhatsApp, inbound QR y auto reply permanecen desactivados.

## Controles verificados del runtime

Estos controles fueron verificados despues del despliegue por identidad de
imagen, health/readiness, smoke no financiero y reconciliacion de filas.

| Control | Estado | Fuente |
| --- | --- | --- |
| Modo Sofia | Supervisado | Runtime safety backend |
| WhatsApp | QR e inbound desactivados hasta binding controlado | Runtime config fail-closed |
| Envio real | Bloqueado | Runtime safety y adaptadores |
| Auto reply | OFF | Runtime safety |
| Auto Safe productivo | OFF | Runtime safety |
| Core productivo | Desplegado | Digests GHCR + readiness 37/37 |
| PAID desde WhatsApp | Imposible | SafetyGuard/payment webhook |
| Pagos publicos | Seleccion bloqueada | `PRODUCTIVE_ACTION` gate |
| DeepSeek | Dry-run de texto | Provider backend |
| Imagen | Sin vision; requiere texto o humano | Fallback multimedia |
| Audio | Solo usa transcripcion disponible | Fallback multimedia |
| Catalogo | Producto persistido y precio positivo | Catalog service |
| Sandbox | Separado y oculto por defecto | Source/scope backend |
| Phase 3 outbound | Implementado pero deshabilitado | Secure command + runtime gate |
| Migraciones | 37/37 productivo | 33->34->35->36->37 secuencial PASS |
| Artefactos | API/Web por digest | GHCR firmado, SBOM/SLSA y 0 HIGH/CRITICAL |
| Phase 7 | Runtime `291d541`; CI `31643203916` PASS | Sin migration 38 |

## Capacidades implementadas

- Prompt canonico persistido `SOFIA_MASTER_PROMPT_V2` con reglas de no invencion, escalamiento y proteccion comercial.
- DeepSeek V4 Flash integrado exclusivamente como candidato de texto en dry-run; SafetyGuard conserva la decision final y `sent=false`.
- Catalogo comercial conectado a `Product`: una configuracion sin producto activo o sin precio positivo se marca `CONFIGURATION_ONLY` y no se ofrece.
- Multimedia honesta: audio sin transcripcion e imagen sin texto no se interpretan; requieren confirmacion escrita o revision humana.
- Inbox sanitizado con scopes `real`, `internal_validation`, `sandbox` e `historical` sin sumar pruebas como operacion real.
- CRM acotado con identidad HMAC, telefono enmascarado, perfil, consentimientos, etiquetas, segmentos y timeline; campañas y envios permanecen bloqueados.
- Provider Bold y webhook firmado disponibles para integracion controlada; una aprobacion externa queda en `MANUAL_REVIEW` y nunca marca PAID.
- Ubicacion WhatsApp logistics-only exige correlacion exacta. Sin identidad confiable queda en revision manual y no toca pricing.
- QR Baileys solo puede iniciar con configuracion habilitada, `qrRealAllowed=true`, pause OFF y kill switch OFF.
- Respuestas administrativas sanitizan secretos, telefonos, direcciones, QR raw y payloads de proveedor.
- El candidato Phase 3 normaliza eventos, reclama inbound de forma atomica, separa estados de la IA y centraliza consentimiento y handoff versionado.
- El candidato Phase 3 agrega estado de entrega append-only, politica de medios metadata-only y binding de cuenta/sesion sin persistir credenciales.
- `SOFIA_SEND_WHATSAPP` usa el nucleo de comandos seguros, pero su definicion y validacion de runtime mantienen la ejecucion deshabilitada.
- Phase 4 agrega estado comercial versionado, catalogo/precio/disponibilidad de dominio, delivery/takeaway, preferencia de pago sin mutacion y confirmacion exacta de borrador.
- Los borradores historicos sin hash, expiracion, fulfillment y pago vinculados son no confirmables hasta ser refrescados.

## Validacion actual

| Capa | Resultado | Limite |
| --- | --- | --- |
| Prisma validate | PASS | Schema candidato local |
| API/Web typecheck, build y lint | PASS | Runtime source `291d541` |
| Phase 6 CI | PASS y fusionada | PR #11 |
| Phase 6 focalizada | 219/219 PASS | PostgreSQL aislado |
| Phase 7 focalizada | 253/253 PASS dos veces; CI remoto PASS | PR #12, run `31316328069` |
| Release candidate final | PASS | CI `31643203916`, SHA `291d541` |
| Concurrency/fault/load | 41/41 PASS | PostgreSQL aislado |
| Checkout/payment Phase 5 | 15/15 PASS | PostgreSQL aislado |
| Suite critica/RBAC | 92/92 PASS | PostgreSQL aislado |
| Migraciones | Fresh, restore 33->37 y produccion 37/37 PASS | Sin migration incompleta o rollback |
| Seguridad | Audit y secret scan PASS; critical/high abiertos 0 | Secretos fuera del repositorio |
| Runtime productivo | API/Web healthy; readiness 37/37 | SHA `291d541`, digests GHCR exactos |
| Reconciliacion | PASS | Ventas, pagos, caja, stock, tickets y webhooks preservados |
| Efectos inesperados | 0 | Sin checkout, intent, link ni transition creados |

## Datos reales, sandbox e historico

- `MOCK_ADMIN` y provider/mode mock siempre son sandbox.
- Conversaciones archivadas son historicas.
- La validacion interna no suma como operacion comercial.
- Con operacion real deshabilitada, la vista principal muestra cero conversaciones comerciales reales.
- No se inventan metricas cuando la fuente no existe.

## CRM y privacidad

- La UI CRM es de consulta; no crea campañas, mensajes, pagos, pedidos ni efectos operativos.
- La identidad principal nueva se deriva con HMAC y se muestra enmascarada.
- `CRM_IDENTITY_HASH_SECRET` debe existir en un secret store aprobado. La clave singular
  `CRM_IDENTITY_HASH_SECRET_PREVIOUS` conserva compatibilidad con la rotacion anterior y
  `CRM_IDENTITY_HASH_SECRET_PREVIOUS_KEYS` retiene generaciones mas antiguas, de nueva a vieja,
  separadas por coma. Todas las claves deben ser distintas y permanecer disponibles mientras
  existan referencias historicas generadas con ellas.
- El almacenamiento legado de memoria/telefonos y su politica de retencion requieren aprobacion legal/security antes de activar Sofia con clientes.
- Consentimiento comercial explicito y canal outbound aprobado son requisitos previos a cualquier campaña.

## Gates de activacion pendientes

1. Aprobar retencion, consentimiento y tratamiento de PII con owner legal/security.
2. Completar secret store, rotacion y alert routing operativo.
3. Validar binding exacto de cuenta/sesion y ejecutar canary fisico receive-only.
4. Aprobar allowlist comercial y activacion gradual de inbound Sofia.
5. Autorizar separadamente Bold real, un destinatario de prueba, outbound WhatsApp y auto messaging.

### Evidencia parcial del gate 3 (2026-08-17)

El binding exacto de cuenta/sesion y una conexion Baileys real (`CONNECTED`) fueron
validados el 2026-08-17, pero en un entorno Docker aislado local y ad-hoc, **no** en
el pipeline formal de canary del proyecto ni en ningun entorno compartido. Envio
real, auto-reply y auto-safe permanecieron en `false` durante toda la validacion;
un mensaje real de un numero fuera del allowlist llego y fue bloqueado correctamente
(`ALLOWLIST_REQUIRED`), demostrando que el pipeline receive-only funciona de punta a
punta. Detalle completo y campos verificados en
`.engineering/sofia-production/evidence/2026-08-17-receive-only-canary-reconciliation/evidence-report.md`.
Esto es evidencia tecnica de que el mecanismo funciona, no una certificacion de que
el gate 3 esta completo para el programa formal — esa decision queda para el owner.

## Owner gates

- Security/privacy owner, base juridica CRM y retencion de PII.
- Secret rotation/acceptance, secret store y alert routing productivo.
- QR fisico, cuenta/sesion real y allowlist comercial final.
- Credenciales/activacion Bold real y automatic customer messaging autorizados por separado.

## Regla Maxy Family

Composicion autorizada:

```text
6 burgers + 1 porcion personal de papitas + 1 Pepsi 1.5 L
```

Upsell permitido:

```text
Si quieres que todos acompanen con papitas, puedes agregar porciones adicionales.
```

No afirmar papas grandes, familiares o para todos como parte incluida.

## Regla de interpretacion

Una evidencia fisica historica de QR o DeepSeek no sustituye una validacion sobre el artifact actual. Si otro documento contradice este archivo, prevalece este estado y debe investigarse la discrepancia.
