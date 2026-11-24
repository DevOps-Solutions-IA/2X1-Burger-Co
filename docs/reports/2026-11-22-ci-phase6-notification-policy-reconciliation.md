# CI Phase 6 — conciliación de la política de notificaciones (2026-11-22)

## Hallazgo comprobado
- PR #64, commit `c8eeb9b`, ejecución GitHub Actions `45087783389`, job `quality` (`137410217974`): falló el paso `Phase 6 PostgreSQL persistence concurrency`.
- Falló solamente `phase6-notification-pipeline.integration.spec.ts` (1 fallo, 57 pruebas aprobadas entre 10 suites). Los trabajos dependientes quedaron omitidos.
- El test heredado esperaba una intención `DELIVERY_ASSIGNED`. La política vigente solamente habilita la *preparación* de avisos en `IN_TRANSIT`, con fecha inicial de rollout y hash del destinatario piloto. El envío transaccional todavía requiere controles independientes de canal, permisos y aprobación del propietario.

## Corrección aplicada
- La prueba recorre `PENDING_ASSIGNMENT -> ASSIGNED -> IN_TRANSIT`, con `servedAt` válido, versión optimista y un destinatario de prueba acotado.
- Los tres parámetros temporales del piloto se restauran en `finally` sin alterar la configuración del entorno.
- Comprueba intención `IN_TRANSIT` persistida y la **supresión por falta de autorización transaccional**. Asegura cero mensajes salientes, cero comandos SOFIA y cero llamadas al proveedor.
- No se relajan la política, el consentimiento, el control de envío, los límites de destinatario ni las migraciones.

## Evidencia local
- `pnpm --dir apps/api exec tsc --noEmit --pretty false`: APROBADO.
- `pnpm --dir apps/api exec eslint src/modules/notifications/phase6-notification-pipeline.integration.spec.ts`: APROBADO.
- PostgreSQL 16 Alpine efímero, base `inventory_fastfood_system_test`: **42 migraciones aplicadas**.
- `pnpm --dir apps/api exec jest src/modules/notifications/phase6-notification-pipeline.integration.spec.ts --runInBand --detectOpenHandles`: **15/15 aprobadas**.
- Contenedor temporal eliminado al terminar; ninguna conexión a bases productivas.

## Puertas de salida aún pendientes
- Reejecutar todo CI sobre el nuevo SHA y comprobar E2E, recovery, rollback y artefactos.
- Conciliación autorizada de SKU/recetas/existencias contra datos de producción, sin migración de datos real todavía.
- Revisión humana y pruebas de aceptación antes de fusionar a `main` o desplegar.
