# Google Maps: presupuesto mensual fail-closed

Politica revisada: 2026-11-09. Alcance actual: desarrollo local, sin activar Google,
facturacion ni produccion. No modifica pricing ni tarifas persistidas.

## Limites

| SKU usado por el motor actual | Limite mensual de la aplicacion | Franquicia publicada al revisar |
| --- | ---: | ---: |
| Places Text Search Pro | 4.000 | 5.000 |
| Places Place Details Pro | 4.000 | 5.000 |
| Geocoding, directo y reverse juntos | 8.000 | 10.000 |
| Compute Routes Essentials | 8.000 | 10.000 |

Las cifras son solicitudes, no domicilios. Son constantes de codigo con margen
del 20 %, no settings modificables por una sesion admin. Cambiar campos de Places,
opciones de rutas o precios del proveedor exige revisar SKU, politica y pruebas.
No se garantiza que estas franquicias permanezcan iguales indefinidamente.

Referencias oficiales:
- https://developers.google.com/maps/billing-and-pricing/pricing
- https://developers.google.com/maps/billing-and-pricing/overview
- https://developers.google.com/maps/billing-and-pricing/manage-costs

## Barrera ejecutable

Cada HTTP Google debe reservar primero en PostgreSQL, namespace
`google-budget-v1`, mediante incremento condicionado y bloqueo de fila.
La tabla existente `delivery_provider_usage` conserva el contador entre instancias
y reinicios de aplicacion. No hay migracion nueva.

Se aplica a Places search/details, geocodificacion directa/reversa y rutas.
El helper valida endpoint, metodo, mascara y opciones de ruta; solo envia una copia
privada de la peticion clasificada. Los redirects estan bloqueados, incluso en las
ramas no-Google, para impedir llamadas indirectas sin reserva.

- Reserva rechazada, DB caida, fila inexistente/corrupta o SKU no aprobado: cero HTTP.
- Error de red, timeout, JSON invalido o resultado incierto: reserva consumida.
- Reintento: nueva reserva; nunca se devuelve cupo por asumir que no hubo coste.
- Cache hit: no HTTP y no nueva reserva. Esto no amplia permisos contractuales de cache.
- Agotamiento: `PROVIDER_QUOTA_HARD_LIMIT`; contador no verificable:
  `PROVIDER_USAGE_UNAVAILABLE`. No inventar una ubicacion o tarifa para continuar.
- El mes se calcula con reloj PostgreSQL y `America/Los_Angeles`, como el mes de
  facturacion de Google, no con fecha enviada por el cliente ni con hora Bogota.
- Se bloquean cinco minutos antes/despues del cambio mensual y reservas cuyo
  despacho demoro mas de 15 segundos. Timeout HTTP Google maximo: 10 segundos.

## Conciliacion obligatoria

Un mes sin evidencia conciliada permanece cerrado: no se inicializa en cero ni
se reinicia automaticamente al cambiar el calendario. El presupuesto no prueba
por si mismo que una clave tenga permisos, billing o proveedor saludable.

El operador con acceso al proyecto/billing debe:

1. Revisar precios, franquicias y uso mensual de cada SKU en todo el scope de
   facturacion; Google agrega consumo entre proyectos asociados.
2. Restringir las claves a APIs necesarias y backend autorizado. Confirmar que
   no existan otros consumidores o instalaciones con contadores independientes.
3. Retirar callers antiguos sin guard durante el cutover y recoger consumo
   actualizado. No ejecutar smokes HTTP por fuera del motor gobernado.
4. Conservar el reporte original en un directorio privado y calcular su SHA-256.
   El reporte no debe incluirse en Git ni contener claves en la entrada del comando.
5. Preparar un JSON estricto con `schemaVersion: 1`, `mode: INITIALIZE`,
   `billingMonth: YYYY-MM`, `verifiedAt` ISO reciente, `evidenceSha256` y
   `billingScopeHash` SHA-256, `exclusiveApplicationUse: true`,
   `source: GOOGLE_CLOUD_BILLING_USAGE` y `usage` con numeros enteros no negativos
   para `PLACES_SEARCH`, `PLACES_DETAILS`, `GEOCODING` y `ROUTING`.

Los hashes y declaraciones son atestacion del operador, NO consulta ni firma
automatica de Google Cloud. No declarar evidencia validada por formato solamente.
El timestamp no puede ser futuro y vence en 24 horas; operativamente usar una
lectura lo mas proxima posible al cutover y no permitir consumo intermedio externo.

Con `DATABASE_URL` local cargado de forma segura, primero validar sin aplicar:

```bash
pnpm --filter @inventory-fastfood/api exec ts-node scripts/reconcile-google-budget.ts \
  --input /ruta/privada/consumo-google-mensual.json \
  --local-postgres-container 2x1-local-integrated-postgres-1
```

La validacion sin `--apply` NO crea filas ni certifica disponibilidad externa.
La herramienta verifica el contenedor por el socket Docker local, identidad y
puerto publicado loopback. No acepta DB remota ni modo production. Para crear las
cuatro filas y su auditoria, el operador debe agregar `--apply --confirm-account-usage`.
Nunca ejecutar con evidencia de ejemplo o consumos asumidos en cero.

El valor inicial sera el mayor entre uso externo declarado y telemetria legacy
conocida. La aplicacion no puede disminuirlo ni inicializar dos veces el mismo mes.
Inicializacion y auditoria comparten transaccion; si falla alguna, no queda cupo abierto.

## Recuperacion y resultado incierto

- Si una inicializacion pierde conexion, no asumir rollback ni repetir con datos
  menores. Consultar el estado local/auditoria sin modificarlo; puede haber commit.
- Para subir una conciliacion existente o recuperar despues de una restauracion,
  preparar evidencia externa nueva con `mode: RAISE_ONLY` y agregar `--raise-only`.
  La herramienta bloquea las cuatro filas y toma el maximo entre contador actual,
  evidencia externa y legacy: no resta reservas, no repone cupo ni sube limites.
- Un baseline parcial o datos corruptos son incidente: mantener Google bloqueado;
  no completar o borrar filas arbitrariamente para hacer pasar el guard.
- Restaurar una copia vieja puede rebobinar contadores. Antes de cualquier restore,
  deshabilitar las salidas Google y mantenerlas cerradas hasta conciliar nuevamente
  con uso actual del proveedor. No activar usando el ledger restaurado como prueba.
- Si se agota el cupo, conservar ordenes y tarifas ya persistidas. No introducir
  bypass, cambiar de clave/proyecto o borrar filas para seguir consultando.

Este comando es offline; no existe endpoint ni boton de reset/reconciliacion.
La activacion de proveedor y cualquier procedimiento productivo siguen siendo
gates distintos y no estan autorizados por este runbook local.

## Frontera de la garantia

Se limita el trafico de este motor que comparte el mismo ledger y wiring.
No se puede garantizar una factura global de cero con uso externo, otras bases,
claves comprometidas, restauraciones no conciliadas, cambios de precios o accesos
directos al proveedor. El callback de admision es codigo backend confiable, no
un permiso suministrado por el usuario ni una autorizacion Cloud.

Configurar tambien cuotas restrictivas en Google Cloud y vigilar el consumo de
todo el billing scope. Un presupuesto/alerta NO detiene cobros por si solo; las
cuotas diarias/minuto tampoco equivalen automaticamente a un limite mensual por SKU.
No afirmar cero cargos hasta verificar esas condiciones externas con el operador.

## Pruebas

Las suites `google-request-budget`, `provider-http.google-budget`,
`google-request-policy`, `google-budget-wiring`, `google-budget-reconciliation`
y `google-budget-architecture` se ejecutan sin Google real.

La integracion `google-request-budget.integration.spec.ts` requiere el protocolo
existente de PostgreSQL local exclusivo: `TEST_DATABASE_URL` en loopback,
`pos_global_adjustment_*_test`, nunca el puerto owner `55451`.
Prueba concurrencia entre conexiones, exhaustividad, reinicio de instancia,
fallos sin refund, conciliacion concurrente, rollback por fallo de auditoria,
recuperacion monotona y calendario Pacific con DST.
