# Papas a la francesa: porción de 120 g y selector de acompañamientos sin duplicados

Fecha: 23 de noviembre de 2026. Ambiente: desarrollo local Web 3301, API 4300, PostgreSQL inventory_local_kds_clean_test.

## Causa
El producto comercial ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011 estaba correctamente definido como PREPARED individual, sin requerir bundle, pero la depuración anterior había dejado su receta sin ingredientes y desactivada. La fuente respaldada tenía 120 gramos de papa por porción, merma 0 %. El editor de acompañamientos leía todos los productos (incluidos inactivos e históricos) y solo filtraba tipo DIRECT_STOCK, lo que permitía seleccionar referencias duplicadas.

## Cambio autorizado
- Se restaura UNA referencia de papa por gramos: INS-PAPA-FRANCESA-G, nombre profesional «Papa para papas a la francesa — gramos», unidad gram, stock físico inicial 0 g (sin inventar existencias).
- La receta vigente de la porción consume exactamente 120.000 g de esa papa por 1 porción, 0 % de merma. No es combo ni tiene stock directo de producto.
- Una transacción SQL idempotente, infra/catalogo/restore-potato-120g-recipe.sql, se probó dos veces sobre clon y se aplicó a la base local.
- En Recetas, el selector «Acompañamientos y productos directos» deja solamente productos comerciales activos, de stock directo controlado, y elimina repetidos normalizados por nombre. Se mantienen diferentes tamaños y sabores. Las papas no aparecen como producto directo; los componentes guardados históricamente pero ahora inválidos no se sobrescriben silenciosamente.
- No se reinician API, PostgreSQL o WhatsApp; SOFIA sigue apagada.

## Pruebas
- Clon restaurado en PostgreSQL 16: validación e idempotencia de SQL PASS.
- Pruebas autenticadas de operaciones: 4/4 PASS. Con 0 g se deniega la venta; tras ajuste de prueba de 600 g solo en el clon, dos porciones descontaron exactamente 240 g, quedando 360 g; reversión recuperó los 240 g exactamente una vez.
- Validación de interfaz y filtros: 23/23 PASS, TypeScript y ESLint PASS.
- Revisión de catálogo en la base local: 89 productos comerciales únicos, 68 activos, 14 históricos referenciados; ahora 7 insumos (6 anteriores + papa).
- Respaldo privado preintervención: /home/wundah/.local/share/2x1-backups/inventory_local_kds_clean_test-before-potato-120g-fix-20261123.dump (SHA256 83256bec8e5107047c41ee6e0ade05f380ef6f1efd9c4d84e9dfa1843cdf2009), verificado mediante pg_restore y restaurado en clon.

## Regla de negocio
**Una porción vendida = 120 g de papa descontados del inventario de insumos.**
La receta ya puede calcular el consumo, pero la disponibilidad para venta continúa bloqueada mientras el inventario de papa tenga 0 g. Se debe registrar un conteo físico real antes de habilitar ventas, sin convertir cantidades documentales de porciones en gramos ficticios.