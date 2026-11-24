# SOFIA: auditoria operacional completa y gates de activacion

## Alcance y fiabilidad

USER_DECISION: revisar exclusivamente SOFIA y todas sus conexiones para preparar
su activacion futura; separar WhatsApp transaccional del agente. No activar
produccion, pagos, pedidos ni mensajes reales durante esta entrega.

VERIFIED por inspeccion de los agentes: rama de integracion local
`fix/delivery-jamundi-address-discovery-20261108`, HEAD
`8f28be2db3f96cf7f09817dc02ac50de36c0cbb3`, con cambios previos no committeados.
El SHA solo no identifica todo el candidato. No hubo inspeccion de produccion.
No se presentan pruebas antiguas o fixtures como un canary real actual.

VERIFIED local por /health y /health/ready: API saludable y DB compatible 41/41.
No hay atestacion exacta de identidad de migraciones. Recepcion declara
ENABLED_REQUIRES_PROVIDER_PROBE; outbound, IA, Bold y ejecucion de pedidos
declaran DISABLED_BY_POLICY. No equivale a proveedor conectado ni a produccion.

## Matriz de capacidades

| Area | Codigo y conexiones existentes | Estado / evidencia faltante |
| --- | --- | --- |
| Conversaciones | Normalizacion, dedup, rate limit, consentimiento, handoff, agente, checkpoints y outbox | Cableado; recorrido fisico actual no verificado |
| Bandeja | Contratos tipados, PII protegida, cache por actor/permisos | Funcional en pruebas locales anteriores; consultas acotadas, no historial ilimitado |
| CRM | Customer 360, identidades HMAC, timeline, tareas, notas, oportunidades, segmentos, consentimientos, borradores | No es solo lectura; campanas no envian |
| Prompts/memoria | Seed V2, reglas comerciales/Maxy Family, memorias de cliente y conversacion | Prompt activo en DB y retencion efectiva no certificados |
| IA | DeepSeek estructurado, limites/timeout, redaccion, fallback | Runtime local rules/disabled; DeepSeek actual de extremo a extremo no probado |
| SafetyGuard | Guard general y compositor/validador comercial separado | Requieren pruebas independientes; no asumir que toda respuesta comercial usa el mismo guard |
| SecureCommand | Actor, policy, aprobacion, idempotencia, lease, auditoria y recovery | Ejecucion operacional bloqueada, incluso con definiciones registradas |
| Pedidos | Draft confirmado, adapters, handler y Checkout/OrderTicket canonicos | Gates de policy y Phase5 cerrados; no hay permiso de pedido productivo |
| Pagos | Orquestacion canonica, firma webhook, importe/moneda, dedup, checkpoints y UNKNOWN_RESULT | Gate financiero cerrado; Bold real no probado |
| Recovery | Recovery de inbound, lease/webhook y borradores con revision humana | Hay codigo/tests; no hubo inyeccion de fallos fisica en esta auditoria |
| WhatsApp | Baileys receive-only; provider Hermes con HTTP outbound protegido | Binding local ausente; QR outbound sigue bloqueado incondicionalmente |
| Governance | Pausa y kill switch persistidos, comprobaciones distribuidas | No es todavia un motor general de activacion verificable |
| Canary | Grant Ed25519, limite de dos intentos/900 s, ledger PostgreSQL y journal | No integrado en ejecutor confiable; NO-GO |

## Hallazgos prioritarios

1. VERIFIED: RuntimeSafety fija capacidades efectivas en false; CommandPolicy
   rechaza definiciones operacionales; Phase5 exige autorizacion de tests y
   prohibe produccion. Son bloqueos temporales por evolucionar bajo evidencia,
   no invariantes que deban eliminarse para poner un indicador en verde.
2. VERIFIED: el canary no tiene fachada ejecutora journal + PostgreSQL integrada
   al gateway. finalize() sigue exigiendo TRUSTED_EXECUTOR_REQUIRED. Faltan
   enrolamiento de raiz de confianza, firma externa, epoch externo y revalidacion
   inmediatamente antes del I/O. La existencia de una clave no acredita permiso.
3. VERIFIED runtime: binding exacto de cuenta/sesion/destinatario no demostrado;
   discovery esta habilitado y las variables de binding estan ausentes/vacias.
   No hay evidencia actual de CONNECTED. No se conecto ninguna cuenta.
4. VERIFIED por codigo: SofiaPaymentReadAdapter usa SofiaPaymentLinkService,
   fachada retirada con 410 Gone. Requiere conectar la lectura financiera
   canonica, no reabrir generacion/pagos legacy. No se afirma fallo visible actual
   porque no se encontro un consumidor productivo adicional de ese contrato.
5. VERIFIED por codigo: governance declara memoryReady, autoSafeReady y
   checkoutRegressionKnownPass como constantes true. No son evidencias de una
   prueba del candidato. No deben utilizarse para autorizar activacion.
6. VERIFIED por codigo: consultar versiones/prompts puede archivar y hacer upsert
   del seed. No se consultaron esos endpoints durante la auditoria para evitar
   atribuirles una naturaleza de solo lectura que no tienen.
7. VERIFIED: el QR/transporte/runtime/policy siguen acoplados a SOFIA. El nuevo
   control plane de preferencias es independiente, pero no desacopla el sender.

## Invariantes y gates

PERMANENTES: RBAC servidor, autenticacion, PII, auditoria atomica, idempotencia,
leases/fencing, consentimiento aplicable, rate limit, handoff, UNKNOWN_RESULT,
no fake-success, no duplicar cargos, no frontend PAID, recovery, kill switch y
separacion test/produccion. No se debilitaron.

TEMPORALES DE CONSTRUCCION: efectivos false constantes, prohibicion operacional
de CommandPolicy/Phase5, transporte QR sin send y productores ausentes. Necesitan
implementacion gobernada; no convertirlos en prohibiciones arquitectonicas eternas.

OWNER EXTERNOS: finalidad y limites por uso, clave/firmas fuera de la sesion admin,
ventana y destinatario controlado, aprobacion independiente de automatizacion.
PROVEEDOR: cuenta y sesion vinculadas, ownership/fencing, credenciales, salud,
canal aprobado y evidencia de aceptacion/entrega diferenciadas.
FINANCIEROS: evidencia canonica de cobro, merchant/webhook/reconciliacion,
incertidumbre visible y no retry ciego. Ningun gate WhatsApp declara PAID.
LEGALES/COMPLIANCE: consentimiento, finalidad, retencion PII y responsable de
operacion. No hay certificacion legal de estas condiciones en este informe.

## Evidencia y limites

Los informes anteriores contienen checks API/PG/browser aprobados, pero no
certifican esta futura activacion ni el candidato dirty completo como release.
El marcador de destruccion pendiente en un reporte JSON anterior no equivale
a prueba de recursos vivos; no se altero ese archivo historico.

Durante esta entrega se ejecutan nuevas regresiones de seguridad y configuracion;
sus resultados finales se registran en el informe de implementacion global.
No se certifica SENT=0 historico global por inspeccion de flags. Esta auditoria
no envio mensajes. No hubo pagos, pedidos productivos o acceso a produccion.

DICTAMEN: NO-GO para activacion actual. No es un fallo resoluble con un solo flag.
Plan de continuacion: ../superpowers/plans/2026-11-20-whatsapp-operational-activation.md
