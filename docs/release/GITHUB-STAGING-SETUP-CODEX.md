# Configuración segura de GitHub y traspaso a Codex

**Estado:** PR #64 fusionado mediante merge commit en `main` con SHA `82de87984fba051c3a47ed761b85e02a2375f951`. Este procedimiento **no despliega** ni migra ninguna base de datos. La publicación de imágenes y su resultado deben verificarse en GitHub, no asumirse.

## 1. Requisitos locales (Kali Linux con Bash y Codex)

- Ejecutar desde **Kali GNU/Linux**, en una terminal Bash (no Windows PowerShell). Este procedimiento fue validado en Kali Linux 2026.2.
- Node.js 22 o posterior, [GitHub CLI](https://cli.github.com/), Bash, Git y OpenSSH (`ssh-keygen`).
- Usuario GitHub autorizado a administrar las variables y los secretos del entorno `staging` en `DevOps-Solutions-IA/2X1-Burger-Co`.
- Archivos de acceso SSH **fuera del repositorio**: una clave privada de despliegue **dedicada**, sin frase de paso (workflow no interactivo), de privilegios mínimos y rotación controlada; y un `known_hosts` fijado y contrastado con la huella comunicada de forma independiente por el administrador del servidor. **No aceptar automáticamente la salida de `ssh-keyscan` sin verificar la huella.**
- **Nunca** copiar o publicar archivos `.env` de producción, contraseñas, claves de respaldo GPG, credenciales de WhatsApp ni claves SSH en el chat, repositorio, incidencias, notas de Codex o logs de ejecución.

Desde la **terminal de Kali Linux**, con el checkout del [PR #66](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/pull/66) que incluye este script, ejecutar:

```bash
gh auth login
bash tools/release/configurar-github-kali.sh --check
bash tools/release/configurar-github-kali.sh --apply
bash tools/release/configurar-github-kali.sh --verify
```

El script `configurar-github-kali.sh` es una interfaz **Bash para Kali**: valida las herramientas necesarias y ejecuta el asistente Node.js de forma segura. No requiere PowerShell, WSL de Windows ni un archivo `.env` local. En el servidor que ya contiene el checkout preparado también puedes entrar a `/home/wundah/inventario-github-env-staging-20261124` para realizar las pruebas de solo lectura.

La confirmación del asistente acepta `si`, `sí` o `SI` (sin importar mayúsculas ni acentos). Si se cancela, `--verify` seguirá mostrando `NO-GO` hasta configurar los valores reales. **No es un fallo del inicio de sesión de GitHub.**

El modo `--check` es de **solo lectura**; `--apply` pregunta únicamente por las variables que faltan y solicita las **rutas** de dos archivos SSH, jamás el contenido. Transfiere los valores mediante la entrada estándar de `gh`; los secretos son cifrados localmente por GitHub CLI. El script no crea archivos de configuración local, no reescribe secretos existentes y solo modifica el entorno GitHub `staging`. El modo `--verify` comprueba **presencia de nombres**, no validez de contenido ni conexión al servidor. Si algún valor ya existente es incorrecto, el script no lo sobreescribe: su corrección requiere una revisión y aprobación independiente.

En Kali Linux, restringir los archivos SSH de despliegue con `chmod 600 /ruta/privada/clave_ssh` y `chmod 600 /ruta/privada/known_hosts` (solo después de verificar que pertenecen al servidor correcto). La verificación de `ssh-keygen -y -P ""` evita cargar una clave privada cifrada que el workflow no podría utilizar de forma interactiva. Nunca usar `sudo` para ejecutar el asistente ni elevar permisos de `gh` innecesariamente.

## 2. Lo que GitHub necesita

El workflow `.github/workflows/cd.yml` exige **14 variables** y **2 secretos** específicos de `staging`. El script verifica la lista exacta del workflow; a fecha de la primera auditoría, las variables existentes eran:

- `STAGING_API_IMAGE_REPOSITORY`, `STAGING_WEB_IMAGE_REPOSITORY`
- `STAGING_COSIGN_CERTIFICATE_IDENTITY`, `STAGING_COSIGN_OIDC_ISSUER`
- `STAGING_EXPECTED_BUILDER_ID`, `STAGING_EXPECTED_SOURCE_REPOSITORY`
- `STAGING_BACKUP_GPG_RECIPIENT`

Pendían de configurar:

- `STAGING_HOST`, `STAGING_USER`, `STAGING_PATH` y `STAGING_PROTECTED_CONFIG_PATH`: datos reales del servidor y archivo de configuración protegido **fuera del checkout**, con propiedad y permisos exigidos por `staging-deploy.sh`
- `STAGING_BACKUP_GNUPGHOME`, `STAGING_BACKUP_GPG_SIGNING_FINGERPRINT` y `STAGING_BACKUP_DATABASE_IDENTITY_HASH`: **valores comprobados en el servidor y sistema de respaldo**, nunca inventados ni copiados de un ejemplo
- `STAGING_SSH_KEY`: clave privada del usuario de despliegue con permisos mínimos
- `STAGING_SSH_KNOWN_HOSTS`: clave pública del host verificada fuera de banda

La clave privada **GPG de firma de respaldos** debe permanecer en el almacén GPG protegido del servidor y **no subirse a GitHub**. El hash de identidad de la base debe proceder de la identidad verificada de la base de datos correcta, no ser generado aleatoriamente.

## 3. Encargo a Codex: preparar la migración y el despliegue

Codex dispone del repositorio y deberá continuar por fases con evidencia y un resultado explícito `GO/NO-GO`:

1. **Fuente inmutable:** confirmar el SHA exacto de `main`, el resultado verde del CI del commit y el resultado **SUCCESS** del workflow `Publish GHCR Release Candidate`. Recuperar los **digests inmutables y firmas** de API y web desde GitHub/registro. No utilizar etiquetas móviles ni inventar digests.
2. **Destino comprobado:** verificar inventario de nombres con `--verify`, luego realizar una prueba de lectura SSH contra el host autorizado con `known_hosts` fijado, sin activar producción. Validar que el checkout remoto corresponda al SHA publicado y que la configuración root-owned esté fuera del árbol Git.
3. **Identidad y estado de PostgreSQL:** comprobar el servidor y base exactos, tablas críticas, conteos, `_prisma_migrations`, migraciones fallidas, checksums, integridad e identidad de respaldo. El antiguo registro señalaba una frontera de migración distinta de la candidata de **42**; **no asumir** que el registro describe el estado actual. Abortar en caso de divergencia no explicada.
4. **Respaldo antes de migrar:** realizar un respaldo consistente cifrado, firmado y con metadatos de SHA/identidad; almacenarlo fuera del checkout, verificar firmas y restaurarlo de verdad en una **base temporal aislada**. Medir y registrar tiempos de recuperación, integridad de pedidos, ventas, cajas, inventario, cobros y datos de clientes.
5. **Ensayo previo:** aplicar las migraciones **solo sobre la copia aislada** con `prisma migrate deploy`; sin `migrate reset`, `db push`, `seed` sobre operación ni eliminación de historial. Repetir smoke tests de POS, inventario, recepción WhatsApp, comandas, roles, caja y auditoría. SOFIA y envíos reales deben quedar desactivados.
6. **Plan de rollback:** la migración del esquema puede impedir arrancar la imagen anterior. Verificar estrictamente compatibilidad de migraciones y versión de recuperación; no ejecutar un rollback de aplicación incompatible. Definir estrategia de corrección hacia adelante o restauración probada, incluidos RPO/RTO y ventanas.
7. **Autorización y corte:** solo después de obtener un `GO` documentado, confirmar destino real y ventana, ejecutar despliegue por digest con verificación de firmas, respaldar producción, aplicar migraciones compatibles y comprobar salud, invariantes del negocio y contabilidad antes de cambiar tráfico. Detener el proceso si cualquier control falla, sin parche cosmético.
8. **Postdespliegue:** monitorizar errores, contrastar saldos de caja, inventario, pedidos e idempotencia; conservar evidencias con hashes. No activar SOFIA ni envíos reales de WhatsApp sin su autorización específica.

## 4. Publicación GHCR: bloqueo de cuota de evidencias

La ejecución [#45491461635](https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/actions/runs/45491461635), para `main` (`82de87984fba051c3a47ed761b85e02a2375f951`), ejecutó satisfactoriamente construcción reproducible, publicación por digest, escaneo de vulnerabilidades HIGH/CRITICAL, firma Cosign y attestations SBOM/procedencia. La etapa **final** `actions/upload-artifact` falló por **`Artifact storage quota has been hit`**. El workflow global está en rojo, por lo que no se afirmará un `SUCCESS` hasta resolver la evidencia.

Identidades publicadas, extraídas del log de ese workflow (deben ser verificadas de nuevo desde GHCR antes de usarse):
- API: `ghcr.io/devops-solutions-ia/2x1-burger-co-api@sha256:b213c4fd31ccf212392bbed7fcdb9bdd441639138fd6f6d0d9997bf531935e0f`
- Web: `ghcr.io/devops-solutions-ia/2x1-burger-co-web@sha256:787a3684acf0cf2d46f003797e28f7a573a7371f271df0f4b30c95a3d5fdd150`

Codex debe inventariar el uso de artefactos GitHub Actions, aplicar una política de retención **aprobada** o habilitar un almacén alternativo duradero y verificado para `result.json` y los SBOM, sin desactivar las verificaciones. La evidencia primaria de firmas y attestations en GHCR debe volver a verificarse mediante Cosign por digest, identidad y emisor; un fallo de carga no se convierte en verde cambiando simplemente `continue-on-error`. **Nunca borrar artefactos históricos o evidencia de auditoría sin un inventario y autorización.**

## 5. Diferenciar staging y producción

El script anterior se limita al entorno GitHub **staging**, que ya existe. El repositorio cuenta con `.github/workflows/cd.yml` para staging; en la auditoría inicial no había un entorno GitHub `production` con protecciones/configuración. **No reutilizar la clave, host ni secretos de producción bajo la etiqueta staging para eludir este requisito.** Codex debe establecer primero el destino, permisos y workflow aprobados para el despliegue productivo correspondiente. No disparar `cd.yml` mientras falten prerrequisitos.

El merge a `main`, la creación de secretos y la publicación a GHCR **no son un despliegue**. No se permite sobrescribir datos ni ejecutar operaciones sobre la base operativa hasta que se cierre el preflight.
