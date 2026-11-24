# Domicilios: precision, coherencia de tarifa e historial

## Alcance

Correccion local posterior al snapshot de integracion `86c0655`. No modifica
Prisma, migraciones, tarifas configuradas, precios de productos ni datos historicos.
No autoriza produccion, envios WhatsApp, Bold o automatizacion.

## Destino y cotizacion

- ORS ya no reintenta una direccion eliminando la via para buscar solo la ciudad.
- Solo admite puntos `address`/`venue` con precision suficiente. Una via numerica
  debe coincidir con el componente `street`; la placa conserva sus componentes.
- Las sugerencias usan el proveedor ORS configurado, no requieren Google Places.
- La seleccion guarda evidencia en el cache persistente existente durante diez
  minutos, vinculada al origen. Resolver y cotizar requieren esa misma evidencia.
- Una seleccion vencida, alterada o de un proveedor deshabilitado se rechaza.
- Cambia el namespace del cache de geocodificacion: los centroides almacenados
  por la version anterior no pueden reutilizarse como direcciones precisas.
- Si el proveedor no reconoce la direccion, el operador puede confirmar un par
  de coordenadas del cliente. Se identifica como confirmacion del operador, con
  confianza MEDIUM, y se cotiza mediante ruta real; no habilita tarifa manual.
- Cotizacion y guardado reciben el subtotal de productos, sin incluir domicilio
  ni ajustes globales. El reloj operativo es del servidor en America/Bogota.
- En una comanda existente, el flujo canonico guarda metadatos antes de reemplazar
  productos. Una direccion modificada se cotiza con los productos persistidos de
  ese primer paso; el posterior cambio de productos conserva la tarifa guardada.
  Un recalculo manual no debe reabrir una tarifa congelada sin cambiar el destino.
- Un fallo general de red o permisos no invalida una tarifa aprobada. Los errores
  de seleccion vencida o tarifa cambiada si requieren revisar la cotizacion.
- `expectedDeliveryFee` reconoce la tarifa mostrada, nunca la autoriza: si difiere
  del calculo del servidor se devuelve 422 y se exige revisar/recalcular. Para
  una comanda con tarifa congelada, se compara contra la tarifa persistida sin
  recalcularla. Los clientes anteriores sin ese campo conservan compatibilidad.
- Se mantienen los bloqueos de cobertura, proveedor, direccion ambigua y las
  protecciones existentes contra cambios espaciales y coordenadas parciales.

## Historial del domiciliario

`GET /delivery-rider/history` requiere JWT, rol y ambos permisos de lectura.
El domiciliario solo consulta su propio identificador; un administrador o
supervisor sin rol delivery puede indicar un responsable explicitamente.

La consulta reutiliza OrderTicket: DELIVERED, assignedRiderId y deliveryDeliveredAt.
No duplica eventos ni crea otra autoridad. Una transaccion RepeatableRead agrega
con Decimal todas las tarifas del periodo, independientemente de la pagina.
Las entregas gratuitas cuentan y suman cero. El importe no equivale a liquidacion
ni crea movimientos de caja. El responsable es el persistido actualmente.

El periodo usa dias inclusivos en Bogota, hoy por defecto, hasta 366 dias y
paginas de hasta 50 filas. La UI permite periodos/paginacion, errores/reintento,
datos vacios reales y actualizacion por SSE con polling acotado. Al entregar una
comanda se actualizan cola e historial; no se repite la transicion.

## Verificacion

Pruebas especificas ejecutadas cubren precision de via/placa, centroides,
seleccion alterada/vencida, proveedor deshabilitado, subtotal 35k/80k/120k,
horario Bogota, reconocimiento de tarifa, RBAC, fechas y acumulados paginados.
Revision independiente: hallazgos conocidos corregidos y reprobados con tests.

La regresion completa, imagenes exactas, escaneo y smoke local requieren evidencia
adicional de ejecucion; este documento no declara esos gates aprobados ni CI remoto.
No se publica ni fusiona esta rama antes de la revision local del owner.
