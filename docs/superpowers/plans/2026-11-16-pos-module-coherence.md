# Coherencia operativa de seis modulos

**Estado:** IMPLEMENTADO Y VALIDADO EN LOCAL; no acredita CI remoto ni merge.
**Base verificada:** worktree integrado `/home/wundah/inventario-local-integration`,
HEAD `8f28be2db3f96cf7f09817dc02ac50de36c0cbb3`, con mejoras locales previas sin commit.

## Arquitectura y limites

Se conservan Next.js, NestJS, Prisma y las autoridades existentes. No se crea
otro POS, otro motor de domicilios ni otro sistema de precios. Se reutilizan
los componentes corporativos existentes, sin cambiar tema, fuentes ni shell.
No hay acceso a produccion, activaciones externas ni nuevas migraciones.
No se borran gastos, notas de comandas ni relaciones historicas.

## Responsabilidades de implementacion

1. Mesas: agente dedicado, rutas `/tables`, componentes y pruebas propias.
2. Gastos: agente dedicado, `/expenses`, modulo API de gastos y pruebas propias.
   Revisar captura COP, DTO, Decimal, movimientos de caja y representacion.
   La clasificacion es texto en Expense, no un catalogo que necesite migracion.
3. Comprobante: agente dedicado, proyeccion de impresion y pruebas propias.
   Excluir notas internas exclusivamente del documento, no de los datos fuente.
4. Domicilios: dos agentes, uno en `/deliveries` y `/delivery`, otro en contratos
   y backend de operaciones; respetar Delivery Phase A y el motor geografico.
   Precision posterior del owner: rehacer la composicion de `/deliveries` desde
   cero tomando el POS como referencia directa; no conservar el hero ni la
   distribucion anterior. Se mantiene intacta la autoridad funcional validada.
5. Recetas: agente dedicado, `/recipes`, modulo API de recetas y pruebas propias.
   Evaluar archivo seguro con `isActive`; impedir romper la autoridad de stock.
6. Indicadores: lider, `app-shell.tsx`, helper puro y pruebas. El reporte ya expone
   `sales.byProduct` completo; `bestSellers` esta truncado a diez elementos.
   Cambiar solo la proyeccion de lectura: Combo 1 y Doble todo.

## Secuencia y comprobaciones

- [x] Revisar estado real y politica actual; preservar mejoras previas.
- [x] Separar ownership de seis agentes y lider sin escrituras solapadas.
- [x] Prueba roja y verde de contadores, aliases, multiples productos y Combo 10.
- [x] Consolidar auditorias de cada modulo y revisar diffs.
- [x] Pruebas unitarias y de arquitectura del frontend y backend afectado.
- [x] Integracion con PostgreSQL desechable identificado; nunca reset de base ajena.
- [x] Typecheck, lint y builds serializados, auditoria de dependencias y secretos.
- [x] Construir imagenes locales nuevas, escanearlas y conservar baseline anterior.
- [x] Reiniciar exclusivamente API/Web del proyecto local integrado.
- [x] Health/readiness y verificacion de navegador, registrando limites de evidencia.
- [x] Documentar resultados ejecutados, pendientes y URLs; sin commit/merge/deploy productivo.
- [x] Reestructurar Domicilios de nuevo segun la precision posterior del owner: referencia POS.
- [x] Corregir papitas/adiciones en cocina y demostrar ausencia de replay de cantidades servidas.

## Revision de riesgo

- Importes escritos o pegados con separadores colombianos deben conservar su valor.
- Gastos de categorias retiradas siguen siendo consultables sin reescribir historia.
- Archivar recetas no puede permitir vender productos preparados sin receta valida.
- Domicilios no debe duplicar deliveryFee, transiciones ni comandos concurrentes.
- Notas de cocina deben permanecer aunque se excluyan de comprobantes.
- Indicadores no deben presentar errores de consulta como cero ventas confirmado.
- Sin permiso `reports.read`, no se consulta ni se muestra el reporte de ventas.
