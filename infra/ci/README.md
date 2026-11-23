# CI verificable sin cuota de GitHub Actions (servidor de pruebas)

Este ejecutor reproduce los pasos de **CI** contenidos en
`.github/workflows/ci.yml` sobre la máquina autorizada, evita
`actions/upload-artifact` y `actions/download-artifact` almacenando los mismos
archivos localmente, y publica únicamente los estados de commit mediante
`gh api`. No fuerza resultados verdes ni deshabilita pruebas de producto.

## Aislamiento y alcance

- Ejecutar únicamente en el checkout limpio de la rama
  `integration/preprod-unified-20261122` y un SHA completo verificado.
  No hacer merge a `main`, no desplegar ni tocar servicios de producción.
- Ejecutar los contratos de calidad y de navegador en GitHub **si ya pasaron**
  y reutilizar sus pasos con `quality-import` únicamente si el **único** fallo
  fue `actions/upload-artifact` por cuota. El importador descarga el log,
  comprueba SHA, nombre de workflow, orden exacto de pasos y causa del fallo.
  Si otra prueba falló, rechaza la importación.
- Construcción real de imágenes **dos veces** y verificación de
  reproducibilidad, y ejecución de las pruebas E2E, backup/restauración y
  canary/rollback descritas en el mismo YAML. Los archivos se comprueban con
  SHA-256 antes de ser consumidos por las pruebas siguientes.
- Los scripts originales usan contenedores y redes efímeras; nunca usar
  credenciales ni bases de datos de producción. No activar SOFIA ni envíos
  externos de WhatsApp. Ejecutar en un host de pruebas dedicado o autorizado
  que tenga Docker y acceso seguro a GitHub.
- Las evidencias completas quedan en
  `~/.local/share/2x1-ci-evidence/<SHA>/`, permisos privados (0700/0600);
  solo hashes, conteos y estados se publican a GitHub. Los logs crudos pueden
  contener datos de pruebas y NO deben publicarse sin revisión.
- Cada etapa genera su recibo JSON; solo se informa `success` si todos los
  pasos de esa etapa se completaron correctamente. Si una fase no se ha
  ejecutado, no se marca aprobada.

## Servidores con Docker y redes saturadas

El comando local **no ejecuta** `docker network prune`, no reinicia Docker
y no toca las conexiones de otros proyectos. Antes de cada etapa
E2E, recuperación y canary, `isolate_network.py` reserva con una
subred /28 libre y verificada de `10.252.64.0/20`, con etiquetas de
propiedad de Docker Compose. Rechaza cualquier nombre ocupado o
solapamiento con redes/ rutas conocidas del host. Docker Compose
utiliza y elimina esa red al concluir la etapa; si quedan contenedores
conectados el sistema falla cerrado y exige investigación.

Las pruebas completas se realizan contra imágenes del **SHA exacto**.
Para conservar el árbol de origen limpio, las capturas y archivos de
E2E/recuperación se redirigen al almacén privado del servidor; el sistema
comprueba que existan y toma sus hashes antes de aprobar la etapa.

## Requisitos

Python 3 + PyYAML, Git, GitHub CLI autenticado con `repo`, Node.js 22,
pnpm 10.16.0, Docker Engine/Compose y herramientas del proyecto.
Las pruebas de navegador también requieren Playwright, Chromium, Ghostscript.
Usar el repositorio original y **no crear un checkout sucio**.

## Ejecución completa en un solo comando

```bash
bash infra/ci/run_quota_free.sh \n  /home/wundah/inventario-preprod-unified-20261122 45217161332
```

El orquestador reanuda automáticamente las fases ya certificadas para
el **mismo SHA** y detiene las fases siguientes al primer fallo. El reporte
se intenta publicar también al fallar. El ID de calidad es obligatorio
cuando todavía no existe una prueba importada y válida para ese SHA.

## Ejecución por fases

Estando en la máquina de pruebas, con `TOOL` apuntando al archivo
`quota_free_ci.py` y `REPO` al checkout exacto:

```bash
SHA="$(git -C "$REPO" rev-parse HEAD)"
python3 "$TOOL" --repo-path "$REPO" --phase preflight --expected-sha "$SHA"
python3 "$TOOL" --repo-path "$REPO" --phase quality-import \
  --expected-sha "$SHA" --github-run-id 45217161332
python3 "$TOOL" --repo-path "$REPO" --phase artifact --expected-sha "$SHA"
python3 "$TOOL" --repo-path "$REPO" --phase e2e --expected-sha "$SHA"
python3 "$TOOL" --repo-path "$REPO" --phase recovery --expected-sha "$SHA"
python3 "$TOOL" --repo-path "$REPO" --phase canary --expected-sha "$SHA"
python3 "$TOOL" --repo-path "$REPO" --phase report --expected-sha "$SHA"
```

El run ID anterior SOLO sirve para su SHA propio. Si cambia el candidato,
hay que ejecutar una nueva prueba de calidad o importar otra ejecución
válida. Ninguna fase tiene permiso para copiar el certificado de otro commit.

### Importante sobre GitHub

- GitHub muestra estados `server-ci/*` separados de los jobs originales
  `CI/quality`, `CI/artifact`, etc. **Nunca confundirlos**.
- Los estados externos con evidencia validada permiten avanzar las pruebas
  aun cuando la cuota impida subir artefactos a GitHub Actions. Esto NO
  elimina por sí solo los requisitos de protección de rama o la necesidad de
  autorización humana antes de fusionar/desplegar.
- No se borran artefactos de otros repositorios, no se manipula la facturación
  y no se altera ningún control de integridad para simular aprobaciones.
- Si la máquina se desconecta durante un paso, ese paso permanece pendiente
  o falla: un estado `pending` no es un éxito.
