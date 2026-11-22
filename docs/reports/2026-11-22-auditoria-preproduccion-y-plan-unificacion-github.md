# Auditoría de lectura y plan de consolidación GitHub → preproducción → producción

**Fecha:** 22 de noviembre de 2026, Colombia
**Origen, solo inspeccionado:** `/home/wundah/inventario-local-integration`
**Worktree de integración aislado:** `/home/wundah/inventario-preprod-unified-20261122`
**Rama de integración:** `integration/preprod-unified-20261122`
**Repositorio remoto:** `git@github.com:DevOps-Solutions-IA/2X1-Burger-Co.git`
**Estado de esta revisión:** **FASE 0 completada; FASE 1 iniciada con seguridad y clasificación verificadas; fases 2–7 pendientes**. Se permite únicamente un primer commit local de documentación de auditoría; ningún push, PR, merge ni cambio a producción.

## 1. Evidencia técnica, lectura y alcance

- La rama habitual `fix/delivery-jamundi-address-discovery-20261108` parte de `8f28be2`; `main` local y `origin/main` apuntan ambos a `c06db9454a2081f7acb40526dff7b9d2f28ae0a5`. El historial de la rama está **24 commits adelantado** frente a `main`, sin divergencia inversa (al momento de la lectura).
- El estado de Git de desarrollo contiene **197 archivos tracked modificados** y **283 archivos untracked individuales**. `git status` concentra estos últimos en 176 entradas de rutas/carpetas: **480 archivos individuales** a clasificar antes de publicar. Las modificaciones se reparten en API (91 tracked + 142 nuevos), Web (98 + 69), además de reportes, scripts de pruebas, Prisma, lockfile y archivos comunes.
- Se creó una nueva rama y worktree `integration/preprod-unified-20261122`, con copias del parche binario tracked y de los 283 archivos nuevos permitidos. Se comparó SHA-256 del diff tracked entre origen y copia: **idéntico**. Se instalaron dependencias offline con `--frozen-lockfile --ignore-scripts`; no se tocó el repositorio `main`, API/Web ni PostgreSQL.
- Esquema Prisma: 42 directorios de migración. La nueva `20261122030000_product_bundle_inventory_evidence/migration.sql` está **untracked**. Debe entrar en la rama y comprobarse con migración desde cero y upgrade de bases anteriores en clones.
- Gitignore ignora `.env*`, respaldos, `creds.json`, sesiones y dumps. Un detector preliminar por patrones encontró **13 coincidencias en 11 archivos** de pruebas y scripts: revisión contextual obligatoria; no se certifica aún ausencia de secretos. CI dispone de secret scan y controles de seguridad.
- Infraestructura de CI: `.github/workflows/ci.yml`, `publish-ghcr.yml` y `cd.yml`; existen pasos de lint, Prisma, bases efímeras, pruebas E2E, recuperación, rollback, análisis de vulnerabilidades, artefactos reproducibles y publicación con firma. Deben ejecutarse con la rama consolidada limpia.
- API/Web/PostgreSQL del entorno habitual: saludables. La última lectura de logs de Baileys confirmó **WhatsApp QR Gateway CONNECTED** y una concesión de sesión activa, con el grupo mostrado en la interfaz. Esto **no habilita envíos automáticos**; el estado debe revisarse otra vez en las pruebas de preproducción. Mantener `SOFIA` y envíos automáticos desactivados.
- Informes previos: Fases 1–6 de productos, insumos, inventario, recetas, POS, caja, cocina, reportes y consumibles; Fase 3 WhatsApp con corrección de handshake. No dar por equivalentes las pruebas aisladas de cada fase a una regresión de la totalidad de la rama unificada.

## 2. Catálogo comercial final: autoridad del documento aprobado

Documento aprobado adjunto al chat: `catalogo_productos_final(1).pdf` (7 páginas). El listado contiene **68 productos activos**, **28 inactivos**, **5 excluidos** y **3 referencias de stock compartido**, que NO son tres nuevos productos disponibles.

La base de desarrollo `inventory_local_kds_clean_test` es un entorno de pruebas, **no representa el catálogo real ni autoriza sus precios ni stocks**. Tiene **38 productos** en total: **27 activos (21 DIRECT_STOCK, 6 PREPARED)** y **11 inactivos (4 DIRECT_STOCK, 7 PREPARED)**; además, **19 insumos activos**. No aplicar automáticamente el catálogo ni trasladar stocks de desarrollo a producción.

Diferencias ilustrativas de datos de ensayo frente al catálogo definitivo (no son discrepancias comerciales del catálogo final): `Coca-Cola Original – 400 ml` $5.000 aprobados frente a $4.000 en desarrollo; `Coca-Cola Original – 1,5 L` $12.000 aprobados frente a $9.000 en desarrollo; `Hamburguesa 2x1` $25.000 aprobados frente a $20.000 del combo activo `CMB-DOS-POR-UNO`. La denominación y receta oficial de los preparados también requieren equivalencia comercial explícita, no solo renombrar la fila.

**Reglas:** no duplicar SKU, no reinventar stock `Compartido` o `Por asignar`, no reactivar ítems inactivos o excluidos, no borrar transacciones históricas, mantener los 19 insumos ya existentes y los códigos heredados `PALILLOS ` y `CAJA-HAMB`; se conservarán los contratos de consumo de palillos/empaques por canal. Las existencias, costos, ventas y Kardex de producción deben conciliarse contra la fuente productiva real mediante procedimiento autorizado, **no mediante copia de la base local**. Precios/nombres aprobados se aplican tras un mapeo y dry-run trazable por SKU.

## 3. Fases ejecutables (sin publicar a producción antes de cerrar todos los gates)

### Fase 0 — Lectura, clasificación preliminar y snapshot: COMPLETADA

**Entregable:** este informe, el worktree unificado y el inventario base de archivos, migraciones, GitHub, catálogo y servicios. **Sin commit ni push**.

### Fase 1 — Higiene Git, secretos y alcance de cada cambio: EN CURSO

- Revisar los 480 archivos individualmente, comprobar referencias/imports, clasificar app, tests, migraciones, scripts administrativos, informes y evidencia local. Excluir cualquier fichero de ejecución, credenciales, sesiones, llaves privadas, backup o logs sensibles.
- Revisar las 13 coincidencias de patrones sensibles; ejecutar la puerta de secret scan del CI sobre el árbol completo y cambios, no solo patrones preliminares.
- Consolidar cambios en la única rama `integration/preprod-unified-20261122` mediante commits lógicos, verificables y reversibles. Nunca realizar `git add .` sin revisar; preferir stage por rutas o grupos.
- **Gate:** diff revisado, cero secretos, árbol coherente, nombres/autoría de commits y matriz de archivos completa.

### Fase 2 — Esquema, catálogo, insumos y stocks: PENDIENTE

- Añadir y verificar la migración 42 y el esquema/lockfile; probar migración limpia y upgrade en PostgreSQL restaurado, sin modificar producción.
- Crear una matriz de SKU origen↔destino con estados activos/inactivos/excluidos, categorías, nombres, precios aprobados, unidades, stock individual, stock compartido y stock sin asignar.
- Conciliar las 96 referencias del PDF con las 38 filas locales, los registros históricos y SKUs nuevos. Actualizar las reglas de migración de datos en ensayo, nunca sobrescribir precios/costos/saldos de producción sin validación.
- Mantener los 19 insumos existentes y las conversiones aprobadas. Verificar recetas y disponibilidad coherentes en todos los canales.
- **Gate:** cero SKUs duplicados, cero saldos fabricados, diferencias documentadas, migraciones reversibles/probadas en clon, reporte de aceptación comercial.

### Fase 3 — Integración POS, comandas, cocina, caja, inventario y reportes: PENDIENTE

- Consolidar API + Web, ventas con reserva de inventario, canales MESA/MOSTRADOR/PARA_LLEVAR/DOMICILIO, reversiones y recobros; palillos y empaques por hamburguesa, nunca por carne extra.
- Recorrer compras→stock→POS→KDS/SERVIDA→cobro/caja→reversión→informes en PostgreSQL aislado, con escenarios de concurrencia.
- **Gate:** sin doble descuento/devolución, sin caja inconsistente, sin datos de prueba en la base habitual ni operaciones reales de clientes.

### Fase 4 — WhatsApp y SOFIA bajo permisos: PENDIENTE

- Integrar corrección de handshake Baileys, ruta protegida del selector de grupo de cierre de caja, SERVIDA y avisos operativos sin panel redundante en Configuración.
- Comprobar socket autenticado, estado `CONNECTED` en vivo y protección de sesión, permisos RBAC, duplicados, destinatario piloto y reintentos sin activar envíos no autorizados.
- SOFIA desactivada durante ensayos; los cierres y mensajes transaccionales no se habilitan por conectar el canal ni seleccionar grupo.
- **Gate:** pruebas seguras y auditables, estado de canal verificable, cero mensajes involuntarios a clientes o grupos históricos.

### Fase 5 — Calidad, seguridad y release candidate única: PENDIENTE

- Typecheck API/Web, ESLint, Jest, Node/Web tests, pruebas de integración, E2E con roles, esquemas, políticas de autorización, dependencia de vulnerabilidades, secret scanning, backup/restore, canario y reversión.
- Crear release reproducible a partir de **commit limpio** con un único manifest y hashes inmutables API/Web. No publicar imagen built-from-dirty-worktree.
- **Gate NO-GO** si faltan tests, aprobaciones de catálogo, restauración validada, compatibilidad de migraciones o seguridad de WhatsApp.

### Fase 6 — GitHub, PR y actualización a main: PENDIENTE

- Publicar solamente la rama unificada a `origin` tras validación; abrir Pull Request hacia `main`, ejecutar todos los workflows y revisiones exigidas.
- Corregir fallos en la misma rama, mantener trazabilidad por commit y exigir aprobación humana antes del merge. Confirmar `main` remoto justo antes de combinar; no usar push forzado.
- **Gate:** commit exacto de `main` y digest de imágenes/artefactos publicados identificados, pruebas GitHub verdes y aprobación de integración.

### Fase 7 — Preproducción con datos protegidos y despliegue productivo vía Codex: PENDIENTE

- Staging/preproducción desde el **mismo commit/digest** que pasó CI, con backup/restauración real de ensayo y verificación de migraciones/SKU, cifras de caja y stock contra producción sin copiar datos de desarrollo.
- Antes del deploy: plan de cambio, ventanas operativas, permisos, backups verificados, rollback ensayado, salud, endpoints, WhatsApp y controles de seguridad por defecto.
- Una vez aprobados todos los gates, preparar un **prompt final para Codex** que especifique SHA inmutable, digest, pasos de despliegue, prohibiciones (reset DB, seeds, envíos inesperados), health checks, matriz de aprobación y rollback. Codex no debe improvisar una migración ni desplegar desde una rama sucia.
- **Gate final:** autorización de producción explícita y checklist firmado con validación posterior.

## 4. Próxima ejecución autorizada y estado del proyecto

**Fase actualmente en ejecución: Fase 1 — higiene Git, clasificación de archivos y commits controlados.** No combinar automáticamente 480 archivos en un solo commit ni llevarlos a `main` hasta cerrar los gates.

**Fuera del alcance hasta nuevas validaciones:** alteración de clientes históricos, saldos productivos, envíos reales a WhatsApp, activación de SOFIA, pushes directos a main, cambios productivos.

**Estado de referencia al cierre:** origen intacto; snapshot separado preparado; `origin/main` intacto; producción sin modificaciones.
