# Estado de estabilizacion

Base inspeccionada: `51c06fe0a44ef463576b3a358274cf388771d4e8`.
Rama: `fix/responsive-operational-workspaces-20261126`.
El entorno local corria `b201801d88b8a33f5167ced69c3d58d10436b531`;
API READY. No sustituirlo hasta finalizar los controles.

## F00 | 2026-11-27 | PASS (inventario de estado)

- Evidencia: `~/.local/share/2x1-ci-evidence/responsive-inventory-correction-20261127`.
- Se recupero `kds-51c06fe-051fb3`: 82/82, 43 migraciones y limpieza
  sin recursos residuales. El intento de ID largo: 79/82 en los mismos
  digests. La candidata base no es reproducible para todos los RUN_ID.
- Los SBOM de la base existen; el directorio no tiene archivos comprimidos
  ni artifact-record, por lo que su SHA-256 historico no es verificable alli.
- PR #68 corresponde a `bf1c424`, con checks fallidos/omitidos y base apilada.
  No transfiere autorizacion ni resultados a esta candidata. La rama
  responsive no se encontro publicada en la consulta remota.
- Disco: 136 GiB disponibles (86 % ocupado). No se elimina ningun recurso.

## F01 | 2026-11-27 | RUNNING (regresion enfocada PASS)

- Chromium separo tres titulos con pedidos, fuentes y notas iguales. La
  cadena larga genero tres tarjetas en una fila; un titulo normal cabia en
  tres filas antes de la correccion.
- Se mantiene la geometria preferida si es suficiente. Si no cabe, se
  exploran otras formas para el mismo prefijo FIFO, antes de reducir cupo.
  La densidad normal no depende de RUN_ID; la complejidad se prueba aparte.
- Suite enfocada: `KDS_VISUAL_GEOMETRY=true node --test apps/web/tests/kitchen-*.test.mjs`
  (154 PASS, cero omisiones). Nueva reproduccion: hasta cinco tarjetas
  completas en el caso largo, frente a tres antes del cambio.
- Falta confirmar la candidata en los dos ensayos E2E. El monitor registra
  commit, digests, fechas, PID, checkpoint y resultado en evidencia externa.

## Otras fases

Sin declarar PASS hasta vincular evidencia a la candidata. F10/F13 permanecen
NO-GO hasta obtener CI obligatorio, evidencias de restauracion y aceptacion
explicita de cualquier alcance externo no certificado.
