# Cocina: comandas completas y destino

## Resultado local

VERIFIED: instalado en `http://localhost:3301/cocina`, HTTP 200, Web healthy.
Imagen de trabajo local, no release publicado:
`sha256:efdd2fed5f3a4d48a62a802635fac84129aa7329149eb05145dacfd01b2892fe`.
Rollback local retenido:
`sha256:e314df72740d8946128606a5ba52a2e6f964f264d67225af366a9c52dc08f5e5`.

## Comportamiento

USER_DECISION: reducir tarjetas visibles antes de separar productos y notas.
VERIFIED: hasta 12 tarjetas iguales; se mide el contenido completo y se conserva
exactamente el prefijo FIFO. Las restantes se contabilizan en espera, sin adelantar
pedidos cortos. Al servir, se admite el siguiente pedido existente.

VERIFIED: las rutas activas ya no usan fragmentos ni rotacion de partes.
Solo si una comanda excede toda la pantalla util se permite lectura automatica
continua del cuerpo con encabezado fijo. Hay pausa inicial/final, retorno,
pasos de lectura en reduced-motion y continuidad ante refrescos/cambios de notas
de la misma ronda. Una ronda nueva reinicia correctamente la lectura.

VERIFIED: TAKEAWAY y DELIVERY comparten naranja y etiqueta Para empacar;
DINE_IN usa amarillo/En mesa; COUNTER conserva Venta directa neutral.
Las notas no reclasifican una mesa. Lider y Siguiente tienen distintivos
independientes del destino, sin botones ni cambios de autoridad operacional.

VERIFIED: contenido excesivo en espera no vacia el prefijo valido; se conserva
su lugar y se advierte. Si el primero no se puede mostrar de forma segura,
se muestra el error explicito, no cantidades parciales.

## Pruebas ejecutadas

- VERIFIED: 619 pruebas Web PASS, una omitida por defecto, cero fallos.
- VERIFIED: opt-in CSS real, 18/18 PASS; incluye geometria estrecha y 4K.
- VERIFIED: 98 pruebas backend de preparacion, snapshots, baseline y privacidad PASS.
- VERIFIED: 13 pruebas especificas puras/Chromium PASS. Incluyen ultima linea
  visible, pausa, retorno, cambios de notas, refresco y resize sin errores.
- VERIFIED: lint, typecheck, build Web, secret scan y git diff --check PASS.
- VERIFIED: cuatro checks de imagen final + API + PostgreSQL + navegador PASS:
  tarjetas completas 1080p/4K; SERVIDA sin pagar conserva el original y no
  altera ventas/pagos/movimientos/stock; POST /orders aparece sin recarga.

Los datos sinteticos del ultimo grupo existieron solo en PostgreSQL tmpfs
exclusivo. Se destruyo su contenedor. No son pedidos del owner ni evidencia
de clientes productivos. Se conservaron las capturas de intentos fallidos:
fixture sin baseline (guard funciono), expectativa que ignoraba FIFO y
comparacion inicial contra notas sin sanitizar en vez de la proyeccion API.

Evidencia: `test-results/kitchen-complete-20261120/`, ultimo `report.json` PASS.
El E2E efimero completo del repositorio NO se ejecuto; sus expectativas de
fragmentacion se actualizaron sin eliminar escenarios financieros/de permisos.
La revision independiente final no encontro P1/P2; persiste cobertura limitada
del ciclo completo tras resize (se prueba ciclo antes y ausencia de error despues).

## Seguridad y limites

VERIFIED: imagen final escaneada por su identidad exacta, cero HIGH/CRITICAL;
SBOM con 49 componentes. Scanner aprobado avisa que Alpine 3.24 no figura
en su lista EOL, aunque si escanea paquetes Alpine y Node, sin exclusiones.
BLOCKED: audit global existente con un HIGH transitivo de Prisma/effect y tres
MODERATE. No se cambian dependencias ni se suprimen hallazgos en este alcance.

VERIFIED: API normal READY y DB local 41/41. Solo se recreo Web; imagen y
StartedAt de API/PostgreSQL permanecen iguales. No se modificaron backend,
schema, migraciones, POS, Caja ni la base del owner en esta intervencion.
Se preservaron cambios previos del worktree, incluidos los de cola/autorizacion.
Sin produccion, mensajes reales, pagos reales, activaciones, commit, push o merge.
