# SOFIA: clientes y navegacion operativa

## Alcance

USER_DECISION: integrar Clientes Sofia como pestana interna de SOFIA, ordenar
la navegacion y retirar contenido de implementacion de la vista principal.
Se conserva la identidad de Caja/POS sin cambiar tema, fuentes ni controles
compartidos. No se autoriza produccion ni activacion.

## Cambios

- Una sola entrada Sofia en el menu general; Clientes dentro de SOFIA.
- Menu principal: Resumen, Conversaciones, Clientes, WhatsApp y Controles.
- El directorio y las fichas conservan la navegacion principal y del CRM.
- Pestanas con ajuste de filas, foco visible y seleccion de ruta mas especifica.
- Resumen reducido a cuenta WhatsApp, estado efectivo, accesos de trabajo y
  enlaces secundarios a Revisiones y Actividad. No expone porcentajes de
  validacion como actividad comercial ni elimina sus endpoints.
- Encabezado de Clientes unificado con el encabezado operativo compartido.
- Se conservan contratos, queries, redaccion PII, permisos y todas las rutas.

## Verificacion

VERIFIED: 609 pruebas Web PASS, una omitida, cero fallos. Las pruebas nuevas
fallaron antes del cambio y pasan despues. No se eliminaron pruebas funcionales.
VERIFIED: 17 pruebas de arquitectura/seguridad y 77 pruebas backend PASS.
VERIFIED: lint Web, typecheck Web, secret scan y git diff --check PASS.

BLOCKED: audit de dependencias de produccion detecta un HIGH en
`apps/api > prisma > @prisma/config > effect`, vulnerable <=3.22.0, corregido
>=3.22.1 (GHSA-7589-6fvf-x4pw). No se suprime el hallazgo ni se cambian
dependencias dentro de esta intervencion visual.

VERIFIED: build Web en Docker PASS. Imagen LOCAL de trabajo:
`sha256:e314df72740d8946128606a5ba52a2e6f964f264d67225af366a9c52dc08f5e5`.
Escaneo de esa identidad: cero HIGH/CRITICAL. SBOM: 49 componentes.
El scanner aprobado advierte que Alpine 3.24 no figura en su lista EOL;
si ejecuto deteccion de paquetes Alpine y dependencias Node, sin exclusiones.

VERIFIED: navegador/API/PostgreSQL aislados, 33 checks PASS incluyendo las
13 rutas a 1440 y 390 px, navegacion integrada, fichas, tareas, oportunidades,
notas, teclado, redirecciones y recuperacion de error. Cero excepciones de
navegador o respuestas 500 inesperadas. Los datos sinteticos permanecieron
solo en PostgreSQL tmpfs desechable; se destruyo ese contenedor al terminar.
Las capturas no son evidencia de clientes productivos.

VERIFIED: revision independiente sin bloqueos; 29 pruebas propias PASS.
No se relajaron permisos para resolver la diferencia previa entre menu y rutas.

VERIFIED: Web local actualizado solo en :3301. Login HTTP 200; API :4300 READY,
41/41. API y PostgreSQL normales conservan imagen y StartedAt anteriores.
Imagen anterior retenida para rollback local:
`sha256:ab8dba47a936de77e1a7d0888a853143b44aef842a23821757067daf4c14b091`.

Evidencias: `test-results/sofia-integrated-navigation-20261119/`.
Se conservan los fallos iniciales del harness: permisos de carpeta de capturas
y proxy de pruebas dirigido al puerto ocupado por otro proyecto. Se corrigio
el harness usando loopback 127.0.0.2:3000, no el runtime normal ni otro proyecto.
El ultimo `report.json` es el resultado completo PASS.

Este es un candidato local con cambios no committeados, no un release
publicado ni aprobado por CI. El HIGH de dependencias API anterior impide
declarar un gate global de seguridad en verde.

## Limites preservados

Sin cambios nuevos de backend, Prisma, migraciones, POS, Caja o Domicilios en
esta intervencion. El worktree ya contiene cambios de otras tareas, que no se
revierten ni se atribuyen a esta. No se hacen commits, push, merge, envio real,
binding de cuentas ni acceso a produccion.

La diferencia previa entre permisos del menu y guard de ruta no se resuelve
relajando la autorizacion. La API sigue siendo autoridad; un enlace visible
no concede permiso adicional.
