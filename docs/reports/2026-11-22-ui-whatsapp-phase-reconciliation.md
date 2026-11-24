# Reconciliación de UI/UX, WhatsApp y fases previas — 22/11/2026

**Alcance:** `/home/wundah/inventario-local-integration`, desarrollo habitual. Inspección y pruebas mediante Remote Desktop Commander. No equivale a una certificación de producción.

## Resultados de código comprobados

- Configuración → WhatsApp ya **no monta** el bloque `WhatsAppOperationalReadiness` (“Avisos operativos de comandas”). La lógica interna y el endpoint de diagnóstico permanecen para seguridad y supervisión.
- `WhatsAppClosingGroupSelector` se monta directamente después de `cashClose` dentro de `WhatsAppSettingsPanel.tsx`, bajo el rótulo **Grupo para cierre de caja**.
- El backend nuevo expone `GET/POST /settings/whatsapp/channel/closing-group`, con roles de lectura admin/supervisor, escritura solo admin, grupos de la cuenta conectada, IDs opacos, revisión CAS y auditoría. Guardar grupo **no habilita ni envía** cierres.
- Permanecen los componentes de canal global, aprobaciones, SERVIDA, reglas de consumibles, disponibilidad POS por canal, correcciones de caja y catálogo SOFIA con stock real.
- La API habitual **antes de nueva publicación** respondió `404` al endpoint de grupo; los endpoints preexistentes del canal respondieron `401` sin autenticación. No confundir existencia en código con publicación.
- El contenedor API conservaba sesión WhatsApp conectada según captura del propietario y eventos de sincronización Baileys recientes; su directorio de credenciales `/app/data/whatsapp-local-canary/local-owner-canary` existe sobre un bind persistente. No está verificada aún continuidad posterior a un cambio de imagen.

## Pruebas y evidencia local

- Web completa: **673 pruebas, 672 aprobadas, 0 fallidas, 1 omitida**.
- Cinco pruebas adicionales `apps/web/tests/whatsapp-settings-ui-integrity.test.cjs`: todas aprobadas. Aseguran que no aparezca el bloque diagnóstico, que el selector permanezca debajo de cierre, que la respuesta exponga IDs opacos y que guardado no equivalga a envío.
- TypeScript Web/API y ESLint focalizado pasaron en la revisión.
- PostgreSQL correcto: **`inventory_local_kds_clean_test`** (no confundir con `inventory_local_integrated_test` en el mismo contenedor).
- Consulta **solo lectura**: 38 productos, 19 insumos, 6 recetas activas, 17 ventas, 62 comandas, 220 movimientos y 42 migraciones; existen `PALILLOS ` y `CAJA-HAMB`.
- A la hora del chequeo había **0** selecciones bajo la clave privada `WHATSAPP_CLOSING_GROUP_SELECTION_V1`; el usuario deberá seleccionar un grupo cuando la opción pueda leer la sesión.
- Ni compras, ni ventas, ni stock, ni sesión de WhatsApp, ni producción se modificaron desde esta auditoría.

## Seguridad y publicación

- La configuración de contenedores mantiene `WHATSAPP_QR_ALLOW_REAL_SEND=false`, `SOFIA_AUTO_REPLY_ENABLED=false`, `SOFIA_AUTO_SAFE_ENABLED=false`, `SOFIA_PRODUCTION_ENABLED=false`, `NOTIFICATION_OUTBOX_WORKER_ENABLED=false`.
- La sesión real vive dentro de la API activa. **Recrear la API interrumpe temporalmente el socket, aun cuando se preserven los archivos de credenciales**; una recuperación automática del mismo estado debe comprobarse, no suponerse.
- Existe un build separado en progreso, `/home/wundah/.local/state/2x1-local-integrated/build-cash-group-selector.sh`, con respaldo de IDs e imágenes y un nuevo manifiesto de desarrollo. No lanzar otro despliegue concurrente.
- Para dar por publicada la función: imágenes API/Web probadas, endpoint de grupo `401` sin sesión (no `404`), Web `/login` 200, `/health/ready` 200, PostgreSQL sin recreación, selector visible en la interfaz autenticada, ausencia del bloque de avisos y evaluación de continuidad/reconexión de WhatsApp. Ningún envío real debe habilitarse sin autorización y destinatario de prueba comprobado.

**Conclusión:** la funcionalidad está en el código y el estado histórico de las fases corresponde a la base de desarrollo; la publicación efectiva de la nueva ruta de grupo debe confirmarse posteriormente, sin atribuir éxitos no verificados.

## Actualización posterior: Web publicada sin reiniciar API (17:32 Colombia)

- Web nueva fijada en `sha256:eba1badcee87a0ec3d492c9725ccae6a0fe61326f86eafd59a5ce09f2d0cc119`, construida desde un snapshot aislado de desarrollo con el bloque de avisos removido y el selector bajo `cashClose`. La adaptación de Dockerfile omite solamente la normalización costosa de timestamps para este build **de desarrollo**.
- Se verificó el canario Web en puerto 3318: `/login` HTTP 200, proxy `/api/health/ready` HTTP 200; en el bundle del canario estaban ausentes los avisos y presente la selección de cierre.
- Despliegue limitado a servicio Web mediante Compose con `--no-deps --force-recreate web`. API `sha256:20c520e249fadbc8bfdff8709c7a034a8a8d94e2e4c1e76b5ddb91337b3eb328` y contenedor PostgreSQL **sin reiniciar ni sustituir**.
- Verificación posterior: Web healthy, API healthy, PostgreSQL healthy, `/login`, `/api/health/ready` y API `/health/ready` HTTP 200. Bundle instalado: `OLD_PANEL_ABSENT`, `CASH_GROUP_UI_PRESENT`.
- Respaldo de `app.env` y referencias a imágenes previas: `/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-whatsapp-ui-webonly/`.
- La ruta `GET /settings/whatsapp/channel/closing-group` en la **API activa** sigue devolviendo 404. Nueva imagen candidata API con ruta compilada, `inventory-fastfood-api:0.1.0-8f28be2db3f9-1795386105-cashgroup`; cuenta con 42 migraciones y sus pruebas dirigidas fueron 7/7 PASS. **No se ha desplegado esa API para no interrumpir el socket WhatsApp activo.** La UI mostrará la imposibilidad temporal de cargar grupos hasta un reemplazo controlado de API, con comprobación de reconexión.
- No se enviaron mensajes ni se activaron SOFIA o automatizaciones. La prueba real de mensajes de Fase 3 permanece pendiente.
