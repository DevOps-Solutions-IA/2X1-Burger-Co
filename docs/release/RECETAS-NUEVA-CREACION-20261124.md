# Restauración del flujo Nueva receta

**Alcance de la actualización:** nuevo flujo de UI y endpoint de creación protegida; sin cambios de migraciones, inventarios, precios existentes ni datos productivos.

## Cómo utilizarlo

1. En **Recetas**, pulsa **Nueva receta** (administración o inventario).
2. Selecciona un **producto preparado activo que todavía no tenga receta**. Si el producto no existe, utiliza **Crear producto preparado**, que abre **Productos**. Regresa a Recetas después de crearlo.
3. Añade los insumos que consume **por preparación**, sus cantidades y merma; indica el **rendimiento**. Cada cantidad mantiene la precisión contractual: hasta tres decimales; merma hasta dos.
4. Pulsa **Crear receta**. La UI usa **POST /recipes/:productId**, con permisos `admin` o `inventory`, auditoría y bloqueo transaccional de producto; responde con **409** si otro operador ya creó una receta para ese producto. **No reemplaza ingredientes existentes**.
5. Para cambiar una receta guardada, selecciona el producto en el modo normal y pulsa **Guardar receta** (PUT), o usa **Editar receta existente** desde el aviso de conflicto.

**Protección:** intentar **Nueva receta** con un producto que ya tenga una receta activa o archivada muestra un aviso, no un formulario de sobrescritura. Cambiar de producto o comenzar otra receta con cambios locales solicita confirmación; cancelar no elimina ni guarda los cambios.

**Stock:** el producto `PREPARED` descuenta sus **insumos definidos** al venderse. Una receta archivada no habilita la venta del preparado hasta reactivarla. Los precios del catálogo y los registros históricos permanecen inalterados.

**Permisos:** otros roles pueden consultar si tienen `recipes.read`, pero no pueden crear, editar, archivar o eliminar recetas.

## Controles

- Jest: permisos de `POST`, creación transaccional, no sobrescritura de recetas activas o archivadas, prevalidación de insumos y auditoría.
- Playwright con Chromium en base efímera: creación de un producto preparado sintético sin receta, guardado desde **Nueva receta**, verificación de insumos persistidos y protección ante intento posterior de recreación.
- Playwright concurrencia real: dos solicitudes simultáneas sobre el mismo producto deben terminar exactamente en `201` y `409`, conservando la ficha ganadora.
- WCAG A/AA: el título de etapa y las notificaciones usan texto oscuro de contraste comprobado. Una prueba de Node valida las cuatro variantes de Sonner sobre sus fondos reales y Playwright verifica los colores calculados y ejecuta la auditoría Axe sin exclusiones.

El protocolo de lectura nullable (`HTTP 200` sin cuerpo para un producto sin receta) sigue intacto; los errores de autenticación, permisos, conectividad y JSON inválido continúan bloqueando cambios. Ninguna prueba escribe en producción ni en el catálogo comercial real.

## Asistente GitHub staging (Kali Linux)

La confirmación de `bash tools/release/configurar-github-kali.sh --apply` acepta `si`, `sí` o `SI`, sin pasar a aceptar respuestas ambiguas. Un `NO-GO` posterior indica que aún faltan variables o secretos, no que haya fallado `gh auth login`. El script no inventa valores ni crea secretos hasta que recibe confirmación explícita.

**Recordatorio de seguridad:** `gh auth login` puede almacenar la credencial en texto plano cuando no hay gestor seguro disponible en Kali. Verifica que `~/.config/gh/hosts.yml` sea propiedad del usuario y tenga permisos `600`; considera instalar/configurar un keyring del sistema. No publiques el token, el archivo ni códigos de autenticación. Los códigos de un solo uso ya consumidos no sirven para iniciar otra sesión.

El resto del proceso de migraciones a producción corresponde a Codex y sigue sujeto al preflight, respaldos restaurados, control de digests y autorización específica.
