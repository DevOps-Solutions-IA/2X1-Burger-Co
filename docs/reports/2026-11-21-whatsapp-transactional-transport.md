# Transporte transaccional WhatsApp preparado y validado (sin activar)

## Solicitud y alcance

USER_DECISION: completar el circuito de facturas, comprobantes y avisos sobre el
canal global de WhatsApp, con autorizacion externa, aprobacion humana, fencing y
reconciliacion, sin activar envios reales ni produccion. Retirar referencias
redundantes en cocina y destacar el cliente en pedidos no mesa.

VERIFIED: el codigo queda conectado y validado en local. NO se declara envio real,
binding fisico, activacion ni independencia productiva. Los flags de envio, auto
reply, Auto Safe, produccion y pagos siguen OFF.

Rama: `fix/sofia-ui-polish-20261010`.
HEAD base: `8f28be2db3f96cf7f09817dc02ac50de36c0cbb3`, con cambios previos sin
commit. No hubo commit/push/merge ni CI remoto. El SHA no identifica todo el
arbol dirty.

## Codigo conectado

- `WhatsappTransactionalCommandHandler` acepta solo `WHATSAPP_SEND_TRANSACTIONAL`.
  Resuelve intent, outbound, comando, intento y aprobacion persistidos; no crea
  outbox, comando, intent ni pago.
- `WhatsappTransactionalPolicyService.assertExecutionState` es el fence final
  dentro de la transaccion del transporte: bloquea settings, conversacion,
  cliente, consentimientos y memoria con `FOR UPDATE NOWAIT`, y revalida canal,
  uso solicitado, handoff y consentimiento canonico.
- `WhatsappTransactionalDocumentService.assertCurrentForIntent` bloquea la fuente
  canonica (Sale/OrderTicket y dependencias) y revalida el binding documental
  antes del I/O; un documento obsoleto, reabierto o cancelado bloquea.
- `WhatsappTransactionalAuthorizationService` exige firma externa Ed25519,
  release/digest, cuenta, receptor, usos, ventana y cuota durable; el permiso es
  opaco y de un solo uso.
- El transporte QR reutiliza el unico socket, la identidad verificada y el fence
  de propiedad existentes. No abre otro socket ni habilita el provider legacy.
- Productores: factura de venta, comprobante de pago, pedido listo, despacho a
  domicilio y cierre. `CASH_CLOSE` queda bloqueado sin autoridad de grupo
  verificada. `UNKNOWN_RESULT` no declara pago ni permite reenvio automatico.
- Cocina: `kitchen-display.ts` usa el nombre real del cliente cuando existe y la
  etiqueta canonica del tipo cuando no; las mesas conservan su etiqueta.

## Correcciones aplicadas durante la validacion

La integracion PostgreSQL aislada detecto fallos que las pruebas unitarias con
mocks no podian ver. Se corrigieron:

1. `OrdersModule` no proveia `WhatsappTransactionalPolicyModule`, por lo que
   `CustomerNotificationService` no resolvia su dependencia. Se agrego el import.
2. El productor usaba `$queryRaw` para `pg_advisory_xact_lock`, que devuelve
   `void` y Prisma no puede deserializar. Se cambio a `$executeRaw`, el patron
   ya usado en el resto del repositorio.
3. El controlador de aprobaciones esperaba el scope `whatsapp.transactional.<uso>`
   mientras el motor y el frontend usan `whatsapp_transactional:<uso>`. Se alineo
   al formato canonico.
4. `WhatsappOutboundMessage.secureCommandId` nunca se vinculaba al comando, por lo
   que el handler no resolvia el outbound. `markCommandPending` ahora lo vincula
   atomicamente con la transicion del intent y falla cerrado ante conflicto.
5. El segundo `validate` del handler volvia a inspeccionar la cuota externa ya
   reservada por `runOnce`, bloqueando el envio. Ahora omite solo esa inspeccion;
   canal, handoff y consentimiento se siguen revalidando, y el fence final lo
   aplica `assertExecutionState` dentro de la transaccion del QR.
6. El harness usaba la observacion `OUTBOUND_SENT`; el vocabulario canonico es
   `OUTBOUND_SUCCEEDED`. Se corrigio el fixture.

## Evidencia ejecutada

| Verificacion | Resultado |
| --- | --- |
| API typecheck | PASS |
| API build | PASS |
| API lint | PASS (0 errores; 6 warnings preexistentes) |
| Backend focalizado, 38 suites | 775 PASS |
| Web typecheck | PASS |
| Web lint | PASS |
| Web completa | 663 PASS, 0 fallos, 1 omitida |
| Web build | PASS |
| Secret scan | PASS; valores no impresos |
| `git diff --check` | PASS |
| `pnpm audit --prod --audit-level=low` | PASS; cero vulnerabilidades conocidas |
| PostgreSQL/HTTP aislado | 8/8 PASS |

El laboratorio PostgreSQL uso una base nueva en tmpfs, solo loopback, con las 41
migraciones existentes, sin reset. Verifico DI real del AppModule, RBAC y cuerpo
estricto en la aprobacion, CAS de version con dos escritores, firma/journal/cuota
reales, envio de un PDF canonico a un socket explicitamente mockeado, replay sin
reenvio y reconciliacion del outbox. `mockSocketCalls=1`, `realMessagesSent=0`,
`resetUsed=false`, `ownerDatabaseTouched=false`. Contenedor temporal eliminado.

Evidencias: `test-results/whatsapp-transactional-postgres-20261120/`.

## Actualizacion del runtime local

VERIFIED: se construyeron imagenes locales desde el arbol validado y se
recrearon solo API y Web; PostgreSQL no se reinicio.

| Elemento | Valor |
| --- | --- |
| API image | `sha256:a050e79c161aecd79a039fd719ab9d65bc7bbedf87aae3bd70473f3ee61c17ff` |
| Web image | `sha256:7402da6fdf5e14a9d94d4883328feca0765b5a356ef5cb9b762da5b9a4e0f56f` |
| Trivy HIGH/CRITICAL | 0 en ambas imagenes |
| Backup de `app.env` | `app.env.backup-20261121-whatsapp-transactional` |
| Contenedores | `api` y `web` recreados; `postgres` intacto (Up 5 dias) |
| Readiness | `READY`; api/database/release/safety `READY` |
| Migraciones | 41/41 en `inventory_local_kds_clean_test`; columnas KDS presentes |
| Providers | outbound, IA, Bold y order execution `DISABLED_BY_POLICY` |
| Flags | real send, auto reply, auto safe y produccion `false`; modo `receive_only` |

Rollback: restaurar `app.env.backup-20261121-whatsapp-transactional` y ejecutar
`docker compose ... up -d --no-deps api web` con las imagenes previas
(`d114cc95...` API, `8012b061...` Web), que se conservan.

## Herramientas de activacion

VERIFIED: el gate externo quedo preparado y probado offline; no se genero ni se
uso ninguna clave real.

| Pieza | Ruta |
| --- | --- |
| Ceremonia de clave (owner, interactiva) | `infra/scripts/whatsapp-transactional-owner-key.sh` |
| Preparar/ensamblar/verificar/preflight | `infra/scripts/whatsapp-transactional-grant.ts` |
| Pruebas offline | `infra/scripts/whatsapp-transactional-grant.test.ts` (6 PASS) |
| Runbook | `docs/runbooks/whatsapp-transactional-activation.md` |

El journal se monta en `/app/data/whatsapp-transactional-journal` (modo `0700`,
uid `1000`). Su `journalIdentityHash` se calcula dentro del contenedor porque el
inodo del bind mount difiere del host.

Gate pendiente de release: el grant se ata al commit y al digest de la imagen. El
arbol actual tiene cambios sin commitear, asi que antes de un canary real hay que
commitear en una rama y reconstruir con `OCI_REVISION=<sha>`; no usar la imagen
"dirty" para un envio real.

## Limites y gates pendientes

BLOCKED: no afirmar que facturas o avisos ya se envian. Falta enrolar la clave
publica owner en el runtime, verificar una firma externa real, completar el
binding fisico receive-only y validar el destinatario controlado. La restauracion
completa del host no es demostrable sin revocar el epoch externo.

No se activo produccion, no se enviaron mensajes, no se conecto ninguna cuenta, no
se tocaron POS/Caja/Stock/Checkout/Pagos/Domicilios fuera del alcance, no se
crearon migraciones y no se modifico `main`.

ESTADO: TRANSPORTE_TRANSACCIONAL_CONECTADO_Y_VALIDADO_LOCALMENTE; ACTIVACION_EXTERNA_PENDIENTE.
