# Decisiones

1. No usar el resultado PASS del RUN_ID corto como prueba de independencia
   de fixtures; conservar los resultados rojo y verde de la misma imagen.
2. Probar alternativas de geometria sin saltar pedidos FIFO, recortar
   contenido, bajar tipografia ni cambiar la politica de 720p.
3. No cambiar dinero, stock, recetas, configuraciones, sesiones de proveedor
   ni produccion durante esta correccion. Los escenarios de integracion
   usan el bloque oficial efimero y sin proveedores reales.
4. El check visual anteriormente omitido es opt-in por la dependencia
   Chromium: ejecutar con `KDS_VISUAL_GEOMETRY=true`, no borrar ni relajar.
5. No reconstruir una segunda vez solo para ejecutar E2E con otro RUN_ID:
   las dos corridas verifican el mismo par inmutable.
