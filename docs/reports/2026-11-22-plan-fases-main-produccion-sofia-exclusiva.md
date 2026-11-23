# Plan inamovible de integración, `main`, producción y fase exclusiva SOFIA

**Fecha de decisión:** 22 de noviembre de 2026.
**Rama principal actual intacta:** `main`, commit original `c06db9454a2081f7acb40526dff7b9d2f28ae0a5` al verificar este plan.
**Rama candidata:** `integration/preprod-unified-20261122` / PR #64 en borrador.

## Secuencia fija (9 fases, índices 0–8)

| Fase | Ámbito exclusivo | Estado registrado |
|---|---|---|
| 0 | Auditoría de lectura, inventario de cambios y riesgos | Cerrada |
| 1 | Higiene Git, revisión de secretos y unificación de fuentes | Cerrada |
| 2 | Catálogo definitivo, **96 SKU**, stock, insumos, recetas | SKU y catálogo integrados; 22 recetas requieren composición aprobada |
| 3 | POS, compras, comandas, cocina/KDS, caja, inventario, reportes, reversión | Validación técnica cerrada: 54/54 pruebas aisladas |
| 4 | WhatsApp operativo exclusivamente: recepción, sesión, avisos transaccionales bajo permisos (SOFIA inactiva) | Pendiente de aceptación |
| 5 | CI general, QA, E2E, seguridad, respaldo, restauración y rollback | Pendiente; un test conversacional SOFIA hace fallar CI general |
| 6 | Revisiones y aprobación de PR, integración controlada a `main`, hashes y artefactos | No iniciada en `main`: PR #64 permanece borrador |
| 7 | Staging, validación de infraestructura/stock real y decisión de salida a producción | NO-GO: falta `main` verde, datos reales conciliados y aprobación |
| **8** | **SOFIA ÚNICAMENTE, en rama y PR propios** | **Reservada. Sin desarrollos ni activaciones anticipadas** |

## Regla inamovible de la fase 8

1. La Fase 8 será un trabajo **exclusivo de SOFIA**: bot, IA, políticas conversacionales, CRM propio, calidad de sugerencias y automatizaciones de SOFIA; **sin mezclar cambios de POS, inventario, recetas, caja, cocina, distribución, catálogo comercial ni despliegue de base**.
2. Debe comenzar solo después del cierre de las fases de integración y la validación de la estrategia productiva, en una rama y un PR distintos. El nombre de la rama propuesta es `phase8/sofia-only-<fecha>`.
3. SOFIA sigue inactiva en todas las simulaciones de las fases 2–7. No se habilitan respuestas automáticas, envíos reales ni activación productiva por un simple cambio de UI o de sesión.
4. Una vez abierta, la fase 8 no será utilizada para corregir problemas ajenos a SOFIA. Si se descubre un bloqueo de otro módulo, se resuelve en su propia rama/fase anterior, con regresión y aprobación, **sin contaminar el PR de SOFIA**.
5. Los controles existentes de SOFIA en el CI general **siguen siendo obligatorios y fail-closed**. El fallo de la prueba conversacional actual no autoriza ignorarla; su resolución y validación deberá tratarse con trazabilidad, sin liberar automáticamente SOFIA.

## Condiciones objetivas para llegar a `main`

- Mantener catálogo original y 96 SKU sin duplicados, conservar insumos/historial, definir recetas pendientes por datos autorizados.
- CI principal y workflows específicos en verde (más E2E, seguridad, artefactos, rollback y restauración); no saltarse guardas.
- Revisión humana del PR y manifest con commit SHA exacto; confirmar rama base antes de fusionar; nunca forzar push.
- No fusionar si hay bloqueos de seguridad o datos productivos no conciliados.

## Cómo evaluar producción (sin desplegar todavía)

1. Construir una imagen inmutable de API/Web a partir del **mismo commit de `main`** que pasó CI y verificar sus digests.
2. Restaurar un respaldo autorizado de la base productiva en staging protegido, practicar las migraciones y comparar los 96 SKU contra referencias históricas sin importar datos de desarrollo.
3. Verificar costos, existencias reales por artículo/insumo, recetas/combinaciones, caja, ventas abiertas y pedidos; ensayar recuperación, rollback y servicios por canal.
4. Mantener WhatsApp en modo seguro/solo recepción hasta obtener permisos y pruebas transaccionales; SOFIA siempre apagada antes de su fase exclusiva.
5. Acordar ventana de cambio, respaldo probado, responsables, monitoreo posterior y autorización explícita de producción. Sin estos puntos, la respuesta es **NO-GO**.

**No afirmar que `main` o producción están listos mientras quede un gate abierto.**
