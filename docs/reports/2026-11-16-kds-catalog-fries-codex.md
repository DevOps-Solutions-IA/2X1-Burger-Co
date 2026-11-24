# KDS: papitas de catalogo y compatibilidad de servido

HISTORICO / ALCANCE ANTERIOR: este reporte no cubria el espacio final del codigo
real de papitas. Consultar `2026-11-16-kds-fries-normalization.md` para el defecto
reabierto, su correccion y la evidencia actual. Se conservan abajo los resultados
originales sin reinterpretarlos como validacion del caso posterior.

## Alcance y evidencia

- VERIFIED: trabajo en `/home/wundah/inventario-local-integration`, base git `8f28be2db3f96cf7f09817dc02ac50de36c0cbb3`; cambios previos preservados.
- VERIFIED: consulta con `psql -X -U "$POSTGRES_USER" -d inventory_local_kds_clean_test`, dentro de `2x1-local-integrated-postgres-1`, con `default_transaction_read_only=on`.
- VERIFIED: producto `porción de papitas`, codigo exacto `porción de papitas`, `DIRECT_STOCK`, categoria `adiciones`, activo.
- VERIFIED: producto `papa francesa`, codigo exacto `PAPA FRANCESA`, `DIRECT_STOCK`, categoria `hamburguesas`, activo.
- VERIFIED: esa BD no contenia lineas de tickets para esos dos codigos durante la auditoria. No se atribuye el incidente a un ticket real concreto.
- VERIFIED: migracion local mas reciente `20261104020000_kds_incremental_preparation` (41).
- VERIFIED: la imagen API observada `df754a7161a0` tenia el mismo predicado que el source: `PREPARED OR category.slug = hamburguesas`. Excluia papitas/adiciones antes de la UI; francesa/hamburguesas ya era elegible.

## Cambio acotado

Elegibilidad canonica backend:

```text
kind = PREPARED
OR category.slug = hamburguesas
OR code IN ["porción de papitas", "PAPA FRANCESA"]
```

- VERIFIED: no se amplia toda la categoria `adiciones`, no hay regex de nombres y no se deducen productos desde notas, modificadores ni combos.
- VERIFIED: se conserva el universo legado, incluso bebidas PREPARED, para calcular deltas y proteger las claves de preparacion registradas. La UI existente excluye `bebidas` y `aguas` despues del delta backend.
- VERIFIED: la prueba de ticket pre-fix servido fallo inicialmente con 3 pendientes en vez de 1. Se mantuvo la expectativa original.
- VERIFIED: `kitchenProgressAfterEdit` complementa solo claves ausentes del baseline registrado para lineas previas persistidas cuando hay `servedAt` y no hay ronda pendiente (`kitchenPendingSince == null`). No usa las cantidades propuestas como servidas.
- VERIFIED: `extendKitchenServedSnapshot` conserva cantidades existentes, incluidas parciales; mantiene formato `{ version: 1, items }`. Las claves SHA-256 identifican preparacion; no son firmas criptograficas.
- VERIFIED: ambos callers (`replaceItems` y `syncWaiterOrder`) pasan el mismo `tx` al helper y persisten el resultado mediante `...kitchenProgress` en `tx.orderTicket.updateMany`, junto con el incremento de revision, dentro de la transaccion actual.
- VERIFIED: un ticket completamente servido sin edicion queda fuera de la cola y su baseline no cambia por lectura. Las rondas pendientes y los baselines desconocidos no se reinterpretan como servidos.
- VERIFIED: no se requieren DTO, read-model compartido, migracion ni cambios frontend adicionales.

## Pruebas

- VERIFIED: rojo original PostgreSQL: 5 fallos para papitas/adiciones y 5 aprobados para francesa/hamburguesas, antes del cambio de elegibilidad.
- USER_DECISION: integracion autorizada solo en `pos_global_adjustment_modules_test`, puerto 55469, contenedor desechable `2x1-six-module-tests-20261116`, etiqueta `codex.scope=six-module-20261116`. URLs explicitas y secretos aleatorios solo para el proceso; sin wrapper Prisma.
- VERIFIED: ultima corrida serial de cuatro suites API: **118/118 PASS**. Incluye 16 casos PG con ambos productos reales reproducidos en fixtures y respuestas serializadas a las funciones reales de parsing, filtrado y display web.
- VERIFIED: incluye pre-fix completamente servido -> cola vacia antes de editar -> aumentar 2 a 3 -> solo 1 pendiente en API y UI; no servido -> aumentar 2 a 3 -> 3 pendientes y baseline vacio conservado.
- VERIFIED: incluye exclusiones negativas de bebidas, aguas y otras adiciones, baselines legados con bebidas PREPARED, notas/modificadores, FIFO, identidad de ronda, conservacion del ticket y snapshots financieros/stock sin cambios por KDS.
- VERIFIED: una asercion nueva de FIFO se corrigio a `before.kitchenPendingSince ?? before.openedAt`, porque create permite timestamp null y el tiempo efectivo usa openedAt. No se cambio la expectativa 1 del caso pre-fix servido.
- VERIFIED: frontend focalizado **40/40 PASS**; typecheck API sin emision PASS; lint focalizado de helper y tests PASS; diff whitespace PASS.
- VERIFIED: scan focalizado de cambios sin credenciales, activaciones prohibidas, reset Prisma ni nuevas escrituras de pagos/caja/stock.
- NOT_VERIFIED: este agente no ejecuto browser HTTP contra la imagen candidata ni construyo/desplego imagenes. API -> UI en integracion usa PostgreSQL y funciones web reales, no un navegador autenticado.

Comando API (con ambas URLs apuntando explicitamente a la BD desechable autorizada y entorno test):

```bash
pnpm --dir apps/api exec jest --runInBand --silent --runTestsByPath \
  src/modules/orders/orders.kitchen-fries.integration.spec.ts \
  src/modules/orders/orders.kitchen-rounds.integration.spec.ts \
  src/modules/orders/orders.kds-preparation.spec.ts \
  src/modules/orders/kitchen-preparation-progress.spec.ts
```

## Archivos de este fix

- `apps/api/src/modules/orders/orders.service.ts`
- `apps/api/src/modules/orders/kitchen-preparation-progress.ts`
- `apps/api/src/modules/orders/kitchen-preparation-progress.spec.ts`
- `apps/api/src/modules/orders/orders.kds-preparation.spec.ts`
- `apps/api/src/modules/orders/orders.kitchen-fries.integration.spec.ts` (archivo preexistente no rastreado; preservado y ampliado)
- `docs/reports/2026-11-16-kds-catalog-fries-codex.md`

## Cierre

- VERIFIED: codigo logico congelado tras 118 PASS; ajustes posteriores solo de terminologia en comentarios/nombre de test y este reporte.
- VERIFIED: corrida BD terminada y puerto 55469 anunciado libre. Sin builds, despliegue, commit, push, cambios de seed/config, migraciones ni escrituras en la BD original.
- INFERRED: nuevos codigos de catalogo distintos de los verificados requieren clasificacion explicita; no se incorporaran automaticamente por parecer papas en su nombre.
