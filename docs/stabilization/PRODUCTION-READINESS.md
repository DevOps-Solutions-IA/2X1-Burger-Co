# Preparacion para produccion

Decision inicial: `PRODUCTION_BLOCKED / NO-GO`.

El resultado E2E local no reemplaza checks de GitHub ni autoriza una
actualizacion de produccion. Se exige: commit exacto, digests, dos
certificaciones, comparacion del historial Prisma, cero riesgos altos
pendientes, respaldo restaurado y ensayos de rollback. Geocodificacion
y WhatsApp reales requieren evidencia independiente o alcance alternativo
expresamente aceptado. Sin ejecutar seeds ni cambios sobre produccion.

No se debe usar un backup anterior como rollback automatico si ya se
registraron ventas posteriores. Restituir la aplicacion solo tras comprobar
compatibilidad de esquema; decidir cualquier restauracion de datos con
reconciliacion y autorizacion explicitas.
