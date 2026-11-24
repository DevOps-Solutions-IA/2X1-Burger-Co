# WhatsApp global, accesos operativos y campana de cocina

## Estado de entrega

VERIFIED: implementacion local sobre la rama de integracion
`fix/delivery-jamundi-address-discovery-20261108`, HEAD
`8f28be2db3f96cf7f09817dc02ac50de36c0cbb3`, con trabajo previo sin commit.
Este SHA no identifica por si solo el arbol completo. No se hizo commit, push,
merge, publicacion ni acceso a produccion en esta intervencion.

VERIFIED: seis agentes participaron en auditoria de acoplamiento, auditoria
SOFIA, accesos/parches, audio, implementacion de control plane y revision de
seguridad. La revision independiente no encontro defectos bloqueantes dentro
del alcance de preferencias persistidas; no certifica un sender operativo.

## Configuracion implementada

- Panel en `/settings#whatsapp`, dentro de la identidad existente. Seis usos:
  comprobantes, confirmacion de pago, recogida, despacho, cierre y agente SOFIA.
- `GET /settings/whatsapp`: admin/supervisor con `settings.read`.
- `PATCH /settings/whatsapp/requested`: admin con `settings.update`.
- Contrato estricto: revision esperada y seis booleanos; no admite efectivos,
  tokens ni evidencia de activacion suministrada por una sesion administrativa.
- Preferencias privadas en `Setting`, revision CAS y auditoria en la misma
  transaccion. Error de persistencia/auditoria no devuelve exito.
- El endpoint generico de Settings no lee ni sobrescribe claves internas de
  QR, propiedad de sesion o control plane. Conserva las configuraciones publicas
  registradas; la configuracion legacy del grupo queda de consulta, sin secretos.
- Cache por actor/permisos, borrador preservado ante conflicto y recarga explicita.

LIMITACION EXPLICITA: este panel persiste intencion, no habilita envios. El
transporte, binding y runtime aun dependen de SOFIA. Invoice/paymentReceipt/cashClose
no tienen sus productores integrados. No hay una activacion funcional escondida
detras de los checkboxes; los estados efectivos siguen en DISABLED/BLOCKED.
La independencia del sender solicitada por el owner queda PENDIENTE, no cumplida
por mover una tarjeta a Settings.

## Accesos y cocina

VERIFIED: nombres y claves en accesos de meseros/domiciliarios usan texto negro
sobre blanco, incluyendo estilo de autocompletado. No se cambio autenticacion.

VERIFIED: campana de Daniel Simion desde SoundBible, CC BY 3.0; atribucion en
`apps/web/public/audio/ATTRIBUTION.txt`. MP3 original de 119539 bytes, SHA256
`cafc1f12d248806959a576c4516e63ced171ad7abbd666349a1913f5a37d18ed`.
Se reproduce el tramo inicial de 0.9 s con cierre suave; fallback al tono anterior
ante fallo. Se conserva dedup por ronda, recuperacion y cancelacion. No se extrajo
contenido de YouTube. Fuente: https://soundbible.com/2190-Front-Desk-Bell.html

NOT_VERIFIED: audibilidad fisica en el televisor/altavoces definitivos. Las
restricciones de autoplay del navegador siguen aplicando; codigo Web no puede
garantizar su anulacion universal. La configuracion inicial del navegador/kiosco
forma parte de la puesta en marcha, no de una promesa de reproduccion fisica.

## Seguridad y verificaciones

VERIFIED: Effect 3.22.0 -> 3.22.1 y Next 15.5.28 -> 15.5.29; cambios patch
limitados a manifests/lockfile para remediar avisos reales, sin excepciones.
Prisma permanece en 6.19.2. No se modificaron schema ni migraciones.
`prisma/seed.ts` ya tenia cambios de trabajo anterior; no se modifico aqui.

| Verificacion ejecutada | Resultado |
| --- | --- |
| Instalacion frozen | PASS |
| Prisma generate / validate | PASS; validacion con URL local inerte, sin conexion |
| Auditoria prod, nivel low | PASS; cero vulnerabilidades conocidas |
| API typecheck / Web typecheck | PASS |
| Web lint / E2E typecheck | PASS |
| Backend focalizado: control plane, Settings, runtime, SecureCommand, QR y notificaciones | 187 PASS |
| Web completa | 639 PASS, 0 fallos, 1 omitida |
| Regresion adicional RBAC y componentes vendidos | 36 PASS por agente |
| Audio focalizado | 22 PASS |
| Secret scan del repositorio | PASS; valores no impresos |
| Revision adicional de 14 archivos nuevos del alcance | Sin patrones de secreto detectados |
| git diff --check | PASS |

La prueba Web omitida es la geometria CSS real condicionada por flag; no se
presenta como ejecutada. No se ejecuto el wrapper general de tests API porque
prepara una base mediante reset; se usaron suites directas y laboratorio propio.

## Auditoria SOFIA y continuacion

Informe completo: [auditoria SOFIA](2026-11-20-sofia-complete-operational-audit.md).
Plan y prompt de continuacion:
[activacion gobernada](../superpowers/plans/2026-11-20-whatsapp-operational-activation.md).

Prioridades: autoridad de canal independiente sin duplicar sockets, productores
canonicos, evidencia criptografica externa, ejecutor canary completo, binding
receive-only controlado, y solo despues prueba limitada autorizada. SOFIA necesita
ademas resolver lectura de pagos legacy 410 y checks constantes no probatorios.
No se solicitaron ni reutilizaron firmas, claves o ventanas expiradas.

BLOCKED: activacion y envio real NO-GO. No basta con cambiar flags. No se enviaron
mensajes reales, no se vincularon cuentas, no se habilitaron auto reply/Auto Safe,
Bold, pedidos productivos ni produccion. Una sesion admin normal no activa envios.

## Evidencia final de imagenes y runtime

VERIFIED: builds Docker API/Web completados y SBOM CycloneDX generado desde
ambos runtimes instalados (300 componentes API, 49 Web). Los inventarios confirman
Effect 3.22.1 y Next 15.5.29 respectivamente.

Imagen API instalada:
`sha256:301f29414d5f1e766a6645a898c089c0aafb830329128e1e927fc2f111fad8a2`.
Imagen Web instalada:
`sha256:7a5884ef4ea8ee82b7b7aae2dd98915ac2c7d8fdfedfead25dac7d62b902339f`.

VERIFIED: escaneos de ambas imagenes exactas con Trivy fijado por digest,
sin ignore-unfixed, OS y paquetes Node: cero HIGH y cero CRITICAL por imagen.
El scanner informa que Alpine 3.24 no figura en su lista de EOL; ejecuto igualmente
los analisis Alpine/Node. Es evidencia del scanner ejecutado, no ausencia absoluta
de vulnerabilidades ni CI del futuro candidato.

VERIFIED: laboratorio PostgreSQL nuevo, en tmpfs y puerto 127.0.0.1:55471,
41 migraciones aplicadas sin reset (41 terminadas, cero incompletas/rolled-back).
Harness `infra/testing/whatsapp-control-plane-review.cjs`: cuatro grupos PASS:
RBAC/JSON estricto/CAS con dos escritores reales y auditoria, proteccion de claves
privadas, accesos/campana de la imagen Web, guardado UI con seis usos y cero sends.
El Web usado fue la imagen parcheada final; el API del harness arranco desde el
codigo fuente actual. No se presentan esas pruebas como smoke del binario API.
La base y el contenedor temporal Web se destruyeron despues de las pruebas.

VERIFIED: API/Web normales locales recreados con los IDs anteriores. `/health`
y `/health/ready` responden 200, READY y 41/41. El proxy Web `/api/health/ready`
responde 200. El endpoint nuevo rechaza al anonimo con 401. PostgreSQL conserva
su StartedAt `2026-11-16T00:33:38.044280083Z` y la base
`inventory_local_kds_clean_test`. No se aplico ninguna migracion a esa base.

VERIFIED navegador normal: cinco checks PASS, cero pageerror/HTTP 5xx; campos de
nombre mesero/domiciliario en `rgb(11, 11, 11)`, color ink canonico; MP3 exacto y
proxies de health/readiness correctos. Una primera asercion ad hoc esperaba por
error rgb(17,17,17); se verifico el token Tailwind `#0B0B0B` y se corrigio la
expectativa, sin cambiar el estilo ni esconder un fallo de aplicacion.

Evidencia generada en `test-results/whatsapp-control-20261120/`: report.json,
normal-local-smoke.json, capturas 1440/390, escaneos y SBOM `*-patched*`.
Los JSON de escaneos anteriores sin ese sufijo conservan hallazgos anteriores,
no son el resultado final. La captura movil conserva superposicion de la
navegacion global existente; el panel no desborda, pero no se certifica toda la
shell movil ni se modifica fuera del alcance.

VERIFIED: imagenes previas conservadas para rollback local:
API `sha256:74342be75fcbfd2d08c0f01aff7524f3ad46ba28e03993896a494c4314c2124a`,
Web `sha256:efdd2fed5f3a4d48a62a802635fac84129aa7329149eb05145dacfd01b2892fe`.
No se declaran baseline aprobada de seguridad ni release productivo.

URLs: http://localhost:3301/settings#whatsapp,
http://localhost:3301/cocina, http://localhost:4300/health/ready.

VERIFIED flags efectivos locales: envio QR, auto reply, Auto Safe, produccion y
orquestacion de pagos OFF. No se cambiaron dichos valores. La verificacion de
flags no equivale a certificar un contador historico global SENT=0.

CI remoto: NO EJECUTADO; sin commit/push/merge. El trabajo completo solicitado
para envio independiente sigue PENDIENTE. Resultado: configuracion y correcciones
locales verificadas; NO-GO para envio/activacion.
