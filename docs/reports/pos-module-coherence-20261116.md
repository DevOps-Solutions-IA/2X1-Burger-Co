# Intervencion operativa POS: seis apartados

## Estado de entrega

VALIDADO EN LOCAL, DISPONIBLE PARA REVISION VISUAL DEL OWNER.
Reestructuracion visual de Domicilios finalizada con el POS como referencia.
Papas en cocina corregidas y validadas, incluyendo compatibilidad de rondas servidas.
No acredita CI remoto, merge ni produccion.
Trabajo realizado en el worktree integrado, sin sobrescribir otros worktrees.
Base Git: `8f28be2db3f96cf7f09817dc02ac50de36c0cbb3`, con mejoras anteriores preservadas.
Participaron seis agentes y el lider; domicilios tuvo especialistas de operacion
y arquitectura con archivos separados y revision cruzada.

## Auditoria e implementacion

| Apartado | Hallazgo comprobado | Intervencion |
| --- | --- | --- |
| Mesas | Distribucion amplia, gestion de mesas/grupos dispersa | Mapa compacto, busqueda y filtros, acceso a configuracion, gestion adaptable de grupos; consultas y siete mutaciones existentes conservadas |
| Gastos | Coercion ambigua de `"80.000"`; categorias retiradas aun ofrecidas; recuperacion deficiente si falla catalogo de pagos | Parser COP explicito, payload numerico, validacion DTO/servicio, categorias vigentes, bloqueo de nuevas categorias retiradas, historial conservado, filtros por fecha Bogota/categoria/responsable, resumen y detalle; errores y reintentos |
| Comprobante | Notas internas y preparacion aparecian en el documento | Proyeccion de impresion sin notas internas ni instrucciones de cocina, encabezado jerarquizado, estado persistido y operador verificable; origen y KDS intactos |
| Domicilios | Detalle incompleto, SSE podia retirar pagados; selector dependia de usuarios; replay no vinculaba todos los datos de la operacion | Composicion nueva basada en POS: encabezado, indicadores compactos, tarjetas y panel de trabajo, filtros accesibles y alertas expandibles; detalle de cliente/pedido/cuenta, historial, confirmacion de entrega, endpoint minimo de domiciliarios autorizados, errores HTTP e idempotencia/concurrencia |
| Recetas | Sin archivo controlado; consumo de ventas no comprobaba receta inactiva; precision permitia redondeo silencioso | Archivo logico confirmado y auditado, reactivacion, conservacion de ingredientes/rendimiento/merma/notas, bloqueo de cobro con receta inactiva, validacion de precision 3/2/3 |
| Indicadores | Conteo basado en top diez y coincidencia parcial | Usa `sales.byProduct` completo, suma aliases sin duplicar filas, Combo 1, etiqueta Doble todo, permiso de lectura y errores visibles; ajuste responsive del encabezado |

El error exacto de multiplicacion por diez reportado en gastos no se reprodujo
como tal. Se demostro y corrigio la ambiguedad de conversion; las pruebas nuevas
verifican que el importe escrito, enviado y persistido coincide sin escalado.

## Invariantes preservadas

- Sin migraciones nuevas ni cambios en `schema.prisma`; frontera local existente 41.
- Sin cambio de dependencias, tema, fuentes, primitivas compartidas ni precios.
- Sin borrado de gastos historicos, productos o componentes de recetas archivadas.
- Sin cambios en notas originales de comanda ni en la autoridad de cocina.
- Domicilios mantiene el subtotal canonico que ya incluye la tarifa: no se suma dos veces.
- Autenticacion, RBAC, auditoria, versionado y controles de concurrencia permanecen activos.
- Reversiones historicas de ventas no fueron modificadas.
- WhatsApp, auto reply, Auto Safe, Bold y ejecucion SOFIA productiva permanecen desactivados.
- Sin acceso a produccion, commits, push ni merge durante esta intervencion.

## Evidencia ejecutada hasta este punto

- Instalacion frozen offline: PASS; lockfile sin cambios.
- Prisma generate y validate: PASS; 41 migraciones aplicadas exclusivamente a PostgreSQL desechable de pruebas.
- Web lint/typecheck/build: PASS; API typecheck/build: PASS.
- API lint: PASS con seis avisos preexistentes fuera del alcance nuevo, no ocultados.
- Suite frontend final: 483 PASS, 1 omitida; termica: 21 PASS.
- Pruebas API focalizadas actuales: 132 PASS; RBAC/runtime/SecureCommand: 70 PASS.
- Regresion amplia serial final: 110 PASS en cuatro suites (flujos criticos, concurrencia en ventas, ciclo de reparto e integracion de modulos). La primera corrida detecto un fixture con categoria Gas ahora retirada y un cruce entre fixtures; se conserva el test financiero usando Carne y se impide ejecutar navegador durante Jest. No se eliminaron pruebas funcionales.
- Navegador autenticado contra PostgreSQL desechable: 16 verificaciones PASS. POS/Mesas/Gastos/Recetas/Domicilios en 1440 y 390 px, captura COP hasta BD, venta Combo 1 hasta indicador, detalle domicilio, archivo confirmado, papitas en KDS y login/historial/tarifa propia del domiciliario. Sin excepciones de pagina ni respuestas 5xx. Encabezado movil sin superposicion y tarjetas de reparto visibles en primer viewport verificados por geometria.
- Capturas y resumen sanitizado generado en `test-results/pos-module-review/` (no versionado); no contienen datos del owner.
- Auditoria de dependencias: sin vulnerabilidades conocidas; escaneo de secretos: PASS.
- Imagen API final `sha256:c5325930d047b4ca45aa04f34156be3b0db92923255d03b160c3810edbe791d7`: 0 HIGH / 0 CRITICAL. Ejecutable de Orders y seguimiento de preparacion comparado contra compilacion local por AST sin comentarios: coincide.
- Imagen Web final `sha256:4a1a6cee87fed7508d7ddc296876ad1ff8ca0f9f6a5ec6d5b1e85c028e7c7fbf`: 0 HIGH / 0 CRITICAL.
- SBOM CycloneDX generado para API (301 componentes) y Web (49 componentes).
- Entorno normal reiniciado: solo API/Web, PostgreSQL no reiniciado. Health y readiness directos y via proxy Web: HTTP 200, READY, frontera 41/41.
- Smoke de rutas protegidas en el entorno real sin sesion: redireccion correcta a login; cero errores JS o 5xx. Las pruebas autenticadas se realizaron con fixtures aislados, no con credenciales del owner.

## Limites y continuidad

Requerimiento adicional del owner: papas que no aparecen en cocina.
La causa verificada es el producto `porción de papitas`, DIRECT_STOCK/adiciones,
excluido por el filtro PREPARED/hamburguesas. Se incorporaron sus codigos exactos,
sin incluir todas las adiciones ni depender de coincidencias en nombres o notas.
Se preserva el universo anterior de las claves de preparacion. Al editar una
comanda previamente servida, se completa exclusivamente la evidencia operativa de
las lineas anteriores ahora elegibles, dentro de esa transaccion, sin modificar
ventas, precios ni historicos financieros; no se infieren baselines desconocidos.
118 pruebas API pasan: incluye comanda antigua servida no visible, aumento de 2 a 3
porciones y solo 1 nueva pendiente. Browser real confirma papitas y nota visibles,
SERVIDA sin pago, retiro automatico, registro conservado y caja/stock/pagos intactos.
Detalle: `docs/reports/2026-11-16-kds-catalog-fries-codex.md`.

Las pruebas de navegador emplean fixtures identificados en infraestructura
desechable: no se presentan como pedidos ni ventas reales del negocio.
No se ejecutaron pruebas fisicas de impresora, envios WhatsApp ni cobros Bold.
La configuracion y disponibilidad real de proveedores externos no se simulan.
Replays historicos de reparto sin evidencia suficiente pueden rechazarse con 409
en vez de asumir que pertenecen a otra operacion.
La aplicacion local final debe permanecer en `http://localhost:3301`, API 4300;
no se crea una nueva instalacion permanente para esta entrega.
El unico test frontend omitido de la corrida general es la geometria opt-in de
KDS, ajena a estos seis apartados. Los tests nuevos de este alcance no se omitieron.
La verificacion nueva de KDS si se ejecuto en Chromium a 1920x1080 y con el flujo
canonico HTTP de creacion de comanda; no se debilito el bloqueo de baselines ausentes
para aceptar inserts manuales del fixture.

## Entorno final

Actualizacion posterior: el caso de papitas solas se reabrio por un espacio final
en el codigo real del catalogo. La API local vigente es ahora
`sha256:f61e7f8a283bcb3e3a98c8d049c845601c0ccd4ebb2786307a877640b157fb36`,
con 0 HIGH/CRITICAL, sin alterar la Web ni el catalogo. Fuente actual para ese
seguimiento: `docs/reports/2026-11-16-kds-fries-normalization.md`.

- Web: `http://localhost:3301`.
- Mesas: `/tables`; gastos: `/expenses`; recetas: `/recipes`.
- Operacion de domicilios: `/deliveries`; panel del domiciliario: `/delivery`.
- Cocina: `/cocina`; POS: `/pos`; API: `http://localhost:4300`.
- API y Web se ejecutan por los IDs locales exactos indicados arriba.
- PostgreSQL normal no se reinicio ni se uso para los fixtures.
- El contenedor PostgreSQL desechable propio y el Web efimero de prueba fueron retirados;
  capturas, resumen y SBOM se conservan en `test-results/pos-module-review/`.
- Rama: `fix/delivery-jamundi-address-discovery-20261108`; HEAD base conservado.
- Worktree con cambios locales intencionales; no se presenta como main limpio ni CI remoto aprobado.

## Rollback local

Se conservan las imagenes anteriores a esta intervencion:
- API: `sha256:e18eb2fb07890135e2dfb3dc1276d26b007bc86581bd6e4f374e6af7eba0643e`.
- Web: `sha256:f9f480dd8a6e4a38cc6cc1460902b9443bb2e3566b7b1249e8082e27da96dd6d`.

Un rollback de aplicacion solo sustituye los dos pins locales y recrea API/Web
del proyecto `2x1-local-integrated`; no modifica ni reinicia PostgreSQL.
