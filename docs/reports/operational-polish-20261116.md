# Ajustes operativos integrados - 2026-11-16

## Estado verificado

- Trabajo integrado en `/home/wundah/inventario-local-integration`.
- Rama: `fix/delivery-jamundi-address-discovery-20261108`.
- Base Git: `8f28be2db3f96cf7f09817dc02ac50de36c0cbb3`, con cambios locales previos conservados.
- Sin commit, push, PR, merge ni CI remoto en esta operacion.
- La copia de trabajo temporal vacia fue retirada; no hay una segunda aplicacion de esta tarea.
- Produccion no accedida ni modificada.

## Alcance integrado

| Frente | Resultado |
| --- | --- |
| Cajero | Se ocultan Sofia y Clientes Sofia; administradores/supervisores conservan su acceso. No se borran modulos ni permisos backend. |
| Navegacion | Abastecimiento, incluyendo Gastos, queda inmediatamente despues de Operacion, sin distribucion al fondo. |
| Productos | Orden compartido en listado y POS: Combo 2x1, Doble Todo, Maxy Family, Combo 1 y Sencilla. Alias existentes mantienen nombres, precios, filtros e IDs. No se crean productos ausentes. |
| Medios de pago | Efectivo, Nequi, Bold, Transferencia; conciliacion y PDF incluyen Bold sin confundirlo con tarjeta historica. |
| Cierre | Agrega carnes, panes, porciones de papas y bebidas al reporte existente, preservando conciliacion, observaciones e identidad visual. |
| Cocina | Porciones explicitas de papa siguen llegando a KDS con cantidad y notas. La API entrega categoria; la vista excluye bebidas antes del render y del sonido. |

## Limite de los conteos

No existe un snapshot historico completo de composicion/codigo/unidad del insumo por SaleItem.
Por tanto, carnes y panes calculados con receta actual se identifican como parciales,
no como cantidades historicas acreditadas. Una receta/unidad posterior a la venta no
se usa para inventar el pasado. Las equivalencias de papas/bebidas dentro de combos
no estructuradas quedan no disponibles; las porciones explicitas se cuentan por el
codigo de producto acreditado y su unidad. Falta de evidencia no equivale a cero.

Los cierres historicos no se reescriben ni se recalculan con el catalogo actual.
Los metodos inactivos utilizados en ventas del periodo siguen apareciendo en el
reporte con su nombre e importe originales.

## Configuracion local de medios

Configuracion auditada exclusivamente en `inventory_local_kds_clean_test`, identificada
desde DATABASE_URL del contenedor API y comprobada con current_database().
No se ejecuto el seed completo sobre los datos del owner.

- Activos: `cash`, `nequi`, `bold`, `transfer`.
- `card` y `daviplata` conservados, inactivos para nuevas operaciones; sin borrar ni reclasificar pagos historicos.
- Auditoria: `CONFIGURE_LOCAL_PAYMENT_METHODS`, motivo `OWNER_OPERATIONAL_PAYMENT_METHODS_20261116`.
- El seed para bases nuevas declara los cuatro medios actuales.
- Registrar Bold como medio manual NO habilita su proveedor ni confirma un pago online.

El contenedor PostgreSQL tambien conserva otra base local por defecto, con frontier 40.
Esa base no es la usada por la API. Las verificaciones activas deben especificar la
base `inventory_local_kds_clean_test` y no asumir POSTGRES_DB como fuente de verdad.
No se modifico la configuracion de medios de esa otra base.

## Compatibilidad de cocina

Se conserva el predicado original de preparacion y el universo de snapshots servidos.
Excluir bebidas de ese universo habria invalidado baselines mixtos anteriores; la
exclusion es de presentacion, no una reescritura del historial. Las pruebas incluyen
SERVIDA seguida de nuevas papas: se conserva la comanda y se proyecta solo el incremento.
Una bebida pendiente oculta puede conservar la antiguedad canonica de la ronda; no
se introdujo una segunda autoridad FIFO ni un estado financiero nuevo.

## Validacion ejecutada

| Verificacion | Resultado |
| --- | --- |
| Instalacion frozen offline | PASS, sin cambios de lockfile |
| Prisma validate | PASS |
| Schema y migraciones | Sin cambios; 41/41 en la base local activa, cero incompletas o revertidas |
| Web tests, ultima corrida lead | 441 PASS, 1 omitido, 0 fallos |
| API focalizada, ultima corrida lead | 11 suites, 152 PASS |
| Integracion y regresion PG/KDS/reportes | 7 suites, 69 PASS |
| Ajustes globales/ventas/reapertura | 5 suites, 118 PASS |
| Typecheck API y Web | PASS |
| Build API y Web, host y Docker | PASS |
| Web lint y lint focalizado API | PASS, cero warnings en archivos de esta tarea |
| API lint general | PASS, 6 warnings previos fuera de los cambios de esta tarea |
| Audit produccion, nivel low | Sin vulnerabilidades conocidas |
| Gitleaks diff y archivos nuevos de codigo/documentacion | PASS |
| Diff check | PASS |
| Revision independiente | Sin P1/P2 abiertos en el alcance revisado |

Las corridas tienen casos superpuestos: no sumar sus contadores como pruebas unicas.
Se utilizo una base PostgreSQL desechable en localhost:55469, migrada mediante deploy,
sin reset Prisma ni migraciones nuevas. El contenedor y su almacenamiento de prueba
fueron retirados al terminar. No se usaron datos de la base normal para pruebas destructivas.

## Runtime local final

- API: `sha256:127b77b6f63520b0028414a244bd333a24688c097a4591b79cacc2e735621868`.
- Web: `sha256:ddb95492e21808cc8c2fee80518388c1565cda4df5057382907caba99d68e78e`.
- Ambas imagenes: Trivy aprobado por el repositorio, DB actualizada, 0 HIGH / 0 CRITICAL.
- Artefactos de desarrollo con `dirtyBuild=true`; no son una release limpia de main.
- Solo se recrearon API y Web del proyecto `2x1-local-integrated`.
- PostgreSQL conserva el mismo contenedor e instante de inicio.
- Se modificaron solo los dos pins de imagen de app.env; permisos 0600 y controles conservados.
- Health/readiness: 200 / READY.
- Navegador: login y proteccion de POS/caja/productos, cocina y proxy API correctos;
  cero excepciones JS o respuestas 500 observadas, sin origen externo solicitado.
- Sin credenciales del owner: no se acredita una revision visual manual autenticada.
- Servicio compilado de medios consultado en runtime: cash, nequi, bold, transfer.
- Reporte operacional real: lectura correcta, costos redactados para permisos de cajero.
- PDF operacional real: generado correctamente, logo incluido, paginacion de tres paginas.
- WhatsApp disabled; auto reply, Auto Safe y Sofia productiva false; credencial Bold ausente.
- Sin activacion, mensajes, cobros de proveedor, migracion normal ni despliegue productivo.

## Revision del owner

- POS: http://localhost:3301/pos
- Caja y PDF: http://localhost:3301/cash
- Productos: http://localhost:3301/products
- Cocina: http://localhost:3301/cocina
- API: http://localhost:4300

Pendiente: revision visual autenticada y autorizacion de la entrega Git correspondiente.
Las pruebas fisicas de impresora y WhatsApp no se ejecutaron.
