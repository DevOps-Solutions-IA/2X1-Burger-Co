# Papitas solas: reapertura y correccion de identidad

Estado: CORREGIDO Y VERIFICADO EN LOCAL. No acredita produccion ni CI remoto.

## Causa reproducida

La comanda local MOSTRADOR-045, TAKEAWAY/OPEN, contiene dos unidades del
producto cuyo codigo real es `porción de papitas `, incluyendo U+0020 final.
El codigo y el nombre se conservaron sin modificacion. La comparacion literal
anterior usaba `porción de papitas` y lo excluia de la consulta antes de llegar
al navegador. MOSTRADOR-044 y MESA-043 tambien contienen ese producto.

El informe anterior cubria fixtures sin el espacio final y no demostraba este
caso real. Se conserva como evidencia de su alcance; este reporte lo complementa.

## Correccion

- Normalizar solo el codigo para clasificacion: espacios exteriores/interiores,
  mayusculas y diacriticos. Igualdad completa contra dos identidades de papas;
  no se usan busquedas fuzzy ni las notas del producto para decidir elegibilidad.
- Resolver IDs reales leyendo unicamente ID/codigo del catalogo. No aplicar un
  prefiltro textual que pudiera excluir una variante Unicode antes de normalizar.
- Reutilizar el mismo predicado en cola, captura de servido, transiciones y
  actualizacion de rondas. Conservar PREPARED/hamburguesas y los baselines previos.
- No cambiar catalogo, precios, cantidades, stock, ventas, pagos ni datos historicos.
- No tocar esquema, migraciones, flags productivos ni produccion.

## Evidencia

- ROJO real PostgreSQL: dos variantes con espacios/acento omitidas, cola 0 en vez de 1.
- VERDE: 74 pruebas en normalizador, proyeccion, variantes del catalogo y rondas.
- Typecheck, build API y lint focalizado: PASS.
- Imagen API candidata `sha256:f61e7f8a283bcb3e3a98c8d049c845601c0ccd4ebb2786307a877640b157fb36`: 0 HIGH / 0 CRITICAL.
- Ejecutable Orders/normalizador comparado contra compilacion local por AST: coincide.
- Matriz POS/checkout/mesero: 10 PASS, incluyendo el builder real del POS hacia HTTP,
  SOLO/MIXTO en COUNTER/TAKEAWAY, PAID y servicio, y DINE_IN con adiciones por mesero.
- Aislamiento de baselines, privacidad y proyeccion: 118 pruebas unitarias PASS.
- Navegador: 16 verificaciones PASS, usando esta vez el codigo raw con su espacio
  final. Las papitas se crean por POST /orders, aparecen en KDS, se sirven sin pago
  y desaparecen; el ticket se conserva sin efectos adicionales en caja/stock/pagos.
- API local actualizada al digest indicado; Web sin cambios de presentacion.
- Verificacion READONLY en el contenedor real actualizado: MOSTRADOR-045 OPEN
  devuelve dos unidades pendientes de `porción de papitas ` con el predicado y
  calculador compilados. No se edito ni se recreo esa comanda.
- Health/readiness API y proxy Web HTTP 200/READY, frontera local 41/41.

## Alcance y seguridad

Sin commits, push, merge, migraciones nuevas, modificaciones de catalogo o
reescrituras historicas. Produccion no accedida; Bold, WhatsApp outbound y
automatismos permanecen desactivados. Se conserva la imagen local anterior
`sha256:c5325930d047b4ca45aa04f34156be3b0db92923255d03b160c3810edbe791d7`
como rollback de aplicacion; no se toca la base normal para probarlo.

La proyeccion DELIVERY se valida con un discriminador persistido en la base de
pruebas: no equivale a validar Google Maps, tarifacion o pagos externos.
