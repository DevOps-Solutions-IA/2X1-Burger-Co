# Validación E2E en servidor — 23 de noviembre de 2026

**Repositorio:** DevOps-Solutions-IA/2X1-Burger-Co
**Rama candidata:** integration/preprod-unified-20261122
**SHA verificado:** `79d59ee358dfccd1f786d9100ea779f96a4b7155`
**Estado E2E:** **NO-GO** — 33 aprobadas y 17 fallidas de 50 pruebas de Playwright
**Entorno:** imágenes reproducibles del SHA indicado, PostgreSQL/Docker efímeros y navegador local.

## Evidencia aprobada

- Paridad de propietario y seguridad, análisis de secretos: **3/3** etapas preliminares.
- Calidad del CI previo al fallo de cuota: **44 pasos** completados en GitHub; la subida del artefacto falló por almacenamiento, no por los controles anteriores.
- Dos construcciones equivalentes de imágenes API y web, cargas de artefactos con verificación SHA-256: **PASS**.
- Contratos de API: **12 PASS**.
- RBAC operativo: **10 endpoints, 70 comprobaciones de rol, PASS**.
- Caja, movimientos POS, stock, conciliación, domicilios y aislamiento de base de datos: **PASS**.
- La primera ejecución E2E no arrancó Docker por agotamiento de subredes del pool dinámico. Se implementó reserva explícita /28 y se verificó la creación/eliminación del puente sin tocar otras redes.

## 17 fallos reales de aceptación navegador

| Área | Pruebas fallidas | Error observado |
| --- | ---: | --- |
| Domicilios UI | 1 | El test espera `Ubicacion Confirmada` sin tilde; la UI muestra `Ubicación Confirmada` |
| SERVIDA, ocho escenarios (mesa, mostrador, domicilio, para llevar, pagos y sin pago) | 8 | La proyección de cocina ahora incluye `product.category` y/o `customerName` cuando los tests exigen excluir esos campos |
| Actualización de mesa mixta | 1 | Contrato del producto proyectado: aparece `category` junto a `code` y `name` |
| Tablero FIFO a 720p | 1 | Capacidad visible = 1; expectativa de al menos 2 tarjetas |
| Comandas con notas extensas y 720/1080/2160p | 3 | Encabezado visible `Synthetic kitchen ... TAKEAWAY unpaid` cuando el test espera `Mostrador` |
| Audio nativo / bloqueo de reproducción / recuperación SSE | 3 | Se espera un evento audible, pero se observaron 0; falta determinar si es fallo funcional o limitación reproducible del navegador local |

Total: **17**.

## Diagnóstico y recomendaciones para corrección

1. **Privacidad de cocina:** hay un conflicto real de contrato. `orders.kds-snapshot.spec.ts` y los E2E exigen ocultar `customerName`, mientras `orders.served-tv.integration.spec.ts` y `orders.kitchen-tv-privacy.spec.ts` esperan el nombre saneado. El API `view=tv` lo proyecta y el frontend lo muestra. NO cambiar API ni tests sin conciliar formalmente el alcance de información que puede ver cocina; mantener la protección de datos privados.
2. **Categorías comerciales:** `category.slug` es utilizada por el frontend para excluir bebidas de la estación de preparación. No quitarla del API sin adaptar correctamente la selección de productos y las pruebas. El catálogo comercial aprobado es la fuente oficial.
3. **Destino de comandas:** el display actual da prioridad a `customerName` y usa `Para llevar` para TAKEAWAY, mientras los tests esperan `Mostrador`. Alinear el contrato comercial/privacidad antes de cambiar interfaz o pruebas.
4. **Domicilios:** actualizar la aserción de localización de forma compatible con los acentos sin reducir la comprobación de estado.
5. **720p y sonido:** diagnosticar geometría de tarjetas y WebAudio con trazas reales. El sistema se probó sobre host Kali/WSL con navegador Playwright de compatibilidad Ubuntu; no atribuir los fallos a navegador sin repetirlos en entorno compatible.
6. **Próxima certificación:** tras corregir, volver a generar imágenes para el SHA de la corrección, repetir los 50 E2E y exigir **50/50 PASS**, sin recortar alcance ni hacer bypass.

## Seguridad y límites

- No se enviaron mensajes WhatsApp a clientes; SOFIA permanece desactivada.
- No se hizo merge a main ni despliegue a producción.
- Los registros crudos, trazas y capturas están en el almacén privado del servidor, no en GitHub. El reporte de GitHub contiene estados y hashes verificables.
- Las pruebas de recuperación y canary son etapas separadas; sus resultados deben comprobarse independientemente y no modifican el resultado E2E NO-GO.
